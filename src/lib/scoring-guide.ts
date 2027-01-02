// ─── The scoring guide, written for people ───────────────────────────────────
// One plain-English account of how an ITP review is scored. The How it works
// page and the Scoring Guide PDF both read it, so they cannot drift apart.
//
// Every number here is read from scoring-engine.ts (weights, state values, the
// cap). The wording follows SCORING_FRAMEWORK_V2 in prompt.ts, which is what
// Claude is actually given: when a rule changes there, change the words here in
// the same commit. Pure data, safe to import in the browser.

import { CRITICAL_CAP, DIMENSIONS, STATE_VALUE, TIER_WEIGHTS, type DimensionKey, type DimensionState, type Tier } from "./scoring-engine";
import type { DisciplineGuide } from "./discipline-guides";

/** One piece of a guide document. The PDF draws each kind its own way. */
export type GuideBlock =
  | { kind: "heading"; text: string }
  | { kind: "subheading"; text: string }
  | { kind: "text"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][]; widths: number[] }
  /** Situation on the left, how it scores on the right. */
  | { kind: "outcomes"; rows: { when: string; then: string }[] };

export interface GuideDoc {
  title: string;
  lead: string;
  /** Short name for the page footer. */
  footer: string;
  blocks: GuideBlock[];
}

/**
 * The framework version this wording describes. Kept here, not imported from
 * prompt.ts, so a browser page reading this file does not download the whole
 * review prompt. scoring-guide.test.ts fails if the two drift apart.
 */
export const FRAMEWORK_VERSION = "v2.2";
export const FRAMEWORK_DATE = "January 2027";

export const TIERS: { tier: Tier; name: string; work: string }[] = [
  { tier: "Tier 1", name: "Structural", work: "Reinforcement, formwork, concrete pours, precast, shotcrete, backpropping, piling, anchors, excavation and shoring, load-bearing masonry, structural steel" },
  { tier: "Tier 2", name: "Waterproofing", work: "Basements and tanks, wet areas, balconies, membrane roofs, planter boxes, waterstops" },
  { tier: "Tier 3", name: "Standard", work: "Everything else: licensed services (electrical, hydraulic, gas, fire, lifts), envelope (roofing, cladding, windows), mechanical, finishes and general work" },
];

export const DIMENSION_INFO: Record<DimensionKey, { code: string; name: string; covers: string }> = {
  D1_engineer_verification: { code: "D1", name: "Independent verification", covers: "A qualified person's own record that the work was checked: an engineer's report, certificate or email, a signed hold point, a compliance certificate. For standard work, the site manager's inspection recorded in the ITP." },
  D2_technical_testing:     { code: "D2", name: "Testing", covers: "Only the tests the work needs: concrete strength results, a flood test, a pressure or commissioning test. Left out of the score when no testing applies." },
  D3_itp_form_completeness: { code: "D3", name: "ITP record", covers: "The builder's own ITP: the relevant items answered, hold points addressed, and the ITP closed. Blank items are fine where they do not apply." },
  D4_material_traceability: { code: "D4", name: "Material traceability", covers: "Delivery dockets, product or batch records, or a test report that identifies what was supplied." },
  D5_physical_evidence:     { code: "D5", name: "Photos", covers: "Dated site photos that show the work before it was covered up." },
};

export const DIMENSION_ROWS = DIMENSIONS.map((key) => ({
  key,
  ...DIMENSION_INFO[key],
  t1: TIER_WEIGHTS["Tier 1"][key],
  t2: TIER_WEIGHTS["Tier 2"][key],
  t3: TIER_WEIGHTS["Tier 3"][key],
}));

const share = (s: DimensionState) => {
  const v = STATE_VALUE[s];
  return v === null ? "Left out" : `${Math.round(v * 100)}%`;
};

export const STATE_ROWS: { state: DimensionState; label: string; share: string; meaning: string }[] = [
  { state: "full",           label: "Full",          share: share("full"),           meaning: "The core evidence is there, in any format. Cosmetic or admin flaws do not prevent full." },
  { state: "minor_gap",      label: "Minor gap",     share: share("minor_gap"),      meaning: "The core evidence is there but has a real weakness, for example defects listed with no close-out shown." },
  { state: "partial",        label: "Partial",       share: share("partial"),        meaning: "Some real evidence exists but a core piece is missing." },
  { state: "declared_only",  label: "Declared only", share: share("declared_only"),  meaning: "The ITP says the check was done or passed, but nothing is attached to show it." },
  { state: "missing",        label: "Missing",       share: share("missing"),        meaning: "No evidence and nothing declared, for work that clearly needed it. Never used when some evidence exists." },
  { state: "not_applicable", label: "Not applicable", share: share("not_applicable"), meaning: "The dimension does not apply to this work. It is left out of the total, so it cannot lower the score." },
  { state: "not_retrieved",  label: "Not retrieved", share: share("not_retrieved"),  meaning: "Photos only: they exist in Procore but none could be read. Left out of the total." },
];

