// ─── GET /api/auth/logout ─────────────────────────────────────────────────
// Signs this browser out: clears the session (and any legacy token cookies)
// and redirects to the homepage.
//
// Signs the user out of the website on EVERY browser (server-side revocation,
// lib/session-revocation.ts), so a copied session cookie stops working too.
//
// It deliberately does NOT delete the user's tokens from the token store:
// the Claude connector (MCP) uses them, and signing out of the website must
// not cut Claude off on the user's other devices. To stop Claude's access,
// remove the connector in Claude's settings.

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { logAuditEvent, resolveAuditUser, AUDIT_ACTIONS } from "@/lib/audit";
import { readSession, resolveAccessToken } from "@/lib/resolve-token";
import { revokeSessionsBefore } from "@/lib/session-revocation";
import { clearAuthCookies } from "@/lib/session";

export async function GET(request: NextRequest) {
  // Capture identity before clearing cookies
  const session = await readSession();
  const accessToken = (await resolveAccessToken()) ?? undefined;
  if (session) await revokeSessionsBefore(session.companyId, session.userId);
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
