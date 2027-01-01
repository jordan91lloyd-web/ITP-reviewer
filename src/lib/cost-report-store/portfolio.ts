// ─── Across months and across jobs ───────────────────────────────────────────
// Three tables worked out from what is stored, with no database and no Procore
// here (the routes read the rows and hand them in):
//
//   monthlyActivity — every job by month: work invoiced to clients, claimed
//                     against us by subcontractors, and direct costs
//   trendOf         — one job over its stored months, and the cost codes that
//                     keep getting worse
//   scorecardOf     — how often our figures matched the CA's, and why not
//
// A register that was not read in full is "not known" for that job, never nil.

import { isCountableClaim } from "../mcp/tools/cost-position";
import type { ReportHeader } from "./store";

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
};
const monthOf = (...dates: Array<string | null | undefined>): string | null => {
  for (const d of dates) if (d && /^\d{4}-\d{2}/.test(d)) return d.slice(0, 7);
  return null;
};

/** The report that stands for a project's month: the final version if there is one, else the latest that is not superseded. */
export function pickForMonth<T extends Pick<ReportHeader, "version" | "status">>(versions: T[]): T {
  const sorted = [...versions].sort((x, y) => y.version - x.version);
  return sorted.find((r) => r.status === "final") ?? sorted.find((r) => r.status !== "superseded") ?? sorted[0];
}

// ─── Every job by month ──────────────────────────────────────────────────────

type Row = Record<string, string | null | undefined>;

export interface MonthlyInput {
  header: ReportHeader;
  /** Register rows as text fields. Null when that register was not read in full. */
  claims: Row[] | null;
  invoices: Row[] | null;
  direct_costs: Row[] | null;
}

export type MonthlyMetric = "invoiced" | "sub_claims" | "direct_costs";

export interface MonthlyProject {
  project_id: number;
  project_name: string;
  /** The stored report the registers were read from. */
  report_id: string;
  as_at: string;
  /** By month (YYYY-MM). Null for the whole job when the register is not known. */
  invoiced: Record<string, number> | null;
  sub_claims: Record<string, number> | null;
  direct_costs: Record<string, number> | null;
  /** Not counted above: not yet issued or approved. */
  draft_claims: number | null;
  pending_invoices: number | null;
  draft_direct_costs: number | null;
  /** Claims still marked draft in Procore but counted, because a later claim was approved on top of them and the total ties. */
  earlier_drafts_counted: number;
  /** Head contracts with no claim that can be counted (old copies and their offsets), left out altogether. */
  contracts_left_out: number;
  /** Records with no date to place them in a month. */
  undated: number;
}

export interface MonthlyActivity {
  /** Every month with any activity, oldest first. */
  months: string[];
  projects: MonthlyProject[];
  /** Company totals by month. A month's total leaves out jobs whose register is not known. */
  totals: Record<MonthlyMetric, Record<string, number>>;
  not_known: Record<MonthlyMetric, string[]>;
}

const INVOICE_APPROVED = /^approved/i;

