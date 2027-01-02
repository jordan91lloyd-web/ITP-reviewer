import { describe, expect, it } from "vitest";
import { EVERYONE, levelFor, meetsLevel, MODULES } from "./permissions";

describe("levelFor", () => {
  it("gives the owner admin on every module", () => {
    for (const m of MODULES) expect(levelFor(true, m.key)).toBe("admin");
  });

  it("gives everyone else ITP Reviews to edit and nothing else", () => {
    expect(levelFor(false, "itp_reviews")).toBe("edit");
    for (const m of MODULES.filter((x) => x.key !== "itp_reviews")) expect(levelFor(false, m.key)).toBe("none");
  });

  it("keeps Cost Reports, the audit log and admin with the owner", () => {
    expect(EVERYONE.cost_reports).toBeUndefined();
    expect(meetsLevel(levelFor(false, "cost_reports"), "view")).toBe(false);
    expect(meetsLevel(levelFor(false, "audit"), "view")).toBe(false);
    expect(meetsLevel(levelFor(false, "admin"), "view")).toBe(false);
  });

  it("gives nothing on a module it does not know", () => {
    expect(levelFor(false, "something_new")).toBe("none");
  });
});
