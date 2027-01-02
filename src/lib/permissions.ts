// ─── SaaS Permissions ──────────────────────────────────────────────────────────
// Central module registry and permission checking for Holdpoint.
//
// Identity: Procore email (user.login)
// Levels:   none < view < edit < admin
// The owner (saas_users.is_super_admin) has everything. Everyone else who can
// log in has what EVERYONE (below) says. There is no per-user screen.
//
// ── Supabase tables ──
// Only saas_users is read (for the owner flag; a row is written at each login).
// saas_permissions, saas_permission_audit and the templates table are left in
// Supabase but unused since Jan 2027.
//
// CREATE TABLE saas_users (
//   id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
//   company_id      text NOT NULL,
//   procore_user_id text,
//   email           text NOT NULL,
//   name            text,
//   first_login     timestamptz,
//   last_login      timestamptz,
//   is_super_admin  boolean NOT NULL DEFAULT false,
//   created_at      timestamptz NOT NULL DEFAULT now(),
//   UNIQUE(company_id, email)
// );
// ALTER TABLE saas_users ENABLE ROW LEVEL SECURITY;
//
// CREATE TABLE saas_permissions (
//   id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
//   company_id   text NOT NULL,
//   user_email   text NOT NULL,
//   module_key   text NOT NULL,
//   access_level text NOT NULL DEFAULT 'none',
//   updated_at   timestamptz NOT NULL DEFAULT now(),
//   updated_by   text,
//   UNIQUE(company_id, user_email, module_key)
// );
// ALTER TABLE saas_permissions ENABLE ROW LEVEL SECURITY;
//
// CREATE TABLE saas_permission_audit (
//   id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
//   company_id   text NOT NULL,
//   target_email text NOT NULL,
//   module_key   text NOT NULL,
//   old_level    text,
//   new_level    text NOT NULL,
//   changed_by   text NOT NULL,
//   changed_at   timestamptz NOT NULL DEFAULT now()
// );
// ALTER TABLE saas_permission_audit ENABLE ROW LEVEL SECURITY;
//
// -- Seed super admin
// INSERT INTO saas_users (company_id, email, name, is_super_admin)
// VALUES ('598134325535477', 'jordan@fleekconstructions.au', 'Jordan', true)
// ON CONFLICT (company_id, email) DO UPDATE SET is_super_admin = true;

import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
);

// ── Access levels (ordered) ───────────────────────────────────────────────────

