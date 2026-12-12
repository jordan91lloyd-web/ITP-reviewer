// ─── Outstanding work: overdue items and ball in court ───────────────────────
//   get_outstanding_items — open RFIs, submittals, observations and
//   correspondence across projects, with who has to act next, how overdue
//   each item is, and a flag when that person is no longer on the project.
// Read-only.

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { capList } from "../core/result";
import { errorMessage, mapLimit, norm, resolveProjects } from "./shared";

type ItemType = "rfi" | "submittal" | "observation" | "correspondence";
const ALL_TYPES: ItemType[] = ["rfi", "submittal", "observation", "correspondence"];

interface Person { id?: number; name?: string; login?: string | null }

export interface Outstanding {
  type: ItemType;
  project_id: number;
  project: string;
  id: number;
  number: string | null;
  title: string | null;
  status: string | null;
  due_date: string | null;
  days_overdue: number | null;
  ball_in_court: string[];
  assignees: string[];
  flags: string[];
}

/** Whole days past due (negative = not yet due), using the date part only. */
export function daysOverdue(due: string | null | undefined, today = new Date()): number | null {
  if (!due) return null;
  const d = Date.parse(due.slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(d)) return null;
  const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((t - d) / 86_400_000);
}

/** "Kara Moeller (SRH Architecture)" → "Kara Moeller". */
function personName(p: Person | null | undefined): string | null {
  if (!p?.name) return null;
  return p.name.replace(/\s*\([^)]*\)\s*$/, "").trim() || null;
}

function personKeys(p: Person | null | undefined): string[] {
  if (!p) return [];
  return [p.id ? `id:${p.id}` : "", p.login ? `login:${norm(p.login)}` : "", personName(p) ? `name:${norm(personName(p))}` : ""].filter(Boolean);
}

async function fetchProjectItems(ctx: ToolContext, projectId: number, project: string, types: ItemType[]) {
  const procore = await ctx.procore();
  const out: Array<Outstanding & { _people: Person[] }> = [];
  const base = (type: ItemType, id: number) => ({ type, project_id: projectId, project, id, flags: [] as string[] });

  if (types.includes("rfi")) {
    const { items } = await procore.getAllPages<{
      id: number; number: string | null; full_number?: string | null; subject: string | null; status: string | null; due_date: string | null;
      ball_in_court: Person | null; ball_in_courts?: Person[] | null; assignees?: Person[] | null;
    }>(`/rest/v1.0/projects/${projectId}/rfis`, { query: { "filters[status]": "open" }, maxPages: 10 });
    for (const r of items) {
      const bic = (r.ball_in_courts?.length ? r.ball_in_courts : r.ball_in_court ? [r.ball_in_court] : []) as Person[];
      out.push({
        ...base("rfi", r.id),
        number: r.full_number ?? r.number,
        title: r.subject,
        status: r.status,
        due_date: r.due_date,
        days_overdue: daysOverdue(r.due_date),
        ball_in_court: bic.map(personName).filter(Boolean) as string[],
        assignees: (r.assignees ?? []).map(personName).filter(Boolean) as string[],
        _people: bic,
      });
    }
  }

  if (types.includes("submittal")) {
    const { items } = await procore.getAllPages<{
      id: number; formatted_number?: string | null; number: string | null; title: string | null; status: { name?: string } | null;
      due_date: string | null; closed_at: string | null; ball_in_court?: Person[] | null;
    }>(`/rest/v1.1/projects/${projectId}/submittals`, { maxPages: 10 });
    for (const s of items) {
      const status = s.status?.name ?? null;
      if (s.closed_at || /closed|approved|void/i.test(status ?? "")) continue;
      const bic = (s.ball_in_court ?? []) as Person[];
      out.push({
        ...base("submittal", s.id),
        number: s.formatted_number ?? s.number,
        title: s.title,
        status,
        due_date: s.due_date,
        days_overdue: daysOverdue(s.due_date),
        ball_in_court: bic.map(personName).filter(Boolean) as string[],
        assignees: [],
        _people: bic,
      });
    }
  }

  if (types.includes("observation")) {
    const { items } = await procore.getAllPages<{
      id: number; number: string | null; name: string | null; status: string | null; due_date: string | null; assignees?: Person[] | null; assignee?: Person | null;
    }>("/rest/v1.0/observations/items", { query: { project_id: projectId }, maxPages: 10 });
    for (const o of items) {
      if (/closed|void/i.test(o.status ?? "")) continue;
      const people = (o.assignees?.length ? o.assignees : o.assignee ? [o.assignee] : []) as Person[];
      out.push({
        ...base("observation", o.id),
        number: o.number,
        title: o.name,
        status: o.status,
        due_date: o.due_date,
        days_overdue: daysOverdue(o.due_date),
        ball_in_court: people.map(personName).filter(Boolean) as string[],
        assignees: people.map(personName).filter(Boolean) as string[],
        _people: people,
      });
    }
  }

  if (types.includes("correspondence")) {
    const { items } = await procore.getAllPages<{
      id: number; position: string | number | null; title: string | null; status: string | null; due_date: string | null; closed_at: string | null;
      assignees?: Person[] | null; generic_tool?: { title: string } | null;
    }>(`/rest/v1.0/projects/${projectId}/correspondence_type_items`, { maxPages: 10 });
    for (const c of items) {
      if (c.closed_at || /closed|void/i.test(c.status ?? "") || !c.due_date) continue; // only items with a due date are "outstanding"
      const people = (c.assignees ?? []) as Person[];
      out.push({
        ...base("correspondence", c.id),
        number: c.position != null ? String(c.position) : null,
        title: `${c.generic_tool?.title?.trim() ? `[${c.generic_tool.title.trim()}] ` : ""}${c.title ?? ""}`,
        status: c.status,
        due_date: c.due_date,
        days_overdue: daysOverdue(c.due_date),
        ball_in_court: people.map(personName).filter(Boolean) as string[],
        assignees: people.map(personName).filter(Boolean) as string[],
        _people: people,
      });
    }
  }
  return out;
}

