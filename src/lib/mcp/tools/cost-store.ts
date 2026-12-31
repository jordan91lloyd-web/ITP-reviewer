// ─── Cost report store tools ─────────────────────────────────────────────────
//   capture_cost_report      — reads everything Procore holds for one project
//                              and month and saves it in Holdpoint as a new
//                              draft version. Procore is read, never changed.
//   get_cost_report_history  — the stored reports: every month for a project
//                              (or every project), one stored report in full,
//                              or one of its registers.
// Both need the caller's Holdpoint `cost_reports` permission (edit to capture,
// view to read). Storage is in src/lib/cost-report-store/store.ts.

import { z } from "zod";
import { defineReadTool, defineWriteTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { requireCostReports } from "../../cost-report-store/access";
import { CostStoreError, expectedCounts, getRegister, getReport, getReportLines, listReports, saveCapture, type ReportHeader } from "../../cost-report-store/store";
import { collectCostReport, REGISTERS, resolveCapturePlan, type CaptureOptions } from "./cost-capture";
import { monthEnd, monthLabel, type ClaimRecord } from "./cost-position";
import { monthEndReadiness, type InvoiceRecord, type ReadinessInput } from "../../cost-report-store/readiness";
import type { CostCapture } from "./cost-capture";

/** The month-end readiness of a capture fresh from Procore (the same check a stored report gets). */
export function readinessOfCapture(c: CostCapture): ReturnType<typeof monthEndReadiness> {
  const whole = (register: "client_claims" | "subcontractor_invoices") => (c.completeness.sections.find((s) => s.section === register)?.status === "complete" ? c.registers[register] : null);
  const input: ReadinessInput = {
    month: c.report_month,
    captured_at: c.captured_at,
    source: c.source,
    as_of_snapshot: c.as_of_snapshot?.name ?? null,
    compare_snapshot: c.compare_snapshot?.name ?? null,
    complete: c.completeness.complete,
    problems: c.completeness.problems,
    snapshots: c.snapshots.map((s) => ({ name: s.name, created: s.created })),
    derived: c.derived,
    lines: c.lines
      .filter((l) => l.status !== "removed")
      .map((l) => ({ ftc: l.figures.forecast_to_complete, prev_ftc: l.previous ? l.previous.figures.forecast_to_complete : null, forecast_edits: l.forecast_lines.map((f) => f.updated_at ?? f.created_at ?? "").filter(Boolean) })),
    claims: whole("client_claims") as ClaimRecord[] | null,
    invoices: whole("subcontractor_invoices") as InvoiceRecord[] | null,
  };
  return monthEndReadiness(input);
}

const MONTH = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .describe("The month the report is for, YYYY-MM (e.g. '2026-11').");

// A figure that is not known shows as "?", never as a blank that reads as nil.
const d = (n: number | null) => (n === null ? "?" : String(Math.round(n)));

/** Storage errors read as tool errors with their hint. */
async function stored<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof CostStoreError) throw new ToolError(err.message, err.hint);
    throw err;
  }
}

const HISTORY_FORMAT =
  "month | version | status | budget as at | captured | complete | revised budget | forecast final cost | profit (approved) | margin % | profit incl. pending variations | margin % | claimed to date | cash position | report id";
const historyRow = (r: ReportHeader) =>
  [
    r.report_month,
    `v${r.version}`,
    r.status,
    r.source === "snapshot" ? `snapshot "${r.as_of_snapshot_name ?? "?"}"` : "live",
    r.captured_at.slice(0, 10),
    r.complete ? "yes" : "NO",
    d(r.revised_budget),
    d(r.forecast_final_cost),
    d(r.profit_approved),
    r.margin_approved_pct ?? "",
    d(r.profit_incl_pending),
    r.margin_incl_pending_pct ?? "",
    d(r.claimed_to_date),
    d(r.cash_position),
    r.id,
  ].join(" | ");

