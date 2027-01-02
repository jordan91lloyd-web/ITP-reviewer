// ─── Claude API client ────────────────────────────────────────────────────
// Handles all communication with the Anthropic API.
// Supports both text (PDFs) and image files (JPG/PNG) in the same bundle.
// The review is always an ITP package review — no user-supplied metadata.

import Anthropic from "@anthropic-ai/sdk";
import { buildSystemPrompt, buildPreamble, buildInstructions, SCORING_FRAMEWORK_VERSION } from "./prompt";
import {
  DIMENSIONS,
  computeScore,
  normalizeState,
  normalizeTier,
  totalFromCategoryScores,
  type ComputedScore,
  type DimensionKey,
  type DimensionState,
  type Tier,
} from "./scoring-engine";
import { getCompanyScoringContent, getDisciplineGuideContent } from "./scoring";
export type { ScoringSource } from "./scoring";
import type {
  ReviewResult,
  ProcessedFile,
  MissingEvidence,
  KeyIssue,
  InspectionHeader,
  ScoreBreakdown,
  CategoryScore,
  ScoreBand,
  CommercialConfidence,
} from "./types";

// The review model. ITP_REVIEW_MODEL in Vercel switches it without a deploy
// (set it to "claude-sonnet-4-6" to go back to the model used before Jan 2027).
const MODEL = process.env.ITP_REVIEW_MODEL?.trim() || "claude-sonnet-5-6";
// Sonnet 5 and later always think before answering, and that thinking counts
// toward max_tokens. How hard they think is set by effort: their own default is
// "medium", stated here so a change of default at Anthropic never moves scores.
// Sonnet 4.6 runs as it always has: no thinking, no effort setting.
const THINKS = !MODEL.startsWith("claude-sonnet-4");
const EFFORT = (process.env.ITP_REVIEW_EFFORT?.trim() || "medium") as "low" | "medium" | "high";
// 4096 was too low for multi-file bundles: document_observations grows with
// file count and was truncating the JSON mid-object. 16 000 covers the written
// review for bundles of up to ~20 files; a thinking model gets the same again
// for its reasoning so the review itself is never cut short.
const MAX_TOKENS = THINKS ? 32000 : 16000;

/**
 * Sends the document bundle to Claude and returns a structured ReviewResult.
 * Claude extracts the project/ITP metadata automatically from the documents.
 *
 * company_id: used to fetch the company-specific scoring guidelines from
 * Supabase Storage (or fall back to local file / hardcoded). Pass the
 * FLEEK_COMPANY_ID for manual reviews; pass the Procore company_id (as string)
 * for Procore imports. Defaults to "default" if not provided.
 *
 * itp_name: optional ITP name/title used to select a discipline-specific guide.
 * When provided, the matching guide is appended to the scoring guidelines so
 * Claude receives targeted evidence requirements for that discipline.
 */
