import { describe, expect, it } from "vitest";
import type { ReportHeader } from "./store";
import { monthlyActivity, pickForMonth, scorecardOf, trendOf, type TrendLine } from "./portfolio";

const header = (o: Partial<ReportHeader> = {}): ReportHeader => ({
  id: "r1", project_id: 9, project_name: "009 - Test Street", project_number: "009", report_month: "2026-12", version: 1, status: "draft", source: "live",
  as_of_snapshot_name: null, compare_snapshot_name: "November", captured_at: "2026-12-31T08:00:00Z", captured_by: null, complete: true,
  revised_budget: 1000, pending_variations: 50, forecast_final_cost: 900, job_to_date: 450, profit_approved: 100, margin_approved_pct: 10,
  profit_incl_pending: 150, margin_incl_pending_pct: 14.29, claimed_to_date: 500, retention_held: 25, cash_position: 50, ...o,
});

describe("every job by month", () => {
  const a = {
    header: header(),
    claims: [
      { status: "approved", this_period: "100.50", period_end: "2026-11-30", billing_date: null },
      { status: "under_review", this_period: "200", period_end: null, billing_date: "2026-12-20" },
      { status: "draft", this_period: "999", period_end: "2026-12-31", billing_date: null },
      { status: "revise_and_resubmit", this_period: "5", period_end: "2026-12-31", billing_date: null },
    ],
    invoices: [
      { status: "approved", claimed: "40", period_end: "2026-12-31", billing_date: null },
      { status: "approved_as_noted", claimed: "10", period_end: "2026-12-31", billing_date: null },
      { status: "draft", claimed: "7", period_end: "2026-12-31", billing_date: null },
      { status: "approved", claimed: "3", period_end: null, billing_date: null },
    ],
    direct_costs: [
      { status: "approved", amount: "20", date: "2026-12-02", received_date: null },
      { status: "draft", amount: "8", date: "2026-12-03", received_date: null },
    ],
  };
  const b = { header: header({ id: "r2", project_id: 2, project_name: "002 - Other Road" }), claims: null, invoices: [], direct_costs: null };

  it("places counted claims, approved invoices and direct costs in their months", () => {
    const m = monthlyActivity([a, b]);
    const p = m.projects.find((x) => x.project_id === 9)!;
    expect(p.invoiced).toEqual({ "2026-11": 100.5, "2026-12": 200 });
    expect(p.sub_claims).toEqual({ "2026-12": 50 });
    expect(p.direct_costs).toEqual({ "2026-12": 20 });
    expect(p).toMatchObject({ draft_claims: 999, pending_invoices: 7, draft_direct_costs: 8, undated: 1 });
    expect(m.months).toEqual(["2026-11", "2026-12"]);
    expect(m.totals.invoiced).toEqual({ "2026-11": 100.5, "2026-12": 200 });
  });

  it("counts an earlier claim left in draft when a later one is approved and the total ties, and leaves all-draft contracts out", () => {
    const c = (o: Record<string, string | null>): Record<string, string | null> => ({ contract_id: "c1", billing_date: null, ...o });
    const tied = {
      header: header(),
      claims: [
        c({ number: "1", status: "draft", this_period: "100", claimed_to_date: "100", period_end: "2026-10-31" }),
        c({ number: "2", status: "approved", this_period: "50", claimed_to_date: "150", period_end: "2026-11-30" }),
        c({ number: "3", status: "draft", this_period: "70", claimed_to_date: "220", period_end: "2026-12-31" }),
        c({ contract_id: "old", number: "1", status: "draft", this_period: "5000", claimed_to_date: "5000", period_end: "2026-10-31" }),
      ],
      invoices: [],
      direct_costs: [],
    };
    const p = monthlyActivity([tied]).projects[0];
    expect(p.invoiced).toEqual({ "2026-10": 100, "2026-11": 50 });
    expect(p).toMatchObject({ draft_claims: 70, earlier_drafts_counted: 1, contracts_left_out: 1 });
    // Where the claims do not add up to the approved total, a draft is not assumed issued.
    tied.claims[1].claimed_to_date = "999";
    expect(monthlyActivity([tied]).projects[0].invoiced).toEqual({ "2026-11": 50 });
  });

  it("keeps a register that was not read in full as not known, and out of the totals", () => {
    const m = monthlyActivity([a, b]);
    const p = m.projects.find((x) => x.project_id === 2)!;
    expect(p.invoiced).toBeNull();
    expect(p.sub_claims).toEqual({});
    expect(m.not_known.invoiced).toEqual(["002 - Other Road"]);
    expect(m.not_known.sub_claims).toEqual([]);
    expect(m.projects.map((x) => x.project_id)).toEqual([2, 9]);
  });
});

