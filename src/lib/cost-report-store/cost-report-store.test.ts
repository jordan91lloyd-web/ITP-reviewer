// The Cost Reports tab's own logic: the stored report → file builder mapping,
// the month-to-month comparison, and the built files themselves.

import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import type { ReportHeader, StoredItem, StoredLine, StoredReport } from "./store";
import { analysisSchema, checkAnalysis, codesNeedingReasons, groupTotals, type CostAnalysis } from "./analysis";
import { buildComparison, isTypedIn, resolveOurs, savedFigureName } from "./ca-comparison";
import { amountChanged, comparisonIsLastMonth, snapshotInWords, finalsToSupersede, planRaise, questionsFollow, raisedFor, hashToView, viewToHash } from "./store-rules";
import { nameMentionsMonth } from "../mcp/tools/financials";
import { itemsToCarry, keptAnswers } from "./build";
import { costCodeTable, isActiveStoredLine, notKnown, storedTrend, sydneyDate, toReportObject, unapprovedRecoveries } from "./report-json";
import { compareReports, pairLines } from "./compare";
import { buildReportPack } from "./pack";
import { buildPack } from "../../../skills/fleek-cost-report/scripts/build-pack.mjs";

// ── Fixtures ─────────────────────────────────────────────────────────────────

let seq = 0;
function line(code: string, f: Partial<StoredLine> = {}): StoredLine {
  const revised = f.revised_budget ?? 0;
  const ffc = f.forecast_final_cost ?? 0;
  return {
    seq: seq++,
    code,
    description: `${code} description`,
    status: "current",
    budgeted: true,
    budget_line_item_id: null,
    original_budget: revised,
    approved_budget_changes: 0,
    approved_variations: 0,
    revised_budget: revised,
    pending_variations: 0,
    pending_cost_changes: 0,
    committed: 0,
    direct_costs: f.job_to_date ?? 0,
    job_to_date: 0,
    forecast_to_complete: ffc - (f.job_to_date ?? 0),
    forecast_final_cost: ffc,
    over_under: revised - ffc,
    prev_revised_budget: null,
    prev_job_to_date: null,
    prev_forecast_to_complete: null,
    prev_forecast_final_cost: null,
    prev_over_under: null,
    columns: {},
    forecast_notes: null,
    forecast_lines: [],
    ...f,
  };
}

function header(month: string, f: Partial<ReportHeader> = {}): ReportHeader {
  return {
    id: `id-${month}-${f.version ?? 1}`,
    project_id: 1,
    project_name: "007 - 181 Test Street, Bondi",
    project_number: "007",
    report_month: month,
    version: 1,
    status: "draft",
    source: "live",
    as_of_snapshot_name: null,
    compare_snapshot_name: "November",
    captured_at: "2026-12-31T09:00:00Z",
    captured_by: "tester@example.com",
    complete: true,
    revised_budget: 1000,
    pending_variations: 50,
    forecast_final_cost: 900,
    job_to_date: 400,
    profit_approved: 100,
    margin_approved_pct: 10,
    profit_incl_pending: 150,
    margin_incl_pending_pct: 14.29,
    claimed_to_date: 500,
    retention_held: 25,
    cash_position: 100,
    ...f,
  };
}

/** A small stored report whose lines and totals agree: three codes, compared with last month. */
function stored(f: { claimed?: number | null } = {}): { report: StoredReport; lines: StoredLine[] } {
  const lines = [
    line("1-01.L", { revised_budget: 400, forecast_final_cost: 450, job_to_date: 200, prev_revised_budget: 400, prev_job_to_date: 150, prev_forecast_to_complete: 250, prev_forecast_final_cost: 400, prev_over_under: 0, forecast_notes: "Completion 29/04/2027", forecast_lines: [{ description: "Backcharge to sub | pending", amount: -30, updated_at: "2026-12-01T00:00:00Z" }, { description: "Labour", amount: 280 }] }),
    line("2-01.S", { revised_budget: 500, forecast_final_cost: 400, job_to_date: 200, pending_variations: 50, over_under: 150, prev_revised_budget: 500, prev_job_to_date: 200, prev_forecast_to_complete: 200, prev_forecast_final_cost: 400, prev_over_under: 150 }),
    line("90-01.OC", { revised_budget: 100, forecast_final_cost: 50, prev_revised_budget: 100, prev_job_to_date: 0, prev_forecast_to_complete: 50, prev_forecast_final_cost: 50, prev_over_under: 50 }),
    line("9-99.X"), // a blank budget line
  ];
  const figures = { original_budget: 1000, approved_budget_changes: 0, approved_variations: 0, revised_budget: 1000, pending_variations: 50, pending_cost_changes: 0, committed: 0, direct_costs: 400, job_to_date: 400, forecast_to_complete: 500, estimated_cost_at_completion: 900, over_under: 150 };
  const previous = { ...figures, job_to_date: 350, forecast_to_complete: 500, estimated_cost_at_completion: 850, over_under: 200 };
  const claimed = f.claimed === undefined ? 500 : f.claimed;
  const report: StoredReport = {
    header: header("2026-12", { claimed_to_date: claimed, cash_position: claimed === null ? null : claimed - 400 }),
    headline: {},
    totals: {
      current: { figures, columns: {} },
      previous: { figures: previous, columns: {} },
      profit: { approved: { profit: 100, margin_pct: 10, contract_sum: 1000 }, including_pending: { profit: 150, margin_pct: 14.29, contract_sum: 1050, pending_variations: 50 } },
      previous_profit: { approved: { profit: 150, margin_pct: 15 }, including_pending: { profit: 200, margin_pct: 19.05 } },
    },
    derived: {
      checks: { forecast: [{ check: "negative_forecast", code: "1-01.L", amount: 30, detail: "A | B" }], held_budget: { codes: ["90-01.OC"], amount: 50, previous: 50 }, money_to_chase: { format: "item | amount | detail", rows: ["Work done but not yet claimed | 44 | Claim it."] } },
      cash_position: claimed === null
        ? { claimed_from_client_incl_retention: null, costs_to_date: 400, cash_position: null, retention_held_by_client: null, not_known: "The client claims could not be read in full." }
        : { claimed_from_client_incl_retention: claimed, costs_to_date: 400, cash_position: claimed - 400, retention_held_by_client: 25 },
      ...(claimed === null ? {} : { claims: { latest_claim: { number: 3, period: "2026-11-01 to 2026-11-30" } } }),
      variations: { not_yet_approved: { format: "number | title | status | amount | created | age days", rows: ["007 | Steel | pending | 50 | 2026-11-01 | 60"], total: 1, value: 50.4 } },
      commitments: { count: 2, revised_value: 600, not_executed: { format: "number | title | vendor | status | revised value", rows: ["SC-1 | FRP | Opal | Approved | 400"], total: 1, value: 400 } },
      change_events: { format: "number | title | status | type | cost | revenue | created", cost_without_revenue: { count: 0, total: 0, rows: [] } },
      eots: { format: "type | number | title | status | issued | due", head_contract: { open: [], closed_count: 0 } },
      head_contracts: [{ status: "Approved", revised_contract_sum: 1000 }],
    },
    program: { starts: { project_start: "2024-06-27", contract_start: null }, contract_pc: { date: "2025-12-18", source: "project completion date" }, forecast_pc: { date: "2027-04-29", source: "budget forecast notes" } },
    completeness: {},
    analysis: null,
    budget_view_name: "Procore Standard Budget",
  };
  return { report, lines };
}

// ── report-json ──────────────────────────────────────────────────────────────

