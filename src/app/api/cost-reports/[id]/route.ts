// ─── GET /api/cost-reports/{id} — one stored cost report in full ─────────────
// Headline, both profit bases, every cost code with last month's figures and
// its forecast notes and lines, the worked-out sections (claims, cash,
// variations, commitments, checks), program dates, the tie-outs, the files
// built for it and the other versions of the same month. With it: what each
// group of the saved analysis adds up to, the questions the project carries
// from month to month, the comparison with the CA's report, and who marked it
// final.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getComparison, getFinalInfo, getReport, getReportLines, listFiles, listItems, listReports, registerCounts } from "@/lib/cost-report-store/store";
import { analysisSchema, checkAnalysis, groupTotals } from "@/lib/cost-report-store/analysis";
import { COST_REPORTS_COMPANY_ID, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();
  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    const [lines, files, registers, versions, items, comparison, final] = await Promise.all([
      getReportLines(report.header.id),
      listFiles(report.header.id),
      registerCounts(report.header.id),
      listReports(COST_REPORTS_COMPANY_ID, { projectId: report.header.project_id, month: report.header.report_month }),
      listItems(COST_REPORTS_COMPANY_ID, report.header.project_id),
      getComparison(report.header.id),
      getFinalInfo(report.header.id),
    ]);
    // The saved analysis against the stored figures: what each group adds up to, and what it leaves out.
    const parsed = report.analysis ? analysisSchema.safeParse(report.analysis) : null;
    const analysis_check = parsed?.success ? { groups: groupTotals(parsed.data, lines), ...checkAnalysis(parsed.data, lines) } : null;
    return NextResponse.json({ ...report, lines, files, registers, versions, items, comparison, final, analysis_check });
  } catch (err) {
    return failed(err, "Reading the cost report");
  }
}
