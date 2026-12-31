// The cost report store's write tools, run through the real preview → confirm
// → apply framework against an in-memory store: which report a tool lands on,
// what blocks a save, and what is written.

import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakeReport {
  header: Record<string, unknown> & { id: string; project_id: number; report_month: string; version: number; status: string; complete: boolean };
  headline: Record<string, unknown>;
  totals: Record<string, unknown>;
  derived: Record<string, unknown>;
  program: unknown;
  completeness: Record<string, unknown>;
  analysis: unknown;
  budget_view_name: string | null;
}

const db = vi.hoisted(() => ({
  reports: [] as FakeReport[],
  lines: [] as Array<Record<string, unknown>>,
  items: [] as Array<Record<string, unknown>>,
  comparisons: new Map<string, Array<Record<string, unknown>>>(),
  marked: [] as string[],
  allowed: true,
}));

vi.mock("@/lib/audit", () => ({
  AUDIT_ACTIONS: { MCP_WRITE: "mcp_write", MCP_WRITE_FAILED: "mcp_write_failed" },
  logAuditEvent: vi.fn(async () => {}),
}));

vi.mock("@/lib/cost-report-store/access", () => ({
  requireCostReports: vi.fn(async () => {
    if (!db.allowed) throw new Error("tester@example.com does not have edit access to Cost Reports in Holdpoint.");
    return { email: "tester@example.com" };
  }),
}));

vi.mock("@/lib/cost-report-store/store", async (original) => {
  const actual = await original<typeof import("@/lib/cost-report-store/store")>();
  const byId = (id: string) => db.reports.find((r) => r.header.id === id) ?? null;
  return {
    ...actual,
    // The store's own rule: a version if asked for, else the final one, else the latest.
    getReport: vi.fn(async (_company: string, sel: { id?: string; projectId?: number; month?: string; version?: number }) => {
      if (sel.id) return byId(sel.id);
      const month = db.reports.filter((r) => r.header.project_id === sel.projectId && r.header.report_month === sel.month).sort((a, b) => b.header.version - a.header.version);
      if (sel.version !== undefined) return month.find((r) => r.header.version === sel.version) ?? null;
      return month.find((r) => r.header.status === "final") ?? month[0] ?? null;
    }),
    getReportLines: vi.fn(async () => db.lines),
    listItems: vi.fn(async () => db.items),
    listReports: vi.fn(async (_company: string, f: { projectId?: number; month?: string }) => db.reports.filter((r) => r.header.project_id === f.projectId && (!f.month || r.header.report_month === f.month)).map((r) => r.header)),
    listFiles: vi.fn(async () => []),
    getFinalInfo: vi.fn(async () => ({ finalised_at: "2026-12-31T01:00:00Z", finalised_by: "tester@example.com", notes: null })),
    getComparison: vi.fn(async (id: string) => db.comparisons.get(id) ?? []),
    saveComparison: vi.fn(async (_company: string, id: string, rows: Array<Record<string, unknown>>) => {
      db.comparisons.set(id, rows.map((r) => ({ ...r, created_at: "2026-12-31T01:00:00Z", created_by: "tester@example.com" })));
      return rows.length;
    }),
    markFinal: vi.fn(async (_company: string, id: string) => {
      db.marked.push(id);
      byId(id)!.header.status = "final";
      return byId(id)!.header;
    }),
    answerItems: vi.fn(async (_company: string, _project: number, answers: Array<{ ref: string; status: string; answer: string | null }>) => {
      const saved: string[] = [];
      const unknown: string[] = [];
      for (const a of answers) {
        const held = db.items.find((i) => i.ref === a.ref);
        if (!held) unknown.push(a.ref);
        else {
          Object.assign(held, { status: a.status, answer: a.answer?.trim() || null });
          saved.push(a.ref);
        }
      }
      return { saved, unknown };
    }),
  };
});

import { registerTools, type McpServerArg } from "../core/define-tool";
import type { ToolContext } from "../core/context";
import { costStoreAnalysisTools } from "./cost-store-analysis";

process.env.MCP_CONFIRM_SECRET = "test-secret";

type Result = { content: Array<{ text: string }>; isError?: boolean };
const parse = (r: Result) => JSON.parse(r.content[0].text);

