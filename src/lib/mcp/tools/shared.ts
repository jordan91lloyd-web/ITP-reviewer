// ─── Shared helpers for tool modules ─────────────────────────────────────────

import type { ProcoreProject } from "@/lib/procore";
import type { ToolContext } from "../core/context";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs fn over items with at most `concurrency` in flight; preserves order. */
export async function mapLimit<T, R>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(concurrency, 1), items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export interface ProjectRef { id: number; name: string; number: string | null }

/** Active projects (or a specific set by id), as small refs. */
export async function resolveProjects(ctx: ToolContext, projectIds?: number[], includeInactive = false): Promise<ProjectRef[]> {
  const procore = await ctx.procore();
  const { items } = await procore.getAllPages<ProcoreProject>("/rest/v1.0/projects", { maxPages: 10 });
  const refs = items.map((p) => ({
    id: p.id,
    name: p.display_name || p.name,
    number: p.project_number ?? null,
    active: p.active,
  }));
  if (projectIds?.length) {
    const wanted = new Set(projectIds);
    return refs.filter((p) => wanted.has(p.id)).map(({ active: _a, ...r }) => r);
  }
  return refs.filter((p) => includeInactive || p.active).map(({ active: _a, ...r }) => r);
}

/** Lower-cased, whitespace-collapsed — for forgiving name comparisons. */
export function norm(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Strips HTML tags/entities from Procore rich-text fields. */
export function plainText(html: string | null | undefined, max = 400): string | null {
  if (!html) return null;
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text || null;
}
