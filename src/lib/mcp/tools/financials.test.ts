import { describe, expect, it } from "vitest";
import { budgetViewProblems, compareLines, figures, forecastLine, fullTableRow, isActiveLine, nameMentionsMonth, pairLines, pct, pickComparisonSnapshot, pickSnapshot, selectedSections, sumColumns, tableRow, toBudgetLines, type BudgetLine, type SnapshotRef } from "./financials";

// Shapes as returned by /budget_views/{id}/detail_rows and /budget_view_snapshots/{id}/detail_rows.
function row(code: string, desc: string, o: { budget: number; committed: number; jtd: number; ftc: number; eac: number; ou: number; hcv?: number }, extra: Record<string, unknown> = {}) {
  return {
    id: Number(code.replace(/\D/g, "")) || 1,
    budget_row_id: `row-${code}`,
    wbs_code_id: 1,
    cost_code_id: 10,
    budgeted: true,
    wbs_code: { flat_code: code, description: desc },
    cost_code: `${code.split(".")[0]} - ${desc}`,
    category: "Owner Cost",
    quantity: "1.0",
    unit_cost: "999.0",
    original_budget_amount: String(o.budget),
    "Approved Head Contract Variations": String(o.hcv ?? 0),
    "Revised budget": String(o.budget + (o.hcv ?? 0)),
    "Pending VARs": "0.00",
    "Pending Cost Changes": "0.00",
    "Committed costs": String(o.committed),
    "Direct Costs": "0.00",
    "Job to date costs": String(o.jtd),
    "Estimated Cost at Completion": String(o.eac),
    "Projected over Under": String(o.ou),
    column_598134333044824: String(o.budget),
    budget_forecast: { amount: String(o.ftc), notes: "  why it moved ", calculation_strategy: "itemized" },
    ...extra,
  };
}

describe("toBudgetLines", () => {
  it("de-duplicates repeated pages and reads named view columns", () => {
    const r = row("1-42.OC", "Scaffold", { budget: 289100, committed: 488058.33, jtd: 453736.89, ftc: 97350, eac: 588488.33, ou: -145843.23, hcv: 153545.1 });
    const lines = toBudgetLines([r, r]);
    expect(lines).toHaveLength(1);
    const l = lines[0];
    expect(l.code).toBe("1-42.OC");
    expect(l.ftc).toBe(97350);
    expect(l.forecast_notes).toBe("why it moved");
    expect(l.columns["Original budget"]).toBe(289100);
    expect(l.columns["Revised budget"]).toBe(442645.1);
    // snake_case API fields, ids and column_<id> duplicates are not columns
    expect(l.columns).not.toHaveProperty("quantity");
    expect(l.columns).not.toHaveProperty("column_598134333044824");
  });

  it("labels unbudgeted rows without a code", () => {
    const [l] = toBudgetLines([{ budget_row_id: "x", id: null, budgeted: false, wbs_code: { flat_code: "" }, cost_code: "None", category: "None", unbudgeted_reason: "Cost code and cost type are missing.", "Committed costs": "1650.00" }]);
    expect(l.code).toBe("Uncoded");
    expect(l.description).toMatch(/^Unbudgeted/);
    expect(l.budgeted).toBe(false);
  });
});

describe("figures", () => {
  it("maps Fleek's standard view column names to roles", () => {
    const [l] = toBudgetLines([row("4-07.S", "Formwork", { budget: 1400240, committed: 1074689, jtd: 1698728, ftc: 323698, eac: 1917875, ou: -517635 })]);
    const f = figures(l.columns, l.ftc);
    expect(f).toMatchObject({
      original_budget: 1400240,
      revised_budget: 1400240,
      committed: 1074689,
      job_to_date: 1698728,
      forecast_to_complete: 323698,
      estimated_cost_at_completion: 1917875,
      over_under: -517635,
      pending_variations: 0,
    });
  });

  it("does not confuse pending cost changes with pending variations", () => {
    const f = figures({ "Pending VARs": 5, "Pending Cost Changes": 1200 }, 0);
    expect(f.pending_variations).toBe(5);
    expect(f.pending_cost_changes).toBe(1200);
  });
});

