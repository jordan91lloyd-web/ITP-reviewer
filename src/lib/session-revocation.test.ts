import { beforeEach, describe, expect, it, vi } from "vitest";

let stored: { valid_after: string } | null = null;
let readError: { code?: string; message: string } | null = null;
let reads = 0;

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => {
          reads++;
          return readError ? { data: null, error: readError } : { data: stored, error: null };
        },
        upsert: async (row: { valid_after: string }) => {
          stored = { valid_after: row.valid_after };
          return { error: null };
        },
      };
      return q;
    },
  }),
}));

import { sessionNotRevoked, revokeSessionsBefore, _resetRevocationCache } from "./session-revocation";

const session = (authAt: number) => ({ userId: "42", companyId: "598", iat: Math.floor(authAt / 1000), authAt });

beforeEach(() => {
  stored = null;
  readError = null;
  reads = 0;
  _resetRevocationCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("session revocation", () => {
  it("allows sessions when nothing is revoked", async () => {
    expect(await sessionNotRevoked(session(Date.now()))).toBe(true);
  });

  it("Disconnect signs out sessions that started before it, not later logins", async () => {
    const before = session(Date.now() - 1000);
    expect(await revokeSessionsBefore("598", "42")).toBe(true);
    expect(await sessionNotRevoked(before)).toBe(false);
    expect(await sessionNotRevoked(session(Date.now() + 1))).toBe(true);
  });

  it("a renewed cookie keeps its original sign-in time, so it stays revoked", async () => {
    const signedIn = Date.now() - 10 * 86400 * 1000;
    stored = { valid_after: new Date(Date.now() - 1000).toISOString() };
    // iat is recent (cookie was slid today) but authAt is 10 days ago.
    expect(await sessionNotRevoked({ ...session(signedIn), iat: Math.floor(Date.now() / 1000) })).toBe(false);
  });

  it("works (unrevocable) before the migration has been run", async () => {
    readError = { code: "PGRST205", message: "Could not find the table 'public.holdpoint_user_sessions' in the schema cache" };
    expect(await sessionNotRevoked(session(Date.now()))).toBe(true);
  });

  it("fails closed on other read errors", async () => {
    readError = { code: "500", message: "connection reset" };
    expect(await sessionNotRevoked(session(Date.now()))).toBe(false);
  });

  it("caches lookups", async () => {
    await sessionNotRevoked(session(Date.now()));
    await sessionNotRevoked(session(Date.now()));
    expect(reads).toBe(1);
  });
});