export const workTools = [
  defineReadTool({
    name: "get_outstanding_items",
    title: "Outstanding items & ball in court",
    description:
      "Lists open RFIs, submittals, observations and correspondence (with due dates) across one, several or all active projects: who has the ball in court, the due date and days overdue. " +
      "Flags items whose ball-in-court person is no longer in the project's active directory (so the item may be sitting with nobody). " +
      "Filter by person (name or email) to see everything waiting on someone, and by overdue_only. Includes a summary by person and by type.",
    input: z.object({
      project_ids: z.array(z.number().int()).max(100).optional().describe("Projects to check. Omit for every active project."),
      types: z
        .array(z.enum(["rfi", "submittal", "observation", "correspondence"]))
        .optional()
        .describe("Item types to include (default all four)."),
      person: z.string().optional().describe("Only items where this person (name or email, partial match) has the ball in court or is assigned."),
      overdue_only: z.boolean().optional().describe("Only items past their due date."),
      check_directory: z.boolean().optional().describe("Flag ball-in-court people missing from the project's active directory (default true; one extra call per project)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max items to return (default 50); the summary always covers everything found."),
    }),
    handler: async (args, ctx) => {
      const projects = await resolveProjects(ctx, args.project_ids);
      const types = args.types?.length ? args.types : ALL_TYPES;
      const procore = await ctx.procore();
      const errors: Array<{ project: string; error: string }> = [];

      const perProject = await mapLimit(projects, 3, async (p) => {
        try {
          const items = await fetchProjectItems(ctx, p.id, p.name, types);
          if (args.check_directory !== false && items.length) {
            const { items: users } = await procore.getAllPages<{ id: number; email_address: string | null; name: string; is_active: boolean }>(
              `/rest/v1.0/projects/${p.id}/users`,
              { maxPages: 20 },
            );
            const active = new Set(
              users.filter((u) => u.is_active !== false).flatMap((u) => [`id:${u.id}`, u.email_address ? `login:${norm(u.email_address)}` : "", `name:${norm(u.name)}`]),
            );
            for (const it of items) {
              const missing = it._people.filter((person) => {
                const keys = personKeys(person);
                return keys.length > 0 && !keys.some((k) => active.has(k));
              });
              if (missing.length) it.flags.push(`ball in court with someone not in the active project directory: ${missing.map(personName).join(", ")}`);
            }
          }
          return items;
        } catch (err) {
          errors.push({ project: p.name, error: errorMessage(err) });
          return [];
        }
      });

      const who = args.person ? norm(args.person) : null;
      let all = perProject.flat();
      if (who) {
        all = all.filter((it) =>
          it._people.some((p) => norm(p.name).includes(who) || norm(p.login).includes(who)) || it.assignees.some((a) => norm(a).includes(who)),
        );
      }
      for (const it of all) {
        if (it.days_overdue !== null && it.days_overdue > 0) it.flags.push(`${it.days_overdue} day(s) overdue`);
        if (!it.ball_in_court.length && !it.assignees.length) it.flags.push("nobody assigned / ball in court");
      }
      if (args.overdue_only) all = all.filter((it) => (it.days_overdue ?? -1) > 0);
      all.sort((a, b) => (b.days_overdue ?? -1e9) - (a.days_overdue ?? -1e9));

      const byPerson = new Map<string, { open: number; overdue: number }>();
      for (const it of all) {
        for (const name of it.ball_in_court.length ? it.ball_in_court : ["(nobody)"]) {
          const row = byPerson.get(name) ?? { open: 0, overdue: 0 };
          row.open++;
          if ((it.days_overdue ?? 0) > 0) row.overdue++;
          byPerson.set(name, row);
        }
      }
      const byType = Object.fromEntries(
        types.map((t) => [t, { open: all.filter((i) => i.type === t).length, overdue: all.filter((i) => i.type === t && (i.days_overdue ?? 0) > 0).length }]),
      );

      const list = capList(all.map(({ _people: _p, ...rest }) => rest), args.limit);
      return {
        projects_checked: projects.length,
        filters: { types, person: args.person ?? null, overdue_only: !!args.overdue_only },
        summary: {
          total: list.total,
          overdue: all.filter((i) => (i.days_overdue ?? 0) > 0).length,
          flagged_missing_person: all.filter((i) => i.flags.some((f) => f.startsWith("ball in court with someone"))).length,
          by_type: byType,
          by_ball_in_court: [...byPerson.entries()]
            .sort((a, b) => b[1].overdue - a[1].overdue || b[1].open - a[1].open)
            .slice(0, 25)
            .map(([person, c]) => ({ person, ...c })),
        },
        returned: list.returned,
        truncated: list.truncated,
        ...(errors.length ? { project_errors: errors } : {}),
        items: list.items,
      };
    },
  }),
];