describe("costCodeTable", () => {
  it("drops blank lines, keeps cents, and adds last month's columns only when compared", () => {
    const { lines } = stored();
    expect(isActiveStoredLine(lines[3])).toBe(false);
    const t = costCodeTable(lines, true);
    expect(t.rows).toHaveLength(3);
    expect(t.columns.endsWith("prev over/(under) | movement | FTC movement")).toBe(true);
    // 1-01.L: over/(under) -50, last month 0, movement -50; forecast to complete 250 → 250.
    expect(t.rows[0].split(" | ").slice(-4)).toEqual(["-50.00", "0.00", "-50.00", "0.00"]);
    expect(costCodeTable(lines, false).columns.includes("prev over/(under)")).toBe(false);
  });

  it("keeps a removed code (figures only last month) and makes repeated codes unique", () => {
    const lines = [
      line("0-01.O", { status: "removed", prev_revised_budget: 15, prev_job_to_date: 0, prev_forecast_to_complete: 15, prev_forecast_final_cost: 15, prev_over_under: 0 }),
      line("0-01.O", { revised_budget: 10, forecast_final_cost: 10 }),
      line("0-01.O", { revised_budget: 5, forecast_final_cost: 5 }),
    ];
    const codes = costCodeTable(lines, true).rows.map((r) => r.split(" | ")[0]);
    expect(codes).toEqual(["0-01.O", "0-01.O (2)", "0-01.O (3)"]);
    expect(new Set(codes).size).toBe(3);
  });

  it("does not let a pipe in a description split the row", () => {
    const t = costCodeTable([line("1-01.L", { description: "Fees | council", revised_budget: 1, forecast_final_cost: 1 })], false);
    expect(t.rows[0].split(" | ")).toHaveLength(t.columns.split(" | ").length);
  });
});

describe("unapprovedRecoveries", () => {
  it("lists negative forecast lines, biggest first, and nothing when there are none", () => {
    const { lines } = stored();
    const r = unapprovedRecoveries(lines)!;
    expect(r.count).toBe(1);
    expect(r.total).toBe(-30);
    expect(r.rows[0]).toBe("1-01.L | -30 | Backcharge to sub / pending | 2026-12-01");
    expect(unapprovedRecoveries([line("1-01.L", { forecast_lines: [{ amount: 10 }] })])).toBeNull();
  });
});

describe("storedTrend", () => {
  it("needs two months, takes the final version of a month over a later draft, and stops at the report's month", () => {
    expect(storedTrend([header("2026-12")], "2026-12")).toBeNull();
    const t = storedTrend(
      [
        header("2026-11", { version: 1, status: "final", profit_approved: 187 }),
        header("2026-11", { version: 2, status: "draft", profit_approved: 999 }),
        header("2026-12", { profit_approved: 140 }),
        header("2027-01", { profit_approved: 1 }),
      ],
      "2026-12",
    )!;
    expect(t.rows).toHaveLength(2);
    expect(t.rows[0].split(" | ")[5]).toBe("187");
    expect(t.summary).toContain("fallen $47");
  });

  it("leaves an unknown figure blank rather than nil", () => {
    const t = storedTrend([header("2026-11", { claimed_to_date: null }), header("2026-12")], "2026-12")!;
    expect(t.rows[0].split(" | ")[7]).toBe("");
  });
});

describe("toReportObject", () => {
  it("carries the stored figures to the builder's fields", () => {
    const { report, lines } = stored();
    const R = toReportObject({ report, lines, history: [report.header] }) as Record<string, any>;
    expect(R.month).toBe("2026-12");
    expect(R.project.short_name).toBe("181 Test Street");
    expect(R.headline.revised_contract_sum).toBe(1000);
    expect(R.headline.forecast_cost_at_completion).toBe(900);
    // Procore's projected over/(under): what the cost code sheet must add up to.
    expect(R.headline.forecast_profit_loss).toBe(150);
    expect(R.headline.previous.forecast_profit_loss).toBe(200);
    expect(R.budget_totals["Pending VARs"]).toEqual({ current: 50, previous: 50 });
    expect(R.held_budget).toEqual({ codes: ["90-01.OC"], under_budget: 50, previous: 50 });
    expect(R.forecast_checks.rows).toEqual(["negative_forecast | 1-01.L | 30 | A / B"]);
    expect(R.contract_sum_check).toMatch(/^Yes/);
    expect(R.program).toMatchObject({ commencement: "2024-06-27", contract_pc: "2025-12-18", forecast_pc: "2027-04-29" });
    expect(R.compared_to).toContain("November");
    // Named for the month before the report month, so the files may say "Last month".
    expect(R.compared_label).toBeUndefined();
    // No analysis saved yet: the words are left for the PM.
    expect(R.groups).toEqual([]);
    expect(R.reasons).toEqual({});
  });

  it("keeps claimed to date as not known (null), never nil", () => {
    const { report, lines } = stored({ claimed: null });
    const R = toReportObject({ report, lines, history: [] }) as Record<string, any>;
    expect(R.cash_position.claimed_from_client_incl_retention).toBeNull();
    expect(R.client_claims).toBeUndefined();
  });

  it("says when the head contracts do not add up to the budget", () => {
    const { report, lines } = stored();
    (report.derived as Record<string, unknown>).head_contracts = [{ status: "Approved", revised_contract_sum: 900 }, { status: "Void", revised_contract_sum: 5000 }];
    const R = toReportObject({ report, lines, history: [] }) as Record<string, any>;
    expect(R.contract_sum_check).toBe("No: head contracts total $900, budget $1,000 (gap $100)");
  });
});

// ── compare ──────────────────────────────────────────────────────────────────

describe("compareReports", () => {
  const nov = {
    header: header("2026-11", { revised_budget: 1015, forecast_final_cost: 865, profit_approved: 150, claimed_to_date: null }),
    lines: [line("0-01.O", { revised_budget: 15, forecast_final_cost: 15 }), line("1-01.L", { revised_budget: 400, forecast_final_cost: 400 }), line("2-01.S", { revised_budget: 500, forecast_final_cost: 400 }), line("90-01.OC", { revised_budget: 100, forecast_final_cost: 50 })],
  };
  const dec = {
    header: header("2026-12", { revised_budget: 1020, forecast_final_cost: 925, profit_approved: 95 }),
    lines: [
      // The capture's placeholder for last month's code: not one of December's own lines.
      line("0-01.O", { status: "removed", prev_revised_budget: 15, prev_forecast_final_cost: 15, prev_over_under: 0 }),
      line("1-01.L", { revised_budget: 400, forecast_final_cost: 450 }),
      line("2-01.S", { revised_budget: 515, forecast_final_cost: 400 }),
      line("3-01.S", { status: "new", revised_budget: 5, forecast_final_cost: 25 }),
      line("90-01.OC", { revised_budget: 100, forecast_final_cost: 50 }),
    ],
  };

  it("puts the earlier month first whichever way it is called", () => {
    expect(compareReports(dec, nov).from.report_month).toBe("2026-11");
    expect(compareReports(nov, dec).to.report_month).toBe("2026-12");
  });

  it("marks new and removed codes and ties the code changes to the headline", () => {
    const c = compareReports(nov, dec);
    const by = Object.fromEntries(c.codes.map((x) => [x.code, x]));
    expect(by["0-01.O"].presence).toBe("only_from");
    expect(by["0-01.O"].change.revised_budget).toBe(-15);
    expect(by["3-01.S"].presence).toBe("only_to");
    expect(by["1-01.L"].change.forecast_final_cost).toBe(50);
    expect(by["2-01.S"].change.over_under).toBe(15);
    expect(c.ties).toEqual({ forecast_final_cost: true, revised_budget: true });
    expect(c.headline.find((h) => h.figure === "Forecast final cost")!.change).toBe(60);
  });

  it("gives no change for a figure one side does not know", () => {
    const c = compareReports(nov, dec);
    const claimed = c.headline.find((h) => h.figure.startsWith("Claimed"))!;
    expect(claimed.from).toBeNull();
    expect(claimed.change).toBeNull();
  });

  it("does not tie when a report's lines do not add up to its headline", () => {
    const broken = { header: dec.header, lines: dec.lines.slice(0, 3) };
    expect(compareReports(nov, broken).ties.forecast_final_cost).toBe(false);
  });

  it("keeps two lines with the same code apart and orders versions of one month", () => {
    const a = { header: header("2026-12", { version: 1 }), lines: [line("0-01.O", { revised_budget: 10, forecast_final_cost: 10 }), line("0-01.O", { revised_budget: 5, forecast_final_cost: 5 })] };
    const b = { header: header("2026-12", { version: 2 }), lines: [line("0-01.O", { revised_budget: 10, forecast_final_cost: 12 }), line("0-01.O", { revised_budget: 5, forecast_final_cost: 5 })] };
    const c = compareReports(b, a);
    expect(c.from.version).toBe(1);
    expect(c.codes.map((x) => x.code)).toEqual(["0-01.O", "0-01.O #2"]);
    expect(c.codes[0].change.forecast_final_cost).toBe(2);
    expect(c.codes[1].change.forecast_final_cost).toBe(0);
  });
});

