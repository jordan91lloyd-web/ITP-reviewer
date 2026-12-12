// ─── Procore OAuth + API Client ────────────────────────────────────────────
// Handles:
//   1. Building the OAuth authorization URL (redirects user to Procore login)
//   2. Exchanging an authorization code for an access token
//   3. Refreshing an expired access token
//   4. Making authenticated requests to the Procore REST API

import { isSafeFetchUrl, shouldSendProcoreAuth } from "@/lib/safe-url";

// ── Environment selection ──────────────────────────────────────────────────
// Set PROCORE_ENV to "production" to hit Fleek Constructions' real Procore
// account, or "sandbox" (default) for developer testing.
// You can also override the individual URLs via PROCORE_API_BASE_URL and
// PROCORE_LOGIN_BASE_URL if you need to point at something custom.

const PROCORE_ENV = process.env.PROCORE_ENV ?? "sandbox";

const DEFAULT_API_BASE =
  PROCORE_ENV === "production"
    ? "https://api.procore.com"
    : "https://sandbox.procore.com";

const DEFAULT_LOGIN_BASE =
  PROCORE_ENV === "production"
    ? "https://login.procore.com"
    : "https://login-sandbox.procore.com";

export const PROCORE_BASE_URL  = process.env.PROCORE_API_BASE_URL   ?? DEFAULT_API_BASE;
const PROCORE_LOGIN_URL = process.env.PROCORE_LOGIN_BASE_URL ?? DEFAULT_LOGIN_BASE;
const PROCORE_AUTH_URL  = `${PROCORE_LOGIN_URL}/oauth/authorize`;
const PROCORE_TOKEN_URL = `${PROCORE_LOGIN_URL}/oauth/token`;

console.log(
  `[procore] env=${PROCORE_ENV} api=${PROCORE_BASE_URL} login=${PROCORE_LOGIN_URL}`
);

// ── Config helpers ────────────────────────────────────────────────────────
// Split into two: public config (client ID + redirect URI — needed for the
// login redirect) and private config (adds client secret — needed for token
// exchange). This way a missing secret doesn't break the login step.

function getPublicConfig() {
  const clientId = process.env.PROCORE_CLIENT_ID;
  const redirectUri = process.env.PROCORE_REDIRECT_URI;

  if (!clientId || clientId === "your-procore-client-id-here") {
    throw new Error("PROCORE_CLIENT_ID is not set in .env.local");
  }
  if (!redirectUri) {
    throw new Error("PROCORE_REDIRECT_URI is not set in .env.local");
  }

  return { clientId, redirectUri };
}

function getPrivateConfig() {
  const { clientId, redirectUri } = getPublicConfig();
  const clientSecret = process.env.PROCORE_CLIENT_SECRET;

  if (!clientSecret || clientSecret === "PASTE_YOUR_CLIENT_SECRET_HERE") {
    throw new Error(
      "PROCORE_CLIENT_SECRET is not set in .env.local. " +
      "Go to developers.procore.com → My Apps → ITP Reviewer → OAuth Credentials → Show Client Secret."
    );
  }

  return { clientId, clientSecret, redirectUri };
}

// ── Types ──────────────────────────────────────────────────────────────────

export interface ProcoreTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;   // seconds until expiry
  token_type: string;
}

export interface ProcoreUser {
  id: number;
  login: string;
  name: string;
}

export interface ProcoreCompany {
  id: number;
  name: string;
  is_active: boolean;
}

export interface ProcoreProject {
  id: number;
  name: string;
  display_name: string;
  project_number: string | null;
  active: boolean;
}

// ── OAuth helpers ──────────────────────────────────────────────────────────

/**
 * Returns the URL to redirect the user to for Procore OAuth login.
 * Pass `state` as a random string to prevent CSRF.
 */
export function buildAuthorizationUrl(state: string): string {
  const { clientId, redirectUri } = getPublicConfig();

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  });

  return `${PROCORE_AUTH_URL}?${params.toString()}`;
}

/**
 * Exchanges an authorization code (from Procore's callback) for tokens.
 */
