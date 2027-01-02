// ─── Project financials: monthly cost report ─────────────────────────────────
//   get_cost_report       — everything a month-end cost report needs for one
//                           project, live (or as at a snapshot) compared with a
//                           previous monthly budget snapshot.
//   get_cost_code_detail  — drill-down into one cost code: forecast line items
//                           and notes, direct costs, change-event lines.
// Read-only. Nothing financial is writable through the MCP server.
//
// Procore quirks handled here (verified on Bondi, Dec 2026):
//   • Budget rows are read from the v2.0 endpoints and turned back into the
//     v1.0 row shape by budget-rows.ts (since 2 Jan 2027). The v1.0 calls,
//     kept as a fallback until Procore removes them on 30 Sep 2027, ignore
//     `page`: fetch ONE page with per_page=1000 and de-duplicate by budget_row_id.
//   • Rows carry the view's columns as named keys ("Revised budget",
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
import { norm, plainText } from "./shared";
import { parseTotalHeader, RateLimitError } from "../core/procore-client";
import { costCodeSegment, toV1Rows, toV1Summary, withViewNames, type V2Column } from "./budget-rows";
import { budgetChangeChecks, buildMoneyToChase, forecastChecks, heldBudget, recoveryMentions } from "./cost-checks";
import {
  fetchAllRows,
  fetchChangeEvents,
  fetchClientClaims,
  fetchCommitments,
  fetchEots,
  fetchHeadContracts,
  fetchSubInvoices,
  fetchVariations,
  type Fetched,
  type SectionMeta,
} from "./cost-data";
import { identityTies, overUnderMarginPct, profitBases, summaryTie, summaryTieCoversKeyFigures, type TieRow } from "./cost-position";
import { summariseChangeEvents, summariseClaims, summariseCommitments, summariseEots, summariseHeadContracts, summariseSubInvoices, summariseVariations } from "./cost-sections";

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

/** Which standard figures this view's columns provide (a view can leave columns out or rename them). */
export function resolvedRoles(columns: Record<string, number>): Set<keyof LineFigures> {
  const out = new Set<keyof LineFigures>(["forecast_to_complete"]);
  if ("Original budget" in columns) out.add("original_budget");
  for (const name of Object.keys(columns)) {
    for (const [role, re] of ROLE_PATTERNS) {
      if (re.test(name.trim())) {
        out.add(role);
        break;
      }
    }
  }
  return out;
}

/** Standard figures that more than one column of the view claims, e.g. two "pending" revenue columns. The last one wins in figures(), so the result needs checking. */
export function ambiguousRoles(columns: Record<string, number>): Array<{ role: keyof LineFigures; columns: string[] }> {
  const byRole = new Map<keyof LineFigures, string[]>();
  for (const name of Object.keys(columns)) {
    for (const [role, re] of ROLE_PATTERNS) {
      if (re.test(name.trim())) {
        byRole.set(role, [...(byRole.get(role) ?? []), name]);
        break;
      }
    }
  }
  return [...byRole.entries()].filter(([, names]) => names.length > 1).map(([role, names]) => ({ role, columns: names }));
}

/** What is wrong with a budget view for working out profit: figures it has no column for, or two columns for one figure. Empty when it is fine. */
export function budgetViewProblems(columns: Record<string, number>): string[] {
  const roles = resolvedRoles(columns);
  const out: string[] = [];
  const need: Array<[keyof LineFigures, string]> = [
    ["revised_budget", "Revised budget"],
    ["estimated_cost_at_completion", "Estimated cost at completion"],
  ];
  const missing = need.filter(([r]) => !roles.has(r)).map(([, label]) => label);
  if (missing.length) out.push(`This budget view has no ${missing.join(" or ")} column, so profit cannot be worked out from it. Use the standard budgeting view.`);
  for (const a of ambiguousRoles(columns)) out.push(`Two columns of this budget view both read as ${a.role.replace(/_/g, " ")}: ${a.columns.join(" and ")}. Only the last is used.`);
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
    // A snapshot named exactly as asked wins over one that only contains the words
    // ("November Snapshot" must not pick "LM November Snapshot - Standard").
    const exact = sorted.filter((s) => norm(s.name) === needle);
    const matches = exact.length ? exact : sorted.filter((s) => norm(s.name).includes(needle));
    if (!matches.length) return null;
    return matches.find((s) => s.approval_status === "approved") ?? matches[0];
  }
  const pool = before ? sorted.filter((s) => s.created_at < before) : sorted;
  return pool[0] ?? null;
}