export function monthlyActivity(inputs: MonthlyInput[]): MonthlyActivity {
  const months = new Set<string>();
  const totals: MonthlyActivity["totals"] = { invoiced: {}, sub_claims: {}, direct_costs: {} };
  const notKnown: MonthlyActivity["not_known"] = { invoiced: [], sub_claims: [], direct_costs: [] };
  const put = (into: Record<string, number>, month: string, amount: number, metric: MonthlyMetric) => {
    into[month] = r2((into[month] ?? 0) + amount);
    totals[metric][month] = r2((totals[metric][month] ?? 0) + amount);
    months.add(month);
  };

  const projects = inputs.map((p): MonthlyProject => {
    const name = p.header.project_name ?? `Project ${p.header.project_id}`;
    let undated = 0;

    let invoiced: Record<string, number> | null = null;
    let draftClaims: number | null = null;
    let earlierDrafts = 0;
    let allDraftContracts = 0;
    if (p.claims) {
      invoiced = {};
      draftClaims = 0;
      const countable = (c: Row) => isCountableClaim({ status: c.status ?? null } as Parameters<typeof isCountableClaim>[0]);
      const dateOf = (c: Row) => c.period_end ?? c.billing_date ?? "";
      const byContract = new Map<string, Row[]>();
      for (const c of p.claims) {
        const k = c.contract_id ?? "none";
        if (!byContract.has(k)) byContract.set(k, []);
        byContract.get(k)!.push(c);
      }
      for (const list of byContract.values()) {
        list.sort((x, y) => dateOf(x).localeCompare(dateOf(y)) || num(x.number) - num(y.number));
        let at = -1;
        list.forEach((c, i) => {
          if (countable(c)) at = i;
        });
        // No claim counted: a superseded copy of the contract or its offset, not money invoiced.
        if (at < 0) {
          allDraftContracts++;
          continue;
        }
        // Claims before the last counted one that are still "draft" in Procore were issued in practice
        // when they add up, with the rest, to that claim's own total to date. Then every one counts for its month.
        const upTo = list.slice(0, at + 1);
        const toDate = list[at].claimed_to_date;
        const ties = toDate !== null && toDate !== undefined && toDate !== "" && Math.abs(upTo.reduce((t, c) => t + num(c.this_period), 0) - num(toDate)) < 1;
        for (const c of upTo) {
          if (!countable(c)) {
            if (!ties) continue;
            earlierDrafts++;
          }
          const amount = num(c.this_period);
          const m = monthOf(c.period_end, c.billing_date);
          if (!m) {
            if (amount) undated++;
            continue;
          }
          put(invoiced, m, amount, "invoiced");
        }
        // After it: only a draft is money on its way.
        for (const c of list.slice(at + 1)) if ((c.status ?? "").toLowerCase() === "draft") draftClaims = r2(draftClaims + num(c.this_period));
      }
    } else notKnown.invoiced.push(name);

    let subClaims: Record<string, number> | null = null;
    let pendingInvoices: number | null = null;
    if (p.invoices) {
      subClaims = {};
      pendingInvoices = 0;
      for (const r of p.invoices) {
        const amount = num(r.claimed);
        if (!INVOICE_APPROVED.test(r.status ?? "")) {
          pendingInvoices = r2(pendingInvoices + amount);
          continue;
        }
        const m = monthOf(r.period_end, r.billing_date);
        if (!m) {
          if (amount) undated++;
          continue;
        }
        put(subClaims, m, amount, "sub_claims");
      }
    } else notKnown.sub_claims.push(name);

    let direct: Record<string, number> | null = null;
    let draftDirect: number | null = null;
    if (p.direct_costs) {
      direct = {};
      draftDirect = 0;
      for (const d of p.direct_costs) {
        const amount = num(d.amount);
        if ((d.status ?? "").toLowerCase() === "draft") {
          draftDirect = r2(draftDirect + amount);
          continue;
        }
        const m = monthOf(d.date, d.received_date);
        if (!m) {
          if (amount) undated++;
          continue;
        }
        put(direct, m, amount, "direct_costs");
      }
    } else notKnown.direct_costs.push(name);

    return {
      project_id: p.header.project_id,
      project_name: name,
      report_id: p.header.id,
      as_at: p.header.captured_at,
      invoiced,
      sub_claims: subClaims,
      direct_costs: direct,
      draft_claims: draftClaims,
      pending_invoices: pendingInvoices,
      draft_direct_costs: draftDirect,
      earlier_drafts_counted: earlierDrafts,
      contracts_left_out: allDraftContracts,
      undated,
    };
  });

  projects.sort((a, b) => a.project_name.localeCompare(b.project_name, undefined, { numeric: true }));
  return { months: [...months].sort(), projects, totals, not_known: notKnown };
}

// ─── One job over its months ─────────────────────────────────────────────────

export interface TrendLine {
  code: string;
  description: string | null;
  budget_line_item_id: number | null;
  status?: string;
  over_under: number;
  prev_over_under: number | null;
  forecast_final_cost: number;
  prev_forecast_final_cost: number | null;
  forecast_to_complete: number;
}

export interface TrendInput {
  header: ReportHeader;
  /** totals.previous.figures of the stored report, when it had a comparison. */
  previous: Record<string, unknown> | null;
  lines: TrendLine[];
  /** Cost codes that hold contingency (from the analysis, else by name). */
  contingency_left: number | null;
}

export interface TrendPoint {
  /** "2026-11", or null for the comparison snapshot that sits before the first stored month. */
  month: string | null;
  label: string;
  report_id: string | null;
  status: ReportHeader["status"] | null;
  contract_sum: number | null;
  forecast_final_cost: number | null;
  profit_approved: number | null;
  margin_approved_pct: number | null;
  profit_incl_pending: number | null;
  job_to_date: number | null;
  claimed_to_date: number | null;
  cash_position: number | null;
  contingency_left: number | null;
}

export interface TrendCode {
  code: string;
  description: string | null;
  /** Over / (under) at each point, in the same order as the points. Null where the code was not there. */
  series: Array<number | null>;
  /** Change from the first point it appears in to the last. Negative = worse. */
  change: number;
  /** How many steps in a row, ending at the latest point, it got worse by $1,000 or more. */
  worse_running: number;
}

/** The same profit at several points while the cost codes underneath moved against each other. */
export interface HeldProfit {
  profit: number;
  /** Indexes into points where the profit was this figure, to the dollar. */
  at: number[];
  points_with_profit: number;
  /** Over the steps that arrived at it: how much codes got worse, and how much others got better. */
  worse: number;
  better: number;
}

