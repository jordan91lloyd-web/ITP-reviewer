import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory stand-ins for the two revocation tables.
let userRow: { valid_after: string } | null = null;
const revokedSids = new Set<string>();
let readError: { code?: string; message: string } | null = null;
let reads = 0;

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      const filters: Record<string, string> = {};
      const q = {
        select: () => q,
        eq: (c: string, v: string) => ((filters[c] = v), q),
        maybeSingle: async () => {
          reads++;
          if (readError) return { data: null, error: readError };
          if (table === "holdpoint_user_sessions") return { data: userRow, error: null };
          return { data: revokedSids.has(filters.sid) ? { sid: filters.sid } : null, error: null };
        },
        upsert: async (row: { valid_after?: string; sid?: string }) => {
          if (readError) return { error: readError };
          if (table === "holdpoint_user_sessions") userRow = { valid_after: row.valid_after! };
          else revokedSids.add(row.sid!);
          return { error: null };
        },
      };
      return q;
    },
  }),
}));

import { sessionNotRevoked, revokeSession, revokeAllSessionsBefore, _resetRevocationCache } from "./session-revocation";

let n = 0;
const session = (authAt = Date.now() - 1000) => ({
  userId: "42",
  companyId: "598",
  iat: Math.floor(authAt / 1000),
  authAt,
  sid: `sid-${String(++n).padStart(16, "0")}`,
});

beforeEach(() => {
  userRow = null;
  revokedSids.clear();
  readError = null;
  reads = 0;
  _resetRevocationCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("session revocation", () => {
  it("allows sessions when nothing is revoked", async () => {
    expect(await sessionNotRevoked(session())).toBe(true);
  });

  it("Disconnect revokes that browser (and copies of its cookie) only", async () => {
    const laptop = session();
    const phone = session();
    expect(await revokeSession(laptop)).toBe(true);
    _resetRevocationCache(); // another server instance
    expect(await sessionNotRevoked(laptop)).toBe(false);
    expect(await sessionNotRevoked({ ...laptop, iat: laptop.iat + 86400 })).toBe(false); // renewed copy
    expect(await sessionNotRevoked(phone)).toBe(true);
  });

  it("admin sign-out-everywhere rejects sessions from before it, not later logins", async () => {
    const before = session(Date.now() - 10_000);
    expect(await revokeAllSessionsBefore("598", "42")).toBe(true);
    _resetRevocationCache();
    expect(await sessionNotRevoked(before)).toBe(false);
    expect(await sessionNotRevoked(session(Date.now() + 1))).toBe(true);
  });

  it("works (unrevocable) before the migration has been run", async () => {
    readError = { code: "PGRST205", message: "Could not find the table 'public.holdpoint_user_sessions' in the schema cache" };
    expect(await sessionNotRevoked(session())).toBe(true);
  });

  it("a Supabase hiccup doesn't sign anyone out; it uses the last known answer", async () => {
    const ok = session();
    const gone = session();
    await revokeSession(gone);
    readError = { code: "500", message: "connection reset" };
    expect(await sessionNotRevoked(ok)).toBe(true); // nothing known → allowed
    expect(await sessionNotRevoked(gone)).toBe(false); // known revoked stays revoked
  });

  it("caches lookups", async () => {
    const s = session();
    await sessionNotRevoked(s);
    await sessionNotRevoked(s);
    expect(reads).toBe(2); // one per table, once
  });
});
