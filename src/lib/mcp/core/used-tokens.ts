// ─── Confirm tokens are single use ───────────────────────────────────────────
// A confirm token is bound to one tool, user and set of arguments and lasts 15
// minutes (write-guard.ts). Without this, sending the same apply call twice in
// that time would run the write twice (two sets of inspections). Each used
// token's hash is written to Supabase; the primary key refuses a second use
// across every server instance. If Supabase cannot be reached the write still
// goes ahead, guarded by this instance's own memory: a database fault must not
// stop a confirmed write.

import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const seen = new Map<string, number>();
const KEEP_MS = 20 * 60 * 1000;

export type Claim = "claimed" | "already_used";

export type InsertUsedToken = (row: { token_hash: string; tool: string }) => Promise<{ code?: string } | null>;

const insertIntoSupabase: InsertUsedToken = async (row) => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { code: "no_database" };
  const { error } = await createClient(url, key).from("mcp_used_confirm_tokens").insert(row);
  return error ? { code: error.code ?? "error" } : null;
};

/** Marks a confirm token as used. "already_used" when it has been used before. */
export async function claimConfirmToken(token: string, tool: string, now = Date.now(), insert: InsertUsedToken = insertIntoSupabase): Promise<Claim> {
  const hash = createHash("sha256").update(token).digest("hex");
  for (const [k, t] of seen) if (now - t > KEEP_MS) seen.delete(k);
  if (seen.has(hash)) return "already_used";
  seen.set(hash, now);
  try {
    const error = await insert({ token_hash: hash, tool });
    if (error?.code === "23505") return "already_used";
    if (error) console.warn(`[mcp] could not record a used confirm token (${error.code}); relying on memory for this one`);
  } catch {
    console.warn("[mcp] could not record a used confirm token; relying on memory for this one");
  }
  return "claimed";
}
