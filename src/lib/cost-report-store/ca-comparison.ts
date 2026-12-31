// ─── Our stored figures against the contract administrator's report ──────────
// Each row sets one figure from our stored report beside the same figure in the
// CA's pack, with the cause of any difference. Our side is read from the stored
// report here, never typed in, so a comparison cannot rest on a copied figure.
// The CA's report is not assumed correct, and neither is ours. Pure: no database.

import type { StoredFigures, StoredLine, StoredReport } from "./store";

export const CAUSES = ["match", "timing", "basis", "ca_error", "our_error", "missing_in_procore", "unresolved"] as const;
export type Cause = (typeof CAUSES)[number];

export const CAUSE_LABELS: Record<Cause, string> = {
  match: "Match",
  timing: "Timing: read on different dates",
  basis: "Basis: both right, measured differently",
  ca_error: "CA error",
  our_error: "Our error",
  missing_in_procore: "Missing in Procore",
  unresolved: "Unresolved",
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r2 = (n: number) => Math.round(n * 100) / 100;

const totalFigure = (key: string) => (r: StoredReport) => numOrNull(obj(obj(obj(r.totals).current).figures)[key]);
const lastMonthFigure = (key: string) => (r: StoredReport) => (obj(r.totals).previous ? numOrNull(obj(obj(obj(r.totals).previous).figures)[key]) : null);

/** The whole-report figures a comparison row can name, each read from the stored report. */
export const REPORT_FIGURES: Record<string, { label: string; percent?: boolean; get: (r: StoredReport) => number | null }> = {
  original_budget: { label: "Original budget (original contract sum)", get: totalFigure("original_budget") },
  approved_budget_changes: { label: "Approved budget changes", get: totalFigure("approved_budget_changes") },
  approved_variations: { label: "Approved head contract variations", get: totalFigure("approved_variations") },
  revised_budget: { label: "Revised budget (contract sum)", get: totalFigure("revised_budget") },
  pending_variations: { label: "Pending variations", get: totalFigure("pending_variations") },
  committed: { label: "Committed costs", get: totalFigure("committed") },
  direct_costs: { label: "Direct costs", get: totalFigure("direct_costs") },
  pending_cost_changes: { label: "Pending cost changes", get: totalFigure("pending_cost_changes") },
  job_to_date: { label: "Job to date costs", get: totalFigure("job_to_date") },
  forecast_to_complete: { label: "Forecast to complete", get: totalFigure("forecast_to_complete") },
  forecast_final_cost: { label: "Forecast final cost", get: totalFigure("estimated_cost_at_completion") },
  procore_over_under: { label: "Procore projected over / (under)", get: totalFigure("over_under") },
  profit_approved: { label: "Profit on approved figures", get: (r) => r.header.profit_approved },
  margin_approved_pct: { label: "Margin on approved figures (%)", percent: true, get: (r) => r.header.margin_approved_pct },
  profit_incl_pending: { label: "Profit including pending variations", get: (r) => r.header.profit_incl_pending },
  margin_incl_pending_pct: { label: "Margin including pending variations (%)", percent: true, get: (r) => r.header.margin_incl_pending_pct },
  claimed_to_date: { label: "Claimed to date incl. retention", get: (r) => r.header.claimed_to_date },
  retention_held: { label: "Retention held by client", get: (r) => r.header.retention_held },
  cash_position: { label: "Cash position (claimed less costs to date)", get: (r) => r.header.cash_position },
  held_budget: { label: "Held budget still under spend", get: (r) => numOrNull(obj(obj(obj(r.derived).checks).held_budget).amount) },
  last_month_revised_budget: { label: "Last month: revised budget", get: lastMonthFigure("revised_budget") },
  last_month_forecast_final_cost: { label: "Last month: forecast final cost", get: lastMonthFigure("estimated_cost_at_completion") },
  last_month_procore_over_under: { label: "Last month: Procore projected over / (under)", get: lastMonthFigure("over_under") },
};

/** The per-code figures a row can name as "code:<cost code>:<column>". */
export const CODE_COLUMNS: Record<string, { label: string; key: keyof StoredFigures }> = {
  original_budget: { label: "original budget", key: "original_budget" },
  approved_budget_changes: { label: "approved budget changes", key: "approved_budget_changes" },
  approved_variations: { label: "approved variations", key: "approved_variations" },
  revised_budget: { label: "revised budget", key: "revised_budget" },
  pending_variations: { label: "pending variations", key: "pending_variations" },
  committed: { label: "committed", key: "committed" },
  direct_costs: { label: "direct costs", key: "direct_costs" },
  job_to_date: { label: "job to date", key: "job_to_date" },
  forecast_to_complete: { label: "forecast to complete", key: "forecast_to_complete" },
  forecast_final_cost: { label: "forecast final cost", key: "forecast_final_cost" },
  over_under: { label: "over / (under)", key: "over_under" },
};

export interface ComparisonInputRow {
  /** A key of REPORT_FIGURES, "code:<cost code>:<column>", or "other:<what it is>". */
  figure: string;
  /** The CA's figure, from their file. Null = their pack does not show it. */
  theirs: number | null;
  /** Only for "other:" rows, where Holdpoint has no stored figure to read. */
  ours?: number | null;
  cause?: Cause;
  explanation?: string;
}

export interface ComparisonRow {
  seq: number;
  /** As given: the key the row was built from. */
  key: string;
  /** For people: "Forecast final cost", "1-13.L Site Manager: forecast final cost". */
  figure: string;
  ours: number | null;
  theirs: number | null;
  /** ours − theirs. Null when either side is not known. */
  difference: number | null;
  cause: Cause;
  explanation: string | null;
  /** True when our figure was read from the stored report (not typed in). */
  ours_from_store: boolean;
  /** True for a percentage (margin): its difference is in points, not dollars. */
  percent: boolean;
}

/**
 * Put after the name of an "other:" row when it is saved, so the row still
 * says our figure was typed in once it is read back from the store.
 */
export const TYPED_IN_MARK = " (ours typed in, not from the stored report)";
export const isTypedIn = (figure: string) => figure.endsWith(TYPED_IN_MARK);
/** The name a row is saved under. */
export const savedFigureName = (row: Pick<ComparisonRow, "figure" | "ours_from_store">) => (row.ours_from_store ? row.figure : `${row.figure}${TYPED_IN_MARK}`);

export interface BuiltComparison {
  rows: ComparisonRow[];
  problems: string[];
  warnings: string[];
  summary: {
    rows: number;
    by_cause: Record<Cause, number>;
    matched: number;
    explained: number;
    unresolved: number;
    /** Dollars only: unresolved rows with both figures known, percentages left out. */
    total_abs_difference_unresolved: number;
    /** Unresolved rows where one side is not known, so there is no difference to add up. */
    unresolved_without_a_difference: number;
    /** Rows whose figure of ours was typed in ("other:"), not read from the stored report. */
    ours_typed_in: number;
  };
}

/** Our figure for a row, from the stored report. */
export function resolveOurs(key: string, report: StoredReport, lines: StoredLine[]): { ok: true; label: string; ours: number | null; percent: boolean } | { ok: false; error: string } {
  if (key in REPORT_FIGURES) {
    const f = REPORT_FIGURES[key];
    return { ok: true, label: f.label, ours: f.get(report), percent: !!f.percent };
  }
  const m = /^code:(.+):([a-z_]+)$/.exec(key);
  if (m) {
    const col = CODE_COLUMNS[m[2]];
    if (!col) return { ok: false, error: `"${key}": unknown column "${m[2]}". Use one of: ${Object.keys(CODE_COLUMNS).join(", ")}.` };
    const live = lines.filter((l) => l.status !== "removed" && l.code === m[1]);
    // A code taken out of the budget since last month is still held (with last month's figures): the CA's pack may still show it.
    const own = live.length ? live : lines.filter((l) => l.code === m[1]);
    if (!own.length) return { ok: false, error: `"${key}": the stored report has no cost code ${m[1]}. Use the code as Procore shows it: budget lines that share a code are added together.` };
    // Two budget lines can share a code: the CA's pack shows the code once, so add them.
    return { ok: true, label: `${m[1]} ${own[0].description ?? ""}: ${col.label}`.replace(/\s+/g, " ").trim(), ours: r2(own.reduce((s, l) => s + l[col.key], 0)), percent: false };
  }
  return { ok: false, error: `"${key}" is not a figure Holdpoint stores. Use one of: ${Object.keys(REPORT_FIGURES).join(", ")}; "code:<cost code>:<column>"; or "other:<what it is>" with ours given.` };
}

const TOLERANCE = 0.005;

export function buildComparison(input: ComparisonInputRow[], report: StoredReport, lines: StoredLine[]): BuiltComparison {
  const problems: string[] = [];
  const warnings: string[] = [];
  const rows: ComparisonRow[] = [];
  const seen = new Set<string>();

  input.forEach((row, i) => {
    const key = row.figure.trim();
    if (seen.has(key)) {
      problems.push(`"${key}" is listed twice.`);
      return;
    }
    seen.add(key);

    let label: string;
    let ours: number | null;
    let fromStore = true;
    let percent = false;
    if (key.startsWith("other:")) {
      label = key.slice(6).trim();
      if (!label) {
        problems.push(`Row ${i + 1}: "other:" needs a name after it.`);
        return;
      }
      ours = row.ours ?? null;
      fromStore = false;
      // Holdpoint cannot check a typed figure, so the row must say where it came from, match or not.
      if ((row.explanation ?? "").trim().length < 15) {
        problems.push(`"${label}" is a figure Holdpoint does not store ("other:"), so its explanation must say where our figure came from (which record or sheet), even when the two match.`);
        return;
      }
    } else {
      const res = resolveOurs(key, report, lines);
      if (!res.ok) {
        problems.push(res.error);
        return;
      }
      label = res.label;
      ours = res.ours;
      percent = res.percent;
      if (row.ours !== undefined && row.ours !== null && (ours === null || Math.abs(row.ours - ours) >= TOLERANCE)) {
        problems.push(`"${key}": ours was given as ${row.ours}, but the stored report holds ${ours === null ? "no figure (not known)" : ours}. Leave ours out: it is read from the stored report.`);
        return;
      }
    }

    const theirs = row.theirs;
    const difference = ours === null || theirs === null ? null : r2(ours - theirs);
    const same = difference !== null && Math.abs(difference) < TOLERANCE;
    let cause: Cause = row.cause ?? (same ? "match" : "unresolved");
    const explanation = row.explanation?.trim() || null;

    if (same && cause !== "match") {
      warnings.push(`"${label}": the two figures are the same, so it is recorded as a match (not "${cause}").`);
      cause = "match";
    } else if (!same && cause === "match") {
      problems.push(
        difference === null
          ? `"${label}" cannot be a match: ${ours === null ? "our figure is not known" : "the CA's pack does not show it"}.`
          : `"${label}" cannot be a match: ours ${ours}, theirs ${theirs}, difference ${difference}.`,
      );
      return;
    }
    if (cause !== "match" && cause !== "unresolved" && (explanation ?? "").length < 15) {
      problems.push(`"${label}" is put down to "${cause}" without saying why. Give the evidence in explanation (what was checked, in which file or Procore record).`);
      return;
    }

    rows.push({ seq: rows.length, key, figure: label, ours, theirs, difference, cause, explanation, ours_from_store: fromStore, percent });
  });

  const by = Object.fromEntries(CAUSES.map((c) => [c, 0])) as Record<Cause, number>;
  for (const r of rows) by[r.cause]++;
  const unresolved = rows.filter((r) => r.cause === "unresolved");
  const typed = rows.filter((r) => !r.ours_from_store).length;
  if (typed) warnings.push(`${typed} row(s) use a figure of ours that is not read from the stored report ("other:"). Each is saved marked as typed in.`);

  return {
    rows,
    problems,
    warnings,
    summary: {
      rows: rows.length,
      by_cause: by,
      matched: by.match,
      explained: rows.length - by.match - by.unresolved,
      unresolved: by.unresolved,
      total_abs_difference_unresolved: r2(unresolved.filter((r) => !r.percent).reduce((s, r) => s + Math.abs(r.difference ?? 0), 0)),
      unresolved_without_a_difference: unresolved.filter((r) => r.difference === null).length,
      ours_typed_in: typed,
    },
  };
}