export async function exchangeCodeForTokens(code: string): Promise<ProcoreTokens> {
  const { clientId, clientSecret, redirectUri } = getPrivateConfig();

  // Procore requires application/x-www-form-urlencoded, not JSON
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const response = await fetch(PROCORE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Procore token exchange failed (${response.status}): ${error}`);
  }

  return response.json() as Promise<ProcoreTokens>;
}

/**
 * Uses a refresh token to get a new access token.
 */
export async function refreshAccessToken(refreshToken: string): Promise<ProcoreTokens> {
  const { clientId, clientSecret } = getPrivateConfig();

  // Procore requires application/x-www-form-urlencoded, not JSON
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });

  const response = await fetch(PROCORE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Procore token refresh failed (${response.status}): ${error}`);
  }

  return response.json() as Promise<ProcoreTokens>;
}

// ── Additional types ───────────────────────────────────────────────────────

export interface ProcoreAttachment {
  id: number;
  filename?: string | null;
  name?: string | null;
  // Procore uses many different property names for the download URL
  // depending on endpoint + API version. We try all of them when collecting.
  url?: string | null;
  file_url?: string | null;
  download_url?: string | null;
  view_url?: string | null;
  viewable_document?: { url?: string | null } | null;
  prostore_file?: { url?: string | null; filename?: string | null; name?: string | null; content_type?: string | null } | null;
  file?: { url?: string | null; filename?: string | null; content_type?: string | null } | null;
  // ⚠ Confirmed in production: inspection item attachments on Procore's
  // current API come wrapped as { id, created_at, created_by, attachment: {
  // id, name, filename, url } }. This nested `attachment` sub-object is
  // where the actual download URL and filename live.
  attachment?: {
    id?: number;
    url?: string | null;
    filename?: string | null;
    name?: string | null;
    content_type?: string | null;
  } | null;
  content_type?: string | null;
  file_size?: number | null;
  size?: number | null;
  created_at?: string | null;
}

export interface ProcorePhoto {
  id: number;
  filename?: string | null;
  url?: string | null;
  thumbnail_url?: string | null;
  content_type?: string | null;
  // Some Procore endpoints return nested image data
  image?: { url?: string | null; content_type?: string | null } | null;
  attachment?: { url?: string | null; content_type?: string | null; filename?: string | null } | null;
}

export interface ProcoreInspectionItem {
  id: number;
  description: string | null;
  position: number | null;
  // Extended view adds these fields on each item:
  name?: string | null;
  item_type?: string | null;
  status?: string | null;          // e.g. "pass", "fail", "na"
  response?: {
    answer?: string | null;
    comment?: string | null;
    attachments?: ProcoreAttachment[] | null;
    photos?: ProcorePhoto[] | null;
    // "Activity" log on an item often contains the comment history
    comments?: Array<{ body?: string | null; user?: { name?: string } | null; created_at?: string | null }> | null;
  } | null;
  attachments?: ProcoreAttachment[] | null;
  photos?: ProcorePhoto[] | null;
  comments?: Array<{ body?: string | null; user?: { name?: string } | null; created_at?: string | null }> | null;
  // Some responses come as a separate array
  list_item_responses?: Array<{
    answer?: string | null;
    comment?: string | null;
    attachments?: ProcoreAttachment[] | null;
    photos?: ProcorePhoto[] | null;
  }> | null;
  // Observations linked to this item — a common place photos/files live
  observations?: Array<{
    id: number;
    name?: string | null;
    description?: string | null;
    attachments?: ProcoreAttachment[] | null;
  }> | null;
}

export interface ProcoreInspectionSection {
  id: number;
  name: string | null;
  position: number | null;
  items: ProcoreInspectionItem[] | null;
}

export interface ProcoreInspectionResponse {
  id: number;
  answer: string | null;
  comment: string | null;
  inspection_item: ProcoreInspectionItem | null;
  attachments: ProcoreAttachment[] | null;
}