export async function runBundleReview(
  filesRaw: ProcessedFile[],
  company_id: string = "default",
  itp_name?: string,
  notRetrievedImages = 0,
): Promise<ReviewResult & { scoring_source: string; scoring_version_id: string | null; scoring_version_label: string }> {
  console.log(`[claude] ── runBundleReview called ── files=${filesRaw.length} company_id="${company_id}"${itp_name ? ` itp_name="${itp_name}"` : ""}${notRetrievedImages > 0 ? ` notRetrievedImages=${notRetrievedImages}` : ""}`);

  // ── Pre-flight: strip any images that exceed Claude's 5 MB per-image limit.
  // base64.length * 0.75 ≈ raw bytes (base64 encodes 3 bytes as 4 chars).
  // This guard runs before any content block is built, so the 400 error is
  // impossible even if the download-stage check was bypassed.
  const MAX_IMAGE_RAW = 5 * 1024 * 1024; // 5 MB
  const files = filesRaw.filter(f => {
    if (f.kind !== "image") return true;
    const rawBytes = Math.floor(f.base64.length * 0.75);
    if (rawBytes > MAX_IMAGE_RAW) {
      console.warn(
        `[claude] Pre-flight: dropping "${f.filename}" — ` +
        `${(rawBytes / 1024 / 1024).toFixed(1)} MB exceeds 5 MB image limit`
      );
      return false;
    }
    return true;
  });

  // ── Fetch company-specific scoring content ───────────────────────────────
  const { content: scoringContent, source: scoringSource, version_id: scoringVersionId, version_label: scoringVersionLabel } =
    await getCompanyScoringContent(company_id);
  console.log(`[claude] Scoring source for company "${company_id}": ${scoringSource} (${scoringVersionLabel})`);

  // ── Supplementary guidance: company guide + discipline guide ─────────────
  // Framework v2 is always in the system prompt; these are added after it as
  // context/examples. The hardcoded fallback is the old v1 framework text, so
  // it is NOT added (v2 replaces it).
  //
  // Prompt caching: the system prompt (framework + company guide) is identical
  // for every review in the company, so it is one cached block. The discipline
  // guide varies by ITP type, so it follows as a second block (cached per
  // discipline). Documents vary every time and come after, in the user turn.
  const disciplineGuide = itp_name ? getDisciplineGuideContent(itp_name) : null;
  const companyGuidance = scoringSource !== "hardcoded" ? scoringContent : "";
  if (disciplineGuide) {
    console.log(`[claude] Discipline guide injected: "${disciplineGuide.disciplineName}"`);
  }
  const systemBlocks: Anthropic.TextBlockParam[] = [
    { type: "text", text: buildSystemPrompt(companyGuidance), cache_control: { type: "ephemeral" } },
    ...(disciplineGuide
      ? [{
          type: "text" as const,
          text:
            "DISCIPLINE NOTES (supplementary — what strong evidence can look like for this trade; examples, not checklists. " +
            "The core framework and the NEVER DEDUCT list win wherever these differ.)\n\n" +
            disciplineGuide.content,
          cache_control: { type: "ephemeral" as const },
        }]
      : []),
  ];

  const client = new Anthropic();

  const contentBlocks: Anthropic.ContentBlockParam[] = [];

  // Opening context
  contentBlocks.push({
    type: "text",
    text: buildPreamble(
      files.length,
      notRetrievedImages + (filesRaw.length - files.length), // + images dropped by the pre-flight size check
      files.filter((f) => f.kind === "image").length,
    ),
  });

  // One block (or block pair) per file
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const label = `\n\n--- Document ${i + 1} of ${files.length}: ${file.filename} ---`;

    if (file.kind === "text") {
      contentBlocks.push({
        type: "text",
        text: `${label}\n${file.text}\n--- End of document ${i + 1} ---`,
      });
    } else if (file.kind === "image") {
      // Claude's API enforces a hard 5 MB limit per image. base64 is ~33%
      // larger than the raw bytes, so we check raw bytes: 5 MB = 5,242,880.
      const rawBytes = Math.floor(file.base64.length * 0.75);
      if (rawBytes > 5 * 1024 * 1024) {
        const sizeMb = (rawBytes / 1024 / 1024).toFixed(1);
        console.warn(`[claude] Dropping "${file.filename}" — image too large for API (${sizeMb} MB > 5 MB)`);
        contentBlocks.push({
          type: "text",
          text: `${label}\n[Image skipped — file is ${sizeMb} MB which exceeds the 5 MB per-image API limit. File existence is noted but visual content cannot be analysed.]\n--- End of document ${i + 1} ---`,
        });
      } else {
        contentBlocks.push({ type: "text", text: `${label}\n[Image file — see below]` });
        contentBlocks.push({
          type: "image",
          source: { type: "base64", media_type: file.mediaType, data: file.base64 },
        });
        contentBlocks.push({ type: "text", text: `--- End of document ${i + 1} ---` });
      }
    } else {
      // PDF — passed natively so Claude reads typed text AND sees embedded
      // photos, signatures, stamps, and any scanned content on each page.
      contentBlocks.push({ type: "text", text: `${label}\n[PDF document — see attached]` });
      contentBlocks.push({
        type: "document",
        source: { type: "base64", media_type: "application/pdf", data: file.base64 },
      });
      contentBlocks.push({ type: "text", text: `--- End of document ${i + 1} ---` });
    }
  }

  // Closing instructions (passes file count so prompt can require one observation per file)
  contentBlocks.push({ type: "text", text: buildInstructions(files.length) });
  console.log(`[claude] Content blocks built: ${contentBlocks.length} blocks for ${files.length} file(s)`);

  console.log(`[claude] Bundle: ${files.length} file(s) | model=${MODEL}${THINKS ? ` | effort=${EFFORT}` : ""} | max_tokens=${MAX_TOKENS}`);

  let rawResponse: string;
  let stopReason: string | null = null;

  // One question to Claude, one answer. Called a second time only when the
  // first answer is not valid JSON (see below).
  const askOnce = async (): Promise<void> => {
  try {
    // Streamed and gathered into one message: a long review is then never cut
    // off by an idle connection, and the result is the same object as before.
    const message = await client.messages
      .stream({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        ...(THINKS ? { output_config: { effort: EFFORT } } : {}),
        system: systemBlocks,
        messages: [
          { role: "user", content: contentBlocks },
        ],
      })
      .finalMessage();

    stopReason = message.stop_reason;
    const u = message.usage;
    console.log(
      `[claude] usage: input=${u.input_tokens} cache_read=${u.cache_read_input_tokens ?? 0} ` +
      `cache_write=${u.cache_creation_input_tokens ?? 0} output=${u.output_tokens}`,
    );
    if (stopReason === "refusal") {
      throw new Error("Claude declined to review this package (safety refusal). Try again, or review it manually.");
    }
    // Newer models can return thinking/other blocks before the text — take the text.
    const textBlocks = message.content.filter((b): b is Anthropic.TextBlock => b.type === "text");
    if (!textBlocks.length) {
      throw new Error("Unexpected response format from Claude (no text in the response).");
    }
    rawResponse = textBlocks.map((b) => b.text).join("");

    // Always log these — essential for diagnosing truncation vs malformed JSON
    console.log(`[claude] stop_reason=${stopReason} | response_length=${rawResponse.length} chars | max_tokens=${MAX_TOKENS}`);
    console.log(`[claude] Response first 500 chars:\n${rawResponse.slice(0, 500)}`);
    console.log(`[claude] Response last 500 chars:\n${rawResponse.slice(-500)}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Claude API error: ${msg}`);
  }
  };
  await askOnce();

  // Detect output truncation — checked OUTSIDE the API try/catch so it throws
  // cleanly rather than being re-wrapped as "Claude API error: ...".
  // When stop_reason is "max_tokens" the JSON is always incomplete and will
  // fail to parse — surface a clear message instead of a confusing JSON error.
  if (stopReason === "max_tokens") {
    console.error(
      `[claude] ⚠ Response TRUNCATED at ${rawResponse!.length} chars (hit max_tokens=${MAX_TOKENS}). ` +
      `Files in bundle: ${files.length}. Increase MAX_TOKENS or reduce prompt complexity.`
    );
    throw new Error(
      `The review response was truncated (${files.length} files produced output that exceeded the token limit). ` +
      `Try uploading fewer files, or remove some images from the bundle.`
    );
  }

  let parsed: unknown;
  try {
    try {
      parsed = extractJson(rawResponse!);
    } catch (firstErr: unknown) {
      // An answer that is not valid JSON (usually one stray quote mark) is a
      // slip in the writing, not a problem with the files. Ask once more with
      // the same bundle before giving up: the caller's fallback is to drop
      // every photo, which can lose real evidence such as a photographed email.
      console.warn(`[claude] Answer was not valid JSON (${describeJsonError(rawResponse!)}). Asking once more with the same bundle.`);
      await askOnce();
      if (stopReason === "max_tokens") throw firstErr;
      parsed = extractJson(rawResponse!);
    }
  } catch (parseErr: unknown) {
    const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
    console.error(`[claude] ── JSON parse failure ─────────────────────────────────`);
    console.error(`[claude] Parse error: ${parseMsg}`);
    console.error(`[claude] Files in bundle: ${files.length} | stop_reason: ${stopReason} | max_tokens: ${MAX_TOKENS}`);
    console.error(`[claude] Response length: ${rawResponse!.length} chars`);
    console.error(`[claude] First 500 chars:\n${rawResponse!.slice(0, 500)}`);
    console.error(`[claude] Last 500 chars:\n${rawResponse!.slice(-500)}`);
    console.error("[claude] ──────────────────────────────────────────────────────");
    throw new Error(
      `Claude returned a response that could not be parsed as JSON (${parseMsg}). ` +
      `stop_reason=${stopReason}, response_length=${rawResponse!.length} chars, files=${files.length}. ` +
      `Check server logs for the raw response. Try running the review again.`
    );
  }

  const validated = validateResult(normalizeEnums(parsed));
  if (validated.model_reported_total != null && Math.abs(validated.model_reported_total - validated.total_score) > 2) {
    console.log(`[claude] Model-reported total ${validated.model_reported_total} differs from computed ${validated.total_score} — using computed.`);
  }
  return {
    ...validated,
    scoring_framework:     SCORING_FRAMEWORK_VERSION,
    model:                 MODEL,
    scoring_source:        scoringSource,
    scoring_version_id:    scoringVersionId,
    scoring_version_label: scoringVersionLabel,
    discipline_guide_used: disciplineGuide?.disciplineName ?? null,
  };
}

