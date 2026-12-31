// ─── Build a stored cost report's Excel and Word files on this computer ──────
// Reads the report from Supabase (never Procore) and writes the pack into
// cost-reports/<project>-<month>/ (git-ignored), without saving anything back.
// For checking the layout; the Cost Reports tab builds and keeps the real files.
//
//   npx tsx scripts/build-cost-report-pack.ts <project_id> <YYYY-MM> [--layout fleek|current|both] [--out <folder>]

import { mkdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const [projectId, month] = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
  if (!projectId || !/^\d{4}-\d{2}$/.test(month ?? "")) throw new Error("Usage: npx tsx scripts/build-cost-report-pack.ts <project_id> <YYYY-MM> [--layout fleek|current|both] [--out <folder>]");

  const { getReport, getReportLines, listReports } = await import("../src/lib/cost-report-store/store");
  const { buildReportPack } = await import("../src/lib/cost-report-store/pack");
  const companyId = process.env.FLEEK_COMPANY_ID!;
  const report = await getReport(companyId, { projectId: Number(projectId), month });
  if (!report) throw new Error(`No stored cost report for project ${projectId}, ${month}.`);
  const lines = await getReportLines(report.header.id);
  const history = await listReports(companyId, { projectId: Number(projectId) });
  const layout = (flag("layout") ?? "fleek") as "fleek" | "current" | "both";
  const pack = await buildReportPack({ report, lines, history }, layout);
  const out = flag("out") ?? path.join("cost-reports", `${projectId}-${month}`);
  mkdirSync(out, { recursive: true });
  for (const f of pack.files) writeFileSync(path.join(out, f.name), f.buffer);
  console.log(JSON.stringify({ report: { month, version: report.header.version, status: report.header.status }, written: pack.files.map((f) => path.join(out, f.name)), ...pack.summary }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
