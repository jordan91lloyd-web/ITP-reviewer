// ─── Cost position: pure figures the cost report must get right ──────────────
// No Procore calls. Unit-tested in cost-position.test.ts.
//
//   resolveRoles / profitBases — profit and margin on two labelled bases
//                                (approved only, and including pending
//                                variations), each with its matching contract sum
//   claimsPosition             — client claims counted per head contract, as at
//                                a report month, with what was left out and why
//   summaryTie / identityTies  — the captured budget rows against Procore's own
//                                totals, and the arithmetic between its columns

import type { LineFigures } from "./financials";

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct2 = (part: number, whole: number): number | null => (whole ? Math.round((part / whole) * 10000) / 100 : null);
const num = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v !== "string" || !v.trim()) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// ─── Profit and margin ───────────────────────────────────────────────────────

/** How Procore's projected over/(under) on this budget view relates to pending variations. */
export type OverUnderBasis = "includes_pending_variations" | "approved_only" | "no_pending_variations" | "unknown";

export interface ProfitBasis {
  contract_sum: number;
  forecast_final_cost: number;
  profit: number;
  margin_pct: number | null;
}

export interface ProfitBases {
  /** Approved figures only: revised budget less forecast final cost. */
  approved: ProfitBasis;
  /** Counting pending client variations as if approved: both the profit and the contract sum include them. */
  including_pending: ProfitBasis & { pending_variations: number };
  /** Procore's own projected over/(under) for the view, and which basis it matches. */
  procore_over_under: number;
  procore_basis: OverUnderBasis;
  /** Pending cost changes already inside the forecast final cost on both bases. */
  pending_cost_changes_in_cost: number;
  note: string;
}

/** Sums that agree within this many dollars are treated as the same figure (cent rounding across ~100 lines). */
const SAME = 1;

export function overUnderBasis(f: LineFigures): OverUnderBasis {
  const approved = f.revised_budget - f.estimated_cost_at_completion;
  if (Math.abs(f.pending_variations) < 0.005) return Math.abs(f.over_under - approved) <= SAME ? "no_pending_variations" : "unknown";
  if (Math.abs(f.over_under - (approved + f.pending_variations)) <= SAME) return "includes_pending_variations";
  if (Math.abs(f.over_under - approved) <= SAME) return "approved_only";
  return "unknown";
}

export function profitBases(f: LineFigures): ProfitBases {
  const cost = r2(f.estimated_cost_at_completion);
  const approvedProfit = r2(f.revised_budget - f.estimated_cost_at_completion);
  const inclSum = r2(f.revised_budget + f.pending_variations);
  const inclProfit = r2(inclSum - f.estimated_cost_at_completion);
  const basis = overUnderBasis(f);
  const note =
    basis === "includes_pending_variations"
      ? "Procore's projected over/(under) counts pending client variations as income. Quote profit on approved figures; show the figure including pending variations separately and label it."
      : basis === "approved_only"
        ? "Procore's projected over/(under) on this view is on approved figures only: pending client variations are not in it."
        : basis === "no_pending_variations"
          ? "No pending client variations, so both bases give the same result."
          : "Procore's projected over/(under) matches neither revised budget less forecast final cost, nor that plus pending variations. Check how this budget view's columns are set up before quoting profit.";
  return {
    approved: { contract_sum: r2(f.revised_budget), forecast_final_cost: cost, profit: approvedProfit, margin_pct: pct2(approvedProfit, f.revised_budget) },
    including_pending: { contract_sum: inclSum, forecast_final_cost: cost, profit: inclProfit, margin_pct: pct2(inclProfit, inclSum), pending_variations: r2(f.pending_variations) },
    procore_over_under: r2(f.over_under),
    procore_basis: basis,
    pending_cost_changes_in_cost: r2(f.pending_cost_changes),
    note,
  };
}

/**
 * Margin % for Procore's projected over/(under), on the contract sum that
 * matches it: revised budget plus pending variations when the over/(under)
 * counts them, revised budget otherwise.
 */
export function overUnderMarginPct(f: LineFigures): number | null {
  const whole = overUnderBasis(f) === "includes_pending_variations" ? f.revised_budget + f.pending_variations : f.revised_budget;
  return pct2(f.over_under, whole);
}

// ─── Client claims ───────────────────────────────────────────────────────────

