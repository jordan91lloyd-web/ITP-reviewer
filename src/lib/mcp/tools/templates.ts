// ─── Inspection template + location tools ────────────────────────────────────
// Procore's API calls inspection templates "checklist list_templates".

import { z } from "zod";
import type { ProcoreChecklistTemplate, ProcoreLocation } from "@/lib/procore";
import { defineReadTool } from "../core/define-tool";
import { capList } from "../core/result";

export async function fetchProjectTemplates(
  procore: Awaited<ReturnType<import("../core/context").ToolContext["procore"]>>,
  projectId: number,
) {
  const { items } = await procore.getAllPages<ProcoreChecklistTemplate>(
    `/rest/v1.1/projects/${projectId}/checklist/list_templates`,
    { maxPages: 20 },
  );
  return items;
}

export async function fetchProjectLocations(
  procore: Awaited<ReturnType<import("../core/context").ToolContext["procore"]>>,
  projectId: number,
) {
  const { items } = await procore.getAllPages<ProcoreLocation>(`/rest/v1.0/projects/${projectId}/locations`, {
    maxPages: 50,
  });
  return items;
}

export const templateTools = [
  defineReadTool({
    name: "list_templates",
    title: "List project inspection templates",
    description:
      "Lists the PROJECT-level inspection templates on a project — the copies carrying project-specific areas. Use these ids when creating inspections; company-level templates would produce ITPs without the project's areas.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id (from list_projects)."),
      contains: z.string().optional().describe("Case-insensitive filter on template name, e.g. '011' or 'waterproofing'."),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows to return (default 50, max 200)."),
    }),
    handler: async ({ project_id, contains, limit }, ctx) => {
      const all = await fetchProjectTemplates(await ctx.procore(), project_id);
      const needle = contains?.trim().toLowerCase();
      const filtered = needle ? all.filter((t) => (t.name ?? "").toLowerCase().includes(needle)) : all;
      const list = capList(
        filtered.map((t) => ({
          id: t.id,
          name: (t.name ?? "").trim(),
          inspection_type: t.inspection_type?.name ?? null,
          trade: t.trade?.name?.trim() ?? null,
        })),
        limit,
      );
      return { project_id, total_on_project: all.length, total_matching: list.total, returned: list.returned, truncated: list.truncated, templates: list.items };
    },
  }),

  defineReadTool({
    name: "list_locations",
    title: "List project locations",
    description:
      "Lists a project's locations. Locations are a tree; each row's `path` is the full breadcrumb joined with '>' (e.g. 'A Ground Floor>Wellington>G. 01'). Filter with path_contains to narrow to one building or level. Fully paged.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      path_contains: z.string().optional().describe("Case-insensitive filter on the full path, e.g. 'Wellington'."),
      depth: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Only nodes at this depth. 0 is top level. Apartments on a level>building>apartment>room tree are depth 2."),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows to return (default 50, max 200)."),
    }),
    handler: async ({ project_id, path_contains, depth, limit }, ctx) => {
      const all = await fetchProjectLocations(await ctx.procore(), project_id);
      const needle = path_contains?.trim().toLowerCase();
      const rows = all
        .map((l) => ({
          id: l.id,
          path: l.name ?? "",
          node_name: l.node_name ?? "",
          depth: Math.max(0, (l.name ?? "").split(">").length - 1),
          parent_id: l.parent_id,
        }))
        .filter((l) => (!needle || l.path.toLowerCase().includes(needle)) && (depth === undefined || l.depth === depth));
      const collator = new Intl.Collator("en-AU", { numeric: true, sensitivity: "base" });
      rows.sort((a, b) => collator.compare(a.path, b.path));
      const list = capList(rows, limit);
      return {
        project_id,
        total_on_project: all.length,
        total_matching: list.total,
        returned: list.returned,
        truncated: list.truncated,
        filters: { path_contains: needle ?? null, depth: depth ?? null },
        locations: list.items,
      };
    },
  }),
];
