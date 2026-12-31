// ─── Cost analysis across time and across projects ───────────────────────────
//   get_cost_trend      — one project over its monthly budget snapshots: profit
//                         trend, codes that keep getting revised up, actual
//                         monthly spend on time-related codes vs the forecast,
//                         and what each month of delay costs.
//   get_cost_portfolio  — every live project on one line: result, movement,
//                         held budget, and the forecast checks that failed.
// Read-only. Pure logic lives in cost-checks.ts.

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { describeError, ToolError } from "../core/errors";
import { RateLimitError } from "../core/procore-client";
import {
  compareLines,
  fetchBudgetRows,
  fetchForecastLineItems,
  figures,
  fmt,
  isActiveLine,
  listSnapshots,
  pct,
  resolveBudgetView,
  round2,
  sumColumns,
  type BudgetLine,
  type SnapshotRef,
} from "./financials";
import {
  completionDateFromNotes,
  creepingCodes,
  forecastMonthlyRates,
  isTimeRelated,
  forecastChecks,
  heldBudget,
  monthsBetween,
  parseUserDate,
  runRates,
  runRateShortfalls,
  runRateWindow,
  type TrendPoint,
} from "./cost-checks";
import { overUnderMarginPct, profitBases } from "./cost-position";
import { mapLimit, norm, resolveProjects } from "./shared";
import { daysBetween, programDates } from "./program";

const d = (n: number) => String(Math.round(n));
const STALE_SNAPSHOT_DAYS = 45;
/** Sandbox, template and overhead "projects" that are not jobs. */
const NOT_A_JOB = /sandbox|test project|template|overheads|\beoi\b/i;

function toPoint(label: string, date: string, lines: BudgetLine[]): TrendPoint {
  const byCode = new Map<string, { description: string; f: ReturnType<typeof figures> }>();
  for (const l of lines) byCode.set(l.code, { description: l.description, f: figures(l.columns, l.ftc) });
  return { label, date, byCode };
}

