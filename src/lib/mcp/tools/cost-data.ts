// ─── Cost data: every row of each financial register, with a completeness record
// The single place the cost tools read Procore's registers (head contracts,
// client claims, variations, change events, commitments, subcontractor
// invoices, forecast lines, EOT / delay notices, budget changes, direct costs,
// cashflow). Each fetcher:
//   • reads every page (no display caps here: callers cap what they show)
//   • keeps a fixed set of fields per record, money as numbers to the cent
//   • returns a SectionMeta saying whether the read was complete, how many rows
//     it kept and how many Procore said there were
// get_cost_report summarises these for chat; capture_cost_report stores them.
// Read-only.

import type { ToolContext } from "../core/context";
import { describeError } from "../core/errors";
import { parseTotalHeader, RateLimitError, unwrapList, type Query } from "../core/procore-client";
import type { ClaimRecord } from "./cost-position";
import { plainText } from "./shared";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

// ─── Completeness ────────────────────────────────────────────────────────────

export type SectionStatus = "complete" | "partial" | "failed" | "not_applicable";

export interface SectionMeta {
  section: string;
  status: SectionStatus;
  /** Rows kept. */
  rows: number;
  /** Procore's own row count (its `Total` header), when it sent one. */
  procore_total: number | null;
  /** Procore requests this section made. */
  calls: number;
  note?: string;
  error?: string;
}

export interface Fetched<T> {
  items: T[];
  meta: SectionMeta;
}

export interface FetchOptions {
  /** True = skip the response cache, so the data is as Procore has it now and row counts are read. */
  fresh?: boolean;
}

