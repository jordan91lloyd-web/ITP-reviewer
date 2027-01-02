import { describe, expect, it } from "vitest";
import { columnNames, costCodeSegment, toV1Rows, toV1Summary, withViewNames } from "./budget-rows";
import { figures, toBudgetLines } from "./financials";

// Shapes as Procore's v2.0 budget endpoints return them. All figures invented.
const COLUMNS = [
  { id: "11", attribute: "original_budget_amount", label: "Original budget amount" },
  { id: "12", attribute: "column_12", label: "Approved budget changes" },
  { id: "13", attribute: "column_13", label: "Revised budget" },
  { id: "14", attribute: "column_14", label: "Pending VARs 2" },
  { id: "15", attribute: "column_15", label: "Direct Costs" },
  { id: "16", attribute: "budget_forecast_amount", label: "Forecast To Complete 2" },
  { id: "17", attribute: "column_17", label: "Estimated Cost at Completion 2" },
  { id: "18", attribute: "column_18", label: "Projected over Under 2" },
];

const BUDGETED = {
  budget_forecast: { id: "901", amount: "250.5", automatic_amount: "0.0", automatically_calculated: false, calculation_strategy: "itemized", notes: " Two more months of hire " },
  budget_forecast_amount: { reference: "250.5" },
  budget_line_item: { id: "701", budgetable: true, calculation_strategy: "manual", original_budget_amount: "1000.0", unbudgeted_reason: null },
  original_budget_amount: { reference: "1000.0" },
  column_12: { reference: "100.0" },
  column_13: { reference: "1100.0" },
  column_14: { reference: "40.0" },
  column_15: { reference: "900.25" },
  column_17: { reference: "1150.75" },
  column_18: { reference: "-10.75" },
  wbs_code: {
    id: "501",
    flat_code: "1-20.O",
    description: "Site hire.Other",
    flat_name: "Site hire.Other",
    segment_items: [
      { segment_id: "31", segment_item_id: "4401", path_ids: ["4400", "4401"] },
      { segment_id: "32", segment_item_id: "4501", path_ids: ["4501"] },
    ],
  },
};

const UNBUDGETED = {
  budget_forecast: { id: null, amount: "0.0", calculation_strategy: "automatic", notes: "" },
  budget_line_item: { id: null, budgetable: true, unbudgeted_reason: "Cost Code and Cost Type have not been budgeted." },
  original_budget_amount: { reference: "0.0" },
  column_15: { reference: "75.0" },
  column_17: { reference: "75.0" },
  wbs_code: { id: "502", flat_code: "1-22.L", description: "Traffic control.Labor", segment_items: [{ segment_id: "31", segment_item_id: "4402" }] },
};

describe("columnNames", () => {
  it("drops the view number Procore adds to a repeated column", () => {
    const names = columnNames(COLUMNS);
    expect(names.get("column_14")).toBe("Pending VARs");
    expect(names.get("column_17")).toBe("Estimated Cost at Completion");
    expect(names.get("column_13")).toBe("Revised budget");
  });

  it("leaves out columns that are not column_<id> values", () => {
    const names = columnNames(COLUMNS);
    expect([...names.keys()]).not.toContain("original_budget_amount");
    expect([...names.keys()]).not.toContain("budget_forecast_amount");
  });

  it("keeps the number when dropping it would make two columns share a name", () => {
    const names = columnNames([
      { attribute: "column_1", label: "Pending VARs" },
      { attribute: "column_2", label: "Pending VARs 2" },
      { attribute: "column_3", label: "Forecast 2" },
      { attribute: "column_4", label: "Forecast 3" },
    ]);
    expect(names.get("column_1")).toBe("Pending VARs");
    expect(names.get("column_2")).toBe("Pending VARs 2");
    expect(new Set(names.values()).size).toBe(4);
  });

  it("never gives two columns the same name", () => {
    const names = columnNames([
      { attribute: "column_1", label: "Costs" },
      { attribute: "column_2", label: "Costs" },
    ]);
    expect(new Set(names.values()).size).toBe(2);
  });
});

describe("withViewNames", () => {
  it("uses the view's own column name for the same id, unchanged", () => {
    const cols = withViewNames(COLUMNS, [
      { id: "12", name: "Approved Budget Changes" },
      { id: 14, name: "Pending VARs 2" },
      { id: "budget_code", name: "Budget Code" },
    ]);
    const names = columnNames(cols);
    expect(names.get("column_12")).toBe("Approved Budget Changes");
    expect(names.get("column_14")).toBe("Pending VARs 2");
    expect(names.get("column_17")).toBe("Estimated Cost at Completion");
  });

  it("returns the columns as they were when there is no list", () => {
    expect(withViewNames(COLUMNS, null)).toBe(COLUMNS);
  });
});

