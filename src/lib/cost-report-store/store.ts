// ─── Cost report store (Supabase) ────────────────────────────────────────────
// Saves and reads the monthly cost reports captured from Procore. Tables are in
// supabase/migrations/20261231000001_cost_reports.sql. Holdpoint's own data
// only: nothing here touches Procore.
//
// A report is saved whole or not at all. Its row is written first with the
// status "saving", which every read here leaves out; only after its cost codes
// and registers are saved, counted and added up against the header does it
// become a draft. If anything fails the row is removed again (its lines and
// registers go with it), and a row left at "saving" by a crash is never shown
// and is cleared by the next capture of that month.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { CostCapture, RegisterName } from "../mcp/tools/cost-capture";

function db(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
}

/** Thrown for any storage failure, with a message safe to show the user. */
export class CostStoreError extends Error {
  constructor(message: string, readonly hint?: string) {
    super(message);
    this.name = "CostStoreError";
  }
}

const MISSING_TABLE = /relation .* does not exist|could not find the table|schema cache|PGRST205|42P01/i;

function fail(what: string, error: { message?: string; code?: string } | null): never {
  const msg = `${error?.code ?? ""} ${error?.message ?? ""}`;
  if (MISSING_TABLE.test(msg)) {
    throw new CostStoreError(
      "The cost report tables are not in the database yet.",
      "Run supabase/migrations/20261231000001_cost_reports.sql in the Supabase SQL Editor, then try again.",
    );
  }
  throw new CostStoreError(`${what} failed: ${error?.message ?? "unknown database error"}`);
}

const PAGE = 1000;
const INSERT_CHUNK = 250;

export interface ReportHeader {
  id: string;
  project_id: number;
  project_name: string | null;
  project_number: string | null;
  report_month: string;
  version: number;
  status: "draft" | "final" | "superseded";
  source: "live" | "snapshot";
  as_of_snapshot_name: string | null;
  compare_snapshot_name: string | null;
  captured_at: string;
  captured_by: string | null;
  complete: boolean;
  revised_budget: number | null;
  pending_variations: number | null;
  forecast_final_cost: number | null;
  job_to_date: number | null;
  profit_approved: number | null;
  margin_approved_pct: number | null;
  profit_incl_pending: number | null;
  margin_incl_pending_pct: number | null;
  claimed_to_date: number | null;
  retention_held: number | null;
  cash_position: number | null;
}

const HEADER_COLUMNS =
  "id, project_id, project_name, project_number, report_month, version, status, source, as_of_snapshot_name, compare_snapshot_name, captured_at, captured_by, complete, " +
  "revised_budget, pending_variations, forecast_final_cost, job_to_date, profit_approved, margin_approved_pct, profit_incl_pending, margin_incl_pending_pct, claimed_to_date, retention_held, cash_position";

/** Numeric columns come back from PostgREST as numbers or strings depending on size; make them numbers. */
function toHeader(r: Record<string, unknown>): ReportHeader {
  const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    id: String(r.id),
    project_id: Number(r.project_id),
    project_name: (r.project_name as string | null) ?? null,
    project_number: (r.project_number as string | null) ?? null,
    report_month: String(r.report_month),
    version: Number(r.version),
    status: r.status as ReportHeader["status"],
    source: r.source as ReportHeader["source"],
    as_of_snapshot_name: (r.as_of_snapshot_name as string | null) ?? null,
    compare_snapshot_name: (r.compare_snapshot_name as string | null) ?? null,
    captured_at: String(r.captured_at),
    captured_by: (r.captured_by as string | null) ?? null,
    complete: r.complete === true,
    revised_budget: n(r.revised_budget),
    pending_variations: n(r.pending_variations),
    forecast_final_cost: n(r.forecast_final_cost),
    job_to_date: n(r.job_to_date),
    profit_approved: n(r.profit_approved),
    margin_approved_pct: n(r.margin_approved_pct),
    profit_incl_pending: n(r.profit_incl_pending),
    margin_incl_pending_pct: n(r.margin_incl_pending_pct),
    claimed_to_date: n(r.claimed_to_date),
    retention_held: n(r.retention_held),
    cash_position: n(r.cash_position),
  };
}

