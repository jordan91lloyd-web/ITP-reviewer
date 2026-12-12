// ─── Internal / cron request authentication ──────────────────────────────────
// Vercel Cron calls routes with `Authorization: Bearer $CRON_SECRET`.
// Internal server-to-server calls (cron → bulk-queue/process, auto → process)
// send the same header via internalAuthHeaders().
//
// Fails CLOSED: if CRON_SECRET is not configured, nothing is authorised
// (previously "Bearer undefined" would have matched an unset secret).

import { timingSafeEqual } from "crypto";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function isAuthorizedCronRequest(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  return safeEqual(header, `Bearer ${secret}`);
}

/** Headers to attach when one server route calls another internal-only route. */
export function internalAuthHeaders(): Record<string, string> {
  const secret = process.env.CRON_SECRET;
  return secret ? { Authorization: `Bearer ${secret}` } : {};
}
