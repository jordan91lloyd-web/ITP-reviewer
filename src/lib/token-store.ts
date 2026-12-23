// ─── Procore Token Store ───────────────────────────────────────────────────────
// Manages Procore OAuth tokens in Supabase (procore_tokens table).
// The single owner of each user's Procore tokens: the web app (holdpoint_session
// cookie, see session.ts) and the MCP server both get their tokens here.
//
// All exported functions NEVER throw — errors are logged only.
//
// See src/lib/history.ts for the CREATE TABLE / ALTER TABLE statements.

import { createClient } from "@supabase/supabase-js";
import { refreshAccessToken } from "@/lib/procore";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

interface TokenRow {
  access_token:  string;
  refresh_token: string;
  expires_at:    number;
}

const EXPIRY_MARGIN_MS = 5 * 60 * 1000;
/** Short in-memory cache of fresh tokens, so every API request isn't a Supabase read. */
const CACHE_TTL_MS = 60 * 1000;
/** After a failed refresh, wait for a concurrent winner's write before giving up. */
const RACE_RECHECK_DELAYS_MS = [400, 1500];
/** Retries for saving a refreshed pair: after a refresh the old refresh token is spent, so this write matters. */
const SAVE_RETRY_DELAYS_MS = [0, 250, 750, 1500];

const inflight = new Map<string, Promise<string | null>>();
const fresh = new Map<string, { token: string; until: number }>();
/**
 * Refreshed pairs whose save to Supabase failed even after retries. Kept so
 * the next call can retry the save and keep using (and refreshing) this
 * chain instead of the spent refresh token still in the row.
 */
const unsaved = new Map<string, { pair: TokenRow; spent: string }>();

