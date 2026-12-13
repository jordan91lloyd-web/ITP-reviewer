// ─── Project financials: monthly cost report ─────────────────────────────────
//   get_cost_report       — everything a month-end cost report needs for one
//                           project, live (or as at a snapshot) compared with a
//                           previous monthly budget snapshot.
//   get_cost_code_detail  — drill-down into one cost code: forecast line items
//                           and notes, direct costs, change-event lines.
// Read-only. Nothing financial is writable through the MCP server.
//
// Procore quirks handled here (verified on Bondi, Dec 2026):
//   • budget_views/{id}/detail_rows and budget_view_snapshots/{id}/detail_rows
//     ignore `page` and return every row on every page — fetch ONE page with
//     per_page=1000 and de-duplicate by budget_row_id.
//   • Detail rows carry the view's columns as named keys ("Revised budget",
//     "Estimated Cost at Completion", …), in snapshots too. Forecast to complete
//     is budget_forecast.amount. Snapshot summary_rows do NOT tie to the
//     snapshot's totals, so totals are summed from detail rows.
//   • A project usually has several snapshots per month (Rev 1, Forecast,
//     Cashflow…). The snapshot compared against is always reported, with the
//     alternatives, so the user can pick another.

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { describeError, ProcoreApiError, ToolError } from "../core/errors";
import { capList } from "../core/result";
import { daysOverdue } from "./work";
import { norm, plainText } from "./shared";
import { buildMoneyToChase, forecastChecks, heldBudget, recoveryMentions } from "./cost-checks";

// ─── Types ───────────────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

export interface BudgetLine {
  /** Stable key across live and snapshots (budget_row_id / wbs_code_id). */
  key: string;
  /** Budget code as shown in Procore, e.g. "1-42.OC". */
  code: string;
  description: string;
  cost_code_id: number | null;
  budget_line_item_id: number | null;
  budgeted: boolean;
  unbudgeted_reason: string | null;
  /** Every numeric budget-view column, by its Procore column name. */
  columns: Record<string, number>;
  ftc: number;
  forecast_notes: string | null;
  forecast_strategy: string | null;
}

/** Standard roles, resolved from the view's column names (views can rename columns). */
export interface LineFigures {
  original_budget: number;
  approved_budget_changes: number;
  approved_variations: number;
  revised_budget: number;
  pending_variations: number;
  pending_cost_changes: number;
  committed: number;
  direct_costs: number;
  job_to_date: number;
  forecast_to_complete: number;
  estimated_cost_at_completion: number;
  over_under: number;
}

const ROLE_PATTERNS: Array<[keyof LineFigures, RegExp]> = [
  ["approved_budget_changes", /^approved budget change/i],
  ["approved_variations", /^approved.*(head contract|prime|owner|client|variation|change order)/i],
  ["revised_budget", /^revised budget$/i],
  ["pending_variations", /^pending.*(var|head contract|prime|owner|client|budget change)/i],
  ["pending_cost_changes", /^pending cost change/i],
  ["committed", /^committed cost/i],
  ["direct_costs", /^direct cost/i],
  ["job_to_date", /job to date/i],
  ["estimated_cost_at_completion", /estimated cost at completion|^eac$/i],
  ["over_under", /over.*under|under.*over/i],
];

const NON_COLUMN_KEYS = new Set(["quantity", "unit_cost"]);

// ─── Pure helpers (unit-tested) ──────────────────────────────────────────────

export function num(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v !== "string" || !v.trim()) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Turns raw detail rows (live or snapshot) into de-duplicated budget lines. */
export function toBudgetLines(rows: Row[]): BudgetLine[] {
  const seen = new Map<string, BudgetLine>();
  for (const r of rows) {
    const key = String(r.budget_row_id ?? r.wbs_code_id ?? r.id ?? "");
    if (!key || seen.has(key)) continue;
    const columns: Record<string, number> = {};
    if (r.original_budget_amount !== undefined) columns["Original budget"] = num(r.original_budget_amount);
    for (const [k, v] of Object.entries(r)) {
      if (k === "original_budget_amount" || k.startsWith("column_") || NON_COLUMN_KEYS.has(k) || /(^|_)id$/.test(k) || /origin/.test(k)) continue;
      // Named view columns have spaces / capitals; API fields are snake_case.
      if (!/[A-Z ]/.test(k)) continue;
      if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) columns[k] = num(v);
      else if (typeof v === "number") columns[k] = v;
    }
    const flat: string = r.wbs_code?.flat_code || "";
    const category = r.category && r.category !== "None" ? r.category : "";
    const ccName = typeof r.cost_code === "string" && r.cost_code !== "None" ? r.cost_code : "";
    const code = flat || (ccName ? ccName.split(" - ")[0] : "") || "Uncoded";
    const description =
      r.wbs_code?.description ||
      [ccName.split(" - ").slice(1).join(" - "), category].filter(Boolean).join(".") ||
      (r.unbudgeted_reason ? `Unbudgeted: ${r.unbudgeted_reason}` : "Uncoded");
    seen.set(key, {
      key,
      code,
      description,
      cost_code_id: r.cost_code_id ? Number(r.cost_code_id) : null,
      budget_line_item_id: r.id ? Number(r.id) : null,
      budgeted: r.budgeted !== false,
      unbudgeted_reason: r.unbudgeted_reason ?? null,
      columns,
      ftc: num(r.budget_forecast?.amount),
      forecast_notes: r.budget_forecast?.notes?.trim() || null,
      forecast_strategy: r.budget_forecast?.calculation_strategy ?? null,
    });
  }
  return [...seen.values()];
}

/** Resolves standard figures from a column map using the view's column names. */
export function figures(columns: Record<string, number>, ftc: number): LineFigures {
  const out: LineFigures = {
    original_budget: columns["Original budget"] ?? 0,
    approved_budget_changes: 0,
    approved_variations: 0,
    revised_budget: 0,
    pending_variations: 0,
    pending_cost_changes: 0,
    committed: 0,
    direct_costs: 0,
    job_to_date: 0,
    forecast_to_complete: ftc,
    estimated_cost_at_completion: 0,
    over_under: 0,
  };
  for (const [name, value] of Object.entries(columns)) {
    for (const [role, re] of ROLE_PATTERNS) {
      if (re.test(name.trim())) {
        out[role] = value;
        break;
      }
    }
  }
  return out;
}

export function sumColumns(lines: BudgetLine[]): { columns: Record<string, number>; ftc: number } {
  const columns: Record<string, number> = {};
  let ftc = 0;
  for (const l of lines) {
    for (const [k, v] of Object.entries(l.columns)) columns[k] = (columns[k] ?? 0) + v;
    ftc += l.ftc;
  }
  for (const k of Object.keys(columns)) columns[k] = round2(columns[k]);
  return { columns, ftc: round2(ftc) };
}

export interface SnapshotRef {
  id: number;
  name: string;
  created_at: string;
  budget_view_id: number | null;
  approval_status?: string | null;
}

/**
 * Picks the snapshot to compare against. `wanted` may be a snapshot id or a
 * name fragment ("Sept 2026", "October"). Among several name matches, an
 * approved one wins, then the most recent. With no `wanted`, the most recent
 * snapshot created before `before` (or overall) is used.
 */
