// ─── GET /api/cost-reports — every stored cost report (headers only) ─────────
// Feeds the Cost Reports tab's grid: one row per project, month and version,
// with the headline figures. Reads Holdpoint's own tables, never Procore.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { checkPermission } from "@/lib/permissions";
import { listReports } from "@/lib/cost-report-store/store";
import { COST_REPORTS_COMPANY_ID, failed } from "@/lib/cost-report-store/web";

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  try {
    const reports = await listReports(COST_REPORTS_COMPANY_ID, { limit: 2000 });
    const canEdit = await checkPermission(COST_REPORTS_COMPANY_ID, auth.email, "cost_reports", "edit");
    return NextResponse.json({ reports, can_edit: canEdit, capped: reports.length >= 2000 });
  } catch (err) {
    return failed(err, "Reading the stored cost reports");
  }
}
