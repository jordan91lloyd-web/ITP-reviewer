// ─── POST /api/cost-reports/{id}/ca-pack — read the CA's status report ───────
// Takes the contract administrator's Excel workbook (multipart "file"), reads
// its headline figures by their labels and sets them beside this stored
// report's. Without save=1 it only shows what it found. With save=1 the
// figures not yet compared are added to the saved comparison: a row already
// saved (it carries a cause and evidence someone wrote) is never changed.
// The cause of a difference is not guessed: it is saved as unresolved.
// Needs edit access. The file is read in memory and not kept. Holdpoint's own
// data only: nothing here reads or changes Procore.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { AUDIT_ACTIONS, logAuditEvent, resolveAuditUser } from "@/lib/audit";
import { buildComparison } from "@/lib/cost-report-store/ca-comparison";
import { comparisonRowsFromPack, mergeWithSaved, packFitWarnings, readCaPack } from "@/lib/cost-report-store/ca-pack";
import { getComparison, getReport, getReportLines, saveComparison } from "@/lib/cost-report-store/store";
import { COST_REPORTS_COMPANY_ID, badRequest, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export const maxDuration = 60;
const MAX_BYTES = 5 * 1024 * 1024;

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "edit");
  if (auth.error) return auth.error;
  const { id } = await context.params;
  if (!isUuid(id)) return notFound();

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return badRequest("Attach the CA's Excel file as \"file\".");
  if (!/\.xlsx$/i.test(file.name)) return badRequest("The file must be an Excel workbook (.xlsx).");
  if (file.size > MAX_BYTES) return badRequest("The file is larger than 5 MB.");
  const save = form?.get("save") === "1";
  const fileName = file.name.replace(/[\r\n\t]+/g, " ").slice(0, 200);

  try {
    const report = await getReport(COST_REPORTS_COMPANY_ID, { id });
    if (!report) return notFound();
    const pack = await readCaPack(await file.arrayBuffer());
    if ("error" in pack) return badRequest(pack.error);

    const [lines, saved] = await Promise.all([getReportLines(id), getComparison(id)]);
    const built = buildComparison(comparisonRowsFromPack(pack), report, lines);
    if (built.problems.length) return badRequest(`The file's figures could not be set beside the stored report: ${built.problems.join(" ")}`);
    const source = `${fileName}, sheet ${pack.sheet}. Report month ${pack.report_month_text ?? "not given"}${pack.date_prepared ? `, prepared ${pack.date_prepared}` : ""}${pack.prepared_by ? ` by ${pack.prepared_by}` : ""}. Read by Holdpoint from the uploaded file.`;
    const merged = mergeWithSaved(saved, built.rows, source);
    const cellOf = new Map(pack.figures.map((f) => [f.key, f.cell]));

    const result = {
      saved: false,
      file: { name: fileName, sheet: pack.sheet, project_name: pack.project_name, report_month: pack.report_month, report_month_text: pack.report_month_text, prepared_by: pack.prepared_by, date_prepared: pack.date_prepared, columns: pack.columns },
      warnings: [...packFitWarnings(pack, report.header), ...pack.warnings, ...built.warnings],
      not_found: pack.not_found,
      rows: built.rows.map((r) => ({ figure: r.figure, ours: r.ours, theirs: r.theirs, difference: r.difference, cause: r.cause, percent: r.percent, cell: cellOf.get(r.key) ?? null })),
      matched: built.summary.matched,
      already_saved: merged.kept,
      would_add: merged.added,
      changed_since_saved: merged.changed,
    };
    if (!save) return NextResponse.json(result);
    if (!merged.added) return badRequest("Every figure in this file is already in the saved comparison. Nothing to add.");

    const count = await saveComparison(COST_REPORTS_COMPANY_ID, id, merged.rows, auth.email);
    const user = await resolveAuditUser(auth.token);
    void logAuditEvent({
      company_id: COST_REPORTS_COMPANY_ID,
      ...user,
      action: AUDIT_ACTIONS.COST_REPORT_CA_PACK_READ,
      entity_type: "project",
      entity_id: String(report.header.project_id),
      entity_name: report.header.project_name ?? undefined,
      project_id: String(report.header.project_id),
      project_name: report.header.project_name ?? undefined,
      details: { report_id: id, month: report.header.report_month, version: report.header.version, file: fileName, added: merged.added, kept: merged.kept, rows: count },
    });
    return NextResponse.json({ ...result, saved: true, comparison: await getComparison(id) });
  } catch (err) {
    return failed(err, "Reading the CA's file");
  }
}
