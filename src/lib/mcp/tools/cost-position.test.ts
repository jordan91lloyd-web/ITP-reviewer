import { describe, expect, it } from "vitest";
import { claimsPosition, identityTies, monthEnd, monthLabel, overUnderBasis, overUnderMarginPct, profitBases, summaryTie, summaryTieCoversKeyFigures, type ClaimRecord } from "./cost-position";
import type { LineFigures } from "./financials";
import { summariseClaims, subcontractRetention, summariseVariations, ageDays } from "./cost-sections";
import { toClientClaim, toChangeEvent, toCommitment, toVariation, type SubInvoiceRecord } from "./cost-data";

// Blair St, live budget totals on 31 Dec 2026 (Procore's own summary row).
const BLAIR: LineFigures = {
  original_budget: 7875760.13,
  approved_budget_changes: 1015706.08,
  approved_variations: 1782440.1,
  revised_budget: 10673906.31,
  pending_variations: 142973.85,
  pending_cost_changes: 2000,
  committed: 5692313.12,
  direct_costs: 2631354.74,
  job_to_date: 6767110.7,
  forecast_to_complete: 2208666.88,
  estimated_cost_at_completion: 10534334.74,
  over_under: 282545.42,
};
const ALL_ROLES = new Set(Object.keys(BLAIR) as Array<keyof LineFigures>);

describe("profitBases", () => {
  it("gives profit on approved figures and including pending variations, each with its own contract sum", () => {
    const p = profitBases(BLAIR);
    expect(p.approved).toEqual({ contract_sum: 10673906.31, forecast_final_cost: 10534334.74, profit: 139571.57, margin_pct: 1.31 });
    expect(p.including_pending.contract_sum).toBe(10816880.16);
    expect(p.including_pending.profit).toBe(282545.42);
    expect(p.including_pending.margin_pct).toBe(2.61);
    expect(p.procore_basis).toBe("includes_pending_variations");
    expect(p.pending_cost_changes_in_cost).toBe(2000);
  });

  it("never pairs the including-pending profit with the approved contract sum", () => {
    // The old headline did 282,545 ÷ 10,673,906 = 2.65%. Neither basis gives that.
    const p = profitBases(BLAIR);
    expect(overUnderMarginPct(BLAIR)).toBe(2.61);
    expect(p.approved.margin_pct).not.toBe(2.65);
    expect(p.including_pending.margin_pct).not.toBe(2.65);
  });

  it("detects a view whose over/(under) is on approved figures only", () => {
    const f = { ...BLAIR, over_under: 139571.57 };
    expect(overUnderBasis(f)).toBe("approved_only");
    expect(overUnderMarginPct(f)).toBe(1.31);
  });

  it("says so when there are no pending variations, and when the column matches neither basis", () => {
    expect(overUnderBasis({ ...BLAIR, pending_variations: 0, over_under: 139571.57 })).toBe("no_pending_variations");
    expect(overUnderBasis({ ...BLAIR, over_under: 500000 })).toBe("unknown");
    expect(profitBases({ ...BLAIR, over_under: 500000 }).note).toMatch(/matches neither/);
  });

  it("handles a loss and a zero contract sum", () => {
    const loss = profitBases({ ...BLAIR, estimated_cost_at_completion: 11000000, over_under: -183119.84 });
    expect(loss.approved.profit).toBe(-326093.69);
    expect(loss.approved.margin_pct).toBe(-3.06);
    const empty = profitBases({ ...BLAIR, revised_budget: 0, pending_variations: 0, estimated_cost_at_completion: 0, over_under: 0 });
    expect(empty.approved.margin_pct).toBeNull();
  });
});

describe("identityTies / summaryTie", () => {
  it("passes when the columns add up", () => {
    const ties = identityTies(BLAIR, ALL_ROLES);
    expect(ties).toHaveLength(3);
    expect(ties.every((t) => t.ok)).toBe(true);
  });

  it("fails by the exact difference when a figure is out", () => {
    const ties = identityTies({ ...BLAIR, revised_budget: BLAIR.revised_budget + 35880 }, ALL_ROLES);
    const revised = ties.find((t) => t.check.startsWith("Revised budget"))!;
    expect(revised.ok).toBe(false);
    expect(revised.difference).toBe(35880);
  });

  it("skips a check when the view does not have the columns for it", () => {
    const roles = new Set<keyof LineFigures>(["revised_budget", "estimated_cost_at_completion", "over_under"]);
    expect(identityTies(BLAIR, roles).map((t) => t.check)).toEqual(["Projected over/(under) = revised budget + pending variations - forecast final cost"]);
  });

  it("compares summed rows with Procore's total row, column by column", () => {
    const summary = { original_budget_amount: "7875760.13", "Revised budget": "10673906.31", "Direct Costs": "2631354.74", budget_forecast: { amount: "2208666.88" }, name: "181 Blair Street" };
    const ok = summaryTie({ "Original budget": 7875760.13, "Revised budget": 10673906.31, "Direct Costs": 2631354.74, "Not in summary": 5 }, 2208666.88, summary);
    expect(ok).toHaveLength(4);
    expect(ok.every((t) => t.ok)).toBe(true);
    const missingRow = summaryTie({ "Direct Costs": 2631354.74 - 2062.48 }, 2208666.88, summary);
    expect(missingRow[0]).toMatchObject({ ok: false, difference: -2062.48 });
  });
});

