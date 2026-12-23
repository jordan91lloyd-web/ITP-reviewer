// ─── resolveAccessToken ────────────────────────────────────────────────────
// Auth helper for API routes: returns a valid Procore access token for the
// caller, or null.
//
//   1. holdpoint_session cookie (signed, see session.ts) → the token store's
//      token for that Procore user, refreshed there when it expires. This is
//      how browser sessions stay signed in indefinitely.
//   2. Legacy: a raw procore_access_token cookie, used as-is. Kept for
//      browsers that signed in before sessions existed (until it expires) and
//      for internal scripts (calibrate-scoring, screenshot-auth) that pass a
//      token as a cookie.
//
// SECURITY: there is deliberately NO fallback to a stored/pinned user's token.
// A request without its own session must be rejected — falling back let any
// anonymous request act as the pinned user. The session cookie only ever maps
// to the user it was issued to after Procore login (see /api/auth/callback).
//
// Usage in a route:
//   const token = await resolveAccessToken();
//   if (!token) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

import { cookies } from "next/headers";
import { decodeSession, SESSION_COOKIE, tokenStoreCompanyId, type Session } from "@/lib/session";
import { getValidToken } from "@/lib/token-store";
import { sessionNotRevoked } from "@/lib/session-revocation";

/**
 * The caller's verified session, or null: signature, age, company, and not
 * revoked (lib/session-revocation.ts, cached ~60 s). No Procore call.
 */
export async function readSession(): Promise<Session | null> {
  let s: Session | null;
  try {
    const cookieStore = await cookies();
    s = decodeSession(cookieStore.get(SESSION_COOKIE)?.value);
  } catch {
    // cookies() throws outside of a request context — ignore
    return null;
  }
  // A session minted for another company key is not valid here.
  if (!s || s.companyId !== tokenStoreCompanyId()) return null;
  return (await sessionNotRevoked(s)) ? s : null;
}

/**
 * Returns the caller's Procore access token, or null.
 */
export async function resolveAccessToken(): Promise<string | null> {
  const session = await readSession();
  if (session) {
    // A valid session whose stored token is gone or dead is signed out:
    // don't fall through to a legacy cookie for a different identity.
    return getValidToken(session.companyId, session.userId);
  }
  try {
    const cookieStore = await cookies();
    const cookieToken = cookieStore.get("procore_access_token")?.value;
    if (cookieToken) return cookieToken;
  } catch {
    // cookies() throws outside of a request context — ignore
  }
  return null;
}