/** Stored reports, newest month first. Optionally for one project and/or one month. */
export async function listReports(companyId: string, filter: { projectId?: number; month?: string; limit?: number } = {}): Promise<ReportHeader[]> {
  const out: ReportHeader[] = [];
  const cap = Math.min(Math.max(filter.limit ?? 200, 1), 2000);
  for (let from = 0; out.length < cap; from += PAGE) {
    let q = db().from("cost_reports").select(HEADER_COLUMNS).eq("company_id", companyId).neq("status", "saving");
    if (filter.projectId !== undefined) q = q.eq("project_id", filter.projectId);
    if (filter.month) q = q.eq("report_month", filter.month);
    const { data, error } = await q
      .order("report_month", { ascending: false })
      .order("project_id", { ascending: true })
      .order("version", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) fail("Reading the stored cost reports", error);
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    out.push(...rows.map(toHeader));
    if (rows.length < PAGE) break;
  }
  return out.slice(0, cap);
}

export interface SavedCapture {
  id: string;
  version: number;
  lines: number;
  registers: Record<string, number>;
}

function headerRow(companyId: string, c: CostCapture, version: number, by: { email: string | null; procoreUserId: string | null }, skillVersion: string | null) {
  const f = c.totals.figures;
  const cash = c.derived.cash_position as { claimed_from_client_incl_retention?: number; retention_held_by_client?: number; cash_position?: number } | undefined;
  return {
    company_id: companyId,
    project_id: c.project.id,
    project_name: c.project.name,
    project_number: c.project.number,
    report_month: c.report_month,
    version,
    // Not a draft until its rows are saved and checked (see saveCapture).
    status: "saving",
    source: c.source,
    budget_view_id: c.budget_view.id,
    budget_view_name: c.budget_view.name,
    as_of_snapshot_id: c.as_of_snapshot?.id ?? null,
    as_of_snapshot_name: c.as_of_snapshot?.name ?? null,
    compare_snapshot_id: c.compare_snapshot?.id ?? null,
    compare_snapshot_name: c.compare_snapshot?.name ?? null,
    captured_at: c.captured_at,
    captured_by: by.email,
    captured_by_procore_user_id: by.procoreUserId,
    capture_schema: c.schema,
    skill_version: skillVersion,
    complete: false,
    revised_budget: f.revised_budget,
    pending_variations: f.pending_variations,
    forecast_final_cost: f.estimated_cost_at_completion,
    job_to_date: f.job_to_date,
    profit_approved: c.profit.approved.profit,
    margin_approved_pct: c.profit.approved.margin_pct,
    profit_incl_pending: c.profit.including_pending.profit,
    margin_incl_pending_pct: c.profit.including_pending.margin_pct,
    claimed_to_date: cash?.claimed_from_client_incl_retention ?? null,
    retention_held: cash?.retention_held_by_client ?? null,
    cash_position: cash?.cash_position ?? null,
    headline: c.headline,
    totals: { current: c.totals, previous: c.previous_totals, profit: c.profit, previous_profit: c.previous_profit, snapshots: c.snapshots },
    derived: c.derived,
    program: c.program,
    completeness: c.completeness,
  };
}

