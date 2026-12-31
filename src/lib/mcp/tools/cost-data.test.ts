import { describe, expect, it } from "vitest";
import type { ToolContext } from "../core/context";
import { ProcoreApiError } from "../core/errors";
import { parseTotalHeader, RateLimitError } from "../core/procore-client";
import { fetchAllRows, incompleteNote } from "./cost-data";
import { reconcileRegisters } from "./cost-capture";
import type { CommitmentRecord, DirectCostRecord, VariationRecord } from "./cost-data";
import type { LineFigures } from "./financials";

/**
 * A fake Procore list of `rows.length` rows. `total` is the Total header it
 * sends (null = none). `maxPerPage` cuts the page size down silently, the way
 * some endpoints do. `ignoresPage` returns everything on every page.
 */
function fakeCtx(opts: { rows: number; total?: number | null; maxPerPage?: number; ignoresPage?: boolean; failOnPage?: number; rateLimitOnPage?: number; cached?: boolean; noIds?: boolean }) {
  const calls: Array<{ page: number; per_page: number; cache: boolean | undefined }> = [];
  const all = Array.from({ length: opts.rows }, (_, i) => (opts.noIds ? { name: `row ${i + 1}` } : { id: i + 1 }));
  const ctx = {
    procore: async () => ({
      get: async (_path: string, o: { query: { page: number; per_page: number }; cache?: boolean; onResponse?: (h: Headers) => void }) => {
        const { page, per_page } = o.query;
        calls.push({ page, per_page, cache: o.cache });
        if (opts.failOnPage === page) throw new ProcoreApiError(500, "GET", "/x", "boom");
        if (opts.rateLimitOnPage === page) throw new RateLimitError(Date.now() + 60_000);
        const size = Math.min(per_page, opts.maxPerPage ?? per_page);
        const body = opts.ignoresPage ? all : all.slice((page - 1) * size, page * size);
        if (!opts.cached) {
          const h = new Headers();
          if (opts.total !== null && opts.total !== undefined) h.set("Total", String(opts.total));
          o.onResponse?.(h);
        }
        return body;
      },
    }),
  } as unknown as ToolContext;
  return { ctx, calls };
}

describe("fetchAllRows", () => {
  it("reads every page until Procore's count is reached", async () => {
    const { ctx, calls } = fakeCtx({ rows: 250, total: 250 });
    const f = await fetchAllRows(ctx, "x", "/x", { fresh: true });
    expect(f.items).toHaveLength(250);
    expect(f.meta).toMatchObject({ status: "complete", rows: 250, procore_total: 250, calls: 3 });
    expect(calls.every((c) => c.cache === false)).toBe(true);
  });

  it("stops after one call when the first page holds everything", async () => {
    const { ctx, calls } = fakeCtx({ rows: 100, total: 100 });
    const f = await fetchAllRows(ctx, "x", "/x");
    expect(f.meta).toMatchObject({ status: "complete", rows: 100, calls: 1 });
    expect(calls).toHaveLength(1);
  });

  it("does not trust a short page when Procore silently cut the page size", async () => {
    // Asked for 500 a page, given 100: the old 'short page = last page' rule would stop at 100 of 808.
    const { ctx } = fakeCtx({ rows: 808, total: 808, maxPerPage: 100 });
    const f = await fetchAllRows(ctx, "x", "/x", { perPage: 500, fresh: true });
    expect(f.items).toHaveLength(808);
    expect(f.meta.status).toBe("complete");
  });

  it("with no count from Procore, a short page ends the list", async () => {
    const { ctx, calls } = fakeCtx({ rows: 130, total: null });
    const f = await fetchAllRows(ctx, "x", "/x");
    expect(f.items).toHaveLength(130);
    expect(f.meta).toMatchObject({ status: "complete", procore_total: null });
    expect(calls).toHaveLength(2);
  });

  it("with no count and a large page size, confirms a short first page by reading one more", async () => {
    const { ctx, calls } = fakeCtx({ rows: 250, total: null, maxPerPage: 100, cached: true });
    const f = await fetchAllRows(ctx, "x", "/x", { perPage: 500 });
    expect(f.items).toHaveLength(250);
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });

  it("reads once when the endpoint ignores `page` and returns everything each time", async () => {
    const { ctx, calls } = fakeCtx({ rows: 150, total: null, ignoresPage: true });
    const f = await fetchAllRows(ctx, "x", "/x");
    expect(f.items).toHaveLength(150);
    expect(f.meta.status).toBe("complete");
    expect(f.meta.note).toMatch(/every row on every page/);
    expect(calls).toHaveLength(2);
  });

  it("is partial, never silently short, when it runs out of pages", async () => {
    const { ctx } = fakeCtx({ rows: 1000, total: 1000 });
    const f = await fetchAllRows(ctx, "x", "/x", { maxPages: 3 });
    expect(f.items).toHaveLength(300);
    expect(f.meta.status).toBe("partial");
    expect(incompleteNote(f.meta)).toMatch(/Procore reports 1000 rows; 300 were read/);
  });

  it("is partial when Procore says there are more rows than it returned", async () => {
    const { ctx } = fakeCtx({ rows: 95, total: 120 });
    const f = await fetchAllRows(ctx, "x", "/x");
    expect(f.meta).toMatchObject({ status: "partial", rows: 95, procore_total: 120 });
  });

  it("reports a failed read with what it had, and lets a rate limit through", async () => {
    const fail = fakeCtx({ rows: 250, total: 250, failOnPage: 2 });
    const f = await fetchAllRows(fail.ctx, "claims", "/x");
    expect(f.meta).toMatchObject({ section: "claims", status: "failed", rows: 100 });
    expect(incompleteNote(f.meta)).toMatch(/^Not read:/);
    const limited = fakeCtx({ rows: 250, total: 250, rateLimitOnPage: 2 });
    await expect(fetchAllRows(limited.ctx, "x", "/x")).rejects.toBeInstanceOf(RateLimitError);
  });

  it("parseTotalHeader accepts whole numbers only", () => {
    expect(parseTotalHeader(new Headers({ Total: "808" }))).toBe(808);
    expect(parseTotalHeader(new Headers({ total: " 12 " }))).toBe(12);
    expect(parseTotalHeader(new Headers({ Total: "abc" }))).toBeNull();
    expect(parseTotalHeader(new Headers())).toBeNull();
  });
});

