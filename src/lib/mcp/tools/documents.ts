// ─── Documents tools ─────────────────────────────────────────────────────────
// Find any document in Procore and copy it anywhere in Procore's Documents
// tools — general-purpose (handovers, audits, claims, tender packs,
// claims) but general-purpose.
//
//   Reads:  search_documents      — project and/or company Documents
//           search_correspondence — all correspondence types, with attachments
//           list_document_folders — browse company or project Documents
//   Writes: create_document_folders — idempotent folder paths (company/project)
//           copy_documents          — copy files from ANY source into a
//                                     company or project Documents folder
//
// Sources for copy_documents:
//   project_file              a file in a project's Documents tool
//   company_file              a file in the company Documents tool
//   correspondence_attachment an attachment on a correspondence item
//   record_attachment         an attachment on ANY Procore record (RFI,
//                             submittal, inspection, observation, punch item,
//                             daily log…) — given the record's GET path
//
// Procore has no "copy file" endpoint, so a copy = download the latest version
// server-side (URLs never leave the server) + create a new file with it.

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { RateLimitError, type ProcoreClient } from "../core/procore-client";
import { defineReadTool, defineWriteTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { capList } from "../core/result";
import { matchOperation } from "../procore-api/api-index";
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
  document_type: string;
  parent_id: string;
  updated_at?: string;
  created_at?: string;
  is_deleted?: boolean;
  is_recycle_bin?: boolean;
}

interface FileDetail {
  id: number;
  name: string;
  size: number;
  name_with_path: string;
  updated_at: string;
  file_type?: string;
  file_versions?: Array<{ url?: string; size?: number; prostore_file?: { url?: string } }>;
}

interface CorrespondenceItem {
  id: number;
  title: string | null;
  position: number | string | null;
  status: string | null;
  created_at: string;
  closed_at: string | null;
  description: string | null;
  generic_tool: { id: number; title: string; abbreviation: string | null } | null;
  created_by: { name: string } | null;
  received_from: { name: string; company?: { name: string } | null } | null;
  attachments: Array<{ id: number; name: string; url?: string }>;
}

interface GenericTool { id: number; title: string; abbreviation: string | null }

interface DocFolder {
  id: number;
  name: string;
  name_with_path: string;
  folders?: DocFolder[];
  files?: Array<{ id: number; name: string; size?: number; updated_at?: string }>;
}

// ── Document locations: company Documents or a project's Documents ───────────

export type DocScope = { kind: "company" } | { kind: "project"; projectId: number };

function scopeLabel(scope: DocScope) {
  return scope.kind === "company" ? "Company Documents" : `Project ${scope.projectId} Documents`;
}

const scopeApi = {
  root: (s: DocScope) => (s.kind === "company" ? { path: "/rest/v1.0/companies/{company_id}/folders", query: {} } : { path: "/rest/v1.0/folders", query: { project_id: s.projectId } }),
  folder: (s: DocScope, id: number) =>
    s.kind === "company" ? { path: `/rest/v1.0/companies/{company_id}/folders/${id}`, query: {} } : { path: `/rest/v1.0/folders/${id}`, query: { project_id: s.projectId } },
  createFolder: (s: DocScope) => (s.kind === "company" ? { path: "/rest/v1.0/companies/{company_id}/folders", query: {} } : { path: "/rest/v1.0/folders", query: { project_id: s.projectId } }),
  createFile: (s: DocScope) => (s.kind === "company" ? { path: "/rest/v1.0/companies/{company_id}/files", query: {} } : { path: "/rest/v1.0/files", query: { project_id: s.projectId } }),
};