function tool(name: string): (args: Record<string, unknown>) => Promise<Result> {
  const tools = new Map<string, (args: unknown) => Promise<Result>>();
  const server = { registerTool: (n: string, _config: unknown, handler: (args: unknown) => Promise<Result>) => tools.set(n, handler) } as unknown as McpServerArg;
  const ctx: ToolContext = { authPath: "oauth", procoreUserId: "42", companyId: 598, procore: async () => { throw new Error("no Procore in tests"); } };
  registerTools(server, ctx, costStoreAnalysisTools);
  return tools.get(name)! as (args: Record<string, unknown>) => Promise<Result>;
}

function report(version: number, f: { status?: string; complete?: boolean; ffc?: number } = {}): FakeReport {
  return {
    header: {
      id: `00000000-0000-4000-8000-00000000000${version}`,
      project_id: 7,
      project_name: "007 - Test Street",
      project_number: "007",
      report_month: "2026-12",
      version,
      status: f.status ?? "draft",
      complete: f.complete ?? true,
      revised_budget: 1000,
      pending_variations: 0,
      forecast_final_cost: f.ffc ?? 900,
      job_to_date: 400,
      profit_approved: 100,
      margin_approved_pct: 10,
      profit_incl_pending: 100,
      margin_incl_pending_pct: 10,
      claimed_to_date: 500,
      retention_held: 25,
      cash_position: 100,
    },
    headline: {},
    totals: { current: { figures: { revised_budget: 1000, estimated_cost_at_completion: f.ffc ?? 900, over_under: 1000 - (f.ffc ?? 900) } } },
    derived: {},
    program: null,
    completeness: f.complete === false ? { problems: ["The variations register was not read in full."] } : {},
    analysis: null,
    budget_view_name: null,
  };
}

const MONTH = { project_id: 7, report_month: "2026-12" };

beforeEach(() => {
  db.reports = [report(1)];
  db.lines = [];
  db.items = [];
  db.comparisons = new Map();
  db.marked = [];
  db.allowed = true;
});

describe("finalise_cost_report", () => {
  it("marks the version that was previewed, and nothing when a newer capture has landed since", async () => {
    const finalise = tool("finalise_cost_report");
    const preview = parse(await finalise(MONTH));
    expect(preview.changes.report.version).toBe(1);

    // A second capture of the month is saved before the apply.
    db.reports.push(report(2, { ffc: 950 }));
    const stale = await finalise({ ...MONTH, confirm_token: preview.confirm_token });
    expect(stale.isError).toBe(true);
    expect(db.marked).toEqual([]);

    // Previewed again it names version 2, and that is the one marked.
    const again = parse(await finalise(MONTH));
    expect(again.changes.report.version).toBe(2);
    expect(again.changes.headline.forecast_final_cost).toBe(950);
    const done = parse(await finalise({ ...MONTH, confirm_token: again.confirm_token }));
    expect(done.fully_confirmed).toBe(true);
    expect(db.marked).toEqual([db.reports[1].header.id]);
  });

  it("needs a reason for a capture that is not complete, and will not mark a final report again", async () => {
    const finalise = tool("finalise_cost_report");
    db.reports = [report(1, { complete: false })];
    const blocked = parse(await finalise(MONTH));
    expect(blocked.confirm_token).toBeNull();
    expect(blocked.blockers.join(" ")).toContain("reason is needed");
    expect(parse(await finalise({ ...MONTH, reason: "The register is empty in Procore for this job." })).confirm_token).toEqual(expect.any(String));

    db.reports = [report(1, { status: "final" })];
    expect(parse(await finalise(MONTH)).blockers).toEqual(["Version 1 is already final."]);
  });

  it("can be run again on a final version only to finish superseding another final", async () => {
    const finalise = tool("finalise_cost_report");
    db.reports = [report(1, { status: "final" }), report(2, { status: "final" })];
    const preview = parse(await finalise({ ...MONTH, version: 2 }));
    expect(preview.blockers).toEqual([]);
    expect(preview.warnings.join(" ")).toContain("already final");
  });

  it("refuses a caller without edit access before anything is read", async () => {
    db.allowed = false;
    const res = await tool("finalise_cost_report")(MONTH);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("does not have edit access");
  });
});

