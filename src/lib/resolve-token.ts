// ─── resolveAccessToken ────────────────────────────────────────────────────
// Auth helper for API routes: returns the caller's own Procore access token
// from the browser session cookie (procore_access_token), or null.
//
// SECURITY: there is deliberately NO fallback to a stored/pinned user's token.
// A request without a session cookie must be rejected — falling back let any
// anonymous request act as the pinned user. Background jobs that need a stored
// token (bulk queue, MCP tools) call getValidToken() directly with an explicit
// user id, and pass the token on to internal routes as a cookie.
//
// Usage in a route:
//   const token = await resolveAccessToken();
//   if (!token) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

import { cookies } from "next/headers";

/**
 * Returns the caller's Procore access token from the session cookie, or null.
 */
export async function resolveAccessToken(): Promise<string | null> {
  try {
    const cookieStore = await cookies();
    const cookieToken = cookieStore.get("procore_access_token")?.value;
    if (cookieToken) return cookieToken;
  } catch {
    // cookies() throws outside of a request context — ignore
  }
  return null;
}
