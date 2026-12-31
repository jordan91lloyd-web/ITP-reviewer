// ─── Cost report capture: everything Procore holds for one project and month ─
// Builds the record capture_cost_report stores. Unlike get_cost_report (which
// summarises for chat), this keeps every cost code with every column, every
// forecast line and note in full, and every record of every register, read
// fresh from Procore (no cache). It also records how complete the read was and
// whether the figures tie out. Read-only against Procore.

import type { ToolContext } from "../core/context";
import { describeError, ToolError } from "../core/errors";
import { RateLimitError } from "../core/procore-client";
import { snapshotInWords } from "../../cost-report-store/store-rules";
import { budgetChangeChecks, buildMoneyToChase, forecastChecks, heldBudget, recoveryMentions } from "./cost-checks";
import {
  fetchBudgetChanges,
  fetchCashflow,
  fetchChangeEvents,
  fetchClientClaims,
  fetchCommitmentVariations,
  fetchCommitments,
  fetchDirectCosts,
  fetchEots,
  fetchForecastLines,
  fetchHeadContracts,
  fetchSubInvoices,
  fetchVariations,
  type Fetched,
  type CommitmentRecord,
  type DirectCostRecord,
  type ForecastLineRecord,
  type SectionMeta,
  type VariationRecord,
} from "./cost-data";
import { identityTies, monthEnd, profitBases, summaryTie, summaryTieCoversKeyFigures, tie, type ProfitBases, type TieRow } from "./cost-position";
import { summariseChangeEvents, summariseClaims, summariseCommitments, summariseEots, summariseHeadContracts, summariseSubInvoices, summariseVariations, subcontractRetention } from "./cost-sections";
import {
  budgetViewProblems,
  compareLines,
  pairLines,
  pickComparisonSnapshot,
  fetchBudgetRows,
  fetchBudgetSummary,
  figures,
  listSnapshots,
  pct,
  nameMentionsMonth,
  pickSnapshot,
  resolveBudgetView,
  resolvedRoles,
  round2,
  sumColumns,
  type BudgetLine,
  type LineFigures,
  type SnapshotRef,
} from "./financials";
import { programDates } from "./program";
import { norm } from "./shared";

/** Bump when the shape of a stored capture changes. */
export const CAPTURE_SCHEMA = 1;

export const REGISTERS = [
  "head_contracts",
  "client_claims",
  "variations",
  "commitment_variations",
  "change_events",
  "commitments",
  "subcontractor_invoices",
  "eots",
  "budget_changes",
  "direct_costs",
  "cashflow",
] as const;
export type RegisterName = (typeof REGISTERS)[number];

export interface SnapRef {
  id: number;
  name: string;
  created: string;
  approval_status: string | null;
}

export interface CapturedLine {
  seq: number;
  code: string;
  description: string;
  budget_line_item_id: number | null;
  budgeted: boolean;
  unbudgeted_reason: string | null;
  /** "removed": in the comparison but gone from the budget now (figures are zero). "new": not in the comparison (previous is zero). */
  status: "current" | "new" | "removed";
  figures: LineFigures;
  /** Every budget view column by its Procore name. */
  columns: Record<string, number>;
  previous: { figures: LineFigures; columns: Record<string, number> } | null;
  /** In full, as written in Procore. */
  forecast_notes: string | null;
  forecast_strategy: string | null;
  forecast_lines: ForecastLineRecord[];
  /** False when this line's columns do not add up across. */
  adds_up: boolean;
}

export interface CaptureTotals {
  columns: Record<string, number>;
  forecast_to_complete: number;
  figures: LineFigures;
}

export interface CaptureCompleteness {
  /** True only when every register was read to its last row and every tie-out passed. */
  complete: boolean;
  sections: SectionMeta[];
  ties: TieRow[];
  ties_against_procore_totals: boolean;
  lines_not_adding_up: string[];
  procore_requests: number;
  /** Registers are always as Procore holds them at capture time, even when the budget is a snapshot. */
  registers_as_at: string;
  problems: string[];
}