// ── The built files ──────────────────────────────────────────────────────────

async function sheetText(buffer: Buffer, sheet: string): Promise<string[]> {
  const wb = new ExcelJS.Workbook();
  // exceljs's types predate Node's generic Buffer.
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet(sheet)!;
  const out: string[] = [];
  ws.eachRow((row) => {
    const cells: string[] = [];
    row.eachCell((cell) => {
      const v = cell.value as unknown;
      cells.push(v && typeof v === "object" && "formula" in (v as object) ? `=${(v as { formula: string }).formula}` : String(v));
    });
    out.push(cells.join(" ¦ "));
  });
  return out;
}

describe("buildReportPack", () => {
  it("builds the Fleek workbook and report from a stored report, and the cost codes tie", async () => {
    const { report, lines } = stored();
    const pack = await buildReportPack({ report, lines, history: [header("2026-11", { status: "final" }), report.header] }, "both");
    expect(pack.files.map((f) => f.kind)).toEqual(["workbook", "report", "annex_a", "cr_form"]);
    expect(pack.files[0].name).toBe("007 181 Test Street CR Dec 26.xlsx");
    for (const f of pack.files) {
      // Both formats are zip files.
      expect(f.buffer.subarray(0, 2).toString()).toBe("PK");
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(pack.summary).toMatchObject({ codes: 3, ties: true, whole_project_under_over: 150, claimed_to_date_known: true });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(pack.files[0].buffer as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "To confirm", "Groups", "Top 20", "Movements", "Trend", "Registers", "Annex A", "All codes"]);

    const codes = await sheetText(pack.files[0].buffer, "All codes");
    expect(codes.filter((r) => /1-01\.L|2-01\.S|90-01\.OC/.test(r))).toHaveLength(3);
    const annex = (await sheetText(pack.files[0].buffer, "Annex A")).join("\n");
    expect(annex).toContain("Head contract claims (to claim 3");
    expect(annex).toContain("¦ 500 ¦ 400 ¦");
    expect((await sheetText(pack.files[0].buffer, "Trend")).join("\n")).toContain("2026-11");
  });

  it("leaves claimed to date to fill in, and says so, when it is not known", async () => {
    const { report, lines } = stored({ claimed: null });
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    expect(pack.summary.claimed_to_date_known).toBe(false);
    const annex = (await sheetText(pack.files[0].buffer, "Annex A")).join("\n");
    expect(annex).toContain("Not known");
    expect(annex).not.toMatch(/Head contract claims[^\n]*¦ 0 ¦ 400/);
    const confirm = (await sheetText(pack.files[0].buffer, "To confirm")).join("\n");
    expect(confirm).toContain("Claimed to date is not known");
  });
});

// ── What the capture could not read: not known, never none or nil ────────────

/** A cell of the Annex A sheet, found by the row's hidden key in column H. */
async function annexCell(buffer: Buffer, key: string, col: string): Promise<unknown> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Annex A")!;
  let found: unknown = "(no such row)";
  ws.eachRow((row, i) => {
    if (String(row.getCell(8).value ?? "") === key) found = ws.getCell(`${col}${i}`).value;
  });
  return found;
}

describe("a report with registers that were not read", () => {
  function unread() {
    const { report, lines } = stored();
    const d = report.derived as Record<string, unknown>;
    d.variations = null;
    d.commitments = null;
    d.change_events = null;
    d.eots = null;
    report.header = { ...report.header, complete: false };
    report.completeness = {
      sections: [
        { section: "variations", status: "failed", error: "Procore 503" },
        { section: "commitments", status: "partial", note: "200 of 340 rows" },
        { section: "forecast_lines", status: "complete" },
      ],
      problems: ["variations: not read (Procore 503)", "commitments: 200 of 340 rows"],
    };
    return { report, lines };
  }

  it("says why each part is not known", () => {
    const { report } = unread();
    const nk = notKnown(report);
    expect(Object.keys(nk).sort()).toEqual(["change_events", "commitments", "eots", "money_to_chase", "variations"]);
    expect(nk.variations).toContain("could not be read from Procore");
    expect(nk.variations).toContain("Procore 503");
    expect(nk.commitments).toContain("not read in full");
    expect(nk.money_to_chase).toContain("change events with cost but no client revenue");
    // Everything read: nothing is unknown.
    expect(notKnown(stored().report)).toEqual({});
  });

  it("does not count work-not-yet-claimed as checked when claimed to date is not known", () => {
    expect(notKnown(stored({ claimed: null }).report).money_to_chase).toContain("claimed to date is not known");
  });

  it("treats forecast lines as not held for a snapshot report", () => {
    const { report } = stored();
    report.header = { ...report.header, source: "snapshot", as_of_snapshot_name: "December" };
    expect(notKnown(report).unapproved_recoveries).toContain("live budget only");
  });

  it("prints Not known in the files, not None or nil, and raises each on To confirm", async () => {
    const { report, lines } = unread();
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    expect(pack.summary.capture_complete).toBe(false);
    expect(pack.summary.not_known).toContain("variations");

    const registers = (await sheetText(pack.files[0].buffer, "Registers")).join("\n");
    expect(registers).toMatch(/Client variations not yet approved\nNot known: the client variations register could not be read/);
    expect(registers).toMatch(/Commitments not executed \(unsigned\)\nNot known:/);
    expect(registers).toMatch(/Change events with cost but no client revenue\nNot known:/);
    expect(registers).toMatch(/Open EOTs and delay notices\nNot known:/);
    expect(registers).toContain("This list may be incomplete");

    const annex = (await sheetText(pack.files[0].buffer, "Annex A")).join("\n");
    expect(annex).toContain("Not known: the client variations register");
    expect(annex).toContain("Trade value let is not known");
    expect(await annexCell(pack.files[0].buffer, "trade_pct", "C")).toBeNull();

    const confirm = (await sheetText(pack.files[0].buffer, "To confirm")).join("\n");
    expect(confirm).toContain("Client variations not yet approved: not known");
    expect(confirm).toContain("variations: not read (Procore 503)");
    expect(confirm).toContain("commitments: 200 of 340 rows");

    const summary = (await sheetText(pack.files[0].buffer, "Summary")).join("\n");
    expect(summary).toContain("NOT COMPLETE: 2 problems");
    expect(summary).toMatch(/Everything was read from Procore in full[^\n]*No: 2 problems/);
  });

  it("says Yes on the data check row for a complete capture", async () => {
    const { report, lines } = stored();
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    expect(pack.summary).toMatchObject({ capture_complete: true, not_known: [] });
    expect((await sheetText(pack.files[0].buffer, "Summary")).join("\n")).toMatch(/Everything was read from Procore in full[^\n]*¦ Yes/);
    // The register's own total, to the cent, with its count.
    expect((await sheetText(pack.files[0].buffer, "Registers")).join("\n")).toMatch(/Total \(1 item\) ¦ 50\.4/);
  });
});