export const ACCESS_LEVELS = ["none", "view", "edit", "admin"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

function levelIndex(level: string): number {
  const idx = ACCESS_LEVELS.indexOf(level as AccessLevel);
  return idx === -1 ? 0 : idx; // unknown → none
}

/** Returns true if `userLevel` meets or exceeds `required`. */
export function meetsLevel(userLevel: string, required: AccessLevel): boolean {
  return levelIndex(userLevel) >= levelIndex(required);
}

// ── Module registry ───────────────────────────────────────────────────────────
// Add new modules here. A module not named in EVERYONE below is the owner's only.

export interface ModuleDef {
  key: string;
  label: string;
  description: string;
  /** Dashboard tab key (if this module maps to a tab). Null for non-tab modules. */
  tabKey: string | null;
}

export const MODULES: ModuleDef[] = [
  { key: "itp_reviews",        label: "ITP Reviews",      description: "ITP scoring, review, and score overrides",   tabKey: "itp_reviews" },
  { key: "admin",              label: "Admin",            description: "User and document management",                tabKey: null },
  { key: "audit",              label: "Audit Log",        description: "System audit trail",                          tabKey: null },
  { key: "cost_reports",       label: "Cost Reports",     description: "Monthly cost reports captured from Procore and kept in Holdpoint", tabKey: "cost_reports" },
];

export const MODULE_KEYS = MODULES.map(m => m.key);

// Map dashboard tab key → module key (for tab gating)
export const TAB_TO_MODULE: Record<string, string> = {};
for (const m of MODULES) {
  if (m.tabKey) TAB_TO_MODULE[m.tabKey] = m.key;
}

// ── Who gets what ────────────────────────────────────────────────────────────
// There is no per-user permission screen (removed Jan 2027). Who may log in at
// all is decided by the login policy (lib/access-policy.ts): the email
// allowlist and membership of the company in Procore. Inside Holdpoint:
//   • the owner (saas_users.is_super_admin) has admin on every module;
//   • everyone else has exactly what EVERYONE says, and nothing else.
// To open a module to everyone who can log in, add it to EVERYONE.

export const EVERYONE: Readonly<Record<string, AccessLevel>> = {
  itp_reviews: "edit",
};

/** The access level a user has on a module. Pure. */
export function levelFor(isOwner: boolean, moduleKey: string): AccessLevel {
  if (isOwner) return "admin";
  return EVERYONE[moduleKey] ?? "none";
}

interface SaasUser {
  email: string;
  name: string | null;
  is_super_admin: boolean;
}

export interface UserPermissions {
  user: SaasUser;
  permissions: Record<string, AccessLevel>; // module_key → level
}

/** Is this email the owner? False when there is no such user or the lookup fails (fail closed). */
async function isOwner(companyId: string, email: string): Promise<{ owner: boolean; name: string | null }> {
  try {
    const { data } = await supabase
      .from("saas_users")
      .select("name, is_super_admin")
      .eq("company_id", companyId)
      .eq("email", email.toLowerCase().trim())
      .maybeSingle();
    return { owner: data?.is_super_admin === true, name: data?.name ?? null };
  } catch {
    return { owner: false, name: null };
  }
}

/** A user and their level on every module. */
export async function getUserPermissions(companyId: string, email: string): Promise<UserPermissions> {
  const normalEmail = email.toLowerCase().trim();
  const { owner, name } = await isOwner(companyId, normalEmail);
  const permissions: Record<string, AccessLevel> = {};
  for (const m of MODULES) permissions[m.key] = levelFor(owner, m.key);
  return { user: { email: normalEmail, name, is_super_admin: owner }, permissions };
}

/**
 * Checks if a user has at least `required` access to `moduleKey`.
 * What everyone gets needs no lookup; anything more needs the owner flag,
 * and a failed lookup counts as not the owner (fail closed).
 */
export async function checkPermission(
  companyId: string,
  email: string,
  moduleKey: string,
  required: AccessLevel,
): Promise<boolean> {
  if (meetsLevel(levelFor(false, moduleKey), required)) return true;
  const { owner } = await isOwner(companyId, email);
  return meetsLevel(levelFor(owner, moduleKey), required);
}

/**
 * Upserts a user record on login. Creates the record if it doesn't exist.
 * Never throws.
 */
export async function upsertSaasUser(
  companyId: string,
  procoreUserId: string,
  email: string,
  name: string,
): Promise<void> {
  try {
    const normalEmail = email.toLowerCase().trim();
    const now = new Date().toISOString();

    const { data: existing } = await supabase
      .from("saas_users")
      .select("id, first_login")
      .eq("company_id", companyId)
      .eq("email", normalEmail)
      .single();

    if (existing) {
      // Update last_login and name
      await supabase
        .from("saas_users")
        .update({ last_login: now, name, procore_user_id: procoreUserId })
        .eq("id", existing.id);
    } else {
      // Insert new user — defaults to no permissions, not super admin
      await supabase
        .from("saas_users")
        .insert({
          company_id: companyId,
          procore_user_id: procoreUserId,
          email: normalEmail,
          name,
          first_login: now,
          last_login: now,
          is_super_admin: false,
        });
    }
  } catch (err) {
    console.error("[permissions] upsertSaasUser error:", err);
  }
}

// ── Resolve user email from access token ──────────────────────────────────────
// Used by API routes to identify the caller.

import { verifiedEmailForToken } from "@/lib/verified-identity";

/**
 * Resolves the caller's email from their Procore access token via /me (cached).
 * Returns null if not authenticated or on error.
 * SECURITY: never trusts the client-controlled holdpoint_user_email cookie.
 */
export async function resolveCallerEmail(accessToken: string): Promise<string | null> {
  return verifiedEmailForToken(accessToken);
}