export function pickSnapshot(snaps: SnapshotRef[], wanted?: string | null, before?: string | null): SnapshotRef | null {
  const sorted = [...snaps].sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (wanted && wanted.trim()) {
    const w = wanted.trim();
    if (/^\d+$/.test(w)) return sorted.find((s) => String(s.id) === w) ?? null;
    const needle = norm(w);
    const matches = sorted.filter((s) => norm(s.name).includes(needle));
    if (!matches.length) return null;
    return matches.find((s) => s.approval_status === "approved") ?? matches[0];
  }
  const pool = before ? sorted.filter((s) => s.created_at < before) : sorted;
  return pool[0] ?? null;
}

export interface LineComparison {
  code: string;
  description: string;
  current: LineFigures;
  previous: LineFigures | null;
  movement: { over_under: number; estimated_cost_at_completion: number; forecast_to_complete: number; revised_budget: number } | null;
}

export function compareLines(current: BudgetLine[], previous: BudgetLine[] | null): LineComparison[] {
  const prevByKey = new Map((previous ?? []).map((l) => [l.key, l]));
  const prevByCode = new Map((previous ?? []).map((l) => [l.code, l]));
  const out: LineComparison[] = [];
  const used = new Set<string>();
  for (const l of current) {
    const p = prevByKey.get(l.key) ?? prevByCode.get(l.code) ?? null;
    if (p) used.add(p.key);
    out.push(buildComparison(l, p, previous !== null));
  }
  // Lines that existed last time but are gone now (recoded / deleted).
  for (const p of previous ?? []) {
    if (used.has(p.key)) continue;
    const zero: BudgetLine = { ...p, columns: {}, ftc: 0, forecast_notes: null };
    out.push(buildComparison(zero, p, true));
  }
  return out;
}

function buildComparison(l: BudgetLine, p: BudgetLine | null, hasPrevious: boolean): LineComparison {
  const cur = figures(l.columns, l.ftc);
  const prev = p ? figures(p.columns, p.ftc) : hasPrevious ? figures({}, 0) : null;
  return {
    code: l.code,
    description: l.description,
    current: cur,
    previous: prev,
    movement: prev
      ? {
          over_under: round2(cur.over_under - prev.over_under),
          estimated_cost_at_completion: round2(cur.estimated_cost_at_completion - prev.estimated_cost_at_completion),
          forecast_to_complete: round2(cur.forecast_to_complete - prev.forecast_to_complete),
          revised_budget: round2(cur.revised_budget - prev.revised_budget),
        }
      : null,
  };
}

export function isActiveLine(c: LineComparison): boolean {
  const vals = [c.current, c.previous].filter(Boolean) as LineFigures[];
  return vals.some((f) => Object.values(f).some((v) => Math.abs(v) >= 0.005));
}

export function pct(part: number, whole: number): number | null {
  if (!whole) return null;
  return Math.round((part / whole) * 10000) / 100;
}

/** Whole dollars, no separators — compact and still machine-readable. */
const d = (n: number) => String(Math.round(n));

export const TABLE_COLUMNS = "code | description | revised budget | committed | direct costs | job to date | forecast to complete | est. cost at completion | over/(under)";
export const TABLE_COLUMNS_COMPARED = `${TABLE_COLUMNS} | prev over/(under) | movement | FTC movement`;

/** One pipe-delimited line per cost code: keeps big tables small in the JSON result. */
export function tableRow(c: LineComparison): string {
  const f = c.current;
  const cells = [c.code, c.description, d(f.revised_budget), d(f.committed), d(f.direct_costs), d(f.job_to_date), d(f.forecast_to_complete), d(f.estimated_cost_at_completion), d(f.over_under)];
  if (c.previous && c.movement) cells.push(d(c.previous.over_under), d(c.movement.over_under), d(c.movement.forecast_to_complete));
  return cells.join(" | ");
}

/** Every budget column to the cent, for building spreadsheets (the "full" cost-code table). */
export const FULL_TABLE_COLUMNS =
  "code | description | original budget | approved budget changes | approved head contract variations | revised budget | pending variations | committed | direct costs | pending cost changes | job to date | forecast to complete | est. cost at completion | over/(under)";
export const FULL_TABLE_COLUMNS_COMPARED = `${FULL_TABLE_COLUMNS} | prev over/(under) | movement | FTC movement`;

export function fullTableRow(c: LineComparison): string {
  const f = c.current;
  const v = (n: number) => String(round2(n));
  const cells = [
    c.code, c.description, v(f.original_budget), v(f.approved_budget_changes), v(f.approved_variations), v(f.revised_budget),
    v(f.pending_variations), v(f.committed), v(f.direct_costs), v(f.pending_cost_changes), v(f.job_to_date),
    v(f.forecast_to_complete), v(f.estimated_cost_at_completion), v(f.over_under),
  ];
  if (c.previous && c.movement) cells.push(v(c.previous.over_under), v(c.movement.over_under), v(c.movement.forecast_to_complete));
  return cells.join(" | ");
}

export function table(rows: LineComparison[], compared: boolean, full = false) {
  if (full) return { columns: compared ? FULL_TABLE_COLUMNS_COMPARED : FULL_TABLE_COLUMNS, rows: rows.map(fullTableRow) };
  return { columns: compared ? TABLE_COLUMNS_COMPARED : TABLE_COLUMNS, rows: rows.map(tableRow) };
}

/** "26500 | WZ extension 8 wks @ $3,308/wk (2026-11-16)" */
export function forecastLine(i: Row): string {
  const qty = num(i.quantity);
  const unit = qty !== 1 || (i.uom && i.uom !== "ls") ? ` [${qty} ${i.uom ?? ""} @ ${num(i.unit_cost)}]` : "";
  const when = typeof i.updated_at === "string" ? ` (${i.updated_at.slice(0, 10)})` : "";
  return `${d(num(i.amount))} | ${plainText(i.description, 110) ?? "(no description)"}${unit}${when}`;
}

// ─── Procore fetchers ────────────────────────────────────────────────────────

export interface BudgetView { id: number; name: string; role?: string | null }

export async function resolveBudgetView(ctx: ToolContext, projectId: number, wanted?: string): Promise<{ view: BudgetView; all: BudgetView[] }> {
  const procore = await ctx.procore();
  const views = await procore.get<BudgetView[]>("/rest/v1.0/budget_views", { query: { project_id: projectId, per_page: 100 } }).catch((err) => {
    if (err instanceof ProcoreApiError && err.status === 403) {
      throw new ToolError(
        "This Procore account cannot see the Budget on this project.",
        "Financial tools need at least Read Only access to the project's Budget tool (and Prime Contracts / Commitments for those sections). Ask a Procore admin to grant it, then retry.",
      );
    }
    throw err;
  });
  if (!Array.isArray(views) || !views.length) {
    throw new ToolError("This project has no budget views.", "The Budget tool may not be set up on this project, or this account cannot see it.");
  }
  let view: BudgetView | undefined;
  if (wanted) {
    view = views.find((v) => String(v.id) === wanted) ?? views.find((v) => norm(v.name).includes(norm(wanted)));
    if (!view) throw new ToolError(`No budget view matches "${wanted}".`, `Views on this project: ${views.map((v) => v.name).join(", ")}`);
  } else {
    view =
      views.find((v) => /standard/i.test(v.name) && v.role === "budgeting") ??
      views.find((v) => v.role === "budgeting") ??
      views[0];
  }
  return { view, all: views };
}

