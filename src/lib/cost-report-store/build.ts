// ─── Build a stored report's files, with the answers carried forward ─────────
// One place that gathers everything the file builder needs for a stored report:
// its cost codes, the project's other months (for the trend) and the questions
// already answered in earlier months, so the To confirm sheet opens with them.
// Used by the Cost Reports tab, the MCP tools and the local script.

import { CostStoreError, getReportLines, listItems, listReports, raiseItems, removeFiles, saveFile, type ReportHeader, type StoredFile, type StoredItem, type StoredLine, type StoredReport, type RaisedItem } from "./store";
import { buildReportPack, type KeptAnswer, type PackConfirmItem, type PackFile, type PackLayout, type PackSummary } from "./pack";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string | null) => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym ?? "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "an earlier month";
};

const STATUS_WORD: Record<StoredItem["status"], KeptAnswer["status"]> = { open: "Open", answered: "Confirmed", closed: "Confirmed", dropped: "Not needed" };

/**
 * The answers to show on a month's To confirm sheet. A question first raised
 * in an earlier month shows "Open since …" or its answer; one first raised
 * this month and still open is left out, so it reads "New this month". An
 * answer recorded in a later month is never shown on an earlier month's sheet.
 */
export function keptAnswers(items: StoredItem[], reportMonth: string): Record<string, KeptAnswer> {
  const out: Record<string, KeptAnswer> = {};
  for (const i of items) {
    const first = i.first_month ?? reportMonth;
    if (first > reportMonth) continue;
    if (first === reportMonth && i.status === "open") continue;
    const date = i.status === "open" ? "" : i.updated_at.slice(0, 10);
    out[i.ref] = {
      status: STATUS_WORD[i.status],
      answer: i.answer ?? "",
      initials: i.status === "open" ? "" : (i.answered_by ?? "").split("@")[0],
      date,
      since: monthName(first),
      note: i.status === "open" ? `Open since ${monthName(first)}` : `Raised ${monthName(first)}, ${i.status === "dropped" ? "dropped" : "answered"} ${date}`,
    };
  }
  return out;
}

/** The question with why it matters after it. A question or sentence already ends itself, so it is not given a colon as well. */
function questionText(item: string, why: string): string {
  const q = item.trim();
  const w = why.trim();
  if (!w) return q;
  return `${q}${/[?.!]$/.test(q) ? " " : ": "}${w}`.slice(0, 2000);
}

/** The To confirm items worth carrying from month to month: questions, forecast checks, money to chase and open wording. Checklist and data items belong to their own month. */
export function itemsToCarry(confirm: PackConfirmItem[]): RaisedItem[] {
  return confirm
    .filter((c) => /^(pm|check|chase|text):/.test(c.id))
    .map((c) => ({
      ref: c.id,
      kind: c.id.split(":")[0],
      code: c.id.startsWith("check:") ? (c.id.split(":")[2] ?? null) : null,
      question: questionText(c.item, c.why),
      amount: c.figure,
    }));
}

export interface BuiltReport {
  files: PackFile[];
  summary: PackSummary;
  confirm: PackConfirmItem[];
  lines: StoredLine[];
  items: StoredItem[];
}

/** Builds the files for a stored report from everything Holdpoint holds for it. Saves nothing. */
export async function buildStoredReport(companyId: string, report: StoredReport, layout: PackLayout = "fleek", pre: { lines?: StoredLine[]; history?: ReportHeader[]; items?: StoredItem[] } = {}): Promise<BuiltReport> {
  const [lines, history, items] = await Promise.all([
    pre.lines ?? getReportLines(report.header.id),
    pre.history ?? listReports(companyId, { projectId: report.header.project_id }),
    pre.items ?? listItems(companyId, report.header.project_id),
  ]);
  const pack = await buildReportPack({ report, lines, history }, layout, { answers: keptAnswers(items, report.header.report_month) });
  return { ...pack, lines, items };
}

/** Saves a built pack to the private bucket: all of it or none of it. */
export async function saveBuiltFiles(companyId: string, report: ReportHeader, files: PackFile[], by: string | null): Promise<StoredFile[]> {
  // One folder per build, so a rebuild never overwrites an earlier file.
  const batch = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
  const saved: StoredFile[] = [];
  try {
    for (const f of files) saved.push(await saveFile(report, companyId, f, by, batch));
  } catch (err) {
    const left = await removeFiles(report.id, saved.map((f) => f.id));
    if (left.length) console.error(`[cost-reports] a failed build left files behind: ${left.join(", ")}`);
    throw err instanceof CostStoreError ? err : new CostStoreError(`Saving the files failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return saved;
}

export interface BuiltAndSaved extends BuiltReport {
  saved: StoredFile[];
  questions: { raised: number; new_this_month: number; carried: number };
}

/**
 * Builds a stored report's files, saves them, and records the questions the
 * report raises so they carry to next month. What the tab's Build button and
 * the analysis tool both do.
 */
export async function buildSaveAndRecord(companyId: string, report: StoredReport, layout: PackLayout, by: string | null): Promise<BuiltAndSaved> {
  const built = await buildStoredReport(companyId, report, layout);
  const saved = await saveBuiltFiles(companyId, report.header, built.files, by);
  // The files are the point: a failure to record the questions must not lose them.
  let questions = { raised: 0, new_this_month: 0, carried: 0 };
  try {
    questions = await raiseItems(companyId, report.header, itemsToCarry(built.confirm));
  } catch (err) {
    console.error(`[cost-reports] recording the questions failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { ...built, saved, questions };
}