/**
 * Robustly extracts a JSON object from a string that may contain:
 *  - Markdown code fences (```json … ``` or ``` … ```)
 *  - Leading or trailing prose text
 *
 * Strategy:
 *  1. Try parsing the string as-is.
 *  2. Extract content from the innermost ```json … ``` or ``` … ``` fence.
 *  3. Slice from the first "{" to the last "}" and parse that.
 *
 * Throws if no valid JSON object can be extracted.
 */
/** Where and why JSON.parse gave up, with the text either side, for the logs. */
function describeJsonError(raw: string): string {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  const slice = start !== -1 && end > start ? raw.slice(start, end + 1) : raw;
  try {
    JSON.parse(slice);
    return "no error found on a second look";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const at = Number(/position (\d+)/.exec(msg)?.[1]);
    if (!Number.isFinite(at)) return msg;
    return `${msg} | near: ${JSON.stringify(slice.slice(Math.max(0, at - 80), at + 40))}`;
  }
}

function extractJson(raw: string): unknown {
  // 1. Direct parse (fast path — works when prefill forces clean JSON)
  try {
    return JSON.parse(raw);
  } catch {
    // fall through
  }

  // 2. Strip markdown code fences anywhere in the string
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // fall through
    }
  }

  // 3. Find outermost { … } and parse that slice
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(raw.slice(start, end + 1));
    } catch {
      // fall through
    }
  }

  throw new Error("No valid JSON object found in Claude response.");
}