export const BANDS: { band: "compliant" | "minor_gaps" | "significant_gaps" | "critical_risk"; range: string; label: string; meaning: string }[] = [
  { band: "compliant",        range: "85-100", label: "Compliant",        meaning: "The package would stand up if the work were challenged." },
  { band: "minor_gaps",       range: "70-84",  label: "Minor gaps",       meaning: "Good evidence with something real still to chase." },
  { band: "significant_gaps", range: "50-69",  label: "Significant gaps", meaning: "Core evidence is missing. Fix it before relying on the package." },
  { band: "critical_risk",    range: "0-49",   label: "Critical risk",    meaning: "Little to show the work was checked. High risk in a dispute or audit." },
];

export const CAP_RULE = `A structural or waterproofing ITP cannot score above ${CRITICAL_CAP} while independent verification (D1) or testing (D2) is partial, declared only or missing. Those two are what a dispute turns on, so strong paperwork elsewhere does not lift the package to Compliant.`;

export const NEVER_DEDUCTED = [
  "Mill certificates, material compliance certificates and product data sheets",
  "A subcontractor's ITP that is absent, open or unsigned",
  "Internal QC audit checklists",
  "Individual truck dockets when the test report identifies the concrete, and slump records when results or dockets are attached",
  "Cover measurements when an engineer inspected the reinforcement",
  "Drawing revision references, file format, a clear but unsigned document, a missing counter-signature, duplicate copies",
  "Items marked N/A on the ITP",
  "Flood tests not done on every wet area, when a sample was tested",
];

export const FULL_NEEDS: { dimension: string; items: string[] }[] = [
  { dimension: "D1 Independent verification", items: [
    "Structural: the engineer's, superintendent's or certifier's own record of checking the element. An architect's approval of structural work is not an engineer's check, unless the firm also practises as engineers.",
    "The engineer's own record must be in the bundle. A tick on a checklist saying the engineer inspected only declares it: that is declared only, however many boxes are ticked.",
    "If the inspection listed defects, something must show they were closed: photos, an email or a re-inspection.",
    "Waterproofing: an independent inspection, or the licensed or approved applicator's certificate or sign-off.",
    "Licensed services: the compliance certificate, or the licensed contractor's signed ITP.",
    "All other standard work: the site manager's or superintendent's inspection recorded in the ITP.",
  ] },
  { dimension: "D2 Testing", items: [
    "Structural concrete: compressive strength results. Dockets alone are partial.",
    "An older ITP that covers the pre-pour stage only has no concrete to test: testing is not applicable.",
    "Waterproofing: a flood test in any form, and a ticked test item plus a photo is enough. A sample of areas is enough.",
    "Piling and earthworks: concrete results, and any integrity or compaction tests the job specifies.",
    "Services: the relevant pressure, insulation resistance or commissioning test.",
  ] },
  { dimension: "D3 ITP record", items: [
    "The builder's own ITP is completed and closed, with hold points addressed.",
    "A subcontractor's ITP is not required. A closed one helps, a missing one never costs points.",
  ] },
  { dimension: "D4 Material traceability", items: [
    "Structural: concrete dockets or a test report identifying the concrete, and reinforcement dockets or schedules. An engineer's inspection of the reinforcement is enough on its own.",
    "Other work: delivery dockets, product or batch records, or the ITP recording the materials used.",
  ] },
  { dimension: "D5 Photos", items: [
    "Dated site photos that reasonably show the work before it was covered.",
    "Photos taken only afterwards are a minor gap when an inspection record from before exists.",
  ] },
];

export const EXAMPLES: { when: string; then: string }[] = [
  { when: "A slab pour with the engineer's inspection and defects closed, strength results, the ITP completed and pre-pour photos", then: "Every dimension full: about 100, even with no mill certificates, subcontractor ITP or truck dockets" },
  { when: "The same pour where a checklist ticks 'engineer inspected' but the engineer's own record is not attached", then: "D1 declared only: about 82, Minor gaps" },
  { when: "The same pour with no sign of any engineer inspection", then: "D1 missing: about 65, Significant gaps" },
  { when: "A tiling ITP completed by the site manager, with photos", then: "About 100. Testing and traceability usually do not apply" },
  { when: "Waterproofing with an applicator's certificate and a ticked flood test with a photo", then: "Full" },
  { when: "Waterproofing with an independent inspector's thickness reports but no flood test", then: "D2 minor gap: about 95" },
  { when: "Waterproofing with only the ITP ticked, no inspector and no test record", then: `D2 declared only: capped at ${CRITICAL_CAP} or lower` },
];

