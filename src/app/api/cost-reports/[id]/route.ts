// ─── GET /api/cost-reports/{id} — one stored cost report in full ─────────────
// Headline, both profit bases, every cost code with last month's figures and
// its forecast notes and lines, the worked-out sections (claims, cash,
// variations, commitments, checks), program dates, the tie-outs, the files
// built for it and the other versions of the same month.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getReport, getReportLines, listFiles, listReports, registerCounts } from "@/lib/cost-report-store/store";
import { COST_REPORTS_COMPANY_ID, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();
  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    const [lines, files, registers, versions] = await Promise.all([
      getReportLines(report.header.id),
      listFiles(report.header.id),
      registerCounts(report.header.id),
      listReports(COST_REPORTS_COMPANY_ID, { projectId: report.header.project_id, month: report.header.report_month }),
    ]);
    return NextResponse.json({ ...report, lines, files, registers, versions });
  } catch (err) {
    return failed(err, "Reading the cost report");
  }
}