/**
 * Normalizes enum-like fields in Claude's parsed response before strict
 * validation runs. Claude occasionally capitalises values, uses underscores,
 * or picks synonyms — this maps common variations to the canonical values so
 * the validator never rejects an otherwise correct response.
 */
function normalizeEnums(parsed: unknown): unknown {
  if (typeof parsed !== "object" || parsed === null) return parsed;
  const r = parsed as Record<string, unknown>;
  const isDev = process.env.NODE_ENV === "development";

  // ── package_assessment ────────────────────────────────────────────────────
  if (typeof r.package_assessment === "string") {
    const raw = r.package_assessment;
    const norm = normalizePackageAssessment(raw);
    if (isDev && norm !== raw) {
      console.log(`[claude] normalise package_assessment: "${raw}" → "${norm}"`);
    }
    r.package_assessment = norm;
  }

  // ── confidence ────────────────────────────────────────────────────────────
  if (typeof r.confidence === "string") {
    const raw = r.confidence;
    const norm = normalizeConfidence(raw);
    if (isDev && norm !== raw) {
      console.log(`[claude] normalise confidence: "${raw}" → "${norm}"`);
    }
    r.confidence = norm;
  }

  // ── score_band ────────────────────────────────────────────────────────────
  if (typeof r.score_band === "string") {
    const raw = r.score_band;
    const norm = normalizeScoreBand(raw);
    if (isDev && norm !== raw) {
      console.log(`[claude] normalise score_band: "${raw}" → "${norm}"`);
    }
    r.score_band = norm;
  }

  // ── inspection_header.extraction_confidence ───────────────────────────────
  if (typeof r.inspection_header === "object" && r.inspection_header !== null) {
    const h = r.inspection_header as Record<string, unknown>;
    if (typeof h.extraction_confidence === "string") {
      h.extraction_confidence = normalizeConfidence(h.extraction_confidence);
    }
  }

  // ── commercial_confidence.rating ──────────────────────────────────────────
  if (typeof r.commercial_confidence === "object" && r.commercial_confidence !== null) {
    const cc = r.commercial_confidence as Record<string, unknown>;
    if (typeof cc.rating === "string") {
      const raw = cc.rating;
      const norm = normalizeConfidence(raw);
      if (isDev && norm !== raw) {
        console.log(`[claude] normalise commercial_confidence.rating: "${raw}" → "${norm}"`);
      }
      cc.rating = norm;
    }
  }

  return r;
}