export interface ProcoreInspection {
  id: number;
  name: string;
  status: string;                          // "Open" | "Closed" | etc.
  number: string | null;
  // Some tenants use `inspection_number` or `position_of_type`
  inspection_number?: string | number | null;
  position_of_type?: string | number | null;
  created_at: string | null;
  updated_at: string | null;
  closed_at:  string | null;
  inspection_date?: string | null;
  description: string | null;
  inspection_type: { id: number; name: string } | null;
  // Extended view populates these:
  items?:    ProcoreInspectionItem[] | null;
  sections?: ProcoreInspectionSection[] | null;
  // Original response structure (may be empty on new API):
  responses?:   ProcoreInspectionResponse[] | null;
  attachments?: ProcoreAttachment[] | null;
  // Trade / location / inspector metadata — all optional because different
  // Procore tenants + API versions return different subsets.
  trade?: { id: number; name: string } | null;
  location?: { id: number; name: string } | null;
  // Procore uses plural "inspectors" for most API versions, but we accept
  // "inspector" singular as a fallback.
  inspectors?: Array<{ id: number; name: string; login?: string }> | null;
  inspector?: { id: number; name: string; login?: string } | null;
  created_by?: { id: number; name: string; login?: string } | null;
  closed_by?: { id: number; name: string; login?: string } | null;
  point_of_contact?: { id: number; name: string } | null;
  assignees?: Array<{ id: number; name: string }> | null;
  responsible_contractor?: { id: number; name: string } | null;
  responsible_party?: { id: number; name: string } | null;
  // Procore uses "specification_section" on the API, not "spec_section"
  specification_section?: { id: number; label?: string | null; number?: string | null; description?: string | null } | null;
  spec_section?: { id: number; section_number?: string | null; description?: string | null } | null;
  drawing_ids?: number[] | null;
  project_id?: number | null;
  identifier?: string | null;
  list_template_name?: string | null;
  // Procore uses "due_at" not "due_date"
  due_at?: string | null;
  due_date?: string | null;
  // Stat counters — Procore's naming is *_item_count with item_count/item_total for totals
  item_count?: number | null;
  item_total?: number | null;
  conforming_item_count?: number | null;
  deficient_item_count?: number | null;
  na_item_count?: number | null;
  neutral_item_count?: number | null;
  yes_item_count?: number | null;
  not_inspected_item_count?: number | null;
  // Fallback names (older API)
  conforming_count?: number | null;
  deficient_count?: number | null;
  not_applicable_count?: number | null;
  neutral_count?: number | null;
  items_count?: number | null;
}

// ── API helpers ────────────────────────────────────────────────────────────

/**
 * Makes an authenticated GET request to the Procore REST API.
 * Pass extraHeaders for optional headers like Procore-Company-ID.
 */
async function procoreGet<T>(
  accessToken: string,
  path: string,
  params?: Record<string, string>,
  extraHeaders?: Record<string, string>
): Promise<T> {
  const url = new URL(`${PROCORE_BASE_URL}${path}`);
  if (params) {
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  }

  // GETs are safe to retry: back off on 429 (rate limit) and transient 5xx.
  const MAX_RETRIES = 3;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        ...extraHeaders,
      },
    });

    if (response.ok) return response.json() as Promise<T>;

    const retryable = response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
    if (retryable && attempt < MAX_RETRIES) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 15_000)
        : Math.min(1000 * 2 ** attempt, 8_000);
      console.warn(`[procore] ${response.status} on ${path} — retry ${attempt + 1}/${MAX_RETRIES} in ${delayMs}ms`);
      await response.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, delayMs));
      continue;
    }

    const error = await response.text();
    throw new Error(`Procore API error ${response.status} on ${path}: ${error}`);
  }
}

/**
 * Fetches every page of a paginated Procore list endpoint and concatenates
 * the results. Procore uses classic `page` + `per_page` pagination — we stop
 * as soon as a page returns fewer rows than the page size (i.e. the last
 * page). A hard safety cap prevents runaway loops if something goes wrong.
 */
export async function procoreGetAllPages<T>(
  accessToken: string,
  path: string,
  params?: Record<string, string>,
  extraHeaders?: Record<string, string>
): Promise<T[]> {
  const perPage = Number(params?.per_page ?? "100");
  const hardCap = 50; // 50 pages × 100 rows = 5,000 rows; plenty for one project.
  const all: T[] = [];

  for (let page = 1; page <= hardCap; page++) {
    const pageParams = { ...params, page: String(page), per_page: String(perPage) };
    const rows = await procoreGet<T[]>(accessToken, path, pageParams, extraHeaders);
    all.push(...rows);
    console.log(`[procore] ${path} page ${page}: ${rows.length} rows (cumulative ${all.length})`);
    if (rows.length < perPage) return all;
  }

  // Previously this stopped silently — make truncation visible in logs.
  console.error(`[procore] ${path}: hit the ${hardCap}-page cap (${all.length} rows) — results may be incomplete`);
  return all;
}