describe("one job over its months", () => {
  const line = (code: string, over: number, prev: number | null, o: Partial<TrendLine> = {}): TrendLine => ({
    code, description: code, budget_line_item_id: null, over_under: over, prev_over_under: prev, forecast_final_cost: 0, prev_forecast_final_cost: null, forecast_to_complete: 0, ...o,
  });
  const nov = { header: header({ id: "n", report_month: "2026-11", profit_approved: 120, margin_approved_pct: 12 }), previous: { revised_budget: 1000, estimated_cost_at_completion: 850, pending_variations: 0, job_to_date: 300 }, lines: [line("A", -3000, -1000), line("B", 500, 400), line("C", -100, 5000)], contingency_left: 40 };
  const dec = { header: header({ id: "d" }), previous: null, lines: [line("A", -6000, -3000), line("B", 500, 500), line("C", -2000, -100), line("D", -9000, null, { status: "new" })], contingency_left: 30 };

  it("puts the first month's comparison snapshot before it", () => {
    const t = trendOf([dec, nov]);
    expect(t.points.map((p) => p.month)).toEqual([null, "2026-11", "2026-12"]);
    expect(t.points[0]).toMatchObject({ label: '"November"', profit_approved: 150, margin_approved_pct: 15, claimed_to_date: null });
    expect(t.points[2]).toMatchObject({ report_id: "d", contingency_left: 30 });
    expect(t.steps).toBe(2);
  });

  it("finds the codes that got worse at every step, and the biggest falls", () => {
    const t = trendOf([nov, dec]);
    expect(t.keeps_getting_worse.map((c) => [c.code, c.worse_running, c.change])).toEqual([["C", 2, -7000], ["A", 2, -5000]]);
    expect(t.keeps_getting_worse[1].series).toEqual([-1000, -3000, -6000]);
    // D is in one month only: nothing to compare. B barely moved.
    expect(t.biggest_falls.map((c) => c.code)).toEqual(["C", "A"]);
  });

  it("flags the same profit at several months while codes moved against each other, and savings given back", () => {
    const m = (month: string, profit: number, lines: TrendLine[]) => ({ header: header({ id: month, report_month: month, profit_approved: profit }), previous: null, lines, contingency_left: null });
    const t = trendOf([
      m("2026-07", 500000, [line("LAB", 0, null), line("FORM", 0, null)]),
      m("2026-08", 500000.4, [line("LAB", -60000, null), line("FORM", 60000, null)]),
      m("2026-09", 500000, [line("LAB", -120000, null), line("FORM", 120000, null)]),
      m("2026-10", 300000, [line("LAB", -150000, null), line("FORM", -50000, null)]),
    ]);
    expect(t.held_profit).toMatchObject({ profit: 500000, at: [0, 1, 2], points_with_profit: 4, worse: 120000, better: 120000 });
    expect(t.savings_not_held).toEqual([{ code: "FORM", description: "FORM", improved_at: 1, improved: 60000, given_back: 60000 }]);
  });

  it("does not flag a flat profit when nothing moved underneath, or a saving that held", () => {
    const m = (month: string, lines: TrendLine[]) => ({ header: header({ id: month, report_month: month, profit_approved: 500000 }), previous: null, lines, contingency_left: null });
    const t = trendOf([m("2026-07", [line("A", 0, null)]), m("2026-08", [line("A", 40000, null)]), m("2026-09", [line("A", 35000, null)])]);
    expect(t.held_profit).toBeNull();
    expect(t.savings_not_held).toEqual([]);
  });

  it("is empty with nothing stored", () => {
    expect(trendOf([])).toMatchObject({ points: [], steps: 0 });
  });
});

describe("ours against the CAs'", () => {
  it("counts matches and causes, and names the largest dollar difference", () => {
    const row = (figure: string, cause: string, difference: number | null, ours = 1000, theirs = 900) => ({ figure, ours, theirs, difference, cause });
    const s = scorecardOf([
      { header: header(), rows: [row("Forecast final cost", "match", 0), row("Costs to date", "timing", -500), row("Margin (%)", "basis", 3, 10, 7), row("Claimed", "our_error", 120)] },
      { header: header({ id: "x", report_month: "2026-11" }), rows: [row("Forecast final cost", "match", 0)] },
      { header: header({ id: "y" }), rows: [] },
    ]);
    expect(s.overall).toMatchObject({ reports: 2, figures: 5, matched: 2, match_pct: 40, by_cause: { match: 2, timing: 1, basis: 1, our_error: 1 } });
    expect(s.rows[0]).toMatchObject({ month: "2026-12", matched: 1, figures: 4, match_pct: 25, largest: { figure: "Costs to date", difference: -500 } });
    expect(s.rows[1]).toMatchObject({ month: "2026-11", match_pct: 100, largest: null });
  });
});

describe("pickForMonth", () => {
  it("takes the final version, else the newest that is not superseded", () => {
    expect(pickForMonth([header({ version: 1, status: "final" }), header({ version: 2 })]).version).toBe(1);
    expect(pickForMonth([header({ version: 1 }), header({ version: 2, status: "superseded" })]).version).toBe(1);
    expect(pickForMonth([header({ version: 1 }), header({ version: 3 })]).version).toBe(3);
  });
});
