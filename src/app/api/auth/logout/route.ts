// ─── GET /api/auth/logout ─────────────────────────────────────────────────
// Signs this browser out: clears the session (and any legacy token cookies)
// and redirects to the homepage.
//
// The session is also revoked on the server (lib/session-revocation.ts), so
// a copy of this browser's cookie stops working too. The user's other
// browsers stay signed in.
//
// It deliberately does NOT delete the user's tokens from the token store:
// the Claude connector (MCP) uses them, and signing out of the website must
// not cut Claude off on the user's other devices. To stop Claude's access,
// remove the connector in Claude's settings.

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { logAuditEvent, resolveAuditUser, AUDIT_ACTIONS } from "@/lib/audit";
import { readSession, resolveAccessToken } from "@/lib/resolve-token";
import { revokeAllSessionsBefore, revokeSession } from "@/lib/session-revocation";
import { clearAuthCookies } from "@/lib/session";

export async function GET(request: NextRequest) {
  // Capture identity before clearing cookies
  const session = await readSession();
  const accessToken = (await resolveAccessToken()) ?? undefined;
  if (session) {
    // Retry a failed write; if it still fails, sign this user out on every
    // browser instead, so a copy of the cookie can't outlive the logout.
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      if (i) await new Promise((r) => setTimeout(r, 300 * i));
      ok = await revokeSession(session);
    }
    if (!ok && !(await revokeAllSessionsBefore(session.companyId, session.userId))) {
      console.error("[auth/logout] Could not revoke the session on the server; only this browser's cookie was cleared");
    }
  }
  const fleekId = process.env.FLEEK_COMPANY_ID ?? "unknown";

  const cookieStore = await cookies();
  clearAuthCookies(cookieStore);
  cookieStore.delete("holdpoint_user_email");

  console.log("[auth/logout] Browser session cleared");

  void resolveAuditUser(accessToken).then(auditUser =>
    logAuditEvent({ ...auditUser, company_id: fleekId, action: AUDIT_ACTIONS.LOGOUT })
  );

  return NextResponse.redirect(new URL("/", request.url));
}
