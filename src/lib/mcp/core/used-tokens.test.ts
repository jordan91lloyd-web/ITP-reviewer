import { describe, expect, it } from "vitest";
import { claimConfirmToken } from "./used-tokens";

describe("claimConfirmToken", () => {
  it("lets a token be used once", async () => {
    const rows = new Set<string>();
    const insert = async (r: { token_hash: string }) => (rows.has(r.token_hash) ? { code: "23505" } : (rows.add(r.token_hash), null));
    expect(await claimConfirmToken("t-once", "create_inspections", 1000, insert)).toBe("claimed");
    expect(await claimConfirmToken("t-once", "create_inspections", 2000, insert)).toBe("already_used");
  });

  it("refuses a token another server instance already used", async () => {
    expect(await claimConfirmToken("t-elsewhere", "copy_documents", 1000, async () => ({ code: "23505" }))).toBe("already_used");
  });

  it("still allows the write when the database cannot be reached, once", async () => {
    const down = async () => ({ code: "PGRST000" });
    expect(await claimConfirmToken("t-down", "create_inspections", 1000, down)).toBe("claimed");
    expect(await claimConfirmToken("t-down", "create_inspections", 2000, down)).toBe("already_used");
  });

  it("never stores the token itself", async () => {
    let stored = "";
    await claimConfirmToken("t-secret-value", "create_inspections", 1000, async (r) => ((stored = r.token_hash), null));
    expect(stored).not.toContain("t-secret-value");
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
  });
});
