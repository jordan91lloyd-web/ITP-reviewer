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

/** The pack for one stored report: the files as bytes, and the builder's own checks. */
export async function buildReportPack(input: ReportObjectInput, layout: PackLayout = "fleek"): Promise<{ files: PackFile[]; summary: PackSummary }> {
  const pack = await buildPack(toReportObject(input), { layout });
  return {
    files: pack.files.map((f) => {
      const buffer = Buffer.from(f.buffer);
      return { name: f.name, kind: f.kind, layout: f.layout, mime: f.mime, buffer, sha256: createHash("sha256").update(buffer).digest("hex") };
    }),
    summary: pack.summary as PackSummary,
  };
}