// ─── Claims ──────────────────────────────────────────────────────────────────

function claim(p: Partial<ClaimRecord> & { id: string }): ClaimRecord {
  return {
    contract_id: "main",
    contract_title: "Cost Plus Arrangement",
    number: 1,
    status: "approved",
    payment_status: "unpaid",
    period_start: null,
    period_end: null,
    billing_date: null,
    this_period: 0,
    claimed_to_date: 0,
    retention: 0,
    paid: 0,
    percent_complete: null,
    created_at: null,
    ...p,
  };
}

// The shape of Blair St's claims: a live contract, a small second contract, and two contracts that only ever hold drafts.
const CLAIMS: ClaimRecord[] = [
  claim({ id: "1", number: 26, period_end: "2026-10-31", claimed_to_date: 6239033.98, retention: 320000, paid: 5000000, created_at: "2026-11-12T00:00:00Z" }),
  claim({ id: "2", number: 27, period_end: "2026-11-30", this_period: 459609.59, claimed_to_date: 6698643.57, retention: 344900.7, created_at: "2026-12-15T00:00:00Z" }),
  claim({ id: "3", number: 28, period_end: "2026-12-31", status: "draft", this_period: 448626.13, claimed_to_date: 7147269.7 }),
  claim({ id: "4", contract_id: "design", contract_title: "Design & Consultant Costs", number: 3, period_end: "2025-05-31", claimed_to_date: 13437.15, paid: 13437.15 }),
  claim({ id: "5", contract_id: "bc4", contract_title: "BC4", number: 27, period_end: "2026-11-30", status: "draft", claimed_to_date: 5512550 }),
  claim({ id: "6", contract_id: "bc4", contract_title: "BC4", number: 26, period_end: "2026-10-31", status: "draft", claimed_to_date: 5329164 }),
  claim({ id: "7", contract_id: "offset", contract_title: "Negative offset", number: 21, period_end: "2026-11-30", status: "draft", claimed_to_date: -5124764 }),
];

describe("claimsPosition", () => {
  it("counts each head contract's latest non-draft claim up to the report month, and adds the contracts", () => {
    const pos = claimsPosition(CLAIMS, { month: "2026-11", today: "2026-12-31" });
    expect(pos.cutoff).toBe("2026-11-30");
    expect(pos.main?.counted?.number).toBe(27);
    expect(pos.claimed_to_date).toBe(6712080.72); // 6,698,643.57 + 13,437.15
    expect(pos.retention_held).toBe(344900.7);
    expect(pos.paid_to_date).toBe(5013437.15);
    expect(pos.contracts.map((c) => c.contract_id)).toEqual(["main", "design", "bc4", "offset"]);
  });

  it("never counts a draft, even when it has the highest number", () => {
    const pos = claimsPosition(CLAIMS, { today: "2026-12-31" });
    expect(pos.main?.counted?.number).toBe(27);
    const bc4 = pos.contracts.find((c) => c.contract_id === "bc4")!;
    expect(bc4.counted).toBeNull();
    expect(bc4.latest_draft?.number).toBe(27);
    expect(pos.warnings.some((w) => /BC4.*all draft/.test(w))).toBe(true);
    expect(pos.warnings.some((w) => /claim 28 for Dec 2026.*draft/.test(w))).toBe(true);
  });

  it("warns when the report month's claim is not in Procore yet (the 13 Dec run)", () => {
    const before = CLAIMS.filter((c) => c.id !== "2" && c.id !== "3");
    const pos = claimsPosition(before, { month: "2026-11", today: "2026-12-13" });
    expect(pos.main?.counted?.number).toBe(26);
    expect(pos.claimed_to_date).toBe(6252471.13);
    expect(pos.warnings[0]).toMatch(/claim 26 for Oct 2026, not Nov 2026/);
  });

  it("leaves out an approved claim for a later month and says so", () => {
    const approvedDec = CLAIMS.map((c) => (c.id === "3" ? { ...c, status: "approved" } : c));
    const pos = claimsPosition(approvedDec, { month: "2026-11", today: "2027-01-15" });
    expect(pos.main?.counted?.number).toBe(27);
    expect(pos.warnings.some((w) => /claim 28 for Dec 2026.*later period than the report month/.test(w))).toBe(true);
    const live = claimsPosition(approvedDec, { today: "2027-01-15" });
    expect(live.main?.counted?.number).toBe(28);
  });

  it("flags a stale latest claim when no month is given", () => {
    const pos = claimsPosition(CLAIMS.slice(0, 1), { today: "2026-12-31" });
    expect(pos.warnings[0]).toMatch(/61 days ago/);
  });

  it("handles no claims", () => {
    const pos = claimsPosition([], { month: "2026-11", today: "2026-12-31" });
    expect(pos).toMatchObject({ claimed_to_date: 0, retention_held: 0, paid_to_date: 0, main: null, warnings: [] });
  });

  it("monthEnd and monthLabel", () => {
    expect(monthEnd("2026-11")).toBe("2026-11-30");
    expect(monthEnd("2028-02")).toBe("2028-02-29");
    expect(monthEnd("2026-13")).toBeNull();
    expect(monthEnd("Nov 2026")).toBeNull();
    expect(monthLabel("2026-11-30")).toBe("Nov 2026");
  });
});

