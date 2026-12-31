// ─── GET /api/cost-reports/compare?a={id}&b={id} ─────────────────────────────
// Two stored reports side by side: headline figures and every cost code. The
// earlier month (or lower version) is always "from". Both must be reports of
// the same project.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getReport, getReportLines } from "@/lib/cost-report-store/store";
import { compareReports } from "@/lib/cost-report-store/compare";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const a = request.nextUrl.searchParams.get("a");
  const b = request.nextUrl.searchParams.get("b");
  if (!isUuid(a) || !isUuid(b)) return badRequest("Give two report ids: ?a=…&b=…");
  if (a === b) return badRequest("Pick two different reports to compare.");
  try {
    const [ra, rb] = await Promise.all([getReport(COST_REPORTS_COMPANY_ID, { id: a }), getReport(COST_REPORTS_COMPANY_ID, { id: b })]);
    if (!ra || !rb) return notFound();
    if (ra.header.project_id !== rb.header.project_id) return badRequest("Those two reports are for different projects.");
    const [la, lb] = await Promise.all([getReportLines(ra.header.id), getReportLines(rb.header.id)]);
    return NextResponse.json(compareReports({ header: ra.header, lines: la }, { header: rb.header, lines: lb }));
  } catch (err) {
    return failed(err, "Comparing the reports");
  }
}
