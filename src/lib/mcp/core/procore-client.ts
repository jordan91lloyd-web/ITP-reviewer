// ─── Procore client for MCP tools ────────────────────────────────────────────
// The single way MCP tools talk to Procore. Handles:
//   • auth (Bearer token for the acting user)
//   • company scoping (company_id query param AND Procore-Company-Id header —
//     both are required on many endpoints; sending both is always safe)
//   • {company_id} placeholder substitution
//   • retries: GET on 429/502/503/504; writes on 429 only (never on 5xx,
//     which may have partially applied)
//   • per-request timeout
//   • pagination (getAllPages) with explicit caps
//   • typed ProcoreApiError on failure

import { PROCORE_BASE_URL } from "@/lib/procore";
import { isSafeFetchUrl, shouldSendProcoreAuth } from "@/lib/safe-url";
import { ProcoreApiError, ToolError, extractProcoreDetail } from "./errors";

/**
 * Procore v2 endpoints wrap lists as { data: [...] } (sometimes with paging
 * metadata). Returns the inner array, or null if `body` isn't that shape.
 */
export function unwrapList(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data)) {
    return (body as { data: unknown[] }).data;
  }
  return null;
}

/** Default per-file download cap — keeps a copy inside Vercel's memory/time budget. */
export const MAX_DOWNLOAD_BYTES = 60 * 1024 * 1024;

export type QueryValue = string | number | boolean | Array<string | number> | null | undefined;
export type Query = Record<string, QueryValue>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Override the default per-request timeout (ms). */
  timeoutMs?: number;
}

export interface PageOptions {
  query?: Query;
  perPage?: number;   // default 100
  maxPages?: number;  // default 10 (→ 1,000 rows)
}

export interface PagedResult<T> {
  items: T[];
  pagesFetched: number;
  /** True when maxPages was hit and more rows may exist. */
  mayHaveMore: boolean;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const RETRYABLE_GET = new Set([429, 502, 503, 504]);

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Appends query params. Arrays use Procore's `key[]=a&key[]=b` form. */
export function buildUrl(base: string, path: string, query: Query = {}): URL {
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      const k = key.endsWith("[]") ? key : `${key}[]`;
      for (const v of value) url.searchParams.append(k, String(v));
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

export class ProcoreClient {
  constructor(
    private readonly accessToken: string,
    readonly companyId: number,
    private readonly baseUrl: string = PROCORE_BASE_URL,
  ) {}

  /** Replaces {company_id} and rejects unfilled placeholders. */
  resolvePath(path: string): string {
    if (!path.startsWith("/rest/")) {
      throw new Error(`Procore paths must start with /rest/ (got "${path}").`);
    }
    const filled = path.replace(/\{company_id\}/g, String(this.companyId));
    const leftover = filled.match(/\{[a-z_]+\}/i);
    if (leftover) throw new Error(`Path still has an unfilled placeholder ${leftover[0]}: ${filled}`);
    return filled;
  }

  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const resolved = this.resolvePath(path);
    const url = buildUrl(this.baseUrl, resolved, { company_id: this.companyId, ...opts.query });
    const isGet = method === "GET";

    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Procore-Company-Id": String(this.companyId),
          Accept: "application/json",
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });

      if (res.ok) {
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }

      const retryable = isGet ? RETRYABLE_GET.has(res.status) : res.status === 429;
      if (retryable && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 15_000)
          : Math.min(1000 * 2 ** attempt, 8_000);
        await res.body?.cancel().catch(() => {});
        await sleep(delay);
        continue;
      }

      const detail = extractProcoreDetail(await res.text().catch(() => ""));
      throw new ProcoreApiError(res.status, method, resolved, detail);
    }
  }

  get<T = unknown>(path: string, opts?: RequestOptions) { return this.request<T>("GET", path, opts); }
  post<T = unknown>(path: string, opts?: RequestOptions) { return this.request<T>("POST", path, opts); }
  patch<T = unknown>(path: string, opts?: RequestOptions) { return this.request<T>("PATCH", path, opts); }
  put<T = unknown>(path: string, opts?: RequestOptions) { return this.request<T>("PUT", path, opts); }
  delete<T = unknown>(path: string, opts?: RequestOptions) { return this.request<T>("DELETE", path, opts); }

  /**
   * Fetches pages until a short page or maxPages. Non-array responses are
   * returned as a single item (some endpoints are not paginated).
   */
  async getAllPages<T = unknown>(path: string, opts: PageOptions = {}): Promise<PagedResult<T>> {
    const perPage = Math.min(Math.max(opts.perPage ?? 100, 1), 1000);
    const maxPages = Math.max(opts.maxPages ?? 10, 1);
    const items: T[] = [];

    for (let page = 1; page <= maxPages; page++) {
      const body = await this.get<unknown>(path, {
        query: { ...opts.query, page, per_page: perPage },
      });
      const rows = unwrapList(body);
      if (!rows) {
        return { items: body === undefined ? [] : [body as T], pagesFetched: page, mayHaveMore: false };
      }
      items.push(...(rows as T[]));
      if (rows.length < perPage) return { items, pagesFetched: page, mayHaveMore: false };
    }
    return { items, pagesFetched: maxPages, mayHaveMore: true };
  }

  /**
   * POSTs multipart/form-data (file uploads). Retries only on 429 — a 5xx may
   * have created the record, and retrying could duplicate it.
   */
  async postMultipart<T = unknown>(path: string, form: FormData, opts: { query?: Query; timeoutMs?: number } = {}): Promise<T> {
    const resolved = this.resolvePath(path);
    const url = buildUrl(this.baseUrl, resolved, { company_id: this.companyId, ...opts.query });
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Procore-Company-Id": String(this.companyId),
          Accept: "application/json",
          // Content-Type (with boundary) is set by fetch from the FormData.
        },
        body: form,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
      });
      if (res.ok) {
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      if (res.status === 429 && attempt < MAX_RETRIES) {
        await res.body?.cancel().catch(() => {});
        await sleep(Math.min(1000 * 2 ** attempt, 8_000));
        continue;
      }
      const detail = extractProcoreDetail(await res.text().catch(() => ""));
      throw new ProcoreApiError(res.status, "POST", resolved, detail);
    }
  }

  /**
   * Downloads a file URL that came from Procore (file versions, attachments)
   * server-side. Sends the Procore token only to Procore hosts (never to S3),
   * refuses unsafe URLs, and enforces a size cap. The URL itself never leaves
   * the server.
   */
  async download(url: string, maxBytes = MAX_DOWNLOAD_BYTES): Promise<{ bytes: Uint8Array<ArrayBuffer>; contentType: string }> {
    if (!isSafeFetchUrl(url)) throw new ToolError("Refusing to download from an unsafe URL.");
    const res = await fetch(url, {
      headers: shouldSendProcoreAuth(url) ? { Authorization: `Bearer ${this.accessToken}` } : {},
      redirect: "follow",
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new ToolError(`Download failed (HTTP ${res.status}).`);
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new ToolError(`File is ${(declared / 1048576).toFixed(1)} MB — over the ${Math.round(maxBytes / 1048576)} MB per-file limit.`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new ToolError(`File is ${(bytes.byteLength / 1048576).toFixed(1)} MB — over the ${Math.round(maxBytes / 1048576)} MB per-file limit.`);
    }
    return { bytes, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
  }
}