// ─── Records and summaries ───────────────────────────────────────────────────

describe("record mappers", () => {
  it("toClientClaim reads the contract, period and G702 figures", () => {
    const c = toClientClaim({
      id: 9,
      number: 27,
      status: "approved",
      contract: { id: 598134326117871, title: "181 Blair Street - Cost Plus Arrangement" },
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      total_amount_accrued_this_period: "459609.59",
      total_amount_paid: "0.0",
      created_at: "2026-12-15T03:00:00Z",
      g702: { total_completed_and_stored_to_date: "6698643.57", total_retainage: "344900.70", contract_sum_to_date: "10304570.66" },
    });
    expect(c).toMatchObject({ id: "9", contract_id: "598134326117871", number: 27, claimed_to_date: 6698643.57, retention: 344900.7, this_period: 459609.59, contract_sum_to_date: 10304570.66 });
  });

  it("toVariation, toCommitment and toChangeEvent keep money to the cent and drop deleted records", () => {
    expect(toVariation({ id: 1, number: "082", title: " Figure Adjustment ", status: "draft", grand_total: "-1175.0", schedule_impact_amount: null, contract_id: 5 })).toMatchObject({
      number: "082",
      title: "Figure Adjustment",
      amount: -1175,
      schedule_impact_days: null,
      contract_id: "5",
    });
    expect(toCommitment({ id: "7", grand_total: "254000.0", approved_change_orders_amount: "-40804.43", revised_contract_amount: "213195.57", vendor: { id: "1", name: "Civil King Pty Ltd" }, executed: false })).toMatchObject({
      original_value: 254000,
      approved_variations: -40804.43,
      revised_value: 213195.57,
      vendor: "Civil King Pty Ltd",
      executed: false,
    });
    expect(toChangeEvent({ id: 1, deleted_at: "2026-01-01" })).toBeNull();
    const ce = toChangeEvent({
      id: 2,
      number: "100",
      status: { name: "Open" },
      change_items: [
        { id: 1, latest_cost_values: { amount: "-1175.0" }, latest_revenue_values: { amount: "-1175.0" }, budget_code: { flat_code: "4-10.S" }, revenue_impact: { change_order: { number: "082", status: "draft", line_item: { amount: "-1175.0" } } } },
        { id: 2, deleted_at: "2026-12-01", latest_cost_values: { amount: "999" } },
      ],
    })!;
    expect(ce).toMatchObject({ cost: -1175, revenue: -1175, status: "Open" });
    expect(ce.lines).toHaveLength(1);
    expect(ce.lines[0]).toMatchObject({ budget_code: "4-10.S", revenue_change_order: { number: "082", status: "draft", amount: -1175 } });
  });
});