export interface CostCapture {
  schema: number;
  project: { id: number; name: string | null; number: string | null };
  report_month: string;
  captured_at: string;
  source: "live" | "snapshot";
  budget_view: { id: number; name: string };
  as_of_snapshot: SnapRef | null;
  compare_snapshot: SnapRef | null;
  snapshots: SnapRef[];
  totals: CaptureTotals;
  previous_totals: CaptureTotals | null;
  profit: ProfitBases;
  previous_profit: ProfitBases | null;
  headline: Record<string, unknown>;
  lines: CapturedLine[];
  registers: Record<RegisterName, unknown[]>;
  derived: Record<string, unknown>;
  program: unknown | null;
  completeness: CaptureCompleteness;
}

export interface CaptureOptions {
  projectId: number;
  reportMonth: string;
  asOf?: string | null;
  compareTo?: string | null;
  budgetView?: string | null;
  includeDirectCosts?: boolean;
}

const snapRef = (s: SnapshotRef): SnapRef => ({ id: s.id, name: s.name, created: s.created_at.slice(0, 10), approval_status: s.approval_status ?? null });

/**
 * The registers beside the budget columns they feed. Not pass/fail: which
 * statuses a budget column counts is set up per budget view, so this shows the
 * register by status next to the column for a person (or the CA comparison) to
 * reconcile.
 */
export function reconcileRegisters(cur: LineFigures, directCosts: DirectCostRecord[] | null, commitments: CommitmentRecord[] | null, commitmentVariations: VariationRecord[] | null) {
  const byStatus = <T>(items: T[], status: (x: T) => string | null, amount: (x: T) => number) => {
    const out: Record<string, { count: number; total: number }> = {};
    for (const x of items) {
      const s = status(x) ?? "unknown";
      out[s] ??= { count: 0, total: 0 };
      out[s].count++;
      out[s].total = round2(out[s].total + amount(x));
    }
    return out;
  };
  const dcTotal = directCosts ? round2(directCosts.reduce((s, c) => s + c.amount, 0)) : null;
  const dcLines = directCosts ? round2(directCosts.reduce((s, c) => s + c.lines.reduce((t, l) => t + l.amount, 0), 0)) : null;
  const dcNotDraft = directCosts ? round2(directCosts.filter((c) => (c.status ?? "").toLowerCase() !== "draft").reduce((s, c) => s + c.lines.reduce((t, l) => t + l.amount, 0), 0)) : null;
  return {
    direct_costs: {
      budget_column: round2(cur.direct_costs),
      register_total: dcTotal,
      register_lines_total: dcLines,
      register_lines_excluding_draft: dcNotDraft,
      difference_excluding_draft: dcNotDraft === null ? null : round2(dcNotDraft - cur.direct_costs),
      by_status: directCosts ? byStatus(directCosts, (c) => c.status, (c) => c.amount) : null,
    },
    committed: {
      budget_column: round2(cur.committed),
      commitments_by_status: commitments ? byStatus(commitments, (c) => c.status, (c) => c.revised_value) : null,
      commitment_variations_by_status: commitmentVariations ? byStatus(commitmentVariations, (v) => v.status, (v) => v.amount) : null,
    },
    note: "Which statuses a budget column counts is set in the budget view. Use this to see where a register and its column differ, not as an error on its own. A null means that register was not read in full.",
  };
}