const MONTHS_FULL = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** True when a snapshot's name mentions the month (1 to 12): "November", "Nov 2026", "Sept forecast". */
export function nameMentionsMonth(name: string, month: number): boolean {
  const full = MONTHS_FULL[month - 1];
  return name
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((t) => t.length >= 3 && full.startsWith(t));
}

/**
 * The snapshot to compare a month's report against: last month's. Snapshots
 * are taken on no fixed day (November's may be taken in December), so the
 * name decides first: the latest snapshot named for the month before the
 * report month and taken within 75 days of that month's end. Failing that,
 * the latest snapshot not named for the report month itself. `before` limits
 * the choice to snapshots taken before that time (the as-of snapshot's).
 */
export function pickComparisonSnapshot(snaps: SnapshotRef[], reportMonth: string, before?: string | null): { snapshot: SnapshotRef | null; how: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(reportMonth);
  const pool = [...snaps].sort((a, b) => b.created_at.localeCompare(a.created_at)).filter((s) => !before || s.created_at < before);
  if (!m) return { snapshot: pool[0] ?? null, how: "the latest snapshot" };
  const month = Number(m[2]);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? Number(m[1]) - 1 : Number(m[1]);
  const from = new Date(Date.UTC(prevYear, prevMonth - 1, 1)).toISOString();
  const to = new Date(Date.UTC(prevYear, prevMonth, 75)).toISOString();
  const label = MONTHS_FULL[prevMonth - 1].replace(/^./, (c) => c.toUpperCase());
  const named = pool.filter((s) => nameMentionsMonth(s.name, prevMonth) && s.created_at >= from && s.created_at <= to);
  if (named.length) return { snapshot: named.find((s) => s.approval_status === "approved") ?? named[0], how: `named for ${label}, the month before the report month` };
  const rest = pool.filter((s) => !nameMentionsMonth(s.name, month) || s.created_at < from);
  return {
    snapshot: rest[0] ?? null,
    how: rest[0] ? `no snapshot is named for ${label}, so the latest one not named for the report month is used. Check it is last month's` : "no earlier snapshot found",
  };
}

export interface LineComparison {
  code: string;
  description: string;
  current: LineFigures;
  previous: LineFigures | null;
  movement: { over_under: number; estimated_cost_at_completion: number; forecast_to_complete: number; revised_budget: number } | null;
}

/**
 * Pairs each current budget line with its line in the comparison, and adds the
 * comparison lines that are gone now (recoded or deleted). A previous line is
 * used once only: two current lines with the same code never share one.
 */
export function pairLines(current: BudgetLine[], previous: BudgetLine[] | null): Array<{ current: BudgetLine | null; previous: BudgetLine | null }> {
  const prev = previous ?? [];
  const prevByKey = new Map(prev.map((l) => [l.key, l]));
  const currentKeys = new Set(current.map((l) => l.key));
  const prevByCode = new Map<string, BudgetLine[]>();
  for (const l of prev) {
    if (currentKeys.has(l.key)) continue; // it has its own current line
    if (!prevByCode.has(l.code)) prevByCode.set(l.code, []);
    prevByCode.get(l.code)!.push(l);
  }
  const used = new Set<string>();
  const out: Array<{ current: BudgetLine | null; previous: BudgetLine | null }> = [];
  for (const l of current) {
    let p = prevByKey.get(l.key) ?? null;
    if (p && used.has(p.key)) p = null;
    if (!p) p = prevByCode.get(l.code)?.find((c) => !used.has(c.key)) ?? null;
    if (p) used.add(p.key);
    out.push({ current: l, previous: p });
  }
  for (const p of prev) if (!used.has(p.key)) out.push({ current: null, previous: p });
  return out;
}

