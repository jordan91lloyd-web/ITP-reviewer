// ─── Documents & correspondence tools ────────────────────────────────────────
// Built for compiling evidence packs (e.g. ISO 9001 / 14001 / 45001 audits):
// find documents and correspondence across projects, then copy them into the
// Company Documents tool in whatever folder structure the user wants.
//
//   Reads:  search_documents, search_correspondence, list_company_folders
//   Writes: create_company_folders, copy_to_company_documents
//
// Procore has no "copy file" endpoint, so a copy = download the latest version
// server-side (URLs never leave the server) + create a company file with it.

import { z } from "zod";
import type { ToolContext } from "../core/context";
import type { ProcoreClient } from "../core/procore-client";
import { defineReadTool, defineWriteTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { capList } from "../core/result";
import { errorMessage, mapLimit, norm, plainText, resolveProjects, sleep } from "./shared";

// ── Limits ───────────────────────────────────────────────────────────────────

const MAX_COPY_PER_CALL = 15;
const MAX_FOLDERS_PER_CALL = 30;
const MAX_FILE_BYTES = 60 * 1024 * 1024;
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;
const SEARCH_CONCURRENCY = 4;

// ── Procore shapes (confirmed against live responses) ────────────────────────

interface V2DocItem {
  id: string;
  name: string;
  document_type: "file" | "folder" | string;
  parent_id: string;
  updated_at?: string;
  created_at?: string;
  is_deleted?: boolean;
  is_recycle_bin?: boolean;
  file_type?: string;
  size?: number;
}

interface ProjectFileDetail {
  id: number;
  name: string;
  size: number;
  name_with_path: string;
  updated_at: string;
  file_type?: string;
  file_versions?: Array<{ url?: string; size?: number; prostore_file?: { url?: string; filename?: string } }>;
}

interface CorrespondenceItem {
  id: number;
  title: string | null;
  position: number | string | null;
  status: string | null;
  issued_at: string | null;
  created_at: string;
  closed_at: string | null;
  due_date: string | null;
  private: boolean;
  description: string | null;
  generic_tool: { id: number; title: string; abbreviation: string | null } | null;
  created_by: { name: string; company?: { name: string } | null } | null;
  received_from: { name: string; company?: { name: string } | null } | null;
  attachments: Array<{ id: number; name: string; url?: string }>;
}

interface GenericTool { id: number; title: string; abbreviation: string | null; active?: boolean }

interface CompanyFolder {
  id: number;
  name: string;
  name_with_path: string;
  folders?: CompanyFolder[];
  files?: Array<{ id: number; name: string; size?: number; updated_at?: string }>;
}

// ── Company folder paths ─────────────────────────────────────────────────────

/**
 * Splits "8. 2026 ISO Recertification/ISO 9001/7.2 Competence" into segments.
 * A leading segment equal to the root folder name (the company name) is
 * dropped, so paths copied from Procore's name_with_path also work.
 */
export function splitFolderPath(path: string, rootName?: string): string[] {
  const segs = path
    .split(/[/\\]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (rootName && segs.length && norm(segs[0]) === norm(rootName)) segs.shift();
  for (const s of segs) {
    if (s.length > 200) throw new ToolError(`Folder name too long: "${s.slice(0, 40)}…"`);
  }
  return segs;
}

class CompanyFolderTree {
  private cache = new Map<number, CompanyFolder>();
  private root: CompanyFolder | null = null;

  constructor(private readonly procore: ProcoreClient) {}

  async getRoot(): Promise<CompanyFolder> {
    if (!this.root) {
      this.root = await this.procore.get<CompanyFolder>("/rest/v1.0/companies/{company_id}/folders");
      this.cache.set(this.root.id, this.root);
    }
    return this.root;
  }

  async getFolder(id: number, fresh = false): Promise<CompanyFolder> {
    if (!fresh && this.cache.has(id) && this.cache.get(id)!.files) return this.cache.get(id)!;
    const f = await this.procore.get<CompanyFolder>(`/rest/v1.0/companies/{company_id}/folders/${id}`);
    this.cache.set(id, f);
    return f;
  }

  /**
   * Walks a path. Returns the deepest existing folder and the segments still
   * missing below it. Never writes.
   */
  async resolve(path: string): Promise<{ folder: CompanyFolder; missing: string[]; segments: string[] }> {
    const root = await this.getRoot();
    const segments = splitFolderPath(path, root.name);
    let current = root;
    for (let i = 0; i < segments.length; i++) {
      const detail = await this.getFolder(current.id);
      const child = (detail.folders ?? []).find((f) => norm(f.name) === norm(segments[i]));
      if (!child) return { folder: current, missing: segments.slice(i), segments };
      current = child;
    }
    return { folder: await this.getFolder(current.id), missing: [], segments };
  }

  /** Creates any missing folders along the path; returns the final folder. */
  async ensure(path: string): Promise<{ folder: CompanyFolder; created: string[] }> {
    const { folder, missing } = await this.resolve(path);
    let parent = folder;
    const created: string[] = [];
    for (const name of missing) {
      const made = await this.procore.post<CompanyFolder>("/rest/v1.0/companies/{company_id}/folders", {
        body: { folder: { name, parent_id: parent.id } },
      });
      if (!made?.id) throw new ToolError(`Procore did not return an id when creating folder "${name}".`);
      created.push(made.name_with_path ?? name);
      this.cache.delete(parent.id); // parent's children changed
      parent = made;
      await sleep(300);
    }
    return { folder: await this.getFolder(parent.id, true), created };
  }
}

// ── Sources for copying ──────────────────────────────────────────────────────

const sourceSchema = z.object({
  source_type: z
    .enum(["project_file", "correspondence_attachment"])
    .describe("'project_file' = a file in a project's Documents tool; 'correspondence_attachment' = an attachment on a correspondence item."),
  project_id: z.number().int().describe("Project the source belongs to."),
  file_id: z.number().int().optional().describe("For project_file: the file id (from search_documents)."),
  correspondence_item_id: z.number().int().optional().describe("For correspondence_attachment: the correspondence item id."),
  attachment_id: z.number().int().optional().describe("For correspondence_attachment: the attachment id (from search_correspondence)."),
  destination_path: z
    .string()
    .min(1)
    .describe("Company Documents folder path, e.g. '8. 2026 ISO Recertification/ISO 9001/8.7 Nonconforming outputs'. Missing folders are created."),
  file_name: z
    .string()
    .optional()
    .describe("Optional new name for the copy (keep the extension), e.g. '010 - NCR-004 Waterproofing.pdf'. Defaults to the source name."),
});
type CopyItem = z.infer<typeof sourceSchema>;

interface ResolvedSource {
  name: string;
  size: number | null;
  origin: string;
  url: string | null;
}

async function fetchCorrespondenceItem(procore: ProcoreClient, projectId: number, itemId: number) {
  const { items } = await procore.getAllPages<CorrespondenceItem>(`/rest/v1.0/projects/${projectId}/correspondence_type_items`, {
    query: { "filters[id]": [itemId] },
    maxPages: 1,
  });
  return items.find((i) => i.id === itemId) ?? null;
}

async function resolveSource(procore: ProcoreClient, item: CopyItem): Promise<ResolvedSource> {
  if (item.source_type === "project_file") {
    if (!item.file_id) throw new ToolError("file_id is required for a project_file source.");
    const f = await procore.get<ProjectFileDetail>(`/rest/v1.0/files/${item.file_id}`, {
      query: { project_id: item.project_id, show_latest_version_only: true },
    });
    const v = f.file_versions?.[0];
    return {
      name: f.name,
      size: v?.size ?? f.size ?? null,
      origin: `Project ${item.project_id} Documents: ${f.name_with_path}`,
      url: v?.url ?? v?.prostore_file?.url ?? null,
    };
  }
  if (!item.correspondence_item_id || !item.attachment_id) {
    throw new ToolError("correspondence_item_id and attachment_id are required for a correspondence_attachment source.");
  }
  const ci = await fetchCorrespondenceItem(procore, item.project_id, item.correspondence_item_id);
  if (!ci) throw new ToolError(`Correspondence item ${item.correspondence_item_id} not found on project ${item.project_id}.`);
  const att = ci.attachments.find((a) => a.id === item.attachment_id);
  if (!att) throw new ToolError(`Attachment ${item.attachment_id} is not on correspondence item ${item.correspondence_item_id}.`);
  return {
    name: att.name,
    size: null,
    origin: `Project ${item.project_id} ${ci.generic_tool?.title ?? "Correspondence"} #${ci.position ?? ci.id}: ${ci.title ?? ""}`.trim(),
    url: att.url ?? null,
  };
}

// ── Copy planning (shared by preview and apply) ──────────────────────────────

interface PlannedCopy {
  index: number;
  item: CopyItem;
  source?: ResolvedSource;
  target_name: string;
  destination: string;
  destination_exists: boolean;
  folders_to_create: string[];
  already_exists: boolean;
  error?: string;
}

async function planCopies(ctx: ToolContext, items: CopyItem[]) {
  const procore = await ctx.procore();
  const tree = new CompanyFolderTree(procore);
  const root = await tree.getRoot();

  const planned: PlannedCopy[] = await mapLimit(items, 3, async (item, index) => {
    const base: PlannedCopy = {
      index,
      item,
      target_name: item.file_name?.trim() || "",
      destination: `${root.name}/${splitFolderPath(item.destination_path, root.name).join("/")}`,
      destination_exists: false,
      folders_to_create: [],
      already_exists: false,
    };
    try {
      const source = await resolveSource(procore, item);
      const target = item.file_name?.trim() || source.name;
      const { folder, missing } = await tree.resolve(item.destination_path);
      const exists = missing.length === 0 && (folder.files ?? []).some((f) => norm(f.name) === norm(target));
      return {
        ...base,
        source,
        target_name: target,
        destination_exists: missing.length === 0,
        folders_to_create: missing,
        already_exists: exists,
        ...(source.url ? {} : { error: "Procore returned no download link for this file (it may be private or deleted)." }),
        ...(source.size && source.size > MAX_FILE_BYTES ? { error: `File is ${(source.size / 1048576).toFixed(1)} MB — over the ${MAX_FILE_BYTES / 1048576} MB per-file limit.` } : {}),
      };
    } catch (err) {
      return { ...base, error: errorMessage(err) };
    }
  });

  // Two items targeting the same folder + name would collide.
  const seen = new Map<string, number>();
  for (const p of planned) {
    const key = `${norm(p.destination)}|${norm(p.target_name)}`;
    if (p.target_name && seen.has(key)) p.error = p.error ?? `Same destination name as item ${seen.get(key)! + 1}.`;
    else seen.set(key, p.index);
  }
  const totalBytes = planned.reduce((n, p) => n + (p.source?.size ?? 0), 0);
  return { planned, totalBytes, tree };
}

function mb(bytes: number | null | undefined) {
  return bytes ? `${(bytes / 1048576).toFixed(1)} MB` : null;
}

/** Procore positions are sometimes already prefixed ("NCR-24"), sometimes bare (24). */
function formatNumber(i: CorrespondenceItem): string | null {
  if (i.position === null || i.position === undefined || i.position === "") return null;
  const pos = String(i.position);
  if (/[a-z]/i.test(pos) || !i.generic_tool?.abbreviation) return pos;
  return `${i.generic_tool.abbreviation}-${pos.padStart(3, "0")}`;
}

// ── Tools ────────────────────────────────────────────────────────────────────

const projectIdsInput = z
  .array(z.number().int())
  .max(100)
  .optional()
  .describe("Projects to search. Omit to search every active project (slower).");

export const documentTools = [
  defineReadTool({
    name: "search_documents",
    title: "Search project Documents",
    description:
      "Searches the Documents tool of one, several or all active projects for files matching a phrase (Procore's own document search: file names and indexed content). " +
      "Returns file ids, names, folder paths and sizes — use the ids with copy_to_company_documents. " +
      "Tip for evidence packs: run several focused searches (e.g. 'calibration', 'induction', 'SWMS', 'waste', 'NCR', 'ITP') rather than one broad one.",
    input: z.object({
      query: z.string().min(2).describe("Search phrase, e.g. 'calibration certificate' or 'waste report'."),
      project_ids: projectIdsInput,
      updated_after: z.string().optional().describe("ISO date. Only files updated on/after this date, e.g. '2025-12-01' for the last audit period."),
      limit: z.number().int().min(1).max(200).optional().describe("Max files to return (default 50)."),
      include_paths: z
        .boolean()
        .optional()
        .describe("Look up each result's full folder path and size (one extra call per file, max 40). Default true."),
    }),
    handler: async ({ query, project_ids, updated_after, limit, include_paths }, ctx) => {
      const procore = await ctx.procore();
      const projects = await resolveProjects(ctx, project_ids);
      const since = updated_after ? Date.parse(updated_after) : NaN;
      const errors: Array<{ project: string; error: string }> = [];

      const perProject = await mapLimit(projects, SEARCH_CONCURRENCY, async (p) => {
        try {
          const { items } = await procore.getAllPages<V2DocItem>(`/rest/v2.0/projects/${p.id}/documents`, {
            query: { "filters[search]": query },
            maxPages: 3,
          });
          return items
            .filter((d) => d.document_type === "file" && !d.is_deleted && !d.is_recycle_bin)
            .filter((d) => Number.isNaN(since) || Date.parse(d.updated_at ?? d.created_at ?? "") >= since)
            .map((d) => ({ project_id: p.id, project: p.name, file_id: Number(d.id), name: d.name, updated_at: d.updated_at ?? null }));
        } catch (err) {
          errors.push({ project: p.name, error: errorMessage(err) });
          return [];
        }
      });

      const all = perProject.flat().sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
      const list = capList(all, limit);

      let items: Array<Record<string, unknown>> = list.items;
      if (include_paths !== false) {
        const withPaths = list.items.slice(0, 40);
        const detailed = await mapLimit(withPaths, 4, async (r) => {
          try {
            const f = await procore.get<ProjectFileDetail>(`/rest/v1.0/files/${r.file_id}`, {
              query: { project_id: r.project_id, show_latest_version_only: true },
            });
            return { ...r, path: f.name_with_path, size: mb(f.file_versions?.[0]?.size ?? f.size), file_type: f.file_type ?? null };
          } catch {
            return { ...r, path: null };
          }
        });
        items = [...detailed, ...list.items.slice(40)];
      }

      return {
        query,
        projects_searched: projects.length,
        total_found: list.total,
        returned: list.returned,
        truncated: list.truncated,
        ...(errors.length ? { project_errors: errors } : {}),
        files: items,
      };
    },
  }),

  defineReadTool({
    name: "search_correspondence",
    title: "Search correspondence",
    description:
      "Searches the Correspondence tool (all correspondence types: NCRs, Audits, Inspection Requests, Engineer Close outs, General Correspondence, EOTs, Variations…) across one, several or all active projects. " +
      "Filter by type name, text, status and date. Returns items with their attachments (ids and names) — copy attachments with copy_to_company_documents. " +
      "Good ISO evidence sources: Non Conformance Report (9001 §10.2), Audit (§9.2), Inspection Request / Engineer Close out (§8.6).",
    input: z.object({
      types: z
        .array(z.string())
        .optional()
        .describe("Correspondence type names or abbreviations to include, e.g. ['Non Conformance Report', 'Audit'] or ['NCR']. Omit for all types."),
      query: z.string().optional().describe("Text to search for in titles/descriptions."),
      project_ids: projectIdsInput,
      status: z.string().optional().describe("Filter by status, e.g. 'Open' or 'Closed' (case-insensitive)."),
      created_after: z.string().optional().describe("ISO date — only items created on/after this date."),
      created_before: z.string().optional().describe("ISO date — only items created before this date."),
      with_attachments_only: z.boolean().optional().describe("Only items that have attachments."),
      limit: z.number().int().min(1).max(200).optional().describe("Max items to return (default 50)."),
    }),
    handler: async (args, ctx) => {
      const procore = await ctx.procore();
      const projects = await resolveProjects(ctx, args.project_ids);

      let typeIds: Set<number> | null = null;
      let typeNames: string[] = [];
      if (args.types?.length) {
        const { items: tools } = await procore.getAllPages<GenericTool>("/rest/v1.0/companies/{company_id}/generic_tools", { maxPages: 5 });
        const wanted = args.types.map(norm);
        const matched = tools.filter((t) => wanted.some((w) => norm(t.title).includes(w) || norm(t.abbreviation) === w));
        if (!matched.length) {
          throw new ToolError(
            `No correspondence type matches ${args.types.join(", ")}.`,
            `Available types: ${tools.map((t) => t.title.trim()).join(", ")}`,
          );
        }
        typeIds = new Set(matched.map((t) => t.id));
        typeNames = matched.map((t) => t.title.trim());
      }

      const after = args.created_after ? Date.parse(args.created_after) : NaN;
      const before = args.created_before ? Date.parse(args.created_before) : NaN;
      const wantStatus = args.status ? norm(args.status) : null;
      const errors: Array<{ project: string; error: string }> = [];

      const perProject = await mapLimit(projects, SEARCH_CONCURRENCY, async (p) => {
        try {
          const query: Record<string, string | number | Array<string | number>> = {};
          if (args.query) query["filters[query]"] = args.query;
          if (typeIds && typeIds.size === 1) query["filters[generic_tool_id]"] = [...typeIds][0];
          const { items } = await procore.getAllPages<CorrespondenceItem>(`/rest/v1.0/projects/${p.id}/correspondence_type_items`, {
            query,
            maxPages: 10,
          });
          return items
            .filter((i) => !typeIds || (i.generic_tool && typeIds.has(i.generic_tool.id)))
            .filter((i) => !wantStatus || norm(i.status) === wantStatus)
            .filter((i) => Number.isNaN(after) || Date.parse(i.created_at) >= after)
            .filter((i) => Number.isNaN(before) || Date.parse(i.created_at) < before)
            .filter((i) => !args.with_attachments_only || i.attachments.length > 0)
            .map((i) => ({
              project_id: p.id,
              project: p.name,
              correspondence_item_id: i.id,
              type: i.generic_tool?.title?.trim() ?? null,
              number: formatNumber(i),
              title: i.title,
              status: i.status,
              created_at: i.created_at,
              closed_at: i.closed_at,
              created_by: i.created_by?.name ?? null,
              received_from: i.received_from ? `${i.received_from.name}${i.received_from.company?.name ? ` (${i.received_from.company.name})` : ""}` : null,
              summary: plainText(i.description, 240),
              attachments: i.attachments.map((a) => ({ attachment_id: a.id, name: a.name })),
            }));
        } catch (err) {
          errors.push({ project: p.name, error: errorMessage(err) });
          return [];
        }
      });

      const all = perProject.flat().sort((a, b) => b.created_at.localeCompare(a.created_at));
      const list = capList(all, args.limit);
      return {
        types: typeNames.length ? typeNames : "all",
        projects_searched: projects.length,
        total_found: list.total,
        returned: list.returned,
        truncated: list.truncated,
        ...(errors.length ? { project_errors: errors } : {}),
        items: list.items,
      };
    },
  }),

  defineReadTool({
    name: "list_company_folders",
    title: "Browse Company Documents",
    description:
      "Shows a folder in the company-level Documents tool: its subfolders and files. Omit path for the top level. Use it to see the existing structure before creating folders or copying evidence in.",
    input: z.object({
      path: z.string().optional().describe("Folder path below the company root, e.g. '8. 2026 ISO Recertification'. Omit for the top level."),
      limit: z.number().int().min(1).max(200).optional().describe("Max files to list (default 50)."),
    }),
    handler: async ({ path, limit }, ctx) => {
      const tree = new CompanyFolderTree(await ctx.procore());
      const { folder, missing } = path ? await tree.resolve(path) : { folder: await tree.getFolder((await tree.getRoot()).id), missing: [] as string[] };
      if (missing.length) {
        throw new ToolError(
          `Folder not found: "${missing[0]}" does not exist inside "${folder.name_with_path}".`,
          `Existing subfolders there: ${(folder.folders ?? []).map((f) => f.name).join(", ") || "(none)"}`,
        );
      }
      const files = capList(
        (folder.files ?? []).map((f) => ({ id: f.id, name: f.name, size: mb(f.size), updated_at: f.updated_at ?? null })),
        limit,
      );
      return {
        path: folder.name_with_path,
        folder_id: folder.id,
        subfolders: (folder.folders ?? []).map((f) => f.name).sort(new Intl.Collator("en", { numeric: true }).compare),
        file_count: files.total,
        files_returned: files.returned,
        files: files.items,
      };
    },
  }),

  defineWriteTool({
    name: "create_company_folders",
    title: "Create Company Documents folders",
    description:
      "Creates a folder structure in the company-level Documents tool, e.g. an audit evidence pack ('8. 2026 ISO Recertification/ISO 9001/7.2 Competence'). " +
      "Each path is created level by level; folders that already exist are reused, never duplicated. Does not move, rename or delete anything.",
    input: z.object({
      paths: z
        .array(z.string().min(1))
        .min(1)
        .max(60)
        .describe("Folder paths below the company root. Parent folders are created automatically."),
    }),
    maxItems: MAX_FOLDERS_PER_CALL,
    destructive: false,
    preview: async ({ paths }, ctx) => {
      const tree = new CompanyFolderTree(await ctx.procore());
      const root = await tree.getRoot();
      const toCreate = new Set<string>();
      const existing: string[] = [];
      for (const p of paths) {
        const { folder, missing } = await tree.resolve(p);
        if (!missing.length) existing.push(folder.name_with_path);
        let prefix = folder.name_with_path;
        for (const m of missing) {
          prefix = `${prefix}/${m}`;
          toCreate.add(prefix);
        }
      }
      const blockers = toCreate.size > MAX_FOLDERS_PER_CALL ? [`That would create ${toCreate.size} folders; the cap is ${MAX_FOLDERS_PER_CALL} per call. Split it up.`] : [];
      return {
        summary: `Create ${toCreate.size} new folder(s) in ${root.name} Documents.`,
        changes: { folders_to_create: [...toCreate], already_exist: existing },
        blockers,
        warnings: toCreate.size === 0 ? ["Everything already exists — nothing would be created."] : [],
      };
    },
    apply: async ({ paths }, ctx) => {
      const tree = new CompanyFolderTree(await ctx.procore());
      const created: string[] = [];
      const results: Array<{ path: string; folder_id: number | null; error: string | null }> = [];
      for (const p of paths) {
        try {
          const r = await tree.ensure(p);
          created.push(...r.created);
          results.push({ path: r.folder.name_with_path, folder_id: r.folder.id, error: null });
        } catch (err) {
          results.push({ path: p, folder_id: null, error: errorMessage(err) });
        }
      }
      // Read back: every requested path must now resolve fully.
      const verify = new CompanyFolderTree(await ctx.procore());
      let confirmed = 0;
      for (const p of paths) if ((await verify.resolve(p)).missing.length === 0) confirmed++;
      return {
        summary: `Created ${created.length} folder(s); ${confirmed} of ${paths.length} requested path(s) confirmed.`,
        fully_confirmed: confirmed === paths.length,
        results: { created, paths: results },
      };
    },
  }),

  defineWriteTool({
    name: "copy_to_company_documents",
    title: "Copy files into Company Documents",
    description:
      "Copies project Documents files and/or correspondence attachments into folders in the company-level Documents tool (the originals are untouched). " +
      "Destination folders are created if missing. A file whose name already exists in the destination folder is skipped, so re-running is safe. " +
      `Per-file limit ${MAX_FILE_BYTES / 1048576} MB; total per call ${MAX_TOTAL_BYTES / 1048576} MB. Use file_name to give copies clear names (e.g. prefix the project number).`,
    input: z.object({
      items: z.array(sourceSchema).min(1).max(MAX_COPY_PER_CALL).describe("Files to copy and where each one goes."),
    }),
    maxItems: MAX_COPY_PER_CALL,
    destructive: false,
    preview: async ({ items }, ctx) => {
      const { planned, totalBytes } = await planCopies(ctx, items);
      const blockers: string[] = [];
      const errored = planned.filter((p) => p.error);
      if (errored.length) blockers.push(...errored.map((p) => `Item ${p.index + 1}: ${p.error}`));
      if (totalBytes > MAX_TOTAL_BYTES) blockers.push(`Total size ${mb(totalBytes)} exceeds ${MAX_TOTAL_BYTES / 1048576} MB per call — split into smaller batches.`);
      const skipped = planned.filter((p) => p.already_exists);
      const newFolders = [...new Set(planned.flatMap((p) => (p.folders_to_create.length ? [`${p.destination}`] : [])))];
      return {
        summary: `Copy ${planned.length - skipped.length} file(s) (${mb(totalBytes) ?? "size unknown"}) into Company Documents.`,
        changes: planned.map((p) => ({
          item: p.index + 1,
          from: p.source?.origin ?? null,
          copy_name: p.target_name || null,
          size: mb(p.source?.size),
          to_folder: p.destination,
          folder_will_be_created: p.folders_to_create.length > 0,
          action: p.error ? "error" : p.already_exists ? "skip — same name already in folder" : "copy",
        })),
        blockers,
        warnings: [
          ...(skipped.length ? [`${skipped.length} file(s) already exist in their destination and will be skipped.`] : []),
          ...(newFolders.length ? [`New folders will be created for: ${newFolders.join("; ")}`] : []),
        ],
      };
    },
    apply: async ({ items }, ctx) => {
      const procore = await ctx.procore();
      const { planned, totalBytes, tree } = await planCopies(ctx, items);
      const problems = planned.filter((p) => p.error);
      if (problems.length) throw new ToolError(`Not applied — ${problems.map((p) => `item ${p.index + 1}: ${p.error}`).join("; ")}`);
      if (totalBytes > MAX_TOTAL_BYTES) throw new ToolError("Not applied — total size over the per-call limit.");

      const results: Array<{ item: number; name: string; folder: string; status: "copied" | "skipped" | "failed"; file_id?: number; confirmed?: boolean; error?: string }> = [];
      let downloaded = 0;
      for (const p of planned) {
        const name = p.target_name;
        if (p.already_exists) {
          results.push({ item: p.index + 1, name, folder: p.destination, status: "skipped", confirmed: true });
          continue;
        }
        try {
          const { folder } = await tree.ensure(p.item.destination_path);
          if ((folder.files ?? []).some((f) => norm(f.name) === norm(name))) {
            results.push({ item: p.index + 1, name, folder: folder.name_with_path, status: "skipped", confirmed: true });
            continue;
          }
          const { bytes, contentType } = await procore.download(p.source!.url!, MAX_FILE_BYTES);
          downloaded += bytes.byteLength;
          if (downloaded > MAX_TOTAL_BYTES) throw new ToolError("Stopped: total downloaded size exceeded the per-call limit.");

          const form = new FormData();
          form.append("file[parent_id]", String(folder.id));
          form.append("file[name]", name);
          form.append("file[description]", `Copied by Holdpoint from ${p.source!.origin}`.slice(0, 250));
          form.append("file[data]", new Blob([bytes], { type: contentType }), name);
          const created = await procore.postMultipart<{ id: number; name: string }>("/rest/v1.0/companies/{company_id}/files", form);
          results.push({ item: p.index + 1, name, folder: folder.name_with_path, status: "copied", file_id: created?.id });
        } catch (err) {
          results.push({ item: p.index + 1, name, folder: p.destination, status: "failed", error: errorMessage(err) });
        }
        await sleep(400);
      }

      // Read back each destination folder and confirm the copies are there.
      const verify = new CompanyFolderTree(procore);
      for (const r of results.filter((x) => x.status === "copied")) {
        try {
          const { folder, missing } = await verify.resolve(r.folder);
          r.confirmed = !missing.length && (folder.files ?? []).some((f) => f.id === r.file_id || norm(f.name) === norm(r.name));
        } catch {
          r.confirmed = false;
        }
      }
      const ok = results.filter((r) => r.confirmed).length;
      return {
        summary: `Copied ${results.filter((r) => r.status === "copied").length}, skipped ${results.filter((r) => r.status === "skipped").length}, failed ${results.filter((r) => r.status === "failed").length}. ${ok} of ${results.length} confirmed in Company Documents.`,
        fully_confirmed: ok === results.length,
        results,
      };
    },
  }),
];
