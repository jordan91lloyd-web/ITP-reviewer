// ─── Cost report analysis: pure checks used by the financial tools ───────────
// No Procore calls here — everything works on figures already fetched, so the
// checks cost nothing extra and are unit-tested (cost-checks.test.ts).
//
//   forecastChecks   — figures that can't be right or need a reason
//                      (double counting, spent more than the forecast final
//                      cost, pending changes vanishing, costs with no budget…)
//   budgetChangeChecks — Procore's approved budget changes not netting to nil,
//                      or leaving the budget since last month
//   heldBudget       — margin / contingency / insurance propping up the result
//   completionDateFromNotes, isTimeRelated, runRates, runRateShortfalls,
//   creepingCodes    — used by get_cost_trend

import type { LineComparison, LineFigures } from "./financials";

const r2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1_000_000 ? `$${(a / 1_000_000).toFixed(2)}M` : a >= 1000 ? `$${Math.round(a / 1000).toLocaleString("en-AU")}k` : `$${Math.round(a)}`;
  return n < 0 ? `-${s}` : s;
};

// ─── Forecast checks ─────────────────────────────────────────────────────────

export type CheckName =
  | "possible_double_count"
  | "double_count_corrected"
  | "cost_above_forecast_final"
  | "negative_forecast"
  | "pending_cost_change_dropped"
  | "cost_without_budget"
  | "cost_to_date_fell"
  | "moved_without_note"
  | "held_budget_released"
  | "forecast_removed"
  | "budget_change_withdrawn"
  | "budget_changes_not_nil";

export interface Finding {
  check: CheckName;
  code: string | null;
  /** Dollar size of the issue (always positive). */
  amount: number;
  detail: string;
  /** Set when the amount is a credit, not a cost (a credit on a line with no budget is not money to chase). */
  credit?: true;
}

export interface LineInfo {
  notes: string | null;
  /** Number of forecast line items; null when unknown (snapshot figures). */
  forecastLines: number | null;
}

const MIN = 5000;
const MOVE_MIN = 10000;

/** Forecast to complete on top of a commitment that already covers the budget. */
export function looksDoubleCounted(f: LineFigures): boolean {
  return f.committed > 0 && f.committed >= 0.95 * f.revised_budget && f.forecast_to_complete >= Math.max(MIN, 0.2 * f.committed);
}

/**
 * `compared` is how to name what the figures are compared with: "last month",
 * or the snapshot's name where it is not last month's (a job with no monthly snapshots).
 */