describe("compareLines", () => {
  const prev = toBudgetLines([
    row("1-20.L", "External Labour Hire", { budget: 145461, committed: 0, jtd: 236246, ftc: 74674, eac: 310920, ou: -165459 }),
    row("9-05.S", "Louvres", { budget: 85360, committed: 82634, jtd: 0, ftc: 0, eac: 82634, ou: 2726 }),
  ]);
  const cur = toBudgetLines([row("1-20.L", "External Labour Hire", { budget: 145461, committed: 0, jtd: 328789, ftc: 169643, eac: 498431, ou: -352970 })]);

  it("computes month-on-month movement and keeps lines that disappeared", () => {
    const out = compareLines(cur, prev);
    const labour = out.find((c) => c.code === "1-20.L")!;
    expect(labour.movement!.over_under).toBe(-187511);
    expect(labour.movement!.forecast_to_complete).toBe(94969);
    const gone = out.find((c) => c.code === "9-05.S")!;
    expect(gone.current.over_under).toBe(0);
    expect(gone.previous!.over_under).toBe(2726);
    expect(isActiveLine(gone)).toBe(true);
  });

  it("has no previous figures when there is no comparison", () => {
    const [only] = compareLines(cur, null);
    expect(only.previous).toBeNull();
    expect(only.movement).toBeNull();
  });

  it("sums totals including forecast to complete", () => {
    const t = sumColumns(prev);
    expect(t.columns["Projected over Under"]).toBe(-162733);
    expect(t.ftc).toBe(74674);
  });
});

describe("pickSnapshot", () => {
  const snaps: SnapshotRef[] = [
    { id: 1, name: "Sept 2026 Forecast", created_at: "2026-10-08T06:33:32Z", budget_view_id: 9, approval_status: "under_review" },
    { id: 2, name: "Sept 2026 Rev 1", created_at: "2026-10-08T22:50:47Z", budget_view_id: 9, approval_status: "approved" },
    { id: 3, name: "October 2026 Rev 1", created_at: "2026-11-18T01:47:00Z", budget_view_id: 9, approval_status: null },
  ];

  it("defaults to the latest, or the latest before a date", () => {
    expect(pickSnapshot(snaps)?.id).toBe(3);
    expect(pickSnapshot(snaps, null, "2026-11-18T01:47:00Z")?.id).toBe(2);
  });

  it("matches by id or name, preferring approved among several", () => {
    expect(pickSnapshot(snaps, "1")?.name).toBe("Sept 2026 Forecast");
    expect(pickSnapshot(snaps, "sept 2026 forecast")?.id).toBe(1);
    expect(pickSnapshot(snaps, "Sept 2026")?.id).toBe(2);
    expect(pickSnapshot(snaps, "Dec 2099")).toBeNull();
  });

  it("takes a snapshot named exactly as asked over a later one that only contains the words", () => {
    const two: SnapshotRef[] = [
      { id: 10, name: "November Snapshot", created_at: "2026-12-08T00:00:00Z", budget_view_id: 9, approval_status: "under_review" },
      { id: 11, name: "LM November Snapshot - Standard", created_at: "2026-12-20T00:00:00Z", budget_view_id: 9, approval_status: "approved" },
    ];
    expect(pickSnapshot(two, "November Snapshot")?.id).toBe(10);
    expect(pickSnapshot(two, "LM November")?.id).toBe(11);
    // No exact name: the approved one among those that contain the words.
    expect(pickSnapshot(two, "November")?.id).toBe(11);
  });
});

describe("compact output", () => {
  it("maps approved budget changes separately from head contract variations", () => {
    const f = figures({ "Original budget": 100, "Approved budget changes": 20, "Approved Head Contract Variations": 30, "Revised budget": 150 }, 0);
    expect(f.approved_budget_changes).toBe(20);
    expect(f.approved_variations).toBe(30);
  });

  it("formats a cost-code line and a forecast line", () => {
    const prev = toBudgetLines([row("1-42.OC", "Scaffold", { budget: 289100, committed: 389988.33, jtd: 345166.89, ftc: 54400, eac: 445568.33, ou: -156468.33 })]);
    const cur = toBudgetLines([row("1-42.OC", "Scaffold", { budget: 289100, committed: 488058.33, jtd: 453736.89, ftc: 97350, eac: 588488.33, ou: -145843.23, hcv: 153545.1 })]);
    const [c] = compareLines(cur, prev);
    expect(tableRow(c)).toBe("1-42.OC | Scaffold | 442645 | 488058 | 0 | 453737 | 97350 | 588488 | -145843 | -156468 | 10625 | 42950");
    expect(fullTableRow(c)).toBe(
      "1-42.OC | Scaffold | 289100 | 0 | 153545.1 | 442645.1 | 0 | 488058.33 | 0 | 0 | 453736.89 | 97350 | 588488.33 | -145843.23 | -156468.33 | 10625.1 | 42950",
    );
    expect(forecastLine({ amount: "31500.0", quantity: 21, unit_cost: "1500.0", uom: "weeks", description: "Main scaffold Wellington", updated_at: "2026-11-13T00:00:00Z" })).toBe(
      "31500 | Main scaffold Wellington [21 weeks @ 1500] (2026-11-13)",
    );
  });

  it("pct", () => {
    expect(pct(-1609235.91, 24385692.38)).toBe(-6.6);
    expect(pct(1, 0)).toBeNull();
  });
});

describe("selectedSections", () => {
  it("returns every section when omitted, none for an empty list", () => {
    expect(selectedSections(undefined).size).toBe(7);
    expect(selectedSections([]).size).toBe(0);
    expect([...selectedSections(["eots"])]).toEqual(["eots"]);
  });
});

