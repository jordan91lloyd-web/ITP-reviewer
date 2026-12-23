// ─── Session revocation ───────────────────────────────────────────────────────
// Two server-side switches (supabase/migrations/20261223000001_*):
//
//   holdpoint_revoked_sessions (sid)  — one browser session. Website
//     Disconnect records its sid, so that browser AND any copy of its cookie
//     stop working. The user's other browsers and the Claude connector are
//     untouched.
//   holdpoint_user_sessions.valid_after — admin "sign out everywhere": every
//     web session for that user that signed in before this time is rejected.
//
// Lookups are cached per instance for CACHE_TTL_MS, so a revocation reaches
// every server instance within that time (the instance that handled the
// Disconnect sees it at once).
//
// Failure policy (the goal is staying signed in): a read error uses the last
// answer this instance saw, or allows the session if it has none. Only a
// definite revocation rejects a session. If the tables don't exist yet
// (migration not run) nothing is revocable and a warning is logged.

import { createClient } from "@supabase/supabase-js";
import type { Session } from "@/lib/session";

const CACHE_TTL_MS = 60 * 1000;
const MAX_ENTRIES = 2000;

/** key → { revoked?, until } ; `until` only governs freshness, the value is kept as last-known. */
const userCache = new Map<string, { validAfter: number | null; until: number }>();
const sidCache = new Map<string, { revoked: boolean; until: number }>();
let warnedMissingTable = false;

function supabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

const userKey = (s: { companyId: string; userId: string }) => `${s.companyId}:${s.userId}`;

function isMissingTable(err: { code?: string; message?: string }): boolean {
  const m = err.message ?? "";
  return err.code === "42P01" || err.code === "PGRST205" || (/holdpoint_(user|revoked)_sessions/.test(m) && /does not exist|schema cache/.test(m));
}

function warnMissing() {
  if (warnedMissingTable) return;
  warnedMissingTable = true;
  console.warn("[session-revocation] revocation tables missing — run the 20261223000001 migration. Sessions can't be revoked until then.");
}

function bound<K, V>(m: Map<K, V>) {
  if (m.size >= MAX_ENTRIES) m.clear();
}

/** valid_after (ms) for the user, null if none. Undefined if unknown (read failed, nothing cached). */
async function userValidAfter(s: Session): Promise<number | null | undefined> {
  const key = userKey(s);
  const hit = userCache.get(key);
  if (hit && hit.until > Date.now()) return hit.validAfter;
  try {
    const { data, error } = await supabase()
      .from("holdpoint_user_sessions")
      .select("valid_after")
      .eq("company_id", s.companyId)
      .eq("user_id", s.userId)
      .maybeSingle();
    let value: number | null;
    if (error) {
      if (!isMissingTable(error)) throw new Error(error.message);
      warnMissing();
      value = null;
    } else {
      value = data?.valid_after ? new Date(data.valid_after as string).getTime() : null;
    }
    bound(userCache);
    userCache.set(key, { validAfter: value, until: Date.now() + CACHE_TTL_MS });
    return value;
  } catch (err) {
    console.error("[session-revocation] user lookup failed:", err instanceof Error ? err.message : err);
    return hit ? hit.validAfter : undefined;
  }
}

/** Whether this sid has been revoked. Undefined if unknown. */
async function sidRevoked(sid: string): Promise<boolean | undefined> {
  const hit = sidCache.get(sid);
  if (hit && hit.until > Date.now()) return hit.revoked;
  try {
    const { data, error } = await supabase()
      .from("holdpoint_revoked_sessions")
      .select("sid")
      .eq("sid", sid)
      .maybeSingle();
    let revoked: boolean;
    if (error) {
      if (!isMissingTable(error)) throw new Error(error.message);
      warnMissing();
      revoked = false;
    } else {
      revoked = !!data;
    }
    bound(sidCache);
    // A revoked sid stays revoked: cache that answer for the life of the instance.
    sidCache.set(sid, { revoked, until: revoked ? Number.MAX_SAFE_INTEGER : Date.now() + CACHE_TTL_MS });
    return revoked;
  } catch (err) {
    console.error("[session-revocation] sid lookup failed:", err instanceof Error ? err.message : err);
    return hit ? hit.revoked : undefined;
  }
}

/** True unless the session has definitely been revoked. Never throws. */
export async function sessionNotRevoked(s: Session): Promise<boolean> {
  const [va, revoked] = await Promise.all([userValidAfter(s), sidRevoked(s.sid)]);
  if (revoked === true) return false;
  if (typeof va === "number" && s.authAt < va) return false;
  return true;
}

/** Revoke one browser session (Disconnect). Returns false if it couldn't be recorded. Never throws. */
export async function revokeSession(s: Session): Promise<boolean> {
  sidCache.set(s.sid, { revoked: true, until: Number.MAX_SAFE_INTEGER });
  try {
    const { error } = await supabase()
      .from("holdpoint_revoked_sessions")
      .upsert(
        { sid: s.sid, company_id: s.companyId, user_id: s.userId, revoked_at: new Date().toISOString() },
        { onConflict: "sid" },
      );
    if (error) {
      if (isMissingTable(error)) warnMissing();
      else console.error("[session-revocation] revoke failed:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[session-revocation] revoke threw:", err);
    return false;
  }
}

/**
 * Admin: sign this user out of every web session that started before `at`.
 * (Not wired to any UI; also settable in SQL — see the migration.) Never throws.
 */
export async function revokeAllSessionsBefore(companyId: string, userId: string, at = Date.now()): Promise<boolean> {
  try {
    const { error } = await supabase()
      .from("holdpoint_user_sessions")
      .upsert(
        { company_id: companyId, user_id: userId, valid_after: new Date(at).toISOString(), updated_at: new Date().toISOString() },
        { onConflict: "company_id,user_id" },
      );
    if (error) {
      console.error("[session-revocation] revoke-all failed:", error.message);
      return false;
    }
    userCache.set(userKey({ companyId, userId }), { validAfter: at, until: Date.now() + CACHE_TTL_MS });
    return true;
  } catch (err) {
    console.error("[session-revocation] revoke-all threw:", err);
    return false;
  }
}

/** Test hook. */
export function _resetRevocationCache(): void {
  userCache.clear();
  sidCache.clear();
  warnedMissingTable = false;
}
