// ─── POST /api/cost-reports/{id}/final — mark a stored draft final ───────────
// A final report is the version of the month that stands: it is never changed
// or overwritten. A report whose capture was not complete needs a reason,
// which is recorded with it. Body: { reason?: string }. Needs edit access.
// Holdpoint's own data only: nothing here reads or changes Procore.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { AUDIT_ACTIONS, logAuditEvent, resolveAuditUser } from "@/lib/audit";
import { getFinalInfo, getReport, markFinal } from "@/lib/cost-report-store/store";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "edit");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();
  const body = (await request.json().catch(() => ({}))) as { reason?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 1000) : "";

  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    if (report.header.status !== "draft") return badRequest(`Version ${report.header.version} is already ${report.header.status}.`);
    if (!report.header.complete && !reason) return badRequest("This capture is not complete, so say why it is being accepted as it is. The reason is kept with the report.");

    const header = await markFinal(COST_REPORTS_COMPANY_ID, id, auth.email, reason || null);

    const user = await resolveAuditUser(auth.token);
    void logAuditEvent({
      company_id: COST_REPORTS_COMPANY_ID,
      ...user,
      action: AUDIT_ACTIONS.COST_REPORT_FINALISED,
      entity_type: "project",
      entity_id: String(header.project_id),
      entity_name: header.project_name ?? undefined,
      project_id: String(header.project_id),
      project_name: header.project_name ?? undefined,
      details: { report_id: header.id, month: header.report_month, version: header.version, complete: header.complete, reason: reason || null },
    });

    return NextResponse.json({ header, final: await getFinalInfo(header.id) });
  } catch (err) {
    return failed(err, "Marking the report final");
  }
}