// ── Procore API calls ─────────────────────────────────────────────────────

/**
 * Returns the currently authenticated Procore user.
 */
export async function getProcoreUser(accessToken: string): Promise<ProcoreUser> {
  return procoreGet<ProcoreUser>(accessToken, "/rest/v1.0/me");
}

/**
 * Returns all companies the authenticated user belongs to.
 * This endpoint does NOT require a Procore-Company-Id header — use it for
 * initial company discovery before any other API calls.
 */
export async function getCompanies(accessToken: string): Promise<ProcoreCompany[]> {
  console.log("[procore] getCompanies: endpoint=/rest/v1.0/companies (no company header needed)");
  return procoreGet<ProcoreCompany[]>(accessToken, "/rest/v1.0/companies", {
    per_page: "100",
  });
}

/**
 * Returns all projects the user has access to within a company.
 *
 * The generic /rest/v1.0/projects endpoint requires company_id as BOTH:
 *   • a query parameter (?company_id=X)  — used for filtering
 *   • the Procore-Company-Id header      — used for access-control
 * Omitting the query param produces 400 "Missing Project or Company ID".
 */
export async function getProcoreProjects(
  accessToken: string,
  companyId: number
): Promise<ProcoreProject[]> {
  console.log(
    `[procore] getProcoreProjects: company_id=${companyId} ` +
    `endpoint=/rest/v1.0/projects?company_id=${companyId} ` +
    `header=Procore-Company-Id:${companyId}`
  );
  // Paginated: companies with more than 100 projects were silently truncated.
  return procoreGetAllPages<ProcoreProject>(
    accessToken,
    "/rest/v1.0/projects",
    { per_page: "100", company_id: String(companyId) },   // ← query param required
    { "Procore-Company-Id": String(companyId) }            // ← header also required
  );
}

/**
 * Returns inspections (a.k.a. checklist lists) for a project.
 *
 * NOTE: In Procore's UI this tool is called "Inspections", but in the REST API
 * the resource is named "checklist/lists". Calling `/projects/{id}/inspections`
 * returns 404 on production accounts — you must use `/checklist/lists`.
 *
 * We fetch all and filter by status + name prefix in the calling route,
 * because Procore's name filter isn't always available everywhere.
 */
