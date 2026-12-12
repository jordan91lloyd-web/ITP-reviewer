// ─── Verified caller identity ─────────────────────────────────────────────────
// The ONLY way API routes should work out who the caller is.
//
// Identity always comes from Procore /me for the caller's own access token.
// Never trust a client-supplied value (e.g. the `holdpoint_user_email` cookie):
// cookies are not signed and anyone can set them to any email.
//
// Results are cached in memory per token (keyed by SHA-256 of the token, never
// the raw token) for a few minutes to avoid a /me round-trip on every request.

import { createHash } from "crypto";
import { getProcoreUser } from "@/lib/procore";

const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 500;

const cache = new Map<string, { email: string; expires: number }>();

function keyFor(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Returns the lower-cased Procore login (email) for this access token,
 * or null if the token is invalid / Procore can't be reached.
 */
export async function verifiedEmailForToken(token: string): Promise<string | null> {
  if (!token) return null;
  const key = keyFor(token);
  const now = Date.now();

  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.email;

  try {
    const user = await getProcoreUser(token);
    const email = user.login?.toLowerCase().trim();
    if (!email) return null;

    if (cache.size >= MAX_ENTRIES) {
      for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
      if (cache.size >= MAX_ENTRIES) cache.clear();
    }
    cache.set(key, { email, expires: now + TTL_MS });
    return email;
  } catch {
    return null;
  }
}