function lineRows(reportId: string, c: CostCapture) {
  return c.lines.map((l) => ({
    report_id: reportId,
    seq: l.seq,
    code: l.code,
    description: l.description,
    budget_line_item_id: l.budget_line_item_id,
    budgeted: l.budgeted,
    line_status: l.status,
    original_budget: l.figures.original_budget,
    approved_budget_changes: l.figures.approved_budget_changes,
    approved_variations: l.figures.approved_variations,
    revised_budget: l.figures.revised_budget,
    pending_variations: l.figures.pending_variations,
    pending_cost_changes: l.figures.pending_cost_changes,
    committed: l.figures.committed,
    direct_costs: l.figures.direct_costs,
    job_to_date: l.figures.job_to_date,
    forecast_to_complete: l.figures.forecast_to_complete,
    forecast_final_cost: l.figures.estimated_cost_at_completion,
    over_under: l.figures.over_under,
    prev_revised_budget: l.previous?.figures.revised_budget ?? null,
    prev_job_to_date: l.previous?.figures.job_to_date ?? null,
    prev_forecast_to_complete: l.previous?.figures.forecast_to_complete ?? null,
    prev_forecast_final_cost: l.previous?.figures.estimated_cost_at_completion ?? null,
    prev_over_under: l.previous?.figures.over_under ?? null,
    columns: l.columns,
    previous_columns: l.previous?.columns ?? null,
    forecast_notes: l.forecast_notes,
    forecast_lines: l.forecast_lines,
    detail: { unbudgeted_reason: l.unbudgeted_reason, forecast_strategy: l.forecast_strategy, adds_up: l.adds_up },
  }));
}

function registerRows(reportId: string, c: CostCapture) {
  const rows: Array<{ report_id: string; register: string; seq: number; item_key: string | null; data: unknown }> = [];
  for (const [register, items] of Object.entries(c.registers) as Array<[RegisterName, unknown[]]>) {
    items.forEach((item, i) => {
      const id = (item as { id?: unknown })?.id;
      rows.push({ report_id: reportId, register, seq: i + 1, item_key: id === undefined || id === null ? null : String(id), data: item });
    });
  }
  return rows;
}

async function insertChunks(client: SupabaseClient, table: string, rows: unknown[]) {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error } = await client.from(table).insert(rows.slice(i, i + INSERT_CHUNK));
    if (error) fail(`Saving to ${table}`, error);
  }
}

/** The numbers of rows a capture should save, for checking against what was read back. */
export function expectedCounts(c: CostCapture): { lines: number; registers: Record<string, number> } {
  return { lines: c.lines.length, registers: Object.fromEntries(Object.entries(c.registers).map(([k, v]) => [k, v.length])) };
}

interface ReadBack {
  lines: number;
  registers: Record<string, number>;
  /** Sums of the saved cost codes, in cents. */
  sums: { revised_budget: number; forecast_final_cost: number; over_under: number };
}

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

/** What is actually in the database for a report: row counts, and what its cost codes add up to. */
export async function readBackCounts(reportId: string): Promise<ReadBack> {
  const client = db();
  const sums = { revised_budget: 0, forecast_final_cost: 0, over_under: 0 };
  let lines = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.from("cost_report_lines").select("revised_budget, forecast_final_cost, over_under").eq("report_id", reportId).order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (error) fail("Reading back the saved cost codes", error);
    for (const r of data ?? []) {
      lines++;
      sums.revised_budget += cents(r.revised_budget);
      sums.forecast_final_cost += cents(r.forecast_final_cost);
      sums.over_under += cents(r.over_under);
    }
    if ((data ?? []).length < PAGE) break;
  }
  const registers: Record<string, number> = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error: e2 } = await client.from("cost_report_registers").select("register").eq("report_id", reportId).order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (e2) fail("Reading back the saved registers", e2);
    for (const r of data ?? []) registers[r.register as string] = (registers[r.register as string] ?? 0) + 1;
    if ((data ?? []).length < PAGE) break;
  }
  return { lines, registers, sums };
}