export function forecastChecks(lines: LineComparison[], info: (code: string) => LineInfo | undefined, compared = "last month"): Finding[] {
  const lastMonth = compared === "last month";
  const out: Finding[] = [];
  const flagged = new Set<string>();
  const add = (f: Finding) => {
    out.push({ ...f, amount: r2(Math.abs(f.amount)) });
    if (f.code) flagged.add(f.code);
  };
  const unexplained = (code: string) => {
    const i = info(code);
    return !i?.notes && !(i?.forecastLines ?? 0);
  };

  for (const c of lines) {
    const f = c.current;
    const p = c.previous;
    const m = c.movement;

    if (looksDoubleCounted(f)) {
      add({
        check: "possible_double_count",
        code: c.code,
        amount: f.forecast_to_complete,
        detail: `${money(f.forecast_to_complete)} forecast to complete sits on top of a ${money(f.committed)} commitment that already covers the ${money(f.revised_budget)} budget. If the commitment covers this work, it is counted twice.`,
      });
    } else if (p && m && looksDoubleCounted(p) && m.over_under >= MIN) {
      add({
        check: "double_count_corrected",
        code: c.code,
        amount: m.over_under,
        detail: `${compared.replace(/^./, (ch) => ch.toUpperCase())} had ${money(p.forecast_to_complete)} forecast on top of a ${money(p.committed)} commitment that already covered the budget. That forecast is gone, so this ${money(m.over_under)} improvement is most likely a correction to ${compared}, not a saving ${lastMonth ? "this month" : "since"}.`,
      });
    }

    const spentOver = f.job_to_date - f.estimated_cost_at_completion;
    if (f.forecast_to_complete <= -1000) {
      add({
        check: "negative_forecast",
        code: c.code,
        amount: -f.forecast_to_complete,
        detail: `${money(-f.forecast_to_complete)} is taken off the forecast (negative forecast to complete), usually a recode or a recovery. It only holds if that recode or recovery actually happens.`,
      });
    } else if (spentOver >= 1000) {
      add({
        check: "cost_above_forecast_final",
        code: c.code,
        amount: spentOver,
        detail: `${money(f.job_to_date)} already spent but the forecast final cost is ${money(f.estimated_cost_at_completion)}. The code is at least ${money(spentOver)} worse than shown (usually invoices above the commitment, or a forecast taken out).`,
      });
    }

    // Only matters where the code improved: a pending change replaced by a forecast nets off.
    const drop = p ? p.pending_cost_changes - f.pending_cost_changes : 0;
    const improved = m ? m.over_under : 0;
    if (drop >= MIN && improved >= MIN && unexplained(c.code)) {
      const effect = Math.min(drop, improved);
      add({
        check: "pending_cost_change_dropped",
        code: c.code,
        amount: effect,
        detail: `Pending cost changes fell by ${money(drop)} since ${compared} with no forecast note, improving the code by ${money(effect)}. Confirm the cost really went away rather than being deleted.`,
      });
    }

    if (Math.abs(f.revised_budget) < 0.5 && Math.abs(f.job_to_date) >= 1000) {
      add({
        check: "cost_without_budget",
        code: c.code,
        amount: f.job_to_date,
        ...(f.job_to_date < 0 ? { credit: true as const } : {}),
        detail:
          f.job_to_date < 0
            ? `A ${money(-f.job_to_date)} credit sits on a line with no budget. Recode it to the cost code it belongs to.`
            : `${money(f.job_to_date)} of cost on a line with no budget. Recode it to the right cost code, or recover it.`,
      });
    }

    // Cost already booked does not normally go down. Where it does, the forecast final cost usually falls
    // with it, so the code reads as an improvement: say what it is.
    if (p && p.job_to_date - f.job_to_date >= MIN) {
      const fall = p.job_to_date - f.job_to_date;
      const commitFall = p.committed - f.committed;
      add({
        check: "cost_to_date_fell",
        code: c.code,
        amount: fall,
        detail:
          `Cost to date is ${money(fall)} lower than ${lastMonth ? "last month" : `in ${compared}`} (${money(p.job_to_date)} then, ${money(f.job_to_date)} now)` +
          (commitFall >= 1000 ? `, and the commitment is ${money(commitFall)} lower` : "") +
          `. Cost already booked does not normally go down: an invoice was deleted, sent back or moved to another code. Confirm which. It is only a saving if the cost is really gone.`,
      });
    }
  }

  for (const c of lines) {
    const m = c.movement;
    const p = c.previous;
    if (!m || !p || flagged.has(c.code)) continue;
    if (HELD.test(c.description)) {
      // Margin / contingency / insurance moving better is a decision to release it, not a saving.
      if (m.over_under >= MIN) {
        add({
          check: "held_budget_released",
          code: c.code,
          amount: m.over_under,
          detail: `${money(m.over_under)} better on a margin / contingency / insurance code since ${compared}. That is held budget being released into the result, not a trade saving.`,
        });
      }
    } else if (p.forecast_to_complete >= MOVE_MIN && Math.abs(c.current.forecast_to_complete) < 0.5 && m.over_under >= MIN) {
      add({
        check: "forecast_removed",
        code: c.code,
        amount: m.over_under,
        detail: `${lastMonth ? "Last month's" : "The"} ${money(p.forecast_to_complete)} forecast to complete${lastMonth ? "" : ` in ${compared}`} was taken out, improving the code by ${money(m.over_under)}. Confirm the remaining work is covered.`,
      });
    } else if (
      Math.abs(m.over_under) >= MOVE_MIN &&
      // A move that is the code's approved budget changes coming or going is a budget change, not a
      // forecast moving: budgetChangeChecks reports it for the whole budget. Flag what is left.
      Math.abs(m.over_under - (c.current.approved_budget_changes - p.approved_budget_changes)) >= MOVE_MIN &&
      unexplained(c.code)
    ) {
      add({
        check: "moved_without_note",
        code: c.code,
        amount: m.over_under,
        detail: `Moved ${m.over_under > 0 ? "better" : "worse"} by ${money(Math.abs(m.over_under))} since ${compared} with no forecast note or forecast lines.`,
      });
    }
  }

  return out.sort((a, b) => b.amount - a.amount);
}

