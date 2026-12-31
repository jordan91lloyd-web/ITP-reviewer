// ─── /api/cost-reports/{id}/files ────────────────────────────────────────────
// GET  — the files built for a stored report, newest first.
// POST — build the Excel workbook and Word report from the stored figures and
//        keep them in Holdpoint's private bucket. Body: { layout?: "fleek" |
//        "current" | "both" } (default "fleek"). Needs edit access.
// Nothing here reads or changes Procore: the files come from what was captured.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { AUDIT_ACTIONS, logAuditEvent, resolveAuditUser } from "@/lib/audit";
import { getReport, getReportLines, listFiles, listReports, removeFiles, saveFile, type StoredFile } from "@/lib/cost-report-store/store";
import { buildReportPack, type PackLayout } from "@/lib/cost-report-store/pack";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

// Building two workbooks and two documents takes a few seconds.
export const maxDuration = 120;

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();
  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    return NextResponse.json({ files: await listFiles(report.header.id) });
  } catch (err) {
    return failed(err, "Reading the report's files");
  }
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "edit");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();
  const body = (await request.json().catch(() => ({}))) as { layout?: unknown };
  const layout = (body.layout ?? "fleek") as PackLayout;
  if (!["fleek", "current", "both"].includes(layout)) return badRequest('layout must be "fleek", "current" or "both".');

  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    const [lines, history] = await Promise.all([getReportLines(report.header.id), listReports(COST_REPORTS_COMPANY_ID, { projectId: report.header.project_id })]);
    const pack = await buildReportPack({ report, lines, history }, layout);

    // One folder per build, so a rebuild never overwrites an earlier file.
    const batch = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
    const saved: StoredFile[] = [];
    try {
      for (const f of pack.files) saved.push(await saveFile(report.header, COST_REPORTS_COMPANY_ID, f, auth.email, batch));
    } catch (err) {
      // All of a build or none of it: take back the files already saved.
      const left = await removeFiles(report.header.id, saved.map((f) => f.id));
      if (left.length) console.error(`[cost-reports] a failed build left files behind: ${left.join(", ")}`);
      throw err;
    }

    const user = await resolveAuditUser(auth.token);
    void logAuditEvent({
      company_id: COST_REPORTS_COMPANY_ID,
      ...user,
      action: AUDIT_ACTIONS.COST_REPORT_FILES_BUILT,
      entity_type: "project",
      entity_id: String(report.header.project_id),
      entity_name: report.header.project_name ?? undefined,
      project_id: String(report.header.project_id),
      project_name: report.header.project_name ?? undefined,
      details: { report_id: report.header.id, month: report.header.report_month, version: report.header.version, layout, files: saved.map((f) => f.file_name) },
    });

    return NextResponse.json({ built: saved, summary: pack.summary, files: await listFiles(report.header.id) });
  } catch (err) {
    return failed(err, "Building the report files");
  }
}
