import { describe, expect, it } from "vitest";
import type { ReportHeader, StoredItem, StoredLine, StoredReport } from "./store";
import { brief, buildSummary, monthBefore, priorMonthReport } from "./summary";

const header = (over: Partial<ReportHeader> = {}): ReportHeader => ({
  id: "r1", project_id: 9, project_name: "009 - Test Street", project_number: "009", report_month: "2026-12", version: 3, status: "draft", source: "live",
  as_of_snapshot_name: null, compare_snapshot_name: "November Snapshot", captured_at: "2026-12-31T08:00:00Z", captured_by: null, complete: true,
  revised_budget: 1000, pending_variations: 50, forecast_final_cost: 900, job_to_date: 450, profit_approved: 100, margin_approved_pct: 10,
  profit_incl_pending: 150, margin_incl_pending_pct: 14.29, claimed_to_date: 500, retention_held: 25, cash_position: 50, ...over,
});

const line = (code: string, description: string, f: Partial<StoredLine>): StoredLine => ({
  seq: 1, code, description, status: "current", budgeted: true, budget_line_item_id: null,
  original_budget: 0, approved_budget_changes: 0, approved_variations: 0, revised_budget: 0, pending_variations: 0, pending_cost_changes: 0, committed: 0, direct_costs: 0,
  job_to_date: 0, forecast_to_complete: 0, forecast_final_cost: 0, over_under: 0,
  prev_revised_budget: 0, prev_job_to_date: 0, prev_forecast_to_complete: 0, prev_forecast_final_cost: 0, prev_over_under: 0,
  columns: {}, forecast_notes: null, forecast_lines: [], ...f,
});

const lines: StoredLine[] = [
  line("1-13.L", "Site Manager", { revised_budget: 100, forecast_final_cost: 120, job_to_date: 60, forecast_to_complete: 60, over_under: -20, prev_forecast_final_cost: 110, prev_over_under: -10 }),
  line("90-01.OC", "Contingency", { revised_budget: 80, forecast_final_cost: 30, forecast_to_complete: 30, over_under: 50, prev_forecast_to_complete: 40, prev_forecast_final_cost: 40, prev_over_under: 40 }),
  line("4-07.S", "Formwork", { revised_budget: 400, forecast_final_cost: 750, job_to_date: 390, forecast_to_complete: 360, over_under: -5350, prev_forecast_final_cost: 700, prev_over_under: -300, forecast_lines: [{ amount: -200, description: "Recovery from client" }] }),
  line("9-01.S", "Windows", { revised_budget: 420, forecast_final_cost: 0, over_under: 0 }),
];

const report = (over: Partial<StoredReport> = {}, h: Partial<ReportHeader> = {}): StoredReport => ({
  header: header(h),
  headline: {},
  totals: {
    current: { figures: { original_budget: 800, approved_budget_changes: 0, approved_variations: 200, revised_budget: 1000, pending_variations: 50, estimated_cost_at_completion: 900, job_to_date: 450, forecast_to_complete: 450, over_under: 150 } },
    previous: { figures: { original_budget: 800, approved_budget_changes: 0, approved_variations: 150, revised_budget: 950, pending_variations: 50, estimated_cost_at_completion: 850, job_to_date: 400, over_under: 150 } },
  },
  derived: {
    cash_position: { claimed_from_client_incl_retention: 500, retention_held_by_client: 25, retention_held_from_subcontractors: 10, as_at_claim: "claim 4" },
    checks: { held_budget: { amount: 50, codes: ["90-01.OC"] }, forecast: [{ check: "negative_forecast", code: "4-07.S", amount: 200, detail: "x" }], money_to_chase: { rows: ["Old variations | 63153 | 3 variations."] } },
    variations: { not_yet_approved: { total: 3, rows: [] } },
    eots: { head_contract: { open: ["a", "b"] } },
  },
  program: { contract_pc: { date: "2026-07-31" }, revised_contract_pc: { date: "2026-12-20" }, forecast_pc: { date: "2026-10-28" }, delay_days: -53, starts: { contract_start: "2024-11-25" }, sources: { variations_with_time: { approved_days: 142 } } },
  completeness: { problems: [], sections: [{ section: "forecast_lines", status: "complete" }] },
  analysis: { reasons: { "4-07.S": "Budget change went back to draft. More detail." } },
  budget_view_name: null,
  ...over,
});

