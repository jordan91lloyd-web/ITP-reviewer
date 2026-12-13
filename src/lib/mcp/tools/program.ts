// ─── Program dates ───────────────────────────────────────────────────────────
// get_program_dates: contract PC, forecast PC and the delay between them, from
// every place Procore keeps a date (most jobs keep the program outside Procore,
// so no single source is reliable):
//   • the project record (start, completion, projected finish)
//   • the head contract (contract start / completion / substantial completion)
//   • head-contract variations: schedule impact days and revised PC dates
//   • the Procore Schedule tool, when a program has been imported
//   • the date most quoted in budget forecast notes ("completion 29/04/2027")
//   • the EOT / notice of delay correspondence register
// Read-only. The pure choice of "which date wins" is pickProgram (unit-tested).

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { describeError } from "../core/errors";
import { completionDateFromNotes, monthsBetween, parseUserDate } from "./cost-checks";
import { eotSection, fetchBudgetRows, resolveBudgetView } from "./financials";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface DateSource {
  date: string;
  source: string;
}

export interface ProgramInputs {
  today: string;
  projectCompletion: string | null;
  projectProjectedFinish: string | null;
  contractCompletion: string | null;
  contractSubstantialCompletion: string | null;
  contractActualCompletion: string | null;
  /** Latest revised PC date on an approved head-contract variation. */
  variationRevisedPc: string | null;
  approvedEotDays: number;
  scheduleFinish: DateSource | null;
  notesDate: { date: string; mentions: number } | null;
}

export interface ProgramPick {
  contract_pc: DateSource | null;
  revised_contract_pc: DateSource | null;
  forecast_pc: DateSource | null;
  actual_completion: string | null;
  delay_days: number | null;
  delay_months: number | null;
  /** Other forecast dates seen, when they disagree with the one chosen. */
  disagreements: DateSource[];
}

const day = (s: string | null | undefined) => (s ? String(s).slice(0, 10) : null);

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** Which date is the contract PC, which is the forecast PC, and the delay between them. */
export function pickProgram(i: ProgramInputs): ProgramPick {
  const contract: DateSource | null = i.contractSubstantialCompletion
    ? { date: i.contractSubstantialCompletion, source: "head contract substantial completion date" }
    : i.contractCompletion
      ? { date: i.contractCompletion, source: "head contract completion date" }
      : i.projectCompletion
        ? { date: i.projectCompletion, source: "project completion date (project settings)" }
        : null;

  let revised: DateSource | null = null;
  if (i.variationRevisedPc && (!contract || i.variationRevisedPc > contract.date)) {
    revised = { date: i.variationRevisedPc, source: "revised PC on an approved head-contract variation" };
  } else if (contract && i.approvedEotDays > 0) {
    revised = { date: addDays(contract.date, i.approvedEotDays), source: `contract PC + ${i.approvedEotDays} days on approved variations` };
  }

  // Forecast: a live program beats a typed note, which beats the project field
  // (projected finish is often set once and never touched).
  const candidates: DateSource[] = [];
  if (i.scheduleFinish) candidates.push(i.scheduleFinish);
  if (i.notesDate) candidates.push({ date: i.notesDate.date, source: `budget forecast notes (quoted on ${i.notesDate.mentions} code${i.notesDate.mentions === 1 ? "" : "s"})` });
  if (i.projectProjectedFinish) candidates.push({ date: i.projectProjectedFinish, source: "project projected finish date (project settings)" });
  const forecast = candidates[0] ?? null;
  const disagreements = forecast ? candidates.slice(1).filter((c) => Math.abs(daysBetween(c.date, forecast.date)) > 7) : [];

  const base = revised ?? contract;
  const actual = i.contractActualCompletion;
  const end = actual ?? forecast?.date ?? null;
  const delay = base && end ? daysBetween(base.date, end) : null;

  return {
    contract_pc: contract,
    revised_contract_pc: revised,
    forecast_pc: actual ? { date: actual, source: "head contract actual completion date" } : forecast,
    actual_completion: actual,
    delay_days: delay,
    delay_months: delay === null ? null : Math.round((delay / 30.44) * 10) / 10,
    disagreements,
  };
}

// ─── Fetching ────────────────────────────────────────────────────────────────

const PROJECT_SCHEDULE_TYPES = /READONLY_PROJECT_SCHEDULE|IMPORTED_READ_WRITE_PROJECT_SCHEDULE/;
const PC_ACTIVITY = /practical completion|substantial completion|\bpc\b|handover|occupation certificate/i;

