// ─── Ongoing access policy ────────────────────────────────────────────────────
// Who may use Holdpoint: the email allowlist (ALLOWED_EMAILS, else
// ALLOWED_EMAIL_DOMAINS) and membership of the Fleek company in Procore
// (FLEEK_COMPANY_ID).
//
// Checked at login (/api/auth/callback), connector approval (/oauth/authorize
// GET + POST) and connector code exchange. Sessions and connector tokens last
// indefinitely, so it is re-checked afterwards too: on every API request
// (requirePermission / requireAuth, /api/auth/me, /api/permissions) and on
// every connector token refresh. Someone
// taken off the allowlist or out of the company loses access within
// MEMBERSHIP_TTL_MS at most (the allowlist part is immediate on redeploy).
//
// Never throws. A Procore outage doesn't lock people out: an unknown
// membership result counts as allowed and is retried soon.

import { createHash } from "crypto";
import { getCompanies } from "@/lib/procore";
import { after } from "next/server";
import { getValidToken, hasStoredToken } from "@/lib/token-store";
import { verifiedEmailForToken } from "@/lib/verified-identity";
import { tokenStoreCompanyId } from "@/lib/session";

export type EmailRule = "no_allowlist" | "email_allowlist" | "domain_allowlist";

/** Pure allowlist check against the env configuration. */
export function emailAllowed(email: string): { allowed: boolean; rule: EmailRule } {
  const e = (email ?? "").toLowerCase().trim();
  const emailsRaw = (process.env.ALLOWED_EMAILS ?? "").trim();
  const domainsRaw = (process.env.ALLOWED_EMAIL_DOMAINS ?? "").trim();

  if (emailsRaw) {
    const set = new Set(emailsRaw.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
    return { allowed: !!e && set.has(e), rule: "email_allowlist" };
  }
  if (domainsRaw) {
    const domains = new Set(domainsRaw.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
    const at = e.lastIndexOf("@");
    return { allowed: at > 0 && domains.has(e.slice(at + 1)), rule: "domain_allowlist" };
  }
  return { allowed: true, rule: "no_allowlist" };
}

const MEMBERSHIP_TTL_MS = 6 * 3600 * 1000;
const UNKNOWN_RETRY_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 1000;
const membership = new Map<string, { member: boolean; until: number }>();

/**
 * Is the token's user still in the Fleek company in Procore? Cached per
 * user key (falls back to a token hash). Null when Procore couldn't say.
 */
export async function isCompanyMember(token: string, userKey?: string): Promise<boolean | null> {
  const companyId = process.env.FLEEK_COMPANY_ID;
  if (!companyId) return true; // dev: no company gate configured (same as the callback)

  const key = userKey ?? createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  const hit = membership.get(key);
  if (hit && hit.until > now) return hit.member;

  try {
    const companies = await getCompanies(token);
    const member = companies.some((c) => String(c.id) === companyId);
    if (membership.size >= MAX_ENTRIES) membership.clear();
    membership.set(key, { member, until: now + MEMBERSHIP_TTL_MS });
    return member;
  } catch (err) {
    console.warn("[access-policy] company membership check failed:", err instanceof Error ? err.message : err);
    membership.set(key, { member: true, until: now + UNKNOWN_RETRY_MS });
    return null;
  }
}

/**
 * Still allowed to use Holdpoint? Allowlist (immediate) + company
 * membership (cached). Unknown membership counts as allowed.
 */
export async function stillAllowed(token: string, email: string): Promise<boolean> {
  if (!emailAllowed(email).allowed) return false;
  return (await isCompanyMember(token, email)) !== false;
}

/**
 * Access check for a Procore user by id (connector token endpoint), using
 * their stored Procore token.
 *   denied  — not on the allowlist, not in the company, or no stored tokens
 *             at all (an admin removed the procore_tokens row; logout keeps it)
 *   unknown — Procore or Supabase can't answer in timeoutMs. The refresh
 *             goes ahead, so a slow Procore never holds up or breaks Claude.
 * getValidToken may be partway through a single-use Procore refresh when the
 * time runs out, so it is never abandoned: after() keeps the function alive
 * until it has finished and saved the new pair.
 */
export async function userAccessCheck(procoreUserId: string, timeoutMs = 3000): Promise<"allowed" | "denied" | "unknown"> {
  const companyId = tokenStoreCompanyId();
  const tokenP = getValidToken(companyId, procoreUserId).catch(() => null);
  keepAlive(tokenP);
  const check = (async (): Promise<"allowed" | "denied" | "unknown"> => {
    const token = await tokenP;
    if (!token) return (await hasStoredToken(companyId, procoreUserId)) === false ? "denied" : "unknown";
    const email = await verifiedEmailForToken(token);
    if (!email) return "unknown";
    if (!emailAllowed(email).allowed) return "denied";
    const member = await isCompanyMember(token, email);
    return member === false ? "denied" : member === true ? "allowed" : "unknown";
  })().catch(() => "unknown" as const);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"unknown">((resolve) => {
    timer = setTimeout(() => resolve("unknown"), timeoutMs);
  });
  try {
    return await Promise.race([check, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Let work finish after the response is sent (no-op outside a request). */
function keepAlive(p: Promise<unknown>): void {
  try {
    after(() => p);
  } catch {
    // Not inside a request (tests, scripts): the caller's process stays up anyway.
  }
}

/** Test hook. */
export function _resetAccessPolicyCache(): void {
  membership.clear();
}