/** One page, per_page 1000, de-duplicated — see the quirk note at the top. */
export async function fetchBudgetRows(ctx: ToolContext, path: string, projectId: number, extra: Record<string, string | number | Array<string | number>> = {}) {
  const procore = await ctx.procore();
  const body = await procore.get<unknown>(path, { query: { project_id: projectId, per_page: 1000, page: 1, budget_row_type: "all", ...extra } });
  const rows = (Array.isArray(body) ? body : ((body as { data?: unknown[] })?.data ?? [])) as Row[];
  return { lines: toBudgetLines(rows), possiblyTruncated: rows.length >= 1000 };
}

export async function listSnapshots(ctx: ToolContext, projectId: number, viewId: number): Promise<SnapshotRef[]> {
  const procore = await ctx.procore();
  const { items } = await procore.getAllPages<Row>("/rest/v1.0/budget_view_snapshots", { query: { project_id: projectId }, maxPages: 5 });
  const unique = new Map<number, SnapshotRef>();
  for (const s of items) {
    if (unique.has(s.id)) continue;
    unique.set(s.id, { id: s.id, name: String(s.name ?? "").trim(), created_at: s.created_at ?? "", budget_view_id: s.budget_view?.id ?? null });
  }
  const forView = [...unique.values()].filter((s) => s.budget_view_id === null || s.budget_view_id === viewId);
  // Approval status lives on the v2 "project status snapshot" for the same id. Best effort.
  try {
    const { items: v2 } = await procore.getAllPages<Row>(
      `/rest/v2.0/companies/{company_id}/projects/${projectId}/budget_views/${viewId}/project_status_snapshots`,
      { maxPages: 3 },
    );
    const status = new Map(v2.map((s) => [String(s.id), (s.approval_status as string | null) ?? null]));
    for (const s of forView) s.approval_status = status.get(String(s.id)) ?? null;
  } catch {
    // older projects / permissions — approval status is optional
  }
  return forView;
}

export async function fetchForecastLineItems(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  const { items, mayHaveMore } = await procore.getAllPages<Row>(`/rest/v1.0/projects/${projectId}/manual_forecast_line_items`, { maxPages: 10 });
  const unique = new Map<number, Row>();
  for (const i of items) if (!unique.has(i.id)) unique.set(i.id, i);
  return { items: [...unique.values()], mayHaveMore };
}

function shortItem(i: Row) {
  return {
    description: plainText(i.description, 160),
    amount: round2(num(i.amount)),
    ...(num(i.quantity) !== 1 || (i.uom && i.uom !== "ls") ? { qty: num(i.quantity), unit_cost: num(i.unit_cost), uom: i.uom ?? null } : {}),
    updated: typeof i.updated_at === "string" ? i.updated_at.slice(0, 10) : null,
  };
}

/** Runs a section; on failure returns an error entry instead of failing the whole report. */
async function section<T>(name: string, errors: Array<{ section: string; error: string }>, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    errors.push({ section: name, error: describeError(err) });
    return null;
  }
}

// ─── Sections ────────────────────────────────────────────────────────────────

async function headContractSection(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  const { items: contracts } = await procore.getAllPages<Row>(`/rest/v2.0/companies/{company_id}/projects/${projectId}/prime_contracts`, { maxPages: 2 });
  const out = [];
  for (const c of contracts.slice(0, 5)) {
    const summary = await procore
      .get<{ data?: Row }>(`/rest/v2.0/companies/{company_id}/projects/${projectId}/prime_contracts/${c.id}/summary`)
      .then((r) => r?.data ?? null)
      .catch(() => null);
    const original = num(c.grand_total);
    const approved = num(summary?.approved_change_total);
    out.push({
      id: c.id,
      number: c.number ?? null,
      title: c.title ?? null,
      status: c.status ?? null,
      executed: c.executed ?? null,
      original_contract_sum: round2(original),
      approved_variations: round2(approved),
      revised_contract_sum: round2(original + approved),
      pending_variations: round2(num(summary?.pending_revised_change_total)),
      draft_variations: round2(num(summary?.draft_change_total)),
      claimed_to_date: summary ? round2(num(summary.total_invoices_amount)) : null,
      paid_to_date: summary ? round2(num(summary.total_payments_amount)) : null,
    });
  }
  return out;
}

async function clientClaimsSection(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  const { items } = await procore.getAllPages<Row>("/rest/v1.0/payment_applications", { query: { project_id: projectId }, maxPages: 5 });
  const apps = [...new Map(items.map((a) => [a.id, a])).values()].sort((a, b) => num(a.number) - num(b.number));
  const latest = [...apps].reverse().find((a) => a.status !== "draft") ?? apps[apps.length - 1] ?? null;
  const g = latest?.g702 ?? {};
  return {
    claims: apps.length,
    latest_claim: latest
      ? {
          number: latest.number,
          invoice_number: latest.invoice_number ?? null,
          period: `${latest.period_start ?? "?"} to ${latest.period_end ?? "?"}`,
          billing_date: latest.billing_date ?? null,
          status: latest.status ?? null,
          payment_status: latest.payment_status ?? null,
          percent_complete: num(latest.percent_complete),
          this_period: round2(num(latest.total_amount_accrued_this_period)),
        }
      : null,
    contract_sum_to_date: round2(num(g.contract_sum_to_date)),
    claimed_to_date_incl_retention: round2(num(g.total_completed_and_stored_to_date)),
    retention_held_by_client: round2(num(g.total_retainage)),
    earned_less_retention: round2(num(g.total_earned_less_retainage)),
    balance_to_finish_incl_retention: round2(num(g.balance_to_finish_including_retainage)),
    paid_to_date: round2(apps.reduce((s, a) => s + num(a.total_amount_paid), 0)),
    draft_or_under_review: apps.filter((a) => a.status && a.status !== "approved").map((a) => ({ number: a.number, status: a.status, this_period: round2(num(a.total_amount_accrued_this_period)) })),
  };
}

const CO_CLOSED = /approved|void|not_proceeding|no_charge|rejected|terminated/i;

async function variationsSection(ctx: ToolContext, projectId: number, limit: number) {
  const procore = await ctx.procore();
  const { items } = await procore.getAllPages<Row>(`/rest/v1.0/projects/${projectId}/prime_change_orders`, { maxPages: 5 });
  const cos = [...new Map(items.map((c) => [c.id, c])).values()];
  const byStatus: Record<string, { count: number; total: number }> = {};
  for (const c of cos) {
    const s = c.status ?? "unknown";
    byStatus[s] ??= { count: 0, total: 0 };
    byStatus[s].count++;
    byStatus[s].total = round2(byStatus[s].total + num(c.grand_total));
  }
  const open = cos
    .filter((c) => !CO_CLOSED.test(c.status ?? ""))
    .map((c) => ({
      number: c.number ?? null,
      title: c.title ?? null,
      status: c.status ?? null,
      amount: round2(num(c.grand_total)),
      created: (c.created_at ?? "").slice(0, 10) || null,
      age_days: daysOverdue(c.created_at ?? null),
      due_date: c.due_date ?? null,
    }))
    .sort((a, b) => (b.age_days ?? 0) - (a.age_days ?? 0));
  const list = capList(open, limit);
  return {
    by_status: byStatus,
    not_yet_approved: {
      total: list.total,
      value: round2(open.reduce((s2, v) => s2 + v.amount, 0)),
      over_30_days: open.filter((v) => (v.age_days ?? 0) > 30).length,
      over_30_days_value: round2(open.filter((v) => (v.age_days ?? 0) > 30).reduce((s2, v) => s2 + v.amount, 0)),
      format: "number | title | status | amount | created | age days",
      rows: list.items.map((v) => [v.number, v.title, v.status, d(v.amount), v.created, v.age_days].join(" | ")),
    },
  };
}