/** Differences between what a capture should have saved and what is in the database. Empty = saved in full. */
export function readBackProblems(c: CostCapture, saved: ReadBack): string[] {
  const want = expectedCounts(c);
  const out: string[] = [];
  if (saved.lines !== want.lines) out.push(`cost codes: ${saved.lines} saved of ${want.lines}`);
  for (const register of new Set([...Object.keys(want.registers), ...Object.keys(saved.registers)])) {
    const a = saved.registers[register] ?? 0;
    const b = want.registers[register] ?? 0;
    if (a !== b) out.push(`${register}: ${a} saved of ${b}`);
  }
  const sum = (pick: (l: CostCapture["lines"][number]) => number) => c.lines.reduce((s, l) => s + cents(pick(l)), 0);
  const checks: Array<[string, number, number]> = [
    ["revised budget", sum((l) => l.figures.revised_budget), saved.sums.revised_budget],
    ["forecast final cost", sum((l) => l.figures.estimated_cost_at_completion), saved.sums.forecast_final_cost],
    ["over/(under)", sum((l) => l.figures.over_under), saved.sums.over_under],
  ];
  for (const [what, expected, actual] of checks) {
    if (expected !== actual) out.push(`${what}: the saved cost codes add up to ${(actual / 100).toFixed(2)}, not ${(expected / 100).toFixed(2)}`);
  }
  return out;
}

/** A "saving" row older than this was left by a capture that died part way. */
const STALE_SAVING_MS = 15 * 60_000;

/**
 * Saves a capture as a new draft version for its project and month. Never
 * overwrites: an existing report for the month is left as it is. The report
 * only becomes a draft once every row is saved and read back; otherwise it is
 * removed and an error is thrown.
 */
export async function saveCapture(
  companyId: string,
  c: CostCapture,
  by: { email: string | null; procoreUserId: string | null },
  skillVersion: string | null = null,
): Promise<SavedCapture> {
  const client = db();

  // Clear what an earlier capture of this month left behind when it died part way.
  const { error: e0 } = await client
    .from("cost_reports")
    .delete()
    .eq("company_id", companyId)
    .eq("project_id", c.project.id)
    .eq("report_month", c.report_month)
    .eq("status", "saving")
    .lt("captured_at", new Date(Date.now() - STALE_SAVING_MS).toISOString());
  if (e0) fail("Clearing an unfinished earlier save", e0);

  let reportId: string | null = null;
  let version = 0;
  for (let attempt = 0; attempt < 3 && !reportId; attempt++) {
    const { data: latest, error: e1 } = await client
      .from("cost_reports")
      .select("version")
      .eq("company_id", companyId)
      .eq("project_id", c.project.id)
      .eq("report_month", c.report_month)
      .order("version", { ascending: false })
      .limit(1);
    if (e1) fail("Checking for earlier versions", e1);
    version = Number(latest?.[0]?.version ?? 0) + 1;
    const { data, error } = await client.from("cost_reports").insert(headerRow(companyId, c, version, by, skillVersion)).select("id").single();
    if (error) {
      // Another capture took this version number at the same moment: take the next one.
      if (error.code === "23505") continue;
      fail("Saving the cost report", error);
    }
    reportId = String(data!.id);
  }
  if (!reportId) throw new CostStoreError("Could not save the cost report: another capture for the same month kept taking the version number.", "Try again in a moment.");
  const id = reportId;

  try {
    await insertChunks(client, "cost_report_lines", lineRows(id, c));
    await insertChunks(client, "cost_report_registers", registerRows(id, c));
    const saved = await readBackCounts(id);
    const problems = readBackProblems(c, saved);
    if (problems.length) throw new CostStoreError(`The capture did not save in full (${problems.join("; ")}).`);
    // Everything is in and adds up: make it a draft.
    const { data: flipped, error: e3 } = await client.from("cost_reports").update({ status: "draft", complete: c.completeness.complete }).eq("id", id).eq("status", "saving").select("id");
    if (e3) fail("Finishing the save", e3);
    if (!flipped?.length) throw new CostStoreError("The capture could not be marked as saved.");
    return { id, version, lines: saved.lines, registers: saved.registers };
  } catch (err) {
    // All or nothing: remove the report row (its lines and registers cascade).
    const { error: e4 } = await client.from("cost_reports").delete().eq("id", id).eq("status", "saving");
    const base = err instanceof CostStoreError ? err : new CostStoreError(err instanceof Error ? err.message : String(err));
    throw new CostStoreError(
      base.message,
      e4
        ? `Nothing was kept as a report, but the unfinished rows could not be removed (${e4.message}). They are hidden from every read and are cleared by the next capture of this month.`
        : (base.hint ?? "Nothing was kept. Try again; if it repeats, check the Supabase logs."),
    );
  }
}

