import { beforeAll, describe, expect, it } from "vitest";
import {
  decodeSession,
  encodeSession,
  SESSION_MAX_AGE_S,
  sessionNeedsRefresh,
  writeSessionCookie,
  clearAuthCookies,
  SESSION_COOKIE,
} from "./session";

beforeAll(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  process.env.FLEEK_COMPANY_ID = "598";
});

const now = 1_800_000_000;
const s = { userId: "12345", companyId: "598", iat: now, authAt: now * 1000 - 5000, sid: "abcdefghijklmnopqrstuvwx" };

describe("session cookie", () => {
  it("round-trips", () => {
    expect(decodeSession(encodeSession(s), now)).toEqual(s);
  });

  it("rejects tampering", () => {
    const v = encodeSession(s);
    const [payload, sig] = v.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "999", c: "598", i: now })).toString("base64url");
    expect(decodeSession(`${forged}.${sig}`, now)).toBeNull();
    expect(decodeSession(`${payload}.${sig.slice(0, -2)}xx`, now)).toBeNull();
    expect(decodeSession(`${payload}`, now)).toBeNull();
    expect(decodeSession(`${payload}.${sig}.x`, now)).toBeNull();
    expect(decodeSession("", now)).toBeNull();
    expect(decodeSession(undefined, now)).toBeNull();
  });

  it("rejects a cookie signed with another key", () => {
    const v = encodeSession(s);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "rotated";
    try {
      expect(decodeSession(v, now)).toBeNull();
    } finally {
      process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    }
  });

  it("expires after the max age and rejects future issue times", () => {
    expect(decodeSession(encodeSession(s), now + SESSION_MAX_AGE_S - 1)).not.toBeNull();
    expect(decodeSession(encodeSession(s), now + SESSION_MAX_AGE_S + 1)).toBeNull();
    expect(decodeSession(encodeSession({ ...s, iat: now + 3600 }), now)).toBeNull();
  });

  it("a fresh login gets a new session id; renewing keeps id and sign-in time", () => {
    const set = new Map<string, string>();
    const store = { set: (n: string, v: string) => set.set(n, v), delete: () => {} };
    writeSessionCookie(store, "12345");
    const first = decodeSession(set.get(SESSION_COOKIE))!;
    writeSessionCookie(store, "12345");
    const second = decodeSession(set.get(SESSION_COOKIE))!;
    expect(second.sid).not.toBe(first.sid);
    writeSessionCookie(store, "12345", { authAt: 1_700_000_000_000, sid: first.sid });
    const slid = decodeSession(set.get(SESSION_COOKIE))!;
    expect(slid).toMatchObject({ authAt: 1_700_000_000_000, sid: first.sid });
  });

  it("rejects cookies without a sign-in time or session id", () => {
    const noSid = encodeSession({ ...s, sid: "" });
    expect(decodeSession(noSid, now)).toBeNull();
  });

  it("rejects non-numeric user ids", () => {
    expect(decodeSession(encodeSession({ ...s, userId: "../x" }), now)).toBeNull();
  });

  it("slides after a day", () => {
    expect(sessionNeedsRefresh(s, now + 3600)).toBe(false);
    expect(sessionNeedsRefresh(s, now + 2 * 24 * 3600)).toBe(true);
  });

  it("writing a session clears the legacy token cookies; clearing removes all", () => {
    const set = new Map<string, string>();
    const deleted: string[] = [];
    const store = { set: (n: string, v: string) => set.set(n, v), delete: (n: string) => deleted.push(n) };
    writeSessionCookie(store, "12345");
    expect(decodeSession(set.get(SESSION_COOKIE))?.userId).toBe("12345");
    expect(deleted).toEqual(["procore_access_token", "procore_refresh_token", "procore_token_expires_at"]);
    deleted.length = 0;
    clearAuthCookies(store);
    expect(deleted).toContain(SESSION_COOKIE);
    expect(deleted).toContain("procore_refresh_token");
  });
});
