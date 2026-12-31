// ─── Build the Excel and Word files for a stored cost report ─────────────────
// One builder lays the pack out for both the fleek-cost-report skill and
// Holdpoint: skills/fleek-cost-report/scripts/build-pack.mjs. It lives in the
// skill's folder because the skill is published on its own and must carry it.

import { createHash } from "node:crypto";
import { buildPack } from "../../../skills/fleek-cost-report/scripts/build-pack.mjs";
import { toReportObject, type ReportObjectInput } from "./report-json";

export interface PackFile {
  name: string;
  /** workbook | report (Fleek layout); annex_a | cr_form (current template). */
  kind: string;
  layout: string;
  mime: string;
  buffer: Buffer;
  sha256: string;
}

export interface PackSummary {
  open_items: number;
  codes: number;
  groups: number;
  not_grouped: string[];
  whole_project_under_over: number;
  ties: boolean;
  claimed_to_date_known: boolean;
  /** Whether the capture read everything from Procore and tied to its totals. */
  capture_complete: boolean | null;
  /** Parts of the report the capture could not read: shown as Not known in the files. */
  not_known: string[];
}

export type PackLayout = "fleek" | "current" | "both";

/** A To confirm item as the builder lists it. Its id stays the same from month to month. */
export interface PackConfirmItem {
  id: string;
  area: string;
  item: string;
  figure: number | null;
  why: string;
  who: string;
  status: string;
}

/** An answer carried into the To confirm sheet, by item id. */
export interface KeptAnswer {
  status: "Open" | "Confirmed" | "Not needed" | "Updated";
  answer: string;
  initials: string;
  date: string;
  since: string;
  /** What the sheet's "carried" column says, e.g. "Open since November 2026". */
  note?: string;
}

/** The pack for one stored report: the files as bytes, the builder's own checks, and its To confirm list. */
export async function buildReportPack(
  input: ReportObjectInput,
  layout: PackLayout = "fleek",
  opts: { answers?: Record<string, KeptAnswer> } = {},
): Promise<{ files: PackFile[]; summary: PackSummary; confirm: PackConfirmItem[] }> {
  const pack = await buildPack(toReportObject(input), { layout, ...(opts.answers ? { answers: opts.answers } : {}) });
  return {
    confirm: pack.confirm as PackConfirmItem[],
    files: pack.files.map((f) => {
      const buffer = Buffer.from(f.buffer);
      return { name: f.name, kind: f.kind, layout: f.layout, mime: f.mime, buffer, sha256: createHash("sha256").update(buffer).digest("hex") };
    }),
    summary: pack.summary as PackSummary,
  };
}
