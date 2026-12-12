// ─── Inspection tools ────────────────────────────────────────────────────────
// Procore's API calls inspections "checklist lists".
//   Reads:  list_inspections, get_inspection_detail
//   Writes: create_inspections, set_inspection_descriptions (preview → confirm)

import { z } from "zod";
import type { ProcoreInspection, ProcoreInspectionItem } from "@/lib/procore";
import type { ToolContext } from "../core/context";
import { defineReadTool, defineWriteTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { capList } from "../core/result";
import { fetchProjectLocations, fetchProjectTemplates } from "./templates";

const MAX_ITEMS_IN_DETAIL = 300;
/** Blast-radius limit for inspection writes. */
const MAX_WRITE_PER_CALL = 25;
/** Pause between Procore writes — this account gets rate-limited on bulk work. */
const WRITE_PAUSE_MS = 600;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Shaping ──────────────────────────────────────────────────────────────────

function inspectionNumber(insp: ProcoreInspection): string | number | null {
  return insp.number ?? insp.inspection_number ?? insp.position_of_type ?? null;
}

function summarizeInspection(insp: ProcoreInspection) {
  return {
    id: insp.id,
    name: insp.name,
    status: insp.status,
    number: inspectionNumber(insp),
    description: insp.description ?? null,
    inspection_type: insp.inspection_type?.name ?? null,
    location: insp.location?.name ?? null,
    inspection_date: insp.inspection_date ?? null,
    updated_at: insp.updated_at,
    closed_at: insp.closed_at,
    item_count: insp.item_count ?? insp.item_total ?? insp.items_count ?? null,
  };
}

function shapeItem(item: ProcoreInspectionItem) {
  const response = item.response ?? item.list_item_responses?.[0] ?? null;
  return {
    id: item.id,
    name: item.name ?? null,
    description: item.description ?? null,
    status: item.status ?? null,
    answer: response?.answer ?? null,
    comment: response?.comment ?? null,
    attachment_count: (item.attachments?.length ?? 0) + (response?.attachments?.length ?? 0),
    photo_count: (item.photos?.length ?? 0) + (response?.photos?.length ?? 0),
  };
}

function shapeDetail(insp: ProcoreInspection) {
  let budget = MAX_ITEMS_IN_DETAIL;
  let truncated = false;
  const take = (items: ProcoreInspectionItem[] | null | undefined) => {
    const list = items ?? [];
    if (list.length > budget) truncated = true;
    const slice = list.slice(0, budget).map(shapeItem);
    budget -= slice.length;
    return slice;
  };
  const sections = insp.sections
    ? insp.sections.map((s) => ({ id: s.id, name: s.name, position: s.position, items: take(s.items) }))
    : null;
  const inspectors = insp.inspectors ?? (insp.inspector ? [insp.inspector] : []);
  return {
    id: insp.id,
    name: insp.name,
    status: insp.status,
    number: inspectionNumber(insp),
    description: insp.description,
    inspection_type: insp.inspection_type?.name ?? null,
    trade: insp.trade?.name ?? null,
    location: insp.location?.name ?? null,
    inspectors: inspectors.map((i) => i.name),
    responsible_contractor: insp.responsible_contractor?.name ?? null,
    inspection_date: insp.inspection_date ?? null,
    due_at: insp.due_at ?? insp.due_date ?? null,
    created_at: insp.created_at,
    updated_at: insp.updated_at,
    closed_at: insp.closed_at,
    counts: {
      total: insp.item_count ?? insp.item_total ?? insp.items_count ?? null,
      conforming: insp.conforming_item_count ?? insp.conforming_count ?? null,
      deficient: insp.deficient_item_count ?? insp.deficient_count ?? null,
      na: insp.na_item_count ?? insp.not_applicable_count ?? null,
      not_inspected: insp.not_inspected_item_count ?? null,
    },
    sections,
    items: sections ? null : take(insp.items),
    items_truncated: truncated,
    ...(truncated ? { items_truncated_note: `Item list capped at ${MAX_ITEMS_IN_DETAIL}.` } : {}),
  };
}

// ── Procore calls (endpoint shapes confirmed in src/lib/procore.ts) ───────────

async function fetchInspections(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  // Deliberately no filters[status] — Procore sometimes returns 0 rows with it.
  const { items } = await procore.getAllPages<ProcoreInspection>(`/rest/v1.0/projects/${projectId}/checklist/lists`, {
    maxPages: 50,
  });
  return items;
}

async function fetchInspectionDetail(ctx: ToolContext, projectId: number, inspectionId: number) {
  const procore = await ctx.procore();
  // view=extended is required for sections/items/responses (CLAUDE.md).
  return procore.get<ProcoreInspection>(`/rest/v1.0/checklist/lists/${inspectionId}`, {
    query: { project_id: projectId, view: "extended" },
  });
}

// ── Tools ────────────────────────────────────────────────────────────────────

const createInput = z.object({
  project_id: z.number().int().describe("Procore project id."),
  list_template_id: z.number().int().describe("PROJECT-level template id from list_templates. Not a company template."),
  location_ids: z
    .array(z.number().int())
    .min(1)
    .max(MAX_WRITE_PER_CALL)
    .describe("One inspection is created per location id, in order."),
  inspection_date: z.string().optional().describe("ISO date for all of them, e.g. '2026-08-28'. Omit to leave blank."),
  description_from_location: z
    .boolean()
    .optional()
    .describe("Set each inspection's description to its location's leaf name (e.g. the apartment code 'B201') so they can be told apart."),
  description: z.string().optional().describe("A fixed description for all of them. Ignored if description_from_location is true."),
});

const describeInput = z.object({
  project_id: z.number().int().describe("Procore project id."),
  updates: z
    .array(z.object({ inspection_id: z.number().int(), description: z.string().min(1) }))
    .describe("One entry per inspection: its id and the new description.")
    .min(1)
    .max(MAX_WRITE_PER_CALL),
});

async function planCreate(args: z.infer<typeof createInput>, ctx: ToolContext) {
  const procore = await ctx.procore();
  const blockers: string[] = [];

  const unique = Array.from(new Set(args.location_ids));
  if (unique.length !== args.location_ids.length) {
    blockers.push("location_ids contains duplicates — a duplicate would create two inspections on the same location.");
  }

  const [templates, locations] = await Promise.all([
    fetchProjectTemplates(procore, args.project_id),
    fetchProjectLocations(procore, args.project_id),
  ]);
  const template = templates.find((t) => t.id === args.list_template_id);
  if (!template) blockers.push(`Template ${args.list_template_id} is not a project template on project ${args.project_id} (use list_templates).`);

  const locById = new Map(locations.map((l) => [l.id, l]));
  const missing = unique.filter((id) => !locById.has(id));
  if (missing.length) blockers.push(`These location ids are not on project ${args.project_id}: ${missing.join(", ")}.`);

  const rows = unique
    .filter((id) => locById.has(id))
    .map((id) => {
      const loc = locById.get(id)!;
      const description = args.description_from_location ? (loc.node_name ?? "").trim() || null : args.description ?? null;
      return { location_id: id, location_path: loc.name ?? "", description };
    });

  return { template, rows, blockers };
}

export const inspectionTools = [
  defineReadTool({
    name: "list_inspections",
    title: "List inspections on a project",
    description:
      "Lists inspections on a project (summaries only — use get_inspection_detail for items and responses). Filter by status or name prefix (e.g. 'itp').",
    input: z.object({
      project_id: z.number().int().describe("Procore project id (from list_projects)."),
      status: z.string().optional().describe("Filter by status, case-insensitive, e.g. 'closed' or 'open'."),
      name_starts_with: z.string().optional().describe("Filter to names starting with this, case-insensitive, e.g. 'itp'."),
      limit: z.number().int().min(1).max(200).optional().describe("Max inspections to return (default 50)."),
    }),
    handler: async ({ project_id, status, name_starts_with, limit }, ctx) => {
      const all = await fetchInspections(ctx, project_id);
      const wantStatus = status?.trim().toLowerCase();
      const wantPrefix = name_starts_with?.trim().toLowerCase();
      const filtered = all.filter(
        (i) =>
          (!wantStatus || (i.status ?? "").toLowerCase() === wantStatus) &&
          (!wantPrefix || (i.name ?? "").toLowerCase().startsWith(wantPrefix)),
      );
      const list = capList(filtered.map(summarizeInspection), limit);
      return {
        project_id,
        total_on_project: all.length,
        total_matching: list.total,
        returned: list.returned,
        truncated: list.truncated,
        filters: { status: wantStatus ?? null, name_starts_with: wantPrefix ?? null },
        inspections: list.items,
      };
    },
  }),

  defineReadTool({
    name: "get_inspection_detail",
    title: "Get inspection detail",
    description:
      "Returns one inspection with its sections, items and responses (answers and comments). Attachments and photos are counted, never linked.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id the inspection belongs to."),
      inspection_id: z.number().int().describe("Inspection id (from list_inspections)."),
    }),
    handler: async ({ project_id, inspection_id }, ctx) => ({
      project_id,
      inspection: shapeDetail(await fetchInspectionDetail(ctx, project_id, inspection_id)),
    }),
  }),

  defineWriteTool({
    name: "create_inspections",
    title: "Create inspections from a template",
    description:
      "Creates one inspection per location from a PROJECT template, then reads the project back to confirm each one exists. " +
      "Inspections inherit the template's name; use description_from_location to tell them apart. Creating is not reversible from here — inspections must be deleted in Procore.",
    input: createInput,
    maxItems: MAX_WRITE_PER_CALL,
    destructive: false,
    preview: async (args, ctx) => {
      const { template, rows, blockers } = await planCreate(args, ctx);
      return {
        summary: `Create ${rows.length} inspection(s) from "${(template?.name ?? `template ${args.list_template_id}`).trim()}" on project ${args.project_id}.`,
        changes: {
          template: template ? { id: template.id, name: (template.name ?? "").trim() } : null,
          inspection_date: args.inspection_date ?? null,
          inspections: rows,
        },
        blockers,
      };
    },
    apply: async (args, ctx) => {
      const procore = await ctx.procore();
      const { rows, blockers } = await planCreate(args, ctx);
      if (blockers.length) throw new ToolError(`Not applied: ${blockers.join(" ")}`);

      const results: Array<{
        location_id: number;
        location_path: string;
        inspection_id: number | null;
        error: string | null;
        confirmed?: boolean;
      }> = [];

      for (const row of rows) {
        try {
          const list: Record<string, unknown> = { location_id: row.location_id };
          if (args.inspection_date) list.inspection_date = args.inspection_date;
          if (row.description) list.description = row.description;
          const created = await procore.post<ProcoreInspection>(`/rest/v1.1/projects/${args.project_id}/checklist/lists`, {
            body: { list_template_id: args.list_template_id, list },
          });
          results.push({
            location_id: row.location_id,
            location_path: row.location_path,
            inspection_id: created?.id ?? null,
            error: created?.id ? null : "Procore returned 2xx but no inspection id.",
          });
        } catch (err) {
          results.push({
            location_id: row.location_id,
            location_path: row.location_path,
            inspection_id: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        await sleep(WRITE_PAUSE_MS);
      }

      // Never trust a 2xx — read the project back.
      const present = new Set((await fetchInspections(ctx, args.project_id)).map((i) => i.id));
      for (const r of results) r.confirmed = r.inspection_id !== null && present.has(r.inspection_id);

      const confirmed = results.filter((r) => r.confirmed).length;
      return {
        summary: `Created ${confirmed} of ${rows.length} inspection(s) on project ${args.project_id}.`,
        fully_confirmed: confirmed === rows.length,
        results,
        audit: { project_id: String(args.project_id), entity_type: "project", entity_id: String(args.project_id) },
      };
    },
  }),

  defineWriteTool({
    name: "set_inspection_descriptions",
    title: "Set descriptions on existing inspections",
    description:
      "Sets the description on existing inspections (typically the apartment code, so they can be told apart in the register). Does not touch items, responses or anything else. Reads each one back to confirm.",
    input: describeInput,
    maxItems: MAX_WRITE_PER_CALL,
    destructive: false,
    preview: async (args, ctx) => {
      const all = await fetchInspections(ctx, args.project_id);
      const byId = new Map(all.map((i) => [i.id, i]));
      const blockers: string[] = [];
      const ids = args.updates.map((u) => u.inspection_id);
      if (new Set(ids).size !== ids.length) blockers.push("updates contains the same inspection twice.");
      const missing = ids.filter((id) => !byId.has(id));
      if (missing.length) blockers.push(`These inspection ids are not on project ${args.project_id}: ${missing.join(", ")}.`);
      const changes = args.updates
        .filter((u) => byId.has(u.inspection_id))
        .map((u) => {
          const insp = byId.get(u.inspection_id)!;
          return {
            inspection_id: u.inspection_id,
            name: insp.name,
            location: insp.location?.name ?? null,
            description_before: insp.description ?? null,
            description_after: u.description,
            status: insp.status ?? null,
            unchanged: (insp.description ?? "").trim() === u.description.trim(),
          };
        });
      const unchanged = changes.filter((c) => c.unchanged).length;
      const closed = changes.filter((c) => !c.unchanged && (c.status ?? "").toLowerCase() === "closed");
      const warnings: string[] = [];
      if (unchanged) warnings.push(`${unchanged} already have this description and will be left as is.`);
      if (closed.length) {
        warnings.push(
          `${closed.length} of these inspections are CLOSED (${closed.map((c) => c.name).slice(0, 5).join("; ")}${closed.length > 5 ? "…" : ""}). ` +
            "Editing a closed QA record changes the signed-off register — confirm with the user that this is intended.",
        );
      }
      return {
        summary: `Set the description on ${changes.length - unchanged} inspection(s) on project ${args.project_id}.`,
        changes,
        blockers,
        warnings,
      };
    },
    apply: async (args, ctx) => {
      const procore = await ctx.procore();
      const current = new Map((await fetchInspections(ctx, args.project_id)).map((i) => [i.id, (i.description ?? "").trim()]));
      const results: Array<{ inspection_id: number; description: string; confirmed: boolean; actual: string | null; error: string | null; skipped?: true }> = [];
      for (const u of args.updates) {
        if (current.get(u.inspection_id) === u.description.trim()) {
          // Already correct — leave it alone (as the preview promised).
          results.push({ inspection_id: u.inspection_id, description: u.description, confirmed: true, actual: u.description.trim(), error: null, skipped: true });
          continue;
        }
        try {
          const updated = await procore.patch<ProcoreInspection>(
            `/rest/v1.1/projects/${args.project_id}/checklist/lists/${u.inspection_id}`,
            { body: { list: { description: u.description } } },
          );
          const actual = (updated?.description ?? "").trim();
          results.push({ inspection_id: u.inspection_id, description: u.description, confirmed: actual === u.description.trim(), actual: actual || null, error: null });
        } catch (err) {
          results.push({ inspection_id: u.inspection_id, description: u.description, confirmed: false, actual: null, error: err instanceof Error ? err.message : String(err) });
        }
        await sleep(WRITE_PAUSE_MS);
      }
      const confirmed = results.filter((r) => r.confirmed).length;
      return {
        summary: `Updated ${confirmed} of ${args.updates.length} description(s) on project ${args.project_id}.`,
        fully_confirmed: confirmed === args.updates.length,
        results,
        audit: { project_id: String(args.project_id), entity_type: "project", entity_id: String(args.project_id) },
      };
    },
  }),
];
