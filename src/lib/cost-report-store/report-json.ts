// ─── Stored cost report → the report object the file builder lays out ────────
// The Excel and Word builder (skills/fleek-cost-report/scripts/build-pack.mjs)
// takes one report object. This turns a report stored in Supabase into that
// object. Pure: no database and no Procore. Every figure comes from the stored
// capture; the words (groups, reasons, answers) come from the report's saved
// analysis when there is one, and are left for the PM when there is not.

import type { ReportHeader, StoredLine, StoredReport } from "./store";
import { comparisonIsLastMonth, snapshotInWords } from "./store-rules";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const c2 = (n: number) => n.toFixed(2);

/** The Sydney calendar date of a timestamp: a capture at 9am on the 1st is the 1st, not the day before. */
export function sydneyDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayLabel(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "an unknown date";
}

/** True when the line has any figure now or last month. Empty budget lines are left out of the pack, as the live report does. */
export function isActiveStoredLine(l: StoredLine): boolean {
  const now = [l.original_budget, l.approved_budget_changes, l.approved_variations, l.revised_budget, l.pending_variations, l.pending_cost_changes, l.committed, l.direct_costs, l.job_to_date, l.forecast_to_complete, l.forecast_final_cost, l.over_under];
  const prev = [l.prev_revised_budget, l.prev_job_to_date, l.prev_forecast_to_complete, l.prev_forecast_final_cost, l.prev_over_under];
  return [...now, ...prev].some((v) => Math.abs(v ?? 0) >= 0.005);
}

export const COST_CODE_COLUMNS =
  "code | description | original budget | approved budget changes | approved head contract variations | revised budget | pending variations | committed | direct costs | pending cost changes | job to date | forecast to complete | est. cost at completion | over/(under)";
export const COST_CODE_COMPARED = " | prev over/(under) | movement | FTC movement";

/** The cost code table in the builder's format. Codes are made unique (the builder keys its sheets by code). */
export function costCodeTable(lines: StoredLine[], compared: boolean): { columns: string; rows: string[] } {
  const seen = new Map<string, number>();
  const used = new Set<string>();
  const rows = lines.filter(isActiveStoredLine).map((l) => {
    const n = (seen.get(l.code) ?? 0) + 1;
    seen.set(l.code, n);
    let code = n === 1 ? l.code : `${l.code} (${l.status === "removed" ? "removed" : n})`;
    // Two removed lines of one code would both be "(removed)": number the later ones.
    for (let k = 2; used.has(code); k++) code = `${l.code} (${l.status === "removed" ? "removed " : ""}${k})`;
    used.add(code);
    const cells = [
      code,
      // A " | " in a description would split the row.
      (l.description ?? "").replace(/\s*\|\s*/g, " / "),
      c2(l.original_budget),
      c2(l.approved_budget_changes),
      c2(l.approved_variations),
      c2(l.revised_budget),
      c2(l.pending_variations),
      c2(l.committed),
      c2(l.direct_costs),
      c2(l.pending_cost_changes),
      c2(l.job_to_date),
      c2(l.forecast_to_complete),
      c2(l.forecast_final_cost),
      c2(l.over_under),
    ];
    if (compared) {
      const prevOu = l.prev_over_under ?? 0;
      cells.push(c2(prevOu), c2(l.over_under - prevOu), c2(l.forecast_to_complete - (l.prev_forecast_to_complete ?? 0)));
    }
    return cells.join(" | ");
  });
  return { columns: COST_CODE_COLUMNS + (compared ? COST_CODE_COMPARED : ""), rows };
}