async function changeEventsSection(ctx: ToolContext, projectId: number, limit: number) {
  const procore = await ctx.procore();
  const { items, mayHaveMore } = await procore.getAllPages<Row>("/rest/v1.1/change_events", { query: { project_id: projectId }, maxPages: 5 });
  const events = [...new Map(items.map((e) => [e.id, e])).values()].filter((e) => !e.deleted_at);
  const byStatus: Record<string, number> = {};
  for (const e of events) byStatus[e.status?.name ?? "unknown"] = (byStatus[e.status?.name ?? "unknown"] ?? 0) + 1;
  const open = events
    .filter((e) => !/closed|void/i.test(e.status?.name ?? ""))
    .map((e) => {
      const lines = (e.change_items ?? []) as Row[];
      return {
        number: e.number ?? null,
        title: e.title ?? null,
        status: e.status?.name ?? null,
        type: e.change_type?.name ?? null,
        cost: round2(lines.reduce((sum, l) => sum + num(l.latest_cost_values?.amount), 0)),
        revenue: round2(lines.reduce((sum, l) => sum + num(l.latest_revenue_values?.amount), 0)),
        created: (e.created_at ?? "").slice(0, 10) || null,
        age_days: daysOverdue(e.created_at ?? null),
      };
    });
  const row = (e: (typeof open)[number]) => [e.number, e.title, e.status, e.type, d(e.cost), d(e.revenue), e.created].join(" | ");
  // Cost with no client revenue against it: either a recovery not yet claimed, or a cost Fleek is wearing.
  const costNoRevenue = open.filter((e) => e.cost > 0.5 && Math.abs(e.revenue) < 0.5).sort((a, b) => b.cost - a.cost);
  const recent = open.filter((e) => (e.age_days ?? 1e9) <= 45).sort((a, b) => (a.age_days ?? 0) - (b.age_days ?? 0));
  return {
    by_status: byStatus,
    open_count: open.length,
    note: "Change events are often used for allowances and budget moves, so open counts and totals are not exposure on their own. 'cost_without_revenue' is the useful list: costs with no client revenue against them yet.",
    format: "number | title | status | type | cost | revenue | created",
    cost_without_revenue: { count: costNoRevenue.length, total: round2(costNoRevenue.reduce((sum, e) => sum + e.cost, 0)), rows: costNoRevenue.slice(0, Math.min(limit, 10)).map(row) },
    recent_45_days: { count: recent.length, rows: recent.slice(0, Math.min(limit, 10)).map(row) },
    ...(mayHaveMore ? { truncated_note: "More than 500 change events; figures cover the first 500." } : {}),
  };
}

async function commitmentsSection(ctx: ToolContext, projectId: number, limit: number) {
  const procore = await ctx.procore();
  const { items } = await procore.getAllPages<Row>(`/rest/v2.0/companies/{company_id}/projects/${projectId}/commitment_contracts`, {
    query: { view: "extended" },
    maxPages: 5,
  });
  const all = [...new Map(items.map((c) => [c.id, c])).values()];
  const live = all.filter((c) => !/void|terminated/i.test(c.status ?? ""));
  const t = live.reduce(
    (acc, c) => ({
      original: acc.original + num(c.grand_total),
      approved: acc.approved + num(c.approved_change_orders_amount),
      revised: acc.revised + num(c.revised_contract_amount ?? num(c.grand_total) + num(c.approved_change_orders_amount)),
    }),
    { original: 0, approved: 0, revised: 0 },
  );
  const byStatus: Record<string, number> = {};
  for (const c of all) byStatus[c.status ?? "unknown"] = (byStatus[c.status ?? "unknown"] ?? 0) + 1;
  const unsigned = live
    .filter((c) => c.executed === false)
    .map((c) => ({ number: c.number ?? null, title: c.title ?? null, vendor: c.vendor?.name ?? null, status: c.status ?? null, revised_value: round2(num(c.revised_contract_amount ?? c.grand_total)) }))
    .sort((a, b) => b.revised_value - a.revised_value);
  const biggestVariations = live
    .map((c) => ({ number: c.number ?? null, title: c.title ?? null, vendor: c.vendor?.name ?? null, original: round2(num(c.grand_total)), approved_variations: round2(num(c.approved_change_orders_amount)), revised: round2(num(c.revised_contract_amount ?? c.grand_total)) }))
    .filter((c) => c.approved_variations !== 0)
    .sort((a, b) => Math.abs(b.approved_variations) - Math.abs(a.approved_variations));
  return {
    count: live.length,
    by_status: byStatus,
    original_value: round2(t.original),
    approved_variations: round2(t.approved),
    revised_value: round2(t.revised),
    not_executed: {
      total: unsigned.length,
      format: "number | title | vendor | status | revised value",
      rows: unsigned.slice(0, limit).map((c) => [c.number, c.title, c.vendor, c.status, d(c.revised_value)].join(" | ")),
    },
    largest_variations: {
      format: "number | title | vendor | original | approved variations | revised",
      rows: biggestVariations.slice(0, limit).map((c) => [c.number, c.title, c.vendor, d(c.original), d(c.approved_variations), d(c.revised)].join(" | ")),
    },
  };
}

async function subInvoicesSection(ctx: ToolContext, projectId: number, limit: number) {
  const procore = await ctx.procore();
  const { items, mayHaveMore } = await procore.getAllPages<Row>("/rest/v1.1/requisitions", { query: { project_id: projectId }, maxPages: 10 });
  const reqs = [...new Map(items.map((r) => [r.id, r])).values()];
  const byStatus: Record<string, { count: number; claimed: number }> = {};
  for (const r of reqs) {
    const s = r.status ?? "unknown";
    byStatus[s] ??= { count: 0, claimed: 0 };
    byStatus[s].count++;
    byStatus[s].claimed = round2(byStatus[s].claimed + num(r.total_claimed_amount));
  }
  const pending = reqs
    .filter((r) => /under_review|revise_and_resubmit|pending|draft/i.test(r.status ?? ""))
    .map((r) => ({
      vendor: r.vendor_name ?? null,
      contract: r.contract_name ?? null,
      number: r.number ?? null,
      invoice_number: r.invoice_number ?? null,
      status: r.status,
      period: r.summary?.formatted_period ?? `${r.requisition_start ?? "?"} to ${r.requisition_end ?? "?"}`,
      claimed: round2(num(r.total_claimed_amount)),
      current_payment_due: round2(num(r.summary?.current_payment_due)),
    }))
    .sort((a, b) => b.claimed - a.claimed);
  // Retention held from subcontractors: latest invoice per contract.
  const latestPerContract = new Map<number, Row>();
  for (const r of reqs) {
    if (r.status === "draft") continue;
    const prev = latestPerContract.get(r.commitment_id);
    if (!prev || num(r.number) > num(prev.number)) latestPerContract.set(r.commitment_id, r);
  }
  const retentionHeld = [...latestPerContract.values()].reduce((s, r) => s + num(r.summary?.total_retainage), 0);
  return {
    invoices: reqs.length,
    by_status: byStatus,
    retention_held_from_subcontractors: round2(retentionHeld),
    ...(mayHaveMore ? { note: "More than 1,000 invoices; figures cover the first 1,000." } : {}),
    awaiting_review: {
      total: pending.length,
      format: "vendor | contract | invoice no. | status | period | claimed | payment due",
      rows: pending.slice(0, limit).map((r) => [r.vendor, r.contract, r.invoice_number ?? r.number, r.status, r.period, d(r.claimed), d(r.current_payment_due)].join(" | ")),
    },
  };
}