async function scheduleFinish(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  const list = await procore.get<{ data?: Row[] }>(`/rest/v2.0/companies/{company_id}/projects/${projectId}/schedules`);
  const schedules = (list?.data ?? []).filter((s) => s.is_active && !s.deleted_at);
  const program = schedules.find((s) => PROJECT_SCHEDULE_TYPES.test(String(s.schedule_type)));
  if (!program) {
    return { found: false as const, note: schedules.length ? `No program imported (schedules: ${schedules.map((s) => `${s.schedule_name} (${s.schedule_type})`).join(", ")}).` : "No schedules in Procore." };
  }
  const acts = await procore.get<{ data?: Row[] }>(
    `/rest/v2.0/companies/{company_id}/projects/${projectId}/schedules/${program.schedule_id}/activities`,
    { query: { sort: "-finish_date", per_page: 25 } },
  );
  const rows = (acts?.data ?? []).filter((a) => a.finish_date);
  const pc = rows.find((a) => PC_ACTIVITY.test(String(a.activity_name))) ?? rows[0] ?? null;
  return {
    found: true as const,
    schedule: { name: program.schedule_name, type: program.schedule_type, data_date: day(program.data_date), updated: day(program.updated_at) },
    finish: pc ? { date: day(pc.finish_date)!, activity: pc.activity_name as string, critical: pc.is_critical ?? null, total_float_days: pc.total_float ?? null, percent_complete: pc.percent_complete ?? null } : null,
    latest_activities: rows.slice(0, 5).map((a) => `${a.activity_name} | finish ${day(a.finish_date)}${a.is_critical ? " | critical" : ""}`),
  };
}

export async function programDates(ctx: ToolContext, projectId: number, opts: { notes?: boolean; eots?: boolean } = {}) {
  const procore = await ctx.procore();
  const errors: Array<{ source: string; error: string }> = [];
  const attempt = async <T,>(source: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      errors.push({ source, error: describeError(err).split("\n")[0] });
      return null;
    }
  };
  const today = new Date().toISOString().slice(0, 10);

  const project = await attempt("project", () => procore.get<Row>(`/rest/v1.0/projects/${projectId}`));
  const contracts = await attempt("head contract", async () => {
    const r = await procore.get<Row[]>("/rest/v1.0/prime_contracts", { query: { project_id: projectId } });
    return Array.isArray(r) ? r : [];
  });
  const contract = (contracts ?? []).find((c) => !/void|terminated/i.test(String(c.status))) ?? null;
  const variations = await attempt("head contract variations", async () => {
    const { items } = await procore.getAllPages<Row>(`/rest/v1.0/projects/${projectId}/prime_change_orders`, { maxPages: 5 });
    return [...new Map(items.map((v) => [v.id, v])).values()];
  });
  const sched = await attempt("schedule", () => scheduleFinish(ctx, projectId));

  let notes: { date: string; mentions: number } | null = null;
  if (opts.notes !== false) {
    notes = await attempt("budget forecast notes", async () => {
      const { view } = await resolveBudgetView(ctx, projectId);
      const live = await fetchBudgetRows(ctx, `/rest/v1.0/budget_views/${view.id}/detail_rows`, projectId);
      return completionDateFromNotes(live.lines.map((l) => l.forecast_notes), today);
    });
  }
  const eots = opts.eots === false ? undefined : await attempt("EOT register", () => eotSection(ctx, projectId));

  const withDays = (variations ?? []).filter((v) => Number(v.schedule_impact_amount) || v.revised_substantial_completion_date);
  const approved = withDays.filter((v) => /approved/i.test(String(v.status)));
  const pending = withDays.filter((v) => !/approved|rejected|void|not_proceeding/i.test(String(v.status)));
  const approvedEotDays = approved.reduce((s, v) => s + (Number(v.schedule_impact_amount) || 0), 0);
  const revisedPcs = approved.map((v) => day(v.revised_substantial_completion_date)).filter((d): d is string => !!d).sort();

  const pick = pickProgram({
    today,
    projectCompletion: day(project?.completion_date ?? project?.estimated_completion_date),
    projectProjectedFinish: day(project?.projected_finish_date),
    contractCompletion: day(contract?.contract_estimated_completion_date),
    contractSubstantialCompletion: day(contract?.substantial_completion_date),
    contractActualCompletion: day(contract?.actual_completion_date),
    variationRevisedPc: revisedPcs[revisedPcs.length - 1] ?? null,
    approvedEotDays,
    scheduleFinish: sched?.found && sched.finish ? { date: sched.finish.date, source: `Procore schedule "${sched.schedule.name}": ${sched.finish.activity}` } : null,
    notesDate: notes,
  });

  const varRow = (v: Row) => [v.number, String(v.title ?? "").trim(), v.status, Number(v.schedule_impact_amount) || 0, day(v.revised_substantial_completion_date) ?? ""].join(" | ");

  return {
    project: { id: projectId, name: (project?.display_name as string) ?? (project?.name as string) ?? null },
    today,
    ...pick,
    starts: {
      project_start: day(project?.actual_start_date ?? project?.start_date ?? project?.estimated_start_date),
      contract_start: day(contract?.contract_start_date),
    },
    sources: {
      project_record: project
        ? { start: day(project.start_date ?? project.estimated_start_date), actual_start: day(project.actual_start_date), completion: day(project.completion_date ?? project.estimated_completion_date), projected_finish: day(project.projected_finish_date) }
        : null,
      head_contract: contract
        ? { number: contract.number ?? null, title: contract.title ?? null, start: day(contract.contract_start_date), completion: day(contract.contract_estimated_completion_date), substantial_completion: day(contract.substantial_completion_date), actual_completion: day(contract.actual_completion_date) }
        : null,
      variations_with_time: {
        approved_days: approvedEotDays,
        pending_days: pending.reduce((s, v) => s + (Number(v.schedule_impact_amount) || 0), 0),
        format: "number | title | status | schedule impact days | revised PC",
        rows: withDays.slice(0, 30).map(varRow),
      },
      schedule: sched,
      forecast_notes: opts.notes === false ? "not checked" : notes ? { date: notes.date, mentions: notes.mentions } : "no completion date quoted in forecast notes",
      ...(eots !== undefined ? { eot_register: eots } : {}),
    },
    ...(errors.length ? { source_errors: errors } : {}),
    note:
      "Contract PC: head contract substantial completion, else its completion date, else the project's completion date. Revised contract PC adds approved variation time. " +
      "Forecast PC: an imported Procore program first, then the date quoted in forecast notes, then the project's projected finish. Delay = forecast (or actual) PC less revised contract PC. " +
      "Procore holds what was entered there: the PM's program and EOT claims outside Procore win. Confirm with the PM before quoting a delay.",
  };
}