export interface StoredReport {
  header: ReportHeader;
  headline: Record<string, unknown>;
  totals: Record<string, unknown>;
  derived: Record<string, unknown>;
  program: unknown;
  completeness: Record<string, unknown>;
  analysis: unknown;
  budget_view_name: string | null;
}

/** One stored report: by id, a given version, or for a project and month the final version if there is one, else the latest. */
export async function getReport(companyId: string, sel: { id?: string; projectId?: number; month?: string; version?: number }): Promise<StoredReport | null> {
  const read = async (finalOnly: boolean) => {
    let q = db().from("cost_reports").select(`${HEADER_COLUMNS}, headline, totals, derived, program, completeness, analysis, budget_view_name`).eq("company_id", companyId).neq("status", "saving");
    if (sel.id) q = q.eq("id", sel.id);
    else {
      if (sel.projectId === undefined || !sel.month) throw new CostStoreError("Give a report id, or a project and month.");
      q = q.eq("project_id", sel.projectId).eq("report_month", sel.month);
      if (sel.version !== undefined) q = q.eq("version", sel.version);
      else if (finalOnly) q = q.eq("status", "final");
    }
    const { data, error } = await q.order("version", { ascending: false }).limit(1);
    if (error) fail("Reading the stored cost report", error);
    return (data?.[0] ?? null) as unknown as Record<string, unknown> | null;
  };
  // With no version asked for, the final version of the month wins over a later draft.
  const r = (sel.id || sel.version !== undefined ? null : await read(true)) ?? (await read(false));
  if (!r) return null;
  return {
    header: toHeader(r),
    headline: (r.headline ?? {}) as Record<string, unknown>,
    totals: (r.totals ?? {}) as Record<string, unknown>,
    derived: (r.derived ?? {}) as Record<string, unknown>,
    program: r.program ?? null,
    completeness: (r.completeness ?? {}) as Record<string, unknown>,
    analysis: r.analysis ?? null,
    budget_view_name: (r.budget_view_name as string | null) ?? null,
  };
}

/** The standard figures of a cost code, to the cent. */
export interface StoredFigures {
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
  forecast_final_cost: number;
  over_under: number;
}

export interface StoredLine extends StoredFigures {
  seq: number;
  code: string;
  description: string | null;
  /** "removed": in the comparison but gone from the budget at capture. "new": not in the comparison. */
  status: "current" | "new" | "removed";
  budgeted: boolean | null;
  /** Procore's id for the budget line. Tells two lines with the same code apart from month to month. */
  budget_line_item_id: number | null;
  /** Last month's figures (the comparison snapshot). Null when the capture had no comparison. */
  prev_revised_budget: number | null;
  prev_job_to_date: number | null;
  prev_forecast_to_complete: number | null;
  prev_forecast_final_cost: number | null;
  prev_over_under: number | null;
  /** Every column of the budget view by its Procore name. */
  columns: Record<string, number>;
  forecast_notes: string | null;
  forecast_lines: unknown[];
}

const LINE_COLUMNS =
  "seq, code, description, line_status, budgeted, budget_line_item_id, original_budget, approved_budget_changes, approved_variations, revised_budget, pending_variations, pending_cost_changes, committed, direct_costs, job_to_date, forecast_to_complete, forecast_final_cost, over_under, " +
  "prev_revised_budget, prev_job_to_date, prev_forecast_to_complete, prev_forecast_final_cost, prev_over_under, columns, forecast_notes, forecast_lines";