describe("summaries", () => {
  it("summariseClaims keeps the fields the report reads and lists what was not counted", () => {
    const full = CLAIMS.map((c) => ({ ...c, invoice_number: null, contract_sum_to_date: 0, original_contract_sum: 0, earned_less_retention: c.claimed_to_date - c.retention, balance_to_finish_incl_retention: 0, current_payment_due: 0, updated_at: null }));
    const s = summariseClaims(full, { month: "2026-11", today: "2026-12-31" });
    expect(s.claimed_to_date_incl_retention).toBe(6712080.72);
    expect(s.retention_held_by_client).toBe(344900.7);
    expect(s.earned_less_retention).toBe(6367180.02);
    expect(s.latest_claim).toMatchObject({ number: 27, entered_in_procore: "2026-12-15" });
    expect(s.draft_or_under_review.total).toBe(4);
    expect(s.by_head_contract.rows[0]).toMatch(/^Cost Plus Arrangement \| 3 \| claim 27 \| Nov 2026 \| approved \| 6698644 \| 344901 \| 2026-12-15$/);
  });

  it("summariseVariations totals every variation, not just the rows shown", () => {
    const vars = Array.from({ length: 30 }, (_, i) => toVariation({ id: i, number: String(i), status: i < 20 ? "approved" : "pending", grand_total: "1000", created_at: i < 25 ? "2026-10-01T00:00:00Z" : "2026-12-20T00:00:00Z" }));
    const s = summariseVariations(vars, 5, "2026-12-31");
    expect(s.by_status).toEqual({ approved: { count: 20, total: 20000 }, pending: { count: 10, total: 10000 } });
    expect(s.not_yet_approved).toMatchObject({ total: 10, value: 10000, over_30_days: 5, over_30_days_value: 5000 });
    expect(s.not_yet_approved.rows).toHaveLength(5);
    expect(ageDays("2026-12-01T10:00:00Z", "2026-12-31")).toBe(30);
  });

  it("subcontractRetention takes the latest invoice that is not a draft, per commitment", () => {
    const inv = (p: Partial<SubInvoiceRecord>): SubInvoiceRecord => ({ ...({ id: "x", number: 1, status: "approved", commitment_id: "a", retention: 0 } as SubInvoiceRecord), ...p });
    expect(
      subcontractRetention([
        inv({ id: "1", number: 1, retention: 100 }),
        inv({ id: "2", number: 2, retention: 250 }),
        inv({ id: "3", number: 3, retention: 999, status: "draft" }),
        inv({ id: "4", commitment_id: "b", number: 1, retention: 50.55 }),
      ]),
    ).toBe(300.55);
  });
});