export interface ClaimRecord {
  id: string;
  contract_id: string | null;
  contract_title: string | null;
  number: number | null;
  status: string | null;
  payment_status: string | null;
  period_start: string | null;
  period_end: string | null;
  billing_date: string | null;
  /** Claimed this period, ex GST. */
  this_period: number;
  /** Total completed and stored to date, including retention. */
  claimed_to_date: number;
  retention: number;
  paid: number;
  percent_complete: number | null;
  /** When the claim was entered in Procore (ISO). */
  created_at: string | null;
}

export interface ContractClaims {
  contract_id: string | null;
  title: string | null;
  claims: number;
  /** The claim whose to-date figures are counted: the latest countable claim on or before the report month. */
  counted: ClaimRecord | null;
  /** Claims after the counted one, in order (any status). With nothing counted: every claim that is not a draft. Not counted. */
  later: ClaimRecord[];
  /** The latest draft, when the contract has no claim that can be counted. */
  latest_draft: ClaimRecord | null;
  /** True when every claim on the contract is a draft. */
  all_draft: boolean;
  paid: number;
}

export interface ClaimsPosition {
  /** YYYY-MM-DD: claims for periods ending after this are not counted. Null = no cut-off. */
  cutoff: string | null;
  claimed_to_date: number;
  retention_held: number;
  paid_to_date: number;
  contracts: ContractClaims[];
  /** The head contract with the most claimed to date. */
  main: ContractClaims | null;
  /** True when there are claims but none can be counted, so claimed to date is not known (not nil). */
  nothing_counted: boolean;
  warnings: string[];
}

/** Last day of a report month ("2026-11" → "2026-11-30"). Null if the month is not YYYY-MM. */
export function monthEnd(month: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month ?? "");
  if (!m) return null;
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) return null;
  const last = new Date(Date.UTC(Number(m[1]), mm, 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(last).padStart(2, "0")}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-30" or "2026-11" → "Nov 2026". */
export function monthLabel(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso ?? "");
  return m ? `${MONTH_NAMES[Number(m[2]) - 1] ?? m[2]} ${m[1]}` : "an unknown period";
}

/**
 * Statuses that count as claimed from the client: approved, or submitted and
 * waiting on the client. A draft has not been issued and a claim sent back to
 * be revised is not an agreed figure, so neither counts; nor does any status
 * not listed here. (Procore's statuses: draft, under_review,
 * revise_and_resubmit, approved, approved_as_noted, pending_owner_approval.)
 */
const COUNTABLE = new Set(["approved", "approved_as_noted", "under_review", "pending_owner_approval"]);
const statusOf = (c: ClaimRecord) => (c.status ?? "").toLowerCase();
const isDraft = (c: ClaimRecord) => statusOf(c) === "draft";
export const isCountableClaim = (c: ClaimRecord) => COUNTABLE.has(statusOf(c));
const dollars = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-AU")}`;
const idOrder = (a: ClaimRecord, b: ClaimRecord) => a.id.localeCompare(b.id, undefined, { numeric: true });

interface Placed {
  claim: ClaimRecord;
  /** The claim's own period end (or billing date); for a claim with neither, the latest date among lower-numbered claims. */
  date: string | null;
  dated: boolean;
}

/**
 * Puts one head contract's claims in order: by period end, then claim number.
 * A claim with no period end or billing date is placed by its number, after
 * the lower-numbered claims, rather than dropped to the front.
 */
function placeClaims(list: ClaimRecord[]): Placed[] {
  const byNumber = [...list].sort((a, b) => (a.number ?? 0) - (b.number ?? 0) || idOrder(a, b));
  let carried: string | null = null;
  const placed = byNumber.map((claim): Placed => {
    const own = claim.period_end ?? claim.billing_date ?? null;
    if (own && (!carried || own > carried)) carried = own;
    return { claim, date: own ?? carried, dated: !!own };
  });
  return placed.sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")) || (a.claim.number ?? 0) - (b.claim.number ?? 0) || idOrder(a.claim, b.claim));
}

/** A claim older than this (days before today) is called stale when no report month is given. */
const STALE_CLAIM_DAYS = 45;

/**
 * Works out what has been claimed from the client, head contract by head
 * contract. Each contract counts its latest countable claim for a period
 * ending on or before the cut-off (the end of the report month); a project's
 * total is the sum across its contracts. Drafts are never counted, and
 * anything left out is listed with its figure.
 */
