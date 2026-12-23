import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ── In-memory stand-in for the procore_tokens table ──────────────────────────
type Row = { access_token: string; refresh_token: string; expires_at: number };
const db = new Map<string, Row>();
let failWrites = false;
let writesCommitThenFail = false;

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => {
      const filters: Record<string, string> = {};
      const q = {
        select: () => q,
        eq: (col: string, val: string) => {
          filters[col] = val;
          return q;
        },
        maybeSingle: async () => ({ data: db.get(`${filters.company_id}:${filters.user_id}`) ?? null, error: null }),
        upsert: async (row: Row & { company_id: string; user_id: string }) => {
          if (failWrites) return { error: { message: "write failed" } };
          db.set(`${row.company_id}:${row.user_id}`, {
            access_token: row.access_token,
            refresh_token: row.refresh_token,
            expires_at: row.expires_at,
          });
          return writesCommitThenFail ? { error: { message: "gateway timeout" } } : { error: null };
        },
        delete: () => q,
      };
      return q;
    },
  }),
}));

const refreshAccessToken = vi.fn();
vi.mock("@/lib/procore", () => ({ refreshAccessToken: (t: string) => refreshAccessToken(t) }));

import { getValidToken, _resetTokenStoreMemory } from "./token-store";

const HOUR = 3600 * 1000;

beforeEach(() => {
  db.clear();
  failWrites = false;
  writesCommitThenFail = false;
  refreshAccessToken.mockReset();
  _resetTokenStoreMemory();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("getValidToken", () => {
  it("returns a fresh token without refreshing", async () => {
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() + HOUR });
    expect(await getValidToken("598", "1")).toBe("A1");
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it("returns null when there is no row", async () => {
    expect(await getValidToken("598", "1")).toBeNull();
  });

  it("refreshes an expiring token once, saves the rotated refresh token", async () => {
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() + 60_000 });
    refreshAccessToken.mockResolvedValue({ access_token: "A2", refresh_token: "R2", expires_in: 5400 });
    expect(await getValidToken("598", "1")).toBe("A2");
    expect(refreshAccessToken).toHaveBeenCalledWith("R1");
    expect(db.get("598:1")!.refresh_token).toBe("R2");
  });

  it("shares one refresh between concurrent callers (single-flight)", async () => {
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() - 1 });
    let resolve!: (v: unknown) => void;
    refreshAccessToken.mockReturnValue(new Promise((r) => (resolve = r)));
    const calls = Array.from({ length: 5 }, () => getValidToken("598", "1"));
    await Promise.resolve();
    resolve({ access_token: "A2", refresh_token: "R2", expires_in: 5400 });
    expect(await Promise.all(calls)).toEqual(["A2", "A2", "A2", "A2", "A2"]);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("uses the token another instance saved when its own refresh loses the race", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() - 1 });
    refreshAccessToken.mockImplementation(async () => {
      // The other instance won with R1 and is about to save its new pair.
      setTimeout(() => db.set("598:1", { access_token: "B2", refresh_token: "B-R2", expires_at: Date.now() + HOUR }), 200);
      throw new Error("Procore token refresh failed (401): invalid_grant");
    });
    const p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toBe("B2");
  });

  it("returns null when the refresh fails and nobody else refreshed", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() - 1 });
    refreshAccessToken.mockRejectedValue(new Error("invalid_grant"));
    const p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await p).toBeNull();
  });

  it("retries a failed save, and keeps an unsaved pair in memory until it saves", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() - 1 });
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A2", refresh_token: "R2", expires_in: 300 });
    failWrites = true;
    const p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A2");
    expect(vi.mocked(console.error).mock.calls.some((c) => String(c[0]).includes("NOT SAVED"))).toBe(true);
    expect(db.get("598:1")!.refresh_token).toBe("R1"); // store still holds the spent token

    // Next call after the cache lapses: the unsaved R2 chain is used (never the spent R1)
    // and the save is retried, this time successfully.
    failWrites = false;
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A3", refresh_token: "R3", expires_in: 5400 });
    await vi.advanceTimersByTimeAsync(61_000);
    const p2 = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p2).toBe("A3");
    expect(refreshAccessToken).toHaveBeenLastCalledWith("R2");
    expect(db.get("598:1")!.refresh_token).toBe("R3");
  });

  it("keeps the chain through two refreshes in a row whose saves both fail", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A0", refresh_token: "R0", expires_at: Date.now() - 1 });
    failWrites = true;
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A1", refresh_token: "R1", expires_in: 300 });
    let p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A1");
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A2", refresh_token: "R2", expires_in: 300 });
    await vi.advanceTimersByTimeAsync(61_000);
    p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A2");
    expect(refreshAccessToken).toHaveBeenLastCalledWith("R1");
    // Third call: still on our chain (R2), never the spent R0 in the store.
    failWrites = false;
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A3", refresh_token: "R3", expires_in: 5400 });
    await vi.advanceTimersByTimeAsync(61_000);
    p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A3");
    expect(refreshAccessToken).toHaveBeenLastCalledWith("R2");
    expect(db.get("598:1")!.refresh_token).toBe("R3");
  });

  it("recognises a save that landed but reported failure, and never reuses a spent token", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A0", refresh_token: "R0", expires_at: Date.now() - 1 });
    writesCommitThenFail = true;
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A1", refresh_token: "R1", expires_in: 300 });
    let p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A1");
    expect(db.get("598:1")!.refresh_token).toBe("R1"); // it did land
    // Next refresh: the save fails outright this time.
    writesCommitThenFail = false;
    failWrites = true;
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A2", refresh_token: "R2", expires_in: 300 });
    await vi.advanceTimersByTimeAsync(61_000);
    p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A2");
    expect(refreshAccessToken).toHaveBeenLastCalledWith("R1");
    // Then: still on R2, not the spent R1 the store holds.
    failWrites = false;
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A3", refresh_token: "R3", expires_in: 5400 });
    await vi.advanceTimersByTimeAsync(61_000);
    p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("A3");
    expect(refreshAccessToken).toHaveBeenLastCalledWith("R2");
    expect(db.get("598:1")!.refresh_token).toBe("R3");
  });

  it("drops an unsaved pair when the store has a newer chain (user signed in again)", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() - 1 });
    refreshAccessToken.mockResolvedValueOnce({ access_token: "A2", refresh_token: "R2", expires_in: 5400 });
    failWrites = true;
    const p = getValidToken("598", "1");
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    failWrites = false;
    db.set("598:1", { access_token: "L1", refresh_token: "LR1", expires_at: Date.now() + HOUR });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await getValidToken("598", "1")).toBe("L1");
  });

  it("caches a fresh token briefly, then reads the store again", async () => {
    vi.useFakeTimers();
    db.set("598:1", { access_token: "A1", refresh_token: "R1", expires_at: Date.now() + HOUR });
    expect(await getValidToken("598", "1")).toBe("A1");
    // Another instance rotates the row.
    db.set("598:1", { access_token: "B1", refresh_token: "R9", expires_at: Date.now() + HOUR });
    expect(await getValidToken("598", "1")).toBe("A1");
    vi.advanceTimersByTime(61_000);
    expect(await getValidToken("598", "1")).toBe("B1");
  });
});