/** Every cost code of a stored report, in code order. */
export async function getReportLines(reportId: string): Promise<StoredLine[]> {
  const out: StoredLine[] = [];
  const n = (v: unknown) => Number(v ?? 0);
  const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from("cost_report_lines").select(LINE_COLUMNS).eq("report_id", reportId).order("seq", { ascending: true }).range(from, from + PAGE - 1);
    if (error) fail("Reading the stored cost codes", error);
    for (const r of (data ?? []) as unknown as Record<string, unknown>[]) {
      out.push({
        seq: Number(r.seq),
        code: String(r.code),
        description: (r.description as string | null) ?? null,
        status: r.line_status === "new" || r.line_status === "removed" ? r.line_status : "current",
        budgeted: (r.budgeted as boolean | null) ?? null,
        budget_line_item_id: nn(r.budget_line_item_id),
        original_budget: n(r.original_budget),
        approved_budget_changes: n(r.approved_budget_changes),
        approved_variations: n(r.approved_variations),
        revised_budget: n(r.revised_budget),
        pending_variations: n(r.pending_variations),
        pending_cost_changes: n(r.pending_cost_changes),
        committed: n(r.committed),
        direct_costs: n(r.direct_costs),
        job_to_date: n(r.job_to_date),
        forecast_to_complete: n(r.forecast_to_complete),
        forecast_final_cost: n(r.forecast_final_cost),
        over_under: n(r.over_under),
        prev_revised_budget: nn(r.prev_revised_budget),
        prev_job_to_date: nn(r.prev_job_to_date),
        prev_forecast_to_complete: nn(r.prev_forecast_to_complete),
        prev_forecast_final_cost: nn(r.prev_forecast_final_cost),
        prev_over_under: nn(r.prev_over_under),
        columns: (r.columns ?? {}) as Record<string, number>,
        forecast_notes: (r.forecast_notes as string | null) ?? null,
        forecast_lines: (r.forecast_lines ?? []) as unknown[],
      });
    }
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

/** Records of one register of a stored report, in the order captured. */
export async function getRegister(reportId: string, register: string, offset = 0, limit = 200): Promise<{ total: number; items: unknown[] }> {
  const { data, error, count } = await db()
    .from("cost_report_registers")
    .select("data", { count: "exact" })
    .eq("report_id", reportId)
    .eq("register", register)
    .order("seq", { ascending: true })
    .range(offset, offset + Math.min(Math.max(limit, 1), PAGE) - 1);
  if (error) fail(`Reading the stored ${register} register`, error);
  return { total: count ?? 0, items: (data ?? []).map((r) => r.data) };
}

// ─── Report files (private bucket) ───────────────────────────────────────────
// The built Excel and Word files. The bytes are in the private "cost-reports"
// bucket: there are no public or signed links, a download always goes through
// a server route after its permission check.

const BUCKET = "cost-reports";

export interface StoredFile {
  id: string;
  report_id: string;
  kind: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number | null;
  sha256: string | null;
  created_at: string;
  created_by: string | null;
}

const FILE_COLUMNS = "id, report_id, kind, file_name, mime_type, size_bytes, sha256, created_at, created_by";

const toFile = (r: Record<string, unknown>): StoredFile => ({
  id: String(r.id),
  report_id: String(r.report_id),
  kind: String(r.kind),
  file_name: String(r.file_name),
  mime_type: (r.mime_type as string | null) ?? null,
  size_bytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes),
  sha256: (r.sha256 as string | null) ?? null,
  created_at: String(r.created_at),
  created_by: (r.created_by as string | null) ?? null,
});

/** Files built for a report, newest first. */
export async function listFiles(reportId: string): Promise<StoredFile[]> {
  const { data, error } = await db().from("cost_report_files").select(FILE_COLUMNS).eq("report_id", reportId).order("created_at", { ascending: false }).limit(200);
  if (error) fail("Reading the report's files", error);
  return ((data ?? []) as unknown as Record<string, unknown>[]).map(toFile);
}