/** A code that showed a saving at one step and gave it back later. */
export interface SavingNotHeld {
  code: string;
  description: string | null;
  /** Index into points of the step where it got better. */
  improved_at: number;
  improved: number;
  given_back: number;
}

export interface Trend {
  /** Null unless the same profit shows at three or more points and $50,000 or more of codes got worse on the way. */
  held_profit: HeldProfit | null;
  /** Savings of $25,000 or more of which half or more was later given back. A budget added before its cost is forecast reads the same way. */
  savings_not_held: SavingNotHeld[];
  points: TrendPoint[];
  /** Codes that got worse at every one of the last two or more steps. */
  keeps_getting_worse: TrendCode[];
  /** The biggest falls from the first point to the last. */
  biggest_falls: TrendCode[];
  /** Steps between points: with one, "keeps getting worse" cannot be told yet. */
  steps: number;
}

const STEP = 1000;
const HELD_POINTS = 3;
const HELD_MOVED = 50000;
const SAVING = 25000;
const pctOf = (part: number | null, whole: number | null) => (part === null || !whole ? null : Math.round((part / whole) * 10000) / 100);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** `months` is one stored report per month, any order. */
export function trendOf(months: TrendInput[]): Trend {
  const sorted = [...months].sort((a, b) => a.header.report_month.localeCompare(b.header.report_month));
  if (!sorted.length) return { held_profit: null, savings_not_held: [], points: [], keeps_getting_worse: [], biggest_falls: [], steps: 0 };
  const points: TrendPoint[] = [];
  const codeAt: Array<Map<string, { code: string; description: string | null; over_under: number }>> = [];
  const keyOf = (l: TrendLine) => (l.budget_line_item_id !== null ? `id:${l.budget_line_item_id}` : `code:${l.code}`);

  // The comparison snapshot of the first stored month is one more point, before it.
  const first = sorted[0];
  if (first.previous) {
    const contract = n(first.previous.revised_budget);
    const cost = n(first.previous.estimated_cost_at_completion);
    const profit = contract === null || cost === null ? null : r2(contract - cost);
    const pending = n(first.previous.pending_variations);
    points.push({
      month: null,
      label: first.header.compare_snapshot_name ? `"${first.header.compare_snapshot_name.trim()}"` : "Comparison",
      report_id: null,
      status: null,
      contract_sum: contract,
      forecast_final_cost: cost,
      profit_approved: profit,
      margin_approved_pct: pctOf(profit, contract),
      profit_incl_pending: profit === null || pending === null ? null : r2(profit + pending),
      job_to_date: n(first.previous.job_to_date),
      claimed_to_date: null,
      cash_position: null,
      contingency_left: null,
    });
    const at = new Map<string, { code: string; description: string | null; over_under: number }>();
    for (const l of first.lines) if (l.prev_over_under !== null && l.status !== "new") at.set(keyOf(l), { code: l.code, description: l.description, over_under: l.prev_over_under });
    codeAt.push(at);
  }
  for (const m of sorted) {
    const h = m.header;
    points.push({
      month: h.report_month,
      label: h.report_month,
      report_id: h.id,
      status: h.status,
      contract_sum: h.revised_budget,
      forecast_final_cost: h.forecast_final_cost,
      profit_approved: h.profit_approved,
      margin_approved_pct: h.margin_approved_pct,
      profit_incl_pending: h.profit_incl_pending,
      job_to_date: h.job_to_date,
      claimed_to_date: h.claimed_to_date,
      cash_position: h.cash_position,
      contingency_left: m.contingency_left,
    });
    const at = new Map<string, { code: string; description: string | null; over_under: number }>();
    for (const l of m.lines) if (l.status !== "removed") at.set(keyOf(l), { code: l.code, description: l.description, over_under: l.over_under });
    codeAt.push(at);
  }

  const keys = new Set<string>();
  for (const at of codeAt) for (const k of at.keys()) keys.add(k);
  const codes: TrendCode[] = [];
  const notHeld: SavingNotHeld[] = [];
  for (const k of keys) {
    const series = codeAt.map((at) => at.get(k)?.over_under ?? null);
    const present = series.filter((v): v is number => v !== null);
    if (present.length < 2) continue;
    // The largest saving this code showed at one step, and how much of it later went.
    let best: SavingNotHeld | null = null;
    for (let i = 1; i < series.length - 1; i++) {
      const a = series[i - 1];
      const b = series[i];
      if (a === null || b === null || b - a < SAVING) continue;
      const later = series.slice(i + 1).filter((v): v is number => v !== null);
      if (!later.length) continue;
      const back = Math.min(b - a, b - Math.min(...later));
      if (back >= (b - a) / 2 && (!best || back > best.given_back)) {
        const at = [...codeAt].reverse().find((m) => m.has(k))!.get(k)!;
        best = { code: at.code, description: at.description, improved_at: i, improved: r2(b - a), given_back: r2(back) };
      }
    }
    if (best) notHeld.push(best);
    let running = 0;
    for (let i = series.length - 1; i > 0; i--) {
      const a = series[i - 1];
      const b = series[i];
      if (a === null || b === null || b - a > -STEP) break;
      running++;
    }
    const latest = [...codeAt].reverse().find((at) => at.has(k))!.get(k)!;
    codes.push({ code: latest.code, description: latest.description, series, change: r2(present[present.length - 1] - present[0]), worse_running: running });
  }
  // The profit figure seen most often, to the dollar.
  let held: HeldProfit | null = null;
  const withProfit = points.map((p, i) => ({ i, v: p.profit_approved })).filter((x): x is { i: number; v: number } => x.v !== null);
  for (const ref of withProfit) {
    const at = withProfit.filter((x) => Math.abs(x.v - ref.v) <= 1).map((x) => x.i);
    if (at.length < HELD_POINTS || (held && held.at.length >= at.length)) continue;
    let worse = 0;
    let better = 0;
    for (const i of at.slice(1)) {
      for (const [k, now] of codeAt[i]) {
        const before = codeAt[i - 1].get(k);
        if (!before) continue;
        const d = now.over_under - before.over_under;
        if (d <= -STEP) worse += -d;
        else if (d >= STEP) better += d;
      }
    }
    if (worse >= HELD_MOVED && better >= HELD_MOVED) held = { profit: r2(ref.v), at, points_with_profit: withProfit.length, worse: r2(worse), better: r2(better) };
  }
  return {
    held_profit: held,
    savings_not_held: notHeld.sort((a, b) => b.given_back - a.given_back).slice(0, 8),
    points,
    keeps_getting_worse: codes.filter((c) => c.worse_running >= 2).sort((a, b) => a.change - b.change).slice(0, 15),
    biggest_falls: codes.filter((c) => c.change <= -STEP).sort((a, b) => a.change - b.change).slice(0, 10),
    steps: Math.max(0, points.length - 1),
  };
}

