import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getCompanies = vi.fn();
vi.mock("@/lib/procore", () => ({ getCompanies: (t: string) => getCompanies(t) }));

const getValidToken = vi.fn();
vi.mock("@/lib/token-store", () => ({ getValidToken: () => getValidToken() }));
vi.mock("@/lib/verified-identity", () => ({ verifiedEmailForToken: async () => "a@b.com" }));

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
  it("denied only on a definite no", async () => {
    getValidToken.mockResolvedValue("t");
    getCompanies.mockResolvedValue([{ id: 1 }]);
    expect(await userAccessCheck("42")).toBe("denied");
  });
  it("unknown without a stored token", async () => {
    getValidToken.mockResolvedValue(null);
    expect(await userAccessCheck("42")).toBe("unknown");
  });
  it("gives up after the time limit instead of holding up the refresh", async () => {
    vi.useFakeTimers();
    getValidToken.mockReturnValue(new Promise(() => {}));
    const p = userAccessCheck("42", 3000);
    await vi.advanceTimersByTimeAsync(3001);
    expect(await p).toBe("unknown");
    vi.useRealTimers();
  });
});
