// ─── The short forms of a stored cost report ─────────────────────────────────
// Two one-page views of a stored report, both worked out here so the tab and
// the PDFs can never disagree:
//   1. The Annex A lines as the contract administrators lay them out, this
//      month beside last month, for ticking off against their report.
//   2. Holdpoint's own summary: the result, why it moved, what is uncertain,
//      cash, program and what needs sorting out.
// Every figure comes from the stored capture. A figure that could not be read
// is null ("not known"), never nil. Pure: no database and no Procore.
//
// The Annex A formulas match the workbook builder (skills/fleek-cost-report/
// scripts/build-pack.mjs, annexSheet): change both together.

import type { ReportHeader, StoredItem, StoredLine, StoredReport } from "./store";
import { isActiveStoredLine, sydneyDate, unapprovedRecoveries } from "./report-json";
import { comparisonIsLastMonth, raisedFor, snapshotInWords } from "./store-rules";
import { monthEndReadiness, pendingCash, readinessInputFromStored, type InvoiceRecord, type PendingCash, type Readiness } from "./readiness";
import type { ClaimRecord } from "../mcp/tools/cost-position";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const r2 = (n: number) => Math.round(n * 100) / 100;
/** a − b, or null when either is not known. */
const less = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : r2(a - b));
const plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : r2(a + b));
const ratioPct = (a: number | null, b: number | null): number | null => (a === null || b === null || b === 0 ? null : Math.round((a / b) * 10000) / 100);

/** What a carried question is about, from the start of its ref ("pm:", "check:", "chase:", "text:", "data:"). */
const AREA: Record<string, string> = { pm: "For the PM", check: "Forecast check", chase: "Money to chase", text: "To write", data: "Data", checklist: "Checklist" };
const PRELIMS_PATTERN = /site manager|project manager|site engineer|project engineer|contracts? admin|foreman|cadet|construction manager|whs.?e? manager|project coordinator/i;

/**
 * The start of a longer text: whole sentences up to the limit, else cut at a
 * word. A full stop only ends a sentence when a space follows it, so "$1.65M"
 * and "22-01.S" stay whole.
 */
export function brief(text: string, limit: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= limit) return t;
  let end = -1;
  for (let i = 0; i < limit; i++) if (/[.!?]/.test(t[i]) && (i + 1 === t.length || t[i + 1] === " ")) end = i;
  if (end + 1 >= limit / 3) return t.slice(0, end + 1);
  return t.slice(0, limit).replace(/\s+\S*$/, "") + "…";
}

export interface SummaryLine {
  key: string;
  label: string;
  now: number | null;
  /** Last month (the comparison). Null when there is none or it is not known. */
  prev: number | null;
  /** A percentage: its movement is in points. */
  percent?: boolean;
  /** A total line, shown bold. */
  total?: boolean;
  note?: string;
}

export interface SummarySection {
  title: string;
  lines: SummaryLine[];
}

export interface CodeMove {
  code: string;
  description: string;
  over_under: number;
  /** Change in over/(under) since the comparison. Null with no comparison. */
  movement: number | null;
  reason: string | null;
}

export interface CostSummary {
  project: {
    name: string;
    number: string | null;
    month: string;
    version: number;
    status: ReportHeader["status"];
    /** Sydney date the figures were read. */
    captured: string;
    source: string;
    /** What "last month" is, in words. Null with no comparison. */
    compared_to: string | null;
    /** Column heading for the comparison: "Last month" or the snapshot's name. */
    compared_label: string;
    pm: string | null;
    ca: string | null;
    site_manager: string | null;
    cm: string | null;
    address: string | null;
  };
  /** Was every register read to its last row and did the figures tie to Procore's totals? */
  data: { complete: boolean; problems: string[] };
  /** Annex A as the CAs lay it out. */
  annex: SummarySection[];
  /** The result, on both bases. */
  result: SummaryLine[];
  /** Codes that moved most since the comparison (by size of movement). Empty with no comparison. */
  movers: CodeMove[];
  /** The biggest overruns as they stand. */
  overruns: CodeMove[];
  /** How many codes moved $1,000 or more, and what the movers shown add up to against the whole movement. */
  movement: { total: number | null; shown: number | null; codes_moved: number };
  risk: {
    pending_variations: number | null;
    pending_variations_count: number | null;
    /** Recoveries entered as negative forecast lines. `known` is false when forecast lines were not held. */
    unapproved_recoveries: { known: boolean; total: number | null; count: number | null };
    contingency_left: number | null;
    held_budget: number | null;
    result_without_held: number | null;
    checks: Array<{ check: string; code: string | null; amount: number | null; detail: string }>;
    checks_count: number;
    money_to_chase: Array<{ what: string; amount: number | null; detail: string }>;
  };
  cash: SummaryLine[];
  cash_as_at: string | null;
  /** Whether the month looks reconciled in Procore, item by item. */
  readiness: Readiness;
  /** What is still to land on the cash position, and the position if it all goes through (an estimate). */
  cash_to_come: PendingCash & { cash_if_all_lands: number | null };
  program: {
    commencement: string | null;
    contract_pc: string | null;
    revised_pc: string | null;
    forecast_pc: string | null;
    /** Forecast PC less revised contract PC, in days. Positive = late. */
    delay_days: number | null;
    approved_eot_days: number | null;
    open_eots: number | null;
    note: string | null;
  };
  /** Open questions carried for the project, and anything the capture could not read. */
  to_sort_out: Array<{ area: string; item: string; amount: number | null }>;
  /** Where our figures and the CA's differ (rows that are not a match). Null when no comparison is saved. */
  ca: null | { rows: number; matched: number; differences: Array<{ figure: string; ours: number | null; theirs: number | null; difference: number | null; cause: string; explanation: string | null; percent: boolean }> };
}

