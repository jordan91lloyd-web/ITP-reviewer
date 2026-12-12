// ─── People & directory tools ────────────────────────────────────────────────
//   get_project_team   — who holds which role on a project + directory summary
//   search_people      — find anyone in the company directory (verify email
//                        recipients, phone numbers, titles, companies)
//   directory_health   — duplicates, placeholder accounts, missing companies,
//                        role holders who are no longer active
// All read-only.

import { z } from "zod";
import type { ToolContext } from "../core/context";
import { defineReadTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { capList } from "../core/result";
import { errorMessage, mapLimit, norm } from "./shared";

interface ProjectRole {
  id: number;
  name: string | null;
  role: string;
  user_id: number | null;
  contact_id: number | null;
  is_active: boolean;
}

interface DirectoryUser {
  id: number;
  name: string;
  first_name?: string | null;
  last_name?: string | null;
  email_address: string | null;
  job_title: string | null;
  is_active: boolean;
  is_employee?: boolean;
  mobile_phone?: string | null;
  business_phone?: string | null;
  last_login_at?: string | null;
  vendor: { id: number; name: string } | null;
  permission_template?: { name: string } | null;
}

interface CompanyRef { id: number; name: string }

async function ownCompany(ctx: ToolContext): Promise<CompanyRef> {
  const procore = await ctx.procore();
  const companies = await procore.get<CompanyRef[]>("/rest/v1.0/companies");
  return companies.find((c) => c.id === ctx.companyId) ?? { id: ctx.companyId, name: "" };
}

async function projectUsers(ctx: ToolContext, projectId: number) {
  const procore = await ctx.procore();
  return (await procore.getAllPages<DirectoryUser>(`/rest/v1.0/projects/${projectId}/users`, { maxPages: 20 })).items;
}

async function companyUsers(ctx: ToolContext, search?: string) {
  const procore = await ctx.procore();
  return (
    await procore.getAllPages<DirectoryUser>("/rest/v1.3/companies/{company_id}/users", {
      query: search ? { "filters[search]": search } : {},
      maxPages: search ? 3 : 30,
    })
  ).items;
}

function shapePerson(u: DirectoryUser) {
  return {
    user_id: u.id,
    name: u.name,
    job_title: u.job_title || null,
    company: u.vendor?.name ?? null,
    email: u.email_address,
    mobile: u.mobile_phone || null,
    phone: u.business_phone || null,
    active: u.is_active,
    ...(u.last_login_at !== undefined ? { last_login: u.last_login_at } : {}),
    ...(u.permission_template?.name ? { permission_template: u.permission_template.name } : {}),
  };
}

// ── Directory health heuristics (exported for tests) ─────────────────────────

/** "Energy Wise Pty Ltd" and "Energywise" → same key. */
export function companyKey(name: string): string {
  return norm(name)
    .replace(/\b(pty|ltd|limited|co|company|group|australia|aust|nsw|inc|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

const PLACEHOLDER_WORDS = /^(office|admin|accounts?|sales|info|information|reception|support|engineer|team|enquiries|test|user)\b/i;

export type AccountFlag = { kind: "placeholder" | "system" | "shared_mailbox"; reason: string };

/**
 * Flags accounts that aren't a single identifiable person:
 *   placeholder    — the name isn't a person ("Office", "Information .")
 *   system         — integration accounts ("1breadcrumb-dmsa-786bba23")
 *   shared_mailbox — a real name but a shared address (sales@, admin@…)
 */
export function classifyAccount(u: { name: string; first_name?: string | null; last_name?: string | null; email_address?: string | null }): AccountFlag | null {
  const name = (u.name ?? "").trim();
  const last = (u.last_name ?? "").trim();
  if (!name) return { kind: "placeholder", reason: "no name" };
  if (/^[0-9a-z]+-[0-9a-z-]+-[0-9a-f]{6,}$/i.test(name)) return { kind: "system", reason: "integration/system account" };
  if (u.last_name !== undefined && u.last_name !== null && /^[.\-_\s]*$/.test(last)) return { kind: "placeholder", reason: "last name is blank or '.'" };
  if (/\s\.$/.test(name) || /^[^a-z]*$/i.test(name)) return { kind: "placeholder", reason: "name ends in '.' or has no letters" };
  if (PLACEHOLDER_WORDS.test(name)) return { kind: "placeholder", reason: `name looks like a shared account ("${name}")` };
  if (/^(info|admin|office|accounts|sales|reception|support|enquiries)@/i.test(u.email_address ?? "")) {
    return { kind: "shared_mailbox", reason: `uses a shared mailbox (${u.email_address})` };
  }
  return null;
}

export function findDuplicatePeople(users: DirectoryUser[]) {
  const byName = new Map<string, DirectoryUser[]>();
  const byEmail = new Map<string, DirectoryUser[]>();
  for (const u of users) {
    const n = norm(u.name);
    if (n) byName.set(n, [...(byName.get(n) ?? []), u]);
    const e = norm(u.email_address);
    if (e) byEmail.set(e, [...(byEmail.get(e) ?? []), u]);
  }
  const groups: Array<{ match: "same name" | "same email"; people: ReturnType<typeof shapePerson>[] }> = [];
  for (const [, list] of byName) if (list.length > 1) groups.push({ match: "same name", people: list.map(shapePerson) });
  for (const [, list] of byEmail) {
    if (list.length > 1 && new Set(list.map((u) => norm(u.name))).size > 1) groups.push({ match: "same email", people: list.map(shapePerson) });
  }
  return groups;
}

export function findDuplicateCompanies(users: DirectoryUser[]) {
  const byKey = new Map<string, Map<number, string>>();
  for (const u of users) {
    if (!u.vendor) continue;
    const k = companyKey(u.vendor.name);
    if (!k) continue;
    const m = byKey.get(k) ?? new Map<number, string>();
    m.set(u.vendor.id, u.vendor.name);
    byKey.set(k, m);
  }
  return [...byKey.values()].filter((m) => m.size > 1).map((m) => [...m.entries()].map(([id, name]) => ({ vendor_id: id, name })));
}

// ── Tools ────────────────────────────────────────────────────────────────────

export const peopleTools = [
  defineReadTool({
    name: "get_project_team",
    title: "Get a project's team",
    description:
      "Returns a project's team: who holds each project role (Project Manager, Site Manager, Superintendent, Contracts Administrator…) and your own company's staff on the project with job titles, plus a head-count of the project directory by company. " +
      "Use for org charts, 'who is the PM on X', or checking who should receive something. For the full directory use procore_get on /rest/v1.0/projects/{id}/users.",
    input: z.object({
      project_id: z.number().int().describe("Procore project id (from list_projects)."),
      include_company_counts: z.boolean().optional().describe("Include head-count per company in the project directory (default true)."),
    }),
    handler: async ({ project_id, include_company_counts }, ctx) => {
      const procore = await ctx.procore();
      const [roles, users, own] = await Promise.all([
        procore.getAllPages<ProjectRole>("/rest/v1.0/project_roles", { query: { project_id }, maxPages: 5 }).then((r) => r.items),
        projectUsers(ctx, project_id),
        ownCompany(ctx),
      ]);
      const usersById = new Map(users.map((u) => [u.id, u]));

      const byRole = new Map<string, Array<Record<string, unknown>>>();
      for (const r of roles.filter((x) => x.is_active && (x.user_id || x.name))) {
        const u = r.user_id ? usersById.get(r.user_id) : undefined;
        const entry = u
          ? { name: u.name, company: u.vendor?.name ?? null, email: u.email_address, mobile: u.mobile_phone || null }
          : { name: r.name, note: "not in the active project directory" };
        byRole.set(r.role, [...(byRole.get(r.role) ?? []), entry]);
      }

      const ownStaff = users
        .filter((u) => u.vendor && (u.vendor.id === own.id || norm(u.vendor.name) === norm(own.name)))
        .map((u) => ({ name: u.name, job_title: u.job_title || null, email: u.email_address, mobile: u.mobile_phone || null }))
        .sort((a, b) => a.name.localeCompare(b.name));

      const counts = new Map<string, number>();
      for (const u of users) counts.set(u.vendor?.name ?? "(no company)", (counts.get(u.vendor?.name ?? "(no company)") ?? 0) + 1);

      return {
        project_id,
        roles: Object.fromEntries([...byRole.entries()].sort(([a], [b]) => a.localeCompare(b))),
        unfilled_roles_note: byRole.size ? null : "No project roles are set on this project in Procore.",
        own_company: own.name || null,
        own_company_staff: ownStaff,
        directory_size: users.length,
        ...(include_company_counts === false
          ? {}
          : {
              companies: [...counts.entries()]
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                .map(([company, people]) => ({ company, people })),
            }),
      };
    },
  }),

  defineReadTool({
    name: "search_people",
    title: "Find people in the directory",
    description:
      "Finds people in the company directory by name, email or company, returning job title, company, email, mobile and whether the account is active. " +
      "Use it to confirm who someone is before emailing them, find contact details, or check a person's company. Optionally lists the projects each match is on.",
    input: z.object({
      query: z.string().min(2).describe("Name, email or company to search for, e.g. 'Kara Moeller', 'srh', or 'kara@'."),
      include_projects: z.boolean().optional().describe("Also list each match's projects (max 5 matches; extra calls)."),
      include_inactive: z.boolean().optional().describe("Include inactive users (default false)."),
      limit: z.number().int().min(1).max(100).optional().describe("Max people to return (default 20)."),
    }),
    handler: async ({ query, include_projects, include_inactive, limit }, ctx) => {
      const procore = await ctx.procore();
      let users = await companyUsers(ctx, query);
      // Procore's search covers names/emails; also match company names locally.
      if (users.length === 0) {
        const q = norm(query);
        users = (await companyUsers(ctx)).filter(
          (u) => norm(u.name).includes(q) || norm(u.email_address).includes(q) || norm(u.vendor?.name).includes(q),
        );
      }
      if (!include_inactive) users = users.filter((u) => u.is_active);
      const list = capList(users.map(shapePerson), limit ?? 20);

      let people: Array<Record<string, unknown>> = list.items;
      if (include_projects) {
        people = await mapLimit(list.items, 3, async (p, i) => {
          if (i >= 5) return p;
          try {
            const { items } = await procore.getAllPages<{ project?: { id: number; name: string }; project_name?: string; role?: string | null; name?: string }>(
              `/rest/v1.0/companies/{company_id}/users/${p.user_id}/project_assignments`,
              { maxPages: 3 },
            );
            return { ...p, projects: items.map((a) => a.project?.name ?? a.project_name ?? a.name ?? null).filter(Boolean) };
          } catch (err) {
            return { ...p, projects_error: errorMessage(err) };
          }
        });
      }
      return { query, total_found: list.total, returned: list.returned, truncated: list.truncated, people };
    },
  }),

  defineReadTool({
    name: "directory_health",
    title: "Directory health check",
    description:
      "Checks the company directory (or one project's directory) for clean-up issues: duplicate people (same name or same email), the same company listed under different names, placeholder/shared accounts ('Office', 'Information .'), people with no company, and — for a project — role holders who are no longer in the active directory. Read-only; reports only.",
    input: z.object({
      project_id: z.number().int().optional().describe("Check one project's directory. Omit to check the whole company directory."),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows per issue type (default 50)."),
    }),
    handler: async ({ project_id, limit }, ctx) => {
      const users = project_id ? await projectUsers(ctx, project_id) : await companyUsers(ctx);
      if (!users.length) throw new ToolError("The directory came back empty — check the project id and your Procore permissions.");
      const active = users.filter((u) => u.is_active !== false);

      const duplicates = findDuplicatePeople(active);
      const duplicateCompanies = findDuplicateCompanies(active);
      const flagged = active.map((u) => ({ u, flag: classifyAccount(u) })).filter((x) => x.flag);
      const ofKind = (k: AccountFlag["kind"]) =>
        flagged.filter((x) => x.flag!.kind === k).map((x) => ({ ...shapePerson(x.u), reason: x.flag!.reason }));
      const placeholders = ofKind("placeholder");
      const systemAccounts = ofKind("system");
      const sharedMailboxes = ofKind("shared_mailbox");
      const noCompany = active.filter((u) => !u.vendor).map(shapePerson);

      let staleRoles: Array<Record<string, unknown>> = [];
      if (project_id) {
        const procore = await ctx.procore();
        const roles = (await procore.getAllPages<ProjectRole>("/rest/v1.0/project_roles", { query: { project_id }, maxPages: 5 })).items;
        const activeIds = new Set(active.map((u) => u.id));
        staleRoles = roles
          .filter((r) => r.is_active && r.user_id && !activeIds.has(r.user_id))
          .map((r) => ({ role: r.role, name: r.name, user_id: r.user_id, issue: "holds a project role but is not in the active project directory" }));
      }

      return {
        scope: project_id ? `project ${project_id}` : "company directory",
        people_checked: active.length,
        summary: {
          duplicate_people_groups: duplicates.length,
          duplicate_companies: duplicateCompanies.length,
          placeholder_accounts: placeholders.length,
          system_accounts: systemAccounts.length,
          shared_mailbox_users: sharedMailboxes.length,
          people_without_company: noCompany.length,
          ...(project_id ? { stale_role_holders: staleRoles.length } : {}),
        },
        duplicate_people: capList(duplicates, limit).items,
        duplicate_companies: capList(duplicateCompanies, limit).items,
        placeholder_accounts: capList(placeholders, limit).items,
        system_accounts: capList(systemAccounts, limit).items,
        shared_mailbox_users: capList(sharedMailboxes, limit).items,
        people_without_company: capList(noCompany, limit).items,
        ...(project_id ? { stale_role_holders: staleRoles } : {}),
      };
    },
  }),
];
