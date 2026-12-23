// ─── GET /api/auth/me ─────────────────────────────────────────────────────
// Returns the currently authenticated Procore user, or 401 if not logged in.
// The frontend uses this to show/hide the "Connect to Procore" button.
//
// Also keeps the session alive: it is called on every page load (GlobalNav),
// so it extends the sliding holdpoint_session cookie. A browser still on the
// old procore_access_token cookie is NOT upgraded to a session (that would
// turn a 90-minute token into a permanent login); it signs in again once.

import { NextResponse } from "next/server";
import { getProcoreUser } from "@/lib/procore";
import { readSession, resolveAccessToken } from "@/lib/resolve-token";
import { clearAuthCookies, sessionNeedsRefresh, writeSessionCookie } from "@/lib/session";
import { stillAllowed } from "@/lib/access-policy";

export async function GET() {
  const session = await readSession();
  const accessToken = await resolveAccessToken();
  if (!accessToken) {
    // Don't clear the session here: getValidToken also returns null on a
    // brief Supabase/Procore outage, and the session must survive those.
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  let user: Awaited<ReturnType<typeof getProcoreUser>>;
  try {
    user = await getProcoreUser(accessToken);
  } catch (err) {
    console.error("[auth/me] Failed to fetch user:", err instanceof Error ? err.message : err);
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  // Login policy is re-checked after sign-in too (lib/access-policy.ts).
  if (!(await stillAllowed(accessToken, user.login ?? ""))) {
    const denied = NextResponse.json({ authenticated: false, error: "access_removed" }, { status: 403 });
    clearAuthCookies(denied.cookies);
    return denied;
  }

  const res = NextResponse.json({ authenticated: true, user });

  // Slide the session. The original login time (authAt) is kept, so a
  // revocation ("signed out before X") still applies to renewed cookies.
  if (session && sessionNeedsRefresh(session)) writeSessionCookie(res.cookies, session.userId, session.authAt);

  return res;
}