export async function eotSection(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  const { items: tools } = await procore.getAllPages<Row>("/rest/v1.0/companies/{company_id}/generic_tools", { maxPages: 5 });
  const wanted = tools.filter((t) => /extension of time|\beot\b|notice of delay|delay notice|\bnod\b/i.test(`${t.title} ${t.abbreviation ?? ""}`));
  const out: Array<{ type: string; number: string | null; title: string | null; status: string | null; issued: string | null; due_date: string | null }> = [];
  for (const t of wanted.slice(0, 4)) {
    const { items } = await procore.getAllPages<Row>(`/rest/v1.0/projects/${projectId}/correspondence_type_items`, {
      query: { "filters[generic_tool_id]": t.id },
      maxPages: 3,
    });
    for (const i of items) {
      if (i.generic_tool?.id && i.generic_tool.id !== t.id) continue;
      out.push({
        type: String(t.title).trim(),
        number: i.position == null ? null : /[a-z]/i.test(String(i.position)) || !t.abbreviation ? String(i.position) : `${t.abbreviation}-${i.position}`,
        title: i.title ?? null,
        status: i.status ?? null,
        issued: (i.issued_at ?? i.created_at ?? "").slice(0, 10) || null,
        due_date: i.due_date ?? null,
      });
    }
  }
  const isSub = (type: string) => /subcontract/i.test(type);
  const fmtRow = (e: (typeof out)[number]) => [e.type, e.number, e.title, e.status, e.issued, e.due_date].join(" | ");
  const client = out.filter((e) => !isSub(e.type));
  const sub = out.filter((e) => isSub(e.type));
  const open = (e: (typeof out)[number]) => !/closed|void/i.test(e.status ?? "");
  return {
    types_checked: wanted.map((t) => String(t.title).trim()),
    format: "type | number | title | status | issued | due",
    head_contract: { open: client.filter(open).map(fmtRow), closed_count: client.filter((e) => !open(e)).length },
    subcontract: {
      open_count: sub.filter(open).length,
      closed_count: sub.filter((e) => !open(e)).length,
      latest_open: sub.filter(open).sort((a, b) => String(b.issued).localeCompare(String(a.issued))).slice(0, 5).map(fmtRow),
    },
  };
}

// ─── Report builder ──────────────────────────────────────────────────────────

/** Leave headroom under MAX_RESULT_CHARS (60k) for the truncation logic. */
const REPORT_CHAR_BUDGET = 57_000;

const SECTIONS = ["head_contract", "client_claims", "variations", "change_events", "commitments", "subcontractor_invoices", "eots"] as const;
type SectionName = (typeof SECTIONS)[number];

/** Omitted → every section; an explicit list (even []) → exactly those. */
export function selectedSections(sections?: readonly SectionName[]): Set<SectionName> {
  return new Set<SectionName>(sections ?? SECTIONS);
}

