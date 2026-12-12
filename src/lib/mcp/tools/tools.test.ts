import { describe, expect, it } from "vitest";
import { splitFolderPath } from "./documents";
import { mapLimit, norm, plainText } from "./shared";
import { unwrapList } from "../core/procore-client";

describe("splitFolderPath", () => {
  it("splits, trims and drops the company root prefix", () => {
    expect(splitFolderPath("Fleek Constructions Pty Ltd/8. 2026 ISO Recertification/ ISO 9001 /", "Fleek Constructions Pty Ltd")).toEqual([
      "8. 2026 ISO Recertification",
      "ISO 9001",
    ]);
    expect(splitFolderPath("a\\b//c", "Root")).toEqual(["a", "b", "c"]);
  });
});

describe("unwrapList", () => {
  it("handles v1 arrays, v2 {data:[...]} envelopes and non-lists", () => {
    expect(unwrapList([1, 2])).toEqual([1, 2]);
    expect(unwrapList({ data: [3] })).toEqual([3]);
    expect(unwrapList({ id: 1 })).toBeNull();
  });
});

describe("shared helpers", () => {
  it("mapLimit preserves order and respects concurrency", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("norm and plainText", () => {
    expect(norm("  Non  Conformance Report ")).toBe("non conformance report");
    expect(plainText("<p>Hi&nbsp;All,</p><p>see attached &amp; reply</p>")).toBe("Hi All,\nsee attached & reply");
    expect(plainText(null)).toBeNull();
  });
});

import { findAttachment } from "./documents";
import { classifyAccount, companyKey, findDuplicateCompanies } from "./people";

describe("findAttachment", () => {
  it("finds a nested attachment by id with its url and name", () => {
    const rfi = { id: 1, questions: [{ id: 2, attachments: [{ id: 99, name: "photo.jpg", url: "https://storage.procore.com/x" }] }] };
    expect(findAttachment(rfi, 99)).toEqual({ name: "photo.jpg", url: "https://storage.procore.com/x", size: null });
    expect(findAttachment(rfi, 2)).toBeNull(); // the question has no url/name
    expect(findAttachment(rfi, 12345)).toBeNull();
  });

  it("reads prostore_file / file_versions urls", () => {
    expect(findAttachment({ files: [{ id: 5, prostore_file: { url: "https://u", filename: "a.pdf" } }] }, 5)).toEqual({ name: "a.pdf", url: "https://u", size: null });
  });
});

describe("directory heuristics", () => {
  it("companyKey normalises legal suffixes and spacing", () => {
    expect(companyKey("Energy Wise Pty Ltd")).toBe(companyKey("Energywise"));
    expect(companyKey("GoldenHome Living Co, Ltd")).toBe(companyKey("GoldenHome Living Co"));
    expect(companyKey("SRH Architecture")).not.toBe(companyKey("Centurion Project Management"));
  });

  it("classifies placeholder, system and shared-mailbox accounts", () => {
    expect(classifyAccount({ name: "Information .", last_name: "." })?.kind).toBe("placeholder");
    expect(classifyAccount({ name: "Office" })?.kind).toBe("placeholder");
    expect(classifyAccount({ name: "1breadcrumb-dmsa-786bba23" })?.kind).toBe("system");
    expect(classifyAccount({ name: "Jacki Huang", last_name: "Huang", email_address: "sales@focusalu.com.au" })?.kind).toBe("shared_mailbox");
    expect(classifyAccount({ name: "Lance Bowden", last_name: "Bowden", email_address: "lance@fleekconstructions.au" })).toBeNull();
  });

  it("finds the same company under two names", () => {
    const u = (id: number, vid: number, v: string) => ({ id, name: `P${id}`, email_address: null, job_title: null, is_active: true, vendor: { id: vid, name: v } });
    expect(findDuplicateCompanies([u(1, 10, "Energywise"), u(2, 11, "Energy Wise Pty Ltd"), u(3, 12, "Other")])).toHaveLength(1);
  });
});

import { diffTemplates } from "./template-compare";
import { daysOverdue } from "./work";

describe("diffTemplates", () => {
  const sec = (name: string, items: string[]) => ({ id: 0, name, position: 0, items: items.map((n, i) => ({ id: i, name: n, position: i })) });

  it("reports identical templates", () => {
    const a = [sec("Pre-pour", ["Reo checked", "Formwork checked"])];
    expect(diffTemplates(a, [sec("pre-pour ", ["reo checked", "Formwork checked"])]).identical).toBe(true);
  });

  it("reports missing/extra items and sections", () => {
    const company = [sec("Pre-pour", ["Reo checked", "Engineer sign-off"]), sec("Post-pour", ["Cure"])];
    const project = [sec("Pre-pour", ["Reo checked", "Site photo"]), sec("Photo Evidence", ["Photos"])];
    const d = diffTemplates(company, project);
    expect(d.identical).toBe(false);
    expect(d.sections_only_in_company).toEqual(["Post-pour"]);
    expect(d.sections_only_in_project).toEqual(["Photo Evidence"]);
    expect(d.item_differences).toEqual([{ section: "Pre-pour", missing_from_project: ["Engineer sign-off"], extra_in_project: ["Site photo"] }]);
  });
});

describe("daysOverdue", () => {
  const today = new Date("2026-12-13T09:00:00Z");
  it("counts whole days past due and handles missing dates", () => {
    expect(daysOverdue("2026-12-07", today)).toBe(6);
    expect(daysOverdue("2026-12-13T23:00:00Z", today)).toBe(0);
    expect(daysOverdue("2026-12-20", today)).toBe(-7);
    expect(daysOverdue(null, today)).toBeNull();
  });
});