// ─── Budget changes ──────────────────────────────────────────────────────────

export interface BudgetChangeInfo {
  number: string | null;
  title: string | null;
  status: string | null;
  amount: number;
  status_set_at: string | null;
}

/** The Sydney calendar day of a Procore timestamp (Procore gives UTC, and an early morning change is the day before in UTC). */
const dayOf = (iso: string | null) => {
  if (!iso) return null;
  const t = Date.parse(iso);
  const ymd = /T/.test(iso) && !Number.isNaN(t) ? new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t)) : iso;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${Number(m[3])} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1]} ${m[1]}` : null;
};

/**
 * Whole-budget checks on Procore's "Approved budget changes" column. A budget
 * change moves the revised budget with no client variation behind it, so:
 *   budget_change_withdrawn — the column is lower than at the comparison: the
 *     revised budget, and the result, fell by that much with no change in cost
 *     (a budget change put back to draft, or removed);
 *   budget_changes_not_nil — the column does not net to nil: the revised
 *     budget is not the contract sum plus approved client variations.
 * `changes` (the budget changes as Procore holds them now) names the ones
 * behind a fall; leave it out when the figures are a snapshot's, since the
 * list is always today's. `comparedAt` is when the comparison snapshot was taken;
 * `compared` names it where it is not last month's (see forecastChecks).
 */
export function budgetChangeChecks(i: { current: number; previous: number | null; changes?: BudgetChangeInfo[] | null; comparedAt?: string | null; compared?: string }): Finding[] {
  const out: Finding[] = [];
  const than = !i.compared || i.compared === "last month" ? "last month" : `in ${i.compared}`;
  const fall = i.previous === null ? 0 : r2(i.previous - i.current);
  if (i.previous !== null && fall >= MIN) {
    const notApproved = (i.changes ?? [])
      .filter((c) => (c.status ?? "").toLowerCase() !== "approved" && Math.abs(c.amount) >= 0.5)
      // Where the comparison's date is known, only changes whose status was set after it can explain the fall.
      .filter((c) => !i.comparedAt || !c.status_set_at || c.status_set_at > i.comparedAt)
      .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
      .slice(0, 4);
    const named = notApproved.length
      ? ` Not approved in Procore now: ${notApproved
          .map((c) => `budget change ${c.number ?? "?"}${c.title ? ` "${c.title.trim()}"` : ""} (${money(c.amount)}, ${(c.status ?? "status not known").toLowerCase()}${dayOf(c.status_set_at) ? ` since ${dayOf(c.status_set_at)}` : ""})`)
          .join("; ")}.`
      : "";
    out.push({
      check: "budget_change_withdrawn",
      code: null,
      amount: fall,
      detail: `Approved budget changes are ${money(fall)} lower than ${than} (${money(i.previous)} then, ${money(i.current)} now), so the revised budget and the result fell by that much with no change in cost.${named} Confirm whether it is being approved again: the result moves by this amount either way.`,
    });
  }
  if (Math.abs(i.current) >= MIN) {
    out.push({
      check: "budget_changes_not_nil",
      code: null,
      amount: Math.abs(i.current),
      detail: `Approved budget changes add up to ${money(i.current)}, not nil. The revised budget is that much ${i.current > 0 ? "higher" : "lower"} than the contract sum plus approved client variations, so the result read from the budget ${i.current > 0 ? "counts" : "leaves out"} it. Confirm it is money the client has agreed to ${i.current > 0 ? "pay" : "take back"} (a cost-plus or provisional sum adjustment), not a transfer between codes that should net to nil.`,
    });
  }
  return out;
}

// ─── Held budget ─────────────────────────────────────────────────────────────

const HELD = /margin|contingenc|insurance|overhead|\brisk\b|project charge|\bgsw\b/i;

/** Codes holding non-trade money. Their under-budget amount props up the headline. */
export function heldBudget(lines: LineComparison[]): { codes: string[]; amount: number; previous: number | null } {
  const held = lines.filter((c) => HELD.test(c.description));
  const hasPrev = lines.some((c) => c.previous);
  return {
    codes: held.map((c) => c.code),
    amount: r2(held.reduce((s, c) => s + c.current.over_under, 0)),
    previous: hasPrev ? r2(held.reduce((s, c) => s + (c.previous?.over_under ?? 0), 0)) : null,
  };
}

// ─── Notes mentioning recoveries ─────────────────────────────────────────────

const RECOVERY = /back ?-?charge|recover|set[- ]?off|contra|\bdeed\b/i;

export function recoveryMentions(lines: Array<{ code: string; notes: string | null }>): string[] {
  return lines.filter((l) => l.notes && RECOVERY.test(l.notes)).map((l) => l.code);
}

// ─── Completion date ─────────────────────────────────────────────────────────

const DATE_NEAR_COMPLETION = /(?:complet\w*|practical completion|\bPC\b)[^\n\d]{0,40}(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/gi;

function isoDate(dd: string, mm: string, yy: string): string | null {
  const y = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
  const m = Number(mm);
  const d2 = Number(dd);
  if (m < 1 || m > 12 || d2 < 1 || d2 > 31) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d2).padStart(2, "0")}`;
}