export function compareLines(current: BudgetLine[], previous: BudgetLine[] | null): LineComparison[] {
  return pairLines(current, previous).map(({ current: l, previous: p }) => {
    // A line that existed last time but is gone now (recoded / deleted) shows as zero now.
    const now: BudgetLine = l ?? { ...p!, columns: {}, ftc: 0, forecast_notes: null };
    return buildComparison(now, p, previous !== null);
  });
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

/** Where a set of budget rows comes from: a view, live or as at one of its snapshots. */
export interface BudgetSource {
  projectId: number;
  viewId: number;
  /** A budget snapshot id. Omit for the live budget. */
  snapshotId?: number | null;
}

type BudgetRows = { lines: BudgetLine[]; possiblyTruncated: boolean };

/** Errors that mean "stop", not "try the older endpoint": no access, or Procore's request limit. */
function mustNotFallBack(err: unknown): boolean {
  return err instanceof RateLimitError || (err instanceof ProcoreApiError && [401, 403, 429].includes(err.status));
}

/** Set PROCORE_BUDGET_API=v1 to read only the v1.0 endpoints (a way back without a deploy, until Procore removes them on 30 Sep 2027). */
const budgetApiV1Only = () => process.env.PROCORE_BUDGET_API === "v1";

const V2_PAGE = 100;
const V2_MAX_PAGES = 40;

async function v2Columns(ctx: ToolContext, src: BudgetSource, opts: { fresh?: boolean }): Promise<V2Column[]> {
  const procore = await ctx.procore();
  const body = await procore.get<{ data?: { columns?: V2Column[] } }>(`/rest/v2.0/companies/{company_id}/budget_views/${src.viewId}`, {
    query: { project_id: src.projectId, ...(src.snapshotId ? { source_snapshot_id: src.snapshotId } : {}) },
    ...(opts.fresh ? { cache: false } : {}),
  });
  const columns = body?.data?.columns;
  if (!Array.isArray(columns) || !columns.length) throw new ToolError("Procore returned no columns for this budget view.", "Retry; if it repeats, open the budget view in Procore and check it has columns.");
  if (src.snapshotId) return columns;
  // Live budget: the view's own column list gives the names v1.0 used. Best effort; the v2.0 labels stand in.
  const named = await procore
    .get<unknown>(`/rest/v1.0/budget_views/${src.viewId}/budget_detail_columns`, { query: { project_id: src.projectId }, ...(opts.fresh ? { cache: false } : {}) })
    .catch((err) => {
      if (mustNotFallBack(err)) throw err;
      return null;
    });
  return withViewNames(columns, named);
}

/**
 * Budget rows from the v2.0 endpoints (see budget-rows.ts), in the v1.0 row shape.
 * Reads every page and checks the count against Procore's own Total.
 */
export async function fetchBudgetRowsV2(ctx: ToolContext, src: BudgetSource, opts: { fresh?: boolean } = {}): Promise<BudgetRows> {
  const procore = await ctx.procore();
  const cache = opts.fresh ? { cache: false } : {};
  const snapshot = src.snapshotId ? { source_snapshot_id: src.snapshotId } : {};
  const [columns, segments] = await Promise.all([
    v2Columns(ctx, src, opts),
    procore.get<unknown>(`/rest/v1.0/projects/${src.projectId}/work_breakdown_structure/segments`),
  ]);
  const raw: unknown[] = [];
  let total: number | null = null;
  let page = 1;
  for (; page <= V2_MAX_PAGES; page++) {
    const body = await procore.get<{ data?: { detail_rows?: unknown[] } }>(
      `/rest/v2.0/companies/{company_id}/projects/${src.projectId}/budget_views/${src.viewId}/detail_rows`,
      { query: { page, per_page: V2_PAGE, ...snapshot }, ...cache, onResponse: (h) => { total = parseTotalHeader(h) ?? total; } },
    );
    const batch = body?.data?.detail_rows;
    if (!Array.isArray(batch)) throw new ToolError("Procore's budget rows came back in a shape Holdpoint does not know.", "Retry; if it repeats, Procore may have changed the budget endpoint.");
    raw.push(...batch);
    if (batch.length < V2_PAGE || (total !== null && raw.length >= total)) break;
  }
  const lines = toBudgetLines(toV1Rows(raw, columns, costCodeSegment(segments)));
  const known: number | null = total;
  return { lines, possiblyTruncated: page > V2_MAX_PAGES || (known !== null && lines.length < known) };
}

/** The v1.0 endpoints Procore removes on 30 Sep 2027. One page, per_page 1000, de-duplicated: v1.0 ignores `page`. */
export async function fetchBudgetRowsV1(ctx: ToolContext, src: BudgetSource, opts: { fresh?: boolean } = {}): Promise<BudgetRows> {
  const procore = await ctx.procore();
  const path = src.snapshotId ? `/rest/v1.0/budget_view_snapshots/${src.snapshotId}/detail_rows` : `/rest/v1.0/budget_views/${src.viewId}/detail_rows`;
  const body = await procore.get<unknown>(path, {
    query: { project_id: src.projectId, per_page: 1000, page: 1, budget_row_type: "all" },
    ...(opts.fresh ? { cache: false } : {}),
  });
  const rows = (Array.isArray(body) ? body : ((body as { data?: unknown[] })?.data ?? [])) as Row[];
  return { lines: toBudgetLines(rows), possiblyTruncated: rows.length >= 1000 };
}

/**
 * The budget's rows for a view, live or as at a snapshot. Reads the v2.0
 * endpoints; if they fail for a reason other than access or the request
 * limit, reads the v1.0 endpoints while Procore still has them.
 */
export async function fetchBudgetRows(ctx: ToolContext, src: BudgetSource, opts: { fresh?: boolean } = {}): Promise<BudgetRows> {
  if (budgetApiV1Only()) return fetchBudgetRowsV1(ctx, src, opts);
  try {
    return await fetchBudgetRowsV2(ctx, src, opts);
  } catch (err) {
    if (mustNotFallBack(err)) throw err;
    console.warn(`[budget] v2.0 rows failed for project ${src.projectId}, reading v1.0: ${describeError(err)}`);
    try {
      return await fetchBudgetRowsV1(ctx, src, opts);
    } catch {
      throw err;
    }
  }
}

export async function fetchBudgetSummaryV2(ctx: ToolContext, viewId: number, projectId: number, opts: { fresh?: boolean }): Promise<Record<string, unknown> | null> {
  const procore = await ctx.procore();
  const columns = await v2Columns(ctx, { projectId, viewId }, opts);
  const body = await procore.get<{ data?: { summary_rows?: unknown[] } }>(`/rest/v2.0/companies/{company_id}/projects/${projectId}/budget_views/${viewId}/summary_rows`, {
    query: { page: 1, per_page: V2_PAGE },
    ...(opts.fresh ? { cache: false } : {}),
  });
  const rows = body?.data?.summary_rows;
  if (!Array.isArray(rows)) throw new ToolError("Procore's budget totals came back in a shape Holdpoint does not know.", "Retry; if it repeats, Procore may have changed the budget endpoint.");
  return toV1Summary(rows, columns);
}

export async function fetchBudgetSummaryV1(ctx: ToolContext, viewId: number, projectId: number, opts: { fresh?: boolean }): Promise<Record<string, unknown> | null> {
  const procore = await ctx.procore();
  const body = await procore.get<unknown>(`/rest/v1.0/budget_views/${viewId}/summary_rows`, {
    query: { project_id: projectId, per_page: 100, page: 1, budget_row_type: "all", group_by: "biller" },
    ...(opts.fresh ? { cache: false } : {}),
  });
  const rows = (Array.isArray(body) ? body : ((body as { data?: unknown[] })?.data ?? [])) as Row[];
  if (!rows.length) return null;
  if (rows.length === 1) return rows[0];
  const out: Record<string, unknown> = {};
  let ftc = 0;
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === "number" || (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v))) out[k] = round2(num(out[k]) + num(v));
    }
    ftc += num(r.budget_forecast?.amount);
  }
  out.budget_forecast = { amount: round2(ftc) };
  return out;
}