export function claimsPosition(claims: ClaimRecord[], opts: { month?: string | null; today: string }): ClaimsPosition {
  const cutoff = monthEnd(opts.month);
  const byContract = new Map<string, ClaimRecord[]>();
  for (const c of claims) {
    const k = c.contract_id ?? "none";
    if (!byContract.has(k)) byContract.set(k, []);
    byContract.get(k)!.push(c);
  }

  const contracts: ContractClaims[] = [];
  const countedDate = new Map<ContractClaims, Placed>();
  for (const list of byContract.values()) {
    const placed = placeClaims(list);
    const inScope = (e: Placed) => !cutoff || !e.date || e.date <= cutoff;
    let at = -1;
    placed.forEach((e, i) => {
      if (inScope(e) && isCountableClaim(e.claim)) at = i;
    });
    const counted = at >= 0 ? placed[at] : null;
    const drafts = placed.filter((e) => isDraft(e.claim));
    const entry: ContractClaims = {
      contract_id: placed[0].claim.contract_id,
      title: placed[0].claim.contract_title,
      claims: placed.length,
      counted: counted?.claim ?? null,
      later: (counted ? placed.slice(at + 1) : placed.filter((e) => !isDraft(e.claim))).map((e) => e.claim),
      latest_draft: counted ? null : (drafts[drafts.length - 1]?.claim ?? null),
      all_draft: drafts.length === placed.length,
      paid: r2(placed.filter(inScope).reduce((s, e) => s + e.claim.paid, 0)),
    };
    if (counted) countedDate.set(entry, counted);
    contracts.push(entry);
  }
  contracts.sort((a, b) => (b.counted?.claimed_to_date ?? -Infinity) - (a.counted?.claimed_to_date ?? -Infinity));

  const main = contracts.find((c) => c.counted) ?? null;
  const warnings: string[] = [];
  const name = (c: ContractClaims) => `"${c.title ?? "Head contract"}"`;

  if (!main && claims.length) {
    warnings.push("No client claim can be counted: every claim in Procore is a draft, was sent back to be revised, or is for a later period than the report month. Claimed to date and the cash position are not known.");
  }

  // Is each counted claim up to date? A contract that is fully claimed is left alone.
  for (const c of contracts) {
    const e = countedDate.get(c);
    if (!e) continue;
    const k = e.claim;
    if (!e.dated) warnings.push(`${name(c)} claim ${k.number ?? "?"} has no period end date in Procore. It was placed by its claim number.`);
    if (k.percent_complete !== null && k.percent_complete >= 99.995) continue;
    if (!e.date) continue;
    if (cutoff && opts.month && e.date.slice(0, 7) < opts.month) {
      warnings.push(`The latest claim counted on ${name(c)} is claim ${k.number ?? "?"} for ${monthLabel(e.date)}, not ${monthLabel(opts.month)}. Claimed to date and the cash position are as at that claim, so they are behind the costs.`);
    } else if (!cutoff) {
      const age = Math.round((Date.parse(opts.today) - Date.parse(e.date)) / 86_400_000);
      if (age > STALE_CLAIM_DAYS) {
        warnings.push(`The latest claim counted on ${name(c)} is claim ${k.number ?? "?"} for ${monthLabel(e.date)}, ${age} days ago. Later claims may not be entered in Procore, so cash figures may be behind.`);
      }
    }
  }

  // What was left out, and why.
  const why = (l: ClaimRecord) => {
    const end = l.period_end ?? l.billing_date;
    if (isDraft(l)) return "a draft";
    if (!isCountableClaim(l)) return `not counted because its status is ${(l.status ?? "unknown").replace(/_/g, " ")}`;
    if (cutoff && end && end > cutoff) return "for a later period than the report month";
    return "not counted";
  };
  for (const c of contracts) {
    if (c.counted) {
      if (c.later.length > 2) {
        const last = c.later[c.later.length - 1];
        warnings.push(`${name(c)} has ${c.later.length} claims after claim ${c.counted.number ?? "?"} (latest: claim ${last.number ?? "?"} for ${monthLabel(last.period_end)}, status ${last.status ?? "unknown"}). They are not in claimed to date.`);
      } else {
        for (const l of c.later) {
          warnings.push(`${name(c)} claim ${l.number ?? "?"} for ${monthLabel(l.period_end)} (${dollars(l.this_period)} this period, status ${l.status ?? "unknown"}) is ${why(l)}, so it is not in claimed to date.`);
        }
      }
    } else if (c.all_draft && c.latest_draft) {
      warnings.push(`${name(c)} has ${c.claims} claim${c.claims === 1 ? "" : "s"}, all draft (latest: claim ${c.latest_draft.number ?? "?"} for ${monthLabel(c.latest_draft.period_end)}, ${dollars(c.latest_draft.claimed_to_date)} to date). None are counted.`);
    } else if (c.later.length) {
      const last = c.later[c.later.length - 1];
      warnings.push(`${name(c)} has no claim that can be counted${cutoff ? " on or before the report month" : ""}. ${c.later.length} claim${c.later.length === 1 ? " that is not a draft is" : "s that are not drafts are"} left out (latest: claim ${last.number ?? "?"} for ${monthLabel(last.period_end)}, ${why(last)}).`);
    }
  }

  return {
    cutoff,
    claimed_to_date: r2(contracts.reduce((s, c) => s + (c.counted?.claimed_to_date ?? 0), 0)),
    retention_held: r2(contracts.reduce((s, c) => s + (c.counted?.retention ?? 0), 0)),
    paid_to_date: r2(contracts.reduce((s, c) => s + c.paid, 0)),
    contracts,
    main,
    nothing_counted: claims.length > 0 && !main,
    warnings,
  };
}