/** Parses a date the user typed: YYYY-MM-DD or DD/MM/YYYY (Australian). */
export function parseUserDate(s: string): string | null {
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  return m ? isoDate(m[1], m[2], m[3]) : null;
}

/**
 * The forecast completion date most often quoted in forecast notes
 * ("Completion 29/04/2027"). Past dates are ignored (old notes / typos).
 */
export function completionDateFromNotes(notes: Array<string | null>, today: string): { date: string; mentions: number } | null {
  const counts = new Map<string, number>();
  for (const n of notes) {
    if (!n) continue;
    for (const m of n.matchAll(DATE_NEAR_COMPLETION)) {
      const iso = isoDate(m[1], m[2], m[3]);
      if (iso && iso > today) counts.set(iso, (counts.get(iso) ?? 0) + 1);
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0];
  return best ? { date: best[0], mentions: best[1] } : null;
}

export const DAYS_PER_MONTH = 30.44;

export function monthsBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000 / DAYS_PER_MONTH;
}

// ─── Time-related codes and run rates ────────────────────────────────────────

const TIME_RELATED =
  /cran(e|age)|scaffold|hoist|hire|rubbish|\bbins?\b|waste|small tools|site (expense|accommodation|amenit|computer|manager|engineer|supervisor)|accommodation|amenit|fenc|hoarding|security|temporary|traffic|labour|foreman|engineer|project manager|contract admin|cadet|whs|landing platform|photocopier|forklift|manitou|supervisor/i;
const NOT_TIME_RELATED = /council|legal|insurance|estimat|final clean|handover|quality|web system|procore|training|margin|contingenc/i;

/** Costs that grow with time on site (prelims, staff, hire). */
export function isTimeRelated(description: string): boolean {
  return TIME_RELATED.test(description) && !NOT_TIME_RELATED.test(description);
}