describe("pickComparisonSnapshot", () => {
  // Blair St's snapshots on 31 Dec 2026: taken on no fixed day, November's on 8 December.
  const s = (id: number, name: string, created: string): SnapshotRef => ({ id, name, created_at: `${created}T03:00:00Z`, budget_view_id: 9, approval_status: "under_review" });
  const blair = [
    s(1, "December 2026", "2026-12-21"),
    s(2, "November", "2026-12-08"),
    s(3, "October Budget", "2026-11-25"),
    s(4, "September 2026", "2026-10-22"),
    s(5, "October Forecast", "2025-10-27"),
    s(6, "December 24 Forecast", "2024-12-16"),
    s(7, "JM draft forecast October", "2024-10-02"),
  ];

  it("compares December with November's snapshot, not December's own", () => {
    // The plain 'latest snapshot' rule picked "December 2026", so movement for the month read as nil.
    const p = pickComparisonSnapshot(blair, "2026-12");
    expect(p.snapshot?.name).toBe("November");
    expect(p.how).toMatch(/named for November/);
  });

  it("picks this year's snapshot when an older one has the same month in its name", () => {
    expect(pickComparisonSnapshot(blair, "2026-11").snapshot?.name).toBe("October Budget");
    expect(pickComparisonSnapshot(blair, "2026-11", "2026-12-08T03:00:00Z").snapshot?.name).toBe("October Budget");
  });

  it("crosses the year end", () => {
    expect(pickComparisonSnapshot(blair, "2027-01").snapshot?.name).toBe("December 2026");
  });

  it("with no snapshot named for last month, takes the latest not named for the report month and says so", () => {
    const p = pickComparisonSnapshot([s(1, "December 2026", "2026-12-21"), s(4, "September 2026", "2026-10-22")], "2026-12");
    expect(p.snapshot?.name).toBe("September 2026");
    expect(p.how).toMatch(/no snapshot is named for November/);
    expect(pickComparisonSnapshot([], "2026-12")).toEqual({ snapshot: null, how: "no earlier snapshot found" });
  });

  it("reads month names and short forms", () => {
    expect(nameMentionsMonth("Sept 2026 Forecast", 9)).toBe(true);
    expect(nameMentionsMonth("Nov", 11)).toBe(true);
    expect(nameMentionsMonth("JM Forecast 1", 6)).toBe(false);
    expect(nameMentionsMonth("First Upload", 2)).toBe(false);
    expect(nameMentionsMonth("March", 5)).toBe(false);
  });
});

describe("pairLines", () => {
  const line = (key: string, code: string, ou: number): BudgetLine => ({ ...toBudgetLines([row("1-10.S", "x", { budget: 100, committed: 0, jtd: 0, ftc: 0, eac: 100 - ou, ou })])[0], key, code });

  it("keeps a code that was in the comparison but has gone, so last month's lines add up to last month's total", () => {
    const pairs = pairLines([line("a", "1-10.S", 0)], [line("a", "1-10.S", 0), line("x", "9-99.S", -50000)]);
    expect(pairs).toHaveLength(2);
    expect(pairs[1]).toMatchObject({ current: null, previous: { code: "9-99.S" } });
    const lines = compareLines([line("a", "1-10.S", 0)], [line("a", "1-10.S", 0), line("x", "9-99.S", -50000)]);
    expect(lines.reduce((t, l) => t + (l.previous?.over_under ?? 0), 0)).toBe(-50000);
    expect(lines[1].movement?.over_under).toBe(50000);
  });

  it("never gives one previous line to two current lines with the same code", () => {
    // Two "Uncoded" lines now, one before, matched by code because the keys changed.
    const pairs = pairLines([line("n1", "Uncoded", -10), line("n2", "Uncoded", -20)], [line("old", "Uncoded", -5)]);
    expect(pairs.filter((p) => p.previous)).toHaveLength(1);
    expect(pairs[0].previous?.key).toBe("old");
    expect(pairs[1].previous).toBeNull();
  });

  it("does not hand a line's own previous to another line with the same code", () => {
    const pairs = pairLines([line("n1", "Uncoded", -10), line("k", "Uncoded", -20)], [line("k", "Uncoded", -5)]);
    expect(pairs[0].previous).toBeNull();
    expect(pairs[1].previous?.key).toBe("k");
  });
});

describe("budgetViewProblems", () => {
  it("is empty for the standard view", () => {
    expect(budgetViewProblems({ "Revised budget": 1, "Estimated Cost at Completion": 1, "Pending VARs": 0, "Pending Cost Changes": 0 })).toEqual([]);
  });
  it("says when the view cannot give a profit", () => {
    expect(budgetViewProblems({ "Current Budget": 1, "Estimated Cost at Completion": 1 })[0]).toMatch(/no Revised budget column/);
  });
});