/**
 * Splits "8. 2026 ISO Recertification/ISO 9001/7.2 Competence" into segments.
 * A leading segment equal to the root folder name (company or project name)
 * is dropped, so paths copied from Procore's name_with_path also work.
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

class FolderTree {
  private cache = new Map<number, DocFolder>();
  private root: DocFolder | null = null;

  constructor(private readonly procore: ProcoreClient, readonly scope: DocScope) {}

  async getRoot(): Promise<DocFolder> {
    if (!this.root) {
      const { path, query } = scopeApi.root(this.scope);
      this.root = await this.procore.get<DocFolder>(path, { query });
      this.cache.set(this.root.id, this.root);
    }
    return this.root;
  }

  async getFolder(id: number, fresh = false): Promise<DocFolder> {
    const hit = this.cache.get(id);
    if (!fresh && hit?.files) return hit;
    const { path, query } = scopeApi.folder(this.scope, id);
    const f = await this.procore.get<DocFolder>(path, { query });
    this.cache.set(id, f);
    return f;
  }

  /** Walks a path; returns the deepest existing folder and the missing tail. Never writes. */
  async resolve(path: string): Promise<{ folder: DocFolder; missing: string[] }> {
    const root = await this.getRoot();
    const segments = splitFolderPath(path, root.name);
    let current = root;
    for (let i = 0; i < segments.length; i++) {
      const detail = await this.getFolder(current.id);
      const child = (detail.folders ?? []).find((f) => norm(f.name) === norm(segments[i]));
      if (!child) return { folder: detail, missing: segments.slice(i) };
      current = child;
    }
    return { folder: await this.getFolder(current.id), missing: [] };
  }

  /** Creates any missing folders along the path; returns the final folder. */
  async ensure(path: string): Promise<{ folder: DocFolder; created: string[] }> {
    const { folder, missing } = await this.resolve(path);
    let parent = folder;
    const created: string[] = [];
    for (const name of missing) {
      const { path: p, query } = scopeApi.createFolder(this.scope);
      const made = await this.procore.post<DocFolder>(p, { query, body: { folder: { name, parent_id: parent.id } } });
      if (!made?.id) throw new ToolError(`Procore did not return an id when creating folder "${name}".`);
      created.push(made.name_with_path ?? name);
      this.cache.delete(parent.id);
      parent = made;
      await sleep(300);
    }
    return { folder: await this.getFolder(parent.id, true), created };
  }

  async createFile(folderId: number, name: string, bytes: Uint8Array<ArrayBuffer>, contentType: string, description: string) {
    const form = new FormData();
    form.append("file[parent_id]", String(folderId));
    form.append("file[name]", name);
    form.append("file[description]", description.slice(0, 250));
    form.append("file[data]", new Blob([bytes], { type: contentType }), name);
    const { path, query } = scopeApi.createFile(this.scope);
    return this.procore.postMultipart<{ id: number; name: string }>(path, form, { query });
  }
}

// ── Destinations ─────────────────────────────────────────────────────────────

const destinationFields = {
  destination: z
    .enum(["company", "project"])
    .optional()
    .describe("Where to copy to: 'company' = the company Documents tool (default), 'project' = a project's Documents tool."),
  destination_project_id: z.number().int().optional().describe("Required when destination is 'project'."),
};

function destScope(args: { destination?: "company" | "project"; destination_project_id?: number }): DocScope {
  if (args.destination === "project") {
    if (!args.destination_project_id) throw new ToolError("destination_project_id is required when destination is 'project'.");
    return { kind: "project", projectId: args.destination_project_id };
  }
  return { kind: "company" };
}

// ── Sources ──────────────────────────────────────────────────────────────────

const sourceSchema = z.object({
  source_type: z
    .enum(["project_file", "company_file", "correspondence_attachment", "record_attachment"])
    .describe(
      "project_file = a project Documents file; company_file = a company Documents file; correspondence_attachment = an attachment on a correspondence item; " +
        "record_attachment = an attachment on ANY other Procore record (RFI, submittal, inspection, observation, punch item, daily log…).",
    ),
  project_id: z.number().int().optional().describe("Project of the source (required for project_file and correspondence_attachment)."),
  file_id: z.number().int().optional().describe("For project_file / company_file: the file id (from search_documents)."),
  correspondence_item_id: z.number().int().optional().describe("For correspondence_attachment: the correspondence item id."),
  attachment_id: z.number().int().optional().describe("For correspondence_attachment / record_attachment: the attachment id."),
  record_path: z
    .string()
    .optional()
    .describe(
      "For record_attachment: the documented GET path of the record that holds the attachment, ids filled in, e.g. '/rest/v1.0/projects/123/rfis/456' (find records with procore_get; attachment ids appear in its output).",
    ),
  record_query: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe("For record_attachment: extra query params the record endpoint needs, e.g. {\"project_id\": 123, \"view\": \"extended\"}."),
  destination_path: z
    .string()
    .min(1)
    .describe("Folder path below the destination root, e.g. 'Handover/Structural/Certificates'. Missing folders are created."),
  file_name: z
    .string()
    .optional()
    .describe("Optional new name for the copy (keep the extension), e.g. '010 - NCR-004 Waterproofing.pdf'. Defaults to the source name."),
});
type CopyItem = z.infer<typeof sourceSchema>;