export interface TrendPoint {
  label: string;
  /** ISO date-time the figures are from (snapshot taken, or now). */
  date: string;
  byCode: Map<string, { description: string; f: LineFigures }>;
}

export interface RunRateWindow {
  from: TrendPoint;
  to: TrendPoint;
  days: number;
}

/**
 * Picks the window for actual spend: from the point closest to `windowDays`
 * before the last point (at least `minDays` earlier) to the last point.
 */
export function runRateWindow(points: TrendPoint[], windowDays = 90, minDays = 28): RunRateWindow | null {
  if (points.length < 2) return null;
  const to = points[points.length - 1];
  const end = Date.parse(to.date);
  const candidates = points.slice(0, -1).filter((p) => (end - Date.parse(p.date)) / 86_400_000 >= minDays);
  if (!candidates.length) return null;
  const from = candidates.sort((a, b) => Math.abs((end - Date.parse(a.date)) / 86_400_000 - windowDays) - Math.abs((end - Date.parse(b.date)) / 86_400_000 - windowDays))[0];
  return { from, to, days: Math.round((end - Date.parse(from.date)) / 86_400_000) };
}

export interface RunRate {
  code: string;
  description: string;
  per_month: number;
  forecast_to_complete: number;
}

/** Actual monthly spend per time-related code: job-to-date increase over the window. */
export function runRates(w: RunRateWindow): RunRate[] {
  const out: RunRate[] = [];
  for (const [code, { description, f }] of w.to.byCode) {
    if (!isTimeRelated(description)) continue;
    const before = w.from.byCode.get(code)?.f.job_to_date ?? 0;
    const perMonth = ((f.job_to_date - before) / w.days) * DAYS_PER_MONTH;
    if (perMonth < 1) continue;
    out.push({ code, description, per_month: r2(perMonth), forecast_to_complete: r2(f.forecast_to_complete) });
  }
  return out.sort((a, b) => b.per_month - a.per_month);
}

export interface Shortfall extends RunRate {
  needed: number;
  short_by: number;
}

/** Codes whose forecast to complete won't cover the current spend rate until completion. */
export function runRateShortfalls(rates: RunRate[], monthsLeft: number): Shortfall[] {
  if (monthsLeft <= 0) return [];
  return rates
    .filter((r) => r.per_month >= 1000)
    .map((r) => {
      const needed = r2(r.per_month * monthsLeft);
      return { ...r, needed, short_by: r2(needed - r.forecast_to_complete) };
    })
    .filter((r) => r.short_by >= Math.max(MIN, 0.25 * r.needed))
    .sort((a, b) => b.short_by - a.short_by);
}

// ─── Codes that keep getting revised up ──────────────────────────────────────

export interface Creep {
  code: string;
  description: string;
  times_worse: number;
  intervals: number;
  /** How much over/(under) has worsened from the first point to now (positive = worse). */
  worsened_by: number;
  over_under_now: number;
}

/**
 * Codes whose over/(under) got worse at 3+ points in the series. Uses
 * over/(under), not forecast final cost, so approved variations (budget and
 * cost rising together) don't count as creep.
 */
export function creepingCodes(points: TrendPoint[], minTimes = 3): Creep[] {
  if (points.length < 3) return [];
  const last = points[points.length - 1];
  const out: Creep[] = [];
  for (const [code, { description, f }] of last.byCode) {
    let worse = 0;
    let intervals = 0;
    let first: number | null = null;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1].byCode.get(code)?.f.over_under;
      const b = points[i].byCode.get(code)?.f.over_under;
      if (a === undefined || b === undefined) continue;
      if (first === null) first = a;
      intervals++;
      if (a - b >= 1000) worse++;
    }
    if (worse >= minTimes && first !== null && first - f.over_under >= 1000) {
      out.push({ code, description, times_worse: worse, intervals, worsened_by: r2(first - f.over_under), over_under_now: r2(f.over_under) });
    }
  }
  return out.sort((a, b) => b.worsened_by - a.worsened_by);
}