/** Project, budget view and snapshots: what a capture would use. Cheap (cached reads). */
export async function resolveCapturePlan(ctx: ToolContext, o: CaptureOptions, opts: { fresh?: boolean } = {}) {
  if (!monthEnd(o.reportMonth)) throw new ToolError(`"${o.reportMonth}" is not a month.`, "Give the report month as YYYY-MM, for example 2026-11.");
  const procore = await ctx.procore();
  const project = await procore.get<Record<string, unknown>>(`/rest/v1.0/projects/${o.projectId}`, opts.fresh ? { cache: false } : {}).catch((err) => {
    if (err instanceof RateLimitError) throw err;
    throw new ToolError(`Project ${o.projectId} could not be read from Procore.`, describeError(err).split("\n")[0]);
  });
  const { view, all: views } = await resolveBudgetView(ctx, o.projectId, o.budgetView ?? undefined);
  const snapshots = await listSnapshots(ctx, o.projectId, view.id, opts);
  const names = () => snapshots.slice(0, 30).map((s) => s.name).join(", ");

  let asOf: SnapshotRef | null = null;
  if (o.asOf && norm(o.asOf) !== "live") {
    asOf = pickSnapshot(snapshots, o.asOf);
    if (!asOf) throw new ToolError(`No snapshot of "${view.name}" matches "${o.asOf}".`, `Snapshots: ${names()}`);
  }
  let compare: SnapshotRef | null = null;
  let compareHow = "none asked for";
  if (norm(o.compareTo) !== "none") {
    if (o.compareTo) {
      compare = pickSnapshot(snapshots, o.compareTo, asOf?.created_at ?? null);
      compareHow = "chosen by name or id";
    } else {
      const picked = pickComparisonSnapshot(snapshots, o.reportMonth, asOf?.created_at ?? null);
      compare = picked.snapshot;
      compareHow = picked.how;
    }
    if (o.compareTo && !compare) throw new ToolError(`No snapshot of "${view.name}" matches "${o.compareTo}".`, `Snapshots: ${names()}`);
    if (compare && asOf && compare.id === asOf.id) compare = null;
  }
  return {
    project: {
      id: o.projectId,
      name: ((project?.display_name ?? project?.name) as string | undefined) ?? null,
      number: (project?.project_number as string | undefined) ?? null,
    },
    view,
    views,
    snapshots,
    asOf,
    compare,
    /** Why this comparison snapshot was chosen. */
    compareHow,
  };
}

const totalsOf = (lines: BudgetLine[]): CaptureTotals => {
  const t = sumColumns(lines);
  return { columns: t.columns, forecast_to_complete: t.ftc, figures: figures(t.columns, t.ftc) };
};