export const financialTools = [
  defineReadTool({
    name: "get_cost_report",
    title: "Monthly cost report (project financials)",
    description:
      "Everything needed for a month-end cost report / financial review of ONE project, from Procore: " +
      "headline (contract sum, approved & pending variations, forecast cost at completion, forecast profit/(loss) and margin %, movement since the comparison snapshot); " +
      "budget totals for every column of the budget view; every cost code with revised budget, committed, direct costs, job-to-date, forecast to complete, estimated cost at completion and over/(under), with movement since last month; " +
      "top overruns and biggest movements with each code's forecast line items and forecast notes (the 'why'); " +
      "client recoveries entered as negative forecast that are not yet approved; head contract and client claims (cash position, retention, balance to claim); " +
      "head-contract variations not yet approved; open change events; commitments (value let, unsigned, largest variations); subcontractor invoices awaiting review; EOT / delay notices; and flags. " +
      "Compares live figures (or a snapshot via `as_of`) against a monthly budget snapshot — it always says which snapshot it used and lists the others. " +
      "Figures are ex GST as held in Procore. Read-only. Commentary (risks, program, procurement) is not in Procore — draft it from this data and have the PM confirm. " +
      "Use get_cost_code_detail to drill into one code.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      compare_to: z
        .string()
        .optional()
        .describe("Snapshot to compare against: its id, or part of its name (e.g. 'Sept 2026 Forecast', 'October'). Default: the latest snapshot. Use 'none' for no comparison."),
      as_of: z
        .string()
        .optional()
        .describe("Report as at a snapshot (id or name) instead of live figures, e.g. to reproduce last month's report. compare_to then defaults to the snapshot before it."),
      budget_view: z.string().optional().describe("Budget view id or name. Default: the project's standard budgeting view."),
      top: z.number().int().min(5).max(50).optional().describe("How many top overruns / movements to detail with forecast line items (default 20)."),
      include_all_codes: z.boolean().optional().describe("Include the full cost-code table (default true). Set false for a shorter result."),
      code_columns: z
        .enum(["standard", "full"])
        .optional()
        .describe("Columns in the cost-code table. 'full' adds original budget, approved budget changes, approved head contract variations, pending variations and pending cost changes, to the cent, for building the Excel workbook. Use with sections: [] and top: 5 to keep the result small."),
      sections: z
        .array(z.enum(SECTIONS))
        .optional()
        .describe("Extra sections to include (omit for all; [] for none): head_contract, client_claims, variations, change_events, commitments, subcontractor_invoices, eots."),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows in each list section (default 15)."),
    }),
    handler: async (args, ctx) => {
      const projectId = args.project_id;
      const top = args.top ?? 20;
      const listLimit = args.limit ?? 15;
      const wantSections = selectedSections(args.sections);
      const errors: Array<{ section: string; error: string }> = [];
      const procore = await ctx.procore();

      const project = await procore.get<Row>(`/rest/v1.0/projects/${projectId}`).catch(() => null);
      const { view, all: views } = await resolveBudgetView(ctx, projectId, args.budget_view);
      const snapshots = await listSnapshots(ctx, projectId, view.id);

      // Current figures: live, or a snapshot.
      let asOf: SnapshotRef | null = null;
      if (args.as_of) {
        asOf = pickSnapshot(snapshots, args.as_of);
        if (!asOf) throw new ToolError(`No snapshot of "${view.name}" matches "${args.as_of}".`, `Snapshots: ${snapshots.slice(0, 30).map((s) => s.name).join(", ")}`);
      }
      const currentRows = asOf
        ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${asOf.id}/detail_rows`, projectId)
        : await fetchBudgetRows(ctx, `/rest/v1.0/budget_views/${view.id}/detail_rows`, projectId);

      let compare: SnapshotRef | null = null;
      if (norm(args.compare_to) !== "none") {
        compare = pickSnapshot(snapshots, args.compare_to, asOf?.created_at ?? null);
        if (args.compare_to && !compare) {
          throw new ToolError(`No snapshot of "${view.name}" matches "${args.compare_to}".`, `Snapshots: ${snapshots.slice(0, 30).map((s) => s.name).join(", ")}`);
        }
        if (compare && asOf && compare.id === asOf.id) compare = null;
      }
      const previousRows = compare ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${compare.id}/detail_rows`, projectId) : null;

      const lines = compareLines(currentRows.lines, previousRows?.lines ?? null).filter(isActiveLine);
      const curTotals = sumColumns(currentRows.lines);
      const prevTotals = previousRows ? sumColumns(previousRows.lines) : null;
      const cur = figures(curTotals.columns, curTotals.ftc);
      const prev = prevTotals ? figures(prevTotals.columns, prevTotals.ftc) : null;

      // Forecast line items — only meaningful for the live budget.
      const forecast = asOf ? null : await section("forecast_line_items", errors, () => fetchForecastLineItems(ctx, projectId));
      const itemsByLine = new Map<number, Row[]>();
      for (const i of forecast?.items ?? []) {
        const k = Number(i.budget_line_item_id);
        if (!itemsByLine.has(k)) itemsByLine.set(k, []);
        itemsByLine.get(k)!.push(i);
      }
      const lineByCode = new Map(currentRows.lines.map((l) => [l.code, l]));
      const explain = (c: LineComparison) => {
        const l = lineByCode.get(c.code);
        const items = l?.budget_line_item_id ? itemsByLine.get(l.budget_line_item_id) ?? [] : [];
        return {
          line: tableRow(c),
          forecast_notes: plainText(l?.forecast_notes, 220),
          forecast_lines: items.sort((a, b) => Math.abs(num(b.amount)) - Math.abs(num(a.amount))).slice(0, 5).map(forecastLine),
          ...(items.length > 5 ? { more_forecast_lines: items.length - 5 } : {}),
        };
      };

      const over = lines.filter((c) => c.current.over_under < -0.005).sort((a, b) => a.current.over_under - b.current.over_under);
      const under = lines.filter((c) => c.current.over_under > 0.005).sort((a, b) => b.current.over_under - a.current.over_under);
      const movers = previousRows ? lines.filter((c) => c.movement && Math.abs(c.movement.over_under) >= 1) : [];
      const topSet = new Set<LineComparison>();
      const worse = [...movers].sort((a, b) => a.movement!.over_under - b.movement!.over_under).filter((c) => c.movement!.over_under < 0);
      for (const c of over.slice(0, top)) topSet.add(c);
      const better = [...movers].sort((a, b) => b.movement!.over_under - a.movement!.over_under).filter((c) => c.movement!.over_under > 0);

      // Client recoveries entered as negative forecast (e.g. guaranteed variations awaiting approval).
      const codeByLineItem = new Map(currentRows.lines.map((l) => [l.budget_line_item_id, l.code]));
      const recoveries = (forecast?.items ?? [])
        .filter((i) => num(i.amount) < 0)
        .map((i) => ({ amount: round2(num(i.amount)), line: `${codeByLineItem.get(Number(i.budget_line_item_id)) ?? "?"} | ${forecastLine(i)}` }))
        .sort((a, b) => a.amount - b.amount);

      // Optional sections, sequential to stay gentle on the hourly rate limit.
      const headContract = wantSections.has("head_contract") ? await section("head_contract", errors, () => headContractSection(ctx, projectId)) : undefined;
      const claims = wantSections.has("client_claims") ? await section("client_claims", errors, () => clientClaimsSection(ctx, projectId)) : undefined;
      const variations = wantSections.has("variations") ? await section("variations", errors, () => variationsSection(ctx, projectId, listLimit)) : undefined;
      const changeEvents = wantSections.has("change_events") ? await section("change_events", errors, () => changeEventsSection(ctx, projectId, listLimit)) : undefined;
      const commitments = wantSections.has("commitments") ? await section("commitments", errors, () => commitmentsSection(ctx, projectId, listLimit)) : undefined;
      const subInvoices = wantSections.has("subcontractor_invoices") ? await section("subcontractor_invoices", errors, () => subInvoicesSection(ctx, projectId, listLimit)) : undefined;
      const eots = wantSections.has("eots") ? await section("eots", errors, () => eotSection(ctx, projectId)) : undefined;

      // Headline.
      const revisedContract = cur.revised_budget;
      const headline = {
        original_contract_sum: round2(cur.original_budget),
        approved_variations: round2(cur.approved_variations),
        revised_contract_sum: round2(revisedContract),
        pending_variations: round2(cur.pending_variations),
        forecast_cost_at_completion: round2(cur.estimated_cost_at_completion),
        forecast_to_complete: round2(cur.forecast_to_complete),
        forecast_profit_loss: round2(cur.over_under),
        forecast_margin_pct: pct(cur.over_under, revisedContract),
        ...(prev
          ? {
              previous: {
                revised_contract_sum: round2(prev.revised_budget),
                forecast_cost_at_completion: round2(prev.estimated_cost_at_completion),
                forecast_profit_loss: round2(prev.over_under),
                forecast_margin_pct: pct(prev.over_under, prev.revised_budget),
              },
              movement: {
                revised_contract_sum: round2(cur.revised_budget - prev.revised_budget),
                forecast_cost_at_completion: round2(cur.estimated_cost_at_completion - prev.estimated_cost_at_completion),
                forecast_profit_loss: round2(cur.over_under - prev.over_under),
              },
            }
          : {}),
        basis:
          "From the budget view: revised contract sum = revised budget; forecast profit/(loss) = projected over/(under); margin % = that ÷ revised budget. Ex GST.",
      };

      const claimed = claims?.claimed_to_date_incl_retention ?? null;
      const cashPosition = claims
        ? {
            claimed_from_client_incl_retention: claimed,
            costs_to_date: round2(cur.job_to_date),
            cash_position: round2((claimed ?? 0) - cur.job_to_date),
            retention_held_by_client: claims.retention_held_by_client,
            retention_held_from_subcontractors: subInvoices?.retention_held_from_subcontractors ?? null,
            balance_to_claim: round2(revisedContract - (claimed ?? 0)),
            balance_to_spend: round2(cur.estimated_cost_at_completion - cur.job_to_date),
            percent_claimed: pct(claimed ?? 0, revisedContract),
            percent_cost_spent: pct(cur.job_to_date, cur.estimated_cost_at_completion),
            basis: "Claimed = latest client claim's completed & stored to date (incl. retention). Costs to date = job-to-date costs in the budget.",
          }
        : null;

      // Flags.
      const flags: string[] = [];
      if (over.length) flags.push(`${over.length} cost codes forecast over budget by ${fmt(-over.reduce((s, c) => s + c.current.over_under, 0))} in total; ${under.length} under by ${fmt(under.reduce((s, c) => s + c.current.over_under, 0))}.`);
      if (prev) {
        const newlyOver = lines.filter((c) => c.current.over_under < -0.005 && (c.previous?.over_under ?? 0) >= -0.005);
        if (newlyOver.length) flags.push(`${newlyOver.length} codes have gone over budget since ${compare!.name}: ${newlyOver.slice(0, 8).map((c) => c.code).join(", ")}${newlyOver.length > 8 ? "…" : ""}.`);
      }
      if (recoveries.length) flags.push(`${fmt(-recoveries.reduce((s, r) => s + r.amount, 0))} of recoveries are entered as negative forecast (${recoveries.length} lines) — if any are not approved, the loss grows by that amount.`);
      const unexplained = over.filter((c) => {
        const l = lineByCode.get(c.code);
        return !l?.forecast_notes && !(l?.budget_line_item_id && itemsByLine.get(l.budget_line_item_id)?.length);
      });
      if (!asOf && unexplained.length) flags.push(`${unexplained.length} over-budget codes have no forecast notes or line items: ${unexplained.slice(0, 8).map((c) => c.code).join(", ")}${unexplained.length > 8 ? "…" : ""}.`);
      const uncoded = lines.filter((c) => c.code === "Uncoded" || /^Unbudgeted/.test(c.description));
      const uncodedCost = uncoded.reduce((s, c) => s + c.current.job_to_date, 0);
      if (Math.abs(uncodedCost) >= 1) flags.push(`${fmt(uncodedCost)} of cost sits on uncoded / unbudgeted lines — recode to the correct cost codes.`);
      const oldVariations = variations?.not_yet_approved.over_30_days ?? 0;
      if (oldVariations) flags.push(`${oldVariations} head-contract variations not yet approved are older than 30 days.`);
      if (commitments?.not_executed.total) flags.push(`${commitments.not_executed.total} commitments are not executed (unsigned).`);
      if (currentRows.possiblyTruncated || previousRows?.possiblyTruncated) flags.push("Budget has 1,000+ rows — totals may be incomplete.");

      // Checks: figures that can't be right or need a reason, held budget, money to chase.
      const findings = forecastChecks(lines, (code) => {
        const l = lineByCode.get(code);
        return {
          notes: l?.forecast_notes ?? null,
          forecastLines: asOf ? null : l?.budget_line_item_id ? (itemsByLine.get(l.budget_line_item_id)?.length ?? 0) : 0,
        };
      });
      if (findings.length) {
        flags.unshift(`${findings.length} forecast checks need a look before quoting the result (largest: ${findings[0].code} ${fmt(findings[0].amount)}, ${findings[0].check.replace(/_/g, " ")}). See checks.forecast.`);
      }
      const held = heldBudget(lines);
      const moneyToChase = buildMoneyToChase({
        findings,
        costWithoutRevenue: changeEvents?.cost_without_revenue ?? null,
        oldVariations: variations ? { count: variations.not_yet_approved.over_30_days, value: variations.not_yet_approved.over_30_days_value } : null,
        claimed: claims?.claimed_to_date_incl_retention ?? null,
        cur,
        recoveryCodes: recoveryMentions(currentRows.lines.map((l) => ({ code: l.code, notes: l.forecast_notes }))),
      });
      const checks = {
        forecast: {
          count: findings.length,
          format: "check | code | amount | detail",
          rows: findings.slice(0, Math.max(listLimit, 15)).map((f) => [f.check, f.code, d(f.amount), f.detail].join(" | ")),
          note: "Automatic checks on the budget figures. Each is a question for the PM, not a conclusion.",
        },
        held_budget: {
          codes: held.codes,
          under_budget: held.amount,
          ...(held.previous !== null ? { previous: held.previous } : {}),
          position_without_it: round2(cur.over_under - held.amount),
          note: "Margin, contingency, insurance and similar codes are not trade savings. Confirm the code list with the PM.",
        },
        money_to_chase: moneyToChase,
      };

      const otherSnapshots = snapshots
        .filter((s) => s.id !== compare?.id && s.id !== asOf?.id)
        .slice(0, 8)
        .map((s) => ({ id: s.id, name: s.name, created: s.created_at.slice(0, 10), approval_status: s.approval_status ?? null }));
      const snapRef = (s: SnapshotRef | null) => (s ? { id: s.id, name: s.name, created: s.created_at.slice(0, 10), approval_status: s.approval_status ?? null } : null);

      const report: Record<string, unknown> = {
        project: { id: projectId, name: project?.display_name ?? project?.name ?? null, number: project?.project_number ?? null },
        budget_view: { id: view.id, name: view.name, other_views: views.filter((v) => v.id !== view.id).map((v) => v.name) },
        as_of: asOf ? { snapshot: snapRef(asOf) } : { live: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC" },
        compared_to: snapRef(compare),
        other_snapshots: otherSnapshots,
        headline,
        budget_totals: Object.fromEntries(
          Object.entries({ ...curTotals.columns, "Forecast to complete": curTotals.ftc }).map(([k, v]) => [
            k,
            prevTotals ? { current: v, previous: k === "Forecast to complete" ? prevTotals.ftc : (prevTotals.columns[k] ?? 0), movement: round2(v - (k === "Forecast to complete" ? prevTotals.ftc : (prevTotals.columns[k] ?? 0))) } : v,
          ]),
        ),
        overruns_summary: {
          codes_over: over.length,
          total_over: round2(over.reduce((s, c) => s + c.current.over_under, 0)),
          codes_under: under.length,
          total_under: round2(under.reduce((s, c) => s + c.current.over_under, 0)),
          net: round2(cur.over_under),
        },
        flags,
        checks,
        line_format: previousRows ? TABLE_COLUMNS_COMPARED : TABLE_COLUMNS,
        top_overruns: over.slice(0, top).map(explain),
        ...(previousRows
          ? {
              biggest_movements_worse: {
                also_in_top_overruns: worse.slice(0, top).filter((c) => topSet.has(c)).map((c) => c.code),
                others: worse.slice(0, top).filter((c) => !topSet.has(c)).slice(0, 8).map(explain),
              },
              biggest_movements_better: table(better.slice(0, Math.ceil(top / 2)), true).rows,
            }
          : {}),
        biggest_underruns: table(under.slice(0, Math.ceil(top / 2)), !!previousRows).rows,
        unapproved_recoveries_in_forecast: recoveries.length
          ? { total: round2(recoveries.reduce((s, r) => s + r.amount, 0)), count: recoveries.length, lines: recoveries.slice(0, listLimit).map((r) => r.line) }
          : null,
        ...(headContract !== undefined ? { head_contract: headContract } : {}),
        ...(cashPosition ? { cash_position: cashPosition } : {}),
        ...(claims !== undefined ? { client_claims: claims } : {}),
        ...(variations !== undefined ? { head_contract_variations: variations } : {}),
        ...(changeEvents !== undefined ? { change_events: changeEvents } : {}),
        ...(commitments !== undefined ? { commitments } : {}),
        ...(subInvoices !== undefined ? { subcontractor_invoices: subInvoices } : {}),
        ...(eots !== undefined ? { eots_and_delay_notices: eots } : {}),
        ...(args.include_all_codes !== false
          ? { cost_codes: table(lines.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true })), !!previousRows, args.code_columns === "full") }
          : {}),
        ...(errors.length ? { section_errors: errors } : {}),
      };
      // Keep under the result cap: drop the full table first and say how to get it.
      if (report.cost_codes && JSON.stringify(report, null, 2).length > REPORT_CHAR_BUDGET) {
        delete report.cost_codes;
        report.cost_codes_omitted =
          "The full cost-code table did not fit in one result. Call get_cost_report again with the same project/compare_to, sections: [] and top: 5 to get it.";
      }
      return report;
    },
  }),

  defineReadTool({
    name: "get_cost_code_detail",
    title: "Cost code detail (budget drill-down)",
    description:
      "Drill-down into one budget/cost code on one project: current figures vs a snapshot, the forecast-to-complete notes and every forecast line item, " +
      "recent direct cost lines, and open change-event lines against the code. Use after get_cost_report to explain why a code is over budget or moved. " +
      "Match by budget code ('1-42', '1-42.OC') or description ('scaffold'). as_of shows the code as it stood in a past snapshot (to reproduce last month). Read-only.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      cost_code: z.string().min(1).describe("Budget code or part of it ('4-07', '12-04.S') or words from its description ('formwork')."),
      compare_to: z.string().optional().describe("Snapshot id or name to compare against (default: the latest, or with as_of the one before it). 'none' for no comparison."),
      as_of: z.string().optional().describe("Show the code as at a snapshot (id or name, e.g. 'November') instead of live figures. Same as get_cost_report's as_of."),
      budget_view: z.string().optional().describe("Budget view id or name (default: the standard budgeting view)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max direct cost / change event lines (default 30)."),
    }),
    handler: async (args, ctx) => {
      const projectId = args.project_id;
      const limit = args.limit ?? 30;
      const procore = await ctx.procore();
      const errors: Array<{ section: string; error: string }> = [];
      const { view } = await resolveBudgetView(ctx, projectId, args.budget_view);
      const snaps = args.as_of || norm(args.compare_to) !== "none" ? await listSnapshots(ctx, projectId, view.id) : [];
      let asOf: SnapshotRef | null = null;
      if (args.as_of) {
        asOf = pickSnapshot(snaps, args.as_of);
        if (!asOf) throw new ToolError(`No snapshot of "${view.name}" matches "${args.as_of}".`, `Snapshots: ${snaps.slice(0, 30).map((sn) => sn.name).join(", ")}`);
      }
      const current = asOf
        ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${asOf.id}/detail_rows`, projectId)
        : await fetchBudgetRows(ctx, `/rest/v1.0/budget_views/${view.id}/detail_rows`, projectId);
      // Direct costs entered after the snapshot did not exist at the time.
      const cutoff = asOf ? asOf.created_at : null;

      const q = norm(args.cost_code);
      const byCode = current.lines.filter((l) => norm(l.code) === q || norm(l.code).startsWith(q + ".") || norm(l.code).startsWith(q));
      const matched = byCode.length ? byCode : current.lines.filter((l) => norm(l.description).includes(q));
      if (!matched.length) {
        // Suggest lines sharing a word stem ("preliminaries" → "Prelims").
        const stems = q.split(/\s+/).filter((w) => w.length >= 4).map((w) => w.slice(0, 5));
        const near = current.lines.filter((l) => stems.some((st) => norm(l.description).includes(st))).slice(0, 10);
        throw new ToolError(
          `No budget line matches "${args.cost_code}".`,
          near.length
            ? `Close matches: ${near.map((l) => `${l.code} ${l.description}`).join("; ")}`
            : "Use the code exactly as in get_cost_report (e.g. '1-42.OC') or a word from the description.",
        );
      }
      if (matched.length > 8) {
        throw new ToolError(`"${args.cost_code}" matches ${matched.length} budget lines.`, `Be more specific, e.g. ${matched.slice(0, 8).map((l) => l.code).join(", ")}`);
      }

      let compare: SnapshotRef | null = null;
      if (norm(args.compare_to) !== "none") {
        compare = pickSnapshot(snaps, args.compare_to, asOf?.created_at ?? null);
        if (args.compare_to && !compare) {
          throw new ToolError(`No snapshot of "${view.name}" matches "${args.compare_to}".`, `Snapshots: ${snaps.slice(0, 30).map((sn) => sn.name).join(", ")}`);
        }
        if (compare && asOf && compare.id === asOf.id) compare = null;
      }
      const previous = compare ? await fetchBudgetRows(ctx, `/rest/v1.0/budget_view_snapshots/${compare.id}/detail_rows`, projectId) : null;
      const prevByKey = new Map((previous?.lines ?? []).map((l) => [l.key, l]));

      // Forecast line items exist only for the live budget; a snapshot keeps the notes and totals.
      const forecast = asOf ? null : await section("forecast_line_items", errors, () => fetchForecastLineItems(ctx, projectId));
      const changeEvents = await section("change_events", errors, async () => {
        const { items } = await procore.getAllPages<Row>("/rest/v1.1/change_events", { query: { project_id: projectId }, maxPages: 5 });
        return [...new Map(items.map((e) => [e.id, e])).values()];
      });

      const result = [];
      for (const l of matched) {
        const p = prevByKey.get(l.key) ?? null;
        const comparison = compareLines([l], p ? [p] : previous ? [] : null)[0];
        const items = (forecast?.items ?? []).filter((i) => Number(i.budget_line_item_id) === l.budget_line_item_id);
        const directCosts = l.cost_code_id
          ? await section(`direct_costs ${l.code}`, errors, async () => {
              const { items: dc } = await procore.getAllPages<Row>(`/rest/v1.0/projects/${projectId}/direct_costs/line_items`, {
                query: { "filters[cost_code_id]": l.cost_code_id! },
                maxPages: 5,
              });
              const unique = [...new Map(dc.map((d) => [d.id, d])).values()].filter(
                (d) => (!d.wbs_code?.flat_code || d.wbs_code.flat_code === l.code) && (!cutoff || String(d.created_at ?? "") <= cutoff),
              );
              const sorted = unique.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
              return {
                total: round2(sorted.reduce((s, d) => s + num(d.amount ?? d.total_amount), 0)),
                lines: capList(
                  sorted.map((d) => ({ date: (d.created_at ?? "").slice(0, 10) || null, description: plainText(d.description, 160), amount: round2(num(d.amount ?? d.total_amount)), direct_cost_id: d.holder?.id ?? null })),
                  limit,
                ),
              };
            })
          : null;
        const ceLines = (changeEvents ?? [])
          .filter((e) => !/closed|void/i.test(e.status?.name ?? ""))
          .flatMap((e) =>
            ((e.change_items ?? []) as Row[])
              .filter((ci) => ci.budget_code?.flat_code === l.code)
              .map((ci) => ({
                event: `${e.number ?? ""} ${e.title ?? ""}`.trim(),
                status: e.status?.name ?? null,
                description: plainText(ci.description, 160),
                cost: round2(num(ci.latest_cost_values?.amount)),
                revenue: round2(num(ci.latest_revenue_values?.amount)),
                vendor: ci.cost_impact?.vendor?.name ?? null,
              })),
          );
        result.push({
          code: l.code,
          description: l.description,
          current: comparison.current,
          previous: comparison.previous,
          movement: comparison.movement,
          all_columns: l.columns,
          forecast: {
            strategy: l.forecast_strategy,
            notes: l.forecast_notes,
            ...(asOf ? { line_items_note: "Forecast line items are kept only for the live budget, so none are shown as at a snapshot. The notes above are the snapshot's." } : {}),
            line_items: items.sort((a, b) => Math.abs(num(b.amount)) - Math.abs(num(a.amount))).map(shortItem),
            line_items_total: round2(items.reduce((s, i) => s + num(i.amount), 0)),
          },
          ...(p ? { previous_forecast_notes: p.forecast_notes } : {}),
          direct_costs: directCosts,
          open_change_event_lines: capList(ceLines, limit),
        });
      }

      return {
        project_id: projectId,
        budget_view: view.name,
        as_of: asOf ? { snapshot: { id: asOf.id, name: asOf.name, created: asOf.created_at.slice(0, 10) } } : { live: new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC" },
        compared_to: compare ? { id: compare.id, name: compare.name, created: compare.created_at.slice(0, 10) } : null,
        ...(asOf ? { as_of_note: "Direct costs are those entered by the snapshot date. Change event statuses are today's." } : {}),
        lines: result,
        ...(errors.length ? { section_errors: errors } : {}),
      };
    },
  }),
];

export function fmt(n: number): string {
  const abs = Math.abs(n);
  const s = abs >= 1_000_000 ? `$${(abs / 1_000_000).toFixed(2)}M` : abs >= 1000 ? `$${Math.round(abs / 1000).toLocaleString("en-AU")}k` : `$${abs.toFixed(0)}`;
  return n < 0 ? `-${s}` : s;
}
