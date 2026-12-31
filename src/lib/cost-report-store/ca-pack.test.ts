import { describe, expect, it } from "vitest";
import { caPackFromGrid, comparisonRowsFromPack, mergeWithSaved, packFitWarnings, type CaPack, type Grid, type GridValue } from "./ca-pack";
import type { ComparisonRow } from "./ca-comparison";
import type { StoredComparisonRow } from "./store";

/** Rows of [B, C, D, E, F, G] from the given sheet row, as the template lays them out. */
function grid(rows: Record<number, GridValue[]>): Grid {
  const cells = new Map<string, GridValue>();
  let last = 0;
  for (const [r, vals] of Object.entries(rows)) {
    last = Math.max(last, Number(r));
    vals.forEach((v, i) => { if (v !== null) cells.set(`${r},${i + 2}`, v); });
  }
  return { sheet: "Sheet1", rows: last, cols: 8, cells };
}

const costPlus = () =>
  grid({
    7: ["Project Name: 12 Example St", "Project Name: 12 Example St", "Project Name: 12 Example St", "Form Required for -"],
    10: ["Construction Manager: A", "Construction Manager: A", "Construction Manager: A", "Report Month:", "Nov", "Nov"],
    12: ["Contracts Admin: B", "Contracts Admin: B", "Contracts Admin: B", "Prepared by:", "Sam Sample", "Sam Sample"],
    13: ["Site Supervisor: C", "Site Supervisor: C", "Site Supervisor: C", "Date Prepared:", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z")],
    19: ["Financial Overview", "Original", "Current Oct", "Last Month Sept", "Month Variance"],
    20: ["Contract Sum", 1000000, 1000000, 1000000],
    21: ["Approved Budget Changes ", null, 50000, 50000],
    22: ["Approved Variations", null, 30000.5, 20000],
    23: ["TOTAL CONTRACT SUM", 1000000, 1080000.5, 1070000],
    25: ["Estimated Cost at Completion", 920000, 990000.25, 985000],
    27: ["TOTAL COST", 920000, 990000.25, 985000],
    29: ["GROSS PROFIT", 80000, 90000.2500000008, 85000],
    30: ["Gross Profit % - Margin", 0.08, 0.08333310185, 0.0794],
    33: ["Cost Summary "],
    37: ["TOTAL COST", null, 1234, 1234],
    41: ["Current Total Cash Position (ALL excl GST)", "Total Head contract Invoices / Claims inc Retention (Income) to date", "Job to date costs", "Cash Position", "TOTAL Retention Withheld to date ", "Cash Position less Retention"],
    42: ["Current Total Cash Position", 600000.44, 550000.6, 49999.8400000008, 30000, 19999.84],
  });

const pack = (g: Grid): CaPack => {
  const p = caPackFromGrid(g);
  if ("error" in p) throw new Error(p.error);
  return p;
};
const fig = (p: CaPack, key: string) => p.figures.find((f) => f.key === key);

describe("caPackFromGrid", () => {
  it("reads the headline figures by their labels, each with its cell", () => {
    const p = pack(costPlus());
    expect(p).toMatchObject({ project_name: "12 Example St", report_month: "2026-11", report_month_text: "Nov", prepared_by: "Sam Sample", date_prepared: "2026-12-01", not_found: [] });
    expect(fig(p, "original_budget")).toMatchObject({ theirs: 1000000, cell: "C20" });
    expect(fig(p, "revised_budget")).toMatchObject({ theirs: 1080000.5, cell: "D23" });
    expect(fig(p, "last_month_revised_budget")).toMatchObject({ theirs: 1070000, cell: "E23" });
    // The first TOTAL COST (the overview's), not the cost summary's further down.
    expect(fig(p, "forecast_final_cost")).toMatchObject({ theirs: 990000.25, cell: "D27" });
    expect(fig(p, "profit_approved")?.theirs).toBe(90000.25);
    expect(fig(p, "margin_approved_pct")?.theirs).toBe(8.33);
    expect(fig(p, "claimed_to_date")).toMatchObject({ theirs: 600000.44, cell: "C42" });
    expect(fig(p, "cash_position")).toMatchObject({ theirs: 49999.84, cell: "E42" });
    expect(fig(p, "retention_held")).toMatchObject({ theirs: 30000, cell: "F42" });
  });

  it("warns when the current column is headed for another month", () => {
    expect(pack(costPlus()).warnings.join(" ")).toMatch(/headed "Current Oct" \(October\), but the report month is November/);
  });

  it("follows the rows where a lump sum sheet has no budget changes row, and says what it lacks", () => {
    const g = grid({
      10: ["x", "x", "x", "Report Month:", new Date("2026-12-01T00:00:00Z")],
      19: ["Financial Overview", "Original", "Current", "Last Month"],
      20: ["Contract Sum", 100, 100, 100],
      21: ["Approved Variations", 0, 20, 5],
      22: ["TOTAL CONTRACT SUM", 100, 120, 105],
      26: ["TOTAL COST", 90, 100, 95],
      28: ["GROSS PROFIT", 10, 20, 10],
      32: ["Cost Summary "],
      40: ["Current Cash Position (ALL excl GST)", "Invoices / Claims inc Retention (Income)", "Invoiced Costs (job to date costs) (Expenses) No prelims included", "Cash Position", "Retention Withheld ", "Cash Position less Retention"],
      41: ["Current Cash Position", 50, 40, 10, 2, 8],
    });
    const p = pack(g);
    expect(p.report_month).toBe("2026-12");
    expect(fig(p, "revised_budget")).toMatchObject({ theirs: 120, cell: "D22" });
    expect(fig(p, "job_to_date")?.theirs).toBe(40);
    expect(p.not_found).toEqual(["Approved budget changes, current", "Gross profit % (margin), current"]);
    expect(p.warnings.join(" ")).toMatch(/may leave preliminaries out/);
  });

  it("does not guess a figure whose cell holds no number", () => {
    const g = costPlus();
    g.cells.delete("23,4");
    const p = pack(g);
    expect(fig(p, "revised_budget")).toBeUndefined();
    expect(p.not_found).toContain("Total contract sum, current");
  });

  it("refuses a sheet that is not the template", () => {
    expect(caPackFromGrid(grid({ 1: ["Budget", 1, 2] }))).toMatchObject({ error: expect.stringMatching(/Financial Overview/) });
  });

  it("puts a December report written in January in the year before", () => {
    const g = costPlus();
    g.cells.set("10,6", "December");
    g.cells.set("13,6", new Date("2027-01-12T00:00:00Z"));
    expect(pack(g).report_month).toBe("2026-12");
  });
});

describe("packFitWarnings", () => {
  const p = pack(costPlus());
  it("is quiet for the right job and month", () => {
    expect(packFitWarnings(p, { project_name: "009 - 12 Example Street", report_month: "2026-11" })).toEqual([]);
  });
  it("speaks up for another month or another job", () => {
    const w = packFitWarnings(p, { project_name: "007 - 99 Other Avenue, Sampletown", report_month: "2026-12" });
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/report month is Nov/);
    expect(w[1]).toMatch(/right job/);
  });
});

