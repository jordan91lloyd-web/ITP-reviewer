import { describe, expect, it } from "vitest";
import {
  budgetChangeChecks,
  buildMoneyToChase,
  completionDateFromNotes,
  creepingCodes,
  forecastMonthlyRates,
  forecastChecks,
  heldBudget,
  isTimeRelated,
  parseUserDate,
  runRates,
  runRateShortfalls,
  runRateWindow,
  type TrendPoint,
} from "./cost-checks";
import type { LineComparison, LineFigures } from "./financials";

function f(o: Partial<LineFigures>): LineFigures {
  return {
    original_budget: 0,
    approved_budget_changes: 0,
    approved_variations: 0,
    revised_budget: 0,
    pending_variations: 0,
    pending_cost_changes: 0,
    committed: 0,
    direct_costs: 0,
    job_to_date: 0,
    forecast_to_complete: 0,
    estimated_cost_at_completion: 0,
    over_under: 0,
    ...o,
  };
}

function line(code: string, description: string, cur: Partial<LineFigures>, prev?: Partial<LineFigures>): LineComparison {
  const c = f(cur);
  const p = prev ? f(prev) : null;
  return {
    code,
    description,
    current: c,
    previous: p,
    movement: p
      ? {
          over_under: c.over_under - p.over_under,
          estimated_cost_at_completion: c.estimated_cost_at_completion - p.estimated_cost_at_completion,
          forecast_to_complete: c.forecast_to_complete - p.forecast_to_complete,
          revised_budget: c.revised_budget - p.revised_budget,
        }
      : null,
  };
}

const noNotes = () => ({ notes: null, forecastLines: 0 });

// Figures from Blair St, November vs October 2026.
const wallsCeilings = line(
  "12-01.S",
  "Walls & Ceilings Sub-Contractor",
  { revised_budget: 379500, committed: 380300, job_to_date: 140150, forecast_to_complete: 0, estimated_cost_at_completion: 380300, over_under: -800 },
  { revised_budget: 377000, committed: 377800, job_to_date: 16550, forecast_to_complete: 351700, estimated_cost_at_completion: 730250, over_under: -353250 },
);
const excavation = line(
  "3-01.S",
  "Excavation",
  { revised_budget: 390331, committed: 315476, job_to_date: 431399, forecast_to_complete: 0, estimated_cost_at_completion: 374399, over_under: 15932 },
  { revised_budget: 390331, committed: 315476, job_to_date: 431399, forecast_to_complete: 45932, estimated_cost_at_completion: 420331, over_under: -30000 },
);
const fire = line(
  "19-01.S",
  "Fire Services Sub-Contractor",
  { revised_budget: 152700, committed: 152700, pending_cost_changes: 2000, estimated_cost_at_completion: 154700, over_under: 0 },
  { revised_budget: 152700, committed: 152700, pending_cost_changes: 50000, estimated_cost_at_completion: 202700, over_under: -50000 },
);
const noBudget = line("4-13.OC", "FRP Sub-Contractor.Owner Cost", { job_to_date: 86254, estimated_cost_at_completion: 86254, over_under: -86254 }, { job_to_date: 86254, estimated_cost_at_completion: 86254, over_under: -86254 });
const margin = line("90-01.OC", "Margin / Contingency ", { revised_budget: 762783, job_to_date: 70088, estimated_cost_at_completion: 70088, over_under: 704500 });
const insurance = line("1-04.L", "Insurances / Overheads.Labor", { job_to_date: 10359, estimated_cost_at_completion: 10359, over_under: -10359 });

