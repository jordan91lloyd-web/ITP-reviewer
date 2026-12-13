// ─── Scoring engine (framework v2) ─────────────────────────────────────────
// Claude judges each dimension and returns a STATE; this module turns states
// into points using the tier weights, totals them and assigns the band.
// Keeping the arithmetic in code makes every score consistent with its own
// breakdown (under v1, ~23% of model-computed totals didn't match).
//
// Change weights or state values here AND in SCORING_FRAMEWORK_V2 (prompt.ts)
// together, and bump SCORING_FRAMEWORK_VERSION.

import type { CategoryScore, ScoreBand } from "./types";

export const DIMENSIONS = [
  "D1_engineer_verification",
  "D2_technical_testing",
  "D3_itp_form_completeness",
  "D4_material_traceability",
  "D5_physical_evidence",
] as const;
export type DimensionKey = (typeof DIMENSIONS)[number];

export type Tier = "Tier 1" | "Tier 2" | "Tier 3";

export const TIER_WEIGHTS: Record<Tier, Record<DimensionKey, number>> = {
  "Tier 1": { D1_engineer_verification: 35, D2_technical_testing: 25, D3_itp_form_completeness: 25, D4_material_traceability: 10, D5_physical_evidence: 5 },
  "Tier 2": { D1_engineer_verification: 30, D2_technical_testing: 30, D3_itp_form_completeness: 25, D4_material_traceability: 5, D5_physical_evidence: 10 },
  "Tier 3": { D1_engineer_verification: 20, D2_technical_testing: 10, D3_itp_form_completeness: 45, D4_material_traceability: 15, D5_physical_evidence: 10 },
};

export type DimensionState = "full" | "minor_gap" | "partial" | "declared_only" | "missing" | "not_applicable" | "not_retrieved";

/** Share of a dimension's points earned in each state. null = excluded from the total. */
export const STATE_VALUE: Record<DimensionState, number | null> = {
  full: 1,
  minor_gap: 0.85,
  partial: 0.6,
  declared_only: 0.5,
  missing: 0,
  not_applicable: null,
  not_retrieved: null,
};

export interface DimensionAssessment { state: DimensionState; reason: string }

export function bandFor(score: number): ScoreBand {
  if (score >= 85) return "compliant";
  if (score >= 70) return "minor_gaps";
  if (score >= 50) return "significant_gaps";
  return "critical_risk";
}

const STATE_ALIASES: Record<string, DimensionState> = {
  full: "full",
  "fully compliant": "full",
  minor_gap: "minor_gap",
  "minor gap": "minor_gap",
  minor: "minor_gap",
  partial: "partial",
  declared_only: "declared_only",
  "declared only": "declared_only",
  declared: "declared_only",
  "declared no evidence": "declared_only",
  missing: "missing",
  not_applicable: "not_applicable",
  "not applicable": "not_applicable",
  "n/a": "not_applicable",
  na: "not_applicable",
  not_retrieved: "not_retrieved",
  "not retrieved": "not_retrieved",
};

export function normalizeState(v: unknown): DimensionState | null {
  if (typeof v !== "string") return null;
  return STATE_ALIASES[v.trim().toLowerCase().replace(/-/g, " ").replace(/\s+/g, " ")] ?? STATE_ALIASES[v.trim().toLowerCase()] ?? null;
}

export function normalizeTier(v: unknown): Tier | null {
  if (typeof v !== "string") return null;
  const m = v.match(/[123]/);
  return m ? (`Tier ${m[0]}` as Tier) : null;
}

export interface ComputedScore {
  tier: Tier;
  category_scores: Record<DimensionKey, CategoryScore>;
  applicable_points: number;
  achieved_points: number;
  total_score: number;
  score_band: ScoreBand;
  capped_reason?: string;
}

/**
 * Computes the score from per-dimension states. Unknown tier → Tier 3
 * (the most lenient weighting is NOT assumed for structural work: callers
 * should pass the model's tier; this default only applies when it's absent).
 */
export function computeScore(tierIn: Tier | null, states: Record<DimensionKey, DimensionState>): ComputedScore {
  const tier = tierIn ?? "Tier 3";
  const weights = TIER_WEIGHTS[tier];
  let applicable = 0;
  let achieved = 0;
  const category_scores = {} as Record<DimensionKey, CategoryScore>;
  for (const d of DIMENSIONS) {
    const value = STATE_VALUE[states[d]];
    if (value === null) {
      category_scores[d] = { applicable_points: 0, achieved_points: 0 };
      continue;
    }
    const pts = Math.round(weights[d] * value * 10) / 10;
    category_scores[d] = { applicable_points: weights[d], achieved_points: pts };
    applicable += weights[d];
    achieved += pts;
  }
  let total = applicable > 0 ? Math.round((achieved / applicable) * 100) : 0;

  // Critical-dimension rule: a structural or waterproofing package can't be
  // "compliant" while its independent verification (D1) or testing (D2) is
  // incomplete — cap at the top of the minor-gaps band.
  const weak = (s: DimensionState) => s === "partial" || s === "declared_only" || s === "missing";
  const capped = (tier === "Tier 1" || tier === "Tier 2") && (weak(states.D1_engineer_verification) || weak(states.D2_technical_testing)) && total > CRITICAL_CAP;
  if (capped) total = CRITICAL_CAP;

  return {
    tier,
    category_scores,
    applicable_points: applicable,
    achieved_points: Math.round(achieved * 10) / 10,
    total_score: total,
    score_band: bandFor(total),
    ...(capped ? { capped_reason: "Capped at 84: independent verification or testing is incomplete for structural/waterproofing work." } : {}),
  };
}

/** Max score for Tier 1/2 when D1 or D2 is partial/declared_only/missing. */
export const CRITICAL_CAP = 84;

/** For older-format responses with points instead of states: recompute the total consistently. */
export function totalFromCategoryScores(cs: Record<DimensionKey, CategoryScore>) {
  let applicable = 0;
  let achieved = 0;
  for (const d of DIMENSIONS) {
    applicable += cs[d]?.applicable_points ?? 0;
    achieved += Math.min(cs[d]?.achieved_points ?? 0, cs[d]?.applicable_points ?? 0);
  }
  const total = applicable > 0 ? Math.round((achieved / applicable) * 100) : 0;
  return { applicable_points: applicable, achieved_points: achieved, total_score: total, score_band: bandFor(total) };
}