export async function getInspections(
  accessToken: string,
  projectId: number,
  companyId: number
): Promise<ProcoreInspection[]> {
  console.log(
    `[procore] getInspections: project_id=${projectId} company_id=${companyId} ` +
    `header=Procore-Company-Id:${companyId}`
  );
  // NOTE: We intentionally do NOT pass filters[status]=closed here.
  // Procore's /checklist/lists endpoint sometimes silently returns 0 rows
  // when that filter is applied. We fetch everything and filter status +
  // name locally in the route — simpler and more reliable.
  //
  // Big projects often have >100 inspections, so we page through every
  // page via procoreGetAllPages rather than just taking page 1.
  return procoreGetAllPages<ProcoreInspection>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/checklist/lists`,
    { per_page: "100" },
    { "Procore-Company-Id": String(companyId) }
  );
}

/**
 * Returns full detail for one inspection (checklist list), including
 * responses (items) and attachments.
 *
 * Procore exposes the single-list endpoint at `/checklist/lists/{id}` — note
 * that it is NOT nested under `/projects/{project_id}/…` in v1.0.
 */
export async function getInspectionDetail(
  accessToken: string,
  projectId: number,
  inspectionId: number,
  companyId: number
): Promise<ProcoreInspection> {
  console.log(
    `[procore] getInspectionDetail: project_id=${projectId} inspection_id=${inspectionId} ` +
    `company_id=${companyId} header=Procore-Company-Id:${companyId}`
  );
  // view=extended returns sections + items + responses + attachments inline.
  // Without it Procore returns only the shell (name/status/dates) — no items,
  // no responses, no attachments — which is why reviews were scoring 18/100
  // instead of ~80/100.
  return procoreGet<ProcoreInspection>(
    accessToken,
    `/rest/v1.0/checklist/lists/${inspectionId}`,
    { project_id: String(projectId), view: "extended" },
    { "Procore-Company-Id": String(companyId) }
  );
}

/**
 * Returns detail for a single project (name, project_number, etc).
 */
export async function getProcoreProject(
  accessToken: string,
  projectId: number,
  companyId: number
): Promise<ProcoreProject> {
  console.log(
    `[procore] getProcoreProject: project_id=${projectId} company_id=${companyId}`
  );
  // Procore's single-project endpoint requires company_id as BOTH a query
  // param and the Procore-Company-Id header. Omitting the query param
  // produces 400 "Missing Project or Company ID" even though the header is
  // set — confirmed against Fleek's production tenant.
  return procoreGet<ProcoreProject>(
    accessToken,
    `/rest/v1.0/projects/${projectId}`,
    { company_id: String(companyId) },
    { "Procore-Company-Id": String(companyId) }
  );
}

/**
 * Fallback: fetches checklist items for an inspection as a separate endpoint.
 * Used when the extended view on /checklist/lists/{id} doesn't return the
 * items array (some older Procore tenants).
 */
export async function getInspectionItems(
  accessToken: string,
  projectId: number,
  inspectionId: number,
  companyId: number
): Promise<ProcoreInspectionItem[]> {
  console.log(
    `[procore] getInspectionItems: project_id=${projectId} inspection_id=${inspectionId}`
  );
  try {
    return await procoreGetAllPages<ProcoreInspectionItem>(
      accessToken,
      `/rest/v1.0/checklist/lists/${inspectionId}/list_items`,
      { project_id: String(projectId), per_page: "100" },
      { "Procore-Company-Id": String(companyId) }
    );
  } catch (err) {
    console.warn(`[procore] getInspectionItems fallback failed:`, err instanceof Error ? err.message : err);
    return [];
  }
}

/**
 * Downloads a file from a URL, handling both Procore API URLs (need auth)
 * and S3 presigned URLs (no auth header — adding one causes a 400).
 * Returns { buffer, filename, contentType }.
 */
export async function downloadFile(
  url: string,
  accessToken: string
): Promise<{ buffer: Buffer; filename: string; contentType: string }> {
  // S3 presigned URLs must NOT receive an Authorization header, and the token
  // must only ever go to real Procore hosts (parsed hostname, not substring).
  if (!isSafeFetchUrl(url)) {
    throw new Error(`Download blocked: unsafe URL ${url.slice(0, 80)}`);
  }
  const needsAuth = shouldSendProcoreAuth(url);

  const response = await fetch(url, {
    headers: needsAuth ? { Authorization: `Bearer ${accessToken}` } : {},
  });

  if (!response.ok) {
    throw new Error(`Download failed (${response.status}): ${url.slice(0, 80)}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());

  // Extract filename from Content-Disposition, fall back to URL path
  const cd = response.headers.get("content-disposition") ?? "";
  const cdMatch = cd.match(/filename[^;=\n]*=["']?([^"'\n;]+)["']?/i);
  const urlFilename = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "attachment");
  const filename = cdMatch?.[1]?.trim() ?? urlFilename;

  const contentType = response.headers.get("content-type")?.split(";")[0].trim() ?? "";

  return { buffer, filename, contentType };
}

// ─── Bulk ITP builder — read helpers ─────────────────────────────────────────
// Everything below supports the bulk ITP builder. All read-only.
// Design brief: docs/BULK-ITP-BUILDER-DESIGN.md
// Endpoint research: docs/PROCORE-BULK-ITP-API.md
//
// Two rules carried through from that research:
//   • Always page. Bondi has >100 locations and a single page silently truncates.
//   • Never match on names. Callers select by id.

