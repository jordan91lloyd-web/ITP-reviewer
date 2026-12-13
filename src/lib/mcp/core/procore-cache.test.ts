import { afterEach, describe, expect, it, vi } from "vitest";
import { gate, MAX_WAIT_MS, parseRateLimit, rateLimits, ResponseCache, responseCache, ttlFor } from "./procore-cache";
import { ProcoreClient, RateLimitError } from "./procore-client";

describe("ttlFor", () => {
  it("keeps frozen snapshots for hours, live budgets for minutes, everything else briefly", () => {
    expect(ttlFor("/rest/v1.0/budget_view_snapshots/5/detail_rows")).toBe(6 * 3_600_000);
    expect(ttlFor("/rest/v1.0/budget_views/9/detail_rows")).toBe(120_000);
    expect(ttlFor("/rest/v1.0/budget_views/9/budget_view_snapshots")).toBe(300_000);
    expect(ttlFor("/rest/v1.0/companies/1/projects")).toBe(600_000);
    expect(ttlFor("/rest/v1.0/projects/12/rfis")).toBe(45_000);
  });
});

describe("ResponseCache", () => {
  it("expires entries, evicts the oldest past the cap, and clears one user", () => {
    const c = new ResponseCache(2, 1_000_000);
    c.set("a|1", "x", 1000, 0);
    c.set("a|2", "y", 1000, 0);
    expect(c.get("a|1", 500)).toBe("x"); // now most recent
    c.set("b|1", "z", 1000, 0); // evicts a|2, the least recent
    expect(c.get("a|2", 500)).toBeUndefined();
    expect(c.get("a|1", 1500)).toBeUndefined(); // expired
    c.set("a|3", "w", 1000, 0);
    c.clear("a|");
    expect(c.get("a|3", 10)).toBeUndefined();
    expect(c.get("b|1", 10)).toBe("z");
  });
});

describe("rate limit gate", () => {
  const h = (limit: number, remaining: number, resetSec: number) =>
    new Headers({ "X-Rate-Limit-Limit": String(limit), "X-Rate-Limit-Remaining": String(remaining), "X-Rate-Limit-Reset": String(resetSec) });

  it("reads the window from the limit size", () => {
    expect(parseRateLimit(h(25, 3, 100), 0)?.window).toBe("spike");
    expect(parseRateLimit(h(3600, 10, 100), 0)?.window).toBe("hourly");
    expect(parseRateLimit(new Headers(), 0)).toBeNull();
  });

  it("goes, waits out a spike window, and stops for an hourly one", () => {
    expect(gate(parseRateLimit(h(25, 4, 10), 0)!, 0).action).toBe("go");
    const spike = gate(parseRateLimit(h(25, 0, 5), 0)!, 0);
    expect(spike.action).toBe("wait");
    expect(spike.action === "wait" && spike.ms).toBeLessThanOrEqual(MAX_WAIT_MS);
    expect(gate(parseRateLimit(h(3600, 0, 1800), 0)!, 0)).toEqual({ action: "stop", resetAt: 1_800_000 });
    expect(gate(parseRateLimit(h(3600, 0, 1800), 0)!, 1_900_000).action).toBe("go"); // window passed
  });
});

describe("ProcoreClient cache and limits", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    rateLimits.clear();
  });

  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

  it("answers a repeat GET from the cache and clears it after a write", async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => json({ ok: init?.method }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new ProcoreClient(`token-${Math.random()}`, 1, "https://api.example.com");
    await client.get("/rest/v1.0/projects/1/rfis");
    await client.get("/rest/v1.0/projects/1/rfis");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(client.stats).toEqual({ calls: 1, cacheHits: 1 });
    await client.post("/rest/v1.0/projects/1/rfis", { body: {} });
    await client.get("/rest/v1.0/projects/1/rfis");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await client.get("/rest/v1.0/projects/1/rfis", { cache: false });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("does not share cached data between users", async () => {
    const fetchMock = vi.fn(async () => json([]));
    vi.stubGlobal("fetch", fetchMock);
    await new ProcoreClient("user-a-token", 1, "https://api.example.com").get("/rest/v1.0/projects/2/rfis");
    await new ProcoreClient("user-b-token", 1, "https://api.example.com").get("/rest/v1.0/projects/2/rfis");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    responseCache.clear("");
  });

  it("fails fast with the reset time on an hourly 429 instead of retrying", async () => {
    const reset = Math.floor(Date.now() / 1000) + 1200;
    const fetchMock = vi.fn(async () =>
      json({ errors: "limit" }, 429, { "X-Rate-Limit-Limit": "3600", "X-Rate-Limit-Remaining": "0", "X-Rate-Limit-Reset": String(reset) }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = new ProcoreClient(`token-${Math.random()}`, 1, "https://api.example.com");
    await expect(client.get("/rest/v1.0/projects/3/rfis")).rejects.toBeInstanceOf(RateLimitError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The next call does not even reach Procore.
    await expect(client.get("/rest/v1.0/projects/4/rfis")).rejects.toThrow(/request limit/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