interface ResolvedSource { name: string; size: number | null; origin: string; url: string | null }

/** Finds an attachment-like object with this id anywhere in a record's JSON. */
export function findAttachment(record: unknown, attachmentId: number, depth = 0): { name: string; url: string | null; size: number | null } | null {
  if (!record || typeof record !== "object" || depth > 12) return null;
  if (Array.isArray(record)) {
    for (const r of record) {
      const hit = findAttachment(r, attachmentId, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const o = record as Record<string, unknown>;
  if (Number(o.id) === attachmentId) {
    const url =
      (typeof o.url === "string" && o.url) ||
      (typeof o.download_url === "string" && o.download_url) ||
      (typeof o.file_url === "string" && o.file_url) ||
      ((o.prostore_file as { url?: string } | undefined)?.url ?? null) ||
      ((o.file_versions as Array<{ url?: string }> | undefined)?.[0]?.url ?? null);
    const name = (o.name ?? o.filename ?? o.file_name ?? (o.prostore_file as { filename?: string } | undefined)?.filename) as string | undefined;
    if (url || name) return { name: name ?? `attachment-${attachmentId}`, url: url || null, size: typeof o.size === "number" ? o.size : null };
  }
  for (const v of Object.values(o)) {
    const hit = findAttachment(v, attachmentId, depth + 1);
    if (hit) return hit;
  }
  return null;
}

async function fetchCorrespondenceItem(procore: ProcoreClient, projectId: number, itemId: number) {
  const { items } = await procore.getAllPages<CorrespondenceItem>(`/rest/v1.0/projects/${projectId}/correspondence_type_items`, {
    query: { "filters[id]": [itemId] },
    maxPages: 1,
  });
  return items.find((i) => i.id === itemId) ?? null;
}

function fromFileDetail(f: FileDetail, origin: string): ResolvedSource {
  const v = f.file_versions?.[0];
  return { name: f.name, size: v?.size ?? f.size ?? null, origin: `${origin}: ${f.name_with_path}`, url: v?.url ?? v?.prostore_file?.url ?? null };
}

async function resolveSource(procore: ProcoreClient, item: CopyItem): Promise<ResolvedSource> {
  switch (item.source_type) {
    case "project_file": {
      if (!item.file_id || !item.project_id) throw new ToolError("project_file needs project_id and file_id.");
      const f = await procore.get<FileDetail>(`/rest/v1.0/files/${item.file_id}`, { query: { project_id: item.project_id, show_latest_version_only: true } });
      return fromFileDetail(f, `Project ${item.project_id} Documents`);
    }
    case "company_file": {
      if (!item.file_id) throw new ToolError("company_file needs file_id.");
      const f = await procore.get<FileDetail>(`/rest/v1.0/companies/{company_id}/files/${item.file_id}`, { query: { show_latest_version_only: true } });
      return fromFileDetail(f, "Company Documents");
    }
    case "correspondence_attachment": {
      if (!item.project_id || !item.correspondence_item_id || !item.attachment_id) {
        throw new ToolError("correspondence_attachment needs project_id, correspondence_item_id and attachment_id.");
      }
      const ci = await fetchCorrespondenceItem(procore, item.project_id, item.correspondence_item_id);
      if (!ci) throw new ToolError(`Correspondence item ${item.correspondence_item_id} not found on project ${item.project_id}.`);
      const att = ci.attachments.find((a) => a.id === item.attachment_id);
      if (!att) throw new ToolError(`Attachment ${item.attachment_id} is not on correspondence item ${item.correspondence_item_id}.`);
      return {
        name: att.name,
        size: null,
        origin: `Project ${item.project_id} ${ci.generic_tool?.title?.trim() ?? "Correspondence"} ${ci.position ?? ci.id}: ${ci.title ?? ""}`.trim(),
        url: att.url ?? null,
      };
    }
    case "record_attachment": {
      if (!item.record_path || !item.attachment_id) throw new ToolError("record_attachment needs record_path and attachment_id.");
      const op = matchOperation("GET", item.record_path);
      if (!op) throw new ToolError(`"${item.record_path}" is not a documented Procore GET endpoint.`, "Find the record with search_procore_api / procore_get first.");
      const record = await procore.get<unknown>(item.record_path, { query: item.record_query });
      const att = findAttachment(record, item.attachment_id);
      if (!att) throw new ToolError(`No attachment with id ${item.attachment_id} found on ${item.record_path}.`, "Some endpoints only include attachments with view=extended or on the detail (show) endpoint.");
      return { name: att.name, size: att.size, origin: `${op.s} ${item.record_path}`, url: att.url };
    }
  }
}

// ── Copy planning (shared by preview and apply) ──────────────────────────────

interface PlannedCopy {
  index: number;
  item: CopyItem;
  source?: ResolvedSource;
  target_name: string;
  destination: string;
  folders_to_create: string[];
  already_exists: boolean;
  error?: string;
}

async function planCopies(ctx: ToolContext, items: CopyItem[], scope: DocScope) {
  const procore = await ctx.procore();
  const tree = new FolderTree(procore, scope);
  const root = await tree.getRoot();

  const planned: PlannedCopy[] = await mapLimit(items, 3, async (item, index) => {
    const base: PlannedCopy = {
      index,
      item,
      target_name: item.file_name?.trim() || "",
      destination: `${root.name}/${splitFolderPath(item.destination_path, root.name).join("/")}`,
      folders_to_create: [],
      already_exists: false,
    };
    try {
      const source = await resolveSource(procore, item);
      const target = item.file_name?.trim() || source.name;
      const { folder, missing } = await tree.resolve(item.destination_path);
      const exists = missing.length === 0 && (folder.files ?? []).some((f) => norm(f.name) === norm(target));
      let error: string | undefined;
      if (!source.url) error = "Procore returned no download link for this file (it may be private or deleted).";
      else if (source.size && source.size > MAX_FILE_BYTES) error = `File is ${mb(source.size)} — over the ${MAX_FILE_BYTES / 1048576} MB per-file limit.`;
      return { ...base, source, target_name: target, folders_to_create: missing, already_exists: exists, ...(error ? { error } : {}) };
    } catch (err) {
      return { ...base, error: errorMessage(err) };
    }
  });

  const seen = new Map<string, number>();
  for (const p of planned) {
    const key = `${norm(p.destination)}|${norm(p.target_name)}`;
    if (p.target_name && seen.has(key)) p.error = p.error ?? `Same destination name as item ${seen.get(key)! + 1}.`;
    else seen.set(key, p.index);
  }
  const totalBytes = planned.reduce((n, p) => n + (p.source?.size ?? 0), 0);
  return { planned, totalBytes, tree, rootName: root.name };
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
    title: "Search Documents (projects and company)",
    description:
      "Searches Procore's Documents tools — every active project's, chosen projects', and/or the company-level Documents — using Procore's own document search (file names and indexed content). " +
      "Returns file ids, names, folder paths and sizes for copy_documents. " +
      "Tip: several focused searches (e.g. 'calibration', 'certificate', 'SWMS', 'warranty') work better than one broad one. " +
      "Documents attached to RFIs, submittals, inspections etc. are not in the Documents tool — find those with procore_get or search_correspondence.",
    input: z.object({
      query: z.string().min(2).describe("Search phrase, e.g. 'calibration certificate' or 'waste report'."),
      scope: z
        .enum(["projects", "company", "both"])
        .optional()
        .describe("Where to search: project Documents (default), company Documents, or both."),
      project_ids: projectIdsInput,
      updated_after: z.string().optional().describe("ISO date. Only files updated on/after this date, e.g. '2025-12-01'."),
      limit: z.number().int().min(1).max(200).optional().describe("Max files to return (default 50)."),
      include_paths: z.boolean().optional().describe("Look up each result's full folder path and size (one call per file, max 40). Default true."),
    }),
    handler: async ({ query, scope, project_ids, updated_after, limit, include_paths }, ctx) => {
      const procore = await ctx.procore();
      const where = scope ?? "projects";
      const since = updated_after ? Date.parse(updated_after) : NaN;
      const errors: Array<{ source: string; error: string }> = [];
      type Hit = { source: "project" | "company"; project_id: number | null; project: string | null; file_id: number; name: string; updated_at: string | null };

      const keep = (d: V2DocItem) =>
        d.document_type === "file" && !d.is_deleted && !d.is_recycle_bin && (Number.isNaN(since) || Date.parse(d.updated_at ?? d.created_at ?? "") >= since);

      const hits: Hit[] = [];
      let projectsSearched = 0;
      let stoppedEarly: string | null = null;
      if (where !== "company") {
        const projects = await resolveProjects(ctx, project_ids);
        const per = await mapLimit(projects, SEARCH_CONCURRENCY, async (p) => {
          if (stoppedEarly) return [];
          try {
            const { items } = await procore.getAllPages<V2DocItem>(`/rest/v2.0/projects/${p.id}/documents`, { query: { "filters[search]": query }, maxPages: 3 });
            projectsSearched++;
            return items.filter(keep).map((d): Hit => ({ source: "project", project_id: p.id, project: p.name, file_id: Number(d.id), name: d.name, updated_at: d.updated_at ?? null }));
          } catch (err) {
            if (err instanceof RateLimitError) { stoppedEarly ??= err.message; return []; }
            errors.push({ source: p.name, error: errorMessage(err) });
            return [];
          }
        });
        hits.push(...per.flat());
      }
      if (where !== "projects" && !stoppedEarly) {
        try {
          const { items } = await procore.getAllPages<V2DocItem>("/rest/v2.0/companies/{company_id}/documents", { query: { "filters[search]": query }, maxPages: 3 });
          hits.push(...items.filter(keep).map((d): Hit => ({ source: "company", project_id: null, project: null, file_id: Number(d.id), name: d.name, updated_at: d.updated_at ?? null })));
        } catch (err) {
          if (err instanceof RateLimitError) stoppedEarly ??= err.message;
          else errors.push({ source: "Company Documents", error: errorMessage(err) });
        }
      }

      hits.sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
      const list = capList(hits, limit);
      let files: Array<Record<string, unknown>> = list.items;
      if (include_paths !== false) {
        const detailed = await mapLimit(list.items.slice(0, 40), 4, async (r) => {
          try {
            const f =
              r.source === "company"
                ? await procore.get<FileDetail>(`/rest/v1.0/companies/{company_id}/files/${r.file_id}`, { query: { show_latest_version_only: true } })
                : await procore.get<FileDetail>(`/rest/v1.0/files/${r.file_id}`, { query: { project_id: r.project_id!, show_latest_version_only: true } });
            return { ...r, path: f.name_with_path, size: mb(f.file_versions?.[0]?.size ?? f.size), file_type: f.file_type ?? null };
          } catch {
            return { ...r, path: null };
          }
        });
        files = [...detailed, ...list.items.slice(40)];
      }
      return {
        query,
        scope: where,
        ...(where !== "company" ? { projects_searched: projectsSearched } : {}),
        ...(stoppedEarly ? { stopped_early: `${stoppedEarly} Results cover only what was searched before that.` } : {}),
        total_found: list.total,
        returned: list.returned,
        truncated: list.truncated,
        ...(errors.length ? { errors } : {}),
        files,
        copy_hint: "Copy with copy_documents using source_type 'project_file' (with project_id) or 'company_file'.",
      };
    },
  }),

  defineReadTool({
    name: "search_correspondence",
    title: "Search correspondence",
    description:
      "Searches the Correspondence tool (all correspondence types: NCRs, Audits, Inspection Requests, Engineer Close outs, General Correspondence, EOTs, Variations…) across one, several or all active projects. " +
      "Filter by type name, text, status and date. Returns items with their attachments (ids and names) — copy attachments with copy_documents. " +
      "Use 'types' to focus on one kind (e.g. NCRs, Audits, EOTs, Variations); the list of available types is returned if a name doesn't match.",
    input: z.object({
      types: z
        .array(z.string())
        .optional()
        .describe("Correspondence type names or abbreviations, e.g. ['Non Conformance Report', 'Audit'] or ['NCR']. Omit for all types."),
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
          throw new ToolError(`No correspondence type matches ${args.types.join(", ")}.`, `Available types: ${tools.map((t) => t.title.trim()).join(", ")}`);
        }
        typeIds = new Set(matched.map((t) => t.id));
        typeNames = matched.map((t) => t.title.trim());
      }

      const after = args.created_after ? Date.parse(args.created_after) : NaN;
      const before = args.created_before ? Date.parse(args.created_before) : NaN;
      const wantStatus = args.status ? norm(args.status) : null;
      const errors: Array<{ project: string; error: string }> = [];
      let stoppedEarly: string | null = null;
      let searched = 0;

      const perProject = await mapLimit(projects, SEARCH_CONCURRENCY, async (p) => {
        if (stoppedEarly) return [];
        try {
          const query: Record<string, string | number | Array<string | number>> = {};
          if (args.query) query["filters[query]"] = args.query;
          if (typeIds && typeIds.size === 1) query["filters[generic_tool_id]"] = [...typeIds][0];
          const { items } = await procore.getAllPages<CorrespondenceItem>(`/rest/v1.0/projects/${p.id}/correspondence_type_items`, { query, maxPages: 10 });
          searched++;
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
          if (err instanceof RateLimitError) { stoppedEarly ??= err.message; return []; }
          errors.push({ project: p.name, error: errorMessage(err) });
          return [];
        }
      });

      const all = perProject.flat().sort((a, b) => b.created_at.localeCompare(a.created_at));
      const list = capList(all, args.limit);
      return {
        types: typeNames.length ? typeNames : "all",
        projects_searched: searched,
        ...(stoppedEarly ? { stopped_early: `${stoppedEarly} Results cover only the ${searched} projects searched before that.` } : {}),
        total_found: list.total,
        returned: list.returned,
        truncated: list.truncated,
        ...(errors.length ? { project_errors: errors } : {}),
        items: list.items,
      };
    },
  }),

  defineReadTool({
    name: "list_document_folders",
    title: "Browse Documents folders",
    description:
      "Shows a folder in the company Documents tool or a project's Documents tool: its subfolders and files. Omit path for the top level. Use it to see the existing structure before creating folders or copying documents in.",
    input: z.object({
      location: z.enum(["company", "project"]).optional().describe("'company' (default) or 'project'."),
      project_id: z.number().int().optional().describe("Required when location is 'project'."),
      path: z.string().optional().describe("Folder path below the root, e.g. '1. Project Management'. Omit for the top level."),
      limit: z.number().int().min(1).max(200).optional().describe("Max files to list (default 50)."),
    }),
    handler: async ({ location, project_id, path, limit }, ctx) => {
      const scope = destScope({ destination: location, destination_project_id: project_id });
      const tree = new FolderTree(await ctx.procore(), scope);
      const root = await tree.getRoot();
      const { folder, missing } = path ? await tree.resolve(path) : { folder: await tree.getFolder(root.id), missing: [] as string[] };
      if (missing.length) {
        throw new ToolError(
          `Folder not found: "${missing[0]}" does not exist inside "${folder.name_with_path}".`,
          `Existing subfolders there: ${(folder.folders ?? []).map((f) => f.name).join(", ") || "(none)"}`,
        );
      }
      const files = capList((folder.files ?? []).map((f) => ({ id: f.id, name: f.name, size: mb(f.size), updated_at: f.updated_at ?? null })), limit);
      return {
        location: scopeLabel(scope),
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
    name: "create_document_folders",
    title: "Create Documents folders",
    description:
      "Creates folder structures in the company Documents tool (default) or a project's Documents tool, e.g. 'Handover/Fire/Certificates' for a handover, claim or audit pack. " +
      "Paths are created level by level; existing folders are reused, never duplicated. Does not move, rename or delete anything.",
    input: z.object({
      paths: z.array(z.string().min(1)).min(1).max(60).describe("Folder paths below the root. Parent folders are created automatically."),
      ...destinationFields,
    }),
    maxItems: MAX_FOLDERS_PER_CALL,
    destructive: false,
    preview: async (args, ctx) => {
      const scope = destScope(args);
      const tree = new FolderTree(await ctx.procore(), scope);
      await tree.getRoot();
      const toCreate = new Set<string>();
      const existing: string[] = [];
      for (const p of args.paths) {
        const { folder, missing } = await tree.resolve(p);
        if (!missing.length) existing.push(folder.name_with_path);
        let prefix = folder.name_with_path;
        for (const m of missing) {
          prefix = `${prefix}/${m}`;
          toCreate.add(prefix);
        }
      }
      return {
        summary: `Create ${toCreate.size} new folder(s) in ${scopeLabel(scope)}.`,
        changes: { location: scopeLabel(scope), folders_to_create: [...toCreate], already_exist: existing },
        blockers: toCreate.size > MAX_FOLDERS_PER_CALL ? [`That would create ${toCreate.size} folders; the cap is ${MAX_FOLDERS_PER_CALL} per call. Split it up.`] : [],
        warnings: toCreate.size === 0 ? ["Everything already exists — nothing would be created."] : [],
      };
    },
    apply: async (args, ctx) => {
      const scope = destScope(args);
      const procore = await ctx.procore();
      const tree = new FolderTree(procore, scope);
      const created: string[] = [];
      const results: Array<{ path: string; folder_id: number | null; error: string | null }> = [];
      for (const p of args.paths) {
        try {
          const r = await tree.ensure(p);
          created.push(...r.created);
          results.push({ path: r.folder.name_with_path, folder_id: r.folder.id, error: null });
        } catch (err) {
          results.push({ path: p, folder_id: null, error: errorMessage(err) });
        }
      }
      const verify = new FolderTree(procore, scope);
      let confirmed = 0;
      for (const p of args.paths) if ((await verify.resolve(p)).missing.length === 0) confirmed++;
      return {
        summary: `Created ${created.length} folder(s) in ${scopeLabel(scope)}; ${confirmed} of ${args.paths.length} requested path(s) confirmed.`,
        fully_confirmed: confirmed === args.paths.length,
        results: { created, paths: results },
        ...(scope.kind === "project" ? { audit: { project_id: String(scope.projectId), entity_type: "project" as const } } : {}),
      };
    },
  }),

  defineWriteTool({
    name: "copy_documents",
    title: "Copy documents",
    description:
      "Copies any Procore document — project Documents files, company Documents files, correspondence attachments, or attachments on ANY record (RFIs, submittals, inspections, observations, punch items, daily logs…) — " +
      "into a folder in the company Documents tool (default) or a project's Documents tool. Originals are untouched. Missing destination folders are created. " +
      "A file whose name already exists in the destination folder is skipped, so re-running is safe. " +
      `Per-file limit ${MAX_FILE_BYTES / 1048576} MB; total per call ${MAX_TOTAL_BYTES / 1048576} MB. Use file_name to give copies clear names (e.g. prefix the project number).`,
    input: z.object({
      items: z.array(sourceSchema).min(1).max(MAX_COPY_PER_CALL).describe("Files to copy and the folder each one goes into."),
      ...destinationFields,
    }),
    maxItems: MAX_COPY_PER_CALL,
    destructive: false,
    preview: async (args, ctx) => {
      const scope = destScope(args);
      const { planned, totalBytes } = await planCopies(ctx, args.items, scope);
      const blockers = planned.filter((p) => p.error).map((p) => `Item ${p.index + 1}: ${p.error}`);
      if (totalBytes > MAX_TOTAL_BYTES) blockers.push(`Total size ${mb(totalBytes)} exceeds ${MAX_TOTAL_BYTES / 1048576} MB per call — split into smaller batches.`);
      const skipped = planned.filter((p) => p.already_exists);
      const newFolders = [...new Set(planned.filter((p) => p.folders_to_create.length).map((p) => p.destination))];
      return {
        summary: `Copy ${planned.length - skipped.length} file(s) (${mb(totalBytes) ?? "size unknown"}) into ${scopeLabel(scope)}.`,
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
    apply: async (args, ctx) => {
      const scope = destScope(args);
      const procore = await ctx.procore();
      const { planned, totalBytes, tree } = await planCopies(ctx, args.items, scope);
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
          const created = await tree.createFile(folder.id, name, bytes, contentType, `Copied by Holdpoint from ${p.source!.origin}`);
          results.push({ item: p.index + 1, name, folder: folder.name_with_path, status: "copied", file_id: created?.id });
        } catch (err) {
          results.push({ item: p.index + 1, name, folder: p.destination, status: "failed", error: errorMessage(err) });
        }
        await sleep(400);
      }

      const verify = new FolderTree(procore, scope);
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
        summary: `${scopeLabel(scope)}: copied ${results.filter((r) => r.status === "copied").length}, skipped ${results.filter((r) => r.status === "skipped").length}, failed ${results.filter((r) => r.status === "failed").length}. ${ok} of ${results.length} confirmed.`,
        fully_confirmed: ok === results.length,
        results,
        ...(scope.kind === "project" ? { audit: { project_id: String(scope.projectId), entity_type: "project" as const } } : {}),
      };
    },
  }),
];
