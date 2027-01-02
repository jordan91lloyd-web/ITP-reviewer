// ─── Holdpoint ITP review tools ──────────────────────────────────────────────
//   get_itp_review_status — closed ITPs per project vs Holdpoint reviews:
//                           not reviewed / changed since review / scores
//   get_itp_review        — one ITP's latest Holdpoint review (scores, gaps,
//                           issues, next actions, override)
// Read-only. Reviews themselves are run from the Holdpoint app.

import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import type { ProcoreInspection } from "@/lib/procore";
import type { ReviewResult } from "@/lib/types";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { capList } from "../core/result";
import { errorMessage, mapLimit, resolveProjects } from "./shared";
import { SCORING_FRAMEWORK_VERSION } from "@/lib/prompt";
import { checkPermission } from "@/lib/permissions";
import { ProcoreApiError } from "../core/errors";

/**
 * Reviews are Holdpoint's own records, read with the service key, so each call
 * is checked against the caller's Holdpoint permission for ITP Reviews. The
 * caller is whoever Procore says the connector's token belongs to. Fails closed.
 */
async function requireItpReviews(ctx: ToolContext): Promise<void> {
  const procore = await ctx.procore();
  const me = await procore.get<{ login?: string }>("/rest/v1.0/me");
  const email = (me?.login ?? "").toLowerCase().trim();
  if (!email) throw new ToolError("Could not confirm who this connector is signed in as in Procore.", "Run whoami, and sign in to Holdpoint again if it fails.");
  if (!(await checkPermission(String(ctx.companyId), email, "itp_reviews", "view"))) {
    throw new ToolError(`${email} does not have view access to ITP Reviews in Holdpoint.`, "A Holdpoint admin can grant it on the Permissions page (module: ITP Reviews).");
  }
}

interface ReviewRow {
  id: string;
  procore_project_id: number;
  procore_inspection_id: number;
  inspection_title: string;
  reviewed_at: string;
  score: number;
  score_band: string;
  procore_updated_at: string | null;
  /** review_data.scoring_framework ("v2.0", "v2.1"); null for v1 reviews. */
  framework: string | null;
}

function supabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

/** Latest review per inspection for these projects (pages past the 1000-row cap). */
async function latestReviews(companyId: number, projectIds: number[]) {
  const db = supabase();
  const rows: ReviewRow[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await db
      .from("review_records")
      .select("id, procore_project_id, procore_inspection_id, inspection_title, reviewed_at, score, score_band, procore_updated_at, framework:review_data->>scoring_framework")
      .eq("company_id", String(companyId))
      .in("procore_project_id", projectIds)
      .order("id")
      .range(from, from + 999);
    if (error) throw new ToolError(`Could not read Holdpoint reviews: ${error.message}`);
    rows.push(...((data ?? []) as ReviewRow[]));
    if (!data || data.length < 1000) break;
  }
  const latest = new Map<string, ReviewRow>();
  for (const r of rows) {
    const k = `${r.procore_project_id}:${r.procore_inspection_id}`;
    const cur = latest.get(k);
    if (!cur || r.reviewed_at > cur.reviewed_at) latest.set(k, r);
  }
  return latest;
}

async function latestOverrides(recordIds: string[]) {
  const map = new Map<string, { override_score: number; note: string | null; created_by: string | null; created_at: string }>();
  const db = supabase();
  for (let i = 0; i < recordIds.length; i += 200) {
    const { data, error } = await db
      .from("score_overrides")
      .select("review_record_id, override_score, note, created_by, created_at")
      .in("review_record_id", recordIds.slice(i, i + 200))
      .order("created_at", { ascending: false });
    if (error) break; // overrides are optional extras
    for (const o of data ?? []) if (!map.has(o.review_record_id)) map.set(o.review_record_id, o);
  }
  return map;
}

function isItp(i: ProcoreInspection) {
  return (i.status ?? "").toLowerCase() === "closed" && (i.name ?? "").trim().toLowerCase().startsWith("itp");
}