export interface SummaryInput {
  report: StoredReport;
  lines: StoredLine[];
  /** Every stored report of the project, for last month's claims and cash. */
  history?: ReportHeader[];
  /** The project's carried questions. */
  items?: StoredItem[];
  /** The saved comparison with the CA's report. */
  comparison?: Array<{ figure: string; ours: number | null; theirs: number | null; difference: number | null; cause: string; explanation: string | null }>;
  /** The client claims and subcontractor invoices registers. Null (or left out) when not read in full. */
  claims?: ClaimRecord[] | null;
  invoices?: InvoiceRecord[] | null;
}

/** The month before YYYY-MM. */
export function monthBefore(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** The stored report of the month before: its final version, else its latest. */
export function priorMonthReport(history: ReportHeader[], month: string): ReportHeader | null {
  const want = monthBefore(month);
  let best: ReportHeader | null = null;
  for (const h of history) {
    if (h.report_month !== want) continue;
    if (!best || (h.status === "final" && best.status !== "final") || ((h.status === "final") === (best.status === "final") && h.version > best.version)) best = h;
  }
  return best;
}

function splitPipe(row: unknown): string[] {
  return typeof row === "string" ? row.split(" | ").map((s) => s.trim()) : [];
}

export function buildSummary({ report, lines, history = [], items = [], comparison, claims = null, invoices = null }: SummaryInput): CostSummary {
  const h = report.header;
  const totals = obj(report.totals);
  const cur = obj(obj(totals.current).figures);
  const prevFigures = totals.previous ? obj(obj(totals.previous).figures) : null;
  const compared = prevFigures !== null;
  const now = (k: string) => numOrNull(cur[k]);
  const was = (k: string) => (prevFigures ? numOrNull(prevFigures[k]) : null);
  const derived = obj(report.derived);
  const checks = obj(derived.checks);
  const analysis = obj(report.analysis);
  const annexSettings = obj(analysis.annex);
  const who = obj(analysis.project);
  const active = lines.filter(isActiveStoredLine);
  const prior = priorMonthReport(history, h.report_month);

  // ── Contract sum and result ────────────────────────────────────────────────
  const original = now("original_budget");
  const abc = now("approved_budget_changes");
  const hcv = now("approved_variations");
  const contract = now("revised_budget");
  const contractPrev = was("revised_budget");
  const eac = now("estimated_cost_at_completion");
  const eacPrev = was("estimated_cost_at_completion");
  const gp = less(contract, eac);
  const gpPrev = less(contractPrev, eacPrev);
  const pending = now("pending_variations");
  const pendingPrev = was("pending_variations");
  const gpPending = plus(gp, pending);
  const gpPendingPrev = plus(gpPrev, pendingPrev);
  const jtd = now("job_to_date");
  const jtdPrev = was("job_to_date");

  // ── Cost summary: staff prelims, contingency, everything else ───────────────
  const listOr = (v: unknown, pick: (l: StoredLine) => boolean): Set<string> =>
    new Set(Array.isArray(v) && v.length ? v.map(String) : active.filter(pick).map((l) => l.code));
  const prelimCodes = listOr(annexSettings.prelims_codes, (l) => PRELIMS_PATTERN.test(l.description ?? ""));
  const contingencyCodes = listOr(annexSettings.contingency_codes, (l) => /contingenc/i.test(l.description ?? ""));
  const sum = (set: Set<string>, get: (l: StoredLine) => number | null): number | null => {
    let total = 0;
    for (const l of active) {
      if (!set.has(l.code)) continue;
      const v = get(l);
      if (v === null) return null;
      total += v;
    }
    return r2(total);
  };
  const prelims = sum(prelimCodes, (l) => l.forecast_final_cost);
  const prelimsPrev = compared ? sum(prelimCodes, (l) => l.prev_forecast_final_cost ?? 0) : null;
  const contingency = sum(contingencyCodes, (l) => l.forecast_to_complete);
  const contingencyPrev = compared ? sum(contingencyCodes, (l) => l.prev_forecast_to_complete ?? 0) : null;
  const direct = less(less(eac, prelims), contingency);
  const directPrev = less(less(eacPrev, prelimsPrev), contingencyPrev);

  // ── Cash and work in progress ───────────────────────────────────────────────
  const cash = obj(derived.cash_position);
  const claimed = numOrNull(cash.claimed_from_client_incl_retention);
  const retention = claimed === null ? null : numOrNull(cash.retention_held_by_client);
  const claimedPrev = prior?.claimed_to_date ?? null;
  const retentionPrev = prior?.retention_held ?? null;
  // Last month's costs to date: the comparison snapshot, else last month's stored report.
  const costsPrev = jtdPrev ?? prior?.job_to_date ?? null;
  const cashPos = less(claimed, jtd);
  const readinessInput = readinessInputFromStored(report, lines, { claims, invoices });
  const toCome = pendingCash(readinessInput);
  const cashPosPrev = less(claimedPrev, costsPrev);
  const earned = jtd === null || eac === null || contract === null || eac === 0 ? null : r2((jtd / eac) * contract);
  const earnedPrev = costsPrev === null || eacPrev === null || contractPrev === null || eacPrev === 0 ? null : r2((costsPrev / eacPrev) * contractPrev);

  const annex: SummarySection[] = [
    {
      title: "Financial overview",
      lines: [
        { key: "contract_original", label: "Contract sum", now: original, prev: was("original_budget") },
        // Shown only when Procore holds any: the CAs' form has no line for it, and leaving it out would break the total.
        ...((abc ?? 0) !== 0 || (was("approved_budget_changes") ?? 0) !== 0
          ? [{ key: "abc", label: "Provisional sum and other budget adjustments", now: abc, prev: was("approved_budget_changes"), note: "Approved budget changes in Procore." }]
          : []),
        { key: "hcv", label: "Approved HCVs (from Procore)", now: hcv, prev: was("approved_variations") },
        { key: "contract_total", label: "TOTAL CONTRACT SUM", now: contract, prev: contractPrev, total: true },
        { key: "eac", label: "Contract cost (EAC from Procore)", now: eac, prev: eacPrev },
        { key: "total_cost", label: "TOTAL COST", now: eac, prev: eacPrev, total: true },
        { key: "gp", label: "GROSS PROFIT", now: gp, prev: gpPrev, total: true },
        { key: "margin", label: "Gross profit %", now: ratioPct(gp, contract), prev: ratioPct(gpPrev, contractPrev), percent: true },
      ],
    },
    {
      title: "Cost summary",
      lines: [
        { key: "prelims", label: "Prelims (SM, PM, SE, CA, Foreman)", now: prelims, prev: prelimsPrev, note: prelimCodes.size ? `Codes: ${[...prelimCodes].join(", ")}` : "No staff codes found" },
        { key: "contingency", label: "Contingency", now: contingency, prev: contingencyPrev, note: contingencyCodes.size ? `Forecast to complete on ${[...contingencyCodes].join(", ")}` : "No contingency code" },
        { key: "direct", label: "Direct costs (COGS)", now: direct, prev: directPrev },
      ],
    },
    {
      title: "Current cash position",
      lines: [
        { key: "claimed", label: "Invoices / claims incl retention (income)", now: claimed, prev: claimedPrev },
        { key: "costs", label: "Invoiced costs (expenses)", now: jtd, prev: costsPrev },
        { key: "cash", label: "Cash position", now: cashPos, prev: cashPosPrev, total: true },
        { key: "retention", label: "Retention withheld", now: retention, prev: retentionPrev },
        { key: "cash_less_retention", label: "Cash position less retention", now: less(cashPos, retention), prev: less(cashPosPrev, retentionPrev), total: true },
      ],
    },
    {
      title: "Work in progress (percentage of completion)",
      lines: [
        { key: "earned", label: "Adjusted revenue earned", now: earned, prev: earnedPrev },
        { key: "wip", label: "Current month WIP", now: less(earned, claimed), prev: less(earnedPrev, claimedPrev), note: "Negative means overclaimed" },
        { key: "wip_margin", label: "Margin", now: less(earned, jtd), prev: less(earnedPrev, costsPrev) },
      ],
    },
    {
      title: "Forecasted position",
      lines: [
        { key: "balance_claims", label: "Balance claims", now: less(contract, claimed), prev: less(contractPrev, claimedPrev) },
        { key: "balance_costs", label: "Balance costs", now: less(eac, jtd), prev: less(eacPrev, costsPrev) },
      ],
    },
  ];

  // ── Why it moved ────────────────────────────────────────────────────────────
  const reasons = obj(analysis.reasons);
  const move = (l: StoredLine): CodeMove => ({
    code: l.code,
    description: l.description ?? "",
    over_under: l.over_under,
    movement: compared ? r2(l.over_under - (l.prev_over_under ?? 0)) : null,
    reason: strOrNull(reasons[l.code]),
  });
  const all = active.map(move);
  const moved = all.filter((m) => m.movement !== null && Math.abs(m.movement) >= 1000);
  const movers = [...moved].sort((a, b) => Math.abs(b.movement ?? 0) - Math.abs(a.movement ?? 0)).slice(0, 8);
  const overruns = all.filter((m) => m.over_under <= -1000).sort((a, b) => a.over_under - b.over_under).slice(0, 8);
  const ouMove = less(now("over_under"), was("over_under"));

  // ── What is uncertain ───────────────────────────────────────────────────────
  const held = obj(checks.held_budget);
  const heldAmount = numOrNull(held.amount);
  const findings = Array.isArray(checks.forecast) ? (checks.forecast as unknown[]).map(obj) : [];
  const completeness = obj(report.completeness);
  const sections = Array.isArray(completeness.sections) ? (completeness.sections as unknown[]).map(obj) : [];
  const forecastMeta = sections.find((s) => s.section === "forecast_lines");
  const forecastLinesHeld = h.source !== "snapshot" && (!forecastMeta || forecastMeta.status === "complete");
  const recoveries = forecastLinesHeld ? unapprovedRecoveries(lines) : null;
  const notApproved = derived.variations ? obj(obj(derived.variations).not_yet_approved) : null;
  const chase = obj(checks.money_to_chase);

  // ── Program ─────────────────────────────────────────────────────────────────
  const program = obj(report.program);
  const dateOf = (v: unknown) => strOrNull(obj(v).date);
  const contractPc = dateOf(program.contract_pc);
  const revisedPc = dateOf(program.revised_contract_pc);
  const eots = derived.eots ? obj(derived.eots) : null;
  const starts = obj(program.starts);

  // ── To sort out ─────────────────────────────────────────────────────────────
  const problems = Array.isArray(completeness.problems) ? (completeness.problems as unknown[]).map(String) : [];
  const toSortOut: CostSummary["to_sort_out"] = [
    ...problems.map((p) => ({ area: "Data", item: p, amount: null })),
    // Biggest money first: the page shows only the top few.
    ...items
      .filter((i) => i.status === "open" && raisedFor(i, h.report_month))
      .sort((x, y) => Math.abs(y.amount ?? 0) - Math.abs(x.amount ?? 0))
      .map((i) => ({ area: i.code || AREA[i.ref.split(":")[0]] || "To confirm", item: i.code && i.question.startsWith(`${i.code}: `) ? i.question.slice(i.code.length + 2) : i.question, amount: i.amount })),
  ];

  const matched = comparison?.filter((r) => r.cause === "match").length ?? 0;

  return {
    project: {
      name: h.project_name ?? `Project ${h.project_id}`,
      number: h.project_number,
      month: h.report_month,
      version: h.version,
      status: h.status,
      captured: sydneyDate(h.captured_at),
      source: h.source === "snapshot" ? `Procore budget snapshot "${h.as_of_snapshot_name ?? "?"}"` : "Procore, live",
      compared_to: h.compare_snapshot_name ? `the "${h.compare_snapshot_name}" budget snapshot` : null,
      compared_label: h.compare_snapshot_name && !comparisonIsLastMonth(h.report_month, h.compare_snapshot_name) ? snapshotInWords(h.compare_snapshot_name) : "Last month",
      pm: strOrNull(who.pm),
      ca: strOrNull(who.ca),
      site_manager: strOrNull(who.site_manager),
      cm: strOrNull(who.cm),
      address: strOrNull(who.address),
    },
    data: { complete: h.complete, problems },
    annex,
    result: [
      { key: "contract_total", label: "Contract sum (incl. approved variations)", now: contract, prev: contractPrev },
      { key: "eac", label: "Forecast final cost", now: eac, prev: eacPrev },
      { key: "gp", label: "Profit / (loss) on approved figures", now: gp, prev: gpPrev, total: true },
      { key: "margin", label: "Margin on approved figures", now: ratioPct(gp, contract), prev: ratioPct(gpPrev, contractPrev), percent: true },
      { key: "pending", label: "Pending client variations", now: pending, prev: pendingPrev },
      { key: "gp_pending", label: "Profit / (loss) including pending variations", now: gpPending, prev: gpPendingPrev },
      { key: "margin_pending", label: "Margin including pending variations", now: ratioPct(gpPending, plus(contract, pending)), prev: ratioPct(gpPendingPrev, plus(contractPrev, pendingPrev)), percent: true },
    ],
    movers,
    overruns,
    movement: { total: ouMove, shown: compared ? r2(movers.reduce((s, m) => s + (m.movement ?? 0), 0)) : null, codes_moved: moved.length },
    risk: {
      pending_variations: pending,
      pending_variations_count: notApproved ? numOrNull(notApproved.total) ?? (Array.isArray(notApproved.rows) ? notApproved.rows.length : null) : null,
      unapproved_recoveries: { known: forecastLinesHeld, total: forecastLinesHeld ? recoveries?.total ?? 0 : null, count: forecastLinesHeld ? recoveries?.count ?? 0 : null },
      contingency_left: contingency,
      held_budget: heldAmount,
      result_without_held: heldAmount === null ? null : less(gpPending, heldAmount),
      checks: findings.slice(0, 6).map((f) => ({ check: String(f.check ?? "").replace(/_/g, " "), code: strOrNull(f.code), amount: numOrNull(f.amount), detail: String(f.detail ?? "") })),
      checks_count: findings.length,
      money_to_chase: (Array.isArray(chase.rows) ? chase.rows : []).map(splitPipe).filter((c) => c.length >= 2).map((c) => ({ what: c[0], amount: Number.isFinite(Number(c[1])) ? Number(c[1]) : null, detail: c.slice(2).join(" | ") })),
    },
    cash: [
      { key: "claimed", label: "Claimed from client incl. retention", now: claimed, prev: claimedPrev },
      { key: "costs", label: "Costs to date", now: jtd, prev: costsPrev },
      { key: "cash", label: "Cash position", now: cashPos, prev: cashPosPrev, total: true },
      { key: "retention", label: "Retention held by client", now: retention, prev: retentionPrev },
      { key: "retention_subs", label: "Retention held from subcontractors", now: numOrNull(cash.retention_held_from_subcontractors), prev: null },
    ],
    cash_as_at: strOrNull(cash.as_at_claim),
    readiness: monthEndReadiness(readinessInput),
    cash_to_come: {
      ...toCome,
      // An estimate: it takes invoices not yet approved as not yet in costs to date.
      cash_if_all_lands: toCome.known && cashPos !== null ? Math.round((cashPos + toCome.draft_claims.amount - toCome.pending_invoices.amount) * 100) / 100 : null,
    },
    program: {
      commencement: strOrNull(starts.contract_start) ?? strOrNull(starts.project_start),
      contract_pc: contractPc,
      revised_pc: revisedPc && revisedPc !== contractPc ? revisedPc : null,
      forecast_pc: dateOf(program.forecast_pc),
      delay_days: numOrNull(program.delay_days),
      approved_eot_days: numOrNull(obj(obj(program.sources).variations_with_time).approved_days),
      open_eots: eots ? (Array.isArray(obj(eots.head_contract).open) ? (obj(eots.head_contract).open as unknown[]).length : 0) : null,
      note: "Dates as Procore holds them. The PM's program wins: confirm before quoting a delay.",
    },
    to_sort_out: toSortOut,
    ca: comparison && comparison.length
      ? {
          rows: comparison.length,
          matched,
          differences: comparison.filter((r) => r.cause !== "match").map((r) => ({ ...r, percent: /\(%\)|margin/i.test(r.figure) && Math.abs(r.ours ?? 0) <= 100 && Math.abs(r.theirs ?? 0) <= 100 })),
        }
      : null,
  };
}
