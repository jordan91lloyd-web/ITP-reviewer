// ─── Build a stored cost report's two one-page PDFs on this computer ─────────
// The Annex A match sheet and the cost summary, from Supabase (never Procore),
// written into cost-reports/<project>-<month>/ (git-ignored). Saves nothing.
//
//   npx tsx scripts/build-cost-summary-pdf.ts <project_id> <YYYY-MM>

import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import React from "react";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

async function main() {
  const [projectId, month] = process.argv.slice(2);
  if (!projectId || !/^\d{4}-\d{2}$/.test(month ?? "")) throw new Error("Usage: npx tsx scripts/build-cost-summary-pdf.ts <project_id> <YYYY-MM>");
  const { getComparison, getRegisterWhole, getReport, getReportLines, listItems, listReports } = await import("../src/lib/cost-report-store/store");
  const { buildSummary } = await import("../src/lib/cost-report-store/summary");
  const { AnnexMatchPDF, SummaryPDF } = await import("../src/components/cost-reports/SummaryPDF");
  const { renderToBuffer } = await import("@react-pdf/renderer");
  const companyId = process.env.FLEEK_COMPANY_ID!;
  const report = await getReport(companyId, { projectId: Number(projectId), month });
  if (!report) throw new Error(`No stored cost report for project ${projectId}, ${month}.`);
  const [lines, history, items, comparison, claims, invoices] = await Promise.all([
    getReportLines(report.header.id),
    listReports(companyId, { projectId: Number(projectId) }),
    listItems(companyId, Number(projectId)),
    getComparison(report.header.id),
    getRegisterWhole<import("../src/lib/mcp/tools/cost-position").ClaimRecord>(report, "client_claims"),
    getRegisterWhole<import("../src/lib/cost-report-store/readiness").InvoiceRecord>(report, "subcontractor_invoices"),
  ]);
  const summary = buildSummary({ report, lines, history, items, comparison, claims, invoices });
  const out = path.join("cost-reports", `${projectId}-${month}`);
  mkdirSync(out, { recursive: true });
  const written: string[] = [];
  for (const [name, Doc] of [["annex-a", AnnexMatchPDF], ["cost-summary", SummaryPDF]] as const) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const buffer = await renderToBuffer(React.createElement(Doc, { d: summary }) as any);
    const file = path.join(out, `${name}-${month}.pdf`);
    writeFileSync(file, buffer);
    written.push(file);
  }
  writeFileSync(path.join(out, `summary-${month}.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ written, version: report.header.version, status: report.header.status }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