// Cases from the independent review of the claims logic (31 Dec 2026).
describe("claimsPosition: review cases", () => {
  const c = (p: Partial<ClaimRecord> & { id: string }) => claim({ contract_id: "s1", contract_title: "Stage 1", ...p });

  it("checks every counted contract for a late claim, not only the biggest", () => {
    // Main contract is current; the second was last claimed in August.
    const pos = claimsPosition(
      [
        c({ id: "1", number: 9, period_end: "2026-11-30", claimed_to_date: 2_000_000 }),
        c({ id: "2", contract_id: "s2", contract_title: "Stage 2", number: 4, period_end: "2026-08-31", claimed_to_date: 1_000_000 }),
      ],
      { month: "2026-11", today: "2026-12-10" },
    );
    expect(pos.warnings.filter((w) => /behind the costs/.test(w))).toHaveLength(1);
    expect(pos.warnings[0]).toMatch(/"Stage 2" is claim 4 for Aug 2026, not Nov 2026/);
  });

  it("does not call a fully claimed contract behind", () => {
    // Stage 1 finished in March at $9M (100%); Stage 2 has its November claim.
    const pos = claimsPosition(
      [
        c({ id: "1", number: 20, period_end: "2026-03-31", claimed_to_date: 9_000_000, percent_complete: 100 }),
        c({ id: "2", contract_id: "s2", contract_title: "Stage 2", number: 4, period_end: "2026-11-30", claimed_to_date: 2_000_000, percent_complete: 40 }),
      ],
      { month: "2026-11", today: "2026-12-10" },
    );
    expect(pos.claimed_to_date).toBe(11_000_000);
    expect(pos.warnings).toEqual([]);
  });

  it("places a claim with no period end by its number instead of dropping it", () => {
    const pos = claimsPosition(
      [c({ id: "1", number: 4, period_end: "2026-10-31", claimed_to_date: 4_000_000 }), c({ id: "2", number: 5, claimed_to_date: 5_000_000 })],
      { month: "2026-11", today: "2026-12-10" },
    );
    expect(pos.main?.counted?.number).toBe(5);
    expect(pos.claimed_to_date).toBe(5_000_000);
    expect(pos.warnings.some((w) => /claim 5 has no period end date/.test(w))).toBe(true);
  });

  it("falls back to the billing date when the period end is missing", () => {
    const pos = claimsPosition(
      [c({ id: "1", number: 4, period_end: "2026-10-31", claimed_to_date: 4_000_000 }), c({ id: "2", number: 5, billing_date: "2026-12-20", claimed_to_date: 5_000_000 })],
      { month: "2026-11", today: "2026-12-31" },
    );
    expect(pos.main?.counted?.number).toBe(4);
    expect(pos.warnings.some((w) => /claim 5 .*later period than the report month/.test(w))).toBe(true);
  });

  it("mentions a draft with the same period end as the counted claim", () => {
    const pos = claimsPosition(
      [c({ id: "1", number: 4, period_end: "2026-11-30", claimed_to_date: 4_000_000 }), c({ id: "2", number: 5, period_end: "2026-11-30", status: "draft", this_period: 250_000, claimed_to_date: 4_250_000 })],
      { month: "2026-11", today: "2026-12-10" },
    );
    expect(pos.claimed_to_date).toBe(4_000_000);
    expect(pos.warnings.some((w) => /claim 5 for Nov 2026 \(\$250,000 this period, status draft\) is a draft/.test(w))).toBe(true);
  });

  it("does not say 'all draft' when a claim that is not a draft was left out", () => {
    // November is a draft, December is approved, and the report is for November.
    const pos = claimsPosition(
      [c({ id: "1", number: 1, period_end: "2026-11-30", status: "draft", claimed_to_date: 100_000 }), c({ id: "2", number: 2, period_end: "2026-12-31", claimed_to_date: 300_000 })],
      { month: "2026-11", today: "2027-01-10" },
    );
    expect(pos.claimed_to_date).toBe(0);
    expect(pos.nothing_counted).toBe(true);
    expect(pos.warnings.some((w) => /all draft/.test(w))).toBe(false);
    expect(pos.warnings.some((w) => /no claim that can be counted on or before the report month.*claim 2 for Dec 2026/.test(w))).toBe(true);
    expect(pos.warnings[0]).toMatch(/not known/);
  });

  it("counts only approved and submitted claims: not a claim sent back, nor a status it does not know", () => {
    const list = [
      c({ id: "1", number: 1, period_end: "2026-09-30", claimed_to_date: 1_000_000 }),
      c({ id: "2", number: 2, period_end: "2026-10-31", status: "revise_and_resubmit", claimed_to_date: 1_500_000 }),
      c({ id: "3", number: 3, period_end: "2026-11-30", status: "void", claimed_to_date: 9_999_999 }),
    ];
    const pos = claimsPosition(list, { month: "2026-11", today: "2026-12-10" });
    expect(pos.claimed_to_date).toBe(1_000_000);
    expect(pos.warnings.some((w) => /claim 2 .*status is revise and resubmit/.test(w))).toBe(true);
    expect(pos.warnings.some((w) => /claim 3 .*status is void/.test(w))).toBe(true);
    const under = claimsPosition([c({ id: "1", number: 1, period_end: "2026-11-30", status: "under_review", claimed_to_date: 700_000 })], { month: "2026-11", today: "2026-12-10" });
    expect(under.claimed_to_date).toBe(700_000);
  });

  it("summariseClaims marks claimed to date as not known when nothing can be counted", () => {
    const drafts = [c({ id: "1", number: 1, period_end: "2026-11-30", status: "draft", claimed_to_date: 100_000 })].map((x) => ({ ...x, invoice_number: null, contract_sum_to_date: 0, original_contract_sum: 0, earned_less_retention: 0, balance_to_finish_incl_retention: 0, current_payment_due: 0, updated_at: null }));
    const s = summariseClaims(drafts, { month: "2026-11", today: "2026-12-10" });
    expect(s.nothing_counted).toBe(true);
    expect(s.warnings.some((w) => /all draft/.test(w))).toBe(true);
  });
});

describe("summaryTieCoversKeyFigures", () => {
  const cols = { "Revised budget": 100, "Estimated Cost at Completion": 90, "Committed costs": 50 };
  it("is true only when revised budget, forecast final cost and forecast to complete were all compared", () => {
    const full = summaryTie(cols, 10, { "Revised budget": "100", "Estimated Cost at Completion": "90", budget_forecast: { amount: "10" } });
    expect(summaryTieCoversKeyFigures(full)).toBe(true);
  });
  it("is false when Procore's totals row has none of the view's columns, so nothing was compared", () => {
    expect(summaryTieCoversKeyFigures(summaryTie(cols, 10, { something_else: "1" }))).toBe(false);
    expect(summaryTieCoversKeyFigures([])).toBe(false);
  });
});