export const programTools = [
  defineReadTool({
    name: "get_program_dates",
    title: "Program dates (contract PC, forecast PC, delay)",
    description:
      "Contract practical completion, revised PC (approved variation time), forecast PC and the delay between them for one project, with every source shown side by side: " +
      "project dates, head contract dates, schedule impact days on head-contract variations, the Procore Schedule tool (if a program is imported), the completion date quoted in budget forecast notes, and the EOT / notice of delay register. " +
      "Flags where sources disagree. Use for the cost report program section, cost of delay, or 'are we late'. Read-only. About 6 to 10 Procore calls.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      include_forecast_notes: z.boolean().optional().describe("Read the budget forecast notes for a quoted completion date (default true, 2 to 3 calls)."),
      include_eot_register: z.boolean().optional().describe("List EOT / notice of delay correspondence (default true)."),
      forecast_pc: z.string().optional().describe("The PM's forecast PC (YYYY-MM-DD or DD/MM/YYYY) if known: used instead of Procore's, and the Procore dates are shown for comparison."),
    }),
    handler: async (args, ctx) => {
      const out = await programDates(ctx, args.project_id, { notes: args.include_forecast_notes, eots: args.include_eot_register });
      if (args.forecast_pc) {
        const iso = parseUserDate(args.forecast_pc);
        if (iso) {
          const base = out.revised_contract_pc ?? out.contract_pc;
          const delay = base ? daysBetween(base.date, iso) : null;
          return {
            ...out,
            disagreements: out.forecast_pc && Math.abs(daysBetween(out.forecast_pc.date, iso)) > 7 ? [out.forecast_pc, ...out.disagreements] : out.disagreements,
            forecast_pc: { date: iso, source: "given (PM)" },
            delay_days: delay,
            delay_months: delay === null ? null : Math.round(monthsBetween(base!.date, iso) * 10) / 10,
          };
        }
      }
      return out;
    },
  }),
];
