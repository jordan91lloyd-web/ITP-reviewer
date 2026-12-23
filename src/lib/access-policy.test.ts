import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getCompanies = vi.fn();
vi.mock("@/lib/procore", () => ({ getCompanies: (t: string) => getCompanies(t) }));

const getValidToken = vi.fn();
const hasStoredToken = vi.fn();
vi.mock("@/lib/token-store", () => ({ getValidToken: () => getValidToken(), hasStoredToken: () => hasStoredToken() }));
const afterCalls: unknown[] = [];
vi.mock("next/server", () => ({ after: (cb: unknown) => void afterCalls.push(cb) }));
const verifiedEmailForToken = vi.fn();
vi.mock("@/lib/verified-identity", () => ({ verifiedEmailForToken: () => verifiedEmailForToken() }));

import { emailAllowed, isCompanyMember, stillAllowed, userAccessCheck, _resetAccessPolicyCache } from "./access-policy";

const env = { ...process.env };
beforeEach(() => {
  _resetAccessPolicyCache();
  getCompanies.mockReset();
  delete process.env.ALLOWED_EMAILS;
  delete process.env.ALLOWED_EMAIL_DOMAINS;
  process.env.FLEEK_COMPANY_ID = "598";
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

describe("emailAllowed", () => {
  it("allows everyone when no allowlist is set", () => {
    expect(emailAllowed("a@b.com").allowed).toBe(true);
  });
  it("explicit list wins over domains", () => {
    process.env.ALLOWED_EMAILS = "Jordy@Fleek.com.au, x@y.com";
    process.env.ALLOWED_EMAIL_DOMAINS = "other.com";
    expect(emailAllowed("jordy@fleek.com.au")).toEqual({ allowed: true, rule: "email_allowlist" });
    expect(emailAllowed("z@other.com").allowed).toBe(false);
  });
  it("domain list", () => {
    process.env.ALLOWED_EMAIL_DOMAINS = "fleek.com.au";
    expect(emailAllowed("a@fleek.com.au").allowed).toBe(true);
    expect(emailAllowed("a@evil-fleek.com.au").allowed).toBe(false);
    expect(emailAllowed("").allowed).toBe(false);
  });
});

describe("company membership", () => {
  it("caches the answer per user", async () => {
    getCompanies.mockResolvedValue([{ id: 598 }]);
    expect(await isCompanyMember("t1", "a@b.com")).toBe(true);
    expect(await isCompanyMember("t2", "a@b.com")).toBe(true);
    expect(getCompanies).toHaveBeenCalledTimes(1);
  });
  it("says no for a user no longer in the company", async () => {
    getCompanies.mockResolvedValue([{ id: 1 }]);
    expect(await stillAllowed("t", "a@b.com")).toBe(false);
  });
  it("doesn't lock people out when Procore can't answer", async () => {
    getCompanies.mockRejectedValue(new Error("503"));
    expect(await isCompanyMember("t", "a@b.com")).toBeNull();
    expect(await stillAllowed("t", "a@b.com")).toBe(true);
  });
  it("removed from the allowlist is denied at once, without asking Procore", async () => {
    process.env.ALLOWED_EMAILS = "someone@else.com";
    expect(await stillAllowed("t", "a@b.com")).toBe(false);
    expect(getCompanies).not.toHaveBeenCalled();
  });
});

describe("userAccessCheck (connector token endpoint)", () => {
  beforeEach(() => {
    getValidToken.mockReset();
    hasStoredToken.mockReset();
    verifiedEmailForToken.mockReset().mockResolvedValue("a@b.com");
  });
  it("allowed for a company member", async () => {
    getValidToken.mockResolvedValue("t");
    getCompanies.mockResolvedValue([{ id: 598 }]);
    expect(await userAccessCheck("42")).toBe("allowed");
  });
  it("denied when no longer in the company", async () => {
    getValidToken.mockResolvedValue("t");
    getCompanies.mockResolvedValue([{ id: 1 }]);
    expect(await userAccessCheck("42")).toBe("denied");
  });
  it("denied when the stored tokens were removed (admin cut-off)", async () => {
    getValidToken.mockResolvedValue(null);
    hasStoredToken.mockResolvedValue(false);
    expect(await userAccessCheck("42")).toBe("denied");
  });
  it("unknown when tokens exist but Procore won't refresh, or Supabase can't be read", async () => {
    getValidToken.mockResolvedValue(null);
    hasStoredToken.mockResolvedValue(true);
    expect(await userAccessCheck("42")).toBe("unknown");
    hasStoredToken.mockResolvedValue(null);
    expect(await userAccessCheck("42")).toBe("unknown");
  });
  it("answers unknown after the time limit, even mid-refresh (after() keeps the refresh running)", async () => {
    vi.useFakeTimers();
    getValidToken.mockReturnValue(new Promise(() => {}));
    const p = userAccessCheck("42", 3000);
    await vi.advanceTimersByTimeAsync(3001);
    expect(await p).toBe("unknown");
    vi.useRealTimers();
  });
  it("hands the in-flight token refresh to after() so it outlives the response", async () => {
    getValidToken.mockResolvedValue("t");
    getCompanies.mockResolvedValue([{ id: 598 }]);
    afterCalls.length = 0;
    await userAccessCheck("42");
    expect(afterCalls).toHaveLength(1);
  });
});