describe("reconcileRegisters", () => {
  const cur = { direct_costs: 2631354.74, committed: 5692313.12 } as LineFigures;
  const dc = (status: string, amount: number): DirectCostRecord => ({ id: String(Math.random()), status, amount, lines: [{ id: "l", code: "1-01.OC", description: null, amount }] }) as DirectCostRecord;
  const cm = (status: string, revised_value: number) => ({ status, revised_value }) as CommitmentRecord;

  it("sets the direct cost register beside the budget column, with and without drafts (Blair St, 31 Dec 2026)", () => {
    const r = reconcileRegisters(cur, [dc("approved", 2631354.74), dc("draft", 12419.79)], [cm("Approved", 5692313.12), cm("Draft", 250500)], [{ status: "pending", amount: 2000 } as VariationRecord]);
    expect(r.direct_costs).toMatchObject({ budget_column: 2631354.74, register_total: 2643774.53, register_lines_excluding_draft: 2631354.74, difference_excluding_draft: 0 });
    expect(r.direct_costs.by_status).toEqual({ approved: { count: 1, total: 2631354.74 }, draft: { count: 1, total: 12419.79 } });
    expect(r.committed.commitments_by_status).toEqual({ Approved: { count: 1, total: 5692313.12 }, Draft: { count: 1, total: 250500 } });
    expect(r.committed.commitment_variations_by_status).toEqual({ pending: { count: 1, total: 2000 } });
  });

  it("says nothing about direct costs when they were left out", () => {
    const r = reconcileRegisters(cur, null, [], []);
    expect(r.direct_costs).toMatchObject({ register_total: null, difference_excluding_draft: null, by_status: null });
  });
});

// Cases from the independent review (31 Dec 2026).
describe("fetchAllRows: review cases", () => {
  it("on a fresh read with no count, does not stop at a page the server cut below 100", async () => {
    // Asked for 100 a page, given 50, no Total header: a short first page is not the end.
    const { ctx } = fakeCtx({ rows: 120, total: null, maxPerPage: 50 });
    const f = await fetchAllRows(ctx, "x", "/x", { fresh: true });
    expect(f.items).toHaveLength(120);
    expect(f.meta.status).toBe("complete");
  });

  it("on a fresh read with no count, a genuinely short list costs one confirming call", async () => {
    const { ctx, calls } = fakeCtx({ rows: 30, total: null });
    const f = await fetchAllRows(ctx, "x", "/x", { fresh: true });
    expect(f.items).toHaveLength(30);
    expect(f.meta.status).toBe("complete");
    expect(calls).toHaveLength(2);
  });

  it("reads rows without ids once when the endpoint ignores `page`", async () => {
    // Before: 100 id-less rows were stored again for every page, up to 50 times.
    const { ctx, calls } = fakeCtx({ rows: 100, total: null, ignoresPage: true, noIds: true });
    const f = await fetchAllRows(ctx, "x", "/x", { fresh: true });
    expect(f.items).toHaveLength(100);
    expect(f.meta.status).toBe("complete");
    expect(calls).toHaveLength(2);
  });
});

describe("reconcileRegisters: registers not read in full", () => {
  it("gives null, not a false difference, for a register that was not read", () => {
    const cur = { direct_costs: 2631354.74, committed: 5692313.12 } as LineFigures;
    const r = reconcileRegisters(cur, null, null, null);
    expect(r.direct_costs.register_total).toBeNull();
    expect(r.direct_costs.difference_excluding_draft).toBeNull();
    expect(r.committed.commitments_by_status).toBeNull();
    expect(r.committed.commitment_variations_by_status).toBeNull();
  });
});