const money = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : 0;
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const moneyOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : money(v));
const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const day = (v: unknown): string | null => (typeof v === "string" && v ? v.slice(0, 10) : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const text = (v: unknown, max = 2000): string | null => (typeof v === "string" ? plainText(v, max) : null);

/**
 * Reads every page of a list. Stops when Procore's row count (its `Total`
 * header) has been reached; with no count, at a short or empty page (on a
 * fresh read the first short page is confirmed by reading one more, in case
 * the server cut the page size down); and when a page repeats the first page
 * or adds nothing new (some endpoints ignore `page`). Reaching `maxPages`
 * first, or ending short of Procore's count, makes the section "partial",
 * never silently short.
 */
export async function fetchAllRows(
  ctx: ToolContext,
  section: string,
  path: string,
  opts: FetchOptions & { query?: Query; perPage?: number; maxPages?: number; idOf?: (r: Row) => unknown } = {},
): Promise<Fetched<Row>> {
  const perPage = opts.perPage ?? 100;
  const maxPages = opts.maxPages ?? 50;
  const idOf = opts.idOf ?? ((r: Row) => r.id);
  const seen = new Map<string, Row>();
  let total: number | null = null;
  let pageSize = perPage;
  let firstPage = "";
  let confirmed = false;
  const confirmEnd = opts.fresh === true || perPage > 100;
  let calls = 0;
  let status: SectionStatus = "complete";
  let note: string | undefined;
  try {
    const procore = await ctx.procore();
    for (let page = 1; ; page++) {
      const body = await procore.get<unknown>(path, {
        query: { ...opts.query, page, per_page: perPage },
        ...(opts.fresh ? { cache: false } : {}),
        onResponse: (h) => {
          total = parseTotalHeader(h) ?? total;
        },
      });
      calls++;
      const rows = unwrapList(body) as Row[] | null;
      if (!rows) {
        if (body !== undefined && body !== null) seen.set("0", body as Row);
        break;
      }
      // An endpoint that ignores `page` sends the same page again: stop, whether or not its rows carry ids.
      const sig = rows.length ? `${rows.length}:${JSON.stringify(rows[0])}:${JSON.stringify(rows[rows.length - 1])}` : "";
      if (page === 1) firstPage = sig;
      else if (sig && sig === firstPage) {
        note = "Procore returns every row on every page for this list; read once.";
        break;
      }
      let added = 0;
      rows.forEach((r, i) => {
        const raw = idOf(r);
        const id = raw === undefined || raw === null ? `p${page}:${i}` : String(raw);
        if (!seen.has(id)) {
          seen.set(id, r);
          added++;
        }
      });
      if (!rows.length) break;
      if (page > 1 && added === 0) break;
      const known: number | null = total;
      if (known !== null) {
        // Procore's own count decides: a short page alone is not proof of the end.
        if (seen.size >= known) break;
      } else if (rows.length < pageSize) {
        // No count from Procore. A short page normally ends the list, but a page
        // size can be silently cut down by the server. Where it matters (a fresh
        // read, or more than 100 asked for) the first short page is taken as the
        // real page size and one more page is read to confirm the end.
        if (!confirmEnd || confirmed) break;
        confirmed = true;
        pageSize = rows.length;
      }
      if (page >= maxPages) {
        status = "partial";
        note = `Stopped after ${maxPages} pages of ${perPage}; more rows may exist.`;
        break;
      }
    }
  } catch (err) {
    if (err instanceof RateLimitError) throw err;
    return { items: [...seen.values()], meta: { section, status: "failed", rows: seen.size, procore_total: total, calls, error: describeError(err).split("\n")[0] } };
  }
  const counted: number | null = total;
  if (counted !== null && seen.size < counted) {
    status = "partial";
    note = `Procore reports ${counted} rows; ${seen.size} were read.`;
  }
  return { items: [...seen.values()], meta: { section, status, rows: seen.size, procore_total: counted, calls, ...(note ? { note } : {}) } };
}

/** Maps rows through `keep`, carrying the meta across with the kept row count. */
function mapFetched<T>(f: Fetched<Row>, keep: (r: Row) => T | null): Fetched<T> {
  const items = f.items.map(keep).filter((x): x is T => x !== null);
  const dropped = f.items.length - items.length;
  const note = dropped ? [f.meta.note, `${dropped} deleted record${dropped === 1 ? "" : "s"} left out.`].filter(Boolean).join(" ") : f.meta.note;
  return { items, meta: { ...f.meta, rows: items.length, ...(note ? { note } : {}) } };
}

/** Worst status of several metas, for a section made of more than one read. */
function mergeMeta(section: string, parts: SectionMeta[], rows: number, extraNote?: string): SectionMeta {
  const order: SectionStatus[] = ["complete", "not_applicable", "partial", "failed"];
  const status = parts.reduce<SectionStatus>((worst, p) => (order.indexOf(p.status) > order.indexOf(worst) ? p.status : worst), "complete");
  const notes = [...parts.map((p) => p.note), extraNote].filter(Boolean) as string[];
  const errors = parts.map((p) => p.error).filter(Boolean) as string[];
  const totals = parts.map((p) => p.procore_total);
  return {
    section,
    status,
    rows,
    procore_total: parts.length === 1 ? totals[0] : null,
    calls: parts.reduce((s, p) => s + p.calls, 0),
    ...(notes.length ? { note: notes.join(" ") } : {}),
    ...(errors.length ? { error: errors.join("; ") } : {}),
  };
}

/** One line for chat when a section is not complete; null when it is. */
export function incompleteNote(meta: SectionMeta): string | null {
  if (meta.status === "complete" || meta.status === "not_applicable") return null;
  return meta.status === "failed" ? `Not read: ${meta.error ?? "unknown error"}` : `Incomplete: ${meta.note ?? "some rows were not read"}`;
}

// ─── Head contracts ──────────────────────────────────────────────────────────

export interface HeadContractRecord {
  id: string;
  number: string | null;
  title: string | null;
  status: string | null;
  executed: boolean | null;
  original_contract_sum: number;
  retention_percent: number | null;
  contract_start_date: string | null;
  contract_estimated_completion_date: string | null;
  substantial_completion_date: string | null;
  actual_completion_date: string | null;
  execution_date: string | null;
  /** From the contract's summary. Null when the summary could not be read. */
  approved_variations: number | null;
  pending_variations: number | null;
  draft_variations: number | null;
  revised_contract_sum: number | null;
  invoiced_to_date: number | null;
  payments_to_date: number | null;
  created_at: string | null;
  updated_at: string | null;
}

const MAX_HEAD_CONTRACTS = 20;

export async function fetchHeadContracts(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<HeadContractRecord>> {
  const list = await fetchAllRows(ctx, "head_contracts", `/rest/v2.0/companies/{company_id}/projects/${projectId}/prime_contracts`, { ...opts, maxPages: 5 });
  if (list.meta.status === "failed") return { items: [], meta: list.meta };
  const procore = await ctx.procore();
  const items: HeadContractRecord[] = [];
  const failed: string[] = [];
  let calls = list.meta.calls;
  for (const c of list.items.slice(0, MAX_HEAD_CONTRACTS)) {
    let summary: Row | null = null;
    try {
      calls++;
      const r = await procore.get<{ data?: Row }>(`/rest/v2.0/companies/{company_id}/projects/${projectId}/prime_contracts/${c.id}/summary`, opts.fresh ? { cache: false } : {});
      summary = r?.data ?? null;
    } catch (err) {
      if (err instanceof RateLimitError) throw err;
      failed.push(String(c.number ?? c.title ?? c.id));
    }
    const original = money(c.grand_total);
    const approved = summary ? money(summary.approved_change_total) : null;
    items.push({
      id: String(c.id),
      number: str(c.number),
      title: str(c.title),
      status: str(c.status),
      executed: bool(c.executed),
      original_contract_sum: original,
      retention_percent: moneyOrNull(c.retainage_percent),
      contract_start_date: day(c.contract_start_date),
      contract_estimated_completion_date: day(c.contract_estimated_completion_date),
      substantial_completion_date: day(c.substantial_completion_date),
      actual_completion_date: day(c.actual_completion_date),
      execution_date: day(c.execution_date),
      approved_variations: approved,
      pending_variations: summary ? money(summary.pending_revised_change_total) : null,
      draft_variations: summary ? money(summary.draft_change_total) : null,
      revised_contract_sum: approved === null ? null : money(original + approved),
      invoiced_to_date: summary ? money(summary.total_invoices_amount) : null,
      payments_to_date: summary ? money(summary.total_payments_amount) : null,
      created_at: str(c.created_at),
      updated_at: str(c.updated_at),
    });
  }
  const notes: string[] = [];
  if (failed.length) notes.push(`Variation and payment totals could not be read for contract ${failed.join(", ")}.`);
  if (list.items.length > MAX_HEAD_CONTRACTS) notes.push(`${list.items.length} head contracts; the first ${MAX_HEAD_CONTRACTS} were read.`);
  const status: SectionStatus = list.meta.status !== "complete" ? list.meta.status : notes.length ? "partial" : "complete";
  return { items, meta: { ...list.meta, status, rows: items.length, calls, ...(notes.length || list.meta.note ? { note: [list.meta.note, ...notes].filter(Boolean).join(" ") } : {}) } };
}

// ─── Client claims ───────────────────────────────────────────────────────────

export interface ClientClaimRecord extends ClaimRecord {
  invoice_number: string | null;
  contract_sum_to_date: number;
  original_contract_sum: number;
  earned_less_retention: number;
  balance_to_finish_incl_retention: number;
  current_payment_due: number;
  updated_at: string | null;
}

export function toClientClaim(a: Row): ClientClaimRecord {
  const g = (a.g702 ?? {}) as Row;
  return {
    id: String(a.id),
    contract_id: a.contract?.id === undefined || a.contract?.id === null ? null : String(a.contract.id),
    contract_title: str(a.contract?.title),
    number: a.number === null || a.number === undefined ? null : Number(a.number),
    invoice_number: str(a.invoice_number),
    status: str(a.status),
    payment_status: str(a.payment_status),
    period_start: day(a.period_start),
    period_end: day(a.period_end),
    billing_date: day(a.billing_date),
    this_period: money(a.total_amount_accrued_this_period),
    claimed_to_date: money(g.total_completed_and_stored_to_date),
    retention: money(g.total_retainage),
    paid: money(a.total_amount_paid),
    percent_complete: moneyOrNull(a.percent_complete),
    contract_sum_to_date: money(g.contract_sum_to_date),
    original_contract_sum: money(g.original_contract_sum),
    earned_less_retention: money(g.total_earned_less_retainage),
    balance_to_finish_incl_retention: money(g.balance_to_finish_including_retainage),
    current_payment_due: money(g.current_payment_due),
    created_at: str(a.created_at),
    updated_at: str(a.updated_at),
  };
}

export async function fetchClientClaims(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<ClientClaimRecord>> {
  const f = await fetchAllRows(ctx, "client_claims", "/rest/v1.0/payment_applications", { ...opts, query: { project_id: projectId } });
  return mapFetched(f, toClientClaim);
}

// ─── Variations (head contract and commitment change orders) ─────────────────

export interface VariationRecord {
  id: string;
  number: string | null;
  revision: number | null;
  title: string | null;
  status: string | null;
  amount: number;
  /** Head contract id, or commitment id for a subcontract variation. */
  contract_id: string | null;
  reason: string | null;
  executed: boolean | null;
  paid: boolean | null;
  created_at: string | null;
  updated_at: string | null;
  reviewed_at: string | null;
  due_date: string | null;
  invoiced_date: string | null;
  paid_date: string | null;
  schedule_impact_days: number | null;
  revised_pc_date: string | null;
  description: string | null;
}

export function toVariation(c: Row): VariationRecord {
  const days = Number(c.schedule_impact_amount);
  return {
    id: String(c.id),
    number: str(c.number),
    revision: c.revision === null || c.revision === undefined ? null : Number(c.revision),
    title: str(typeof c.title === "string" ? c.title.trim() : c.title),
    status: str(c.status),
    amount: money(c.grand_total),
    contract_id: str(c.contract_id),
    reason: str(c.change_order_change_reason?.change_reason),
    executed: bool(c.executed),
    paid: bool(c.paid),
    created_at: str(c.created_at),
    updated_at: str(c.updated_at),
    reviewed_at: str(c.reviewed_at),
    due_date: day(c.due_date),
    invoiced_date: day(c.invoiced_date),
    paid_date: day(c.paid_date),
    schedule_impact_days: c.schedule_impact_amount === null || c.schedule_impact_amount === undefined || !Number.isFinite(days) ? null : days,
    revised_pc_date: day(c.revised_substantial_completion_date),
    description: text(c.description),
  };
}

export async function fetchVariations(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<VariationRecord>> {
  return mapFetched(await fetchAllRows(ctx, "variations", `/rest/v1.0/projects/${projectId}/prime_change_orders`, opts), toVariation);
}

export async function fetchCommitmentVariations(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<VariationRecord>> {
  return mapFetched(await fetchAllRows(ctx, "commitment_variations", `/rest/v1.0/projects/${projectId}/commitment_change_orders`, opts), toVariation);
}

// ─── Change events ───────────────────────────────────────────────────────────

export interface ChangeEventLine {
  id: string;
  description: string | null;
  budget_code: string | null;
  budget_code_description: string | null;
  cost: number;
  revenue: number;
  cost_source: string | null;
  revenue_source: string | null;
  vendor: string | null;
  commitment: string | null;
  revenue_change_order: { number: string | null; title: string | null; status: string | null; amount: number | null } | null;
}

export interface ChangeEventRecord {
  id: string;
  number: string | null;
  title: string | null;
  status: string | null;
  type: string | null;
  reason: string | null;
  scope: string | null;
  head_contract: string | null;
  created_at: string | null;
  updated_at: string | null;
  cost: number;
  revenue: number;
  lines: ChangeEventLine[];
}

const nameOf = (x: unknown): string | null => {
  if (!x || typeof x !== "object") return null;
  const o = x as Row;
  return str(o.name ?? o.title ?? o.number);
};

export function toChangeEvent(e: Row): ChangeEventRecord | null {
  if (e.deleted_at || e.in_recycle_bin) return null;
  const lines: ChangeEventLine[] = ((e.change_items ?? []) as Row[])
    .filter((ci) => !ci.deleted_at)
    .map((ci) => {
      const co = ci.revenue_impact?.change_order as Row | null | undefined;
      const vendor = ci.cost_impact?.vendor as Row | null | undefined;
      const contract = ci.cost_impact?.contract as Row | null | undefined;
      return {
        id: String(ci.id),
        description: text(ci.description, 500),
        budget_code: str(ci.budget_code?.flat_code),
        budget_code_description: str(ci.budget_code?.description),
        cost: money(ci.latest_cost_values?.amount),
        revenue: money(ci.latest_revenue_values?.amount),
        cost_source: str(ci.cost_impact?.source_of_latest_cost),
        revenue_source: str(ci.revenue_impact?.source_of_latest_price),
        vendor: nameOf(vendor?.confirmed) ?? nameOf(vendor?.proposed) ?? nameOf(vendor),
        commitment: nameOf(ci.cost_impact?.commitment) ?? nameOf(contract?.confirmed) ?? nameOf(contract?.proposed),
        revenue_change_order: co ? { number: str(co.number), title: str(co.title), status: str(co.status), amount: moneyOrNull(co.line_item?.amount) } : null,
      };
    });
  return {
    id: String(e.id),
    number: str(e.number),
    title: str(e.title),
    status: str(e.status?.name),
    type: str(e.change_type?.name),
    reason: str(e.change_reason?.change_reason),
    scope: str(e.scope),
    head_contract: str(e.prime_contract_for_estimates?.title),
    created_at: str(e.created_at),
    updated_at: str(e.updated_at),
    cost: money(lines.reduce((s, l) => s + l.cost, 0)),
    revenue: money(lines.reduce((s, l) => s + l.revenue, 0)),
    lines,
  };
}

export async function fetchChangeEvents(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<ChangeEventRecord>> {
  return mapFetched(await fetchAllRows(ctx, "change_events", "/rest/v1.1/change_events", { ...opts, query: { project_id: projectId } }), toChangeEvent);
}

// ─── Commitments ─────────────────────────────────────────────────────────────

export interface CommitmentRecord {
  id: string;
  number: string | null;
  title: string | null;
  type: string | null;
  status: string | null;
  executed: boolean | null;
  vendor_id: string | null;
  vendor: string | null;
  original_value: number;
  approved_variations: number;
  revised_value: number;
  retention_percent: number | null;
  contract_date: string | null;
  start_date: string | null;
  estimated_completion_date: string | null;
  execution_date: string | null;
  signed_contract_received_date: string | null;
  issued_on_date: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export function toCommitment(c: Row): CommitmentRecord {
  const original = money(c.grand_total);
  const approved = money(c.approved_change_orders_amount);
  return {
    id: String(c.id),
    number: str(c.number),
    title: str(typeof c.title === "string" ? c.title.trim() : c.title),
    type: str(c.type),
    status: str(c.status),
    executed: bool(c.executed),
    vendor_id: str(c.vendor?.id),
    vendor: str(c.vendor?.name),
    original_value: original,
    approved_variations: approved,
    revised_value: c.revised_contract_amount === null || c.revised_contract_amount === undefined ? money(original + approved) : money(c.revised_contract_amount),
    retention_percent: moneyOrNull(c.retainage_percent),
    contract_date: day(c.contract_date),
    start_date: day(c.contract_start_date),
    estimated_completion_date: day(c.contract_estimated_completion_date),
    execution_date: day(c.execution_date),
    signed_contract_received_date: day(c.signed_contract_received_date),
    issued_on_date: day(c.issued_on_date),
    created_at: str(c.created_at),
    updated_at: str(c.updated_at),
  };
}

export async function fetchCommitments(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<CommitmentRecord>> {
  const f = await fetchAllRows(ctx, "commitments", `/rest/v2.0/companies/{company_id}/projects/${projectId}/commitment_contracts`, { ...opts, query: { view: "extended" } });
  return mapFetched(f, toCommitment);
}

// ─── Subcontractor invoices ──────────────────────────────────────────────────

export interface SubInvoiceRecord {
  id: string;
  number: number | null;
  invoice_number: string | null;
  status: string | null;
  commitment_id: string | null;
  commitment_type: string | null;
  contract_name: string | null;
  vendor_id: string | null;
  vendor: string | null;
  billing_date: string | null;
  period_start: string | null;
  period_end: string | null;
  submitted_at: string | null;
  payment_date: string | null;
  percent_complete: string | null;
  /** Total claimed on this invoice. */
  claimed: number;
  claimed_to_date: number;
  retention: number;
  current_payment_due: number;
  contract_sum_to_date: number;
  paid_in_full: boolean | null;
  amount_due: number | null;
  final: boolean | null;
  created_at: string | null;
  updated_at: string | null;
}

export function toSubInvoice(r: Row): SubInvoiceRecord {
  const s = (r.summary ?? {}) as Row;
  return {
    id: String(r.id),
    number: r.number === null || r.number === undefined ? null : Number(r.number),
    invoice_number: str(r.invoice_number),
    status: str(r.status),
    commitment_id: str(r.commitment_id),
    commitment_type: str(r.commitment_type),
    contract_name: str(r.contract_name),
    vendor_id: str(r.vendor_id),
    vendor: str(r.vendor_name),
    billing_date: day(r.billing_date),
    period_start: day(r.requisition_start),
    period_end: day(r.requisition_end),
    submitted_at: day(r.submitted_at),
    payment_date: day(r.payment_date),
    percent_complete: str(r.percent_complete),
    claimed: money(r.total_claimed_amount),
    claimed_to_date: money(s.total_completed_and_stored_to_date),
    retention: money(s.total_retainage),
    current_payment_due: money(s.current_payment_due),
    contract_sum_to_date: money(s.contract_sum_to_date),
    paid_in_full: bool(r.payment_summary?.invoice_paid_in_full),
    amount_due: moneyOrNull(r.payment_summary?.invoiced_amount_due),
    final: bool(r.final),
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
  };
}

export async function fetchSubInvoices(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<SubInvoiceRecord>> {
  const f = await fetchAllRows(ctx, "subcontractor_invoices", "/rest/v1.1/requisitions", { ...opts, query: { project_id: projectId }, perPage: 200 });
  return mapFetched(f, toSubInvoice);
}

// ─── Forecast line items ─────────────────────────────────────────────────────

export interface ForecastLineRecord {
  id: string;
  budget_line_item_id: number | null;
  description: string | null;
  quantity: number;
  uom: string | null;
  unit_cost: number;
  amount: number;
  created_at: string | null;
  updated_at: string | null;
}

export function toForecastLine(i: Row): ForecastLineRecord {
  const qty = Number(i.quantity);
  return {
    id: String(i.id),
    budget_line_item_id: i.budget_line_item_id === null || i.budget_line_item_id === undefined ? null : Number(i.budget_line_item_id),
    description: text(i.description, 1000),
    quantity: Number.isFinite(qty) ? qty : 0,
    uom: str(i.uom),
    unit_cost: money(i.unit_cost),
    amount: money(i.amount),
    created_at: str(i.created_at),
    updated_at: str(i.updated_at),
  };
}

export async function fetchForecastLines(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<ForecastLineRecord>> {
  return mapFetched(await fetchAllRows(ctx, "forecast_lines", `/rest/v1.0/projects/${projectId}/manual_forecast_line_items`, opts), toForecastLine);
}

// ─── EOTs and delay notices (correspondence) ─────────────────────────────────

export interface EotRecord {
  id: string;
  type: string;
  tool_id: string;
  is_subcontract: boolean;
  number: string | null;
  title: string | null;
  status: string | null;
  issued: string | null;
  due_date: string | null;
  created_at: string | null;
  closed_at: string | null;
}

const EOT_TOOL = /extension of time|\beot\b|notice of delay|delay notice|\bnod\b/i;
const MAX_EOT_TOOLS = 8;

export async function fetchEots(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<EotRecord> & { types_checked: string[] }> {
  // Correspondence types are company set-up and rarely change, so the cached read is fine.
  const tools = await fetchAllRows(ctx, "eots", "/rest/v1.0/companies/{company_id}/generic_tools", { maxPages: 10 });
  if (tools.meta.status === "failed") return { items: [], meta: tools.meta, types_checked: [] };
  const wanted = tools.items.filter((t) => EOT_TOOL.test(`${t.title} ${t.abbreviation ?? ""}`));
  const metas: SectionMeta[] = [tools.meta];
  const items: EotRecord[] = [];
  for (const t of wanted.slice(0, MAX_EOT_TOOLS)) {
    const f = await fetchAllRows(ctx, "eots", `/rest/v1.0/projects/${projectId}/correspondence_type_items`, { ...opts, query: { "filters[generic_tool_id]": t.id } });
    metas.push(f.meta);
    const type = String(t.title).trim();
    for (const i of f.items) {
      if (i.generic_tool?.id && i.generic_tool.id !== t.id) continue;
      items.push({
        id: String(i.id),
        type,
        tool_id: String(t.id),
        is_subcontract: /subcontract/i.test(type),
        number: i.position === null || i.position === undefined ? null : /[a-z]/i.test(String(i.position)) || !t.abbreviation ? String(i.position) : `${t.abbreviation}-${i.position}`,
        title: str(i.title),
        status: str(i.status),
        issued: day(i.issued_at ?? i.created_at),
        due_date: day(i.due_date),
        created_at: str(i.created_at),
        closed_at: str(i.closed_at),
      });
    }
  }
  const extra = wanted.length > MAX_EOT_TOOLS ? `${wanted.length} EOT / delay notice types; the first ${MAX_EOT_TOOLS} were read.` : undefined;
  const meta = mergeMeta("eots", metas, items.length, extra);
  if (extra && meta.status === "complete") meta.status = "partial";
  if (!wanted.length) {
    meta.status = "not_applicable";
    meta.note = "No EOT or notice of delay correspondence type is set up in Procore.";
  }
  return { items, meta, types_checked: wanted.slice(0, MAX_EOT_TOOLS).map((t) => String(t.title).trim()) };
}

// ─── Budget changes ──────────────────────────────────────────────────────────

export interface BudgetChangeRecord {
  id: string;
  number: string | null;
  title: string | null;
  status: string | null;
  amount: number;
  created_at: string | null;
  updated_at: string | null;
  status_set_at: string | null;
}

export async function fetchBudgetChanges(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<BudgetChangeRecord>> {
  const f = await fetchAllRows(ctx, "budget_changes", `/rest/v1.0/projects/${projectId}/budget_changes`, { ...opts, query: { exclude_custom_fields: true } });
  return mapFetched(f, (b) => ({
    id: String(b.id),
    number: str(b.number),
    title: str(b.title),
    status: str(b.status),
    amount: money(b.amount),
    created_at: str(b.created_at),
    updated_at: str(b.updated_at),
    status_set_at: str(b.status_set_at),
  }));
}

// ─── Direct costs ────────────────────────────────────────────────────────────

export interface DirectCostLine {
  id: string;
  code: string | null;
  description: string | null;
  amount: number;
}

export interface DirectCostRecord {
  id: string;
  type: string | null;
  /** The date on the cost (invoice date). */
  date: string | null;
  received_date: string | null;
  invoice_number: string | null;
  vendor: string | null;
  status: string | null;
  amount: number;
  created_at: string | null;
  updated_at: string | null;
  lines: DirectCostLine[];
}

/** Every direct cost on the project, each with its coded lines. */
export async function fetchDirectCosts(ctx: ToolContext, projectId: number, opts: FetchOptions = {}): Promise<Fetched<DirectCostRecord>> {
  const heads = await fetchAllRows(ctx, "direct_costs", `/rest/v1.1/projects/${projectId}/direct_costs`, { ...opts, perPage: 500 });
  if (heads.meta.status === "failed") return { items: [], meta: heads.meta };
  const lines = await fetchAllRows(ctx, "direct_costs", `/rest/v1.0/projects/${projectId}/direct_costs/line_items`, { ...opts, perPage: 1000 });
  const byHolder = new Map<string, DirectCostLine[]>();
  for (const l of lines.items) {
    const holder = String(l.holder?.id ?? "");
    if (!byHolder.has(holder)) byHolder.set(holder, []);
    byHolder.get(holder)!.push({
      id: String(l.id),
      code: str(l.wbs_code?.flat_code) ?? str(l.cost_code?.full_code),
      description: text(l.description, 300),
      amount: money(l.total_amount ?? l.amount),
    });
  }
  const items: DirectCostRecord[] = heads.items.map((h) => ({
    id: String(h.id),
    type: str(h.direct_cost_type),
    date: day(h.direct_cost_date),
    received_date: day(h.received_date),
    invoice_number: str(h.invoice_number),
    vendor: str(h.vendor_name ?? h.vendor),
    status: str(h.status),
    amount: money(h.grand_total ?? h.amount),
    created_at: str(h.created_at),
    updated_at: str(h.updated_at),
    lines: byHolder.get(String(h.id)) ?? [],
  }));
  const orphans = lines.items.filter((l) => !heads.items.some((h) => String(h.id) === String(l.holder?.id ?? ""))).length;
  // Procore began listing subcontractor invoices as direct costs of type "subcontractor_invoice" (changelog 14 Dec 2026).
  // None appear in Fleek data yet. If they do, say so: the same money is also in the subcontractor invoices register.
  const asInvoices = items.filter((i) => i.type === "subcontractor_invoice").length;
  const notes = [
    orphans ? `${orphans} cost lines belong to a direct cost that was not in the list, so their amounts are missing.` : null,
    asInvoices ? `${asInvoices} direct costs are of type subcontractor_invoice. Check they are not also counted as subcontractor invoices.` : null,
  ].filter(Boolean).join(" ");
  const meta = mergeMeta("direct_costs", [heads.meta, lines.meta], items.length, notes || undefined);
  meta.procore_total = heads.meta.procore_total;
  if (orphans && meta.status === "complete") meta.status = "partial";
  return { items, meta };
}

// ─── Cashflow (advanced forecasting) ─────────────────────────────────────────

export interface CashflowRow {
  view_id: number;
  view: string;
  budget_line_item_id: number | null;
  curve: string | null;
  start_date: string | null;
  end_date: string | null;
  forecast_to_complete: number;
  periods: Array<{ month: string; amount: number }>;
}

const MAX_CASHFLOW_VIEWS = 5;

/** The monthly spread of forecast to complete, from each forecasting budget view. */
export async function fetchCashflow(ctx: ToolContext, projectId: number, views: Array<{ id: number; name: string; role?: string | null }>, opts: FetchOptions = {}): Promise<Fetched<CashflowRow> & { views: string[] }> {
  const forecasting = views.filter((v) => v.role === "forecasting");
  if (!forecasting.length) {
    return { items: [], views: [], meta: { section: "cashflow", status: "not_applicable", rows: 0, procore_total: null, calls: 0, note: "This project has no forecasting budget view, so Procore holds no monthly cashflow." } };
  }
  const metas: SectionMeta[] = [];
  const items: CashflowRow[] = [];
  for (const v of forecasting.slice(0, MAX_CASHFLOW_VIEWS)) {
    const f = await fetchAllRows(ctx, "cashflow", `/rest/v2.0/companies/{company_id}/projects/${projectId}/advanced_forecastings/rows`, {
      ...opts,
      query: { budget_view_id: v.id },
      idOf: (r) => r.budget_line_item_id ?? r.wbs_code_id,
    });
    metas.push(f.meta);
    for (const r of f.items) {
      items.push({
        view_id: v.id,
        view: v.name,
        budget_line_item_id: r.budget_line_item_id === null || r.budget_line_item_id === undefined ? null : Number(r.budget_line_item_id),
        curve: str(r.curve),
        start_date: day(r.start_date),
        end_date: day(r.end_date),
        forecast_to_complete: money(r.forecast_to_complete),
        periods: ((r.periods ?? []) as Row[]).map((p) => ({ month: String(p.period_date ?? "").slice(0, 7), amount: money(p.amount) })),
      });
    }
  }
  const extra = forecasting.length > MAX_CASHFLOW_VIEWS ? `${forecasting.length} forecasting views; the first ${MAX_CASHFLOW_VIEWS} were read.` : undefined;
  const meta = mergeMeta("cashflow", metas, items.length, extra);
  if (extra && meta.status === "complete") meta.status = "partial";
  if (meta.status === "complete" && items.every((r) => !r.periods.length)) meta.note = "No row has a monthly spread: the project is not spreading its forecast in Procore.";
  return { items, meta, views: forecasting.slice(0, MAX_CASHFLOW_VIEWS).map((v) => v.name) };
}
