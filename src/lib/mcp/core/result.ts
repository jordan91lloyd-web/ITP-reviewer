// ─── Tool results ─────────────────────────────────────────────────────────────
// Every tool returns JSON text built here, so all tools share:
//   • sanitising — presigned / file URLs never leave the server
//   • a hard size cap with an explicit truncation notice
//   • a standard list envelope (capList)

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;
/** ~60k chars ≈ 15k tokens: big enough to be useful, small enough not to swamp Claude. */
export const MAX_RESULT_CHARS = 60_000;

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

// Keys whose values are file/download URLs (presigned, short-lived, may grant access).
const URL_KEY = /^(url|urls|href|thumbnail|thumbnails)$|_(url|urls|href)$/i;
// Values that are presigned links regardless of key name.
const PRESIGNED_VALUE = /^https?:\/\/\S*(X-Amz-Signature|X-Amz-Credential|Signature=|sig=|token=|Expires=)/i;

export const OMITTED = "[omitted]";

/** Deep-copies `value`, replacing file/presigned URLs with "[omitted]". */
export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 40) return OMITTED;
  if (typeof value === "string") return PRESIGNED_VALUE.test(value) ? OMITTED : value;
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (URL_KEY.test(k) && (typeof v === "string" || Array.isArray(v))) {
        out[k] = v === null || v === "" ? v : OMITTED;
      } else {
        out[k] = sanitize(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function clampLimit(limit: number | undefined, fallback = DEFAULT_LIST_LIMIT): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIST_LIMIT);
}

export interface CappedList<T> {
  total: number;
  returned: number;
  truncated: boolean;
  items: T[];
}

export function capList<T>(items: T[], limit?: number): CappedList<T> {
  const cap = clampLimit(limit);
  return {
    total: items.length,
    returned: Math.min(items.length, cap),
    truncated: items.length > cap,
    items: items.slice(0, cap),
  };
}

/** Keeps only the listed fields (dot paths allowed: "vendor.name"). */
export function pickFields(value: unknown, fields: string[]): unknown {
  if (!fields.length) return value;
  if (Array.isArray(value)) return value.map((v) => pickFields(v, fields));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const parts = f.split(".");
    let src: unknown = value;
    for (const p of parts) src = src && typeof src === "object" ? (src as Record<string, unknown>)[p] : undefined;
    if (src === undefined) continue;
    let dst = out;
    parts.slice(0, -1).forEach((p) => {
      dst[p] = (dst[p] as Record<string, unknown>) ?? {};
      dst = dst[p] as Record<string, unknown>;
    });
    dst[parts[parts.length - 1]] = src;
  }
  return out;
}

export function toolOk(payload: unknown): ToolResult {
  let text = JSON.stringify(sanitize(payload), null, 2);
  if (text.length > MAX_RESULT_CHARS) {
    text =
      text.slice(0, MAX_RESULT_CHARS) +
      `\n…[truncated: result was ${text.length.toLocaleString()} characters. Narrow the request — use filters, a smaller limit, or 'fields' to select only what you need.]`;
  }
  return { content: [{ type: "text", text }] };
}

export function toolError(message: string): ToolResult {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}
