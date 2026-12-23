// ─── Holdpoint browser session ────────────────────────────────────────────────
// The browser holds ONE long-lived, signed, httpOnly cookie that says which
// Procore user (and company) it belongs to. It holds no Procore tokens.
//
// Procore tokens live only in Supabase `procore_tokens` (token-store.ts), the
// single owner of each user's refresh token. Procore refresh tokens are
// single-use: when the browser cookie and the token store each held a copy,
// whichever side refreshed first logged the other out (web app vs Claude
// connector). With one owner, the web app and the MCP connector share the
// same chain and both stay signed in indefinitely.
//
// The cookie is an HMAC over { user, company, issued-at, signed-in-at,
// session id }, keyed from an existing server secret (no new env var). It is
// re-issued on use (sliding), so it only lapses after SESSION_MAX_AGE_S
// without a visit. The session id (sid) and signed-in time (authAt) survive
// re-issue, which is what makes server-side revocation work (see
// session-revocation.ts): Disconnect revokes this sid (this browser, and any
// copy of its cookie); an admin can sign a user out everywhere with
// holdpoint_user_sessions.valid_after.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";

export const SESSION_COOKIE = "holdpoint_session";
/** 400 days — the longest cookie lifetime Chrome allows. Sliding. */
export const SESSION_MAX_AGE_S = 400 * 24 * 3600;
/** Re-issue the cookie (extend it) once it is older than this. */
export const SESSION_REFRESH_AFTER_S = 24 * 3600;

/** Cookies the old cookie-token login used. Cleared on login/logout. */
export const LEGACY_AUTH_COOKIES = ["procore_access_token", "procore_refresh_token", "procore_token_expires_at"] as const;

export interface Session {
  /** Procore user id */
  userId: string;
  /** Company id the token store row is keyed by (see tokenStoreCompanyId) */
  companyId: string;
  /** Issued-at, unix seconds (reset on every sliding re-issue) */
  iat: number;
  /** When the user signed in with Procore, unix ms (kept across re-issue) */
  authAt: number;
  /** Random id of this browser session (kept across re-issue) */
  sid: string;
}

/** Company key for procore_tokens rows — the same one the MCP server uses. */
export function tokenStoreCompanyId(): string {
  return process.env.FLEEK_COMPANY_ID || "default";
}

function key(): string {
  const base = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured (needed to sign sessions).");
  // Derived, never the raw key; distinct from the MCP confirm-token derivation.
  return createHash("sha256").update(`holdpoint-session-v1:${base}`).digest("hex");
}

function sign(payload: string): string {
  return createHmac("sha256", key()).update(payload).digest("base64url");
}

export function encodeSession(s: Session): string {
  const payload = Buffer.from(JSON.stringify({ u: s.userId, c: s.companyId, i: s.iat, a: s.authAt, s: s.sid })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** Verify and decode a session cookie value. Null if missing, tampered or expired. */
export function decodeSession(value: string | undefined | null, nowS = Math.floor(Date.now() / 1000)): Session | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0 || dot !== value.lastIndexOf(".")) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(payload);
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; c?: unknown; i?: unknown; a?: unknown; s?: unknown };
    if (typeof p.u !== "string" || !/^\d+$/.test(p.u)) return null;
    if (typeof p.c !== "string" || !p.c) return null;
    if (typeof p.i !== "number" || !Number.isFinite(p.i)) return null;
    if (p.i > nowS + 300 || nowS - p.i > SESSION_MAX_AGE_S) return null;
    if (typeof p.a !== "number" || !Number.isFinite(p.a) || p.a > (nowS + 300) * 1000) return null;
    if (typeof p.s !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(p.s)) return null;
    return { userId: p.u, companyId: p.c, iat: p.i, authAt: p.a, sid: p.s };
  } catch {
    return null;
  }
}

/** A session for this user. Pass the existing session as `from` to slide it (keeps authAt and sid). */
export function newSession(
  userId: string,
  from?: { authAt: number; sid: string },
  nowS = Math.floor(Date.now() / 1000),
): Session {
  return {
    userId,
    companyId: tokenStoreCompanyId(),
    iat: nowS,
    authAt: from?.authAt ?? Date.now(),
    sid: from?.sid ?? randomBytes(18).toString("base64url"),
  };
}

/** True when the cookie should be re-issued to extend it. */
export function sessionNeedsRefresh(s: Session, nowS = Math.floor(Date.now() / 1000)): boolean {
  return nowS - s.iat > SESSION_REFRESH_AFTER_S;
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge: SESSION_MAX_AGE_S,
    path: "/",
  };
}

/** Minimal cookie-store shape shared by next/headers cookies() and NextResponse.cookies. */
interface CookieWriter {
  set(name: string, value: string, options: ReturnType<typeof sessionCookieOptions>): unknown;
  delete(name: string): unknown;
}

/**
 * Set a session cookie for this Procore user and clear the legacy token
 * cookies. Without `from` it's a fresh login (new sid, authAt now); pass the
 * existing session to slide it.
 */
export function writeSessionCookie(store: CookieWriter, userId: string, from?: { authAt: number; sid: string }): void {
  store.set(SESSION_COOKIE, encodeSession(newSession(userId, from)), sessionCookieOptions());
  for (const name of LEGACY_AUTH_COOKIES) store.delete(name);
}

export function clearAuthCookies(store: CookieWriter): void {
  store.delete(SESSION_COOKIE);
  for (const name of LEGACY_AUTH_COOKIES) store.delete(name);
}