// ─── Ours against the CAs', over time ────────────────────────────────────────

export interface ScoreInput {
  header: ReportHeader;
  rows: Array<{ figure: string; ours: number | null; theirs: number | null; difference: number | null; cause: string }>;
}

export interface ScoreRow {
  report_id: string;
  project_id: number;
  project_name: string;
  month: string;
  version: number;
  status: ReportHeader["status"];
  figures: number;
  matched: number;
  match_pct: number | null;
  by_cause: Record<string, number>;
  /** The largest difference in dollars that is not a match, and its figure. */
  largest: { figure: string; difference: number; cause: string } | null;
}

export interface Scorecard {
  rows: ScoreRow[];
  overall: { reports: number; figures: number; matched: number; match_pct: number | null; by_cause: Record<string, number> };
}

export function scorecardOf(inputs: ScoreInput[]): Scorecard {
  const overallCause: Record<string, number> = {};
  let figures = 0;
  let matched = 0;
  const rows = inputs
    .filter((i) => i.rows.length)
    .map((i): ScoreRow => {
      const by: Record<string, number> = {};
      let largest: ScoreRow["largest"] = null;
      for (const r of i.rows) {
        by[r.cause] = (by[r.cause] ?? 0) + 1;
        overallCause[r.cause] = (overallCause[r.cause] ?? 0) + 1;
        // A percentage is not dollars: leave margins out of "largest difference".
        const percent = /\(%\)|margin/i.test(r.figure) && Math.abs(r.ours ?? 0) <= 100 && Math.abs(r.theirs ?? 0) <= 100;
        if (r.cause !== "match" && !percent && r.difference !== null && (!largest || Math.abs(r.difference) > Math.abs(largest.difference))) largest = { figure: r.figure, difference: r.difference, cause: r.cause };
      }
      const m = by.match ?? 0;
      figures += i.rows.length;
      matched += m;
      return {
        report_id: i.header.id,
        project_id: i.header.project_id,
        project_name: i.header.project_name ?? `Project ${i.header.project_id}`,
        month: i.header.report_month,
        version: i.header.version,
        status: i.header.status,
        figures: i.rows.length,
        matched: m,
        match_pct: pctOf(m, i.rows.length),
        by_cause: by,
        largest,
      };
    })
    .sort((a, b) => b.month.localeCompare(a.month) || a.project_name.localeCompare(b.project_name, undefined, { numeric: true }));
  return { rows, overall: { reports: rows.length, figures, matched, match_pct: pctOf(matched, figures), by_cause: overallCause } };
}
