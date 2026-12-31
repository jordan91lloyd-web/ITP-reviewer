// ─── GET /api/cost-reports/monthly — every job by month ──────────────────────
// Work invoiced to clients, claimed against us by subcontractors, and direct
// costs, for each job and month. Read from the registers of each job's most
// recent stored capture (a capture holds every claim and invoice the job has
// ever had), so it goes back further than the stored months do.
// Reads Holdpoint's tables only, never Procore.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { getReport, listReports, registerFields, type ReportHeader } from "@/lib/cost-report-store/store";
import { monthlyActivity, type MonthlyInput } from "@/lib/cost-report-store/portfolio";
import { COST_REPORTS_COMPANY_ID, failed } from "@/lib/cost-report-store/web";

export const maxDuration = 60;

const REGISTERS = {
  client_claims: ["status", "this_period", "period_end", "billing_date", "contract_id", "number", "claimed_to_date"],
  subcontractor_invoices: ["status", "claimed", "period_end", "billing_date"],
  direct_costs: ["status", "amount", "date", "received_date"],
} as const;

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  try {
    const all = await listReports(COST_REPORTS_COMPANY_ID, { limit: 2000 });
    // The registers are as Procore held them at capture, whatever month the report is for: take each job's newest capture.
    const latest = new Map<number, ReportHeader>();
    for (const r of all) {
      if (r.status === "superseded") continue;
      const held = latest.get(r.project_id);
      if (!held || r.captured_at > held.captured_at) latest.set(r.project_id, r);
    }
    const headers = [...latest.values()];
    const ids = headers.map((h) => h.id);

    // Which registers each capture read to the last row. A complete capture read them all.
    const whole = new Map<string, Set<string>>();
    await Promise.all(
      headers.map(async (h) => {
        if (h.complete) return void whole.set(h.id, new Set(Object.keys(REGISTERS)));
        const report = await getReport(COST_REPORTS_COMPANY_ID, { id: h.id });
        const sections = (report?.completeness as { sections?: Array<{ section?: string; status?: string }> } | undefined)?.sections ?? [];
        whole.set(h.id, new Set(sections.filter((s) => s.status === "complete").map((s) => String(s.section))));
      }),
    );

    const [claims, invoices, direct] = await Promise.all([
      registerFields(ids, "client_claims", [...REGISTERS.client_claims]),
      registerFields(ids, "subcontractor_invoices", [...REGISTERS.subcontractor_invoices]),
      registerFields(ids, "direct_costs", [...REGISTERS.direct_costs]),
    ]);
    const group = (rows: Array<{ report_id: string }>) => {
      const by = new Map<string, Array<Record<string, string | null>>>();
      for (const r of rows) {
        if (!by.has(r.report_id)) by.set(r.report_id, []);
        by.get(r.report_id)!.push(r as unknown as Record<string, string | null>);
      }
      return by;
    };
    const byClaims = group(claims);
    const byInvoices = group(invoices);
    const byDirect = group(direct);
    const inputs: MonthlyInput[] = headers.map((h) => ({
      header: h,
      claims: whole.get(h.id)?.has("client_claims") ? (byClaims.get(h.id) ?? []) : null,
      invoices: whole.get(h.id)?.has("subcontractor_invoices") ? (byInvoices.get(h.id) ?? []) : null,
      direct_costs: whole.get(h.id)?.has("direct_costs") ? (byDirect.get(h.id) ?? []) : null,
    }));
    return NextResponse.json(monthlyActivity(inputs));
  } catch (err) {
    return failed(err, "Reading the month by month table");
  }
}
