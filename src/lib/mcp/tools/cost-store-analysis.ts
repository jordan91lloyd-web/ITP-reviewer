// ─── Cost report store: the written part, questions, final, CA comparison ────
//   save_cost_report_analysis      — save the groups, reasons, questions and
//                                    section answers onto a stored draft, then
//                                    build its Excel and Word files.
//   answer_cost_report_questions   — record answers to the questions a project
//                                    carries from month to month.
//   finalise_cost_report           — mark a draft final (never changed again).
//   save_cost_report_comparison    — set our stored figures beside the CA's
//                                    report, each difference with its cause.
//   get_cost_report_review         — read those back: the saved analysis, the
//                                    questions, the comparison, final status.
// All of it is Holdpoint's own data. Nothing here reads or changes Procore
// beyond confirming who is calling. Storage: src/lib/cost-report-store/.

import { z } from "zod";
import { defineReadTool, defineWriteTool } from "../core/define-tool";
import type { ToolContext } from "../core/context";
import { ToolError } from "../core/errors";
import { requireCostReports } from "../../cost-report-store/access";
import {
  answerItems,
  CostStoreError,
  getComparison,
  getFinalInfo,
  getReport,
  getReportLines,
  listFiles,
  listItems,
  listReports,
  markFinal,
  saveAnalysis,
  saveComparison,
  type StoredItem,
  type StoredReport,
} from "../../cost-report-store/store";
import { analysisSchema, checkAnalysis, groupTotals, type CostAnalysis } from "../../cost-report-store/analysis";
import { buildComparison, CAUSES, CAUSE_LABELS, CODE_COLUMNS, isTypedIn, REPORT_FIGURES, savedFigureName } from "../../cost-report-store/ca-comparison";
import { buildSaveAndRecord, buildStoredReport, itemsToCarry, recordQuestions } from "../../cost-report-store/build";
import { planRaise, raisedFor } from "../../cost-report-store/store-rules";
import { monthLabel } from "./cost-position";

async function stored<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CostStoreError) throw new ToolError(err.message, err.hint);
    throw err;
  }
}

const selector = {
  report_id: z.string().uuid().optional().describe("The stored report's id (from capture_cost_report or get_cost_report_history). Or give project_id and report_month."),
  project_id: z.number().int().optional().describe("Procore project id, with report_month, instead of report_id."),
  report_month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional()
    .describe("The month the report is for, YYYY-MM, with project_id."),
  version: z.number().int().min(1).optional().describe("Version of the month's report. Default: the final version if there is one, else the latest."),
};

interface Selector {
  report_id?: string;
  project_id?: number;
  report_month?: string;
  version?: number;
}

async function pick(companyId: string, args: Selector): Promise<StoredReport> {
  if (!args.report_id && (args.project_id === undefined || !args.report_month)) {
    throw new ToolError("Say which stored report.", "Pass report_id, or project_id and report_month. get_cost_report_history lists what is stored.");
  }
  const report = await stored(() => getReport(companyId, { id: args.report_id, projectId: args.project_id, month: args.report_month, version: args.version }));
  if (!report) throw new ToolError("No stored cost report matches.", "List what is stored with get_cost_report_history, or capture the month with capture_cost_report.");
  return report;
}

/**
 * The report the arguments name right now. Signed into the confirm token and
 * handed to apply, so a month given without a version cannot land on a newer
 * capture (or on a version marked final since) than the one that was previewed.
 */
const reportState = async (args: Selector, ctx: ToolContext): Promise<string> => {
  await requireCostReports(ctx, "edit");
  return (await pick(String(ctx.companyId), args)).header.id;
};

const label = (r: StoredReport) => `${r.header.project_name ?? `project ${r.header.project_id}`}, ${monthLabel(r.header.report_month)} v${r.header.version}`;
const refOf = (r: StoredReport) => ({
  report_id: r.header.id,
  project: { id: r.header.project_id, name: r.header.project_name, number: r.header.project_number },
  report_month: r.header.report_month,
  version: r.header.version,
  status: r.header.status,
  complete: r.header.complete,
});

