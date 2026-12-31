// ─── The store's own rules, kept apart from the database calls ───────────────
// Which questions a month's build adds, updates or opens again, which version
// of a month the questions follow, and which version stays final. Pure
// functions (no I/O), so each rule has a test. store.ts applies them.

import type { RaisedItem, ReportHeader, StoredItem } from "./store";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string | null) => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym ?? "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "an earlier month";
};
const dollars = (n: number) => `${n < 0 ? "-" : ""}$${Math.round(Math.abs(n)).toLocaleString("en-AU")}`;

/**
 * True when a snapshot's name mentions the month before the report month
 * ("November", "Nov 26 Forecast", "Sept"). The same reading of a name as the
 * capture's choice of comparison snapshot (nameMentionsMonth in tools/financials.ts),
 * kept here so the files can say "Last month" only when it is.
 */
/** How to name a snapshot in a sentence: "April 25" snapshot, but "November Snapshot" as it is (not "... Snapshot" snapshot). */
/** Which page of the Cost Reports tab is open. */
export type CostReportsView = { kind: "grid" } | { kind: "monthly" } | { kind: "scorecard" } | { kind: "month-end" } | { kind: "report"; id: string } | { kind: "compare"; a: string; b: string };

const REPORT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const COST_REPORTS_HASH = "#cost-reports";

/** The page address for a view of the Cost Reports tab, so Back, Forward and a refresh keep their place. */
export function viewToHash(view: CostReportsView): string {
  if (view.kind === "report") return `${COST_REPORTS_HASH}/report/${view.id}`;
  if (view.kind === "compare") return `${COST_REPORTS_HASH}/compare/${view.a}/${view.b}`;
  if (view.kind === "monthly" || view.kind === "scorecard" || view.kind === "month-end") return `${COST_REPORTS_HASH}/${view.kind}`;
  return COST_REPORTS_HASH;
}

/** The view an address names, or null when the address is not the Cost Reports tab's. Anything malformed opens the grid. */
export function hashToView(hash: string): CostReportsView | null {
  if (hash !== COST_REPORTS_HASH && !hash.startsWith(`${COST_REPORTS_HASH}/`)) return null;
  const [kind, a, b, ...more] = hash.slice(COST_REPORTS_HASH.length + 1).split("/");
  if (kind === "report" && a && REPORT_ID.test(a) && b === undefined) return { kind: "report", id: a };
  if (kind === "compare" && a && b && REPORT_ID.test(a) && REPORT_ID.test(b) && more.length === 0) return { kind: "compare", a, b };
  if ((kind === "monthly" || kind === "scorecard" || kind === "month-end") && a === undefined) return { kind };
  return { kind: "grid" };
}

export function snapshotInWords(name: string): string {
  const n = name.trim();
  return /snapshot$/i.test(n) ? `"${n}"` : `"${n}" snapshot`;
}

export function comparisonIsLastMonth(reportMonth: string, snapshotName: string | null): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(reportMonth);
  if (!m || !snapshotName) return false;
  const month = Number(m[2]);
  const full = MONTHS[(month === 1 ? 12 : month - 1) - 1].toLowerCase();
  return snapshotName
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((t) => t.length >= 3 && full.startsWith(t));
}

/** A figure that moved by a dollar or more, or that appeared or went. Cents do not reopen a question. */
export function amountChanged(before: number | null, now: number | null): boolean {
  if (before === null || now === null) return before !== now;
  return Math.abs(before - now) >= 1;
}

/** What an answered question's answer becomes when the question is opened again: the earlier answer, said to be earlier. */
export function earlierAnswer(item: Pick<StoredItem, "status" | "answer" | "amount" | "last_month">): string | null {
  const said = (item.answer ?? "").trim();
  if (!said) return null;
  const word = item.status === "dropped" ? "dropped" : item.status === "closed" ? "closed" : "answered";
  const at = item.amount === null ? "" : ` at ${dollars(item.amount)}`;
  return `Earlier answer (${word} for ${monthName(item.last_month)}${at}): ${said}`.slice(0, 2000);
}

