// ─── Is the month ready to report? ───────────────────────────────────────────
// A cost report is only as good as what Procore held when it was captured.
// This reads a capture and says, item by item, whether the month looks
// reconciled: the client claim submitted, subcontractor invoices approved, the
// month's budget snapshot taken, the forecast touched, and so on. It never
// blocks a report: it says what is outstanding and who to chase.
//
// It also works out what is still to land on the cash position: draft client
// claims after the one counted, and subcontractor invoices not yet approved.
//
// Pure: no database and no Procore. The same function reads a capture fresh
// from Procore (the capture tool and the month-end run) and a stored report.

import { claimsPosition, isCountableClaim, monthEnd, type ClaimRecord } from "../mcp/tools/cost-position";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r2 = (n: number) => Math.round(n * 100) / 100;
const dollars = (n: number) => `${n < 0 ? "-" : ""}$${Math.round(Math.abs(n)).toLocaleString("en-AU")}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? MONTHS[Number(m[2]) - 1] : ym;
};

/** True when a snapshot's name mentions the month ("November", "Nov 26 Forecast", "Sept"). */
export function nameIsForMonth(name: string | null | undefined, month: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || !name) return false;
  const full = MONTHS[Number(m[2]) - 1].toLowerCase();
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((t) => t.length >= 3 && full.startsWith(t));
}

/** A subcontractor invoice as the capture stores it (only what is used here). */
export interface InvoiceRecord {
  status: string | null;
  claimed: number;
  vendor?: string | null;
  period_end?: string | null;
}

export type ReadinessState = "ok" | "todo" | "unknown" | "note";

export interface ReadinessItem {
  key: "data" | "claim" | "invoices" | "direct_costs" | "snapshot" | "comparison" | "forecast" | "budget_changes";
  label: string;
  state: ReadinessState;
  detail: string;
  /** Who can fix it, for a "todo". */
  who: string | null;
  amount: number | null;
}

export interface Readiness {
  /** True when nothing is outstanding and nothing is unknown. */
  ready: boolean;
  outstanding: number;
  /** One sentence for the top of a report. */
  summary: string;
  items: ReadinessItem[];
}

/** What is still to land on the cash position. */
export interface PendingCash {
  /** False when the registers were not available, so nothing here is known. */
  known: boolean;
  /** Client claims after the one counted that are not yet issued (draft or sent back), for periods up to the report month. */
  draft_claims: { count: number; amount: number; rows: Array<{ contract: string | null; number: number | null; period_end: string | null; status: string | null; this_period: number }> };
  /** Subcontractor invoices not yet approved (draft, under review, sent back). */
  pending_invoices: { count: number; amount: number };
}

export interface ReadinessInput {
  month: string;
  /** When Procore was read (ISO). A month read long after it closed cannot say what was outstanding at the time. */
  captured_at?: string | null;
  source: "live" | "snapshot";
  as_of_snapshot: string | null;
  compare_snapshot: string | null;
  complete: boolean;
  problems: string[];
  /** Every snapshot of the budget view at capture. */
  snapshots: Array<{ name: string; created: string }>;
  derived: Obj;
  /** Forecast to complete now and at the comparison, and when each forecast line was last edited. */
  lines: Array<{ ftc: number; prev_ftc: number | null; forecast_edits: string[] }>;
  /** The client claims register. Null when it was not read in full. */
  claims: ClaimRecord[] | null;
  /** The subcontractor invoices register. Null when it was not read in full. */
  invoices: InvoiceRecord[] | null;
}

const PENDING_INVOICE = /under_review|revise_and_resubmit|pending|draft/i;

export function pendingCash(i: Pick<ReadinessInput, "month" | "claims" | "invoices">): PendingCash {
  const none: PendingCash = { known: false, draft_claims: { count: 0, amount: 0, rows: [] }, pending_invoices: { count: 0, amount: 0 } };
  if (!i.claims || !i.invoices) return none;
  const end = monthEnd(i.month);
  const pos = claimsPosition(i.claims, { month: i.month, today: end ?? "" });
  // Only on a contract that already has a claim counted: a contract whose claims are all
  // draft is usually a superseded copy, and its drafts are not money on its way.
  const drafts = pos.contracts
    .filter((c) => c.counted)
    .flatMap((c) => c.later)
    .filter((c) => !isCountableClaim(c))
    .filter((c) => {
      const d = c.period_end ?? c.billing_date;
      return !end || !d || d <= end;
    });
  // A draft with nothing claimed on it is a placeholder, not an invoice waiting.
  const pending = i.invoices.filter((r) => PENDING_INVOICE.test(r.status ?? "") && Number.isFinite(r.claimed) && Math.abs(r.claimed) >= 0.005);
  return {
    known: true,
    draft_claims: {
      count: drafts.length,
      amount: r2(drafts.reduce((s, c) => s + c.this_period, 0)),
      rows: drafts.map((c) => ({ contract: c.contract_title, number: c.number, period_end: c.period_end, status: c.status, this_period: c.this_period })),
    },
    pending_invoices: { count: pending.length, amount: r2(pending.reduce((s, r) => s + (Number.isFinite(r.claimed) ? r.claimed : 0), 0)) },
  };
}

export function monthEndReadiness(i: ReadinessInput): Readiness {
  const month = monthName(i.month);
  const items: ReadinessItem[] = [];
  const add = (key: ReadinessItem["key"], label: string, state: ReadinessState, detail: string, who: string | null = null, amount: number | null = null) =>
    items.push({ key, label, state, detail, who: state === "todo" ? who : null, amount });

  // ── The capture itself ─────────────────────────────────────────────────────
  if (i.complete) add("data", "Procore read in full", "ok", "Every register was read to its last row and the figures tie to Procore's own totals.");
  else add("data", "Procore read in full", "todo", i.problems.length ? i.problems.slice(0, 3).join(" ") : "The capture did not pass its data check.", "Capture the month again");

  // ── Client claim for the month ─────────────────────────────────────────────
  const pending = pendingCash(i);
  if (!i.claims) {
    add("claim", `Client claim for ${month}`, "unknown", "The client claims were not read in full, so this is not known.");
  } else if (i.claims.length === 0) {
    add("claim", `Client claim for ${month}`, "note", "No client claims are entered in Procore for this job yet.");
  } else {
    const pos = claimsPosition(i.claims, { month: i.month, today: monthEnd(i.month) ?? "" });
    const counted = pos.main?.counted ?? null;
    const countedMonth = (counted?.period_end ?? counted?.billing_date ?? "").slice(0, 7);
    const draft = pending.draft_claims.rows[pending.draft_claims.rows.length - 1];
    const draftNote = draft ? ` Claim ${draft.number ?? "?"} (${dollars(draft.this_period)}) is ${(draft.status ?? "not issued").replace(/_/g, " ")} in Procore.` : "";
    if (!counted) {
      add("claim", `Client claim for ${month}`, "todo", `No client claim can be counted: every claim is a draft, was sent back, or is for a later month.${draftNote}`, "CA: submit the claim in Procore", pending.draft_claims.amount || null);
    } else if (counted.percent_complete !== null && counted.percent_complete >= 99.995) {
      add("claim", `Client claim for ${month}`, "ok", `The head contract is fully claimed (claim ${counted.number ?? "?"}).`);
    } else if (countedMonth === i.month) {
      add("claim", `Client claim for ${month}`, "ok", `Claim ${counted.number ?? "?"} for ${month} is ${(counted.status ?? "").replace(/_/g, " ")} (${dollars(counted.this_period)} this period).`);
    } else {
      add(
        "claim",
        `Client claim for ${month}`,
        "todo",
        `The latest claim counted is claim ${counted.number ?? "?"} for ${countedMonth ? monthName(countedMonth) : "an earlier month"}, so claimed to date and cash stop there.${draftNote}`,
        "CA: submit the claim in Procore",
        pending.draft_claims.amount || null,
      );
    }
  }

  // A month read more than 45 days after it closed: invoices and direct costs are as they stand
  // today, which says nothing about how the month stood. Say so instead of raising them.
  const end = monthEnd(i.month);
  const longAfter = !!end && !!i.captured_at && Date.parse(i.captured_at) - Date.parse(end) > 45 * 86_400_000;
  const asToday = `Read from Procore long after ${month} closed, so this shows today's position, not the month's.`;

  // ── Subcontractor invoices ─────────────────────────────────────────────────
  if (longAfter) add("invoices", "Subcontractor invoices approved", "note", asToday);
  else if (!i.invoices) add("invoices", "Subcontractor invoices approved", "unknown", "The subcontractor invoices were not read in full, so this is not known.");
  else if (pending.pending_invoices.count === 0) add("invoices", "Subcontractor invoices approved", "ok", i.invoices.length ? "No subcontractor invoice is waiting in draft or under review." : "No subcontractor invoices are entered yet.");
  else
    add(
      "invoices",
      "Subcontractor invoices approved",
      "todo",
      `${plural(pending.pending_invoices.count, "invoice")} not yet approved (draft, under review or sent back), ${dollars(pending.pending_invoices.amount)} claimed. They are probably not in costs to date.`,
      "CA: approve or reject them in Procore",
      pending.pending_invoices.amount,
    );

  // ── Direct costs still in draft ────────────────────────────────────────────
  const dc = obj(obj(i.derived.reconciliations).direct_costs);
  const dcAll = numOrNull(dc.register_lines_total);
  const dcLive = numOrNull(dc.register_lines_excluding_draft);
  if (longAfter) add("direct_costs", "Direct costs approved", "note", asToday);
  else if (dcAll !== null && dcLive !== null) {
    const draft = r2(dcAll - dcLive);
    if (Math.abs(draft) >= 1) add("direct_costs", "Direct costs approved", "todo", `${dollars(draft)} of direct costs are still in draft, so they are not in costs to date.`, "CA: approve the direct costs in Procore", draft);
    else add("direct_costs", "Direct costs approved", "ok", "No direct cost is waiting in draft.");
  }

  // ── The month's budget snapshot ────────────────────────────────────────────
  const forMonth = i.snapshots.filter((s) => nameIsForMonth(s.name, i.month) && s.created.slice(0, 7) >= i.month);
  if (i.source === "snapshot") {
    add("snapshot", `${month} budget snapshot`, "ok", `The budget figures are from the snapshot "${(i.as_of_snapshot ?? "").trim()}".`);
  } else if (forMonth.length) {
    add("snapshot", `${month} budget snapshot`, "note", `Procore has a snapshot for the month ("${forMonth[0].name.trim()}", taken ${forMonth[0].created}), but this capture read the live budget. Capture again from the snapshot for the figures the CA reported.`);
  } else {
    add("snapshot", `${month} budget snapshot`, "todo", `No budget snapshot named for ${month} has been taken in Procore yet. The figures are the live budget on the day of capture.`, "CA: take the month's snapshot in Procore");
  }

  // ── What last month is ─────────────────────────────────────────────────────
  const before = /^(\d{4})-(\d{2})$/.exec(i.month);
  const lastMonth = before ? `${Number(before[2]) === 1 ? Number(before[1]) - 1 : before[1]}-${String(Number(before[2]) === 1 ? 12 : Number(before[2]) - 1).padStart(2, "0")}` : "";
  if (!i.compare_snapshot) add("comparison", "Last month to compare with", "todo", "No earlier snapshot was found, so the report has no last-month column.", "CA: take a snapshot each month");
  else if (nameIsForMonth(i.compare_snapshot, lastMonth)) add("comparison", "Last month to compare with", "ok", `Compared with the snapshot "${i.compare_snapshot.trim()}".`);
  else
    add(
      "comparison",
      "Last month to compare with",
      "todo",
      `Compared with the snapshot "${i.compare_snapshot.trim()}", which is not named for ${monthName(lastMonth)}. The movement shown may cover more than one month.`,
      `CA: take or name a snapshot for ${monthName(lastMonth)}`,
    );

  // ── Has the forecast been touched? ─────────────────────────────────────────
  const start = `${i.month}-01`;
  const edited = i.lines.reduce((s, l) => s + l.forecast_edits.filter((d) => d >= start).length, 0);
  const moved = i.compare_snapshot ? i.lines.filter((l) => l.prev_ftc !== null && Math.abs(l.ftc - l.prev_ftc) >= 1).length : null;
  const holdsEdits = i.lines.some((l) => l.forecast_edits.length > 0);
  if (edited > 0) add("forecast", "Forecast updated this month", "ok", `${plural(edited, "forecast line")} edited since 1 ${month}${moved !== null ? `; the forecast to complete changed on ${plural(moved, "cost code")}` : ""}.`);
  else if (moved !== null && moved > 0) add("forecast", "Forecast updated this month", holdsEdits ? "todo" : "ok", holdsEdits ? `No forecast line has been edited since 1 ${month}, though the forecast to complete differs from the comparison on ${plural(moved, "cost code")}.` : `The forecast to complete changed on ${plural(moved, "cost code")} since the comparison.`, "PM or CA: review the forecast");
  else if (moved === 0 || holdsEdits) add("forecast", "Forecast updated this month", "todo", `No forecast has changed since ${i.compare_snapshot ? "the comparison" : `1 ${month}`}. The forecast final cost may be stale.`, "PM or CA: review the forecast");
  else add("forecast", "Forecast updated this month", "unknown", "Nothing to tell whether the forecast was updated: no comparison and no forecast lines are held.");

  // ── Budget changes pulled back ─────────────────────────────────────────────
  const checks = obj(i.derived.checks);
  const withdrawn = (Array.isArray(checks.forecast) ? (checks.forecast as unknown[]).map(obj) : []).find((c) => c.check === "budget_change_withdrawn");
  if (withdrawn) {
    const amount = numOrNull(withdrawn.amount);
    add("budget_changes", "Budget changes settled", "todo", `Approved budget changes are ${amount === null ? "" : `${dollars(amount)} `}lower than at the comparison: a change was put back to draft. The result moves by that much either way.`, "PM or CA: approve it again or confirm it is withdrawn", amount);
  }

  const todo = items.filter((x) => x.state === "todo");
  const order = ["data", "claim", "invoices", "direct_costs", "snapshot", "comparison", "forecast", "budget_changes"];
  items.sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key));
  const unknown = items.filter((x) => x.state === "unknown");
  const ready = todo.length === 0 && unknown.length === 0;
  const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
  const names = todo.map((x) => lower(x.label));
  return {
    ready,
    outstanding: todo.length,
    summary: ready
      ? `${month} looks reconciled: nothing outstanding in Procore.`
      : todo.length
        ? `${month} is not reconciled yet: ${plural(todo.length, "thing")} outstanding (${names.slice(0, 3).join("; ")}${names.length > 3 ? "…" : ""}).`
        : `${month} could not be checked in full: ${unknown.map((x) => lower(x.label)).join("; ")}.`,
    items,
  };
}

/** The readiness input from a report as stored (header, JSON columns, lines, and the two registers). */
export function readinessInputFromStored(
  report: { header: { report_month: string; captured_at?: string; source: "live" | "snapshot"; as_of_snapshot_name: string | null; compare_snapshot_name: string | null; complete: boolean }; totals: unknown; derived: unknown; completeness: unknown },
  lines: Array<{ forecast_to_complete: number; prev_forecast_to_complete: number | null; forecast_lines: unknown[]; status?: string }>,
  registers: { claims: ClaimRecord[] | null; invoices: InvoiceRecord[] | null },
): ReadinessInput {
  const h = report.header;
  const snaps = obj(report.totals).snapshots;
  const problems = obj(report.completeness).problems;
  return {
    month: h.report_month,
    captured_at: h.captured_at ?? null,
    source: h.source,
    as_of_snapshot: h.as_of_snapshot_name,
    compare_snapshot: h.compare_snapshot_name,
    complete: h.complete,
    problems: Array.isArray(problems) ? problems.map(String) : [],
    snapshots: (Array.isArray(snaps) ? snaps : []).map(obj).map((s) => ({ name: String(s.name ?? ""), created: String(s.created ?? "") })),
    derived: obj(report.derived),
    lines: lines
      .filter((l) => l.status !== "removed")
      .map((l) => ({
        ftc: l.forecast_to_complete,
        prev_ftc: l.prev_forecast_to_complete,
        forecast_edits: l.forecast_lines.map((f) => String(obj(f).updated_at ?? obj(f).created_at ?? "")).filter(Boolean),
      })),
    claims: registers.claims,
    invoices: registers.invoices,
  };
}