describe("lists the stored summary keeps only part of", () => {
  it("shows how many are not listed and totals all of them", async () => {
    const { report, lines } = stored();
    const rows = Array.from({ length: 10 }, (_, i) => `CE-${i + 1} | Event ${i + 1} | Open | TBD | 1000 | 0 | 2026-11-01`);
    (report.derived as Record<string, unknown>).change_events = { format: "number | title | status | type | cost | revenue | created", cost_without_revenue: { count: 12, total: 12000.55, rows } };
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    const registers = (await sheetText(pack.files[0].buffer, "Registers")).join("\n");
    expect(registers).toContain("Plus 2 more not listed here");
    expect(registers).toMatch(/Total \(12 items\) ¦ 12000\.55/);
  });
});

describe("last month's column", () => {
  it("is blank, not nil, when the capture had nothing to compare with", async () => {
    const { report, lines } = stored();
    (report.totals as Record<string, unknown>).previous = null;
    (report.derived as { checks: { held_budget: Record<string, unknown> } }).checks.held_budget.previous = null;
    const flat = lines.map((l) => ({ ...l, prev_revised_budget: null, prev_job_to_date: null, prev_forecast_to_complete: null, prev_forecast_final_cost: null, prev_over_under: null }));
    const pack = await buildReportPack({ report, lines: flat, history: [] }, "fleek");
    for (const key of ["abc", "hcv", "eac", "pending", "held"]) expect(await annexCell(pack.files[0].buffer, key, "D"), key).toBeNull();
  });

  it("keeps a real nil as 0 when there is a comparison", async () => {
    const { report, lines } = stored();
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    // No approved variations last month: 0, so the totals below it still calculate.
    expect(await annexCell(pack.files[0].buffer, "hcv", "D")).toBe(0);
    expect(await annexCell(pack.files[0].buffer, "abc", "D")).toBe(0);
    expect(await annexCell(pack.files[0].buffer, "pending", "D")).toBe(50);
    expect(await annexCell(pack.files[0].buffer, "eac", "D")).toBe(850);
  });

  it("does not carry a Not known or an uncalculated cell forward as 0", async () => {
    const R = toReportObject({ ...stored({ claimed: null }), history: [] });
    const first = await buildPack(R, { layout: "fleek" });
    const next = await buildPack(R, { layout: "fleek", previous: first.files[0].buffer });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(next.files[0].buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Annex A")!;
    const lastMonth: Record<string, unknown> = {};
    ws.eachRow((row, i) => {
      const key = String(row.getCell(8).value ?? "");
      if (["claim_pct", "cost_pct", "program_pct"].includes(key)) lastMonth[key] = ws.getCell(`B${i}`).value;
    });
    expect(lastMonth).toEqual({ claim_pct: null, cost_pct: null, program_pct: null });
    // A typed figure does carry: last month's contract sum.
    expect(await annexCell(next.files[0].buffer, "contract_original", "D")).toBe(1000);
  });
});

describe("a comparison snapshot that is not last month's", () => {
  it("reads a snapshot's name the way the capture does", () => {
    for (const [month, name, want] of [
      ["2026-12", "November Snapshot", true],
      ["2026-12", "Nov 26 Forecast", true],
      ["2026-12", "April 25", false],
      ["2026-10", "Sept forecast", true],
      ["2027-01", "December 26", true],
      ["2026-12", "Budget entry (forecast 1)", false],
      ["2026-12", null, false],
    ] as Array<[string, string | null, boolean]>) {
      expect(comparisonIsLastMonth(month, name), `${month} / ${name}`).toBe(want);
      // The same answer as the rule that picks the comparison snapshot.
      const prev = Number(month.slice(5)) === 1 ? 12 : Number(month.slice(5)) - 1;
      if (name) expect(nameMentionsMonth(name, prev), name).toBe(want);
    }
  });

  it("does not say snapshot twice when the name already ends with it", () => {
    expect(snapshotInWords("April 25")).toBe(`"April 25" snapshot`);
    expect(snapshotInWords("July 2025 Snapshot ")).toBe(`"July 2025 Snapshot"`);
  });

  it("names the snapshot in the files instead of saying Last month", async () => {
    const { report, lines } = stored();
    report.header.compare_snapshot_name = "April 25";
    const R = toReportObject({ report, lines, history: [] }) as Record<string, any>;
    expect(R.compared_label).toBe('"April 25" snapshot');
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(pack.files[0].buffer as unknown as ArrayBuffer);
    const heads = (name: string, row: number) => (wb.getWorksheet(name)!.getRow(row).values as unknown[]).map((v) => String(v ?? ""));
    expect(heads("Summary", 8)).toContain('"April 25" snapshot');
    expect(heads("Summary", 8)).not.toContain("Last month");
    expect(heads("Groups", 4)).toEqual(expect.arrayContaining(['"April 25" snapshot', "Moved since then"]));
    expect(heads("All codes", 4).some((h) => h.includes('"April 25" snapshot under / (over)'))).toBe(true);
  });

  it("still says Last month when the snapshot is named for the month before", async () => {
    const { report, lines } = stored();
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(pack.files[0].buffer as unknown as ArrayBuffer);
    expect((wb.getWorksheet("Summary")!.getRow(8).values as unknown[]).map(String)).toContain("Last month");
  });
});

describe("the report's own version in the trend", () => {
  it("uses the report being built for its own month, not another version", () => {
    const v1 = header("2026-12", { version: 1, profit_approved: 177 });
    const v2 = header("2026-12", { version: 2, profit_approved: 999 });
    const nov = header("2026-11", { profit_approved: 100 });
    const t = storedTrend([nov, v1, v2], "2026-12", v1)!;
    expect(t.rows[1].split(" | ")[5]).toBe("177");
    expect(t.summary).toContain("risen $77");
    // A draft v2 built while v1 is final still shows v2's own figures.
    const final1 = { ...v1, status: "final" as const };
    expect(storedTrend([nov, final1, v2], "2026-12", v2)!.rows[1].split(" | ")[5]).toBe("999");
  });
});

describe("program dates in the files", () => {
  it("measures delay from the revised date for PC and keeps the original date", async () => {
    const { report, lines } = stored();
    report.program = { ...(report.program as object), revised_contract_pc: { date: "2026-06-18", source: "head contract variations" } };
    const R = toReportObject({ report, lines, history: [] }) as Record<string, any>;
    expect(R.program).toMatchObject({ contract_pc: "2025-12-18", revised_contract_pc: "2026-06-18", forecast_pc: "2027-04-29" });
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    const annex = (await sheetText(pack.files[0].buffer, "Annex A")).join("\n");
    expect(annex).toContain("Revised date for PC (approved extensions of time)");
    expect(annex).toContain("Delay is measured from this date.");
  });

  it("has no revised date when nothing moved it", () => {
    const { report, lines } = stored();
    report.program = { ...(report.program as object), revised_contract_pc: { date: "2025-12-18", source: "same" } };
    expect((toReportObject({ report, lines, history: [] }) as Record<string, any>).program.revised_contract_pc).toBeNull();
  });
});

describe("dates", () => {
  it("uses the Sydney day, not the UTC day", () => {
    expect(sydneyDate("2026-12-31T22:00:00Z")).toBe("2027-01-01");
    expect(sydneyDate("2026-12-31T02:00:00Z")).toBe("2026-12-31");
  });
});

describe("repeated cost codes", () => {
  it("pairs them by Procore's budget line id, so the removed one is the one shown as removed", () => {
    const a = line("U", { budget_line_item_id: 1, revised_budget: 10, forecast_final_cost: 10 });
    const b = line("U", { budget_line_item_id: 2, revised_budget: 20, forecast_final_cost: 20 });
    const bLater = line("U", { budget_line_item_id: 2, revised_budget: 20, forecast_final_cost: 20 });
    const pairs = pairLines([a, b], [bLater]);
    expect(pairs.find((p) => p.to === bLater)!.from).toBe(b);
    expect(pairs.find((p) => p.from === a)!.to).toBeNull();

    const c = compareReports({ header: header("2026-11"), lines: [a, b] }, { header: header("2026-12"), lines: [bLater] });
    const unchanged = c.codes.find((x) => x.presence === "both")!;
    expect(unchanged.change.forecast_final_cost).toBe(0);
    const removed = c.codes.find((x) => x.presence === "only_from")!;
    expect(removed.change.forecast_final_cost).toBe(-10);
  });

  it("keeps a To confirm item for each finding on a repeated code", async () => {
    const { report, lines } = stored();
    (report.derived as { checks: Record<string, unknown> }).checks.forecast = [
      { check: "cost_without_budget", code: "Uncoded", amount: 5000, detail: "first line" },
      { check: "cost_without_budget", code: "Uncoded", amount: 9000, detail: "second line" },
    ];
    const pack = await buildReportPack({ report, lines, history: [] }, "fleek");
    const confirm = (await sheetText(pack.files[0].buffer, "To confirm")).join("\n");
    expect(confirm).toContain("first line");
    expect(confirm).toContain("second line");
  });
});

// ── Stage 3: the written analysis, questions carried forward, the CA comparison ──

function analysis(f: Partial<CostAnalysis> = {}): CostAnalysis {
  return analysisSchema.parse({
    groups: [
      { name: "Site running", codes: ["1-01.L"], reason: "Site manager on longer than allowed." },
      { name: "Trades", codes: ["2-01.S", "90-01.OC"], reason: "Savings on the steel package." },
    ],
    reasons: { "1-01.L": "Extra three weeks of supervision." },
    confirm: [{ id: "pm:steel-saving", area: "Steel", item: "Is the steel saving real?", figure: 100 }],
    answers: { summary: ["On budget.", "- [PM to confirm: completion date]"] },
    ...f,
  });
}

function item(ref: string, f: Partial<StoredItem> = {}): StoredItem {
  return { id: ref, ref, kind: ref.split(":")[0], code: null, question: "Q", amount: null, status: "open", answer: null, answered_by: null, first_month: "2026-11", last_month: "2026-11", report_id: null, updated_at: "2026-12-05T01:00:00Z", ...f };
}

describe("checkAnalysis", () => {
  it("passes an analysis that covers the stored cost codes", () => {
    const { lines } = stored();
    const c = checkAnalysis(analysis(), lines);
    expect(c.problems).toEqual([]);
    expect(c.stats).toMatchObject({ codes_in_report: 3, groups: 2, codes_grouped: 3, not_grouped: [], questions: 1, sections_answered: 1, pm_to_confirm_markers: 1 });
  });

  it("blocks a group or reason that names a code the report does not have, and a code in two groups", () => {
    const { lines } = stored();
    const c = checkAnalysis(
      analysis({
        groups: [
          { name: "A", codes: ["1-01.L", "7-77.X"], reason: "" },
          { name: "B", codes: ["1-01.L", "2-01.S"], reason: "" },
        ],
        reasons: { "8-88.X": "nothing" },
      }),
      lines,
    );
    expect(c.problems.join("\n")).toContain("7-77.X");
    expect(c.problems.join("\n")).toContain('Code 1-01.L is in two groups: "A" and "B"');
    expect(c.problems.join("\n")).toContain("8-88.X");
  });

  it("warns, but does not block, when codes are left out of every group or have no reason", () => {
    const { lines } = stored();
    const c = checkAnalysis(analysis({ groups: [{ name: "A", codes: ["2-01.S"], reason: "" }], reasons: {} }), lines);
    expect(c.problems).toEqual([]);
    expect(c.stats.not_grouped).toEqual(["1-01.L", "90-01.OC"]);
    expect(c.warnings.join("\n")).toContain("Not grouped yet");
    // 1-01.L is over budget, so the report lists it and it needs a reason.
    expect(c.stats.reasons_missing).toContain("1-01.L");
  });

  it("blocks two questions with the same id, and refuses an id that would not carry", () => {
    const { lines } = stored();
    const q = { id: "pm:same", area: "A", item: "One?" };
    expect(checkAnalysis(analysis({ confirm: [q, { ...q, item: "Two?" }] }), lines).problems.join("\n")).toContain("pm:same");
    expect(analysisSchema.safeParse({ groups: [], reasons: {}, confirm: [{ id: "Steel saving", area: "A", item: "B" }] }).success).toBe(false);
  });

  it("gives two removed lines of one code their own names, so neither is lost from a group", () => {
    const gone = { status: "removed" as const, prev_revised_budget: 1000, prev_job_to_date: 0, prev_forecast_to_complete: 1000 };
    const lines = [
      line("U", { revised_budget: 100, forecast_final_cost: 150, prev_revised_budget: 100, prev_forecast_final_cost: 100, prev_over_under: 0 }),
      line("U", { ...gone, prev_forecast_final_cost: 3000, prev_over_under: -2000 }),
      line("U", { ...gone, prev_forecast_final_cost: 2000, prev_over_under: -1000 }),
    ];
    const codes = costCodeTable(lines, true).rows.map((r) => r.split(" | ")[0]);
    expect(codes).toEqual(["U", "U (removed)", "U (removed 2)"]);
    const a = analysis({ groups: [{ name: "All", codes, reason: "Everything." }], reasons: {}, confirm: [], answers: {} });
    expect(checkAnalysis(a, lines).problems).toEqual([]);
    // -50 now against -3,000 last month: every line counted once.
    expect(groupTotals(a, lines)).toEqual([{ group: "All", codes: 3, over_under: -50, movement: 2950 }]);
  });

  it("asks for a reason for the 20 biggest overruns and every move of $1,000 or more", () => {
    const table = (rows: Array<[string, number, number?]>, compared = true) => ({
      columns: `code | over/(under)${compared ? " | movement" : ""}`,
      rows: rows.map(([code, ou, mv]) => [code, ou.toFixed(2), ...(compared ? [(mv ?? 0).toFixed(2)] : [])].join(" | ")),
    });
    // 25 codes over budget: only the 20 worst need a reason.
    const over = Array.from({ length: 25 }, (_, i) => [`C${String(i + 1).padStart(2, "0")}`, -(i + 1) * 100, 0] as [string, number, number]);
    const needed = codesNeedingReasons(table(over));
    expect(needed).toHaveLength(20);
    expect(needed).toContain("C25");
    expect(needed).not.toContain("C05");
    // A move of exactly $1,000 either way counts; $999.99 does not. Under budget and steady needs none.
    expect(codesNeedingReasons(table([["A", 500, 1000], ["B", 500, -1000], ["C", 500, 999.99], ["D", 500, 0]]))).toEqual(["A", "B"]);
    // Over by less than 50 cents is not an overrun, as on the Top 20 sheet.
    expect(codesNeedingReasons(table([["A", -0.4, 0], ["B", -0.51, 0]]))).toEqual(["B"]);
    // With nothing to compare with, only the overruns.
    expect(codesNeedingReasons(table([["A", -10], ["B", 10]], false))).toEqual(["A"]);
  });

  it("adds each group up from the stored figures", () => {
    const { lines } = stored();
    expect(groupTotals(analysis(), lines)).toEqual([
      { group: "Site running", codes: 1, over_under: -50, movement: -50 },
      { group: "Trades", codes: 2, over_under: 200, movement: 0 },
    ]);
  });
});

describe("a saved analysis in the files", () => {
  it("groups the codes, prints the reasons and raises the questions", async () => {
    const { report, lines } = stored();
    const pack = await buildReportPack({ report: { ...report, analysis: analysis() }, lines, history: [] }, "fleek");
    expect(pack.summary).toMatchObject({ groups: 2, not_grouped: [], ties: true });
    const groups = (await sheetText(pack.files[0].buffer, "Groups")).join("\n");
    expect(groups).toContain("Site running");
    expect(groups).toContain("Site manager on longer than allowed.");
    expect(pack.confirm.map((c) => c.id)).toEqual(expect.arrayContaining(["pm:steel-saving", "check:negative_forecast:1-01.L"]));
    expect((await sheetText(pack.files[0].buffer, "To confirm")).join("\n")).toContain("Is the steel saving real?");
  });
});

describe("questions carried from month to month", () => {
  it("carries questions, checks, money to chase and open wording, not the checklist or data items", () => {
    const carried = itemsToCarry([
      { id: "pm:steel-saving", area: "Steel", item: "Is the saving real?", figure: 100, why: "It holds the margin up.", who: "PM", status: "Open" },
      { id: "check:negative_forecast:1-01.L", area: "Forecast check", item: "Negative forecast", figure: 30, why: "", who: "PM", status: "Open" },
      { id: "chase:unclaimed-work", area: "Money to chase", item: "Work done", figure: 20, why: "", who: "CA", status: "Open" },
      { id: "checklist:Cost forecasting completed", area: "Checklist", item: "Cost forecasting completed", figure: null, why: "", who: "PM", status: "Open" },
      { id: "data:variations-not-known", area: "Data", item: "Variations not known", figure: null, why: "", who: "CA", status: "Open" },
    ]);
    expect(carried.map((c) => c.ref)).toEqual(["pm:steel-saving", "check:negative_forecast:1-01.L", "chase:unclaimed-work"]);
    expect(carried[0]).toMatchObject({ kind: "pm", amount: 100, question: "Is the saving real? It holds the margin up." });
    expect(itemsToCarry([{ id: "chase:late-claims", area: "Money to chase", item: "Late claims", figure: 5, why: "Three are overdue.", who: "CA", status: "Open" }])[0].question).toBe("Late claims: Three are overdue.");
    expect(carried[1]).toMatchObject({ kind: "check", code: "1-01.L" });
  });

  it("shows an earlier month's question as open since then, or with its answer", () => {
    const kept = keptAnswers(
      [
        item("pm:old-open"),
        item("pm:old-answered", { status: "answered", answer: "Yes, signed 3 Dec.", answered_by: "jordan@example.com" }),
        item("pm:dropped", { status: "dropped", answer: "Not needed." }),
      ],
      "2026-12",
    );
    expect(kept["pm:old-open"]).toMatchObject({ status: "Open", note: "Open since November 2026", answer: "" });
    expect(kept["pm:old-answered"]).toMatchObject({ status: "Confirmed", answer: "Yes, signed 3 Dec.", initials: "jordan", date: "2026-12-05", note: "Raised November 2026, answered 2026-12-05" });
    expect(kept["pm:dropped"].status).toBe("Not needed");
  });

  it("dates an answer by the Sydney day it was given", () => {
    // 10pm UTC on the 5th is 9am on the 6th in Sydney.
    const kept = keptAnswers([item("pm:a", { status: "answered", answer: "Yes.", answered_by: "pm@example.com", updated_at: "2026-12-05T22:00:00Z" })], "2026-12");
    expect(kept["pm:a"]).toMatchObject({ date: "2026-12-06", note: "Raised November 2026, answered 2026-12-06" });
  });

  it("shows what is known on the day the files are built, so an earlier month built again shows an answer given since", () => {
    const kept = keptAnswers([item("pm:a", { first_month: "2026-11", last_month: "2027-01", status: "answered", answer: "Fixed in the January forecast.", answered_by: "pm@example.com", updated_at: "2027-02-10T01:00:00Z" })], "2026-11");
    expect(kept["pm:a"]).toMatchObject({ status: "Confirmed", answer: "Fixed in the January forecast.", date: "2027-02-10" });
  });

  it("shows a question opened again as open, with the earlier answer beside it", () => {
    const again = item("chase:unclaimed", { answer: "Earlier answer (answered for November 2026 at $50,000): Covered by claim 7" });
    expect(keptAnswers([again], "2026-12")["chase:unclaimed"]).toMatchObject({ status: "Open", initials: "", date: "", answer: again.answer, note: "Raised November 2026. Open again: the figure has changed since it was answered" });
    // Even when it was first raised this month (a later version of the month changed the figure).
    expect(keptAnswers([{ ...again, first_month: "2026-12", last_month: "2026-12" }], "2026-12")["chase:unclaimed"].status).toBe("Open");
  });

  it("leaves a question first raised this month as new, and never shows a later month's question", () => {
    const kept = keptAnswers([item("pm:new", { first_month: "2026-12", last_month: "2026-12" }), item("pm:later", { first_month: "2027-01", last_month: "2027-01", status: "answered", answer: "x" })], "2026-12");
    expect(kept).toEqual({});
    // Answered in the month it was raised: the answer shows.
    expect(keptAnswers([item("pm:new", { first_month: "2026-12", status: "closed", answer: "Fixed." })], "2026-12")["pm:new"]).toMatchObject({ status: "Confirmed", answer: "Fixed." });
  });

  const raise = (ref: string, amount: number | null, question = "Q") => ({ ref, kind: ref.split(":")[0], code: null, question, amount });

  it("adds a new question, carries an old one, and changes nothing that has not changed", () => {
    const plan = planRaise([item("pm:old", { report_id: "r-dec", last_month: "2026-12" })], [raise("pm:old", null), raise("pm:new", 10), raise("pm:new", 10)], "2026-12", "r-dec");
    expect(plan.inserts).toEqual([{ ...raise("pm:new", 10), first_month: "2026-12", last_month: "2026-12" }]);
    expect(plan.updates).toEqual([]);
    expect(plan.counts).toEqual({ raised: 2, new_this_month: 1, carried: 1, reopened: 0 });
  });

  it("moves the wording and figure on with the latest month, and counts by the month a question was first raised", () => {
    const plan = planRaise([item("check:x", { amount: 30, question: "Old wording" })], [raise("check:x", 30.4, "New wording")], "2026-12", "r-dec");
    expect(plan.updates).toEqual([{ id: "check:x", ref: "check:x", reopened: false, set: { last_month: "2026-12", report_id: "r-dec", question: "New wording", amount: 30.4 } }]);
    expect(plan.counts).toMatchObject({ carried: 1, new_this_month: 0 });
    // Built again in the month it was first raised, it is still this month's question.
    expect(planRaise([item("check:x", { first_month: "2026-12", last_month: "2026-12", report_id: "r-dec" })], [raise("check:x", null)], "2026-12", "r-dec").counts).toMatchObject({ carried: 0, new_this_month: 1 });
  });

  it("opens an answered question again when it comes back with a different figure, keeping the earlier answer", () => {
    const answered = item("chase:Work done but not yet claimed", { status: "answered", amount: 50000, answer: "Covered by claim 7", answered_by: "ca@example.com" });
    const plan = planRaise([answered], [raise(answered.ref, 250000)], "2026-12", "r-dec");
    expect(plan.counts.reopened).toBe(1);
    expect(plan.updates[0]).toMatchObject({ reopened: true, set: { status: "open", amount: 250000, answered_by: null, answer: "Earlier answer (answered for November 2026 at $50,000): Covered by claim 7" } });
    // The same for one that was closed or dropped.
    for (const status of ["closed", "dropped"] as const) {
      const p = planRaise([{ ...answered, status }], [raise(answered.ref, 250000)], "2026-12", "r-dec");
      expect(p.updates[0].set).toMatchObject({ status: "open", answer: `Earlier answer (${status} for November 2026 at $50,000): Covered by claim 7` });
    }
  });

  it("leaves an answer in place when the figure is the same to the dollar, or there is no figure", () => {
    const answered = item("check:x", { status: "closed", amount: 50000, answer: "Forecast corrected.", answered_by: "ca@example.com" });
    const same = planRaise([answered], [raise("check:x", 50000.4)], "2026-12", "r-dec");
    expect(same.counts.reopened).toBe(0);
    expect(same.updates[0].set.status).toBeUndefined();
    const text = planRaise([item("text:summary:completion date", { status: "answered", answer: "29 April." })], [raise("text:summary:completion date", null)], "2026-12", "r-dec");
    expect(text.counts.reopened).toBe(0);
    expect(amountChanged(null, null)).toBe(false);
    expect(amountChanged(null, 0)).toBe(true);
    expect(amountChanged(10, 10.99)).toBe(false);
    expect(amountChanged(10, 11)).toBe(true);
  });

  it("does not let an earlier month built again overwrite what a later month recorded", () => {
    const held = item("check:x", { first_month: "2026-11", last_month: "2026-12", status: "answered", amount: 80, question: "December wording", answer: "Yes.", report_id: "r-dec" });
    const plan = planRaise([held], [raise("check:x", 30, "November wording")], "2026-11", "r-nov");
    expect(plan.updates).toEqual([]);
    expect(plan.counts).toMatchObject({ reopened: 0, new_this_month: 1 });
    // An earlier month than it was first raised in only moves the first month back.
    expect(planRaise([held], [raise("check:x", 30, "October wording")], "2026-10", "r-oct").updates).toEqual([{ id: "check:x", ref: "check:x", reopened: false, set: { first_month: "2026-10" } }]);
  });

  it("records a month's questions from its newest version that is not superseded", () => {
    const v = (version: number, status: ReportHeader["status"]) => ({ id: `v${version}`, version, status });
    expect(questionsFollow([v(1, "draft"), v(2, "draft")])).toBe("v2");
    expect(questionsFollow([v(1, "final"), v(2, "draft")])).toBe("v2");
    expect(questionsFollow([v(1, "superseded"), v(2, "final")])).toBe("v2");
    expect(questionsFollow([v(1, "final"), v(2, "superseded")])).toBe("v1");
    expect(questionsFollow([])).toBeNull();
  });

  it("counts a question as raised for every month between its first and last", () => {
    const octToDec = { first_month: "2026-10", last_month: "2026-12" };
    expect(raisedFor(octToDec, "2026-11")).toBe(true);
    expect(raisedFor(octToDec, "2026-10")).toBe(true);
    expect(raisedFor(octToDec, "2026-12")).toBe(true);
    expect(raisedFor(octToDec, "2026-09")).toBe(false);
    expect(raisedFor(octToDec, "2027-01")).toBe(false);
  });

  it("opens the To confirm sheet with the kept answers", async () => {
    const { report, lines } = stored();
    const answers = keptAnswers([item("pm:steel-saving", { status: "answered", answer: "Yes, order placed.", answered_by: "pm@example.com" }), item("check:negative_forecast:1-01.L")], "2026-12");
    const pack = await buildReportPack({ report: { ...report, analysis: analysis() }, lines, history: [] }, "fleek", { answers });
    const byId = new Map(pack.confirm.map((c) => [c.id, c]));
    expect(byId.get("pm:steel-saving")!.status).toBe("Confirmed");
    expect(byId.get("check:negative_forecast:1-01.L")!.status).toBe("Open");
    const sheet = (await sheetText(pack.files[0].buffer, "To confirm")).join("\n");
    expect(sheet).toContain("Yes, order placed.");
    expect(sheet).toContain("Open since November 2026");
    expect(sheet).toContain("New this month");
    // Answered items are not counted as open.
    const before = await buildReportPack({ report: { ...report, analysis: analysis() }, lines, history: [] }, "fleek");
    expect(pack.summary.open_items).toBe(before.summary.open_items - 1);
  });
});

describe("ours against the CA's report", () => {
  it("reads our figure from the stored report and works out the difference", () => {
    const { report, lines } = stored();
    const c = buildComparison(
      [
        { figure: "revised_budget", theirs: 1000 },
        { figure: "forecast_final_cost", theirs: 880, cause: "timing", explanation: "The CA's file was saved on 21 Dec, before invoice 1234 was coded." },
        { figure: "claimed_to_date", theirs: 560 },
        { figure: "code:1-01.L:forecast_final_cost", theirs: 450 },
        { figure: "last_month_forecast_final_cost", theirs: 850 },
      ],
      report,
      lines,
    );
    expect(c.problems).toEqual([]);
    expect(c.rows.map((r) => [r.figure, r.ours, r.theirs, r.difference, r.cause])).toEqual([
      ["Revised budget (contract sum)", 1000, 1000, 0, "match"],
      ["Forecast final cost", 900, 880, 20, "timing"],
      ["Claimed to date incl. retention", 500, 560, -60, "unresolved"],
      ["1-01.L 1-01.L description: forecast final cost", 450, 450, 0, "match"],
      ["Last month: forecast final cost", 850, 850, 0, "match"],
    ]);
    expect(c.summary).toMatchObject({ rows: 5, matched: 3, explained: 1, unresolved: 1, total_abs_difference_unresolved: 60 });
  });

  it("will not call a difference a match, or name a cause without evidence", () => {
    const { report, lines } = stored();
    const c = buildComparison(
      [
        { figure: "revised_budget", theirs: 990, cause: "match" },
        { figure: "forecast_final_cost", theirs: 880, cause: "ca_error", explanation: "wrong" },
      ],
      report,
      lines,
    );
    expect(c.rows).toEqual([]);
    expect(c.problems.join("\n")).toContain("cannot be a match");
    expect(c.problems.join("\n")).toContain('"ca_error" without saying why');
  });

  it("refuses a typed figure of ours that disagrees with the stored report, an unknown figure and a repeat", () => {
    const { report, lines } = stored();
    const c = buildComparison(
      [
        { figure: "revised_budget", theirs: 1000, ours: 1200 },
        { figure: "gross_margin", theirs: 1 },
        { figure: "code:7-77.X:committed", theirs: 1 },
        { figure: "code:1-01.L:spent", theirs: 1 },
        { figure: "job_to_date", theirs: 400 },
        { figure: "job_to_date", theirs: 400 },
      ],
      report,
      lines,
    );
    expect(c.rows.map((r) => r.key)).toEqual(["job_to_date"]);
    expect(c.problems).toHaveLength(5);
    expect(c.problems.join("\n")).toContain("the stored report holds 1000");
    expect(c.problems.join("\n")).toContain("no cost code 7-77.X");
    expect(c.problems.join("\n")).toContain('unknown column "spent"');
    expect(c.problems.join("\n")).toContain("listed twice");
  });

  it("keeps a figure that is not known as not known: no difference, and never a match", () => {
    const { report, lines } = stored({ claimed: null });
    const c = buildComparison([{ figure: "claimed_to_date", theirs: 560 }, { figure: "cash_position", theirs: null }], report, lines);
    expect(c.rows.map((r) => [r.ours, r.theirs, r.difference, r.cause])).toEqual([
      [null, 560, null, "unresolved"],
      [null, null, null, "unresolved"],
    ]);
    expect(buildComparison([{ figure: "claimed_to_date", theirs: 560, cause: "match" }], report, lines).problems.join("\n")).toContain("our figure is not known");
  });

  it("takes a figure Holdpoint does not store as an 'other' row, and says so", () => {
    const { report, lines } = stored();
    const c = buildComparison([{ figure: "other:Preliminaries forecast", ours: 100, theirs: 120, cause: "basis", explanation: "The CA counts 1-04 and 1-05 as preliminaries; we count Fleek staff codes only." }], report, lines);
    expect(c.rows[0]).toMatchObject({ figure: "Preliminaries forecast", ours: 100, theirs: 120, difference: -20, cause: "basis", ours_from_store: false });
    expect(c.warnings.join("\n")).toContain("not read from the stored report");
    expect(c.summary.ours_typed_in).toBe(1);
  });

  it("keeps the typed-in mark on an 'other' row once saved, and wants its source even for a match", () => {
    const { report, lines } = stored();
    const bare = buildComparison([{ figure: "other:Preliminaries forecast", ours: 120, theirs: 120 }], report, lines);
    expect(bare.rows).toEqual([]);
    expect(bare.problems.join("\n")).toContain("where our figure came from");
    const c = buildComparison([{ figure: "other:Preliminaries forecast", ours: 120, theirs: 120, explanation: "Sum of the five staff codes' forecast final cost in the stored report." }, { figure: "revised_budget", theirs: 1000 }], report, lines);
    expect(c.problems).toEqual([]);
    expect(c.rows[0].cause).toBe("match");
    expect(savedFigureName(c.rows[0])).toBe("Preliminaries forecast (ours typed in, not from the stored report)");
    expect(isTypedIn(savedFigureName(c.rows[0]))).toBe(true);
    expect(savedFigureName(c.rows[1])).toBe(c.rows[1].figure);
    expect(isTypedIn(savedFigureName(c.rows[1]))).toBe(false);
    // With no figure of ours at all it is not known, and so never a match.
    const none = buildComparison([{ figure: "other:Trade value let", theirs: 500, explanation: "The CA's summary sheet, cell D14. Holdpoint has no such figure." }], report, lines);
    expect(none.rows[0]).toMatchObject({ ours: null, difference: null, cause: "unresolved" });
  });

  it("adds up unresolved dollars only: not percentage points, and not a figure that is not known", () => {
    const { report, lines } = stored({ claimed: null });
    const c = buildComparison([{ figure: "claimed_to_date", theirs: 560000 }, { figure: "margin_approved_pct", theirs: 0.1 }, { figure: "forecast_final_cost", theirs: 880 }], report, lines);
    expect(c.rows.map((r) => [r.cause, r.percent])).toEqual([["unresolved", false], ["unresolved", true], ["unresolved", false]]);
    expect(c.summary).toMatchObject({ unresolved: 3, total_abs_difference_unresolved: 20, unresolved_without_a_difference: 1 });
  });

  it("adds budget lines that share a code, and still finds a code taken out of the budget", () => {
    const { report } = stored();
    const lines = [
      line("5-01.S", { revised_budget: 10, forecast_final_cost: 12 }),
      line("5-01.S", { revised_budget: 5, forecast_final_cost: 5 }),
      line("5-01.S", { status: "removed", prev_revised_budget: 99, prev_forecast_final_cost: 99, prev_over_under: 0 }),
      line("6-01.S", { status: "removed", revised_budget: 0, forecast_final_cost: 0, prev_revised_budget: 40, prev_forecast_final_cost: 40, prev_over_under: 0 }),
    ];
    expect(resolveOurs("code:5-01.S:forecast_final_cost", report, lines)).toMatchObject({ ok: true, ours: 17 });
    expect(resolveOurs("code:6-01.S:revised_budget", report, lines)).toMatchObject({ ok: true, ours: 0 });
    const numbered = resolveOurs("code:5-01.S (2):forecast_final_cost", report, lines);
    expect(numbered.ok).toBe(false);
    expect(!numbered.ok && numbered.error).toContain("added together");
    expect(resolveOurs("code:5-01.S:nonsense", report, lines).ok).toBe(false);
  });

  it("records equal figures as a match whatever cause was given", () => {
    const { report, lines } = stored();
    const c = buildComparison([{ figure: "revised_budget", theirs: 1000, cause: "timing", explanation: "Read on different days but the same." }], report, lines);
    expect(c.rows[0].cause).toBe("match");
    expect(c.warnings.join("\n")).toContain("recorded as a match");
  });
});

describe("which version of a month stays final", () => {
  const f = (id: string, version: number, finalised_at: string | null) => ({ id, version, finalised_at });

  it("keeps the one marked final last and supersedes the rest", () => {
    expect(finalsToSupersede([f("v1", 1, "2026-12-20T01:00:00+00:00"), f("v2", 2, "2026-12-31T01:00:00+00:00")])).toEqual(["v1"]);
    // An earlier version chosen later (over a later capture) is the one that stays.
    expect(finalsToSupersede([f("v1", 1, "2026-12-31T05:00:00+00:00"), f("v2", 2, "2026-12-31T01:00:00+00:00")])).toEqual(["v2"]);
  });

  it("leaves a lone final alone, and settles two marked in the same instant the same way round each time", () => {
    expect(finalsToSupersede([f("v1", 1, "2026-12-20T01:00:00+00:00")])).toEqual([]);
    expect(finalsToSupersede([])).toEqual([]);
    const same = "2026-12-31T01:00:00+00:00";
    expect(finalsToSupersede([f("v1", 1, same), f("v2", 2, same)])).toEqual(["v1"]);
    expect(finalsToSupersede([f("v2", 2, same), f("v1", 1, same)])).toEqual(["v1"]);
  });
});

describe("the Cost Reports tab's page address", () => {
  const a = "4e82a726-592e-489d-87d3-ca175cea2aaa";
  const b = "1de5c63a-0c2f-4a9d-aecb-70a84ba920ee";

  it("round-trips each page", () => {
    for (const view of [{ kind: "grid" }, { kind: "report", id: a }, { kind: "compare", a, b }] as const) {
      expect(hashToView(viewToHash(view))).toEqual(view);
    }
    expect(viewToHash({ kind: "report", id: a })).toBe(`#cost-reports/report/${a}`);
  });

  it("leaves other addresses to the dashboard", () => {
    expect(hashToView("")).toBeNull();
    expect(hashToView("#permissions")).toBeNull();
    expect(hashToView("#cost-reportsx")).toBeNull();
  });

  it("opens the grid for anything malformed, never a made-up report", () => {
    expect(hashToView("#cost-reports/")).toEqual({ kind: "grid" });
    expect(hashToView("#cost-reports/report/not-an-id")).toEqual({ kind: "grid" });
    expect(hashToView(`#cost-reports/report/${a}/extra`)).toEqual({ kind: "grid" });
    expect(hashToView(`#cost-reports/compare/${a}`)).toEqual({ kind: "grid" });
    expect(hashToView(`#cost-reports/compare/${a}/${b}/more`)).toEqual({ kind: "grid" });
    expect(hashToView(`#cost-reports/report/../../api`)).toEqual({ kind: "grid" });
  });
});