const annexLine = (s: ReturnType<typeof buildSummary>, key: string) => s.annex.flatMap((x) => x.lines).find((l) => l.key === key)!;

describe("cost report summary", () => {
  it("lays out Annex A on the budget basis, this month beside last", () => {
    const s = buildSummary({ report: report(), lines });
    expect(annexLine(s, "contract_total")).toMatchObject({ now: 1000, prev: 950 });
    expect(annexLine(s, "gp")).toMatchObject({ now: 100, prev: 100 });
    expect(annexLine(s, "margin")).toMatchObject({ now: 10, prev: 10.53, percent: true });
    // No budget adjustments held: the CA form has no line for them, so none is shown.
    expect(s.annex[0].lines.some((l) => l.key === "abc")).toBe(false);
  });

  it("shows the budget adjustments line when there are any, so the total still adds up", () => {
    const r = report();
    (r.totals as { previous: { figures: Record<string, number> } }).previous.figures.approved_budget_changes = 165;
    expect(buildSummary({ report: r, lines }).annex[0].lines.find((l) => l.key === "abc")).toMatchObject({ now: 0, prev: 165 });
  });

  it("splits cost into staff prelims, contingency and the rest, adding back to forecast final cost", () => {
    const s = buildSummary({ report: report(), lines });
    expect(annexLine(s, "prelims")).toMatchObject({ now: 120, prev: 110 });
    expect(annexLine(s, "contingency")).toMatchObject({ now: 30, prev: 40 });
    expect(annexLine(s, "direct").now).toBe(750);
    expect(annexLine(s, "prelims").now! + annexLine(s, "contingency").now! + annexLine(s, "direct").now!).toBe(900);
  });

  it("uses the analysis's own prelims codes when given", () => {
    const s = buildSummary({ report: report({ analysis: { annex: { prelims_codes: ["4-07.S"] } } }), lines });
    expect(annexLine(s, "prelims").now).toBe(750);
  });

  it("works out cash and work in progress as the CA form does", () => {
    const s = buildSummary({ report: report(), lines });
    expect(annexLine(s, "cash").now).toBe(50); // 500 claimed − 450 spent
    expect(annexLine(s, "cash_less_retention").now).toBe(25);
    expect(annexLine(s, "earned").now).toBe(500); // 450 / 900 × 1000
    expect(annexLine(s, "wip").now).toBe(0);
    expect(annexLine(s, "wip_margin").now).toBe(50);
    expect(annexLine(s, "balance_claims").now).toBe(500);
    expect(annexLine(s, "balance_costs").now).toBe(450);
  });

  it("takes last month's claims from last month's stored report, and leaves them unknown without one", () => {
    expect(annexLine(buildSummary({ report: report(), lines }), "claimed").prev).toBeNull();
    const history = [header({ id: "n1", report_month: "2026-11", version: 1, claimed_to_date: 420, retention_held: 20 }), header({ id: "n2", report_month: "2026-11", version: 2, status: "final", claimed_to_date: 430, retention_held: 21 }), header({ id: "n3", report_month: "2026-11", version: 3, claimed_to_date: 999 })];
    const s = buildSummary({ report: report(), lines, history });
    expect(annexLine(s, "claimed").prev).toBe(430); // the final version wins over a later draft
    expect(annexLine(s, "cash").prev).toBe(30); // 430 − 400
  });

  it("never shows a figure that was not read as nil", () => {
    const r = report();
    (r.derived as Record<string, unknown>).cash_position = { claimed_from_client_incl_retention: null, retention_held_by_client: 0 };
    const s = buildSummary({ report: r, lines });
    expect(annexLine(s, "claimed").now).toBeNull();
    expect(annexLine(s, "cash").now).toBeNull();
    expect(annexLine(s, "retention").now).toBeNull();
    expect(annexLine(s, "wip").now).toBeNull();
  });

  it("lists what moved most and the biggest overruns, with the saved reasons", () => {
    const s = buildSummary({ report: report(), lines });
    expect(s.movers.map((m) => m.code)).toEqual(["4-07.S"]); // only codes that moved $1,000 or more
    expect(s.movers[0]).toMatchObject({ movement: -5050, reason: "Budget change went back to draft. More detail." });
    expect(s.overruns.map((m) => m.code)).toEqual(["4-07.S"]);
    expect(s.movement).toMatchObject({ total: 0, codes_moved: 1 });
  });

  it("has no movements without a comparison", () => {
    const r = report();
    delete (r.totals as Record<string, unknown>).previous;
    const s = buildSummary({ report: r, lines });
    expect(s.movers).toEqual([]);
    expect(annexLine(s, "gp").prev).toBeNull();
  });

  it("reports what is uncertain", () => {
    const s = buildSummary({ report: report(), lines });
    expect(s.risk).toMatchObject({ pending_variations: 50, pending_variations_count: 3, contingency_left: 30, held_budget: 50, result_without_held: 100, checks_count: 1 });
    expect(s.risk.unapproved_recoveries).toEqual({ known: true, total: -200, count: 1 });
    expect(s.risk.money_to_chase[0]).toMatchObject({ what: "Old variations", amount: 63153 });
  });

  it("says recoveries are not known for a snapshot report, which holds no forecast lines", () => {
    const s = buildSummary({ report: report({}, { source: "snapshot", as_of_snapshot_name: "Nov" }), lines });
    expect(s.risk.unapproved_recoveries).toEqual({ known: false, total: null, count: null });
  });

  it("carries the program dates and only this month's open questions, largest first", () => {
    const item = (o: Partial<StoredItem>): StoredItem => ({ id: "i", ref: "pm:x", kind: "to_confirm", code: null, question: "Q", amount: null, status: "open", answer: null, answered_by: null, first_month: "2026-12", last_month: "2026-12", report_id: null, updated_at: "", ...o });
    const s = buildSummary({
      report: report({ completeness: { problems: ["Commitments not read in full"], sections: [] } }),
      lines,
      items: [item({ question: "small", amount: 10 }), item({ ref: "check:a", code: "4-07.S", question: "4-07.S: big one", amount: -900 }), item({ question: "answered", status: "answered" }), item({ question: "old", first_month: "2026-08", last_month: "2026-09" })],
    });
    expect(s.program).toMatchObject({ contract_pc: "2026-07-31", revised_pc: "2026-12-20", forecast_pc: "2026-10-28", delay_days: -53, approved_eot_days: 142, open_eots: 2 });
    expect(s.to_sort_out).toEqual([
      { area: "Data", item: "Commitments not read in full", amount: null },
      { area: "4-07.S", item: "big one", amount: -900 },
      { area: "For the PM", item: "small", amount: 10 },
    ]);
  });

  it("counts matches against the CA's report and lists only the differences", () => {
    const row = (figure: string, cause: string) => ({ figure, ours: 1, theirs: 2, difference: -1, cause, explanation: null });
    const s = buildSummary({ report: report(), lines, comparison: [row("Forecast final cost", "match"), row("Job to date costs", "timing")] });
    expect(s.ca).toMatchObject({ rows: 2, matched: 1 });
    expect(s.ca!.differences.map((d) => d.figure)).toEqual(["Job to date costs"]);
    expect(buildSummary({ report: report(), lines }).ca).toBeNull();
  });

  it("finds the month before and its report", () => {
    expect(monthBefore("2027-01")).toBe("2026-12");
    expect(monthBefore("2026-12")).toBe("2026-11");
    expect(priorMonthReport([header({ report_month: "2026-10" })], "2026-12")).toBeNull();
  });

  it("shortens long text at a sentence, keeping decimals and cost codes whole", () => {
    expect(brief("Short.", 50)).toBe("Short.");
    expect(brief("Budget fell $1.65M on 22-01.S this month. The rest is a much longer explanation that does not fit.", 60)).toBe("Budget fell $1.65M on 22-01.S this month.");
    expect(brief("one two three four five six seven eight nine ten eleven twelve", 20)).toBe("one two three four…");
  });
});