/** Stable JSON (keys sorted) so a read-back can be compared: Postgres does not keep key order. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

const ANALYSIS_KEYS = ["project", "groups", "reasons", "confirm", "answers", "annex", "contract_sum_check"] as const;
function analysisOf(args: Record<string, unknown>): CostAnalysis {
  const picked: Record<string, unknown> = {};
  for (const k of ANALYSIS_KEYS) if (args[k] !== undefined) picked[k] = args[k];
  // Through JSON so what is checked is exactly what is stored (no undefined values).
  return analysisSchema.parse(JSON.parse(JSON.stringify(picked)));
}

const answerSchema = z.object({
  ref: z.string().min(3).max(200).describe("The question's id, exactly as listed (e.g. 'pm:contract-sum-gap', 'check:spend_above_forecast:1-13.L', 'chase:unclaimed-work')."),
  status: z
    .enum(["open", "answered", "closed", "dropped"])
    .describe("answered = the PM or CA gave the answer; closed = dealt with (e.g. the forecast was corrected); dropped = not needed; open = reopen it."),
  answer: z.string().max(2000).optional().describe("What was said or done, and by whom. Needed unless status is 'open'."),
});

const ITEM_FORMAT = "ref | status | first raised | last raised | amount | question | answer";
const itemRow = (i: StoredItem) =>
  [i.ref, i.status, i.first_month ?? "", i.last_month ?? "", i.amount === null ? "" : Math.round(i.amount), i.question.replace(/\s+/g, " ").replace(/\s\|\s/g, " / ").slice(0, 300), (i.answer ?? "").replace(/\s+/g, " ").replace(/\s\|\s/g, " / ").slice(0, 300)].join(" | ");

const COMPARISON_FORMAT = "figure | ours | theirs | ours − theirs | cause | explanation";
const figureText = (n: number | null) => (n === null ? "not known" : n.toFixed(2));

const analysisInput = z.object({
  ...selector,
  ...analysisSchema.shape,
  question_answers: z.array(answerSchema).max(80).optional().describe("Answers to questions the project carries (see get_cost_report_review) or that this analysis raises, saved with the analysis so the To confirm sheet shows them."),
  build_files: z.boolean().optional().describe("Build and keep the Excel and Word files once the analysis is saved (default true)."),
  layout: z.enum(["fleek", "current", "both"]).optional().describe("Which files to build: 'fleek' (workbook and Word report, default), 'current' (the CA's current template) or 'both'."),
});

const comparisonInput = z.object({
  ...selector,
  source_file: z.string().min(3).max(300).describe("The CA's file the figures were read from, with the date it was last changed, e.g. 'FLEEK Cost Reporting Template - DEC.26 (Blair).xlsx, modified 21 Dec 2026'."),
  rows: z
    .array(
      z.object({
        figure: z
          .string()
          .min(3)
          .max(200)
          .describe(
            `What is being compared. One of: ${Object.keys(REPORT_FIGURES).join(", ")}; or 'code:<cost code>:<column>' with column one of ${Object.keys(CODE_COLUMNS).join(", ")}; or 'other:<what it is>' for a figure Holdpoint does not store (then give ours).`,
          ),
        theirs: z.number().nullable().describe("The CA's figure, exactly as their file shows it (ex GST). Null if their pack does not show it."),
        ours: z.number().nullable().optional().describe("Only for 'other:' rows. For every other row our figure is read from the stored report; leave this out."),
        cause: z
          .enum(CAUSES)
          .optional()
          .describe(
            "Why the two differ: timing (read on different dates), basis (both right, measured differently), ca_error, our_error, missing_in_procore, or unresolved. Leave out for a match. Only name an error with evidence.",
          ),
        explanation: z.string().max(1500).optional().describe("The evidence: what was checked and where (file, sheet and cell, or the Procore record). Needed for every cause except match and unresolved."),
        source_file: z.string().max(300).optional().describe("Only if this row came from a different file than source_file."),
      }),
    )
    .min(1)
    .max(200)
    .describe("One row per figure compared. Include the figures that match as well as the ones that differ, so the record shows what was checked."),
});

export const costStoreAnalysisTools = [
  defineWriteTool({
    name: "save_cost_report_analysis",
    title: "Save a cost report's analysis and build its files",
    description:
      "Saves the written part of a stored cost report (a draft captured with capture_cost_report): cost codes grouped by cause, the reason each code is over or moved, your questions for the PM, the answers to the report's sections and the Annex A lists. " +
      "Then builds the Excel workbook and Word report from the stored figures and keeps them in Holdpoint (downloaded from the Cost Reports tab). " +
      "Checked first against the stored cost codes: a group or reason naming a code the report does not have blocks the save; codes left out of every group are warned about. " +
      "Replaces any analysis saved before for this report (send all of it each time). The figures are never changed by this tool, and a final report cannot be changed at all. " +
      "The questions the report raises are recorded for the project and carried to next month until answered. Needs edit access to Cost Reports in Holdpoint. Never reads or changes Procore's data.",
    target: "holdpoint",
    maxItems: 1,
    destructive: false,
    input: analysisInput,
    state: reportState,
    preview: async (args, ctx) => {
      await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, args);
      const lines = await stored(() => getReportLines(report.header.id));
      const analysis = analysisOf(args);
      const check = checkAnalysis(analysis, lines);
      const blockers = [...check.problems];
      if (report.header.status !== "draft") {
        blockers.push(`Version ${report.header.version} of this month is ${report.header.status}: a final report is never changed. Capture the month again to make a new draft, and save the analysis on that.`);
      }
      const items = await stored(() => listItems(companyId, report.header.project_id));
      // A trial build, in memory, to see what the files would say. Nothing is saved.
      let trial: Awaited<ReturnType<typeof buildStoredReport>> | null = null;
      if (!blockers.length) {
        try {
          trial = await buildStoredReport(companyId, { ...report, analysis }, args.layout ?? "fleek", { lines, items });
        } catch (err) {
          blockers.push(`The files could not be built from this analysis: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const raised = trial ? itemsToCarry(trial.confirm) : [];
      const known = new Set([...items.map((i) => i.ref), ...raised.map((r) => r.ref)]);
      const answers = args.question_answers ?? [];
      const unknown = answers.filter((a) => !known.has(a.ref)).map((a) => a.ref);
      if (unknown.length) blockers.push(`question_answers names questions this project does not have: ${unknown.join(", ")}. List them with get_cost_report_review.`);
      const noAnswer = answers.filter((a) => a.status !== "open" && !(a.answer ?? "").trim()).map((a) => a.ref);
      if (noAnswer.length) blockers.push(`Give the answer for: ${noAnswer.join(", ")}.`);

      const warnings = [...check.warnings];
      if (!report.header.complete) warnings.push("This capture is not complete: the files will say so, and the parts not read show as Not known.");
      if (trial && !trial.summary.ties) warnings.push("The cost codes in the workbook do not add up to Procore's projected over/(under). Check before relying on the files.");
      if (report.analysis) warnings.push("This replaces the analysis already saved for this report.");
      const existing = new Map(items.map((i) => [i.ref, i]));
      const wouldRaise = planRaise(items, raised, report.header.report_month, report.header.id).counts;
      if (wouldRaise.reopened) warnings.push(`${wouldRaise.reopened} question${wouldRaise.reopened === 1 ? " that was answered comes" : "s that were answered come"} back with a different figure, and will be open again with the earlier answer kept beside ${wouldRaise.reopened === 1 ? "it" : "them"}.`);
      return {
        summary: `Save the analysis for ${label(report)}: ${check.stats.groups} groups covering ${check.stats.codes_grouped} of ${check.stats.codes_in_report} cost codes, ${check.stats.reasons} reasons, ${check.stats.questions} questions, ${check.stats.sections_answered} sections answered${
          args.build_files === false ? "" : ", then build the files"
        }. Saved in Holdpoint only.`,
        blockers,
        warnings,
        changes: {
          saves_to: "Holdpoint (Supabase): cost_reports.analysis, cost_report_items" + (args.build_files === false ? "" : ", cost_report_files and the private cost-reports bucket"),
          report: refOf(report),
          checked_against_stored_cost_codes: check.stats,
          groups: {
            format: "group | codes | over/(under) | movement since last month",
            rows: groupTotals(analysis, lines).map((g) => [g.group, g.codes, g.over_under.toFixed(2), g.movement === null ? "" : g.movement.toFixed(2)].join(" | ")),
            note: "Totals come from the stored figures. Negative over/(under) is over budget.",
          },
          ...(trial
            ? {
                files_would_be: trial.files.map((f) => f.name),
                files_check: trial.summary,
                questions: {
                  on_the_to_confirm_sheet: trial.confirm.length,
                  carried_month_to_month: raised.length,
                  new_this_month: wouldRaise.new_this_month,
                  already_answered: raised.filter((r) => existing.get(r.ref) && existing.get(r.ref)!.status !== "open").length - wouldRaise.reopened,
                  answered_but_open_again: wouldRaise.reopened,
                },
              }
            : {}),
          ...(answers.length ? { answers_to_record: answers.map((a) => `${a.ref}: ${a.status}${a.answer ? `, "${a.answer.slice(0, 160)}"` : ""}`) } : {}),
        },
      };
    },
    apply: async (args, ctx, state) => {
      const who = await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, state ? { report_id: state } : args);
      const lines = await stored(() => getReportLines(report.header.id));
      const analysis = analysisOf(args);
      const check = checkAnalysis(analysis, lines);
      if (check.problems.length) throw new ToolError(`The analysis does not match the stored report: ${check.problems.join(" ")}`, "Fix it and preview again.");

      await stored(() => saveAnalysis(companyId, report.header.id, analysis as unknown as Record<string, unknown>));
      const after = await stored(() => getReport(companyId, { id: report.header.id }));
      const savedOk = !!after && stable(after.analysis) === stable(analysis);
      if (!after || !savedOk) {
        return {
          summary: `The analysis for ${label(report)} was sent but does not read back the same. Read it with get_cost_report_review and save it again.`,
          fully_confirmed: false,
          results: { report: refOf(report), analysis_saved: false },
          audit: { project_id: String(report.header.project_id), entity_type: "project" as const, entity_id: report.header.id, entity_name: `${label(report)} analysis (not confirmed)` },
        };
      }

      // Answers go in before the files are built, so the To confirm sheet shows them. The questions
      // this analysis raises are recorded first (from a trial build), so an answer to a new one has
      // somewhere to go, and an answer is never given to a figure the build then replaces.
      const answers = args.question_answers ?? [];
      if (answers.length && args.build_files !== false) {
        try {
          const trial = await buildStoredReport(companyId, after, args.layout ?? "fleek", { lines });
          await recordQuestions(companyId, after.header, trial.confirm, { items: trial.items });
        } catch {
          // The build below reports what went wrong.
        }
      }
      const answered = answers.length ? await stored(() => answerItems(companyId, report.header.project_id, answers.map((a) => ({ ref: a.ref, status: a.status, answer: a.answer ?? null })), who.email)) : { saved: [], unknown: [] };

      let built: Awaited<ReturnType<typeof buildSaveAndRecord>> | null = null;
      let buildError: string | null = null;
      if (args.build_files !== false) {
        try {
          built = await buildSaveAndRecord(companyId, after, args.layout ?? "fleek", who.email);
        } catch (err) {
          buildError = err instanceof Error ? err.message : String(err);
        }
      }
      // An answer to a question first raised by this build can only be saved once the build has recorded it.
      let lateAnswers: { saved: string[]; unknown: string[] } = { saved: [], unknown: [] };
      if (built && answered.unknown.length) {
        lateAnswers = await stored(() => answerItems(companyId, report.header.project_id, answers.filter((a) => answered.unknown.includes(a.ref)).map((a) => ({ ref: a.ref, status: a.status, answer: a.answer ?? null })), who.email));
      }
      const notSaved = built ? lateAnswers.unknown : answered.unknown;

      return {
        summary:
          `Saved the analysis for ${label(report)} (${check.stats.groups} groups, ${check.stats.reasons} reasons, ${check.stats.questions} questions). ` +
          (built ? `Built ${built.saved.length} file${built.saved.length === 1 ? "" : "s"}: ${built.saved.map((f) => f.file_name).join(", ")}. ` : buildError ? `THE FILES WERE NOT BUILT: ${buildError} ` : "") +
          (notSaved.length ? `${notSaved.length} answer(s) were not saved (no such question): ${notSaved.join(", ")}. ` : "") +
          (built?.questions.error ? `${built.questions.error} ` : "") +
          "Nothing in Procore was changed.",
        fully_confirmed: !buildError && !notSaved.length && !built?.questions.error,
        audit: { project_id: String(report.header.project_id), entity_type: "project" as const, entity_id: report.header.id, entity_name: `${label(report)} analysis` },
        results: {
          report: refOf(after),
          analysis_saved: true,
          read_back: "the saved analysis reads back the same as what was sent",
          checked_against_stored_cost_codes: check.stats,
          warnings: check.warnings,
          answers_saved: [...answered.saved, ...lateAnswers.saved],
          answers_not_saved: notSaved,
          ...(built
            ? {
                files: built.saved.map((f) => ({ name: f.file_name, kind: f.kind, bytes: f.size_bytes })),
                files_check: built.summary,
                questions: built.questions,
                download: "From the Cost Reports tab in Holdpoint (open the report, Files).",
              }
            : { files: buildError ? `not built: ${buildError}` : "not asked for" }),
          next: "Read the report and its questions back with get_cost_report_review. When the PM has answered, record the answers with answer_cost_report_questions and mark the report final with finalise_cost_report.",
        },
      };
    },
  }),

  defineWriteTool({
    name: "answer_cost_report_questions",
    title: "Record answers to a project's cost report questions",
    description:
      "Records answers to the questions a project's cost reports carry from month to month (the To confirm items: your own questions, the forecast checks and the money to chase). " +
      "An answered question stays answered on next month's To confirm sheet instead of being asked again. List the questions and their ids with get_cost_report_review. " +
      "Changes Holdpoint only, never Procore, and never a report's figures. Needs edit access to Cost Reports in Holdpoint.",
    target: "holdpoint",
    maxItems: 50,
    destructive: false,
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      answers: z.array(answerSchema).min(1).max(50).describe("One entry per question answered."),
    }),
    preview: async (args, ctx) => {
      await requireCostReports(ctx, "edit");
      const items = new Map((await stored(() => listItems(String(ctx.companyId), args.project_id))).map((i) => [i.ref, i]));
      const blockers: string[] = [];
      const dup = args.answers.map((a) => a.ref).filter((r, i, all) => all.indexOf(r) !== i);
      if (dup.length) blockers.push(`Listed twice: ${[...new Set(dup)].join(", ")}.`);
      const unknown = args.answers.filter((a) => !items.has(a.ref)).map((a) => a.ref);
      if (unknown.length) blockers.push(`This project has no question with the id: ${unknown.join(", ")}. List them with get_cost_report_review.`);
      const noAnswer = args.answers.filter((a) => a.status !== "open" && !(a.answer ?? "").trim()).map((a) => a.ref);
      if (noAnswer.length) blockers.push(`Give the answer for: ${noAnswer.join(", ")}.`);
      const cleared = args.answers.filter((a) => a.status === "open" && !(a.answer ?? "").trim() && (items.get(a.ref)?.answer ?? "").trim());
      const warnings = cleared.map((a) => `Reopening ${a.ref} clears its answer ("${items.get(a.ref)!.answer!.replace(/\s+/g, " ").slice(0, 160)}"). To keep it, send it again in answer.`);
      return {
        warnings,
        summary: `Record ${args.answers.length} answer${args.answers.length === 1 ? "" : "s"} to cost report questions for project ${args.project_id}. Saved in Holdpoint only.`,
        blockers,
        changes: {
          saves_to: "Holdpoint (Supabase): cost_report_items",
          format: "ref | question | now | becomes | answer",
          rows: args.answers
            .filter((a) => items.has(a.ref))
            .map((a) => [a.ref, items.get(a.ref)!.question.replace(/\s+/g, " ").slice(0, 200), items.get(a.ref)!.status, a.status, (a.answer ?? "").slice(0, 300)].join(" | ")),
        },
      };
    },
    apply: async (args, ctx) => {
      const who = await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const res = await stored(() => answerItems(companyId, args.project_id, args.answers.map((a) => ({ ref: a.ref, status: a.status, answer: a.answer ?? null })), who.email));
      const after = new Map((await stored(() => listItems(companyId, args.project_id))).map((i) => [i.ref, i]));
      const confirmed = args.answers.filter((a) => after.get(a.ref)?.status === a.status && (after.get(a.ref)?.answer ?? "") === (a.answer?.trim() ?? ""));
      return {
        summary: `Recorded ${confirmed.length} of ${args.answers.length} answers for project ${args.project_id}.${res.unknown.length ? ` Not found: ${res.unknown.join(", ")}.` : ""} The next files built will show them on the To confirm sheet.`,
        fully_confirmed: confirmed.length === args.answers.length,
        audit: { project_id: String(args.project_id), entity_type: "project" as const, entity_id: String(args.project_id), entity_name: `cost report questions answered (${confirmed.length})` },
        results: { format: ITEM_FORMAT, rows: args.answers.filter((a) => after.has(a.ref)).map((a) => itemRow(after.get(a.ref)!)), not_found: res.unknown },
      };
    },
  }),

  defineWriteTool({
    name: "finalise_cost_report",
    title: "Mark a stored cost report final",
    description:
      "Marks a stored draft cost report final: the version of the month that stands. A final report is never changed or overwritten; a correction is a new capture, and marking that one final turns this one to 'superseded' (kept, not deleted). " +
      "A report whose capture was not complete (a register not read in full, or a figure that did not tie to Procore) cannot be marked final without a reason, which is recorded with it. " +
      "Changes Holdpoint only, never Procore. Needs edit access to Cost Reports in Holdpoint.",
    target: "holdpoint",
    maxItems: 1,
    destructive: false,
    input: z.object({
      ...selector,
      reason: z.string().max(1000).optional().describe("Needed only when the capture is not complete: why it is being accepted as it is. Recorded with the report."),
    }),
    state: reportState,
    preview: async (args, ctx) => {
      await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, args);
      const h = report.header;
      const blockers: string[] = [];
      const warnings: string[] = [];
      const problems = ((report.completeness as { problems?: string[] }).problems ?? []).slice(0, 20);
      if (!h.complete && !(args.reason ?? "").trim()) blockers.push(`The capture is not complete (${problems.length} problem${problems.length === 1 ? "" : "s"}), so a reason is needed to mark it final. Or capture the month again.`);
      const [versions, items, comparison, files] = await Promise.all([
        stored(() => listReports(companyId, { projectId: h.project_id, month: h.report_month })),
        stored(() => listItems(companyId, h.project_id)),
        stored(() => getComparison(h.id)),
        stored(() => listFiles(h.id)),
      ]);
      const otherFinal = versions.filter((v) => v.status === "final" && v.id !== h.id);
      // Already final is only worth running again when an earlier final was left standing beside it.
      if (h.status === "superseded" || (h.status === "final" && !otherFinal.length)) blockers.push(`Version ${h.version} is already ${h.status}.`);
      else if (h.status === "final") warnings.push(`Version ${h.version} is already final. This only finishes the job: of the versions that read as final, the one marked last stays and the others become superseded.`);
      const later = versions.filter((v) => v.version > h.version && v.status === "draft");
      if (otherFinal.length) warnings.push(`Version ${otherFinal.map((v) => v.version).join(", ")} of this month is final now and becomes superseded.`);
      if (later.length) warnings.push(`There is a later draft of this month (version ${later.map((v) => v.version).join(", ")}). Make sure this is the version to keep.`);
      if (!report.analysis) warnings.push("No analysis is saved: the reasons, groups and section answers in the files are blank.");
      if (!files.length) warnings.push("No files have been built for this report.");
      const open = items.filter((i) => i.status === "open" && raisedFor(i, h.report_month));
      if (open.length) warnings.push(`${open.length} question${open.length === 1 ? " is" : "s are"} still open for this month. They carry to next month.`);
      const unresolved = comparison.filter((c) => c.cause === "unresolved");
      if (!comparison.length) warnings.push("This report has not been compared with the CA's report.");
      else if (unresolved.length) warnings.push(`${unresolved.length} difference${unresolved.length === 1 ? "" : "s"} from the CA's report ${unresolved.length === 1 ? "is" : "are"} unresolved.`);
      return {
        summary: `Mark ${label(report)} final. It cannot be changed afterwards. Saved in Holdpoint only.`,
        blockers,
        warnings,
        changes: {
          saves_to: "Holdpoint (Supabase): cost_reports.status",
          report: refOf(report),
          status: `${h.status} → final`,
          capture_complete: h.complete,
          ...(h.complete ? {} : { capture_problems: problems, reason_recorded: args.reason ?? null }),
          headline: { revised_budget: h.revised_budget, forecast_final_cost: h.forecast_final_cost, profit_approved: h.profit_approved, profit_incl_pending: h.profit_incl_pending, claimed_to_date: h.claimed_to_date, cash_position: h.cash_position },
        },
      };
    },
    apply: async (args, ctx, state) => {
      const who = await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, state ? { report_id: state } : args);
      await stored(() => markFinal(companyId, report.header.id, who.email, args.reason ?? null));
      const after = await stored(() => getReport(companyId, { id: report.header.id }));
      const ok = after?.header.status === "final";
      return {
        summary: ok ? `${label(report)} is now final. Nothing in Procore was changed.` : `${label(report)} does not read back as final. Check it with get_cost_report_history.`,
        fully_confirmed: ok,
        audit: { project_id: String(report.header.project_id), entity_type: "project" as const, entity_id: report.header.id, entity_name: `${label(report)} marked final` },
        results: { report: after ? refOf(after) : refOf(report), ...(after ? await stored(() => getFinalInfo(after.header.id)) : {}) },
      };
    },
  }),

  defineWriteTool({
    name: "save_cost_report_comparison",
    title: "Compare a stored cost report with the CA's report",
    description:
      "Records how a stored cost report compares with the contract administrator's report for the same month: one row per figure, ours beside theirs, the difference, and its cause. " +
      "Our figure is always read from the stored report, never typed in (except 'other:' rows for something Holdpoint does not store). You supply the CA's figure from their file, and the cause: " +
      "match, timing (read on different dates), basis (both right, measured differently), ca_error, our_error, missing_in_procore or unresolved. Every cause except match and unresolved needs the evidence in `explanation`. " +
      "Neither report is assumed correct: only name an error with evidence. Replaces any comparison saved before for this report (send every row each time). " +
      "Changes Holdpoint only, never Procore, and never the report's figures. Needs edit access to Cost Reports in Holdpoint.",
    target: "holdpoint",
    maxItems: 200,
    destructive: false,
    input: comparisonInput,
    state: reportState,
    preview: async (args, ctx) => {
      await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, args);
      const lines = await stored(() => getReportLines(report.header.id));
      const built = buildComparison(args.rows, report, lines);
      const before = await stored(() => getComparison(report.header.id));
      return {
        summary: `Save the comparison of ${label(report)} with the CA's report: ${built.summary.rows} figures, ${built.summary.matched} match, ${built.summary.explained} differ with a cause, ${built.summary.unresolved} unresolved. Saved in Holdpoint only.`,
        blockers: built.problems,
        warnings: [...built.warnings, ...(before.length ? [`This replaces the ${before.length} comparison rows already saved for this report.`] : [])],
        changes: {
          saves_to: "Holdpoint (Supabase): cost_report_comparisons",
          report: refOf(report),
          source_file: args.source_file,
          summary: built.summary,
          format: COMPARISON_FORMAT,
          rows: built.rows.map((r) => [savedFigureName(r), figureText(r.ours), figureText(r.theirs), r.difference === null ? "" : r.difference.toFixed(2), CAUSE_LABELS[r.cause], r.explanation ?? ""].join(" | ")),
          note: "Ours is read from the stored report, except rows marked as typed in. Difference = ours less theirs.",
        },
      };
    },
    apply: async (args, ctx, state) => {
      const who = await requireCostReports(ctx, "edit");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, state ? { report_id: state } : args);
      const lines = await stored(() => getReportLines(report.header.id));
      const built = buildComparison(args.rows, report, lines);
      if (built.problems.length) throw new ToolError(`The comparison cannot be saved: ${built.problems.join(" ")}`, "Fix it and preview again.");
      const fileOf = new Map(args.rows.map((r) => [r.figure.trim(), r.source_file?.trim() || args.source_file]));
      const saved = await stored(() =>
        saveComparison(
          companyId,
          report.header.id,
          built.rows.map((r) => ({ seq: r.seq, figure: savedFigureName(r), ours: r.ours, theirs: r.theirs, difference: r.difference, cause: r.cause, explanation: r.explanation, source_file: fileOf.get(r.key) ?? args.source_file })),
          who.email,
        ),
      );
      const after = await stored(() => getComparison(report.header.id));
      const sum = (xs: Array<number | null>) => Math.round(xs.reduce((s: number, x) => s + (x ?? 0), 0) * 100) / 100;
      const ok = after.length === built.rows.length && sum(after.map((r) => r.theirs)) === sum(built.rows.map((r) => r.theirs)) && sum(after.map((r) => r.ours)) === sum(built.rows.map((r) => r.ours));
      return {
        summary: `Saved the comparison of ${label(report)} with the CA's report: ${saved} figures, ${built.summary.matched} match, ${built.summary.explained} differ with a cause, ${built.summary.unresolved} unresolved.${ok ? "" : " IT DOES NOT READ BACK THE SAME: read it with get_cost_report_review."}`,
        fully_confirmed: ok,
        audit: { project_id: String(report.header.project_id), entity_type: "project" as const, entity_id: report.header.id, entity_name: `${label(report)} compared with the CA's report` },
        results: { report: refOf(report), rows_saved: saved, summary: built.summary, warnings: built.warnings, shown: "In the Cost Reports tab on the report's page, and with get_cost_report_review." },
      };
    },
  }),

  defineReadTool({
    name: "get_cost_report_review",
    title: "A stored cost report's analysis, questions and CA comparison",
    description:
      "For one stored cost report: the analysis saved on it (groups with their totals, reasons, section answers), the questions the project carries from month to month with their answers, the comparison with the CA's report (ours, theirs, difference, cause), whether it is final, and the files built for it (names only; they are downloaded from the Cost Reports tab). " +
      "Use it before answering questions or comparing, and to check what was saved. The figures themselves are in get_cost_report_history. Reads Holdpoint, not Procore. Needs view access to Cost Reports in Holdpoint.",
    input: z.object({
      ...selector,
      questions: z.enum(["open", "this_month", "all"]).optional().describe("Which of the project's questions to list: 'open' (default), 'this_month' (every one this month's report raised) or 'all'."),
      include_analysis: z.boolean().optional().describe("Include the saved analysis in full (default true)."),
    }),
    handler: async (args, ctx) => {
      await requireCostReports(ctx, "view");
      const companyId = String(ctx.companyId);
      const report = await pick(companyId, args);
      const h = report.header;
      const [lines, items, comparison, final, files] = await Promise.all([
        stored(() => getReportLines(h.id)),
        stored(() => listItems(companyId, h.project_id)),
        stored(() => getComparison(h.id)),
        stored(() => getFinalInfo(h.id)),
        stored(() => listFiles(h.id)),
      ]);
      const which = args.questions ?? "open";
      const chosen = items.filter((i) => (which === "all" ? true : which === "this_month" ? raisedFor(i, h.report_month) : i.status === "open"));
      const parsed = report.analysis ? analysisSchema.safeParse(report.analysis) : null;
      const analysis = parsed?.success ? parsed.data : null;
      const byCause: Record<string, number> = {};
      for (const c of comparison) byCause[c.cause] = (byCause[c.cause] ?? 0) + 1;
      return {
        ...refOf(report),
        final: h.status === "final" ? final : null,
        analysis: !report.analysis
          ? "None saved yet. Save one with save_cost_report_analysis."
          : {
              ...(analysis ? { checked_against_stored_cost_codes: checkAnalysis(analysis, lines).stats } : { note: "The saved analysis is not in the current shape; save it again." }),
              ...(analysis
                ? {
                    groups: {
                      format: "group | codes | over/(under) | movement since last month | reason",
                      rows: groupTotals(analysis, lines).map((g, i) => [g.group, g.codes, g.over_under.toFixed(2), g.movement === null ? "" : g.movement.toFixed(2), analysis.groups[i].reason.replace(/\s+/g, " ")].join(" | ")),
                    },
                  }
                : {}),
              ...(args.include_analysis === false ? {} : { saved: report.analysis }),
            },
        questions: {
          showing: which,
          total_for_project: items.length,
          open: items.filter((i) => i.status === "open").length,
          format: ITEM_FORMAT,
          rows: chosen.slice(0, 150).map(itemRow),
          ...(chosen.length > 150 ? { truncated: `${chosen.length - 150} more not shown.` } : {}),
        },
        ca_comparison: comparison.length
          ? {
              rows: comparison.length,
              by_cause: byCause,
              source_files: [...new Set(comparison.map((c) => c.source_file).filter(Boolean))],
              saved: comparison[0].created_at,
              ours_typed_in: comparison.filter((c) => isTypedIn(c.figure)).length,
              format: COMPARISON_FORMAT,
              table: comparison.map((c) => [c.figure, figureText(c.ours), figureText(c.theirs), c.difference === null ? "" : c.difference.toFixed(2), CAUSE_LABELS[c.cause as keyof typeof CAUSE_LABELS] ?? c.cause, c.explanation ?? ""].join(" | ")),
            }
          : "Not compared with the CA's report yet. Record it with save_cost_report_comparison.",
        files: files.map((f) => `${f.file_name} (${f.kind}, built ${f.created_at.slice(0, 10)})`),
      };
    },
  }),
];
