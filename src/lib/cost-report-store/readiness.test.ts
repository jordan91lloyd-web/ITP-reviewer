import { describe, expect, it } from "vitest";
import type { ClaimRecord } from "../mcp/tools/cost-position";
import { monthEndReadiness, nameIsForMonth, pendingCash, type ReadinessInput } from "./readiness";

const claim = (o: Partial<ClaimRecord>): ClaimRecord => ({
  id: String(o.number ?? 1), contract_id: "c1", contract_title: "Head contract", number: 1, status: "approved", payment_status: null, period_start: null, period_end: "2026-11-30",
  billing_date: null, this_period: 100, claimed_to_date: 100, retention: 0, paid: 0, percent_complete: 50, created_at: null, ...o,
});

const base = (o: Partial<ReadinessInput> = {}): ReadinessInput => ({
  month: "2026-12",
  source: "snapshot",
  as_of_snapshot: "December 2026",
  compare_snapshot: "November",
  complete: true,
  problems: [],
  snapshots: [{ name: "December 2026", created: "2027-01-05" }, { name: "November", created: "2026-12-04" }],
  derived: { reconciliations: { direct_costs: { register_lines_total: 500, register_lines_excluding_draft: 500 } }, checks: { forecast: [] } },
  lines: [{ ftc: 100, prev_ftc: 80, forecast_edits: ["2026-12-10T01:00:00Z"] }],
  claims: [claim({ number: 1, period_end: "2026-11-30" }), claim({ number: 2, period_end: "2026-12-31", this_period: 250, claimed_to_date: 350 })],
  invoices: [{ status: "approved", claimed: 40 }],
  ...o,
});
const item = (i: ReadinessInput, key: string) => monthEndReadiness(i).items.find((x) => x.key === key)!;

describe("month-end readiness", () => {
  it("is ready when everything is done", () => {
    const r = monthEndReadiness(base());
    expect(r.items.filter((x) => x.state !== "ok")).toEqual([]);
    expect(r).toMatchObject({ ready: true, outstanding: 0 });
    expect(r.summary).toContain("December looks reconciled");
  });

  it("flags a month whose claim is still a draft, with the draft's figure", () => {
    const i = base({ claims: [claim({ number: 1 }), claim({ number: 2, status: "draft", period_end: "2026-12-31", this_period: 250 })] });
    expect(item(i, "claim")).toMatchObject({ state: "todo", amount: 250 });
    expect(item(i, "claim").detail).toContain("claim 1 for November");
    expect(item(i, "claim").detail).toContain("Claim 2 ($250) is draft");
    expect(monthEndReadiness(i).ready).toBe(false);
  });

  it("does not ask for a claim on a contract that is fully claimed, or a job with none", () => {
    expect(item(base({ claims: [claim({ percent_complete: 100 })] }), "claim").state).toBe("ok");
    expect(item(base({ claims: [] }), "claim").state).toBe("note");
  });

  it("says not known, never done, when a register was not read in full", () => {
    const r = monthEndReadiness(base({ claims: null, invoices: null }));
    expect(r.items.find((x) => x.key === "claim")!.state).toBe("unknown");
    expect(r.items.find((x) => x.key === "invoices")!.state).toBe("unknown");
    expect(r.ready).toBe(false);
    expect(r.summary).toContain("could not be checked in full");
  });

  it("flags invoices and direct costs that are not approved", () => {
    const i = base({ invoices: [{ status: "approved", claimed: 40 }, { status: "draft", claimed: 10 }, { status: "under_review", claimed: 5.5 }], derived: { reconciliations: { direct_costs: { register_lines_total: 500, register_lines_excluding_draft: 477 } } } });
    expect(item(i, "invoices")).toMatchObject({ state: "todo", amount: 15.5 });
    expect(item(i, "direct_costs")).toMatchObject({ state: "todo", amount: 23 });
  });

  it("does not raise today's unapproved invoices against a month read long after it closed", () => {
    const i = base({ month: "2026-05", captured_at: "2026-12-31T00:00:00Z", compare_snapshot: "April", as_of_snapshot: "May 26", invoices: [{ status: "draft", claimed: 10 }], claims: [claim({ period_end: "2026-05-31" })] });
    expect(item(i, "invoices").state).toBe("note");
    expect(item(i, "direct_costs").state).toBe("note");
    expect(item({ ...i, captured_at: "2026-06-03T00:00:00Z" }, "invoices").state).toBe("todo");
  });

  it("tells a live capture whether the month's snapshot exists yet", () => {
    const live = { source: "live" as const, as_of_snapshot: null };
    expect(item(base({ ...live }), "snapshot").state).toBe("note");
    expect(item(base({ ...live, snapshots: [{ name: "November", created: "2026-12-04" }] }), "snapshot").state).toBe("todo");
    // Last year's December snapshot is not this month's.
    expect(item(base({ ...live, snapshots: [{ name: "December 24", created: "2024-12-03" }] }), "snapshot").state).toBe("todo");
  });

  it("flags a comparison that is not last month's, or missing", () => {
    expect(item(base({ compare_snapshot: "April 25" }), "comparison").state).toBe("todo");
    expect(item(base({ compare_snapshot: null }), "comparison").state).toBe("todo");
    expect(item(base({ month: "2027-01", compare_snapshot: "Dec 26 Forecast" }), "comparison").state).toBe("ok");
  });

  it("flags a forecast nobody touched", () => {
    expect(item(base({ lines: [{ ftc: 100, prev_ftc: 100, forecast_edits: ["2026-08-01T00:00:00Z"] }] }), "forecast").state).toBe("todo");
    // A snapshot report holds no forecast lines: a changed forecast to complete is enough.
    expect(item(base({ lines: [{ ftc: 100, prev_ftc: 80, forecast_edits: [] }] }), "forecast").state).toBe("ok");
  });

  it("flags a budget change put back to draft", () => {
    const i = base({ derived: { checks: { forecast: [{ check: "budget_change_withdrawn", amount: 1651108.99 }] } } });
    expect(item(i, "budget_changes")).toMatchObject({ state: "todo", amount: 1651108.99 });
  });
});

describe("cash still to come", () => {
  it("counts drafts after the claim counted, and invoices not yet approved", () => {
    const p = pendingCash({
      month: "2026-12",
      claims: [
        claim({ number: 1 }),
        claim({ number: 2, status: "draft", period_end: "2026-12-31", this_period: 250 }),
        claim({ number: 3, status: "draft", period_end: "2027-01-31", this_period: 999 }),
        // A second head contract whose claims are all draft is a stale copy, not money on its way.
        claim({ id: "x", contract_id: "c2", number: 1, status: "draft", this_period: 5000 }),
      ],
      invoices: [{ status: "approved", claimed: 40 }, { status: "revise_and_resubmit", claimed: 12 }],
    });
    expect(p).toMatchObject({ known: true, draft_claims: { count: 1, amount: 250 }, pending_invoices: { count: 1, amount: 12 } });
  });

  it("is not known without both registers", () => {
    expect(pendingCash({ month: "2026-12", claims: null, invoices: [] }).known).toBe(false);
  });
});

describe("nameIsForMonth", () => {
  it("reads a month out of a snapshot name", () => {
    expect(nameIsForMonth("Nov 26 Forecast", "2026-11")).toBe(true);
    expect(nameIsForMonth("November Snapshot", "2026-11")).toBe(true);
    expect(nameIsForMonth("14.04.2025", "2025-04")).toBe(false);
    expect(nameIsForMonth("Mar", "2026-05")).toBe(false);
  });
});
