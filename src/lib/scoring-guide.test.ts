import { describe, expect, it } from "vitest";
import { DISCIPLINE_GUIDES } from "./discipline-guides";
import { SCORING_FRAMEWORK_VERSION } from "./prompt";
import { CRITICAL_CAP, STATE_VALUE, TIER_WEIGHTS } from "./scoring-engine";
import { CAP_RULE, DIMENSION_ROWS, FRAMEWORK_VERSION, STATE_ROWS, disciplineGuideDoc, scoringGuideDoc, type GuideDoc } from "./scoring-guide";

/** Every word a reader sees in a guide document. */
function wordsOf(doc: GuideDoc): string {
  const parts = [doc.title, doc.lead, doc.footer];
  for (const b of doc.blocks) {
    if (b.kind === "list") parts.push(...b.items);
    else if (b.kind === "table") parts.push(...b.head, ...b.rows.flat());
    else if (b.kind === "outcomes") parts.push(...b.rows.flatMap((r) => [r.when, r.then]));
    else parts.push(b.text);
  }
  return parts.join("\n");
}

describe("scoring guide", () => {
  it("describes the framework version the reviews run on", () => {
    expect(FRAMEWORK_VERSION).toBe(SCORING_FRAMEWORK_VERSION);
  });

  it("takes its points, shares and cap from the scoring engine", () => {
    for (const row of DIMENSION_ROWS) {
      expect(row.t1).toBe(TIER_WEIGHTS["Tier 1"][row.key]);
      expect(row.t2).toBe(TIER_WEIGHTS["Tier 2"][row.key]);
      expect(row.t3).toBe(TIER_WEIGHTS["Tier 3"][row.key]);
    }
    for (const tier of ["t1", "t2", "t3"] as const) {
      expect(DIMENSION_ROWS.reduce((sum, r) => sum + r[tier], 0)).toBe(100);
    }
    expect(STATE_ROWS.map((s) => s.state).sort()).toEqual(Object.keys(STATE_VALUE).sort());
    expect(STATE_ROWS.find((s) => s.state === "minor_gap")?.share).toBe("85%");
    expect(STATE_ROWS.find((s) => s.state === "not_applicable")?.share).toBe("Left out");
    expect(CAP_RULE).toContain(String(CRITICAL_CAP));
  });

  it("reads as plain text: no long dashes, arrows or code names", () => {
    const words = wordsOf(scoringGuideDoc());
    expect(words).not.toMatch(/[—–→]/);
    expect(words).not.toMatch(/[a-z]_[a-z]/);
  });
});

describe("discipline guides", () => {
  it.each(DISCIPLINE_GUIDES.map((g) => [g.id, g] as const))("%s has every section and a scoring table", (_id, guide) => {
    const doc = disciplineGuideDoc(guide);
    const headings = doc.blocks.filter((b) => b.kind === "heading").map((b) => (b as { text: string }).text);
    expect(headings).toEqual([
      "D1 Independent verification", "D2 Testing", "D3 ITP record", "D4 Material traceability", "D5 Photos", "How this usually scores",
    ]);
    expect(doc.lead).toMatch(/Tier \d/);
    const outcomes = doc.blocks.filter((b) => b.kind === "outcomes");
    expect(outcomes).toHaveLength(1);
    const rows = (outcomes[0] as { rows: { when: string; then: string }[] }).rows;
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const r of rows) expect(r.when.length).toBeGreaterThan(3);

    const words = wordsOf(doc);
    expect(words).not.toMatch(/[—–→]/);
    expect(words).not.toMatch(/[a-z]_[a-z]/);
  });

  it("are written for Claude with the engine's own state names", () => {
    const allowed = new Set(Object.keys(STATE_VALUE));
    for (const guide of DISCIPLINE_GUIDES) {
      expect(guide.content).not.toMatch(/[—–]/);
      for (const m of guide.content.matchAll(/→ D\d(?: and D\d)? ([a-z_]+)/g)) {
        expect(allowed.has(m[1]), `${guide.id}: "${m[1]}"`).toBe(true);
      }
    }
  });
});