/** The whole scoring guide as a document. */
export function scoringGuideDoc(): GuideDoc {
  return {
    title: "ITP scoring guide",
    lead: "How Signal scores a completed ITP package. The question behind every review: would this evidence stand up if the work were ever challenged?",
    footer: `ITP scoring guide ${FRAMEWORK_VERSION}`,
    blocks: [
      { kind: "heading", text: "What is being judged" },
      { kind: "text", text: "The evidence, not the workmanship. A review reads the closed ITP and everything attached to it, and asks whether the package would hold up in a defect claim, a dispute or an audit. A package that clearly would hold up gets full marks. Imperfections that would not matter in a dispute do not cost points." },
      { kind: "text", text: "All formats count the same when the content is clear: a signed PDF, an unsigned PDF, an email, a photo of a document or a screenshot. Evidence attached anywhere in the ITP can satisfy any dimension, and one document can satisfy several." },

      { kind: "heading", text: "Step 1. The tier" },
      { kind: "text", text: "Each ITP is placed in a tier by the nature of the work, not by its number. The tier sets how much each dimension is worth." },
      { kind: "table", head: ["Tier", "Work"], widths: [24, 76], rows: TIERS.map((t) => [`${t.tier}: ${t.name}`, t.work]) },

      { kind: "heading", text: "Step 2. Five dimensions" },
      { kind: "text", text: "Points available in each dimension, by tier. They add to 100." },
      { kind: "table", head: ["Dimension", "What it covers", "T1", "T2", "T3"], widths: [27, 49, 8, 8, 8], rows: DIMENSION_ROWS.map((d) => [`${d.code} ${d.name}`, d.covers, String(d.t1), String(d.t2), String(d.t3)]) },

      { kind: "heading", text: "Step 3. A state for each dimension" },
      { kind: "text", text: "Claude reads the package and gives each dimension one state, with its reason. The system then does the arithmetic, so a score always matches its own breakdown." },
      { kind: "table", head: ["State", "Points earned", "Meaning"], widths: [20, 16, 64], rows: STATE_ROWS.map((s) => [s.label, s.share, s.meaning]) },
      { kind: "text", text: "Score = points earned, divided by points available in the dimensions that apply, out of 100." },

      { kind: "heading", text: "What full needs" },
      ...FULL_NEEDS.flatMap((f): GuideBlock[] => [{ kind: "subheading", text: f.dimension }, { kind: "list", items: f.items }]),

      { kind: "heading", text: "Never a deduction" },
      { kind: "text", text: "These are raised as tidy-up actions only. They never lower a dimension." },
      { kind: "list", items: NEVER_DEDUCTED },

      { kind: "heading", text: "Bands" },
      { kind: "table", head: ["Score", "Band", "Meaning"], widths: [14, 24, 62], rows: BANDS.map((b) => [b.range, b.label, b.meaning]) },
      { kind: "text", text: CAP_RULE },

      { kind: "heading", text: "Worked examples" },
      { kind: "outcomes", rows: EXAMPLES },

      { kind: "heading", text: "Commercial confidence" },
      { kind: "text", text: "A second judgement, High, Medium or Low, given beside the score and never changing it. It answers one question: if this package were audited tomorrow, would the evidence hold up? High means independent verification is present with supporting evidence and no red flags. Low means verification is missing, or the evidence conflicts." },

      { kind: "heading", text: "Discipline guides" },
      { kind: "text", text: "A guide for the trade is added to each review when the ITP name matches one: concrete, piling, waterproofing, services and so on. Each lists what strong evidence looks like and how the common situations score. Where a guide and this document differ, this document wins." },
    ],
  };
}

/**
 * A discipline guide's text as a document. Reads the layout the guides are
 * written in: "## " title, "Applies to:", "### " headings, "- " bullets, and
 * " → " between a situation and how it scores.
 */
export function disciplineGuideDoc(guide: DisciplineGuide): GuideDoc {
  const blocks: GuideBlock[] = [];
  let lead = "";
  let tier = "";
  // State names are written for Claude with underscores; people read them without.
  const plain = (t: string) => t.replace(/\b(minor|declared|not)_(gap|only|applicable|retrieved)\b/g, "$1 $2");
  let list: string[] = [];
  let outcomes = false;
  const flush = () => {
    if (!list.length) return;
    blocks.push(outcomes ? { kind: "outcomes", rows: list.flatMap(outcomeRows) } : { kind: "list", items: list });
    list = [];
  };
  for (const raw of guide.content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("## ")) { tier = /\(([^)]*Tier[^)]*)\)\s*$/.exec(line)?.[1] ?? ""; continue; }
    if (line.startsWith("Applies to:")) { lead = line; continue; }
    if (line.startsWith("### ")) {
      flush();
      const text = line.slice(4).replace(/\s*\(examples, not a checklist\)$/, "");
      outcomes = /^how this usually scores/i.test(text);
      blocks.push({ kind: "heading", text });
    } else if (line.startsWith("- ")) list.push(plain(line.slice(2)));
    else { flush(); blocks.push({ kind: "text", text: plain(line) }); }
  }
  flush();
  return {
    title: guide.name,
    lead: `${tier ? `${tier}. ` : ""}${lead} The lists under each dimension are examples of strong evidence, not a checklist.`,
    footer: `${guide.name} discipline guide ${FRAMEWORK_VERSION}`,
    blocks,
  };
}

/** "A → x. B → y" is two rows; a line with no arrow is a note across the row. */
function outcomeRows(line: string): { when: string; then: string }[] {
  return line.split(/(?<=\.)\s+(?=[^→.]*→)/).map((part) => {
    const at = part.indexOf("→");
    if (at < 0) return { when: part.trim(), then: "" };
    return { when: part.slice(0, at).trim(), then: part.slice(at + 1).trim().replace(/\.$/, "") };
  });
}