describe("forecastChecks", () => {
  const findings = forecastChecks([wallsCeilings, excavation, fire, noBudget], noNotes);
  const byCode = (code: string) => findings.filter((x) => x.code === code).map((x) => x.check);

  it("spots last month's double count being corrected", () => {
    expect(byCode("12-01.S")).toEqual(["double_count_corrected"]);
    expect(findings[0].code).toBe("12-01.S");
    expect(findings[0].amount).toBe(352450);
  });

  it("flags spend above the forecast final cost", () => {
    expect(byCode("3-01.S")).toContain("cost_above_forecast_final");
    expect(findings.find((x) => x.code === "3-01.S" && x.check === "cost_above_forecast_final")!.amount).toBe(57000);
  });

  it("flags a pending cost change that vanished without a note", () => {
    expect(byCode("19-01.S")).toEqual(["pending_cost_change_dropped"]);
  });

  it("does not flag a dropped pending change that has a note", () => {
    const withNote = forecastChecks([fire], () => ({ notes: "Fire variation withdrawn by sub", forecastLines: 0 }));
    expect(withNote).toEqual([]);
  });

  it("flags cost with no budget", () => {
    expect(byCode("4-13.OC")).toEqual(["cost_without_budget"]);
  });

  it("words a credit on a line with no budget as a credit, not as negative cost", () => {
    const credit = line("30-01.SVC", "Services", { revised_budget: 0, job_to_date: -2538.4, direct_costs: -2538.4, estimated_cost_at_completion: -2538.4, over_under: 2538.4 });
    const found = forecastChecks([credit], noNotes).find((f) => f.check === "cost_without_budget");
    expect(found?.amount).toBe(2538.4);
    expect(found?.credit).toBe(true);
    expect(found?.detail).toMatch(/^A \$3k credit sits on a line with no budget/);
  });

  it("flags cost to date that fell, with the commitment that fell with it", () => {
    const shoring = line(
      "3-03.S", "Shoring Works",
      { revised_budget: 2000000, committed: 1500000, job_to_date: 400000, forecast_to_complete: 500000, estimated_cost_at_completion: 2000000, over_under: 0 },
      { revised_budget: 2000000, committed: 1863100, job_to_date: 922546.05, forecast_to_complete: 500000, estimated_cost_at_completion: 2363100, over_under: -363100 },
    );
    const found = forecastChecks([shoring], noNotes);
    expect(found.map((f) => f.check)).toEqual(["cost_to_date_fell"]);
    expect(found[0].amount).toBe(522546.05);
    expect(found[0].detail).toMatch(/^Cost to date is \$523k lower than last month \(\$923k then, \$400k now\), and the commitment is \$363k lower\./);
    // Against a snapshot that is not last month's, the snapshot is named.
    expect(forecastChecks([shoring], noNotes, 'the "April 25" snapshot')[0].detail).toMatch(/lower than in the "April 25" snapshot/);
  });

  it("does not flag cost to date that rose, held, or fell by a small amount", () => {
    const rose = line("5-01.S", "Concrete", { revised_budget: 100000, job_to_date: 60000, estimated_cost_at_completion: 100000 }, { revised_budget: 100000, job_to_date: 50000, estimated_cost_at_completion: 100000 });
    const small = line("5-02.S", "Reo", { revised_budget: 100000, job_to_date: 46000, estimated_cost_at_completion: 100000 }, { revised_budget: 100000, job_to_date: 50000, estimated_cost_at_completion: 100000 });
    expect(forecastChecks([rose, small], noNotes).filter((f) => f.check === "cost_to_date_fell")).toEqual([]);
  });

  it("flags a live double count", () => {
    const live = line("12-01.S", "Walls", { revised_budget: 377000, committed: 377800, forecast_to_complete: 351700, estimated_cost_at_completion: 730250, over_under: -353250 });
    expect(forecastChecks([live], noNotes)[0].check).toBe("possible_double_count");
  });

  it("flags a removed forecast and an unexplained move", () => {
    const removed = line("1-19.L", "Internal Labourer", { forecast_to_complete: 0, over_under: 20000, revised_budget: 50000 }, { forecast_to_complete: 20000, over_under: 0, revised_budget: 50000 });
    const moved = line("21-01.S", "Mechanical", { forecast_to_complete: 5000, over_under: -20000, revised_budget: 100000 }, { forecast_to_complete: 5000, over_under: 0, revised_budget: 100000 });
    expect(forecastChecks([removed, moved], noNotes).map((x) => x.check)).toEqual(["forecast_removed", "moved_without_note"]);
  });
});

