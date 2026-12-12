// ─── Template detail & comparison tools ──────────────────────────────────────
// Procore calls inspection templates "checklist list_templates". A project
// template copied from a company template records its source in `synced_to`
// ({ company_id, list_template_id }), so comparisons are exact.
//
//   list_company_templates     — the company template library
//   get_template_detail        — sections + items of a company or project template
//   compare_project_templates  — which project templates differ from their
//                                company source, and exactly how
// Read-only. (Procore's public API cannot edit items inside a PROJECT template;
// the fix for drift is to update the company template and re-copy.)

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { capList } from "../core/result";
import { errorMessage, mapLimit, norm } from "./shared";

export interface TemplateItem { id: number; name: string | null; position: number | null }
export interface TemplateSection { id: number; name: string | null; position: number | null; items?: TemplateItem[] | null }
interface TemplateDetail {
  id: number;
  name: string;
  updated_at: string;
  description?: string | null;
  inspection_type?: { name: string } | null;
  trade?: { name: string } | null;
  synced_to?: { company_id: number; list_template_id: number } | null;
  sections?: TemplateSection[] | null;
}
interface TemplateSummary { id: number; name: string; updated_at?: string; inspection_type?: { name: string } | null; trade?: { name: string } | null }

async function companyTemplate(ctx: ToolContext, id: number) {
  return (await ctx.procore()).get<TemplateDetail>(`/rest/v1.0/companies/{company_id}/checklist/list_templates/${id}`);
}
async function projectTemplate(ctx: ToolContext, projectId: number, id: number) {
  return (await ctx.procore()).get<TemplateDetail>(`/rest/v1.0/projects/${projectId}/checklist/list_templates/${id}`);
}

function shapeSections(t: TemplateDetail) {
  return (t.sections ?? [])
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((s) => ({
      section: (s.name ?? "").trim(),
      items: (s.items ?? [])
        .slice()
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .map((i) => (i.name ?? "").trim()),
    }));
}

/** Item-level diff between a company template (source) and a project copy. */
export function diffTemplates(company: TemplateSection[], project: TemplateSection[]) {
  const key = (s: string | null | undefined) => norm(s).replace(/[^a-z0-9 ]/g, "");
  const cSec = new Map(company.map((s) => [key(s.name), s]));
  const pSec = new Map(project.map((s) => [key(s.name), s]));

  const sectionsOnlyInCompany = [...cSec.entries()].filter(([k]) => !pSec.has(k)).map(([, s]) => (s.name ?? "").trim());
  const sectionsOnlyInProject = [...pSec.entries()].filter(([k]) => !cSec.has(k)).map(([, s]) => (s.name ?? "").trim());

  const sectionDiffs: Array<{ section: string; missing_from_project: string[]; extra_in_project: string[] }> = [];
  for (const [k, cs] of cSec) {
    const ps = pSec.get(k);
    if (!ps) continue;
    const cItems = new Map((cs.items ?? []).map((i) => [key(i.name), (i.name ?? "").trim()]));
    const pItems = new Map((ps.items ?? []).map((i) => [key(i.name), (i.name ?? "").trim()]));
    const missing = [...cItems.entries()].filter(([ik]) => !pItems.has(ik)).map(([, n]) => n);
    const extra = [...pItems.entries()].filter(([ik]) => !cItems.has(ik)).map(([, n]) => n);
    if (missing.length || extra.length) sectionDiffs.push({ section: (cs.name ?? "").trim(), missing_from_project: missing, extra_in_project: extra });
  }
  const count = (secs: TemplateSection[]) => secs.reduce((n, s) => n + (s.items?.length ?? 0), 0);
  return {
    identical: !sectionsOnlyInCompany.length && !sectionsOnlyInProject.length && !sectionDiffs.length,
    company_items: count(company),
    project_items: count(project),
    sections_only_in_company: sectionsOnlyInCompany,
    sections_only_in_project: sectionsOnlyInProject,
    item_differences: sectionDiffs,
  };
}

