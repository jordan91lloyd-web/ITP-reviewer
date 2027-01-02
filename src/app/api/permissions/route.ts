// ─── GET /api/permissions ─────────────────────────────────────────────────────
// The signed-in user's access to each part of Holdpoint (lib/permissions.ts).
// The dashboard uses it to decide which tabs to show. There is nothing to
// edit: the per-user permission screen was removed in Jan 2027.

import { NextResponse } from "next/server";
import { resolveAccessToken } from "@/lib/resolve-token";
import { verifiedEmailForToken } from "@/lib/verified-identity";
import { stillAllowed } from "@/lib/access-policy";
import { getUserPermissions, MODULES } from "@/lib/permissions";

const COMPANY_ID = process.env.FLEEK_COMPANY_ID ?? "";

export async function GET() {
  const accessToken = await resolveAccessToken();
  if (!accessToken) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  // SECURITY: identity always comes from Procore /me for the caller's own token.
  const email = await verifiedEmailForToken(accessToken);
  if (!email) {
    return NextResponse.json({ error: "Could not identify user" }, { status: 401 });
  }
  // Login policy re-checked after sign-in (lib/access-policy.ts).
  if (!(await stillAllowed(accessToken, email))) {
    return NextResponse.json({ error: "Your access to Holdpoint has been removed" }, { status: 403 });
  }

  const perms = await getUserPermissions(COMPANY_ID, email);
  return NextResponse.json({ user: perms.user, permissions: perms.permissions, modules: MODULES });
}
