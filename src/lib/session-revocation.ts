// ─── Session revocation ───────────────────────────────────────────────────────
// holdpoint_user_sessions.valid_after (supabase/migrations/20261223000001_*):
// every web session for that Procore user that signed in before this time is
// rejected. Website Disconnect sets it (signs the user out of the website on
// all their browsers; the Claude connector is untouched). Admins can set it
// by hand to force a fresh sign-in.
//
// Lookups are cached per instance for CACHE_TTL_MS, so a revocation reaches
// every server instance within that time (the instance that handled the
// Disconnect sees it at once).
//
// Failure policy: if the table doesn't exist yet (migration not run) sessions
// are not revocable and a warning is logged. Any other read error fails
// closed for that request (the session is treated as invalid for now but its
// cookie is kept, so it works again once Supabase answers).

import { createClient } from "@supabase/supabase-js";
import type { Session } from "@/lib/session";

const CACHE_TTL_MS = 60 * 1000;
const MAX_ENTRIES = 1000;
const cache = new Map<string, { validAfter: number | null; until: number }>();
let warnedMissingTable = false;

function supabase() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

const keyOf = (companyId: string, userId: string) => `${companyId}:${userId}`;

function isMissingTable(err: { code?: string; message?: string }): boolean {
  return err.code === "42P01" || err.code === "PGRST205" || /holdpoint_user_sessions/.test(err.message ?? "") && /does not exist|schema cache/.test(err.message ?? "");
}

/** valid_after in ms, null if none; throws on a read error other than a missing table. */
async function validAfter(companyId: string, userId: string): Promise<number | null> {
  const key = keyOf(companyId, userId);
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.validAfter;

  const { data, error } = await supabase()
    .from("holdpoint_user_sessions")
    .select("valid_after")
    .eq("company_id", companyId)
    .eq("user_id", userId)
    .maybeSingle();

  let value: number | null;
  if (error) {
    if (!isMissingTable(error)) throw new Error(`holdpoint_user_sessions read failed: ${error.message}`);
    if (!warnedMissingTable) {
      console.warn("[session-revocation] holdpoint_user_sessions table missing — run the 20261223000001 migration. Sessions can't be revoked until then.");
      warnedMissingTable = true;
    }
    value = null;
  } else {
    value = data?.valid_after ? new Date(data.valid_after as string).getTime() : null;
  }
  if (cache.size >= MAX_ENTRIES) cache.clear();
  cache.set(key, { validAfter: value, until: Date.now() + CACHE_TTL_MS });
  return value;
}

/** True if the session hasn't been revoked. Never throws (fails closed on read errors). */
export async function sessionNotRevoked(s: Session): Promise<boolean> {
  try {
    const va = await validAfter(s.companyId, s.userId);
    return va === null || s.authAt >= va;
  } catch (err) {
    console.error("[session-revocation]", err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Sign this user out of every web session that started before now.
 * Returns false if it couldn't be recorded. Never throws.
 */
export async function revokeSessionsBefore(companyId: string, userId: string, at = Date.now()): Promise<boolean> {
  try {
    const { error } = await supabase()
      .from("holdpoint_user_sessions")
      .upsert(
        { company_id: companyId, user_id: userId, valid_after: new Date(at).toISOString(), updated_at: new Date().toISOString() },
        { onConflict: "company_id,user_id" },
      );
    if (error) {
      console.error("[session-revocation] revoke failed:", error.message);
      return false;
    }
    cache.set(keyOf(companyId, userId), { validAfter: at, until: Date.now() + CACHE_TTL_MS });
    return true;
  } catch (err) {
    console.error("[session-revocation] revoke threw:", err);
    return false;
  }
}

/** Test hook. */
export function _resetRevocationCache(): void {
  cache.clear();
  warnedMissingTable = false;
}