export const templateCompareTools = [
  defineReadTool({
    name: "list_company_templates",
    title: "List company inspection templates",
    description:
      "Lists the company-level inspection template library (ITPs, safety checklists, etc.): id, name, type, trade, last updated. Company templates are the master copies that project templates are copied from.",
    input: z.object({
      contains: z.string().optional().describe("Case-insensitive filter on name, e.g. 'ITP' or 'waterproofing'."),
      limit: z.number().int().min(1).max(200).optional().describe("Max templates to return (default 50)."),
    }),
    handler: async ({ contains, limit }, ctx) => {
      const { items } = await (await ctx.procore()).getAllPages<TemplateSummary>("/rest/v1.0/companies/{company_id}/checklist/list_templates", { maxPages: 20 });
      const needle = contains ? norm(contains) : null;
      const filtered = items
        .filter((t) => !needle || norm(t.name).includes(needle))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
        .map((t) => ({ id: t.id, name: t.name.trim(), type: t.inspection_type?.name ?? null, trade: t.trade?.name?.trim() ?? null, updated_at: t.updated_at ?? null }));
      const list = capList(filtered, limit);
      return { total_in_library: items.length, total_matching: list.total, returned: list.returned, truncated: list.truncated, templates: list.items };
    },
  }),

  defineReadTool({
    name: "get_template_detail",
    title: "Get template sections & items",
    description:
      "Returns a company or project inspection template's sections and items (in order), its type/trade, and — for a project template — which company template it was copied from.",
    input: z.object({
      template_id: z.number().int().describe("Template id (from list_company_templates or list_templates)."),
      project_id: z.number().int().optional().describe("Give the project id for a PROJECT template; omit for a company template."),
    }),
    handler: async ({ template_id, project_id }, ctx) => {
      const t = project_id ? await projectTemplate(ctx, project_id, template_id) : await companyTemplate(ctx, template_id);
      const sections = shapeSections(t);
      return {
        id: t.id,
        level: project_id ? "project" : "company",
        name: t.name.trim(),
        type: t.inspection_type?.name ?? null,
        trade: t.trade?.name?.trim() ?? null,
        updated_at: t.updated_at,
        ...(project_id ? { copied_from_company_template_id: t.synced_to?.list_template_id ?? null } : {}),
        section_count: sections.length,
        item_count: sections.reduce((n, s) => n + s.items.length, 0),
        sections,
      };
    },
  }),

  defineReadTool({
    name: "compare_project_templates",
    title: "Compare project templates with company masters",
    description:
      "Checks a project's inspection templates against the company templates they were copied from and reports which are out of date and exactly how (sections and items missing from or extra in the project copy). " +
      "Use before creating inspections, or when the company templates have been updated. Note: Procore's API cannot edit items inside a project template — " +
      "to bring one up to date, update the company template and re-copy it to the project (or edit it in Procore's template editor).",
    input: z.object({
      project_id: z.number().int().describe("Procore project id."),
      contains: z.string().optional().describe("Only templates whose name contains this, e.g. 'ITP'."),
      template_ids: z.array(z.number().int()).max(25).optional().describe("Only these project template ids."),
      show_identical: z.boolean().optional().describe("Also list templates that match their company master (default false)."),
      offset: z.number().int().min(0).optional().describe("Skip this many matching templates (for batches — use next_offset from the previous call)."),
    }),
    handler: async ({ project_id, contains, template_ids, show_identical, offset }, ctx) => {
      const procore = await ctx.procore();
      const { items: all } = await procore.getAllPages<TemplateSummary>(`/rest/v1.1/projects/${project_id}/checklist/list_templates`, { maxPages: 20 });
      let matching = all;
      if (template_ids?.length) matching = matching.filter((t) => template_ids.includes(t.id));
      if (contains) matching = matching.filter((t) => norm(t.name).includes(norm(contains)));
      if (!matching.length) throw new ToolError("No project templates match.", "Check the project id, or loosen 'contains'.");
      matching.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
      const BATCH = 25; // two Procore calls per template; keeps well inside the rate limit
      const start = offset ?? 0;
      const chosen = matching.slice(start, start + BATCH);
      const nextOffset = start + BATCH < matching.length ? start + BATCH : null;

      const results = await mapLimit(chosen, 2, async (t) => {
        try {
          const proj = await projectTemplate(ctx, project_id, t.id);
          const sourceId = proj.synced_to?.list_template_id;
          if (!sourceId) return { project_template_id: t.id, name: t.name.trim(), status: "no_company_source" as const };
          const comp = await companyTemplate(ctx, sourceId).catch(() => null);
          if (!comp) return { project_template_id: t.id, name: t.name.trim(), company_template_id: sourceId, status: "company_source_missing" as const };
          const diff = diffTemplates(comp.sections ?? [], proj.sections ?? []);
          return {
            project_template_id: t.id,
            name: t.name.trim(),
            company_template_id: sourceId,
            company_name: comp.name.trim() !== t.name.trim() ? comp.name.trim() : undefined,
            status: diff.identical ? ("identical" as const) : ("differs" as const),
            company_updated_at: comp.updated_at,
            project_updated_at: proj.updated_at,
            ...(diff.identical ? {} : diff),
          };
        } catch (err) {
          return { project_template_id: t.id, name: t.name.trim(), status: "error" as const, error: errorMessage(err) };
        }
      });

      const count = (s: string) => results.filter((r) => r.status === s).length;
      return {
        project_id,
        templates_matching: matching.length,
        templates_checked: results.length,
        batch: { offset: start, next_offset: nextOffset, ...(nextOffset !== null ? { note: `Call again with offset ${nextOffset} for the rest.` } : {}) },
        summary: {
          differs: count("differs"),
          identical: count("identical"),
          no_company_source: count("no_company_source"),
          company_source_missing: count("company_source_missing"),
          errors: count("error"),
        },
        templates: results.filter((r) => show_identical || r.status !== "identical"),
      };
    },
  }),
];