// ─── Monthly rates from forecast lines ───────────────────────────────────────

const PER_MONTH = /^(months?|mths?|mo|monthly)$/i;
const PER_WEEK = /^(weeks?|wks?|weekly)$/i;

/**
 * Monthly rate per code from forecast line items priced per month or week
 * ("LK @ 100% until completion: 5 months @ $16,000"). Keyed by budget line item id.
 */
export function forecastMonthlyRates(items: Array<{ budget_line_item_id?: unknown; uom?: unknown; unit_cost?: unknown }>): Map<number, number> {
  const out = new Map<number, number>();
  for (const i of items) {
    const uom = typeof i.uom === "string" ? i.uom.trim() : "";
    const unit = Number(i.unit_cost) || 0;
    const id = Number(i.budget_line_item_id);
    if (!id || unit <= 0) continue;
    const perMonth = PER_MONTH.test(uom) ? unit : PER_WEEK.test(uom) ? (unit * 52) / 12 : 0;
    if (perMonth) out.set(id, r2((out.get(id) ?? 0) + perMonth));
  }
  return out;
}

// ─── Money to chase ──────────────────────────────────────────────────────────

export interface MoneyToChaseInput {
  findings: Finding[];
  costWithoutRevenue: { count: number; total: number } | null;
  oldVariations: { count: number; value: number } | null;
  /** Client claimed to date incl. retention, or null if claims were not fetched. */
  claimed: number | null;
  cur: LineFigures;
  /** Codes whose forecast notes mention a backcharge / recovery / set-off. */
  recoveryCodes: string[];
}

/** One list of money Fleek is owed, wearing, or has not claimed — each with its own dollar figure. */
export function buildMoneyToChase(i: MoneyToChaseInput) {
  const rows: Array<{ item: string; amount: number; detail: string }> = [];
  if (i.costWithoutRevenue && i.costWithoutRevenue.total >= 1) {
    rows.push({ item: "Change events with cost but no client revenue", amount: i.costWithoutRevenue.total, detail: `${i.costWithoutRevenue.count} open events. Claim from the client, backcharge, or accept the cost.` });
  }
  if (i.oldVariations && i.oldVariations.count) {
    rows.push({ item: "Client variations not approved after 30 days", amount: i.oldVariations.value, detail: `${i.oldVariations.count} variations. Chase approval or take them out of the pending figure.` });
  }
  const noBudget = i.findings.filter((f) => f.check === "cost_without_budget" && !f.credit);
  if (noBudget.length) {
    rows.push({ item: "Cost on lines with no budget", amount: r2(noBudget.reduce((s, f) => s + f.amount, 0)), detail: `${noBudget.length} lines (${noBudget.slice(0, 6).map((f) => f.code).join(", ")}${noBudget.length > 6 ? "…" : ""}). Recode, or recover if it belongs to someone else.` });
  }
  if (i.claimed !== null && i.cur.estimated_cost_at_completion > 0) {
    const earned = (i.cur.job_to_date / i.cur.estimated_cost_at_completion) * i.cur.revised_budget;
    const under = earned - i.claimed;
    if (under >= 1000) {
      rows.push({ item: "Work done but not yet claimed", amount: r2(under), detail: `Earned value (cost to date ÷ forecast final cost × contract sum) ${money(earned)} against ${money(i.claimed)} claimed. Cash, not profit: claim it.` });
    }
  }
  return {
    format: "item | amount | detail",
    rows: rows.sort((a, b) => b.amount - a.amount).map((r) => [r.item, String(Math.round(r.amount)), r.detail].join(" | ")),
    ...(i.recoveryCodes.length ? { notes_mention_recoveries: { codes: i.recoveryCodes, note: "Forecast notes on these codes mention a backcharge, recovery or set-off. Check each has been raised and is in Procore." } } : {}),
  };
}
