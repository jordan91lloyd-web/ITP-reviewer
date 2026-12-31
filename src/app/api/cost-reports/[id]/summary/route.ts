// ─── GET /api/cost-reports/{id}/summary ──────────────────────────────────────
// The short forms of one stored report, worked out by lib/cost-report-store/
// summary.ts: the Annex A lines as the CAs lay them out, and Holdpoint's own
// one-page summary.
//   (no format)        → the summary as JSON, for the tab's Summary view
//   ?format=annex-pdf   → the Annex A match sheet, one A4 page
//   ?format=summary-pdf → the one-page summary
// Reads Holdpoint's tables only, never Procore.

import React from "react";
import { NextRequest, NextResponse } from "next/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { requirePermission } from "@/lib/route-auth";
import { getComparison, getRegisterWhole, getReport, getReportLines, listItems, listReports } from "@/lib/cost-report-store/store";
import type { ClaimRecord } from "@/lib/mcp/tools/cost-position";
import type { InvoiceRecord } from "@/lib/cost-report-store/readiness";
import { buildSummary } from "@/lib/cost-report-store/summary";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, isUuid, notFound } from "@/lib/cost-report-store/web";
import { AnnexMatchPDF, SummaryPDF } from "@/components/cost-reports/SummaryPDF";

export const maxDuration = 60;

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();
  const format = request.nextUrl.searchParams.get("format");
  if (format !== null && format !== "annex-pdf" && format !== "summary-pdf") return badRequest("format must be annex-pdf or summary-pdf");
  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    const [lines, history, items, comparison, claims, invoices] = await Promise.all([
      getReportLines(report.header.id),
      listReports(COST_REPORTS_COMPANY_ID, { projectId: report.header.project_id }),
      listItems(COST_REPORTS_COMPANY_ID, report.header.project_id),
      getComparison(report.header.id),
      getRegisterWhole<ClaimRecord>(report, "client_claims"),
      getRegisterWhole<InvoiceRecord>(report, "subcontractor_invoices"),
    ]);
    const summary = buildSummary({ report, lines, history, items, comparison, claims, invoices });
    if (format === null) return NextResponse.json(summary);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const element = React.createElement(format === "annex-pdf" ? AnnexMatchPDF : SummaryPDF, { d: summary }) as any;
    const buffer = await renderToBuffer(element);
    const h = report.header;
    const job = (h.project_name ?? `project-${h.project_id}`).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    const name = `${job}-${format === "annex-pdf" ? "annex-a" : "cost-summary"}-${h.report_month}.pdf`;
    return new Response(new Uint8Array(buffer), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    return failed(err, "Building the cost report summary");
  }
}
