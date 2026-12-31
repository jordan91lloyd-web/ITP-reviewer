// ─── Who may use the cost report store through the Claude connector ──────────
// The store holds every job's financials, so each tool call is checked against
// the caller's Holdpoint permission for the `cost_reports` module. The caller
// is whoever Procore says the connector's token belongs to (never a value from
// the request), the same rule the web app uses. Fails closed.

import type { ToolContext } from "../mcp/core/context";
import { ToolError } from "../mcp/core/errors";
import { checkPermission, type AccessLevel } from "../permissions";

export const COST_REPORTS_MODULE = "cost_reports";

export async function requireCostReports(ctx: ToolContext, level: AccessLevel): Promise<{ email: string }> {
  const procore = await ctx.procore();
  const me = await procore.get<{ id?: number; login?: string }>("/rest/v1.0/me");
  const email = (me?.login ?? "").toLowerCase().trim();
  if (!email) throw new ToolError("Could not confirm who this connector is signed in as in Procore.", "Run whoami, and sign in to Holdpoint again if it fails.");
  const ok = await checkPermission(String(ctx.companyId), email, COST_REPORTS_MODULE, level);
  if (!ok) {
    throw new ToolError(
      `${email} does not have ${level} access to Cost Reports in Holdpoint.`,
      "A Holdpoint admin can grant it on the Permissions page (module: Cost Reports).",
    );
  }
  return { email };
}
