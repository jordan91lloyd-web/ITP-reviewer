// ─── POST /api/cost-reports/capture — the month-end run, one job at a time ───
// Reads one project's cost report from Procore and saves it in Holdpoint as a
// new draft version, exactly as the capture_cost_report tool does (the same
// collectCostReport and saveCapture). With dry_run it reads and checks but
// saves nothing, and answers whether the month looks reconciled.
//
// This is the one Cost Reports route that reads Procore. It uses the caller's
// own Procore token (never a stored or pinned user's), only ever reads, and
// needs edit access to Cost Reports. The tab calls it once per job, one after
// another, from the browser.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { AUDIT_ACTIONS, logAuditEvent } from "@/lib/audit";
import { companyIdFromEnv, type ToolContext } from "@/lib/mcp/core/context";
import { ProcoreClient } from "@/lib/mcp/core/procore-client";
import { ToolError, describeError } from "@/lib/mcp/core/errors";
import { collectCostReport } from "@/lib/mcp/tools/cost-capture";
import { readinessOfCapture } from "@/lib/mcp/tools/cost-store";
import { CostStoreError, expectedCounts, saveCapture } from "@/lib/cost-report-store/store";
import { badRequest } from "@/lib/cost-report-store/web";

export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "edit");
  if (auth.error) return auth.error;
  const body = (await request.json().catch(() => null)) as { project_id?: unknown; report_month?: unknown; as_of?: unknown; dry_run?: unknown } | null;
  const projectId = Number(body?.project_id);
  const month = typeof body?.report_month === "string" ? body.report_month : "";
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return badRequest("project_id is required");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return badRequest("report_month must be YYYY-MM");
  if (body?.as_of !== undefined && body.as_of !== null && typeof body.as_of !== "string") return badRequest("as_of must be a snapshot name or id");
  const dryRun = body?.dry_run === true;

  const companyId = companyIdFromEnv();
  const client = new ProcoreClient(auth.token, companyId);
  const ctx: ToolContext = { procoreUserId: null, authPath: "oauth", companyId, procore: async () => client, procoreStats: () => ({ ...client.stats }) };
  try {
    const capture = await collectCostReport(ctx, { projectId, reportMonth: month, asOf: (body?.as_of as string | null | undefined) ?? null });
    const want = expectedCounts(capture);
    const saved = dryRun ? null : await saveCapture(String(companyId), capture, { email: auth.email, procoreUserId: null });
    const name = capture.project.name ?? `project ${projectId}`;
    if (saved) {
      void logAuditEvent({
        company_id: String(companyId),
        user_id: auth.email,
        user_name: auth.email,
        user_email: auth.email,
        action: AUDIT_ACTIONS.COST_REPORT_CAPTURED,
        entity_type: "project",
        entity_id: saved.id,
        entity_name: `${name} cost report ${month} v${saved.version}`,
        project_id: String(projectId),
        details: { report_month: month, version: saved.version, complete: capture.completeness.complete, from: "cost reports tab" },
      });
    }
    return NextResponse.json({
      saved: !!saved,
      report_id: saved?.id ?? null,
      version: saved?.version ?? null,
      project: capture.project,
      report_month: month,
      budget_figures_from: capture.as_of_snapshot ? `snapshot "${capture.as_of_snapshot.name}"` : "live budget",
      compared_to: capture.compare_snapshot?.name ?? null,
      complete: capture.completeness.complete,
      problems: capture.completeness.problems,
      profit_approved: capture.profit.approved.profit,
      margin_approved_pct: capture.profit.approved.margin_pct,
      cost_codes: want.lines,
      readiness: readinessOfCapture(capture),
    });
  } catch (err) {
    if (err instanceof CostStoreError) return NextResponse.json({ error: err.message, hint: err.hint ?? null }, { status: 500 });
    if (err instanceof ToolError) return NextResponse.json({ error: err.message, hint: err.hint ?? null }, { status: 502 });
    console.error("[cost-reports] capture failed:", describeError(err).split("\n")[0]);
    return NextResponse.json({ error: "The capture failed while reading Procore. Try again; nothing was saved.", hint: describeError(err).split("\n")[0].slice(0, 300) }, { status: 502 });
  }
}
