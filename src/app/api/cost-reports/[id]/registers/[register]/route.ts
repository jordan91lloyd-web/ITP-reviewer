// ─── GET /api/cost-reports/{id}/registers/{register} ─────────────────────────
// The records of one register (client claims, variations, commitments…) as
// they were captured with the report. ?offset= and ?limit= (max 500) page it.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getRegister, getReport } from "@/lib/cost-report-store/store";
import { REGISTERS } from "@/lib/mcp/tools/cost-capture";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string; register: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const { id, register } = await context.params;
  if (!isUuid(id)) return notFound();
  if (!(REGISTERS as readonly string[]).includes(register)) return badRequest(`Unknown register. Use one of: ${REGISTERS.join(", ")}`);
  const q = request.nextUrl.searchParams;
  const offset = Math.max(0, Math.floor(Number(q.get("offset") ?? 0)) || 0);
  const limit = Math.min(500, Math.max(1, Math.floor(Number(q.get("limit") ?? 200)) || 200));
  try {
    // The report must be this company's before any of its records are read.
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    const { total, items } = await getRegister(report.header.id, register, offset, limit);
    return NextResponse.json({ register, total, offset, limit, items });
  } catch (err) {
    return failed(err, "Reading the register");
  }
}