/** A project-level checklist (inspection) template. NOT a company template. */
export interface ProcoreChecklistTemplate {
  id: number;
  name: string;
  description?: string | null;
  inspection_type?: { id: number; name: string } | null;
  trade?: { id: number; name: string } | null;
  item_count?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * A node in a project's location tree.
 *
 * `name` is the full breadcrumb path joined with ">" and no spaces around the
 * separator, e.g. "A Ground Floor>Wellington>G. 01>Bath".
 * `node_name` is just the leaf, e.g. "Bath".
 */
export interface ProcoreLocation {
  id: number;
  name: string;
  node_name: string;
  parent_id: number | null;
  code: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * An Action Plan ("tracker").
 *
 * NOTE: the display name is `title`, not `name`. Action Plans, their sections
 * and their items all use `title` — confirmed against live data 28 Aug 2026.
 * There is no `name` field on any of them.
 */
export interface ProcoreActionPlan {
  id: number;
  title: string;
  number?: number | null;
  status?: string | null;
  plan_type?: { id: number; name: string } | null;
  location?: { id: number; name: string } | null;
  manager?: { id: number; name: string } | null;
  total_item_count?: number | null;
  closed_item_count?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface ProcoreActionPlanSection {
  id: number;
  plan_id: number;
  title: string | null;
  position: number | null;
}

export interface ProcoreActionPlanItem {
  id: number;
  plan_id: number;
  plan_section_id: number;
  title: string;
  description?: string | null;
  position?: number | null;
  status?: { id?: number; name?: string } | null;
}

/**
 * "An inspection of this template is required on this plan item."
 * Note the payload carries the TEMPLATE id, not a specific inspection.
 */
export interface ProcoreTestRecordRequest {
  id: number;
  plan_id: number;
  plan_item_id: number;
  type: string;                                    // "checklist" for inspections
  payload: { checklist_template_id?: number } | null;
  plan_test_records_count?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * "This specific inspection satisfies that request."
 * `payload.checklist_id` is the individual inspection — this is the actual link.
 */
export interface ProcoreTestRecord {
  id: number;
  plan_id: number;
  plan_item_id: number;
  plan_test_record_request_id: number;
  type: string;
  payload: { checklist_id?: number; checklist_template_id?: number } | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * Returns the PROJECT-level checklist templates for a project.
 *
 * These are the copies carrying project-specific customisation (the wet areas
 * added to ITP-011, the elevations added to ITP-014). Inspections must be
 * created from these, never from the company template, or they come out
 * without the project-specific items.
 */
export async function getProjectChecklistTemplates(
  accessToken: string,
  projectId: number,
  companyId: number
): Promise<ProcoreChecklistTemplate[]> {
  console.log(`[procore] getProjectChecklistTemplates: project_id=${projectId} company_id=${companyId}`);
  return procoreGetAllPages<ProcoreChecklistTemplate>(
    accessToken,
    `/rest/v1.1/projects/${projectId}/checklist/list_templates`,
    { per_page: "100" },
    { "Procore-Company-Id": String(companyId) }
  );
}

/**
 * Returns every location on a project, flat, with parent_id for tree building.
 *
 * Paged deliberately — Bondi has well over 100 locations and a single
 * unpaginated call truncates part way through the first apartment.
 */
export async function getProjectLocations(
  accessToken: string,
  projectId: number,
  companyId: number
): Promise<ProcoreLocation[]> {
  console.log(`[procore] getProjectLocations: project_id=${projectId} company_id=${companyId}`);
  return procoreGetAllPages<ProcoreLocation>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/locations`,
    { per_page: "100" },
    { "Procore-Company-Id": String(companyId) }
  );
}

/** Returns all Action Plans ("trackers") on a project. */
export async function getActionPlans(
  accessToken: string,
  projectId: number,
  companyId: number
): Promise<ProcoreActionPlan[]> {
  console.log(`[procore] getActionPlans: project_id=${projectId} company_id=${companyId}`);
  return procoreGetAllPages<ProcoreActionPlan>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/action_plans/plans`,
    { per_page: "100", company_id: String(companyId) },
    { "Procore-Company-Id": String(companyId) }
  );
}

/** Returns the sections of one Action Plan. */
export async function getActionPlanSections(
  accessToken: string,
  projectId: number,
  planId: number,
  companyId: number
): Promise<ProcoreActionPlanSection[]> {
  return procoreGetAllPages<ProcoreActionPlanSection>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/action_plans/plan_sections`,
    { per_page: "100", "filters[plan_id]": String(planId) },
    { "Procore-Company-Id": String(companyId) }
  );
}

/** Returns the items (rows) of one Action Plan. */
export async function getActionPlanItems(
  accessToken: string,
  projectId: number,
  planId: number,
  companyId: number
): Promise<ProcoreActionPlanItem[]> {
  return procoreGetAllPages<ProcoreActionPlanItem>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/action_plans/plan_items`,
    { per_page: "100", "filters[plan_id]": String(planId) },
    { "Procore-Company-Id": String(companyId) }
  );
}

/** Returns the test record requests on one Action Plan. */
export async function getTestRecordRequests(
  accessToken: string,
  projectId: number,
  planId: number,
  companyId: number
): Promise<ProcoreTestRecordRequest[]> {
  return procoreGetAllPages<ProcoreTestRecordRequest>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/action_plans/plan_test_record_requests`,
    { per_page: "100", "filters[plan_id]": String(planId) },
    { "Procore-Company-Id": String(companyId) }
  );
}

/** Returns the test records (actual inspection links) on one Action Plan. */
export async function getTestRecords(
  accessToken: string,
  projectId: number,
  planId: number,
  companyId: number
): Promise<ProcoreTestRecord[]> {
  return procoreGetAllPages<ProcoreTestRecord>(
    accessToken,
    `/rest/v1.0/projects/${projectId}/action_plans/plan_test_records`,
    { per_page: "100", "filters[plan_id]": String(planId) },
    { "Procore-Company-Id": String(companyId) }
  );
}

// ─── Writes ───────────────────────────────────────────────────────────────────
// Kept deliberately small. Everything here creates real records on a live
// Procore project, so each function does one thing and returns what Procore
// actually gave back, never a bare success flag.

/**
 * POSTs JSON to Procore and returns the parsed body.
 * Throws with the response text on any non-2xx so callers cannot mistake a
 * failure for a success.
 */
async function procorePost<T>(
  accessToken: string,
  path: string,
  body: unknown,
  extraHeaders?: Record<string, string>
): Promise<T> {
  const url = `${PROCORE_BASE_URL}${path}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(`Procore API error ${response.status} on POST ${path}: ${text.slice(0, 600)}`);
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Procore returned ${response.status} on POST ${path} but the body was not JSON: ${text.slice(0, 300)}`);
  }
}

export interface CreateInspectionInput {
  /** Project-level template id. Never a company template id. */
  list_template_id: number;
  /** Location the inspection is attached to. */
  location_id?: number;
  /**
   * Free-text description. Usually the apartment code, e.g. "B201" — every
   * inspection from one template shares its name, so the description and the
   * location are what tell them apart in the register.
   */
  description?: string;
  /** ISO date, e.g. "2026-08-28". */
  inspection_date?: string;
  inspection_type_id?: number;
  trade_id?: number;
  responsible_contractor_id?: number;
  inspector_ids?: number[];
  due_at?: string;
}

/**
 * Creates one inspection from a project template.
 *
 * There is no name field — the inspection inherits the template's name, which
 * is what keeps the register grouped under a single heading. See
 * docs/PROCORE-BULK-ITP-API.md.
 */
export async function createInspectionFromTemplate(
  accessToken: string,
  projectId: number,
  companyId: number,
  input: CreateInspectionInput
): Promise<ProcoreInspection> {
  const { list_template_id, ...listFields } = input;

  const body: Record<string, unknown> = {
    list_template_id,
    list: Object.fromEntries(
      Object.entries(listFields).filter(([, v]) => v !== undefined && v !== null)
    ),
  };

  console.log(
    `[procore] createInspectionFromTemplate: project_id=${projectId} ` +
    `template=${list_template_id} location=${input.location_id ?? "none"}`
  );

  return procorePost<ProcoreInspection>(
    accessToken,
    `/rest/v1.1/projects/${projectId}/checklist/lists`,
    body,
    { "Procore-Company-Id": String(companyId) }
  );
}

/**
 * Updates an existing inspection. Only the fields supplied are changed.
 *
 * Used to set descriptions on inspections after creation — the apartment code,
 * for example. Item lists cannot be changed this way; those are fixed at
 * creation from the template.
 */
export async function updateInspection(
  accessToken: string,
  projectId: number,
  companyId: number,
  inspectionId: number,
  fields: { description?: string; inspection_date?: string; due_at?: string }
): Promise<ProcoreInspection> {
  const url = `${PROCORE_BASE_URL}/rest/v1.1/projects/${projectId}/checklist/lists/${inspectionId}`;
  const response = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Procore-Company-Id": String(companyId),
    },
    body: JSON.stringify({ list: fields }),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Procore API error ${response.status} on PATCH checklist/lists/${inspectionId}: ${text.slice(0, 500)}`);
  }
  try {
    return JSON.parse(text) as ProcoreInspection;
  } catch {
    throw new Error(`Procore returned ${response.status} but the body was not JSON: ${text.slice(0, 300)}`);
  }
}