describe("heldBudget", () => {
  it("adds margin, contingency and insurance codes", () => {
    const h = heldBudget([margin, insurance, excavation]);
    expect(h.codes).toEqual(["90-01.OC", "1-04.L"]);
    expect(h.amount).toBe(694141);
  });
});

describe("buildMoneyToChase", () => {
  it("lists each item with its own figure, largest first", () => {
    const m = buildMoneyToChase({
      findings: forecastChecks([noBudget], noNotes),
      costWithoutRevenue: { count: 5, total: 98698.48 },
      oldVariations: { count: 6, value: 147569 },
      claimed: 6233733.98,
      cur: f({ job_to_date: 6343129.24, estimated_cost_at_completion: 10481678.88, revised_budget: 10668792.1 }),
      recoveryCodes: ["4-13.S"],
    });
    expect(m.rows[0]).toMatch(/^Work done but not yet claimed \| 222629 \|/);
    expect(m.rows.map((r) => r.split(" | ")[0])).toEqual([
      "Work done but not yet claimed",
      "Client variations not approved after 30 days",
      "Change events with cost but no client revenue",
      "Cost on lines with no budget",
    ]);
    expect(m.notes_mention_recoveries?.codes).toEqual(["4-13.S"]);
  });

  it("does not count a credit on a line with no budget as money to chase", () => {
    const credit = line("30-01.SVC", "Services", { revised_budget: 0, job_to_date: -2538.4, direct_costs: -2538.4, estimated_cost_at_completion: -2538.4, over_under: 2538.4 });
    const base = { costWithoutRevenue: null, oldVariations: null, claimed: null, cur: f({}), recoveryCodes: [] };
    const withCredit = buildMoneyToChase({ ...base, findings: forecastChecks([noBudget, credit], noNotes) });
    const without = buildMoneyToChase({ ...base, findings: forecastChecks([noBudget], noNotes) });
    const row = (m: { rows: string[] }) => m.rows.find((r) => r.startsWith("Cost on lines with no budget"))?.split(" | ").slice(0, 2);
    expect(row(withCredit)).toEqual(row(without));
    expect(buildMoneyToChase({ ...base, findings: forecastChecks([credit], noNotes) }).rows.some((r) => r.startsWith("Cost on lines with no budget"))).toBe(false);
  });
});

describe("completion date", () => {
  it("takes the most quoted future date from the notes", () => {
    const notes = ["Completion 29/04/2027", "MM across 3 projects (completion 29/04/2027), as per claimed program", "Current completion date is 29/04/2026", null, "PC 15/03/2027"];
    expect(completionDateFromNotes(notes, "2026-12-13")).toEqual({ date: "2027-04-29", mentions: 2 });
  });
  it("parses typed dates", () => {
    expect(parseUserDate("29/04/2027")).toBe("2027-04-29");
    expect(parseUserDate("2027-04-29")).toBe("2027-04-29");
    expect(parseUserDate("April")).toBeNull();
  });
});

describe("isTimeRelated", () => {
  it("includes prelims, staff and hire; excludes fees and margin", () => {
    for (const s of ["Cranage", "Scaffolding", "Site Manager", "External Labour Hire", "Rubbish Removal", "Small Tools"]) expect(isTimeRelated(s)).toBe(true);
    for (const s of ["Council Fees.Labor", "Insurances / Overheads", "Handover Manuals & Items", "Margin / Contingency", "Electrical Sub-Contractor"]) expect(isTimeRelated(s)).toBe(false);
  });
});

function point(label: string, date: string, codes: Record<string, [string, Partial<LineFigures>]>): TrendPoint {
  return { label, date, byCode: new Map(Object.entries(codes).map(([k, [desc, x]]) => [k, { description: desc, f: f(x) }])) };
}

