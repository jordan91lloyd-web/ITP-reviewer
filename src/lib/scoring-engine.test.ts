import { describe, expect, it } from "vitest";
import { computeScore, normalizeState, normalizeTier, totalFromCategoryScores, type DimensionState } from "./scoring-engine";

const s = (d1: DimensionState, d2: DimensionState, d3: DimensionState, d4: DimensionState, d5: DimensionState) => ({
  D1_engineer_verification: d1, D2_technical_testing: d2, D3_itp_form_completeness: d3, D4_material_traceability: d4, D5_physical_evidence: d5,
});

describe("computeScore (framework v2)", () => {
  it("a fully evidenced structural pour scores 100 / compliant", () => {
    const r = computeScore("Tier 1", s("full", "full", "full", "full", "full"));
    expect(r.total_score).toBe(100);
    expect(r.score_band).toBe("compliant");
  });

  it("good structural package with small weaknesses stays compliant", () => {
    const r = computeScore("Tier 1", s("full", "full", "full", "minor_gap", "minor_gap"));
    expect(r.total_score).toBe(98);
    expect(r.score_band).toBe("compliant");
  });

  it("missing engineer verification drops a structural pour to the 60s", () => {
    const r = computeScore("Tier 1", s("missing", "full", "full", "full", "full"));
    expect(r.total_score).toBe(65);
    expect(r.score_band).toBe("significant_gaps");
  });

  it("caps Tier 1/2 at 84 when testing is incomplete", () => {
    const r = computeScore("Tier 1", s("full", "partial", "full", "full", "full"));
    expect(r.total_score).toBe(84);
    expect(r.score_band).toBe("minor_gaps");
    expect(r.capped_reason).toBeTruthy();
    // Tier 3 is not capped
    expect(computeScore("Tier 3", s("full", "partial", "full", "full", "full")).total_score).toBe(96);
  });

  it("excludes not_applicable and not_retrieved from the denominator", () => {
    const r = computeScore("Tier 3", s("full", "not_applicable", "full", "not_applicable", "not_retrieved"));
    expect(r.applicable_points).toBe(65);
    expect(r.total_score).toBe(100);
  });

  it("standard trade with no evidence beyond declarations is low", () => {
    const r = computeScore("Tier 3", s("declared_only", "not_applicable", "declared_only", "declared_only", "missing"));
    expect(r.score_band).toBe("critical_risk");
  });

  it("totals always match the breakdown", () => {
    const r = computeScore("Tier 2", s("minor_gap", "full", "partial", "full", "minor_gap"));
    const sum = Object.values(r.category_scores).reduce((a, c) => a + c.achieved_points, 0);
    expect(r.achieved_points).toBeCloseTo(sum, 5);
    expect(r.total_score).toBe(Math.round((r.achieved_points / r.applicable_points) * 100));
  });
});

describe("normalisers and legacy recompute", () => {
  it("accepts common spellings", () => {
    expect(normalizeState("Minor gap")).toBe("minor_gap");
    expect(normalizeState("N/A")).toBe("not_applicable");
    expect(normalizeState("Declared No Evidence")).toBe("declared_only");
    expect(normalizeState("bogus")).toBeNull();
    expect(normalizeTier("TIER 2 - waterproofing")).toBe("Tier 2");
  });

  it("recomputes a legacy total from its own breakdown", () => {
    const cs = {
      D1_engineer_verification: { applicable_points: 35, achieved_points: 33 },
      D2_technical_testing: { applicable_points: 25, achieved_points: 25 },
      D3_itp_form_completeness: { applicable_points: 25, achieved_points: 23 },
      D4_material_traceability: { applicable_points: 10, achieved_points: 5 },
      D5_physical_evidence: { applicable_points: 5, achieved_points: 3 },
    };
    expect(totalFromCategoryScores(cs).total_score).toBe(89);
  });
});
