// ─── Checks on what a signed-in user may reach ───────────────────────────────
// Holdpoint serves one company. A company id sent by the browser is only ever
// accepted when it is that company; and a change to a review needs the caller
// to be able to see the review's project in Procore.

import { NextResponse } from "next/server";
import { PROCORE_BASE_URL } from "./procore";

/** A 403 when `sent` is not Holdpoint's own company; null when it is. */
export function wrongCompany(sent: unknown): NextResponse | null {
  const own = process.env.FLEEK_COMPANY_ID ?? "";
  if (own && String(sent ?? "") === own) return null;
  return NextResponse.json({ error: "That company is not available to this account." }, { status: 403 });
}

/** Whether this Procore token can see the project: yes, no, or unknown (Procore did not answer). */
export async function projectAccess(accessToken: string, projectId: number | string): Promise<"yes" | "no" | "unknown"> {
  const company = process.env.FLEEK_COMPANY_ID ?? "";
  try {
    const res = await fetch(`${PROCORE_BASE_URL}/rest/v1.0/projects/${encodeURIComponent(String(projectId))}?company_id=${encodeURIComponent(company)}`, {
      headers: { Authorization: `Bearer ${accessToken}`, "Procore-Company-Id": company },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return "yes";
    if ([401, 403, 404].includes(res.status)) return "no";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * For a change to a review: a response to return when the caller cannot see
 * the review's project (403) or Procore could not say (503); null to carry on.
 * A review with no project (a manual upload) is not checked.
 */
export async function projectRefusal(accessToken: string, projectId: unknown): Promise<NextResponse | null> {
  if (projectId === null || projectId === undefined || projectId === "") return null;
  const access = await projectAccess(accessToken, String(projectId));
  if (access === "yes") return null;
  if (access === "no") return NextResponse.json({ error: "You do not have access to this review's project in Procore." }, { status: 403 });
  return NextResponse.json({ error: "Could not confirm your access to this project with Procore. Nothing was changed. Try again shortly." }, { status: 503 });
}
