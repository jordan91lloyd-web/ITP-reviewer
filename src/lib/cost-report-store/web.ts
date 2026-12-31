// ─── Shared by the /api/cost-reports routes ──────────────────────────────────
// Every route checks the caller's `cost_reports` permission first
// (requirePermission), then reads only this company's reports.

import { NextResponse } from "next/server";
import { CostStoreError } from "./store";

export const COST_REPORTS_COMPANY_ID = process.env.FLEEK_COMPANY_ID ?? "";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export const notFound = (what = "Cost report") => NextResponse.json({ error: `${what} not found` }, { status: 404 });
export const badRequest = (message: string) => NextResponse.json({ error: message }, { status: 400 });

/** A failure as JSON. Store errors carry a message written for the user; anything else is logged and kept vague. */
export function failed(err: unknown, doing: string): NextResponse {
  if (err instanceof CostStoreError) {
    return NextResponse.json({ error: err.message, hint: err.hint ?? null }, { status: 500 });
  }
  console.error(`[cost-reports] ${doing} failed:`, err instanceof Error ? err.message : String(err));
  return NextResponse.json({ error: `${doing} failed. Try again; if it keeps failing, check the server log.` }, { status: 500 });
}
