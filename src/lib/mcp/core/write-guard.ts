// ─── Write guard: preview → confirm ──────────────────────────────────────────
// A write tool's first call (no confirm_token) returns a preview and a token.
// The token is an HMAC over { tool, user, canonical args, expiry }. The second
// call must present that token with IDENTICAL args — if anything changed since
// the preview, the token won't verify and nothing is written.
// A tool can also name the record its preview resolved to (`state`): that is
// signed too, so the same arguments cannot land on a different record at apply.

import { createHash, createHmac, timingSafeEqual } from "crypto";

export const CONFIRM_TTL_MS = 15 * 60 * 1000;

function secret(): string {
  const explicit = process.env.MCP_CONFIRM_SECRET;
  if (explicit) return explicit;
  const fallback = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!fallback) throw new Error("No MCP_CONFIRM_SECRET (or SUPABASE_SERVICE_ROLE_KEY) configured.");
  // Derive rather than use the key directly.
  return createHash("sha256").update(`holdpoint-mcp-confirm:${fallback}`).digest("hex");
}

/** Stable JSON: object keys sorted recursively, undefined dropped. */
export function canonicalize(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      return Object.keys(v as Record<string, unknown>)
        .sort()
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = norm((v as Record<string, unknown>)[k]);
          return acc;
        }, {});
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

function sign(tool: string, user: string, args: unknown, expires: number, state?: string): string {
  return createHmac("sha256", secret())
    .update(`${tool}\n${user}\n${expires}\n${canonicalize(args)}${state === undefined ? "" : `\nstate:${state}`}`)
    .digest("base64url");
}

/** `state`: what the preview resolved to (e.g. a record id). The token only verifies while it is the same. */
export function issueConfirmToken(tool: string, user: string, args: unknown, now = Date.now(), state?: string): string {
  const expires = now + CONFIRM_TTL_MS;
  return `${expires}.${sign(tool, user, args, expires, state)}`;
}

export type ConfirmCheck = { ok: true } | { ok: false; reason: string };

export function verifyConfirmToken(
  token: string,
  tool: string,
  user: string,
  args: unknown,
  now = Date.now(),
  state?: string,
): ConfirmCheck {
  const [expStr, mac] = token.split(".");
  const expires = Number(expStr);
  if (!expStr || !mac || !Number.isFinite(expires)) {
    return { ok: false, reason: "confirm_token is malformed. Run the tool again without confirm_token to get a fresh preview." };
  }
  if (now > expires) {
    return { ok: false, reason: "confirm_token has expired (15 minutes). Run the tool again without confirm_token to get a fresh preview." };
  }
  const expected = Buffer.from(sign(tool, user, args, expires, state));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return {
      ok: false,
      reason:
        "confirm_token does not match these arguments. The request must be identical to the one that was previewed" +
        (state === undefined ? ". " : ", and what it was previewed against must not have changed since (for example a newer version was saved). ") +
        "Run the tool again without confirm_token to preview the new request.",
    };
  }
  return { ok: true };
}