describe("mergeWithSaved", () => {
  const read = (key: string, figure: string, theirs: number): ComparisonRow => ({ seq: 0, key, figure, ours: 10, theirs, difference: 10 - theirs, cause: theirs === 10 ? "match" : "unresolved", explanation: "cell", ours_from_store: true, percent: false });
  const saved: StoredComparisonRow[] = [{ seq: 0, figure: "Forecast final cost", ours: 10, theirs: 8, difference: 2, cause: "timing", explanation: "The CA's file is October's.", source_file: "old.xlsx", created_at: "2026-12-22T00:00:00Z", created_by: "a" }];

  it("keeps a saved row as it is and adds only what was not compared", () => {
    const m = mergeWithSaved(saved, [read("forecast_final_cost", "Forecast final cost", 9), read("job_to_date", "Job to date costs", 10)], "new.xlsx");
    expect(m).toMatchObject({ kept: 1, added: 1, changed: [{ figure: "Forecast final cost", saved: 8, file: 9 }] });
    expect(m.rows).toHaveLength(2);
    expect(m.rows[0]).toMatchObject({ seq: 0, theirs: 8, cause: "timing", explanation: "The CA's file is October's.", source_file: "old.xlsx" });
    expect(m.rows[1]).toMatchObject({ seq: 1, figure: "Job to date costs", cause: "match", source_file: "new.xlsx" });
  });

  it("gives every row the cell it was read from, and no cause", () => {
    const rows = comparisonRowsFromPack(pack(costPlus()));
    expect(rows.every((r) => r.cause === undefined && /cell [A-Z]+\d+\.$/.test(r.explanation ?? ""))).toBe(true);
    const g = costPlus();
    g.formulas = new Map([["42,3", "700000.44-100000"]]);
    expect(comparisonRowsFromPack(pack(g)).find((r) => r.figure === "claimed_to_date")?.explanation).toBe('Read from the CA\'s file: "Claims incl. retention to date", cell C42 (worked out there as =700000.44-100000).');
  });
});