/** Reads everything for the report from Procore, fresh, and builds the capture. */
export async function collectCostReport(ctx: ToolContext, o: CaptureOptions): Promise<CostCapture> {
  const fresh = { fresh: true };
  const capturedAt = new Date().toISOString();
  const today = capturedAt.slice(0, 10);
  const callsBefore = ctx.procoreStats?.()?.calls ?? 0;
  const plan = await resolveCapturePlan(ctx, o, fresh);
  const { view, asOf, compare } = plan;
  const projectId = o.projectId;
  const metas: SectionMeta[] = [];
  const problems: string[] = [];

  // ── Budget: every cost code, current and comparison ───────────────────────
  const currentRows = asOf
    ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${asOf.id}/detail_rows`, projectId, {}, fresh)
    : await fetchBudgetRows(ctx, `/rest/v1.0/budget_views/${view.id}/detail_rows`, projectId, {}, fresh);
  const previousRows = compare ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${compare.id}/detail_rows`, projectId, {}, fresh) : null;
  metas.push({
    section: "budget",
    status: currentRows.possiblyTruncated ? "partial" : "complete",
    rows: currentRows.lines.length,
    procore_total: null,
    calls: 1,
    ...(currentRows.possiblyTruncated ? { note: "The budget has 1,000 or more rows; some may be missing." } : {}),
  });
  if (previousRows) {
    metas.push({
      section: "budget_comparison",
      status: previousRows.possiblyTruncated ? "partial" : "complete",
      rows: previousRows.lines.length,
      procore_total: null,
      calls: 1,
      ...(previousRows.possiblyTruncated ? { note: "The comparison snapshot has 1,000 or more rows; some may be missing." } : {}),
    });
  }
  if (!currentRows.lines.length) throw new ToolError("The budget came back empty, so there is nothing to capture.", "Check the budget view and that this account can see the project's Budget.");

  const totals = totalsOf(currentRows.lines);
  const previousTotals = previousRows ? totalsOf(previousRows.lines) : null;
  const cur = totals.figures;
  const prev = previousTotals?.figures ?? null;
  const roles = resolvedRoles(totals.columns);

  // The view must be able to give a profit at all.
  const viewProblems = budgetViewProblems(totals.columns);
  if (!roles.has("revised_budget") || !roles.has("estimated_cost_at_completion")) {
    throw new ToolError(viewProblems[0] ?? "This budget view cannot give a profit figure.", `Columns in "${view.name}": ${Object.keys(totals.columns).join(", ")}`);
  }
  problems.push(...viewProblems);

  // ── Registers ─────────────────────────────────────────────────────────────
  // `ok` is false when a register was not read in full. Its records are still
  // stored (and the section is flagged), but no figure is worked out from it:
  // what is not known is stored as null, never as nil.
  interface Taken<T> {
    items: T[];
    ok: boolean;
  }
  const take = async <T>(name: string, fn: () => Promise<Fetched<T>>): Promise<Taken<T>> => {
    try {
      const f = await fn();
      metas.push(f.meta);
      return { items: f.items, ok: f.meta.status === "complete" || f.meta.status === "not_applicable" };
    } catch (err) {
      if (err instanceof RateLimitError) throw err;
      metas.push({ section: name, status: "failed", rows: 0, procore_total: null, calls: 0, error: describeError(err).split("\n")[0] });
      return { items: [], ok: false };
    }
  };

  let forecast: Taken<ForecastLineRecord> = { items: [], ok: true };
  if (asOf) {
    metas.push({ section: "forecast_lines", status: "not_applicable", rows: 0, procore_total: null, calls: 0, note: "Forecast line items exist only for the live budget, not for a snapshot." });
  } else {
    forecast = await take("forecast_lines", () => fetchForecastLines(ctx, projectId, fresh));
  }
  const headContracts = await take("head_contracts", () => fetchHeadContracts(ctx, projectId, fresh));
  const claims = await take("client_claims", () => fetchClientClaims(ctx, projectId, fresh));
  const variations = await take("variations", () => fetchVariations(ctx, projectId, fresh));
  const commitmentVariations = await take("commitment_variations", () => fetchCommitmentVariations(ctx, projectId, fresh));
  const changeEvents = await take("change_events", () => fetchChangeEvents(ctx, projectId, fresh));
  const commitments = await take("commitments", () => fetchCommitments(ctx, projectId, fresh));
  const subInvoices = await take("subcontractor_invoices", () => fetchSubInvoices(ctx, projectId, fresh));
  let eotTypes: string[] = [];
  const eots = await take("eots", async () => {
    const f = await fetchEots(ctx, projectId, fresh);
    eotTypes = f.types_checked;
    return f;
  });
  const budgetChanges = await take("budget_changes", () => fetchBudgetChanges(ctx, projectId, fresh));
  let directCosts: Taken<DirectCostRecord> = { items: [], ok: false };
  if (o.includeDirectCosts === false) {
    metas.push({ section: "direct_costs", status: "not_applicable", rows: 0, procore_total: null, calls: 0, note: "Left out of this capture on request." });
  } else {
    directCosts = await take("direct_costs", () => fetchDirectCosts(ctx, projectId, fresh));
  }
  const cashflow = await take("cashflow", () => fetchCashflow(ctx, projectId, plan.views, fresh));

  // ── Cost codes ────────────────────────────────────────────────────────────
  // One line per code now, plus one for each code that was in the comparison
  // but has gone (zero now), so last month's lines add up to last month's total.
  const linesByItem = new Map<number, ForecastLineRecord[]>();
  for (const l of forecast.items) {
    if (l.budget_line_item_id === null) continue;
    if (!linesByItem.has(l.budget_line_item_id)) linesByItem.set(l.budget_line_item_id, []);
    linesByItem.get(l.budget_line_item_id)!.push(l);
  }
  const lines: CapturedLine[] = pairLines(currentRows.lines, previousRows?.lines ?? null)
    .map(({ current: l, previous: p }): CapturedLine => {
      const src = (l ?? p)!;
      const f = l ? figures(l.columns, l.ftc) : figures({}, 0);
      return {
        seq: 0,
        code: src.code,
        description: src.description,
        budget_line_item_id: src.budget_line_item_id,
        budgeted: src.budgeted,
        unbudgeted_reason: src.unbudgeted_reason,
        status: !l ? "removed" : previousRows && !p ? "new" : "current",
        figures: f,
        columns: l?.columns ?? {},
        previous: p ? { figures: figures(p.columns, p.ftc), columns: p.columns } : previousRows ? { figures: figures({}, 0), columns: {} } : null,
        forecast_notes: l?.forecast_notes ?? null,
        forecast_strategy: l?.forecast_strategy ?? null,
        forecast_lines: l?.budget_line_item_id ? (linesByItem.get(l.budget_line_item_id) ?? []) : [],
        adds_up: identityTies(f, roles).every((t) => t.ok),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }) || a.status.localeCompare(b.status))
    .map((l, i) => ({ ...l, seq: i + 1 }));
  const orphanForecast = forecast.items.filter((l) => l.budget_line_item_id === null || !currentRows.lines.some((b) => b.budget_line_item_id === l.budget_line_item_id));
  if (orphanForecast.length) {
    problems.push(`${orphanForecast.length} forecast line items (${round2(orphanForecast.reduce((s, l) => s + l.amount, 0))}) are on a budget line that is not in the budget view. They are kept under derived.forecast_lines_without_a_code.`);
  }

  // ── Ties ──────────────────────────────────────────────────────────────────
  let summaryRow: Record<string, unknown> | null = null;
  if (!asOf) {
    try {
      summaryRow = await fetchBudgetSummary(ctx, view.id, projectId, fresh);
    } catch (err) {
      if (err instanceof RateLimitError) throw err;
      problems.push(`Procore's own budget totals could not be read to check against: ${describeError(err).split("\n")[0]}`);
    }
  }
  const procoreTies = summaryRow ? summaryTie(totals.columns, totals.forecast_to_complete, summaryRow) : [];
  // A totals row that carries none of the key columns compares nothing: that is not a pass.
  const tiedToProcore = summaryTieCoversKeyFigures(procoreTies);
  const sumLines = (pick: (l: CapturedLine) => number) => round2(lines.reduce((s, l) => s + pick(l), 0));
  const ties = [
    ...identityTies(cur, roles),
    ...procoreTies,
    tie("Stored cost codes add up to the forecast final cost", cur.estimated_cost_at_completion, sumLines((l) => l.figures.estimated_cost_at_completion)),
    tie("Stored cost codes add up to the revised budget", cur.revised_budget, sumLines((l) => l.figures.revised_budget)),
    ...(prev
      ? [
          tie("Last month's cost codes add up to last month's forecast final cost", prev.estimated_cost_at_completion, sumLines((l) => l.previous?.figures.estimated_cost_at_completion ?? 0)),
          tie("Last month's cost codes add up to last month's over/(under)", prev.over_under, sumLines((l) => l.previous?.figures.over_under ?? 0)),
        ]
      : []),
  ];
  const linesNotAddingUp = lines.filter((l) => !l.adds_up).map((l) => l.code);
  // Forecast lines should add up to each code's forecast to complete where the code is forecast by line items.
  const forecastGap = lines
    .filter((l) => l.forecast_lines.length && /manual|line/i.test(l.forecast_strategy ?? "") && Math.abs(l.forecast_lines.reduce((s, x) => s + x.amount, 0) - l.figures.forecast_to_complete) > 0.011)
    .map((l) => l.code);

  // ── Derived figures ───────────────────────────────────────────────────────
  // Anything that rests on a register not read in full is null (not known).
  const profit = profitBases(cur);
  const previousProfit = prev ? profitBases(prev) : null;
  const claimSummary = claims.ok ? summariseClaims(claims.items, { month: o.reportMonth, today }) : null;
  const claimed = claimSummary && !claimSummary.nothing_counted ? claimSummary.claimed_to_date_incl_retention : null;
  const retentionFromSubs = subInvoices.ok ? subcontractRetention(subInvoices.items) : null;
  const cashPosition = {
    claimed_from_client_incl_retention: claimed,
    costs_to_date: round2(cur.job_to_date),
    cash_position: claimed === null ? null : round2(claimed - cur.job_to_date),
    retention_held_by_client: claimed === null || !claimSummary ? null : claimSummary.retention_held_by_client,
    retention_held_from_subcontractors: retentionFromSubs,
    balance_to_claim: claimed === null ? null : round2(cur.revised_budget - claimed),
    balance_to_spend: round2(cur.estimated_cost_at_completion - cur.job_to_date),
    percent_claimed: claimed === null ? null : pct(claimed, cur.revised_budget),
    percent_cost_spent: pct(cur.job_to_date, cur.estimated_cost_at_completion),
    as_at_claim: claimSummary?.latest_claim ? `claim ${claimSummary.latest_claim.number ?? "?"} for the period ${claimSummary.latest_claim.period}` : null,
    ...(claimed === null
      ? { not_known: claims.ok ? "No client claim in Procore can be counted, so claimed to date and the cash position are not known. They are not nil." : "Client claims were not read in full, so claimed to date and the cash position are not known. They are not nil." }
      : {}),
  };

  const comparisons = compareLines(currentRows.lines, previousRows?.lines ?? null);
  const lineByCode = new Map(currentRows.lines.map((l) => [l.code, l]));
  // The checks say "since last month" only when the snapshot compared with is last month's.
  const reportMonthNo = Number(o.reportMonth.slice(5, 7));
  const compared = compare && !nameMentionsMonth(compare.name, reportMonthNo === 1 ? 12 : reportMonthNo - 1) ? `the ${snapshotInWords(compare.name)}` : "last month";
  const findings = [
    ...budgetChangeChecks({
      current: cur.approved_budget_changes,
      previous: prev ? prev.approved_budget_changes : null,
      changes: !asOf && budgetChanges.ok ? budgetChanges.items : null,
      comparedAt: compare?.created_at ?? null,
      compared,
    }),
    ...forecastChecks(
      comparisons,
      (code) => {
        const l = lineByCode.get(code);
        return { notes: l?.forecast_notes ?? null, forecastLines: asOf || !forecast.ok ? null : l?.budget_line_item_id ? (linesByItem.get(l.budget_line_item_id)?.length ?? 0) : 0 };
      },
      compared,
    ),
  ].sort((a, b) => b.amount - a.amount);
  const held = heldBudget(comparisons);
  const variationSummary = variations.ok ? summariseVariations(variations.items, 200, today) : null;
  const changeEventSummary = changeEvents.ok ? summariseChangeEvents(changeEvents.items, 200, today) : null;
  const moneyToChase = buildMoneyToChase({
    findings,
    costWithoutRevenue: changeEventSummary?.cost_without_revenue ?? null,
    oldVariations: variationSummary ? { count: variationSummary.not_yet_approved.over_30_days, value: variationSummary.not_yet_approved.over_30_days_value } : null,
    claimed,
    cur,
    recoveryCodes: recoveryMentions(currentRows.lines.map((l) => ({ code: l.code, notes: l.forecast_notes }))),
  });

  let program: unknown | null = null;
  try {
    program = await programDates(ctx, projectId, { notes: true, eots: false });
    metas.push({ section: "program", status: "complete", rows: 1, procore_total: null, calls: 0 });
  } catch (err) {
    if (err instanceof RateLimitError) throw err;
    metas.push({ section: "program", status: "failed", rows: 0, procore_total: null, calls: 0, error: describeError(err).split("\n")[0] });
  }

  const headline = {
    original_contract_sum: round2(cur.original_budget),
    approved_budget_changes: round2(cur.approved_budget_changes),
    approved_variations: round2(cur.approved_variations),
    revised_contract_sum: round2(cur.revised_budget),
    pending_variations: round2(cur.pending_variations),
    pending_cost_changes: round2(cur.pending_cost_changes),
    committed: round2(cur.committed),
    direct_costs: round2(cur.direct_costs),
    job_to_date: round2(cur.job_to_date),
    forecast_to_complete: round2(cur.forecast_to_complete),
    forecast_cost_at_completion: round2(cur.estimated_cost_at_completion),
    profit_approved: profit.approved.profit,
    margin_approved_pct: profit.approved.margin_pct,
    profit_including_pending_variations: profit.including_pending.profit,
    margin_including_pending_pct: profit.including_pending.margin_pct,
    procore_projected_over_under: profit.procore_over_under,
    procore_over_under_basis: profit.procore_basis,
    claimed_to_date_incl_retention: claimed,
    retention_held_by_client: cashPosition.retention_held_by_client,
    cash_position: cashPosition.cash_position,
    ...(prev && previousProfit
      ? {
          movement_since_comparison: {
            revised_contract_sum: round2(cur.revised_budget - prev.revised_budget),
            forecast_cost_at_completion: round2(cur.estimated_cost_at_completion - prev.estimated_cost_at_completion),
            profit_approved: round2(profit.approved.profit - previousProfit.approved.profit),
            profit_including_pending_variations: round2(profit.including_pending.profit - previousProfit.including_pending.profit),
          },
        }
      : {}),
  };

  // ── Completeness ──────────────────────────────────────────────────────────
  const incomplete = metas.filter((m) => m.status === "partial" || m.status === "failed");
  for (const m of incomplete) problems.push(`${m.section}: ${m.status === "failed" ? `not read (${m.error ?? "unknown error"})` : (m.note ?? "not read in full")}`);
  const failedTies = ties.filter((t) => !t.ok);
  for (const t of failedTies) problems.push(`Does not tie: ${t.check} (expected ${t.expected.toFixed(2)}, got ${t.actual.toFixed(2)}, out by ${t.difference.toFixed(2)}).`);
  if (linesNotAddingUp.length) problems.push(`${linesNotAddingUp.length} cost codes do not add up across their columns: ${linesNotAddingUp.slice(0, 20).join(", ")}.`);
  if (!asOf && !tiedToProcore) {
    problems.push(
      summaryRow
        ? "Procore's budget totals came back without this view's revised budget, forecast final cost or forecast to complete, so the cost codes could not be checked against them."
        : "The cost codes could not be checked against Procore's own budget totals.",
    );
  }

  const completeness: CaptureCompleteness = {
    complete: !incomplete.length && !failedTies.length && !linesNotAddingUp.length && !viewProblems.length && (!!asOf || tiedToProcore),
    sections: metas,
    ties,
    ties_against_procore_totals: tiedToProcore,
    lines_not_adding_up: linesNotAddingUp,
    procore_requests: (ctx.procoreStats?.()?.calls ?? 0) - callsBefore,
    registers_as_at: capturedAt,
    problems,
  };

  return {
    schema: CAPTURE_SCHEMA,
    project: plan.project,
    report_month: o.reportMonth,
    captured_at: capturedAt,
    source: asOf ? "snapshot" : "live",
    budget_view: { id: view.id, name: view.name },
    as_of_snapshot: asOf ? snapRef(asOf) : null,
    compare_snapshot: compare ? snapRef(compare) : null,
    snapshots: plan.snapshots.map(snapRef),
    totals,
    previous_totals: previousTotals,
    profit,
    previous_profit: previousProfit,
    headline,
    lines,
    registers: {
      head_contracts: headContracts.items,
      client_claims: claims.items,
      variations: variations.items,
      commitment_variations: commitmentVariations.items,
      change_events: changeEvents.items,
      commitments: commitments.items,
      subcontractor_invoices: subInvoices.items,
      eots: eots.items,
      budget_changes: budgetChanges.items,
      direct_costs: directCosts.items,
      cashflow: cashflow.items,
    },
    derived: {
      claims: claimSummary,
      cash_position: cashPosition,
      head_contracts: headContracts.ok ? summariseHeadContracts(headContracts.items) : null,
      variations: variationSummary,
      change_events: changeEventSummary,
      commitments: commitments.ok ? summariseCommitments(commitments.items, 200) : null,
      subcontractor_invoices: subInvoices.ok ? summariseSubInvoices(subInvoices.items, 200) : null,
      eots: eots.ok ? summariseEots(eots.items, eotTypes) : null,
      checks: { forecast: findings, held_budget: held, money_to_chase: moneyToChase },
      reconciliations: reconcileRegisters(
        cur,
        directCosts.ok && o.includeDirectCosts !== false ? directCosts.items : null,
        commitments.ok ? commitments.items : null,
        commitmentVariations.ok ? commitmentVariations.items : null,
      ),
      // Sections not read in full: every figure above that rests on one of them is null.
      not_read_in_full: metas.filter((m) => m.status === "partial" || m.status === "failed").map((m) => m.section),
      forecast_lines_without_a_code: orphanForecast,
      forecast_lines_not_matching_forecast_to_complete: forecastGap,
      other_budget_views: plan.views.filter((v) => v.id !== view.id).map((v) => ({ id: v.id, name: v.name, role: v.role ?? null })),
    },
    program,
    completeness,
  };
}