/** Saves one built file: the bytes to the private bucket, then its row. If the row fails, the bytes are removed again. */
export async function saveFile(
  report: ReportHeader,
  companyId: string,
  file: { kind: string; name: string; mime: string; buffer: Buffer; sha256: string },
  createdBy: string | null,
  batch: string,
): Promise<StoredFile> {
  const client = db();
  // Storage keys must be plain ASCII; the real name is kept in the row.
  const safe = file.name.replace(/[^A-Za-z0-9._ -]/g, "_");
  const storagePath = `${companyId}/${report.project_id}/${report.report_month}/v${report.version}/${batch}/${safe}`;
  const up = await client.storage.from(BUCKET).upload(storagePath, file.buffer, { contentType: file.mime, upsert: false });
  if (up.error) throw new CostStoreError(`Saving ${file.name} failed: ${up.error.message}`, "Check that the private 'cost-reports' bucket exists (it is created by the cost reports migration).");
  const { data, error } = await client
    .from("cost_report_files")
    .insert({ report_id: report.id, kind: file.kind, file_name: file.name, storage_path: storagePath, mime_type: file.mime, size_bytes: file.buffer.length, sha256: file.sha256, created_by: createdBy })
    .select(FILE_COLUMNS)
    .single();
  if (error) {
    await client.storage.from(BUCKET).remove([storagePath]);
    fail(`Recording ${file.name}`, error);
  }
  return toFile(data as unknown as Record<string, unknown>);
}

/**
 * Takes back files saved by a build that then failed part way, so a report is
 * never left with half a pack (a new workbook beside an older Word report).
 * Best effort: returns what could not be removed.
 */
export async function removeFiles(reportId: string, fileIds: string[]): Promise<string[]> {
  if (!fileIds.length) return [];
  const client = db();
  const { data, error } = await client.from("cost_report_files").select("id, file_name, storage_path").eq("report_id", reportId).in("id", fileIds);
  if (error) return fileIds;
  const rows = (data ?? []) as unknown as Array<{ id: string; file_name: string; storage_path: string }>;
  const left: string[] = [];
  for (const row of rows) {
    const del = await client.from("cost_report_files").delete().eq("id", row.id).eq("report_id", reportId);
    if (del.error) {
      left.push(row.file_name);
      continue;
    }
    await client.storage.from(BUCKET).remove([row.storage_path]);
  }
  return left;
}

/** One file's row and bytes, only if its report belongs to the company. Null when there is no such file. */
export async function readFile(companyId: string, fileId: string): Promise<{ file: StoredFile; bytes: Buffer } | null> {
  const client = db();
  const { data, error } = await client.from("cost_report_files").select(`${FILE_COLUMNS}, storage_path, cost_reports!inner(company_id)`).eq("id", fileId).eq("cost_reports.company_id", companyId).limit(1);
  if (error) fail("Reading the file", error);
  const row = (data?.[0] ?? null) as unknown as (Record<string, unknown> & { storage_path: string }) | null;
  if (!row) return null;
  const dl = await client.storage.from(BUCKET).download(row.storage_path);
  if (dl.error || !dl.data) throw new CostStoreError(`The file could not be read from storage: ${dl.error?.message ?? "no data"}`);
  return { file: toFile(row), bytes: Buffer.from(await dl.data.arrayBuffer()) };
}

/** How many records of each register a stored report holds. */
export async function registerCounts(reportId: string): Promise<Record<string, number>> {
  const registers: Record<string, number> = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from("cost_report_registers").select("register").eq("report_id", reportId).order("id", { ascending: true }).range(from, from + PAGE - 1);
    if (error) fail("Counting the stored registers", error);
    for (const r of data ?? []) registers[r.register as string] = (registers[r.register as string] ?? 0) + 1;
    if ((data ?? []).length < PAGE) break;
  }
  return registers;
}
