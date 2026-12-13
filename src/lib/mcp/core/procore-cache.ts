// ─── Procore response cache and rate-limit tracker ───────────────────────────
// Both live at module level, so on Vercel (Fluid Compute reuses instances) they
// carry across MCP requests from the same user. Entries are keyed by a hash of
// the user's access token: one user never sees another user's cached data,
// and a refreshed token simply starts a fresh cache.
//
// Cache: GET responses only, with a TTL per endpoint (budget snapshots never
// change, live budgets change, so they get minutes rather than hours). Any
// write by the same user clears that user's entries, so read-backs are fresh.
//
// Rate limit: Procore returns X-Rate-Limit-{Limit,Remaining,Reset} on every
// response, reporting whichever limit is closest (the 10-second spike limit,
// or the hourly limit when that is nearly used). When the remaining count hits
// zero we wait out a short window, and fail fast with the reset time for a long
// one instead of retrying into the wall.

import { createHash } from "node:crypto";

export function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 24);
}

// ─── Cache ───────────────────────────────────────────────────────────────────

const MIN = 60_000;

/** TTL (ms) for a GET of this path. 0 = do not cache. */
export function ttlFor(path: string): number {
  if (/\/budget_view_snapshots\/\d+\/(detail_rows|summary_rows)/.test(path)) return 6 * 60 * MIN; // snapshots are frozen
  if (/\/budget_view_snapshots\/?$/.test(path)) return 5 * MIN;
  if (/\/budget_views\/\d+\/detail_rows/.test(path)) return 2 * MIN; // live budget
  if (/\/budget_views\/?(\d+)?$/.test(path)) return 10 * MIN;
  if (/^\/rest\/v1\.0\/(companies\/\d+\/)?projects\/?$/.test(path)) return 10 * MIN;
  if (/^\/rest\/v1\.0\/projects\/\d+\/?$/.test(path)) return 10 * MIN;
  if (/\/me\/?$/.test(path)) return 10 * MIN;
  return 45_000;
}

interface Entry { expires: number; text: string }

export class ResponseCache {
  private entries = new Map<string, Entry>();
  private bytes = 0;
  hits = 0;
  misses = 0;

  constructor(private readonly maxEntries = 400, private readonly maxBytes = 40 * 1024 * 1024, private readonly maxEntryBytes = 8 * 1024 * 1024) {}

  get(key: string, now = Date.now()): string | undefined {
    const e = this.entries.get(key);
    if (!e) { this.misses++; return undefined; }
    if (e.expires <= now) {
      this.delete(key);
      this.misses++;
      return undefined;
    }
    // Refresh recency (Map keeps insertion order → oldest first).
    this.entries.delete(key);
    this.entries.set(key, e);
    this.hits++;
    return e.text;
  }

  set(key: string, text: string, ttlMs: number, now = Date.now()) {
    if (ttlMs <= 0 || text.length > this.maxEntryBytes) return;
    this.delete(key);
    this.entries.set(key, { expires: now + ttlMs, text });
    this.bytes += text.length;
    for (const k of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
      this.delete(k);
    }
  }

  /** Drops every entry whose key starts with `prefix` (one user's entries). */
  clear(prefix: string) {
    for (const k of [...this.entries.keys()]) if (k.startsWith(prefix)) this.delete(k);
  }

  get size() { return this.entries.size; }

  private delete(key: string) {
    const e = this.entries.get(key);
    if (!e) return;
    this.bytes -= e.text.length;
    this.entries.delete(key);
  }
}

// ─── Rate limit ──────────────────────────────────────────────────────────────

export interface RateLimitState {
  limit: number;
  remaining: number;
  /** Epoch ms when the reported window resets. */
  resetAt: number;
  /** Procore reports the hourly limit only when it is the one about to run out. */
  window: "spike" | "hourly";
  seenAt: number;
}

/** Limits above this are the hourly limit; the spike limit is small (e.g. 25 per 10 s). */
const HOURLY_THRESHOLD = 200;
/** A wait up to this long is sat out; anything longer fails fast with the reset time. */
export const MAX_WAIT_MS = 12_000;

export function parseRateLimit(headers: Headers, now = Date.now()): RateLimitState | null {
  const limit = Number(headers.get("x-rate-limit-limit"));
  const remaining = Number(headers.get("x-rate-limit-remaining"));
  const reset = Number(headers.get("x-rate-limit-reset"));
  if (!headers.has("x-rate-limit-remaining") || !Number.isFinite(remaining) || !Number.isFinite(reset)) return null;
  return {
    limit: Number.isFinite(limit) ? limit : 0,
    remaining,
    resetAt: reset * 1000,
    window: limit > HOURLY_THRESHOLD ? "hourly" : "spike",
    seenAt: now,
  };
}

export type Gate = { action: "go" } | { action: "wait"; ms: number } | { action: "stop"; resetAt: number };

/** What to do before the next request, given the last headers seen. */
export function gate(state: RateLimitState | undefined, now = Date.now()): Gate {
  if (!state || state.remaining > 0 || state.resetAt <= now) return { action: "go" };
  const ms = state.resetAt - now + 250;
  return ms <= MAX_WAIT_MS ? { action: "wait", ms } : { action: "stop", resetAt: state.resetAt };
}

/** "3:42 pm (in 17 min)", Sydney time. */
export function describeReset(resetAt: number, now = Date.now()): string {
  const mins = Math.max(1, Math.round((resetAt - now) / MIN));
  const time = new Date(resetAt).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", timeZone: "Australia/Sydney" });
  return `${time} (in ${mins} min)`;
}

// Module-level singletons.
export const responseCache = new ResponseCache();
export const rateLimits = new Map<string, RateLimitState>();
