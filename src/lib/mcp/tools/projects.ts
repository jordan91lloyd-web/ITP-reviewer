// ─── Project tools ───────────────────────────────────────────────────────────

import { z } from "zod";
import type { ProcoreProject } from "@/lib/procore";
import { defineReadTool } from "../core/define-tool";
import { capList } from "../core/result";

export const projectTools = [
  defineReadTool({
    name: "list_projects",
    title: "List Procore projects",
    description:
      "Lists Procore projects in the company that this account can access: id, name, display_name, project_number. Use the id with every project-level tool.",
    input: z.object({
      active_only: z.boolean().optional().describe("Only active projects. Defaults to true."),
      name_contains: z.string().optional().describe("Case-insensitive filter on name / number, e.g. 'Bondi' or '010'."),
      limit: z.number().int().min(1).max(200).optional().describe("Max projects to return (default 50)."),
    }),
    handler: async ({ active_only, name_contains, limit }, ctx) => {
      const procore = await ctx.procore();
      const { items } = await procore.getAllPages<ProcoreProject>("/rest/v1.0/projects", { maxPages: 10 });
      const needle = name_contains?.trim().toLowerCase();
      const filtered = items
        .filter((p) => (active_only === false ? true : p.active))
        .filter((p) => !needle || `${p.display_name ?? ""} ${p.name ?? ""} ${p.project_number ?? ""}`.toLowerCase().includes(needle));
      const list = capList(
        filtered.map((p) => ({ id: p.id, name: p.name, display_name: p.display_name, project_number: p.project_number })),
        limit,
      );
      return { company_id: ctx.companyId, total_matching: list.total, returned: list.returned, truncated: list.truncated, projects: list.items };
    },
  }),
];
