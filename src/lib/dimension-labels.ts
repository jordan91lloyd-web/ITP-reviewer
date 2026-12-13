// ─── Display labels for scoring framework v2 dimension states ────────────────
// Shared by the review view, dashboard side panel and PDF/HTML report.

export const DIMENSION_LABELS: Record<string, string> = {
  D1_engineer_verification: "Independent verification",
  D2_technical_testing: "Technical testing",
  D3_itp_form_completeness: "ITP record",
  D4_material_traceability: "Material traceability",
  D5_physical_evidence: "Photos / physical evidence",
};

export const STATE_LABELS: Record<string, string> = {
  full: "Full",
  minor_gap: "Minor gap",
  partial: "Partial",
  declared_only: "Declared only",
  missing: "Missing",
  not_applicable: "N/A",
  not_retrieved: "Not retrieved",
};

/** Tailwind classes for a small state pill. */
export function statePillClasses(state: string | undefined): string {
  switch (state) {
    case "full":
      return "bg-green-50 text-green-700 border-green-200";
    case "minor_gap":
      return "bg-lime-50 text-lime-700 border-lime-200";
    case "partial":
    case "declared_only":
      return "bg-amber-50 text-amber-700 border-amber-200";
    case "missing":
      return "bg-red-50 text-red-700 border-red-200";
    default:
      return "bg-gray-50 text-gray-500 border-gray-200";
  }
}
