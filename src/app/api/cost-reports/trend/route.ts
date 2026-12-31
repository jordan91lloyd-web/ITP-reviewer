// ─── GET /api/cost-reports/trend?project_id= — one job over its months ───────
// The headline figures of each stored month (the final version, else the
// latest), the comparison snapshot before the first of them, and the cost
// codes that keep getting worse. Reads Holdpoint's tables only, never Procore.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getReport, getReportLines, listReports, type ReportHeader } from "@/lib/cost-report-store/store";
import { pickForMonth, trendOf, type TrendInput } from "@/lib/cost-report-store/portfolio";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, notFound } from "@/lib/cost-report-store/web";

export const maxDuration = 60;
const MAX_MONTHS = 24;

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const projectId = Number(request.nextUrl.searchParams.get("project_id"));
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return badRequest("project_id is required");
  try {
    const all = await listReports(COST_REPORTS_COMPANY_ID, { projectId, limit: 2000 });
    if (!all.length) return notFound("Cost reports for this project");
    const byMonth = new Map<string, ReportHeader[]>();
    for (const r of all) byMonth.set(r.report_month, [...(byMonth.get(r.report_month) ?? []), r]);
    const picked = [...byMonth.values()].map(pickForMonth).sort((a, b) => b.report_month.localeCompare(a.report_month)).slice(0, MAX_MONTHS);
    const inputs = await Promise.all(
      picked.map(async (h): Promise<TrendInput> => {
        const [report, lines] = await Promise.all([getReport(COST_REPORTS_COMPANY_ID, { id: h.id }), getReportLines(h.id)]);
        const previous = (report?.totals as { previous?: { figures?: Record<string, unknown> } | null } | undefined)?.previous?.figures ?? null;
        const named = (report?.analysis as { annex?: { contingency_codes?: unknown } } | null)?.annex?.contingency_codes;
        const codes = Array.isArray(named) && named.length ? new Set(named.map(String)) : null;
        const contingency = lines.filter((l) => l.status !== "removed" && (codes ? codes.has(l.code) : /contingenc/i.test(l.description ?? "")));
        return {
          header: h,
          previous,
          lines,
          contingency_left: contingency.length ? Math.round(contingency.reduce((s, l) => s + l.forecast_to_complete, 0) * 100) / 100 : null,
        };
      }),
    );
    return NextResponse.json({ project_id: projectId, project_name: picked[0].project_name, ...trendOf(inputs) });
  } catch (err) {
    return failed(err, "Reading the trend");
  }
}