// ─── Ties ────────────────────────────────────────────────────────────────────

export interface TieRow {
  check: string;
  /** The figure it should equal. */
  expected: number;
  /** The figure captured. */
  actual: number;
  difference: number;
  ok: boolean;
}

/** Figures must agree to the cent; a 1 cent allowance covers adding ~100 rounded rows. */
const TIE_TOLERANCE = 0.011;

export function tie(check: string, expected: number, actual: number): TieRow {
  const difference = r2(actual - expected);
  return { check, expected: r2(expected), actual: r2(actual), difference, ok: Math.abs(difference) <= TIE_TOLERANCE };
}

/**
 * Compares the sum of the captured budget rows with Procore's own project
 * total row (budget view summary_rows grouped by biller), column by column.
 * A row missing from the capture shows up here as a difference.
 */
export function summaryTie(detailColumns: Record<string, number>, detailFtc: number, summaryRow: Record<string, unknown>): TieRow[] {
  const out: TieRow[] = [];
  for (const [name, value] of Object.entries(detailColumns)) {
    const raw = name === "Original budget" ? summaryRow.original_budget_amount : summaryRow[name];
    if (raw === undefined || raw === null) continue;
    out.push(tie(`${name}: sum of rows vs Procore total`, num(raw), value));
  }
  const ftc = (summaryRow.budget_forecast as { amount?: unknown } | undefined)?.amount;
  if (ftc !== undefined && ftc !== null) out.push(tie("Forecast to complete: sum of rows vs Procore total", num(ftc), detailFtc));
  return out;
}

/**
 * True when the comparison with Procore's totals actually covered the figures
 * that matter: revised budget, forecast final cost and forecast to complete.
 * A summary row with none of the view's columns compares nothing and must not
 * read as a pass.
 */
export function summaryTieCoversKeyFigures(rows: TieRow[]): boolean {
  const has = (re: RegExp) => rows.some((r) => re.test(r.check));
  return has(/^revised budget:/i) && has(/^(estimated cost at completion|eac):/i) && has(/^forecast to complete:/i);
}

/** The arithmetic that should hold between the budget view's columns. */
export function identityTies(f: LineFigures, roles: ReadonlySet<keyof LineFigures>): TieRow[] {
  const out: TieRow[] = [];
  const has = (...r: Array<keyof LineFigures>) => r.every((x) => roles.has(x));
  if (has("original_budget", "approved_budget_changes", "approved_variations", "revised_budget")) {
    out.push(tie("Revised budget = original budget + approved budget changes + approved variations", f.original_budget + f.approved_budget_changes + f.approved_variations, f.revised_budget));
  }
  if (has("committed", "direct_costs", "pending_cost_changes", "estimated_cost_at_completion")) {
    out.push(tie("Forecast final cost = committed + direct costs + pending cost changes + forecast to complete", f.committed + f.direct_costs + f.pending_cost_changes + f.forecast_to_complete, f.estimated_cost_at_completion));
  }
  if (has("revised_budget", "estimated_cost_at_completion", "over_under")) {
    const basis = overUnderBasis(f);
    if (basis === "unknown") {
      out.push(tie("Projected over/(under) = revised budget + pending variations - forecast final cost", f.revised_budget + f.pending_variations - f.estimated_cost_at_completion, f.over_under));
    } else {
      const pending = basis === "includes_pending_variations" ? f.pending_variations : 0;
      out.push(tie(`Projected over/(under) = revised budget${pending ? " + pending variations" : ""} - forecast final cost`, f.revised_budget + pending - f.estimated_cost_at_completion, f.over_under));
    }
  }
  return out;
}