describe("run rates", () => {
  const pts = [
    point("Sept", "2026-09-14T00:00:00Z", { "1-39.OC": ["Cranage", { job_to_date: 100000 }] }),
    point("Oct", "2026-10-22T00:00:00Z", { "1-39.OC": ["Cranage", { job_to_date: 160000 }] }),
    point("Live", "2026-12-13T00:00:00Z", { "1-39.OC": ["Cranage", { job_to_date: 220000, forecast_to_complete: 30000 }], "8-05.S": ["Joinery", { job_to_date: 50000 }] }),
  ];

  it("measures over the window closest to 90 days, at least 28 days", () => {
    const w = runRateWindow(pts)!;
    expect(w.from.label).toBe("Sept");
    expect(w.days).toBe(90);
    const r = runRates(w);
    expect(r.map((x) => x.code)).toEqual(["1-39.OC"]);
    expect(Math.round(r[0].per_month)).toBe(40587);
  });

  it("flags a forecast that won't cover the spend rate to completion", () => {
    const s = runRateShortfalls(runRates(runRateWindow(pts)!), 4.5);
    expect(s[0].code).toBe("1-39.OC");
    expect(Math.round(s[0].short_by)).toBe(152640);
  });

  it("returns no window when snapshots are too recent", () => {
    expect(runRateWindow([pts[1], point("Live", "2026-11-01T00:00:00Z", {})])).toBeNull();
  });
});

describe("creepingCodes", () => {
  it("finds codes that got worse at 3 or more snapshots, ignoring approved variations", () => {
    const eac = [100, 110, 120, 130].map((k) => k * 1000);
    const pts = eac.map((v, i) =>
      point(`P${i}`, `2026-0${i + 1}-01T00:00:00Z`, {
        "1-39.OC": ["Cranage", { estimated_cost_at_completion: v, over_under: 100000 - v }],
        // FRP: cost rises with approved variations, over/(under) stays at 0.
        "4-13.S": ["FRP", { estimated_cost_at_completion: v * 10, revised_budget: v * 10, over_under: 0 }],
      }),
    );
    const c = creepingCodes(pts);
    expect(c.map((x) => x.code)).toEqual(["1-39.OC"]);
    expect(c[0].times_worse).toBe(3);
    expect(c[0].worsened_by).toBe(30000);
  });

  it("reads monthly rates from forecast lines priced per month or week", () => {
    const r = forecastMonthlyRates([
      { budget_line_item_id: 1, uom: "months", unit_cost: 16000 },
      { budget_line_item_id: 2, uom: "months", unit_cost: 13240.09 },
      { budget_line_item_id: 2, uom: "months", unit_cost: 4800 },
      { budget_line_item_id: 3, uom: "wk", unit_cost: 1575 },
      { budget_line_item_id: 4, uom: "ls", unit_cost: 20000 },
    ]);
    expect(r.get(1)).toBe(16000);
    expect(r.get(2)).toBe(18040.09);
    expect(r.get(3)).toBe(6825);
    expect(r.has(4)).toBe(false);
  });
});

describe("forecastChecks refinements", () => {
  it("does not flag a pending change replaced by a forecast", () => {
    const electrical = line(
      "20-01.S",
      "Electrical",
      { revised_budget: 290890, pending_cost_changes: 0, forecast_to_complete: 191378, over_under: 0 },
      { revised_budget: 290890, pending_cost_changes: 283110, forecast_to_complete: 0, over_under: -10532 },
    );
    const found = forecastChecks([electrical], noNotes);
    expect(found.map((x) => x.check)).toEqual(["pending_cost_change_dropped"]);
    expect(found[0].amount).toBe(10532);
  });

  it("calls a negative forecast what it is", () => {
    const fees = line("1-01.L", "Council Fees.Labor", { revised_budget: 32773, job_to_date: 92284, forecast_to_complete: -12959, estimated_cost_at_completion: 79325, over_under: -46552 });
    expect(forecastChecks([fees], noNotes).map((x) => [x.check, x.amount])).toEqual([["negative_forecast", 12959]]);
  });
});