describe("toV1Rows", () => {
  const lines = toBudgetLines(toV1Rows([BUDGETED, UNBUDGETED], COLUMNS, "31"));

  it("gives a budgeted row every field the cost tools read", () => {
    const l = lines[0];
    expect(l.key).toBe("501");
    expect(l.code).toBe("1-20.O");
    expect(l.description).toBe("Site hire.Other");
    expect(l.cost_code_id).toBe(4401);
    expect(l.budget_line_item_id).toBe(701);
    expect(l.budgeted).toBe(true);
    expect(l.ftc).toBe(250.5);
    expect(l.forecast_notes).toBe("Two more months of hire");
    expect(l.forecast_strategy).toBe("itemized");
    expect(l.columns).toEqual({
      "Original budget": 1000,
      "Approved budget changes": 100,
      "Revised budget": 1100,
      "Pending VARs": 40,
      "Direct Costs": 900.25,
      "Estimated Cost at Completion": 1150.75,
      "Projected over Under": -10.75,
    });
  });

  it("resolves the standard figures from those columns", () => {
    const f = figures(lines[0].columns, lines[0].ftc);
    expect(f.original_budget).toBe(1000);
    expect(f.revised_budget).toBe(1100);
    expect(f.pending_variations).toBe(40);
    expect(f.direct_costs).toBe(900.25);
    expect(f.estimated_cost_at_completion).toBe(1150.75);
    expect(f.over_under).toBe(-10.75);
    expect(f.forecast_to_complete).toBe(250.5);
  });

  it("marks a row with no budget line item as unbudgeted", () => {
    const l = lines[1];
    expect(l.budgeted).toBe(false);
    expect(l.budget_line_item_id).toBeNull();
    expect(l.unbudgeted_reason).toBe("Cost Code and Cost Type have not been budgeted.");
    expect(l.code).toBe("1-22.L");
    expect(l.cost_code_id).toBe(4402);
    expect(l.columns["Direct Costs"]).toBe(75);
    expect(l.forecast_notes).toBeNull();
  });

  it("calls a row with no code Uncoded and says why", () => {
    const [l] = toBudgetLines(
      toV1Rows([{ budget_line_item: { id: null, unbudgeted_reason: "Cost Code and Cost Type are missing." }, wbs_code: { id: "503", flat_code: "", description: "", segment_items: [{ segment_id: "31", segment_item_id: "0" }] } }], COLUMNS, "31"),
    );
    expect(l.code).toBe("Uncoded");
    expect(l.description).toBe("Unbudgeted: Cost Code and Cost Type are missing.");
    expect(l.cost_code_id).toBeNull();
  });

  it("gives no cost code id when the cost code segment is not known", () => {
    const [l] = toBudgetLines(toV1Rows([BUDGETED], COLUMNS, null));
    expect(l.cost_code_id).toBeNull();
  });

  it("skips anything that is not a row", () => {
    expect(toV1Rows([null, "x", 3, BUDGETED], COLUMNS, "31")).toHaveLength(1);
  });
});

describe("toV1Summary", () => {
  it("names the totals like the rows and carries the forecast to complete", () => {
    const s = toV1Summary(
      [{ budget_forecast: "250.5", budget_forecast_amount: { reference: "250.5" }, original_budget_amount: { reference: "1000.00" }, column_13: { reference: "1100.00" }, column_17: { reference: "1225.75" } }],
      COLUMNS,
    );
    expect(s).toEqual({ "Revised budget": 1100, "Estimated Cost at Completion": 1225.75, original_budget_amount: 1000, budget_forecast: { amount: 250.5 } });
  });

  it("adds the groups together", () => {
    const s = toV1Summary(
      [
        { budget_forecast_amount: { reference: "10.10" }, column_13: { reference: "100.10" } },
        { budget_forecast_amount: { reference: "20.20" }, column_13: { reference: "200.20" } },
      ],
      COLUMNS,
    );
    expect(s?.["Revised budget"]).toBe(300.3);
    expect(s?.budget_forecast).toEqual({ amount: 30.3 });
  });

  it("is null when Procore sends no rows", () => {
    expect(toV1Summary([], COLUMNS)).toBeNull();
  });
});

describe("costCodeSegment", () => {
  it("finds the segment that holds cost codes", () => {
    expect(costCodeSegment([{ id: 30, type: "sub_job" }, { id: 31, type: "cost_code" }, { id: 32, type: "cost_type" }])).toBe("31");
  });
  it("is null when there is none", () => {
    expect(costCodeSegment([{ id: 30, type: "sub_job" }])).toBeNull();
    expect(costCodeSegment(undefined)).toBeNull();
  });
});