export const reviewTools = [
  defineReadTool({
    name: "get_itp_review_status",
    title: "ITP review status",
    description:
      "Compares closed ITPs in Procore with Holdpoint's QA reviews, per project: how many are reviewed, not yet reviewed, or changed in Procore since their last review; average score and score bands; and the lowest-scoring ITPs. " +
      "Use it to find what still needs reviewing before an audit, or which ITPs have weak evidence. Reviews are run in the Holdpoint app (itp-reviewer.vercel.app).",
    input: z.object({
      project_ids: z.array(z.number().int()).max(100).optional().describe("Projects to check. Omit for every active project."),
      list: z
        .enum(["needs_review", "lowest_scores", "all", "none"])
        .optional()
        .describe("Which ITPs to list: needs_review (not reviewed or changed — default), lowest_scores, all, or none (summary only)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max ITPs to list (default 50)."),
    }),
    handler: async ({ project_ids, list, limit }, ctx) => {
      await requireItpReviews(ctx);
      const projects = await resolveProjects(ctx, project_ids);
      const procore = await ctx.procore();
      const reviews = await latestReviews(ctx.companyId, projects.map((p) => p.id));
      const overrides = await latestOverrides([...reviews.values()].map((r) => r.id));
      const errors: Array<{ project: string; error: string }> = [];

      type Row = {
        project_id: number; project: string; inspection_id: number; name: string; number: string | number | null; closed_at: string | null;
        status: "reviewed" | "changed_since_review" | "not_reviewed"; score: number | null; band: string | null; override_score: number | null; reviewed_at: string | null;
        framework: string | null;
      };

      const perProject = await mapLimit(projects, 3, async (p) => {
        try {
          const { items } = await procore.getAllPages<ProcoreInspection>(`/rest/v1.0/projects/${p.id}/checklist/lists`, { maxPages: 50 });
          return items.filter(isItp).map((i): Row => {
            const found = reviews.get(`${p.id}:${i.id}`);
            // A review reset in the app is stored as score 0 / band "reset" — treat as not reviewed.
            const r = found && found.score_band !== "reset" ? found : undefined;
            const ov = r ? overrides.get(r.id) : undefined;
            const changed = r && i.updated_at && r.procore_updated_at && Date.parse(i.updated_at) > Date.parse(r.procore_updated_at);
            return {
              project_id: p.id,
              project: p.name,
              inspection_id: i.id,
              name: (i.name ?? "").trim(),
              number: i.number ?? i.position_of_type ?? null,
              closed_at: i.closed_at,
              status: !r ? "not_reviewed" : changed ? "changed_since_review" : "reviewed",
              score: r?.score ?? null,
              band: r?.score_band ?? null,
              override_score: ov?.override_score ?? null,
              reviewed_at: r?.reviewed_at ?? null,
              framework: r ? (r.framework ?? "v1") : null,
            };
          });
        } catch (err) {
          errors.push({ project: p.name, error: errorMessage(err) });
          return [];
        }
      });

      const rows = perProject.flat();
      const effective = (r: Row) => r.override_score ?? r.score;
      const summary = projects
        .map((p) => {
          const mine = rows.filter((r) => r.project_id === p.id);
          const scored = mine.map(effective).filter((s): s is number => s !== null);
          const bands: Record<string, number> = {};
          for (const r of mine) if (r.band) bands[r.band] = (bands[r.band] ?? 0) + 1;
          return {
            project: p.name,
            closed_itps: mine.length,
            reviewed: mine.filter((r) => r.status === "reviewed").length,
            changed_since_review: mine.filter((r) => r.status === "changed_since_review").length,
            not_reviewed: mine.filter((r) => r.status === "not_reviewed").length,
            average_score: scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : null,
            scored_on_older_framework: mine.filter((r) => r.framework && r.framework !== SCORING_FRAMEWORK_VERSION).length,
            bands,
          };
        })
        .filter((s) => s.closed_itps > 0)
        .sort((a, b) => b.not_reviewed + b.changed_since_review - (a.not_reviewed + a.changed_since_review));

      const mode = list ?? "needs_review";
      let listed: Row[] = [];
      if (mode === "needs_review") listed = rows.filter((r) => r.status !== "reviewed").sort((a, b) => (b.closed_at ?? "").localeCompare(a.closed_at ?? ""));
      else if (mode === "lowest_scores") listed = rows.filter((r) => effective(r) !== null).sort((a, b) => effective(a)! - effective(b)!);
      else if (mode === "all") listed = rows;
      const capped = capList(listed, limit);

      return {
        totals: {
          projects: summary.length,
          closed_itps: rows.length,
          reviewed: rows.filter((r) => r.status === "reviewed").length,
          changed_since_review: rows.filter((r) => r.status === "changed_since_review").length,
          not_reviewed: rows.filter((r) => r.status === "not_reviewed").length,
          scored_on_older_framework: rows.filter((r) => r.framework && r.framework !== SCORING_FRAMEWORK_VERSION).length,
        },
        current_framework: SCORING_FRAMEWORK_VERSION,
        by_project: summary,
        ...(mode !== "none" ? { list: mode, returned: capped.returned, truncated: capped.truncated, itps: capped.items } : {}),
        ...(errors.length ? { project_errors: errors } : {}),
      };
    },
  }),

  defineReadTool({
    name: "get_itp_review",
    title: "Get an ITP's Holdpoint review",
    description:
      "Returns the latest Holdpoint QA review of one ITP inspection: score and band (and any admin override), commercial confidence, executive summary, D1–D5 dimension scores, missing evidence, key issues, next actions and action items. " +
      "Also says whether the ITP has changed in Procore since the review and which scoring framework was used (so you know if a re-review is due). " +
      "Use it to explain why an ITP scored as it did or what's needed to close the gaps.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      inspection_id: z.number().int().describe("Procore inspection id (from list_inspections or get_itp_review_status)."),
    }),
    handler: async ({ project_id, inspection_id }, ctx) => {
      // Requires a working Procore session (throws a ToolError otherwise),
      // like every other data tool: a user whose Procore access has gone
      // can't read reviews through the connector.
      const procore = await ctx.procore();
      await requireItpReviews(ctx);
      // The caller must be able to see this ITP in Procore. A refusal or "not
      // found" ends the call before any review is read; any other failure
      // (Procore down, slow) still returns the review, without the comparison.
      let procoreNow: { updated_at: string | null; status: string | null } | null = null;
      try {
        const insp = await procore.get<ProcoreInspection>(`/rest/v1.0/checklist/lists/${inspection_id}`, { query: { project_id } });
        procoreNow = { updated_at: insp.updated_at ?? null, status: (insp.status as string) ?? null };
      } catch (err) {
        if (err instanceof ProcoreApiError && [401, 403, 404].includes(err.status)) {
          throw new ToolError(`ITP ${inspection_id} on project ${project_id} was not found in Procore for this account.`, "Check the ids with list_inspections, and that this account can see the project.");
        }
        procoreNow = null;
      }
      const db = supabase();
      const { data, error } = await db
        .from("review_records")
        .select("id, inspection_title, reviewed_at, score, score_band, review_data, procore_updated_at")
        .eq("company_id", String(ctx.companyId))
        .eq("procore_project_id", project_id)
        .eq("procore_inspection_id", inspection_id)
        .order("reviewed_at", { ascending: false })
        .limit(20);
      if (error) throw new ToolError(`Could not read Holdpoint reviews: ${error.message}`);
      if (!data?.length) {
        throw new ToolError(
          `ITP ${inspection_id} on project ${project_id} has not been reviewed by Holdpoint.`,
          "Run the review from the ITP Reviews tab in Holdpoint (itp-reviewer.vercel.app).",
        );
      }
      const latest = data[0];
      const ov = (await latestOverrides([latest.id])).get(latest.id) ?? null;
      const r = latest.review_data as ReviewResult | null;
      const dims = r?.score_breakdown?.category_scores;

      // Has the ITP changed in Procore since this review? (read above)
      const reviewedVersion = latest.procore_updated_at as string | null;
      const changed =
        procoreNow?.updated_at && reviewedVersion ? Date.parse(procoreNow.updated_at) > Date.parse(reviewedVersion) : null;
      const framework = r?.scoring_framework ?? null;
      const reReview: string[] = [];
      if (changed) reReview.push(`The ITP was updated in Procore (${procoreNow!.updated_at!.slice(0, 10)}) after this review, so the score may be out of date.`);
      if (procoreNow?.status && procoreNow.status.toLowerCase() !== "closed") reReview.push(`The ITP is now "${procoreNow.status}" in Procore, not closed.`);
      if (r && framework !== SCORING_FRAMEWORK_VERSION) {
        reReview.push(`Scored under framework ${framework ?? "v1"}; current is ${SCORING_FRAMEWORK_VERSION}. Re-running the review would score it on the current framework.`);
      }
      return {
        inspection_id,
        title: latest.inspection_title,
        reviewed_at: latest.reviewed_at,
        review_count: data.length,
        previous_scores: data.slice(1, 6).map((d) => ({ reviewed_at: d.reviewed_at, score: d.score })),
        score: latest.score,
        band: latest.score_band,
        override: ov,
        scoring_framework: framework ?? "v1 (before framework v2)",
        procore: procoreNow
          ? { status: procoreNow.status, updated_at: procoreNow.updated_at, changed_since_review: changed }
          : "Could not check the ITP in Procore.",
        ...(reReview.length ? { re_review: reReview } : {}),
        ...(r
          ? {
              commercial_confidence: r.commercial_confidence ?? null,
              executive_summary: r.executive_summary,
              dimensions: dims
                ? Object.fromEntries(
                    Object.entries(dims).map(([k, v]) => [k, `${v.achieved_points}/${v.applicable_points}`]),
                  )
                : null,
              ...(r.dimension_assessment ? { dimension_states: r.dimension_assessment } : {}),
              ...(r.score_cap_note ? { score_cap: r.score_cap_note } : {}),
              not_applicable: r.score_breakdown?.excluded_as_not_applicable ?? [],
              missing_evidence: r.missing_evidence,
              key_issues: r.key_issues,
              next_actions: r.next_actions,
              action_items: r.action_items ?? [],
              scoring_version: r.scoring_version_label ?? null,
            }
          : { note: "This review has no detailed result stored (older review)." }),
      };
    },
  }),
];
