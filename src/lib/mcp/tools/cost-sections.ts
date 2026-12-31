// ─── Cost report sections: complete registers → what the chat tool shows ─────
// Pure. Each function takes every record of a register (from cost-data.ts) and
// returns the summary get_cost_report prints: totals over ALL records, and
// short lists capped for display. The capture tool stores the full records;
// nothing here drops a record from a total.

import { capList } from "../core/result";
import { claimsPosition, isCountableClaim, monthLabel } from "./cost-position";
import type {
  ChangeEventRecord,
  ClientClaimRecord,
  CommitmentRecord,
  EotRecord,
  HeadContractRecord,
  SubInvoiceRecord,
  VariationRecord,
} from "./cost-data";

const r2 = (n: number) => Math.round(n * 100) / 100;
const d = (n: number) => String(Math.round(n));

/** Whole days from an ISO date to `today` (YYYY-MM-DD); null when the date is missing. */
export function ageDays(iso: string | null | undefined, today: string): number | null {
  if (!iso) return null;
  const a = Date.parse(iso.slice(0, 10) + "T00:00:00Z");
  const b = Date.parse(today.slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

// ─── Head contracts ──────────────────────────────────────────────────────────

export function summariseHeadContracts(items: HeadContractRecord[]) {
  return items.map((c) => ({
    id: c.id,
    number: c.number,
    title: c.title,
    status: c.status,
    executed: c.executed,
    original_contract_sum: c.original_contract_sum,
    approved_variations: c.approved_variations,
    revised_contract_sum: c.revised_contract_sum,
    pending_variations: c.pending_variations,
    draft_variations: c.draft_variations,
    claimed_to_date: c.invoiced_to_date,
    paid_to_date: c.payments_to_date,
  }));
}

// ─── Client claims ───────────────────────────────────────────────────────────

const NOT_COUNTED_ROWS = 15;

export function summariseClaims(claims: ClientClaimRecord[], opts: { month?: string | null; today: string }) {
  const pos = claimsPosition(claims, opts);
  const byId = new Map(claims.map((c) => [c.id, c]));
  const counted = pos.contracts.map((c) => (c.counted ? (byId.get(c.counted.id) ?? null) : null)).filter((c): c is ClientClaimRecord => c !== null);
  const countedIds = new Set(counted.map((c) => c.id));
  const main = pos.main?.counted ? (byId.get(pos.main.counted.id) ?? null) : null;
  const sum = (f: (c: ClientClaimRecord) => number) => r2(counted.reduce((s, c) => s + f(c), 0));
  const notCounted = claims
    .filter((c) => !countedIds.has(c.id) && !isCountableClaim(c))
    .sort((a, b) => String(b.period_end ?? "").localeCompare(String(a.period_end ?? "")));
  const later = pos.contracts.flatMap((c) => c.later.filter(isCountableClaim));
  return {
    claims: claims.length,
    report_month: opts.month ?? null,
    head_contracts_with_claims: pos.contracts.length,
    /** True when there are claims but none can be counted: claimed to date is then not known, not nil. */
    nothing_counted: pos.nothing_counted,
    latest_claim: main
      ? {
          head_contract: main.contract_title,
          number: main.number,
          invoice_number: main.invoice_number,
          period: `${main.period_start ?? "?"} to ${main.period_end ?? "?"}`,
          billing_date: main.billing_date,
          status: main.status,
          payment_status: main.payment_status,
          percent_complete: main.percent_complete ?? 0,
          this_period: main.this_period,
          entered_in_procore: main.created_at?.slice(0, 10) ?? null,
        }
      : null,
    contract_sum_to_date: sum((c) => c.contract_sum_to_date),
    claimed_to_date_incl_retention: pos.claimed_to_date,
    retention_held_by_client: pos.retention_held,
    earned_less_retention: sum((c) => c.earned_less_retention),
    balance_to_finish_incl_retention: sum((c) => c.balance_to_finish_incl_retention),
    paid_to_date: pos.paid_to_date,
    by_head_contract: {
      format: "head contract | claims | claim counted | period | status | claimed to date incl. retention | retention | entered in Procore",
      rows: pos.contracts.map((c) =>
        [
          c.title ?? "(untitled)",
          c.claims,
          c.counted ? `claim ${c.counted.number ?? "?"}` : "none counted",
          c.counted ? monthLabel(c.counted.period_end) : "",
          c.counted?.status ?? (c.all_draft ? "all draft" : "none countable"),
          // No claim counted is blank, not nil: nothing is known to have been claimed on this contract.
          c.counted ? d(c.counted.claimed_to_date) : "",
          c.counted ? d(c.counted.retention) : "",
          c.counted?.created_at?.slice(0, 10) ?? "",
        ].join(" | "),
      ),
    },
    draft_or_under_review: {
      total: notCounted.length,
      format: "head contract | claim | period | status | this period | to date",
      rows: notCounted.slice(0, NOT_COUNTED_ROWS).map((c) => [c.contract_title ?? "", c.number ?? "?", monthLabel(c.period_end), c.status ?? "", d(c.this_period), d(c.claimed_to_date)].join(" | ")),
    },
    ...(later.length ? { approved_claims_after_report_month: later.map((c) => `claim ${c.number ?? "?"} for ${monthLabel(c.period_end)}: ${d(c.this_period)} this period`) } : {}),
    warnings: pos.warnings,
    basis:
      "Claimed to date = for each head contract, the latest claim that is not a draft" +
      (pos.cutoff ? ` and is for a period ending on or before ${pos.cutoff}` : "") +
      ": its total completed and stored to date, including retention. Head contracts are added together. Approved claims and claims submitted and under review count; drafts and claims sent back to be revised never do. Paid to date is as recorded in Procore now. Ex GST.",
  };
}

// ─── Head contract variations ────────────────────────────────────────────────

const CO_CLOSED = /approved|void|not_proceeding|no_charge|rejected|terminated/i;

export function summariseVariations(vars: VariationRecord[], limit: number, today: string) {
  const byStatus: Record<string, { count: number; total: number }> = {};
  for (const c of vars) {
    const s = c.status ?? "unknown";
    byStatus[s] ??= { count: 0, total: 0 };
    byStatus[s].count++;
    byStatus[s].total = r2(byStatus[s].total + c.amount);
  }
  const open = vars
    .filter((c) => !CO_CLOSED.test(c.status ?? ""))
    .map((c) => ({ number: c.number, title: c.title, status: c.status, amount: c.amount, created: c.created_at?.slice(0, 10) ?? null, age_days: ageDays(c.created_at, today), due_date: c.due_date }))
    .sort((a, b) => (b.age_days ?? 0) - (a.age_days ?? 0));
  const list = capList(open, limit);
  const old = open.filter((v) => (v.age_days ?? 0) > 30);
  return {
    count: vars.length,
    by_status: byStatus,
    not_yet_approved: {
      total: list.total,
      value: r2(open.reduce((s, v) => s + v.amount, 0)),
      over_30_days: old.length,
      over_30_days_value: r2(old.reduce((s, v) => s + v.amount, 0)),
      format: "number | title | status | amount | created | age days",
      rows: list.items.map((v) => [v.number, v.title, v.status, d(v.amount), v.created, v.age_days].join(" | ")),
    },
  };
}

// ─── Change events ───────────────────────────────────────────────────────────

export function summariseChangeEvents(events: ChangeEventRecord[], limit: number, today: string) {
  const byStatus: Record<string, number> = {};
  for (const e of events) byStatus[e.status ?? "unknown"] = (byStatus[e.status ?? "unknown"] ?? 0) + 1;
  const open = events
    .filter((e) => !/closed|void/i.test(e.status ?? ""))
    .map((e) => ({ number: e.number, title: e.title, status: e.status, type: e.type, cost: e.cost, revenue: e.revenue, created: e.created_at?.slice(0, 10) ?? null, age_days: ageDays(e.created_at, today) }));
  const row = (e: (typeof open)[number]) => [e.number, e.title, e.status, e.type, d(e.cost), d(e.revenue), e.created].join(" | ");
  // Cost with no client revenue against it: either a recovery not yet claimed, or a cost Fleek is wearing.
  const costNoRevenue = open.filter((e) => e.cost > 0.5 && Math.abs(e.revenue) < 0.5).sort((a, b) => b.cost - a.cost);
  const recent = open.filter((e) => (e.age_days ?? 1e9) <= 45).sort((a, b) => (a.age_days ?? 0) - (b.age_days ?? 0));
  const shown = Math.min(limit, 10);
  return {
    count: events.length,
    by_status: byStatus,
    open_count: open.length,
    note: "Change events are often used for allowances and budget moves, so open counts and totals are not exposure on their own. 'cost_without_revenue' is the useful list: costs with no client revenue against them yet.",
    format: "number | title | status | type | cost | revenue | created",
    cost_without_revenue: { count: costNoRevenue.length, total: r2(costNoRevenue.reduce((s, e) => s + e.cost, 0)), rows: costNoRevenue.slice(0, shown).map(row) },
    recent_45_days: { count: recent.length, rows: recent.slice(0, shown).map(row) },
  };
}

// ─── Commitments ─────────────────────────────────────────────────────────────

export function summariseCommitments(all: CommitmentRecord[], limit: number) {
  const live = all.filter((c) => !/void|terminated/i.test(c.status ?? ""));
  const byStatus: Record<string, number> = {};
  for (const c of all) byStatus[c.status ?? "unknown"] = (byStatus[c.status ?? "unknown"] ?? 0) + 1;
  const unsigned = live.filter((c) => c.executed === false).sort((a, b) => b.revised_value - a.revised_value);
  const biggest = live.filter((c) => c.approved_variations !== 0).sort((a, b) => Math.abs(b.approved_variations) - Math.abs(a.approved_variations));
  return {
    count: live.length,
    by_status: byStatus,
    original_value: r2(live.reduce((s, c) => s + c.original_value, 0)),
    approved_variations: r2(live.reduce((s, c) => s + c.approved_variations, 0)),
    revised_value: r2(live.reduce((s, c) => s + c.revised_value, 0)),
    not_executed: {
      total: unsigned.length,
      value: r2(unsigned.reduce((s, c) => s + c.revised_value, 0)),
      format: "number | title | vendor | status | revised value",
      rows: unsigned.slice(0, limit).map((c) => [c.number, c.title, c.vendor, c.status, d(c.revised_value)].join(" | ")),
    },
    largest_variations: {
      total: biggest.length,
      format: "number | title | vendor | original | approved variations | revised",
      rows: biggest.slice(0, limit).map((c) => [c.number, c.title, c.vendor, d(c.original_value), d(c.approved_variations), d(c.revised_value)].join(" | ")),
    },
  };
}

// ─── Subcontractor invoices ──────────────────────────────────────────────────

/** Retention held from subcontractors: the latest invoice that is not a draft, per commitment. */
export function subcontractRetention(reqs: SubInvoiceRecord[]): number {
  const latest = new Map<string, SubInvoiceRecord>();
  for (const r of reqs) {
    if ((r.status ?? "").toLowerCase() === "draft") continue;
    const k = r.commitment_id ?? `none:${r.id}`;
    const prev = latest.get(k);
    if (!prev || (r.number ?? 0) > (prev.number ?? 0)) latest.set(k, r);
  }
  return r2([...latest.values()].reduce((s, r) => s + r.retention, 0));
}

export function summariseSubInvoices(reqs: SubInvoiceRecord[], limit: number) {
  const byStatus: Record<string, { count: number; claimed: number }> = {};
  for (const r of reqs) {
    const s = r.status ?? "unknown";
    byStatus[s] ??= { count: 0, claimed: 0 };
    byStatus[s].count++;
    byStatus[s].claimed = r2(byStatus[s].claimed + r.claimed);
  }
  const pending = reqs.filter((r) => /under_review|revise_and_resubmit|pending|draft/i.test(r.status ?? "")).sort((a, b) => b.claimed - a.claimed);
  return {
    invoices: reqs.length,
    by_status: byStatus,
    retention_held_from_subcontractors: subcontractRetention(reqs),
    awaiting_review: {
      total: pending.length,
      claimed: r2(pending.reduce((s, r) => s + r.claimed, 0)),
      format: "vendor | contract | invoice no. | status | period | claimed | payment due",
      rows: pending
        .slice(0, limit)
        .map((r) => [r.vendor, r.contract_name, r.invoice_number ?? r.number, r.status, `${r.period_start ?? "?"} to ${r.period_end ?? "?"}`, d(r.claimed), d(r.current_payment_due)].join(" | ")),
    },
  };
}

// ─── EOTs and delay notices ──────────────────────────────────────────────────

export function summariseEots(items: EotRecord[], typesChecked: string[]) {
  const row = (e: EotRecord) => [e.type, e.number, e.title, e.status, e.issued, e.due_date].join(" | ");
  const open = (e: EotRecord) => !/closed|void/i.test(e.status ?? "");
  const client = items.filter((e) => !e.is_subcontract);
  const sub = items.filter((e) => e.is_subcontract);
  return {
    types_checked: typesChecked,
    format: "type | number | title | status | issued | due",
    head_contract: { open: client.filter(open).map(row), closed_count: client.filter((e) => !open(e)).length },
    subcontract: {
      open_count: sub.filter(open).length,
      closed_count: sub.filter((e) => !open(e)).length,
      latest_open: sub
        .filter(open)
        .sort((a, b) => String(b.issued).localeCompare(String(a.issued)))
        .slice(0, 5)
        .map(row),
    },
  };
}