describe("budget changes", () => {
  const changes = [
    { number: "1", title: "ATE Adjustments", status: "draft", amount: 171820, status_set_at: "2026-11-09T23:45:26Z" },
    { number: "2", title: "ATE Adjustment ", status: "draft", amount: 1651108.99, status_set_at: "2026-12-20T20:58:13Z" },
  ];

  it("says when approved budget changes left the budget, and names the one put back to draft since the comparison", () => {
    const found = budgetChangeChecks({ current: 0, previous: 1651108.99, changes, comparedAt: "2026-12-08T00:00:00Z" });
    expect(found.map((x) => [x.check, x.code, x.amount])).toEqual([["budget_change_withdrawn", null, 1651108.99]]);
    expect(found[0].detail).toContain('budget change 2 "ATE Adjustment" ($1.65M, draft since 21 Dec 2026)');
    // Budget change 1 went to draft before the comparison was taken, so it cannot explain the fall.
    expect(found[0].detail).not.toContain("ATE Adjustments");
  });

  it("names nothing when the figures are a snapshot's (no list passed), and stays quiet for small moves", () => {
    const found = budgetChangeChecks({ current: 100000, previous: 160000 });
    expect(found.map((x) => x.check)).toEqual(["budget_change_withdrawn", "budget_changes_not_nil"]);
    expect(found[0].detail).not.toContain("Not approved in Procore now");
    expect(budgetChangeChecks({ current: 0, previous: 4000 })).toEqual([]);
    expect(budgetChangeChecks({ current: 0, previous: null })).toEqual([]);
  });

  it("flags approved budget changes that do not net to nil, either way", () => {
    const up = budgetChangeChecks({ current: 1651108.99, previous: 1291341.72 });
    expect(up.map((x) => [x.check, x.amount])).toEqual([["budget_changes_not_nil", 1651108.99]]);
    expect(up[0].detail).toContain("$1.65M, not nil");
    expect(up[0].detail).toContain("higher than the contract sum");
    const down = budgetChangeChecks({ current: -20000, previous: -20000 });
    expect(down[0].detail).toContain("-$20k, not nil");
    expect(down[0].detail).toContain("lower than the contract sum");
  });

  it("names the snapshot instead of saying last month when told to", () => {
    const withdrawn = budgetChangeChecks({ current: 0, previous: 50000, compared: 'the "April 25" snapshot' });
    expect(withdrawn[0].detail).toContain('lower than in the "April 25" snapshot ($50k then, $0 now)');
    const moved = line("15-01.S", "Painter", { revised_budget: 100000, estimated_cost_at_completion: 146664, over_under: -46664 }, { revised_budget: 100000, estimated_cost_at_completion: 100000, over_under: 0 });
    expect(forecastChecks([moved], noNotes, 'the "April 25" snapshot')[0].detail).toBe('Moved worse by $47k since the "April 25" snapshot with no forecast note or forecast lines.');
    expect(forecastChecks([moved], noNotes)[0].detail).toBe("Moved worse by $47k since last month with no forecast note or forecast lines.");
  });

  it("does not blame a code for moving when its budget change came or went", () => {
    const render = line("12-02.S", "Render", { approved_budget_changes: 0, revised_budget: 5760, estimated_cost_at_completion: 235760, over_under: -230000 }, { approved_budget_changes: 230000, revised_budget: 235760, estimated_cost_at_completion: 235760, over_under: 0 });
    expect(forecastChecks([render], noNotes)).toEqual([]);
    // The forecast itself moving on top of the budget change is still flagged.
    const both = line("12-01.S", "Walls", { approved_budget_changes: 0, revised_budget: 100, estimated_cost_at_completion: 60100, over_under: -60000 }, { approved_budget_changes: 30000, revised_budget: 30100, estimated_cost_at_completion: 30100, over_under: 0 });
    expect(forecastChecks([both], noNotes).map((x) => x.check)).toEqual(["moved_without_note"]);
  });
});

describe("held budget released", () => {
  it("labels a better margin / contingency code as released held budget", () => {
    const m = line("90-01.OC", "Margin / Contingency", { revised_budget: 1000000, forecast_to_complete: 0, over_under: 1250000 }, { revised_budget: 1000000, forecast_to_complete: 1253702, over_under: 0 });
    expect(forecastChecks([m], noNotes).map((x) => x.check)).toEqual(["held_budget_released"]);
  });
});