const captureInput = z.object({
  project_id: z.number().int().describe("Procore project id."),
  report_month: MONTH,
  as_of: z
    .string()
    .optional()
    .describe("Take the budget figures from a budget snapshot (its id or part of its name) instead of the live budget. Use this for a month that has already closed. Omit, or 'live', for the live budget."),
  compare_to: z
    .string()
    .optional()
    .describe("Snapshot to compare against (id or part of its name). Default: the latest snapshot before the figures captured. 'none' for no comparison."),
  budget_view: z.string().optional().describe("Budget view id or name. Default: the project's standard budgeting view."),
  include_direct_costs: z.boolean().optional().describe("Store every direct cost with its coded lines (default true). Set false to skip it on a job with thousands of direct costs."),
  dry_run: z.boolean().optional().describe("Do the whole read and every check, but save nothing: returns the headline, completeness and row counts only. Use to test a capture."),
});

const optionsOf = (a: z.infer<typeof captureInput>): CaptureOptions => ({
  projectId: a.project_id,
  reportMonth: a.report_month,
  asOf: a.as_of ?? null,
  compareTo: a.compare_to ?? null,
  budgetView: a.budget_view ?? null,
  includeDirectCosts: a.include_direct_costs,
});

export const costStoreTools = [
  defineWriteTool({
    name: "capture_cost_report",
    title: "Capture a month's cost report into Holdpoint",
    target: "holdpoint",
    maxItems: 1,
    destructive: false,
    description:
      "Reads EVERYTHING Procore holds for one project's cost report and saves it in Holdpoint as a new draft version for that month, so it can be read back, compared month on month and built into the report files. " +
      "Stored in full, to the cent: every cost code with every budget column and last month's figures, every forecast line and note, and every record of each register (head contracts, client claims, head contract and subcontract variations, change events with their lines, commitments, subcontractor invoices, EOT / delay notices, budget changes, direct costs, cashflow), plus program dates, profit on both bases, cash position and the forecast checks. " +
      "Everything is read fresh (no cache). The result says whether every register was read to its last row and whether the figures tie to Procore's own budget totals; a capture that is not complete is still saved, marked incomplete, with the reasons. " +
      "Any figure that rests on a register that could not be read in full is stored as not known (null), never as nil. Compared by default with the snapshot named for the month before. " +
      "Saved whole or not at all, then read back and added up before it counts as stored. " +
      "Never overwrites: capturing the same month again adds a new version. Procore is only read, never changed. Uses about 30 to 60 Procore requests. " +
      "The preview shows the project, month, which budget figures and comparison snapshot would be used, and versions already stored. Needs edit access to Cost Reports in Holdpoint.",
    input: captureInput,
    preview: async (args, ctx) => {
      await requireCostReports(ctx, "edit");
      const plan = await resolveCapturePlan(ctx, optionsOf(args));
      const warnings: string[] = [];
      const blockers: string[] = [];
      let existing: ReportHeader[] = [];
      try {
        existing = await listReports(String(ctx.companyId), { projectId: args.project_id, month: args.report_month });
      } catch (err) {
        if (!(err instanceof CostStoreError)) throw err;
        const msg = err.hint ? `${err.message} ${err.hint}` : err.message;
        if (args.dry_run) warnings.push(`${msg} (A dry run saves nothing, so it can still go ahead.)`);
        else blockers.push(msg);
      }
      const today = new Date().toISOString().slice(0, 10);
      const end = monthEnd(args.report_month)!;
      if (args.report_month > today.slice(0, 7)) warnings.push(`${monthLabel(args.report_month)} has not started yet.`);
      if (!plan.asOf && end < today) {
        warnings.push(
          `${monthLabel(args.report_month)} has closed, but the budget figures would be read live (as at today). Client claims are cut off at ${end}; costs and forecasts are not. For figures as they stood at month end, pass as_of with that month's snapshot.`,
        );
      }
      if (plan.asOf && plan.asOf.approval_status && plan.asOf.approval_status !== "approved") warnings.push(`Snapshot "${plan.asOf.name}" is ${plan.asOf.approval_status.replace(/_/g, " ")}, not approved.`);
      if (plan.asOf) warnings.push("Forecast line items and the registers (claims, variations, commitments and so on) are always as Procore holds them today; only the budget figures come from the snapshot.");
      if (!plan.compare) warnings.push("No comparison snapshot: the capture will have no last-month figures.");
      else if (!args.compare_to && !/^named for/.test(plan.compareHow)) warnings.push(`Comparison snapshot "${plan.compare.name}": ${plan.compareHow}. Pass compare_to to choose another.`);
      if (existing.some((r) => r.status === "final")) warnings.push("A final version already exists for this month. It will be kept; this capture is saved beside it as a new draft.");
      return {
        summary: args.dry_run
          ? `Dry run: read ${monthLabel(args.report_month)} for ${plan.project.name ?? `project ${args.project_id}`} from Procore and check it. Nothing is saved.`
          : `Capture ${monthLabel(args.report_month)} for ${plan.project.name ?? `project ${args.project_id}`} into Holdpoint as draft version ${Math.max(0, ...existing.map((r) => r.version)) + 1}. Procore is read only.`,
        blockers,
        changes: {
          saves_to: args.dry_run ? "nothing (dry run)" : "Holdpoint (Supabase): cost_reports, cost_report_lines, cost_report_registers",
          project: plan.project,
          report_month: args.report_month,
          budget_view: plan.view.name,
          budget_figures_from: plan.asOf ? { snapshot: plan.asOf.name, taken: plan.asOf.created_at.slice(0, 10), approval_status: plan.asOf.approval_status ?? null } : "the live budget, as at the moment of capture",
          compared_to: plan.compare ? { snapshot: plan.compare.name, taken: plan.compare.created_at.slice(0, 10), approval_status: plan.compare.approval_status ?? null, chosen_because: plan.compareHow } : null,
          other_snapshots: plan.snapshots
            .filter((s) => s.id !== plan.asOf?.id && s.id !== plan.compare?.id)
            .slice(0, 12)
            .map((s) => `${s.name} (${s.created_at.slice(0, 10)}${s.approval_status ? `, ${s.approval_status.replace(/_/g, " ")}` : ""})`),
          claims_counted_up_to: end,
          registers: [...REGISTERS].filter((r) => r !== "direct_costs" || args.include_direct_costs !== false),
          already_stored_for_this_month: existing.length ? { format: HISTORY_FORMAT, rows: existing.map(historyRow) } : "nothing yet",
        },
        warnings,
      };
    },
    apply: async (args, ctx) => {
      const who = await requireCostReports(ctx, "edit");
      const capture = await collectCostReport(ctx, optionsOf(args));
      const want = expectedCounts(capture);
      // saveCapture reads back what it saved (row counts and what the cost codes add up to)
      // and removes the report again if anything is short; it throws rather than keep a part.
      const saved = args.dry_run
        ? { id: "not-saved", version: 0, ...want }
        : await stored(() => saveCapture(String(ctx.companyId), capture, { email: who.email, procoreUserId: ctx.procoreUserId }));

      const c = capture.completeness;
      const name = capture.project.name ?? `project ${capture.project.id}`;
      return {
        summary:
          (args.dry_run
            ? `Dry run, nothing saved: read ${monthLabel(capture.report_month)} for ${name} (${saved.lines} cost codes, ${Object.values(saved.registers).reduce((s, n) => s + n, 0)} register records). `
            : `Saved ${monthLabel(capture.report_month)} for ${name} as draft version ${saved.version} (${saved.lines} cost codes, ${Object.values(saved.registers).reduce((s, n) => s + n, 0)} register records). `) +
          (c.complete ? (capture.as_of_snapshot ? "Every register was read in full and the cost codes add up." : "Every register was read in full and the figures tie to Procore's budget totals.") : `NOT COMPLETE: ${c.problems.length} problem${c.problems.length === 1 ? "" : "s"} listed below.`),
        fully_confirmed: true,
        audit: { project_id: String(capture.project.id), entity_type: "project" as const, entity_id: saved.id, entity_name: `${name} cost report ${capture.report_month} ${args.dry_run ? "dry run" : `v${saved.version}`}` },
        results: {
          saved_to_holdpoint: !args.dry_run,
          report_id: args.dry_run ? null : saved.id,
          project: capture.project,
          report_month: capture.report_month,
          version: args.dry_run ? null : saved.version,
          status: args.dry_run ? "not saved" : "draft",
          captured_at: capture.captured_at,
          budget_figures_from: capture.as_of_snapshot ? `snapshot "${capture.as_of_snapshot.name}"` : "live budget",
          compared_to: capture.compare_snapshot?.name ?? null,
          complete: c.complete,
          problems: c.problems,
          month_end_readiness: (() => {
            const r = readinessOfCapture(capture);
            return { ready: r.ready, summary: r.summary, format: "item | state | detail | who can fix it", rows: r.items.map((x) => [x.label, x.state, x.detail, x.who ?? ""].join(" | ")) };
          })(),
          headline: capture.headline,
          profit_note: capture.profit.note,
          claim_warnings: (capture.derived.claims as { warnings?: string[] } | null)?.warnings ?? [],
          figures_not_known: capture.derived.not_read_in_full,
          [args.dry_run ? "read" : "saved"]: { cost_codes: saved.lines, registers: saved.registers },
          checks: {
            forecast_checks: (capture.derived.checks as { forecast: unknown[] }).forecast.length,
            cost_codes_with_forecast_notes: capture.lines.filter((l) => l.forecast_notes).length,
            forecast_lines: capture.lines.reduce((s, l) => s + l.forecast_lines.length, 0),
            forecast_lines_not_matching_forecast_to_complete: capture.derived.forecast_lines_not_matching_forecast_to_complete,
          },
          failed_ties: c.ties.filter((t) => !t.ok),
          reconciliations: capture.derived.reconciliations,
          sections: {
            format: "section | status | rows kept | Procore's count | note",
            rows: c.sections.map((m) => [m.section, m.status, m.rows, m.procore_total ?? "", m.note ?? m.error ?? ""].join(" | ")),
          },
          ties: { checked: c.ties.length, failed: c.ties.filter((t) => !t.ok).length, against_procore_totals: c.ties_against_procore_totals },
          procore_requests: c.procore_requests,
          next: args.dry_run ? "Nothing was saved. Run again without dry_run to store it." : "Read it back with get_cost_report_history (report_id). Nothing in Procore was changed.",
        },
      };
    },
  }),

  defineReadTool({
    name: "get_cost_report_history",
    title: "Stored cost reports (month on month)",
    description:
      "The cost reports stored in Holdpoint by capture_cost_report. Three uses: " +
      "(1) no report selected: list stored reports, one line each (month, version, status, revised budget, forecast final cost, profit on approved figures and including pending variations, claimed, cash), for one project or all, to track a job month on month; " +
      "(2) report_id, or project_id + report_month (+ version): one stored report: headline, profit on both bases, claims and cash, checks, program, completeness, and every cost code with last month's figures; " +
      "(3) the same plus `register`: every record of one stored register (e.g. client_claims, variations, change_events, commitments, subcontractor_invoices, direct_costs, cashflow), paged. " +
      "Figures are as captured, ex GST: this reads Holdpoint, not Procore. Needs view access to Cost Reports in Holdpoint.",
    input: z.object({
      project_id: z.number().int().optional().describe("Procore project id. Omit to list every project's stored reports."),
      report_month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional()
        .describe("Month, YYYY-MM (e.g. '2026-11'). With project_id: read that month's stored report. Alone: list that month across projects."),
      version: z.number().int().min(1).optional().describe("Version of the month's report. Default: the latest."),
      report_id: z.string().uuid().optional().describe("A stored report's id (from the list)."),
      register: z.enum(REGISTERS).optional().describe("Return every record of this register for the selected report instead of the report itself."),
      include_cost_codes: z.boolean().optional().describe("Include the cost code table when reading one report (default true)."),
      only_cost_codes: z.boolean().optional().describe("Return just the cost code table (with forecast notes) for the selected report, when it does not fit beside the rest."),
      code_columns: z.enum(["standard", "full"]).optional().describe("'full' returns every budget column of every cost code, to the cent."),
      offset: z.number().int().min(0).optional().describe("With register: records to skip (default 0)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows: list mode default 60; register mode default 100."),
    }),
    handler: async (args, ctx) => {
      await requireCostReports(ctx, "view");
      const companyId = String(ctx.companyId);
      const one = args.report_id || (args.project_id !== undefined && args.report_month);

      // (1) List.
      if (!one) {
        if (args.register) throw new ToolError("Choose a report first.", "Pass report_id, or project_id and report_month, with register.");
        const cap = args.limit ?? 60;
        const all = await stored(() => listReports(companyId, { projectId: args.project_id, month: args.report_month, limit: 2000 }));
        const listFull = all.length >= 2000;
        // The latest version of each project and month, unless one project was asked for (then every version).
        const seen = new Set<string>();
        const rows = args.project_id !== undefined ? all : all.filter((r) => (seen.has(`${r.project_id}:${r.report_month}`) ? false : (seen.add(`${r.project_id}:${r.report_month}`), true)));
        if (!rows.length) {
          return { reports: 0, note: "No cost reports are stored yet" + (args.project_id !== undefined ? " for this project" : "") + ". Use capture_cost_report to store one." };
        }
        const byProject = new Map<number, ReportHeader[]>();
        for (const r of rows) {
          if (!byProject.has(r.project_id)) byProject.set(r.project_id, []);
          byProject.get(r.project_id)!.push(r);
        }
        let left = cap;
        const projects = [...byProject.entries()].map(([id, list]) => {
          const shown = list.slice(0, Math.max(left, 0));
          left -= shown.length;
          return { project: { id, name: list[0].project_name, number: list[0].project_number }, reports: list.length, rows: shown.map(historyRow) };
        });
        return {
          reports: rows.length,
          showing: args.project_id !== undefined ? "every version, newest month first" : "the latest version of each month, newest month first",
          format: HISTORY_FORMAT,
          projects: projects.filter((p) => p.rows.length),
          ...(listFull ? { list_limit: "Only the 2,000 most recent stored reports were read. Narrow by project_id or report_month to see older ones." } : {}),
          ...(rows.length > cap ? { truncated: `${rows.length - cap} more rows not shown. Narrow by project_id or report_month, or raise limit.` } : {}),
          note: "Figures as captured, ex GST. 'complete' = every register was read in full and the figures tied to Procore's totals at capture. '?' = not known at capture (never nil).",
        };
      }

      const report = await stored(() => getReport(companyId, { id: args.report_id, projectId: args.project_id, month: args.report_month, version: args.version }));
      if (!report) throw new ToolError("No stored cost report matches.", "List what is stored by calling get_cost_report_history with just project_id (or nothing).");
      const h = report.header;
      const versions = args.report_id ? [] : await stored(() => listReports(companyId, { projectId: h.project_id, month: h.report_month }));
      const ref = {
        report_id: h.id,
        project: { id: h.project_id, name: h.project_name, number: h.project_number },
        report_month: h.report_month,
        version: h.version,
        status: h.status,
        captured: h.captured_at,
        captured_by: h.captured_by,
        budget_figures_from: h.source === "snapshot" ? `snapshot "${h.as_of_snapshot_name ?? "?"}"` : "live budget at capture",
        compared_to: h.compare_snapshot_name,
        complete: h.complete,
        ...(versions.length > 1 ? { other_versions: versions.filter((v) => v.id !== h.id).map((v) => `v${v.version} ${v.status} (captured ${v.captured_at.slice(0, 10)})`), version_shown: args.version !== undefined ? "the version asked for" : h.status === "final" ? "the final version" : "the latest version (none is final)" } : {}),
      };

      // (3) One register.
      if (args.register) {
        const page = await stored(() => getRegister(h.id, args.register!, args.offset ?? 0, args.limit ?? 100));
        return {
          ...ref,
          register: args.register,
          total: page.total,
          offset: args.offset ?? 0,
          returned: page.items.length,
          ...(page.total > (args.offset ?? 0) + page.items.length ? { next_offset: (args.offset ?? 0) + page.items.length } : {}),
          items: page.items,
        };
      }

      // (2) One report.
      const completeness = report.completeness as { problems?: string[]; sections?: Array<{ section: string; status: string; rows: number; procore_total: number | null; note?: string; error?: string }>; ties?: Array<{ ok: boolean }> };
      const derived = report.derived as Record<string, unknown>;
      const checks = (derived.checks ?? {}) as { forecast?: Array<{ check: string; code: string; amount: number; detail: string }>; held_budget?: unknown; money_to_chase?: unknown };
      const out: Record<string, unknown> = args.only_cost_codes ? { ...ref } : {
        ...ref,
        budget_view: report.budget_view_name,
        headline: report.headline,
        profit: (report.totals as { profit?: unknown }).profit ?? null,
        cash_position: derived.cash_position ?? null,
        client_claims: derived.claims ?? null,
        checks: {
          forecast: {
            count: checks.forecast?.length ?? 0,
            format: "check | code | amount | detail",
            rows: (checks.forecast ?? []).slice(0, 40).map((f) => [f.check, f.code ?? "", Math.round(f.amount), f.detail].join(" | ")),
          },
          held_budget: checks.held_budget ?? null,
          money_to_chase: checks.money_to_chase ?? null,
        },
        program: report.program,
        completeness: {
          complete: h.complete,
          problems: completeness.problems ?? [],
          sections: {
            format: "section | status | rows kept | Procore's count | note",
            rows: (completeness.sections ?? []).map((m) => [m.section, m.status, m.rows, m.procore_total ?? "", m.note ?? m.error ?? ""].join(" | ")),
          },
          ties: { checked: completeness.ties?.length ?? 0, failed: (completeness.ties ?? []).filter((t) => !t.ok).length },
        },
        registers_available: "Pass `register` to read one in full: " + REGISTERS.join(", "),
        ...(report.analysis ? { analysis: report.analysis } : {}),
      };
      if (args.include_cost_codes !== false || args.only_cost_codes) {
        const lines = await stored(() => getReportLines(h.id));
        const full = args.code_columns === "full";
        const columnNames = full ? [...new Set(lines.flatMap((l) => Object.keys(l.columns)))] : [];
        out.cost_codes = {
          total: lines.length,
          format: full
            ? `code | description | ${columnNames.join(" | ")} | forecast to complete | prev over/(under) | prev forecast to complete`
            : "code | description | revised budget | committed | direct costs | job to date | forecast to complete | forecast final cost | over/(under) | prev over/(under) | movement | new or removed since the comparison",
          rows: lines.map((l) =>
            full
              ? [l.status === "current" ? l.code : `${l.code} (${l.status})`, l.description ?? "", ...columnNames.map((c) => (l.columns[c] ?? 0).toFixed(2)), l.forecast_to_complete.toFixed(2), l.prev_over_under === null ? "" : l.prev_over_under.toFixed(2), l.prev_forecast_to_complete === null ? "" : l.prev_forecast_to_complete.toFixed(2)].join(" | ")
              : [
                  l.code,
                  l.description ?? "",
                  Math.round(l.revised_budget),
                  Math.round(l.committed),
                  Math.round(l.direct_costs),
                  Math.round(l.job_to_date),
                  Math.round(l.forecast_to_complete),
                  Math.round(l.forecast_final_cost),
                  Math.round(l.over_under),
                  l.prev_over_under === null ? "" : Math.round(l.prev_over_under),
                  l.prev_over_under === null ? "" : Math.round(l.over_under - l.prev_over_under),
                  l.status === "current" ? "" : l.status,
                ].join(" | "),
          ),
          notes: lines.filter((l) => l.forecast_notes).map((l) => `${l.code}: ${l.forecast_notes!.replace(/\s+/g, " ").slice(0, 400)}`),
        };
      }
      // Keep under the result cap: forecast notes go first, then the table.
      const cc = out.cost_codes as { notes?: string[]; rows?: string[]; total?: number } | undefined;
      if (cc && JSON.stringify(out, null, 2).length > 56_000) {
        delete cc.notes;
        (out as { cost_codes_note?: string }).cost_codes_note = "Forecast notes were left out to fit. Call again with only_cost_codes: true to get the table with its notes.";
      }
      if (cc && JSON.stringify(out, null, 2).length > 56_000) {
        delete out.cost_codes;
        (out as { cost_codes_note?: string }).cost_codes_note = "The cost code table did not fit beside the rest of the report. Call again with only_cost_codes: true to get it.";
      }
      return out;
    },
  }),
];