/** Recoveries entered as negative forecast lines (e.g. variations counted before they are approved). */
export function unapprovedRecoveries(lines: StoredLine[]): { total: number; count: number; format: string; rows: string[] } | null {
  const found: Array<{ amount: number; row: string }> = [];
  for (const l of lines) {
    for (const raw of l.forecast_lines) {
      const f = obj(raw);
      const amount = num(f.amount);
      if (amount >= 0) continue;
      const when = typeof f.updated_at === "string" ? f.updated_at.slice(0, 10) : "";
      found.push({ amount, row: [l.code, String(Math.round(amount)), String(f.description ?? "(no description)").replace(/\s*\|\s*/g, " / ").replace(/\s+/g, " ").trim(), when].join(" | ") });
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => a.amount - b.amount);
  return { total: Math.round(found.reduce((s, f) => s + f.amount, 0) * 100) / 100, count: found.length, format: "code | amount | description | updated", rows: found.map((f) => f.row) };
}

/**
 * Month on month from the reports stored in Holdpoint: one row per month up to
 * this report's month. `self` is the report being built: its own month's row is
 * always that report, so the trend never quotes a different version's figures.
 */
export function storedTrend(history: ReportHeader[], upToMonth: string, self?: ReportHeader) {
  // One report per earlier month: the final version if there is one, else the latest.
  const byMonth = new Map<string, ReportHeader>();
  for (const h of [...history].sort((a, b) => a.version - b.version)) {
    if (h.report_month > upToMonth) continue;
    const cur = byMonth.get(h.report_month);
    if (!cur || h.status === "final" || cur.status !== "final") byMonth.set(h.report_month, h);
  }
  if (self) byMonth.set(self.report_month, self);
  const rows = [...byMonth.values()].sort((a, b) => a.report_month.localeCompare(b.report_month));
  if (rows.length < 2) return null;
  const r0 = (v: number | null) => (v === null ? "" : String(Math.round(v)));
  const first = rows[0];
  const last = rows[rows.length - 1];
  const move = first.profit_approved !== null && last.profit_approved !== null ? Math.round(last.profit_approved - first.profit_approved) : null;
  return {
    format: "month | budget as at | revised budget | forecast final cost | spent to date | profit on approved figures | profit incl. pending variations | claimed to date",
    rows: rows.map((h) =>
      [h.report_month, h.source === "snapshot" ? `snapshot ${h.as_of_snapshot_name ?? ""}`.trim() : `live ${sydneyDate(h.captured_at)}`, r0(h.revised_budget), r0(h.forecast_final_cost), r0(h.job_to_date), r0(h.profit_approved), r0(h.profit_incl_pending), r0(h.claimed_to_date)].join(" | "),
    ),
    summary:
      move === null
        ? ""
        : `Profit on approved figures has ${move >= 0 ? "risen" : "fallen"} $${Math.abs(move).toLocaleString("en-AU")} over ${rows.length} stored months (${first.report_month} to ${last.report_month}).`,
    note: "From the reports stored in Holdpoint, one row per month. Ex GST.",
  };
}

/** Do the head contracts in Procore add up to the budget's revised contract sum? */
function contractSumCheck(derived: Obj, revisedBudget: number): string | null {
  const contracts = Array.isArray(derived.head_contracts) ? (derived.head_contracts as Obj[]) : null;
  if (!contracts) return null;
  const live = contracts.filter((c) => !/void|terminated/i.test(String(c.status ?? "")));
  if (live.some((c) => numOrNull(c.revised_contract_sum) === null)) return null;
  const total = Math.round(live.reduce((s, c) => s + num(c.revised_contract_sum), 0) * 100) / 100;
  const gap = Math.round((revisedBudget - total) * 100) / 100;
  const money = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-AU")}`;
  return Math.abs(gap) < 1
    ? `Yes: ${live.length} head contract${live.length === 1 ? "" : "s"} total ${money(total)}`
    : `No: head contracts total ${money(total)}, budget ${money(revisedBudget)} (gap ${money(gap)})`;
}

const SECTION_NAMES: Record<string, string> = {
  variations: "client variations register",
  commitments: "commitments register",
  change_events: "change events register",
  eots: "EOT and delay notice register",
  client_claims: "client claims register",
  forecast_lines: "forecast line items",
};

/**
 * What the capture could not read, in words, keyed by the part of the report it
 * leaves unknown. The builder prints "Not known" for these instead of "None" or
 * nil, and raises each on the To confirm sheet.
 */
export function notKnown(report: StoredReport): Record<string, string> {
  const derived = obj(report.derived);
  const sections = Array.isArray(obj(report.completeness).sections) ? (obj(report.completeness).sections as Obj[]) : [];
  const meta = (name: string) => sections.find((m) => m.section === name) ?? null;
  const why = (name: string) => {
    const m = meta(name);
    const what = SECTION_NAMES[name] ?? name;
    if (m?.status === "failed") return `the ${what} could not be read from Procore when this report was captured${m.error ? ` (${String(m.error)})` : ""}. Capture the month again.`;
    return `the ${what} was not read in full when this report was captured${m?.note ? ` (${String(m.note)})` : ""}. Capture the month again.`;
  };
  const out: Record<string, string> = {};
  if (!derived.variations) out.variations = why("variations");
  if (!derived.commitments) out.commitments = why("commitments");
  if (!derived.change_events) out.change_events = why("change_events");
  if (!derived.eots) out.eots = why("eots");
  const forecast = meta("forecast_lines");
  if (report.header.source === "snapshot" || forecast?.status === "not_applicable") {
    out.unapproved_recoveries = "Procore keeps forecast line items for the live budget only, so they are not held for a report taken from a budget snapshot.";
  } else if (forecast && forecast.status !== "complete") {
    out.unapproved_recoveries = why("forecast_lines");
  }
  // Money to chase is worked out from several registers: say which parts could not be checked.
  const unchecked: string[] = [];
  if (!derived.change_events) unchecked.push("change events with cost but no client revenue");
  if (!derived.variations) unchecked.push("client variations not approved after 30 days");
  if (numOrNull(obj(derived.cash_position).claimed_from_client_incl_retention) === null) unchecked.push("work done but not yet claimed (claimed to date is not known)");
  if (unchecked.length) out.money_to_chase = `This list may be incomplete. Not checked: ${unchecked.join("; ")}.`;
  return out;
}

export interface ReportObjectInput {
  report: StoredReport;
  lines: StoredLine[];
  /** Every stored report of the project (any month), for the trend sheet. */
  history: ReportHeader[];
}

/** The report object for build-pack.mjs. Field names are fixed by the builder (see the skill's references/output-files.md). */
export function toReportObject({ report, lines, history }: ReportObjectInput): Obj {
  const h = report.header;
  const totals = obj(report.totals);
  const cur = obj(obj(totals.current).figures);
  const prevTotals = totals.previous ? obj(obj(totals.previous).figures) : null;
  const derived = obj(report.derived);
  const checks = obj(derived.checks);
  const analysis = obj(report.analysis);
  const compared = prevTotals !== null;
  const captured = sydneyDate(h.captured_at);
  const completeness = obj(report.completeness);
  const problems = Array.isArray(completeness.problems) ? (completeness.problems as unknown[]).map(String) : [];
  const unknown = notKnown(report);
  const profit = obj(totals.profit);

  const pair = (key: string) => ({ current: num(cur[key]), ...(prevTotals ? { previous: num(prevTotals[key]) } : {}) });
  const held = obj(checks.held_budget);
  const findings = Array.isArray(checks.forecast) ? (checks.forecast as Obj[]) : [];
  const commitments = derived.commitments ? obj(derived.commitments) : null;
  const changeEvents = derived.change_events ? obj(derived.change_events) : null;
  const eots = derived.eots ? obj(derived.eots) : null;
  const program = obj(report.program);
  const starts = obj(program.starts);
  const pcOf = (v: unknown) => (v ? ((obj(v).date as string | undefined) ?? null) : null);
  const trend = storedTrend(history, h.report_month, h);

  const name = h.project_name ?? `Project ${h.project_id}`;
  const analysisProject = obj(analysis.project);

  return {
    project: {
      name,
      number: h.project_number,
      // "007 - 181 Blair Street, North Bondi" → "181 Blair Street": short enough for a file name.
      short_name: (analysisProject.short_name as string | undefined) ?? name.replace(/^\s*\d+\s*-\s*/, "").split(",")[0].trim(),
      address: analysisProject.address ?? null,
      pm: analysisProject.pm ?? null,
      ca: analysisProject.ca ?? null,
      site_manager: analysisProject.site_manager ?? null,
      cm: analysisProject.cm ?? null,
    },
    month: h.report_month,
    prepared: captured,
    prepared_by: `Holdpoint${h.captured_by ? ` (captured by ${h.captured_by})` : ""}`,
    basis:
      (h.source === "snapshot"
        ? `Budget figures from the Procore budget snapshot "${h.as_of_snapshot_name ?? "?"}"; registers (claims, variations, commitments) as Procore held them on ${dayLabel(captured)}. Ex GST.`
        : `All figures from Procore, live on ${dayLabel(captured)}. Ex GST.`) +
      (h.complete ? "" : ` NOT COMPLETE: ${problems.length || "some"} problem${problems.length === 1 ? "" : "s"} found when the figures were read from Procore. See the To confirm sheet before relying on this report.`),
    compared_to: h.compare_snapshot_name ? `the "${h.compare_snapshot_name}" budget snapshot` : null,
    // Where the snapshot compared with is not last month's (a job with no monthly snapshots), the
    // files head the comparison columns with its name: "Last month" would be wrong.
    ...(h.compare_snapshot_name && !comparisonIsLastMonth(h.report_month, h.compare_snapshot_name) ? { compared_label: snapshotInWords(h.compare_snapshot_name) } : {}),

    headline: {
      original_contract_sum: num(cur.original_budget),
      approved_variations: num(cur.approved_variations),
      revised_contract_sum: num(cur.revised_budget),
      pending_variations: num(cur.pending_variations),
      forecast_cost_at_completion: num(cur.estimated_cost_at_completion),
      forecast_to_complete: num(cur.forecast_to_complete),
      // The builder's name for Procore's projected over/(under). Its cost code sheet must add up to this.
      forecast_profit_loss: num(cur.over_under),
      ...(prevTotals
        ? {
            previous: {
              revised_contract_sum: num(prevTotals.revised_budget),
              forecast_cost_at_completion: num(prevTotals.estimated_cost_at_completion),
              forecast_profit_loss: num(prevTotals.over_under),
            },
          }
        : {}),
    },
    budget_totals: {
      "Original budget": pair("original_budget"),
      "Approved budget changes": pair("approved_budget_changes"),
      "Approved Head Contract Variations": pair("approved_variations"),
      "Pending VARs": pair("pending_variations"),
    },
    cost_codes: costCodeTable(lines, compared),
    ...(Array.isArray(held.codes) && held.codes.length ? { held_budget: { codes: held.codes, under_budget: num(held.amount), ...(numOrNull(held.previous) !== null ? { previous: num(held.previous) } : {}) } } : {}),
    forecast_checks: {
      format: "check | code | amount | detail",
      rows: findings.map((f) => [String(f.check ?? ""), String(f.code ?? ""), String(Math.round(num(f.amount))), String(f.detail ?? "").replace(/\s*\|\s*/g, " / ")].join(" | ")),
    },
    ...(checks.money_to_chase ? { money_to_chase: checks.money_to_chase } : {}),
    // The reading of Procore itself: every register to its last row, and the cost codes against Procore's own totals.
    data_check: { complete: h.complete, problems },
    not_known: unknown,
    ...(typeof profit.note === "string" && profit.procore_basis && profit.procore_basis !== "includes_pending_variations" && profit.procore_basis !== "no_pending_variations" ? { over_under_note: profit.note } : {}),
    cash_position: obj(derived.cash_position),
    ...(derived.claims ? { client_claims: derived.claims } : {}),
    ...(derived.variations ? { variations: obj(derived.variations).not_yet_approved } : {}),
    ...(commitments ? { commitments_not_executed: commitments.not_executed, commitments_summary: { revised_value: num(commitments.revised_value), count: num(commitments.count) } } : {}),
    ...(changeEvents ? { change_events_no_revenue: { ...obj(changeEvents.cost_without_revenue), format: changeEvents.format } } : {}),
    ...(eots ? { eots: { format: eots.format, rows: obj(eots.head_contract).open ?? [] } } : {}),
    unapproved_recoveries: unapprovedRecoveries(lines),
    ...(trend ? { trend: { trend } } : {}),

    contract_sum_check: (analysis.contract_sum_check as string | undefined) ?? contractSumCheck(derived, num(cur.revised_budget)) ?? undefined,
    program: {
      commencement: (starts.contract_start as string | null | undefined) ?? (starts.project_start as string | null | undefined) ?? null,
      contract_pc: pcOf(program.contract_pc),
      // Approved extensions of time move the date for PC: delay is measured from this date where there is one.
      revised_contract_pc: pcOf(program.revised_contract_pc) !== pcOf(program.contract_pc) ? pcOf(program.revised_contract_pc) : null,
      forecast_pc: pcOf(program.forecast_pc),
      source: [program.contract_pc ? `Contract PC: ${obj(program.contract_pc).source}` : "Contract PC: not in Procore", ...(program.revised_contract_pc && pcOf(program.revised_contract_pc) !== pcOf(program.contract_pc) ? [`Revised PC: ${obj(program.revised_contract_pc).source}`] : []), program.forecast_pc ? `Forecast PC: ${obj(program.forecast_pc).source}` : "Forecast PC: not in Procore"].join(". ") + ".",
    },

    // The words. Saved with the report by the analysis step; until then the builder leaves them for the PM.
    groups: Array.isArray(analysis.groups) ? analysis.groups : [],
    reasons: obj(analysis.reasons),
    confirm: Array.isArray(analysis.confirm) ? analysis.confirm : [],
    answers: obj(analysis.answers),
    annex: obj(analysis.annex),
  };
}
