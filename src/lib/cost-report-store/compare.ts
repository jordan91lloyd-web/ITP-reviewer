// ─── Two stored cost reports, side by side ───────────────────────────────────
// Compares what each report held for its own month: headline figures and every
// cost code. Pure: no database. Used by the Cost Reports tab to set any two
// months (or two versions of a month) against each other.

import type { ReportHeader, StoredFigures, StoredLine } from "./store";

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface HeadlineDiff {
  figure: string;
  /** The earlier report's figure. Null = not known in that report. */
  from: number | null;
  to: number | null;
  change: number | null;
  /** True for a percentage (margin), false for dollars. */
  percent: boolean;
}

export interface CodeDiff {
  code: string;
  description: string | null;
  /** "only_from": the code is not in the later report. "only_to": it is not in the earlier one. */
  presence: "both" | "only_from" | "only_to";
  from: StoredFigures | null;
  to: StoredFigures | null;
  change: { revised_budget: number; job_to_date: number; forecast_to_complete: number; forecast_final_cost: number; over_under: number };
}

export interface ReportComparison {
  from: ReportHeader;
  to: ReportHeader;
  headline: HeadlineDiff[];
  codes: CodeDiff[];
  /** The code changes add up to the headline changes (they always should). */
  ties: { forecast_final_cost: boolean; revised_budget: boolean };
}

const FIGURE_KEYS: Array<keyof StoredFigures> = ["original_budget", "approved_budget_changes", "approved_variations", "revised_budget", "pending_variations", "pending_cost_changes", "committed", "direct_costs", "job_to_date", "forecast_to_complete", "forecast_final_cost", "over_under"];
const figuresOf = (l: StoredLine): StoredFigures => Object.fromEntries(FIGURE_KEYS.map((k) => [k, l[k]])) as unknown as StoredFigures;

/**
 * A report's own cost codes, keyed so that two lines with the same code (two
 * "Uncoded" lines, say) stay apart: the second is "code #2". Lines marked
 * "removed" are placeholders for last month's codes and are not the report's own.
 */
function ownLines(lines: StoredLine[]): Map<string, StoredLine> {
  const out = new Map<string, StoredLine>();
  const seen = new Map<string, number>();
  for (const l of lines) {
    if (l.status === "removed") continue;
    const n = (seen.get(l.code) ?? 0) + 1;
    seen.set(l.code, n);
    out.set(n === 1 ? l.code : `${l.code} #${n}`, l);
  }
  return out;
}

export function compareReports(a: { header: ReportHeader; lines: StoredLine[] }, b: { header: ReportHeader; lines: StoredLine[] }): ReportComparison {
  // Earlier month first; for the same month, the lower version.
  const [from, to] =
    a.header.report_month < b.header.report_month || (a.header.report_month === b.header.report_month && a.header.version <= b.header.version) ? [a, b] : [b, a];

  const diff = (figure: string, x: number | null, y: number | null, percent = false): HeadlineDiff => ({ figure, from: x, to: y, change: x === null || y === null ? null : r2(y - x), percent });
  const f = from.header;
  const t = to.header;
  const headline: HeadlineDiff[] = [
    diff("Revised budget (contract sum)", f.revised_budget, t.revised_budget),
    diff("Pending variations", f.pending_variations, t.pending_variations),
    diff("Forecast final cost", f.forecast_final_cost, t.forecast_final_cost),
    diff("Spent to date", f.job_to_date, t.job_to_date),
    diff("Profit on approved figures", f.profit_approved, t.profit_approved),
    diff("Margin on approved figures", f.margin_approved_pct, t.margin_approved_pct, true),
    diff("Profit including pending variations", f.profit_incl_pending, t.profit_incl_pending),
    diff("Margin including pending variations", f.margin_incl_pending_pct, t.margin_incl_pending_pct, true),
    diff("Claimed to date incl. retention", f.claimed_to_date, t.claimed_to_date),
    diff("Cash position", f.cash_position, t.cash_position),
  ];

  const fromLines = ownLines(from.lines);
  const toLines = ownLines(to.lines);
  const keys = [...new Set([...fromLines.keys(), ...toLines.keys()])].sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
  const codes: CodeDiff[] = [];
  for (const key of keys) {
    const x = fromLines.get(key) ?? null;
    const y = toLines.get(key) ?? null;
    const v = (l: StoredLine | null, k: keyof StoredFigures) => (l ? l[k] : 0);
    const change = {
      revised_budget: r2(v(y, "revised_budget") - v(x, "revised_budget")),
      job_to_date: r2(v(y, "job_to_date") - v(x, "job_to_date")),
      forecast_to_complete: r2(v(y, "forecast_to_complete") - v(x, "forecast_to_complete")),
      forecast_final_cost: r2(v(y, "forecast_final_cost") - v(x, "forecast_final_cost")),
      over_under: r2(v(y, "over_under") - v(x, "over_under")),
    };
    const blank = (l: StoredLine | null) => !l || FIGURE_KEYS.every((k) => Math.abs(l[k]) < 0.005);
    if (blank(x) && blank(y)) continue;
    codes.push({ code: key, description: (y ?? x)!.description, presence: x && y ? "both" : x ? "only_from" : "only_to", from: x ? figuresOf(x) : null, to: y ? figuresOf(y) : null, change });
  }

  const sum = (k: "forecast_final_cost" | "revised_budget") => r2(codes.reduce((s, c) => s + c.change[k], 0));
  const within = (x: number, y: number | null) => y !== null && Math.abs(x - y) < 0.011;
  return {
    from: f,
    to: t,
    headline,
    codes,
    ties: {
      forecast_final_cost: within(sum("forecast_final_cost"), headline[2].change),
      revised_budget: within(sum("revised_budget"), headline[0].change),
    },
  };
}
