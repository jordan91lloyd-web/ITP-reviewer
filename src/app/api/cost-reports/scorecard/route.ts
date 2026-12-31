// ─── GET /api/cost-reports/scorecard — ours against the CAs', over time ──────
// For every month that has been set against the CA's report: how many figures
// matched and what caused the rest. Where a month has several versions with a
// comparison, the newest is used. Reads Holdpoint's tables only.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getComparison, listReports, reportMarks, type ReportHeader } from "@/lib/cost-report-store/store";
import { scorecardOf } from "@/lib/cost-report-store/portfolio";
import { COST_REPORTS_COMPANY_ID, failed } from "@/lib/cost-report-store/web";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  try {
    const all = await listReports(COST_REPORTS_COMPANY_ID, { limit: 2000 });
    const marks = await reportMarks(COST_REPORTS_COMPANY_ID, all.map((r) => r.id));
    const newest = new Map<string, ReportHeader>();
    for (const r of all) {
      if (!marks[r.id]?.compared) continue;
      const key = `${r.project_id}:${r.report_month}`;
      const held = newest.get(key);
      if (!held || r.version > held.version) newest.set(key, r);
    }
    const inputs = await Promise.all([...newest.values()].map(async (header) => ({ header, rows: await getComparison(header.id) })));
    const months = new Set(all.map((r) => `${r.project_id}:${r.report_month}`));
    return NextResponse.json({ ...scorecardOf(inputs), months_stored: months.size });
  } catch (err) {
    return failed(err, "Reading the comparison scorecard");
  }
}