function normalizePackageAssessment(v: string): string {
  const s = v.toLowerCase().trim().replace(/ /g, "_");
  if (s === "compliant") return "compliant";
  if (s === "minor_gaps" || s === "minor gaps") return "minor_gaps";
  if (s === "significant_gaps" || s === "significant gaps") return "significant_gaps";
  if (s === "critical_risk" || s === "critical risk" || s === "critical") return "critical_risk";
  // Unknown — return as-is and let the validator report it
  return v;
}

function normalizeConfidence(v: string): string {
  const s = v.toLowerCase().trim();
  if (s === "high") return "high";
  if (s === "medium" || s === "moderate" || s === "med") return "medium";
  if (s === "low") return "low";
  return v;
}

function normalizeScoreBand(v: string): string {
  const s = v.toLowerCase().trim().replace(/ /g, "_");
  if (s === "compliant") return "compliant";
  if (s === "minor_gaps" || s === "minor gaps") return "minor_gaps";
  if (s === "significant_gaps" || s === "significant gaps") return "significant_gaps";
  if (s === "critical_risk" || s === "critical risk" || s === "critical") return "critical_risk";
  return v;
}

function validateResult(raw: unknown): ReviewResult {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Claude returned an unexpected result format (not a JSON object).");
  }

  const r = raw as Record<string, unknown>;
  const isStr = (v: unknown): v is string => typeof v === "string";
  const isNum = (v: unknown): v is number => typeof v === "number";
  const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
  const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

  function need<T>(key: string, check: (v: unknown) => v is T, label: string): T {
    if (!check(r[key])) throw new Error(`Response field "${key}" is missing or invalid (expected: ${label}).`);
    return r[key] as T;
  }

  // ── inspection_header ─────────────────────────────────────────────────────
  if (typeof r.inspection_header !== "object" || r.inspection_header === null) {
    throw new Error('Response is missing "inspection_header".');
  }
  const h = r.inspection_header as Record<string, unknown>;
  const validConf = ["high", "medium", "low"] as const;
  if (!isStrOrNull(h.project_name)) throw new Error("inspection_header.project_name must be string or null.");
  if (!isStrOrNull(h.project_number)) throw new Error("inspection_header.project_number must be string or null.");
  if (!isStrOrNull(h.itp_number)) throw new Error("inspection_header.itp_number must be string or null.");
  if (!isStrOrNull(h.itp_name)) throw new Error("inspection_header.itp_name must be string or null.");
  if (!isStrOrNull(h.inspection_reference)) throw new Error("inspection_header.inspection_reference must be string or null.");
  if (!isStrOrNull(h.closed_by)) throw new Error("inspection_header.closed_by must be string or null.");
  if (h.inspection_number_of_type !== null && typeof h.inspection_number_of_type !== "number") {
    throw new Error("inspection_header.inspection_number_of_type must be a number or null.");
  }
  const validTiers = ["Tier 1", "Tier 2", "Tier 3"] as const;
  const tier = validTiers.includes(h.tier as typeof validTiers[number])
    ? (h.tier as InspectionHeader["tier"])
    : null;
  const tier_subgroup = isStrOrNull(h.tier_subgroup) ? (h.tier_subgroup as string | null) : null;
  if (!validConf.includes(h.extraction_confidence as typeof validConf[number])) {
    throw new Error("inspection_header.extraction_confidence must be high | medium | low.");
  }
  const inspection_header: InspectionHeader = {
    project_name: h.project_name as string | null,
    project_number: h.project_number as string | null,
    itp_number: h.itp_number as string | null,
    itp_name: h.itp_name as string | null,
    inspection_reference: h.inspection_reference as string | null,
    closed_by: h.closed_by as string | null,
    inspection_number_of_type: h.inspection_number_of_type as number | null,
    tier,
    tier_subgroup,
    extraction_confidence: h.extraction_confidence as InspectionHeader["extraction_confidence"],
  };

  // ── Core fields ───────────────────────────────────────────────────────────
  // total_score / band / points are COMPUTED below from the dimension states
  // (framework v2). Claude no longer does the arithmetic.
  const confidence: "high" | "medium" | "low" =
    r.confidence === "high" || r.confidence === "medium" || r.confidence === "low" ? r.confidence : "medium";
  const executive_summary = need("executive_summary", isStr, "string");
  const next_actions = need("next_actions", isStrArr, "string[]");

  // ── score_breakdown ───────────────────────────────────────────────────────
  if (typeof r.score_breakdown !== "object" || r.score_breakdown === null) {
    throw new Error('Response is missing "score_breakdown".');
  }
  const sb = r.score_breakdown as Record<string, unknown>;

  if (!isStrArr(sb.excluded_as_not_applicable)) throw new Error("score_breakdown.excluded_as_not_applicable must be a string[].");
  if (!isStr(sb.scoring_explanation)) throw new Error("score_breakdown.scoring_explanation must be a string.");
  if (!isStrArr(sb.strong_contributors)) throw new Error("score_breakdown.strong_contributors must be a string[].");
  if (!isStrArr(sb.score_reductions)) throw new Error("score_breakdown.score_reductions must be a string[].");
  if (!isStrArr(sb.genuinely_missing)) throw new Error("score_breakdown.genuinely_missing must be a string[].");

  // ── Dimension states → computed score (framework v2) ──────────────────────
  let computed: ComputedScore | (ReturnType<typeof totalFromCategoryScores> & { category_scores: Record<DimensionKey, CategoryScore>; tier: Tier | null });
  let dimension_assessment: Record<string, { state: string; reason: string }> | undefined;
  const da = (r.dimension_assessment ?? null) as Record<string, unknown> | null;
  if (da && typeof da === "object") {
    const states = {} as Record<DimensionKey, DimensionState>;
    dimension_assessment = {};
    for (const d of DIMENSIONS) {
      const entry = (da[d] ?? {}) as Record<string, unknown>;
      const state = normalizeState(entry.state);
      if (!state) throw new Error(`dimension_assessment.${d}.state is missing or invalid (got ${JSON.stringify(entry.state)}).`);
      states[d] = state;
      dimension_assessment[d] = { state, reason: isStr(entry.reason) ? entry.reason : "" };
    }
    computed = computeScore(normalizeTier(h.tier), states);
  } else if (typeof sb.category_scores === "object" && sb.category_scores !== null) {
    // Older response shape (points per dimension) — keep it but recompute the
    // total in code so it always matches its own breakdown.
    const cs = sb.category_scores as Record<string, Record<string, unknown>>;
    const category_scores = {} as Record<DimensionKey, CategoryScore>;
    for (const d of DIMENSIONS) {
      const c = cs[d] ?? {};
      category_scores[d] = { applicable_points: isNum(c.applicable_points) ? c.applicable_points : 0, achieved_points: isNum(c.achieved_points) ? c.achieved_points : 0 };
    }
    computed = { ...totalFromCategoryScores(category_scores), category_scores, tier: normalizeTier(h.tier) };
  } else {
    throw new Error('Response is missing "dimension_assessment".');
  }
  const model_reported_total = isNum(r.total_score) ? r.total_score : null;

  const score_breakdown: ScoreBreakdown = {
    excluded_as_not_applicable: sb.excluded_as_not_applicable as string[],
    category_scores: computed.category_scores,
    scoring_explanation: sb.scoring_explanation as string,
    strong_contributors: sb.strong_contributors as string[],
    score_reductions: sb.score_reductions as string[],
    genuinely_missing: sb.genuinely_missing as string[],
  };

  // ── missing_evidence ──────────────────────────────────────────────────────
  if (!Array.isArray(r.missing_evidence)) throw new Error('Response is missing "missing_evidence" array.');
  const validStatuses = ["Missing", "Substantially complete", "Unclear"] as const;
  const missing_evidence: MissingEvidence[] = r.missing_evidence.map((item: unknown, i: number) => {
    if (typeof item !== "object" || item === null) throw new Error(`missing_evidence[${i}] is not an object.`);
    const m = item as Record<string, unknown>;
    if (!isNum(m.item)) throw new Error(`missing_evidence[${i}].item must be a number.`);
    if (!isStr(m.evidence_type)) throw new Error(`missing_evidence[${i}].evidence_type must be a string.`);
    if (!isStr(m.reason)) throw new Error(`missing_evidence[${i}].reason must be a string.`);
    if (!validStatuses.includes(m.status as typeof validStatuses[number])) {
      throw new Error(`missing_evidence[${i}].status must be: ${validStatuses.join(" | ")}.`);
    }
    return { item: m.item, evidence_type: m.evidence_type, reason: m.reason, status: m.status as MissingEvidence["status"] };
  });

  // ── key_issues ────────────────────────────────────────────────────────────
  if (!Array.isArray(r.key_issues)) throw new Error('Response is missing "key_issues" array.');
  const key_issues: KeyIssue[] = r.key_issues.map((item: unknown, i: number) => {
    if (typeof item !== "object" || item === null) throw new Error(`key_issues[${i}] is not an object.`);
    const k = item as Record<string, unknown>;
    if (!isNum(k.item)) throw new Error(`key_issues[${i}].item must be a number.`);
    if (!isStr(k.title)) throw new Error(`key_issues[${i}].title must be a string.`);
    if (!isStr(k.explanation)) throw new Error(`key_issues[${i}].explanation must be a string.`);
    return { item: k.item, title: k.title, explanation: k.explanation };
  });

  // ── document_observations ─────────────────────────────────────────────────
  if (!Array.isArray(r.document_observations)) throw new Error('Response is missing "document_observations" array.');
  const document_observations = r.document_observations.map((item: unknown, i: number) => {
    if (typeof item !== "object" || item === null) throw new Error(`document_observations[${i}] is not an object.`);
    const obs = item as Record<string, unknown>;
    if (!isStr(obs.filename) || !isStr(obs.observation)) {
      throw new Error(`document_observations[${i}] must have string "filename" and "observation".`);
    }
    return { filename: obs.filename, observation: obs.observation };
  });

  // ── commercial_confidence ─────────────────────────────────────────────────
  // Validate if present; fall back gracefully if Claude omitted it.
  const validCcRatings = ["high", "medium", "low"] as const;
  let commercial_confidence: CommercialConfidence;
  if (typeof r.commercial_confidence === "object" && r.commercial_confidence !== null) {
    const cc = r.commercial_confidence as Record<string, unknown>;
    const rating = validCcRatings.includes(cc.rating as typeof validCcRatings[number])
      ? (cc.rating as CommercialConfidence["rating"])
      : "medium";
    const reason = isStr(cc.reason) ? cc.reason : "Commercial confidence not returned.";
    commercial_confidence = { rating, reason };
  } else {
    commercial_confidence = { rating: "medium", reason: "Commercial confidence not returned." };
  }

  return {
    inspection_header: { ...inspection_header, tier: inspection_header.tier ?? computed.tier },
    total_score: computed.total_score,
    score_band: computed.score_band,
    confidence,
    package_assessment: computed.score_band,
    executive_summary,
    applicable_points: computed.applicable_points,
    achieved_points: computed.achieved_points,
    score_breakdown,
    ...(dimension_assessment ? { dimension_assessment } : {}),
    ...("capped_reason" in computed && computed.capped_reason ? { score_cap_note: computed.capped_reason } : {}),
    model_reported_total,
    missing_evidence,
    key_issues,
    next_actions,
    document_observations,
    commercial_confidence,
  };
}