describe("save_cost_report_comparison", () => {
  const rows = [
    { figure: "forecast_final_cost", theirs: 900 },
    { figure: "revised_budget", theirs: 990, cause: "timing", explanation: "The CA's file was saved before variation 12 was approved on 22 Dec." },
    { figure: "other:Trade value let", ours: 600, theirs: 650, explanation: "Ours is the committed total in the stored report's commitments register." },
  ];
  const args = { ...MONTH, source_file: "CR - Dec2026.xlsx, modified 20 Dec 2026", rows };

  it("reads our figures from the previewed report and marks a typed-in figure when it saves", async () => {
    const compare = tool("save_cost_report_comparison");
    const preview = parse(await compare(args));
    expect(preview.blockers).toEqual([]);
    expect(preview.changes.summary).toMatchObject({ rows: 3, matched: 1, explained: 1, unresolved: 1, ours_typed_in: 1 });
    const done = parse(await compare({ ...args, confirm_token: preview.confirm_token }));
    expect(done.fully_confirmed).toBe(true);
    const saved = db.comparisons.get(db.reports[0].header.id)!;
    expect(saved.map((r) => [r.figure, r.ours, r.theirs, r.difference, r.cause])).toEqual([
      ["Forecast final cost", 900, 900, 0, "match"],
      ["Revised budget (contract sum)", 1000, 990, 10, "timing"],
      ["Trade value let (ours typed in, not from the stored report)", 600, 650, -50, "unresolved"],
    ]);
  });

  it("saves nothing against a version other than the one previewed", async () => {
    const compare = tool("save_cost_report_comparison");
    const preview = parse(await compare(args));
    // Another version is marked final, so the month now resolves to it.
    db.reports.unshift(report(2, { status: "final", ffc: 800 }));
    const stale = await compare({ ...args, confirm_token: preview.confirm_token });
    expect(stale.isError).toBe(true);
    expect(db.comparisons.size).toBe(0);
  });

  it("blocks a difference called a match, a cause without evidence, and a typed figure without its source", async () => {
    const compare = tool("save_cost_report_comparison");
    const preview = parse(
      await compare({
        ...args,
        rows: [
          { figure: "forecast_final_cost", theirs: 880, cause: "match" },
          { figure: "revised_budget", theirs: 990, cause: "ca_error" },
          { figure: "other:Trade value let", ours: 650, theirs: 650 },
        ],
      }),
    );
    expect(preview.confirm_token).toBeNull();
    expect(preview.blockers).toHaveLength(3);
  });
});

describe("answer_cost_report_questions", () => {
  const held = (ref: string, f: Record<string, unknown> = {}) => ({ id: ref, ref, kind: "pm", code: null, question: "Is it signed?", amount: null, status: "open", answer: null, answered_by: null, first_month: "2026-11", last_month: "2026-12", report_id: null, updated_at: "2026-12-05T01:00:00Z", ...f });

  it("blocks an unknown question and an answer with no text, and warns when reopening clears an answer", async () => {
    const answer = tool("answer_cost_report_questions");
    db.items = [held("pm:a"), held("pm:b", { status: "answered", answer: "Signed 3 Dec." })];
    const bad = parse(await answer({ project_id: 7, answers: [{ ref: "pm:nope", status: "answered", answer: "Yes." }, { ref: "pm:a", status: "closed" }] }));
    expect(bad.confirm_token).toBeNull();
    expect(bad.blockers).toHaveLength(2);

    const reopen = parse(await answer({ project_id: 7, answers: [{ ref: "pm:b", status: "open" }] }));
    expect(reopen.blockers).toEqual([]);
    expect(reopen.warnings.join(" ")).toContain('clears its answer ("Signed 3 Dec.")');
  });

  it("records the answers and reads them back", async () => {
    const answer = tool("answer_cost_report_questions");
    db.items = [held("pm:a")];
    const args = { project_id: 7, answers: [{ ref: "pm:a", status: "answered", answer: "Yes, signed 3 Dec." }] };
    const preview = parse(await answer(args));
    const done = parse(await answer({ ...args, confirm_token: preview.confirm_token }));
    expect(done.fully_confirmed).toBe(true);
    expect(db.items[0]).toMatchObject({ status: "answered", answer: "Yes, signed 3 Dec." });
  });
});

describe("save_cost_report_analysis", () => {
  it("will not change a final report, or take a code the report does not have", async () => {
    const save = tool("save_cost_report_analysis");
    db.reports = [report(1, { status: "final" })];
    const onFinal = parse(await save({ ...MONTH, groups: [], reasons: {}, confirm: [], answers: {} }));
    expect(onFinal.confirm_token).toBeNull();
    expect(onFinal.blockers.join(" ")).toContain("a final report is never changed");

    db.reports = [report(1)];
    const badCode = parse(await save({ ...MONTH, groups: [{ name: "Staff", codes: ["1-99.L"], reason: "Longer on site." }], reasons: {}, confirm: [], answers: {} }));
    expect(badCode.confirm_token).toBeNull();
    expect(badCode.blockers.join(" ")).toContain("1-99.L");
  });
});