const keyOf = (company_id: string, user_id: string) => `${company_id}:${user_id}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── upsertToken ────────────────────────────────────────────────────────────────

/**
 * Inserts or updates the token record for a (company_id, user_id) pair.
 * Call this after every OAuth callback and after every token refresh.
 */
export async function upsertToken(
  company_id: string,
  user_id:    string,
  tokens: { access_token: string; refresh_token: string; expires_at: number }
): Promise<boolean> {
  fresh.delete(keyOf(company_id, user_id));
  try {
    const { error } = await supabase
      .from("procore_tokens")
      .upsert(
        {
          company_id,
          user_id,
          access_token:  tokens.access_token,
          refresh_token: tokens.refresh_token,
          expires_at:    tokens.expires_at,
          updated_at:    new Date().toISOString(),
        },
        { onConflict: "company_id,user_id" }
      );
    if (error) {
      console.error("[token-store] upsertToken error:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[token-store] upsertToken threw:", err);
    return false;
  }
}

// ── getValidToken ──────────────────────────────────────────────────────────────

/**
 * Returns a valid Procore access token for (company_id, user_id).
 *
 * - If no record exists, returns null.
 * - If the token expires more than 5 minutes from now, returns it as-is.
 * - If within 5 minutes of expiry or already expired, attempts a refresh:
 *     - On success: upserts the new tokens and returns the new access_token.
 *     - On failure: returns null.
 */
//
// This store is the ONLY holder of each user's Procore refresh token: the web
// app (via the holdpoint_session cookie, see session.ts) and the MCP server
// both get tokens here. Procore refresh tokens are single-use — any refresh
// call, successful or not, invalidates the token it used — so:
//   • concurrent calls in this instance share one refresh (single-flight);
//   • if a refresh fails because another instance already used the token,
//     re-read the row and use the token that instance saved.


async function readRow(company_id: string, user_id: string): Promise<TokenRow | null> {
  const { data, error } = await supabase
    .from("procore_tokens")
    .select("access_token, refresh_token, expires_at")
    .eq("company_id", company_id)
    .eq("user_id", user_id)
    .maybeSingle();
  if (error) throw new Error(`procore_tokens read failed: ${error.message}`);
  if (!data) return null;
  const row = data as TokenRow;
  return { ...row, expires_at: Number(row.expires_at) };
}

function remember(key: string, row: { access_token: string; expires_at: number }): string {
  fresh.set(key, { token: row.access_token, until: Math.min(Date.now() + CACHE_TTL_MS, row.expires_at - EXPIRY_MARGIN_MS) });
  return row.access_token;
}

async function saveDurably(company_id: string, user_id: string, pair: TokenRow): Promise<boolean> {
  for (const delay of SAVE_RETRY_DELAYS_MS) {
    if (delay) await sleep(delay);
    if (await upsertToken(company_id, user_id, pair)) return true;
  }
  return false;
}

async function loadOrRefresh(company_id: string, user_id: string, key: string): Promise<string | null> {
  const pending = unsaved.get(key);
  let row: TokenRow | null = null;
  // The refresh token the Supabase row holds (spent, if we're running on an
  // unsaved pair). Used to recognise our own chain on later calls.
  let storeHeld: string | null = null;
  try {
    row = await readRow(company_id, user_id);
  } catch (err) {
    if (!pending) throw err;
  }

  if (pending) {
    // A newer chain in the store (e.g. the user signed in again) wins.
    // pending.spent is what the row held when the pair was first left unsaved.
    const storeMovedOn = row && row.refresh_token !== pending.spent && row.refresh_token !== pending.pair.refresh_token;
    if (storeMovedOn) {
      unsaved.delete(key);
    } else if (row && row.refresh_token === pending.pair.refresh_token) {
      // An earlier save did land (it reported failure after committing).
      unsaved.delete(key);
    } else {
      if (await saveDurably(company_id, user_id, pending.pair)) {
        unsaved.delete(key);
        console.log(`[token-store] getValidToken: saved previously unsaved tokens for user=${user_id}`);
      }
      // What the store really holds: the row just read, or (read failed) the
      // token it held when the pair was first left unsaved.
      storeHeld = unsaved.has(key) ? (row ? row.refresh_token : pending.spent) : null;
      row = pending.pair;
    }
  }

  if (!row) {
    console.warn(`[token-store] getValidToken: no record for company=${company_id} user=${user_id}`);
    return null;
  }

  // Token is fresh — return it directly
  if (row.expires_at > Date.now() + EXPIRY_MARGIN_MS) return remember(key, row);

  // Token is expiring / expired — refresh it
  console.log(`[token-store] getValidToken: refreshing token for company=${company_id} user=${user_id}`);
  try {
    const newTokens = await refreshAccessToken(row.refresh_token);
    const saved = {
      access_token:  newTokens.access_token,
      refresh_token: newTokens.refresh_token,
      expires_at:    Date.now() + newTokens.expires_in * 1000,
    };
    if (await saveDurably(company_id, user_id, saved)) {
      unsaved.delete(key);
    } else {
      // The old refresh token is already spent. Keep the new pair in memory
      // and retry the save on the next call; if this instance goes away
      // before then, the user has to sign in again.
      unsaved.set(key, { pair: saved, spent: storeHeld ?? row.refresh_token });
      console.error(`[token-store] getValidToken: REFRESHED BUT NOT SAVED for company=${company_id} user=${user_id} (kept in memory, will retry)`);
    }
    return remember(key, saved);
  } catch (refreshErr) {
    console.error("[token-store] getValidToken: refresh failed:", refreshErr);
  }

  // The refresh failed. If another instance refreshed with the same token at
  // the same moment, it holds the new pair — wait for its write and use it.
  for (const delay of RACE_RECHECK_DELAYS_MS) {
    await sleep(delay);
    const again = await readRow(company_id, user_id);
    if (again && again.refresh_token !== row.refresh_token && again.expires_at > Date.now() + EXPIRY_MARGIN_MS) {
      console.log(`[token-store] getValidToken: using token refreshed concurrently for user=${user_id}`);
      return remember(key, again);
    }
  }
  return null;
}

export async function getValidToken(
  company_id: string,
  user_id:    string
): Promise<string | null> {
  const key = keyOf(company_id, user_id);
  const hit = fresh.get(key);
  if (hit && hit.until > Date.now()) return hit.token;

  const running = inflight.get(key);
  if (running) return running;

  const p = loadOrRefresh(company_id, user_id, key)
    .catch((err) => {
      console.error("[token-store] getValidToken threw:", err);
      return null;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * Does the store hold tokens for this user? true / false, or null if
 * Supabase can't be read. Never refreshes. Used to tell "signed out by an
 * admin" (no row) from "Procore is having a moment".
 */
export async function hasStoredToken(company_id: string, user_id: string): Promise<boolean | null> {
  if (unsaved.has(keyOf(company_id, user_id))) return true;
  try {
    return (await readRow(company_id, user_id)) !== null;
  } catch {
    return null;
  }
}

/** Test hook: forget in-memory state. */
export function _resetTokenStoreMemory(): void {
  inflight.clear();
  fresh.clear();
  unsaved.clear();
}

// ── deleteToken ────────────────────────────────────────────────────────────────

/**
 * Removes the token record for (company_id, user_id) on logout.
 */
export async function deleteToken(
  company_id: string,
  user_id:    string
): Promise<void> {
  fresh.delete(keyOf(company_id, user_id));
  try {
    const { error } = await supabase
      .from("procore_tokens")
      .delete()
      .eq("company_id", company_id)
      .eq("user_id", user_id);
    if (error) {
      console.error("[token-store] deleteToken error:", error.message);
    }
  } catch (err) {
    console.error("[token-store] deleteToken threw:", err);
  }
}