/**
 * Procore's own totals for a LIVE budget view: its summary rows (the project,
 * plus any sub jobs), added together. Used to check that the detail rows read
 * add up to what Procore shows. Null when there are none. Not for snapshots.
 * v2.0 first, v1.0 while Procore still has it (see fetchBudgetRows).
 */
export async function fetchBudgetSummary(ctx: ToolContext, viewId: number, projectId: number, opts: { fresh?: boolean } = {}): Promise<Record<string, unknown> | null> {
  if (budgetApiV1Only()) return fetchBudgetSummaryV1(ctx, viewId, projectId, opts);
  try {
    return await fetchBudgetSummaryV2(ctx, viewId, projectId, opts);
  } catch (err) {
    if (mustNotFallBack(err)) throw err;
    console.warn(`[budget] v2.0 totals failed for project ${projectId}, reading v1.0: ${describeError(err)}`);
    try {
      return await fetchBudgetSummaryV1(ctx, viewId, projectId, opts);
    } catch {
      throw err;
    }
  }
}

export async function listSnapshots(ctx: ToolContext, projectId: number, viewId: number, opts: { fresh?: boolean } = {}): Promise<SnapshotRef[]> {
  const procore = await ctx.procore();
  const { items } = await procore.getAllPages<Row>("/rest/v1.0/budget_view_snapshots", { query: { project_id: projectId }, maxPages: 5, ...(opts.fresh ? { cache: false } : {}) });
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
// Each section reads its whole register through cost-data.ts (every page, with
// a completeness record) and is summarised for chat by cost-sections.ts.

/** Records a section's completeness. A section that could not be read at all throws. */
function taken<T>(f: Fetched<T>, metas: SectionMeta[]): T[] {
  metas.push(f.meta);
  if (f.meta.status === "failed") throw new ToolError(f.meta.error ?? `${f.meta.section} could not be read.`);
  return f.items;
}

export async function eotSection(ctx: ToolContext, projectId: number, metas: SectionMeta[] = []) {
  const f = await fetchEots(ctx, projectId);
  return summariseEots(taken(f, metas), f.types_checked);
}

const tieLine = (t: TieRow) => `${t.check} | ${t.expected.toFixed(2)} | ${t.actual.toFixed(2)} | ${t.difference.toFixed(2)}`;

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
      report_month: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
        .optional()
        .describe("The month the report is for, YYYY-MM (e.g. '2026-11'). Client claims for later periods are then left out of claimed to date and cash, and listed separately. Omit to count the latest claim entered."),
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
      const metas: SectionMeta[] = [];
      const today = new Date().toISOString().slice(0, 10);
      const reportMonth = args.report_month ?? null;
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
        ? await fetchBudgetRows(ctx, { projectId, viewId: view.id, snapshotId: asOf.id })
        : await fetchBudgetRows(ctx, { projectId, viewId: view.id });

      let compare: SnapshotRef | null = null;
      if (norm(args.compare_to) !== "none") {
        compare = !args.compare_to && args.report_month ? pickComparisonSnapshot(snapshots, args.report_month, asOf?.created_at ?? null).snapshot : pickSnapshot(snapshots, args.compare_to, asOf?.created_at ?? null);
        if (args.compare_to && !compare) {
          throw new ToolError(`No snapshot of "${view.name}" matches "${args.compare_to}".`, `Snapshots: ${snapshots.slice(0, 30).map((s) => s.name).join(", ")}`);
        }
        if (compare && asOf && compare.id === asOf.id) compare = null;
      }
      const previousRows = compare ? await fetchBudgetRows(ctx, { projectId, viewId: view.id, snapshotId: compare.id }) : null;

      const lines = compareLines(currentRows.lines, previousRows?.lines ?? null).filter(isActiveLine);
      const curTotals = sumColumns(currentRows.lines);
      const prevTotals = previousRows ? sumColumns(previousRows.lines) : null;
      const cur = figures(curTotals.columns, curTotals.ftc);
      const prev = prevTotals ? figures(prevTotals.columns, prevTotals.ftc) : null;
      // Without a revised budget and a forecast final cost column there is no profit to report: say so rather than show one worked from nil.
      const haveRoles = resolvedRoles(curTotals.columns);
      if (currentRows.lines.length && (!haveRoles.has("revised_budget") || !haveRoles.has("estimated_cost_at_completion"))) {
        throw new ToolError(budgetViewProblems(curTotals.columns)[0], `Columns in "${view.name}": ${Object.keys(curTotals.columns).join(", ")}`);
      }

      // Forecast line items — only meaningful for the live budget.
      const forecast = asOf
        ? null
        : await section("forecast_line_items", errors, async () => ({ items: taken(await fetchAllRows(ctx, "forecast_lines", `/rest/v1.0/projects/${projectId}/manual_forecast_line_items`), metas) }));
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
      const headContract = wantSections.has("head_contract")
        ? await section("head_contract", errors, async () => summariseHeadContracts(taken(await fetchHeadContracts(ctx, projectId), metas)))
        : undefined;
      const claims = wantSections.has("client_claims")
        ? await section("client_claims", errors, async () => summariseClaims(taken(await fetchClientClaims(ctx, projectId), metas), { month: reportMonth, today }))
        : undefined;
      const variations = wantSections.has("variations")
        ? await section("variations", errors, async () => summariseVariations(taken(await fetchVariations(ctx, projectId), metas), listLimit, today))
        : undefined;
      const changeEvents = wantSections.has("change_events")
        ? await section("change_events", errors, async () => summariseChangeEvents(taken(await fetchChangeEvents(ctx, projectId), metas), listLimit, today))
        : undefined;
      const commitments = wantSections.has("commitments")
        ? await section("commitments", errors, async () => summariseCommitments(taken(await fetchCommitments(ctx, projectId), metas), listLimit))
        : undefined;
      const subInvoices = wantSections.has("subcontractor_invoices")
        ? await section("subcontractor_invoices", errors, async () => summariseSubInvoices(taken(await fetchSubInvoices(ctx, projectId), metas), listLimit))
        : undefined;
      const eots = wantSections.has("eots") ? await section("eots", errors, () => eotSection(ctx, projectId, metas)) : undefined;

      // Procore's own totals for the live view, to check the rows read add up to them.
      const summaryRow = asOf ? null : await section("budget_totals_check", errors, () => fetchBudgetSummary(ctx, view.id, projectId));

      // Headline. Profit is given on two bases so the figure and its % always share a contract sum.
      const revisedContract = cur.revised_budget;
      const profit = profitBases(cur);
      const prevProfit = prev ? profitBases(prev) : null;
      const headline = {
        original_contract_sum: round2(cur.original_budget),
        approved_budget_changes: round2(cur.approved_budget_changes),
        approved_variations: round2(cur.approved_variations),
        revised_contract_sum: round2(revisedContract),
        pending_variations: round2(cur.pending_variations),
        forecast_cost_at_completion: round2(cur.estimated_cost_at_completion),
        forecast_to_complete: round2(cur.forecast_to_complete),
        profit_approved: { profit: profit.approved.profit, margin_pct: profit.approved.margin_pct, contract_sum: profit.approved.contract_sum },
        profit_including_pending_variations: {
          profit: profit.including_pending.profit,
          margin_pct: profit.including_pending.margin_pct,
          contract_sum: profit.including_pending.contract_sum,
        },
        forecast_profit_loss: round2(cur.over_under),
        forecast_margin_pct: overUnderMarginPct(cur),
        forecast_profit_loss_basis: profit.procore_basis,
        pending_cost_changes_in_forecast_cost: profit.pending_cost_changes_in_cost,
        ...(prev && prevProfit
          ? {
              previous: {
                revised_contract_sum: round2(prev.revised_budget),
                pending_variations: round2(prev.pending_variations),
                forecast_cost_at_completion: round2(prev.estimated_cost_at_completion),
                profit_approved: prevProfit.approved.profit,
                margin_approved_pct: prevProfit.approved.margin_pct,
                profit_including_pending_variations: prevProfit.including_pending.profit,
                margin_including_pending_pct: prevProfit.including_pending.margin_pct,
                forecast_profit_loss: round2(prev.over_under),
                forecast_margin_pct: overUnderMarginPct(prev),
              },
              movement: {
                revised_contract_sum: round2(cur.revised_budget - prev.revised_budget),
                forecast_cost_at_completion: round2(cur.estimated_cost_at_completion - prev.estimated_cost_at_completion),
                profit_approved: round2(profit.approved.profit - prevProfit.approved.profit),
                profit_including_pending_variations: round2(profit.including_pending.profit - prevProfit.including_pending.profit),
                forecast_profit_loss: round2(cur.over_under - prev.over_under),
              },
            }
          : {}),
        basis:
          "From the budget view, ex GST. revised_contract_sum = revised budget (original budget + approved budget changes + approved variations). " +
          "profit_approved = revised budget less forecast cost at completion, and its % is of the revised budget. " +
          "profit_including_pending_variations adds pending client variations to both the profit and the contract sum. " +
          "forecast_profit_loss is Procore's projected over/(under) column, kept for reference: forecast_profit_loss_basis says which of the two it matches. " +
          profit.note,
      };

      const claimed = claims && !claims.nothing_counted ? claims.claimed_to_date_incl_retention : null;
      const cashPosition = claims
        ? {
            claimed_from_client_incl_retention: claimed,
            costs_to_date: round2(cur.job_to_date),
            cash_position: claimed === null ? null : round2(claimed - cur.job_to_date),
            retention_held_by_client: claimed === null ? null : claims.retention_held_by_client,
            retention_held_from_subcontractors: subInvoices?.retention_held_from_subcontractors ?? null,
            balance_to_claim: claimed === null ? null : round2(revisedContract - claimed),
            balance_to_spend: round2(cur.estimated_cost_at_completion - cur.job_to_date),
            percent_claimed: claimed === null ? null : pct(claimed, revisedContract),
            percent_cost_spent: pct(cur.job_to_date, cur.estimated_cost_at_completion),
            ...(claimed === null ? { not_known: "No client claim in Procore can be counted (see client_claims.warnings), so claimed to date and the cash position are not known. They are not nil." } : {}),
            as_at_claim: claims.latest_claim ? `claim ${claims.latest_claim.number ?? "?"} for the period ${claims.latest_claim.period}` : null,
            basis:
              "Claimed = each head contract's latest counted claim, completed and stored to date including retention (see client_claims). Costs to date = job-to-date costs in the budget" +
              (asOf ? " as at the snapshot" : ", live") +
              ". If the claim is for an earlier month than the costs, the cash position is understated.",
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
      for (const w of (claims?.warnings ?? []).slice(0, 4)) flags.push(w);
      if (reportMonth && !asOf && reportMonth < today.slice(0, 7)) {
        flags.push(`Budget figures are live (today), but claims are cut off at the end of ${reportMonth}. For a like-for-like ${reportMonth} report, use as_of with that month's snapshot.`);
      }

      // Data check: is every register complete, and do the figures add up?
      const roles = resolvedRoles(curTotals.columns);
      const procoreTies = summaryRow ? summaryTie(curTotals.columns, curTotals.ftc, summaryRow) : [];
      const tiedToProcore = summaryTieCoversKeyFigures(procoreTies);
      const ties = [...identityTies(cur, roles), ...procoreTies];
      const failedTies = ties.filter((t) => !t.ok);
      const viewProblems = budgetViewProblems(curTotals.columns);
      // A section that failed before it could report (e.g. the request limit) is in `errors` only.
      const unread = errors.filter((e) => !metas.some((m) => m.section === e.section && m.status === "failed"));
      const linesNotAdding = currentRows.lines.filter((l) => identityTies(figures(l.columns, l.ftc), roles).some((t) => !t.ok)).map((l) => l.code);
      const incomplete = metas.filter((m) => m.status === "partial" || m.status === "failed");
      const dataCheck = {
        complete: !incomplete.length && !unread.length && !viewProblems.length && !currentRows.possiblyTruncated && !previousRows?.possiblyTruncated,
        ...(incomplete.length || unread.length
          ? {
              incomplete_sections: [
                ...incomplete.map((m) => ({ section: m.section, status: m.status, rows_read: m.rows, procore_count: m.procore_total, note: m.note ?? m.error ?? null })),
                ...unread.map((e) => ({ section: e.section, status: "failed", rows_read: 0, procore_count: null, note: e.error.split("\n")[0] })),
              ],
            }
          : {}),
        ...(viewProblems.length ? { budget_view_problems: viewProblems } : {}),
        ties: {
          checked: ties.length,
          all_ok: !failedTies.length && !linesNotAdding.length,
          against_procore_totals: tiedToProcore ? true : asOf ? "not available for snapshots" : false,
          ...(failedTies.length ? { format: "check | expected | actual | difference", failed: failedTies.map(tieLine) } : {}),
          ...(linesNotAdding.length ? { cost_codes_not_adding_up: linesNotAdding.slice(0, 30) } : {}),
        },
        note: "complete = every register was read to its last row. ties = the budget columns add up across and down, and (live only) the cost codes add up to Procore's own budget totals.",
      };
      if (failedTies.length) flags.unshift(`${failedTies.length} budget totals do not add up as expected (first: ${failedTies[0].check}, out by ${fmt(failedTies[0].difference)}). See data_check before quoting figures.`);
      for (const v of viewProblems) flags.unshift(v);
      if (!asOf && !forecast) flags.unshift("Forecast line items could not be read, so recoveries entered as negative forecast are not known. A blank there does not mean none.");
      if (unread.length) flags.unshift(`${unread.length} section${unread.length === 1 ? " was" : "s were"} not read at all: ${unread.map((e) => e.section).join(", ")}. See data_check and section_errors.`);
      if (incomplete.length) flags.unshift(`${incomplete.length} section${incomplete.length === 1 ? " was" : "s were"} not read in full: ${incomplete.map((m) => m.section).join(", ")}. See data_check.`);

      // Checks: figures that can't be right or need a reason, held budget, money to chase.
      const findings = [
        ...budgetChangeChecks({ current: cur.approved_budget_changes, previous: prev ? prev.approved_budget_changes : null }),
        ...forecastChecks(lines, (code) => {
          const l = lineByCode.get(code);
          return {
            notes: l?.forecast_notes ?? null,
            forecastLines: asOf ? null : l?.budget_line_item_id ? (itemsByLine.get(l.budget_line_item_id)?.length ?? 0) : 0,
          };
        }),
      ].sort((a, b) => b.amount - a.amount);
      if (findings.length) {
        flags.unshift(`${findings.length} forecast checks need a look before quoting the result (largest: ${findings[0].code ?? "whole budget"} ${fmt(findings[0].amount)}, ${findings[0].check.replace(/_/g, " ")}). See checks.forecast.`);
      }
      const held = heldBudget(lines);
      const moneyToChase = buildMoneyToChase({
        findings,
        costWithoutRevenue: changeEvents?.cost_without_revenue ?? null,
        oldVariations: variations ? { count: variations.not_yet_approved.over_30_days, value: variations.not_yet_approved.over_30_days_value } : null,
        claimed,
        cur,
        recoveryCodes: recoveryMentions(currentRows.lines.map((l) => ({ code: l.code, notes: l.forecast_notes }))),
      });
      const checks = {
        forecast: {
          count: findings.length,
          format: "check | code | amount | detail",
          rows: findings.slice(0, Math.max(listLimit, 15)).map((f) => [f.check, f.code ?? "", d(f.amount), f.detail].join(" | ")),
          note: "Automatic checks on the budget figures. Each is a question for the PM, not a conclusion.",
        },
        held_budget: {
          codes: held.codes,
          under_budget: held.amount,
          ...(held.previous !== null ? { previous: held.previous } : {}),
          position_without_it: round2(cur.over_under - held.amount),
          position_without_it_approved_only: round2(profit.approved.profit - held.amount),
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
        data_check: dataCheck,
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
        ? await fetchBudgetRows(ctx, { projectId, viewId: view.id, snapshotId: asOf.id })
        : await fetchBudgetRows(ctx, { projectId, viewId: view.id });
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
      const previous = compare ? await fetchBudgetRows(ctx, { projectId, viewId: view.id, snapshotId: compare.id }) : null;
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