export const costAnalysisTools = [
  defineReadTool({
    name: "get_cost_trend",
    title: "Cost trend over monthly snapshots",
    description:
      "One project's cost position over time, from its budget snapshots plus live figures: forecast final cost, spent to date, over/(under) and margin at each snapshot; " +
      "cost codes whose forecast final cost keeps getting revised up; actual monthly spend on time-related codes (prelims, staff, hire) against their forecast to complete, " +
      "so under-forecast codes show up; and the monthly burn, i.e. what each month of delay costs. " +
      "Forecast completion comes from `completion_date` or the dates quoted in forecast notes. Read-only. Use with get_cost_report, not instead of it.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      budget_view: z.string().optional().describe("Budget view id or name (default: the standard budgeting view)."),
      snapshots: z.number().int().min(2).max(12).optional().describe("How many recent snapshots to include (default 8)."),
      completion_date: z.string().optional().describe("Forecast completion (PC) date, YYYY-MM-DD or DD/MM/YYYY. Default: the date most quoted in forecast notes."),
    }),
    handler: async (args, ctx) => {
      const projectId = args.project_id;
      const procore = await ctx.procore();
      const project = await procore.get<Record<string, unknown>>(`/rest/v1.0/projects/${projectId}`).catch(() => null);
      const { view } = await resolveBudgetView(ctx, projectId, args.budget_view);
      const snaps = (await listSnapshots(ctx, projectId, view.id)).sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(-(args.snapshots ?? 8));
      if (!snaps.length) throw new ToolError("This budget view has no snapshots, so there is no trend.", "Take a budget snapshot at each month end (e.g. 'November 2026 Cost Report').");

      const points: TrendPoint[] = [];
      const totals: Array<{ p: TrendPoint; t: ReturnType<typeof figures> }> = [];
      const addPoint = (label: string, date: string, lines: BudgetLine[]) => {
        const p = toPoint(label, date, lines);
        const sum = sumColumns(lines);
        points.push(p);
        totals.push({ p, t: figures(sum.columns, sum.ftc) });
      };
      for (const s of snaps) {
        const rows = await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${s.id}/detail_rows`, projectId);
        addPoint(s.name, s.created_at, rows.lines);
      }
      const live = await fetchBudgetRows(ctx, `/rest/v1.0/budget_views/${view.id}/detail_rows`, projectId);
      const now = new Date().toISOString();
      addPoint("Live", now, live.lines);

      // Trend rows.
      const trendRows = totals.map(({ p, t }) =>
        [p.label, p.date.slice(0, 10), d(t.revised_budget), d(t.estimated_cost_at_completion), d(t.job_to_date), d(t.over_under), overUnderMarginPct(t) ?? "", d(t.pending_variations), d(profitBases(t).approved.profit), profitBases(t).approved.margin_pct ?? ""].join(" | "),
      );
      const first = totals[0].t;
      const last = totals[totals.length - 1].t;
      const worst = totals.reduce((a, b) => (b.t.over_under < a.t.over_under ? b : a));

      // Completion date.
      const today = now.slice(0, 10);
      let completion: { date: string; source: string } | null = null;
      if (args.completion_date) {
        const iso = parseUserDate(args.completion_date);
        if (!iso) throw new ToolError(`Can't read the date "${args.completion_date}".`, "Use YYYY-MM-DD or DD/MM/YYYY.");
        completion = { date: iso, source: "given" };
      }
      // Program dates: an imported Procore program, then forecast notes, then the project's projected finish.
      const program = await programDates(ctx, projectId, { eots: false }).catch(() => null);
      if (!completion && program?.forecast_pc && !program.actual_completion) completion = program.forecast_pc;
      if (!completion) {
        const fromNotes = completionDateFromNotes(live.lines.map((l) => l.forecast_notes), today);
        if (fromNotes) completion = { date: fromNotes.date, source: `forecast notes (quoted on ${fromNotes.mentions} code${fromNotes.mentions === 1 ? "" : "s"})` };
      }
      if (completion && completion.date <= today) completion = { ...completion, source: `${completion.source}; this date has passed, so ask the PM for the current forecast PC` };
      const monthsLeft = completion ? Math.max(0, Math.round(monthsBetween(today, completion.date) * 10) / 10) : null;

      // Run rates and shortfalls.
      const window = runRateWindow(points);
      const rates = window ? runRates(window) : [];
      const shortfalls = window && monthsLeft !== null ? runRateShortfalls(rates, monthsLeft) : [];
      const creep = creepingCodes(points);

      // Cost of a month's delay: per time-related code, the higher of actual spend and
      // the monthly rate in its forecast lines (staff costs are posted in lumps).
      const forecastItems = await fetchForecastLineItems(ctx, projectId).catch(() => null);
      const lineRates = forecastMonthlyRates(forecastItems?.items ?? []);
      const actualByCode = new Map(rates.map((r) => [r.code, r.per_month]));
      const burnRows = live.lines
        .filter((l) => isTimeRelated(l.description))
        .map((l) => {
          const actual = actualByCode.get(l.code) ?? 0;
          const fromLines = (l.budget_line_item_id && lineRates.get(l.budget_line_item_id)) || 0;
          return { code: l.code, description: l.description, actual, fromLines, used: Math.max(actual, fromLines) };
        })
        .filter((r) => r.used >= 1)
        .sort((a, b) => b.used - a.used);
      const burn = round2(burnRows.reduce((s, r) => s + r.used, 0));

      const delay = {
        per_month: burn,
        format: "code | description | actual per month | forecast line rate per month | used",
        rows: burnRows.slice(0, 15).map((r) => [r.code, r.description, d(r.actual), d(r.fromLines), d(r.used)].join(" | ")),
        note: "Each time-related code (prelims, staff, hire) at the higher of its actual monthly spend and the monthly rate in its forecast lines. Codes with neither are left out, so this is a floor: ask the PM for staff not in the forecast lines.",
      };

      return {
        project: { id: projectId, name: (project?.display_name as string) ?? (project?.name as string) ?? null },
        budget_view: view.name,
        program: program
          ? {
              contract_pc: program.contract_pc,
              revised_contract_pc: program.revised_contract_pc,
              forecast_pc: completion ?? program.forecast_pc,
              delay_days: (() => {
                const base = program.revised_contract_pc ?? program.contract_pc;
                const end = program.actual_completion ?? completion?.date ?? null;
                return base && end ? daysBetween(base.date, end) : null;
              })(),
              ...(program.disagreements.length ? { other_dates_seen: program.disagreements } : {}),
              note: "From get_program_dates. Pass completion_date to use the PM's date.",
            }
          : null,
        cost_of_one_month_delay: delay,
        trend: {
          format: "snapshot | taken | revised budget | forecast final cost | spent to date | over/(under) | margin % | pending variations | result on approved figures only | margin % approved only",
          basis: "over/(under) is Procore's projected over/under, which counts pending client variations as income where the budget view is set up that way; its margin % is of revised budget plus pending variations. The last two columns leave pending variations out: revised budget less forecast final cost, as a % of revised budget.",
          rows: trendRows,
          summary: `Over/(under) went from ${fmt(first.over_under)} at "${totals[0].p.label}" to ${fmt(last.over_under)} now; the worst point was ${fmt(worst.t.over_under)} at "${worst.p.label}".`,
          note: "Over/(under) is Procore's projected over/under, which includes pending variations. Snapshot dates are when the snapshot was taken, not the month it reports.",
        },
        creeping_codes: creep.length
          ? { format: "code | description | times worse | intervals | worsened by | over/(under) now", rows: creep.slice(0, 15).map((c) => [c.code, c.description, c.times_worse, c.intervals, d(c.worsened_by), d(c.over_under_now)].join(" | ")), note: "Over/(under) got worse at 3 or more snapshots (approved variations don't count). These codes are being under-forecast month after month." }
          : { rows: [], note: points.length < 4 ? "Needs at least 3 snapshots plus live." : "No code got worse 3 or more times." },
        spend_rate: window
          ? {
              window: { from: `${window.from.label} (${window.from.date.slice(0, 10)})`, to: `${window.to.label} (${window.to.date.slice(0, 10)})`, days: window.days },
              completion: completion ?? { date: null, source: "not found: pass completion_date" },
              months_left: monthsLeft,
              actual_spend: { format: "code | description | actual per month | forecast to complete", rows: rates.slice(0, 15).map((r) => [r.code, r.description, d(r.per_month), d(r.forecast_to_complete)].join(" | ")) },
              under_forecast: {
                format: "code | description | actual per month | needed to completion | forecast to complete | short by",
                rows: shortfalls.map((s) => [s.code, s.description, d(s.per_month), d(s.needed), d(s.forecast_to_complete), d(s.short_by)].join(" | ")),
                total_short: round2(shortfalls.reduce((s, r) => s + r.short_by, 0)),
              },
              note: "Actual spend = increase in job-to-date cost over the window, per month. Staff and hire costs are often posted in lumps, so a short window can over- or under-state a code: read the rate with its forecast lines. Treat 'short by' as a question for the PM.",
            }
          : { note: "Needs a snapshot at least 28 days before today to measure actual spend." },
      };
    },
  }),

  defineReadTool({
    name: "get_cost_portfolio",
    title: "Cost position across projects",
    description:
      "Every live project's cost position on one line, from Procore budgets: revised budget, forecast final cost, over/(under) and margin, movement since the latest snapshot, " +
      "held budget (margin, contingency, insurance) and the position without it, and how many forecast checks failed with the largest. " +
      "For a directors' overview; use get_cost_report for one project in detail. Read-only. About 5 Procore calls per project — narrow with project_ids or contains on big portfolios.",
    input: z.object({
      project_ids: z.array(z.number().int()).max(40).optional().describe("Projects to include. Default: every active project with a budget."),
      contains: z.string().optional().describe("Only projects whose name or number contains this text."),
    }),
    handler: async (args, ctx) => {
      let projects = await resolveProjects(ctx, args.project_ids);
      if (!args.project_ids?.length) projects = projects.filter((p) => !NOT_A_JOB.test(p.name));
      if (args.contains) projects = projects.filter((p) => norm(`${p.number ?? ""} ${p.name}`).includes(norm(args.contains)));
      if (!projects.length) throw new ToolError("No projects match.", "Check project_ids / contains, or use list_projects.");
      projects = projects.slice(0, 40);

      const deadline = Date.now() + 240_000;
      const skipped: string[] = [];
      let stoppedEarly: string | null = null;
      const results = await mapLimit(projects, 2, async (p) => {
        if (stoppedEarly) {
          skipped.push(`${p.name}: not reached (Procore request limit)`);
          return null;
        }
        if (Date.now() > deadline) {
          skipped.push(`${p.name}: not reached (time limit)`);
          return null;
        }
        try {
          const { view } = await resolveBudgetView(ctx, p.id);
          const live = await fetchBudgetRows(ctx, `/rest/v1.0/budget_views/${view.id}/detail_rows`, p.id);
          const cur = (() => {
            const t = sumColumns(live.lines);
            return figures(t.columns, t.ftc);
          })();
          if (Math.abs(cur.revised_budget) < 1) {
            skipped.push(`${p.name}: no budget`);
            return null;
          }
          const snaps = await listSnapshots(ctx, p.id, view.id);
          const latest: SnapshotRef | null = [...snaps].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
          const prevRows = latest ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${latest.id}/detail_rows`, p.id) : null;
          const lines = compareLines(live.lines, prevRows?.lines ?? null).filter(isActiveLine);
          const prev = prevRows ? (() => { const t = sumColumns(prevRows.lines); return figures(t.columns, t.ftc); })() : null;
          const snapAge = latest ? Math.round((Date.now() - Date.parse(latest.created_at)) / 86_400_000) : null;
          // Month-on-month checks only make sense against a recent snapshot.
          const recent = snapAge !== null && snapAge <= STALE_SNAPSHOT_DAYS;
          const forecast = await fetchForecastLineItems(ctx, p.id).catch(() => null);
          const lineCount = new Map<number, number>();
          for (const i of forecast?.items ?? []) lineCount.set(Number(i.budget_line_item_id), (lineCount.get(Number(i.budget_line_item_id)) ?? 0) + 1);
          const byCode = new Map(live.lines.map((l) => [l.code, l]));
          const findings = forecastChecks(recent ? lines : compareLines(live.lines, null).filter(isActiveLine), (code) => {
            const l = byCode.get(code);
            return { notes: l?.forecast_notes ?? null, forecastLines: forecast ? (l?.budget_line_item_id ? (lineCount.get(l.budget_line_item_id) ?? 0) : 0) : null };
          });
          const held = heldBudget(lines);
          return {
            project: p,
            cur,
            movement: prev ? round2(cur.over_under - prev.over_under) : null,
            snapshot: latest ? `${latest.name} (${latest.created_at.slice(0, 10)})` : "none",
            snapAge,
            held: held.amount,
            findings,
          };
        } catch (err) {
          if (err instanceof RateLimitError) {
            stoppedEarly ??= err.message;
            skipped.push(`${p.name}: not reached (Procore request limit)`);
            return null;
          }
          skipped.push(`${p.name}: ${describeError(err)}`);
          return null;
        }
      });

      const ok = results.filter((r): r is NonNullable<typeof r> => r !== null).sort((a, b) => (profitBases(a.cur).approved.margin_pct ?? 0) - (profitBases(b.cur).approved.margin_pct ?? 0));
      const flags: string[] = [];
      for (const r of ok) {
        if (r.snapAge === null) flags.push(`${r.project.name}: no budget snapshot, so no movement. Snapshot the budget at month end.`);
        else if (r.snapAge > STALE_SNAPSHOT_DAYS) flags.push(`${r.project.name}: latest snapshot is ${r.snapAge} days old, so movement is since then and month-on-month checks were skipped.`);
        const sum = r.findings.reduce((s, f) => s + f.amount, 0);
        if (sum >= 50_000) flags.push(`${r.project.name}: ${r.findings.length} forecast checks totalling ${fmt(sum)} (largest ${r.findings[0].code} ${fmt(r.findings[0].amount)}, ${r.findings[0].check.replace(/_/g, " ")}).`);
      }

      return {
        projects: ok.length,
        format: "project | revised budget | forecast final cost | over/(under) | margin % | movement | since snapshot | held budget | without held budget | checks | largest check | pending variations | result on approved figures only | margin % approved only",
        rows: ok.map((r) =>
          [
            r.project.number && !r.project.name.startsWith(r.project.number) ? `${r.project.number} ${r.project.name}` : r.project.name,
            d(r.cur.revised_budget),
            d(r.cur.estimated_cost_at_completion),
            d(r.cur.over_under),
            overUnderMarginPct(r.cur) ?? "",
            r.movement === null ? "" : d(r.movement),
            r.snapshot,
            d(r.held),
            d(r.cur.over_under - r.held),
            r.findings.length,
            r.findings[0] ? `${r.findings[0].code ?? "whole budget"} ${d(r.findings[0].amount)} ${r.findings[0].check}` : "",
            d(r.cur.pending_variations),
            d(profitBases(r.cur).approved.profit),
            profitBases(r.cur).approved.margin_pct ?? "",
          ].join(" | "),
        ),
        flags,
        ...(stoppedEarly ? { stopped_early: stoppedEarly } : {}),
        ...(skipped.length ? { skipped } : {}),
        note: "Live figures against each project's latest snapshot, ex GST. Over/(under) is Procore's projected over/under, which counts pending client variations as income; its margin % is of revised budget plus pending variations. The last two columns leave pending variations out (revised budget less forecast final cost, % of revised budget). Held budget = margin, contingency, insurance and similar codes. Worst approved-only margin first.",
      };
    },
  }),
];