export interface RaisePlan {
  /** Questions the project does not hold yet. */
  inserts: Array<RaisedItem & { first_month: string; last_month: string }>;
  /** Changes to questions it already holds. Only the fields that change. */
  updates: Array<{ id: string; ref: string; reopened: boolean; set: Record<string, string | number | null> }>;
  counts: { raised: number; new_this_month: number; carried: number; reopened: number };
}

/**
 * What recording a month's questions changes. A question keeps its `ref` from
 * month to month, with the first and last month it was raised. Its wording and
 * figure follow the latest month that raised it. An answer stays with it,
 * unless that latest month raises it with a different figure: then it is open
 * again, with the earlier answer kept beside it, because the answer was given
 * for the old figure. Nothing is deleted. Building an earlier month again
 * never changes what a later month recorded.
 */
export function planRaise(existing: StoredItem[], raised: RaisedItem[], month: string, reportId: string): RaisePlan {
  const held = new Map(existing.map((i) => [i.ref, i]));
  const plan: RaisePlan = { inserts: [], updates: [], counts: { raised: 0, new_this_month: 0, carried: 0, reopened: 0 } };
  const seen = new Set<string>();
  for (const r of raised) {
    if (seen.has(r.ref)) continue;
    seen.add(r.ref);
    const e = held.get(r.ref);
    if (!e) {
      plan.counts.new_this_month++;
      plan.inserts.push({ ...r, first_month: month, last_month: month });
      continue;
    }
    if (e.first_month && e.first_month < month) plan.counts.carried++;
    else plan.counts.new_this_month++;

    const set: Record<string, string | number | null> = {};
    if (!e.first_month || month < e.first_month) set.first_month = month;
    const latest = !e.last_month || month >= e.last_month;
    if (latest) {
      if (e.last_month !== month) set.last_month = month;
      if (e.report_id !== reportId) set.report_id = reportId;
      if (e.question !== r.question) set.question = r.question;
      if (e.amount !== r.amount) set.amount = r.amount;
      if (e.code !== r.code) set.code = r.code;
      if (e.kind !== r.kind) set.kind = r.kind;
    }
    const reopened = latest && e.status !== "open" && amountChanged(e.amount, r.amount);
    if (reopened) {
      set.status = "open";
      set.answer = earlierAnswer(e);
      set.answered_by = null;
      plan.counts.reopened++;
    }
    if (Object.keys(set).length) plan.updates.push({ id: e.id, ref: e.ref, reopened, set });
  }
  plan.counts.raised = seen.size;
  return plan;
}

/**
 * The version of a month whose questions are recorded: the newest one that has
 * not been superseded. Building an older version's files again (or a
 * superseded one's) must not overwrite the questions of the version in use.
 */
export function questionsFollow(versions: Array<Pick<ReportHeader, "id" | "version" | "status">>): string | null {
  const live = versions.filter((v) => v.status === "draft" || v.status === "final").sort((a, b) => b.version - a.version);
  return live[0]?.id ?? null;
}

/** True when the question was on the month's list: first raised in or before it and last raised in or after it. */
export function raisedFor(item: Pick<StoredItem, "first_month" | "last_month">, month: string): boolean {
  return (item.first_month ?? month) <= month && (item.last_month ?? month) >= month;
}

/**
 * Of a month's versions that read as final, the ones to mark superseded: all
 * but the one marked final last (the higher version if two were marked in the
 * same instant). Run after every marking, so two markings at once, or a
 * marking whose second step failed, still end with one final.
 */
export function finalsToSupersede(finals: Array<{ id: string; version: number; finalised_at: string | null }>): string[] {
  if (finals.length < 2) return [];
  const keep = [...finals].sort((a, b) => (b.finalised_at ?? "").localeCompare(a.finalised_at ?? "") || b.version - a.version)[0];
  return finals.filter((f) => f.id !== keep.id).map((f) => f.id);
}
