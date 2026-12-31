// Reads a CA's status report workbook and prints what the reader finds.
//   npx tsx scripts/read-ca-pack.ts <file.xlsx> [<project_id> <YYYY-MM>]
// With a project and month it also sets the figures beside the stored report
// (nothing is saved). Reads the file and Supabase only.
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim()); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, ""); }

async function main() {
  const [file, projectId, month] = process.argv.slice(2);
  if (!file) throw new Error("Give the path of the .xlsx file.");
  const { readCaPack, comparisonRowsFromPack, packFitWarnings } = await import("../src/lib/cost-report-store/ca-pack");
  const buf = readFileSync(file);
  const pack = await readCaPack(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  if ("error" in pack) throw new Error(pack.error);
  console.log(`${pack.project_name} | month ${pack.report_month_text} (${pack.report_month}) | by ${pack.prepared_by} on ${pack.date_prepared} | columns ${JSON.stringify(pack.columns)}`);
  for (const w of pack.warnings) console.log("  warning:", w);
  if (pack.not_found.length) console.log("  not found:", pack.not_found.join("; "));
  if (!projectId || !month) return void pack.figures.forEach((f) => console.log(`  ${f.cell.padEnd(5)} ${f.label.padEnd(36)} ${f.theirs}`));
  const { getReport, getReportLines } = await import("../src/lib/cost-report-store/store");
  const { buildComparison } = await import("../src/lib/cost-report-store/ca-comparison");
  const report = await getReport(process.env.FLEEK_COMPANY_ID!, { projectId: Number(projectId), month });
  if (!report) throw new Error("No stored report for that project and month.");
  for (const w of packFitWarnings(pack, report.header)) console.log("  warning:", w);
  const built = buildComparison(comparisonRowsFromPack(pack), report, await getReportLines(report.header.id));
  for (const p of built.problems) console.log("  problem:", p);
  for (const r of built.rows) console.log(`  ${r.cause.padEnd(10)} ${r.figure.padEnd(46)} ours ${String(r.ours).padStart(14)} theirs ${String(r.theirs).padStart(14)} diff ${r.difference}`);
  console.log(`  ${built.summary.matched} of ${built.summary.rows} match`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
