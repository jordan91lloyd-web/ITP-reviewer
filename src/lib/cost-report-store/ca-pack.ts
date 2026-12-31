// ─── Reading the contract administrator's status report ──────────────────────
// The CAs submit one Excel workbook a month in Fleek's "Monthly Project Status
// Report" template. This finds the headline figures in it by their labels (the
// rows move between jobs: a lump sum job has no "Approved Budget Changes" row),
// so they can be set beside our stored figures without anyone typing them.
//
// It reads and nothing more: every figure carries the cell it came from, a
// figure it cannot find is listed as not found (never guessed), and the cause
// of a difference is left for a person. caPackFromGrid is pure (unit-tested);
// readCaPackGrid is the only part that touches the Excel file.

import type { ComparisonInputRow, ComparisonRow } from "./ca-comparison";
import { savedFigureName } from "./ca-comparison";
import type { StoredComparisonRow } from "./store";

export type GridValue = string | number | Date | null;
/** One worksheet as plain values, keyed "row,col" (both from 1). */
export interface Grid {
  sheet: string;
  rows: number;
  cols: number;
  cells: Map<string, GridValue>;
  /** The formula behind a cell, where it has one (same keys). Kept as evidence: CAs often type the sum into the cell. */
  formulas?: Map<string, string>;
}

export interface CaPackFigure {
  /** A key of REPORT_FIGURES in ca-comparison.ts. */
  key: string;
  /** The row as the CA's sheet words it, and which column. */
  label: string;
  theirs: number;
  /** Where it was read, e.g. "D23". */
  cell: string;
  /** The cell's formula, when its figure is worked out in the cell (e.g. "700000.44-100000"). */
  formula?: string;
}

export interface CaPack {
  sheet: string;
  project_name: string | null;
  /** The report month as the sheet gives it ("Nov", "December 2026"). */
  report_month_text: string | null;
  /** YYYY-MM when it can be worked out, else null. */
  report_month: string | null;
  prepared_by: string | null;
  date_prepared: string | null;
  /** The headings over the three figure columns, as written. */
  columns: { original: string | null; current: string | null; last_month: string | null };
  figures: CaPackFigure[];
  /** Figures the template can hold that this file does not show. */
  not_found: string[];
  warnings: string[];
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const r2 = (n: number) => Math.round(n * 100) / 100;
const colLetter = (c: number) => { let s = ""; for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const text = (v: GridValue) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** The month (1 to 12) a word names: "Nov", "Sept", "December". Null when none. */
function monthIn(words: string): number | null {
  for (const w of words.toLowerCase().split(/[^a-z]+/)) {
    if (w.length < 3) continue;
    const i = MONTHS.findIndex((m) => m.startsWith(w) || (w === "sept" && m === "september"));
    if (i >= 0) return i + 1;
  }
  return null;
}

export function caPackFromGrid(g: Grid): CaPack | { error: string } {
  const at = (r: number, c: number): GridValue => g.cells.get(`${r},${c}`) ?? null;
  const warnings: string[] = [];

  // The "Financial Overview" heading fixes the label column and the three figure columns.
  let head: { r: number; c: number } | null = null;
  for (let r = 1; r <= Math.min(g.rows, 80) && !head; r++) for (let c = 1; c <= Math.min(g.cols, 8); c++) if (/^financial overview/i.test(text(at(r, c)))) { head = { r, c }; break; }
  if (!head) return { error: `Sheet "${g.sheet}" has no "Financial Overview" heading, so it is not the Monthly Project Status Report template.` };
  const L = head.c;
  const col = { original: 0, current: 0, last: 0 };
  for (let c = L + 1; c <= Math.min(g.cols, L + 8); c++) {
    const t = text(at(head.r, c));
    if (/^original/i.test(t) && !col.original) col.original = c;
    else if (/^current/i.test(t) && !col.current) col.current = c;
    else if (/^last month/i.test(t) && !col.last) col.last = c;
  }
  if (!col.current) return { error: `The "Financial Overview" row of sheet "${g.sheet}" has no "Current" column.` };

  const rowOf = (re: RegExp, from: number, to: number): number | null => {
    for (let r = from; r <= to; r++) if (re.test(text(at(r, L)))) return r;
    return null;
  };
  const end = rowOf(/^cost summary/i, head.r + 1, g.rows) ?? Math.min(g.rows, head.r + 20);

  const figures: CaPackFigure[] = [];
  const notFound: string[] = [];
  const take = (key: string, what: string, r: number | null, c: number, scale = 1) => {
    const v = r && c ? at(r, c) : null;
    if (typeof v !== "number" || !Number.isFinite(v)) return void notFound.push(what);
    const formula = g.formulas?.get(`${r},${c}`);
    figures.push({ key, label: what, theirs: r2(v * scale), cell: `${colLetter(c)}${r}`, ...(formula ? { formula: formula.slice(0, 120) } : {}) });
  };

  const contract = rowOf(/^contract sum\b/i, head.r + 1, end);
  const totalSum = rowOf(/^total contract sum/i, head.r + 1, end);
  const totalCost = rowOf(/^total cost/i, head.r + 1, end);
  take("original_budget", "Contract sum, original", contract, col.original || col.current);
  take("approved_budget_changes", "Approved budget changes, current", rowOf(/^approved budget changes/i, head.r + 1, end), col.current);
  take("approved_variations", "Approved variations, current", rowOf(/^approved variations/i, head.r + 1, end), col.current);
  take("revised_budget", "Total contract sum, current", totalSum, col.current);
  take("last_month_revised_budget", "Total contract sum, last month", totalSum, col.last);
  take("forecast_final_cost", "Total cost, current", totalCost, col.current);
  take("last_month_forecast_final_cost", "Total cost, last month", totalCost, col.last);
  take("profit_approved", "Gross profit, current", rowOf(/^gross profit$/i, head.r + 1, end), col.current);
  take("margin_approved_pct", "Gross profit % (margin), current", rowOf(/^gross profit\s*%/i, head.r + 1, end), col.current, 100);

  // Cash: a heading row naming each column, the figures on the row under it.
  let cash: number | null = null;
  for (let r = end; r <= g.rows && !cash; r++) {
    if (!/cash position/i.test(text(at(r, L)))) continue;
    for (let c = L + 1; c <= L + 6; c++) if (/claims/i.test(text(at(r, c)))) cash = r;
  }
  if (cash) {
    const heads: Array<[string, string, RegExp]> = [
      ["claimed_to_date", "Claims incl. retention to date", /claims/i],
      ["job_to_date", "Job to date costs", /job to date|invoiced costs/i],
      ["cash_position", "Cash position", /^cash position$/i],
      ["retention_held", "Retention withheld to date", /retention withheld/i],
    ];
    for (const [key, what, re] of heads) {
      let c = 0;
      for (let k = L + 1; k <= L + 6 && !c; k++) if (re.test(text(at(cash, k)))) c = k;
      take(key, what, c ? cash + 1 : null, c);
      const heading = c ? text(at(cash, c)) : "";
      if (key === "job_to_date" && /no prelims/i.test(heading)) warnings.push(`The CA's costs to date are headed "${heading}": they may leave preliminaries out.`);
    }
  } else notFound.push("Claims incl. retention to date", "Job to date costs", "Cash position", "Retention withheld to date");

  // Who, what and when, from the block above the figures.
  const beside = (re: RegExp): GridValue => {
    for (let r = 1; r < head!.r; r++)
      for (let c = 1; c <= Math.min(g.cols, 10); c++) {
        const t = text(at(r, c));
        if (!re.test(t)) continue;
        for (let k = c + 1; k <= Math.min(g.cols, c + 6); k++) {
          const v = at(r, k);
          if (v !== null && !(typeof v === "string" && text(v) === t) && text(v as GridValue) !== "" || v instanceof Date || typeof v === "number") return v;
        }
      }
    return null;
  };
  let projectName: string | null = null;
  for (let r = 1; r < head.r && !projectName; r++) for (let c = 1; c <= 4; c++) { const m = /^project name:\s*(.+)$/i.exec(text(at(r, c))); if (m) { projectName = m[1].trim(); break; } }
  const preparedRaw = beside(/^date prepared/i);
  const prepared = preparedRaw instanceof Date ? preparedRaw : null;
  const monthRaw = beside(/^report month/i);
  const by = beside(/^prepared by/i);
  let month: string | null = null;
  let monthText: string | null = null;
  if (monthRaw instanceof Date) {
    month = monthRaw.toISOString().slice(0, 7);
    monthText = `${MONTHS[monthRaw.getUTCMonth()].replace(/^./, (x) => x.toUpperCase())} ${monthRaw.getUTCFullYear()}`;
  } else if (typeof monthRaw === "string" && text(monthRaw)) {
    monthText = text(monthRaw);
    const m = monthIn(monthText);
    const year = /\b(20\d{2})\b/.exec(monthText)?.[1];
    // "Nov" with no year: the year of the day it was prepared, or the year before for a December report written in January.
    if (m && year) month = `${year}-${String(m).padStart(2, "0")}`;
    else if (m && prepared) month = `${prepared.getUTCFullYear() - (m > prepared.getUTCMonth() + 1 ? 1 : 0)}-${String(m).padStart(2, "0")}`;
  }

  const columns = { original: col.original ? text(at(head.r, col.original)) : null, current: text(at(head.r, col.current)), last_month: col.last ? text(at(head.r, col.last)) : null };
  const headedFor = monthIn(columns.current.replace(/^current/i, ""));
  if (headedFor && month && headedFor !== Number(month.slice(5, 7))) {
    const name = (n: number) => MONTHS[n - 1].replace(/^./, (x) => x.toUpperCase());
    warnings.push(`The current column is headed "${columns.current}" (${name(headedFor)}), but the report month is ${name(Number(month.slice(5, 7)))}: its figures may be an earlier month's.`);
  }
  if (!figures.length) return { error: `No figures could be read from sheet "${g.sheet}": the cells hold formulas with no saved result, or the layout is not the template's.` };

  return {
    sheet: g.sheet,
    project_name: projectName,
    report_month_text: monthText,
    report_month: month,
    prepared_by: typeof by === "string" ? text(by) || null : null,
    date_prepared: prepared ? isoDay(prepared) : null,
    columns,
    figures,
    not_found: notFound,
    warnings,
  };
}

/** The rows to give buildComparison: their figure and the cell it came from. The cause is not guessed. */
export function comparisonRowsFromPack(pack: CaPack): ComparisonInputRow[] {
  return pack.figures.map((f) => ({ figure: f.key, theirs: f.theirs, explanation: `Read from the CA's file: "${f.label}", cell ${f.cell}${f.formula ? ` (worked out there as =${f.formula})` : ""}.` }));
}

const GENERIC = new Set(["street", "road", "north", "south", "east", "west", "avenue", "project", "apartments", "bondi"]);
const tokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => (/\d/.test(t) ? t.length >= 2 : t.length >= 4) && !GENERIC.has(t)));

/** What to tell the person before they save: the file may be for another job or month. */
export function packFitWarnings(pack: CaPack, report: { project_name: string | null; report_month: string }): string[] {
  const out: string[] = [];
  if (pack.report_month && pack.report_month !== report.report_month) out.push(`The file's report month is ${pack.report_month_text} (${pack.report_month}), but this stored report is for ${report.report_month}. Check it is the right file.`);
  if (!pack.report_month) out.push(`The file's report month ("${pack.report_month_text ?? "blank"}") could not be read as a month. Check it is for ${report.report_month}.`);
  if (pack.project_name && report.project_name) {
    const ours = tokens(report.project_name);
    if (![...tokens(pack.project_name)].some((t) => ours.has(t))) out.push(`The file is named for "${pack.project_name}", and this report is ${report.project_name}. Check it is the right job.`);
  }
  return out;
}

export interface MergedComparison {
  rows: Array<{ seq: number; figure: string; ours: number | null; theirs: number | null; difference: number | null; cause: string; explanation: string | null; source_file: string | null }>;
  kept: number;
  added: number;
  /** Saved rows whose CA figure is no longer what the file shows. They are kept as saved. */
  changed: Array<{ figure: string; saved: number | null; file: number | null }>;
}

/**
 * Rows read from a file, added to a comparison already saved. A saved row is
 * never changed or dropped: it carries a cause and evidence a person wrote.
 * Only figures not yet compared are added.
 */
export function mergeWithSaved(saved: StoredComparisonRow[], read: ComparisonRow[], sourceFile: string): MergedComparison {
  const byName = new Map(saved.map((r) => [r.figure, r]));
  const rows: MergedComparison["rows"] = saved.map((r) => ({ seq: 0, figure: r.figure, ours: r.ours, theirs: r.theirs, difference: r.difference, cause: r.cause, explanation: r.explanation, source_file: r.source_file }));
  const changed: MergedComparison["changed"] = [];
  let added = 0;
  for (const r of read) {
    const name = savedFigureName(r);
    const held = byName.get(name);
    if (held) {
      if ((held.theirs === null) !== (r.theirs === null) || (held.theirs !== null && r.theirs !== null && Math.abs(held.theirs - r.theirs) >= 0.005)) changed.push({ figure: name, saved: held.theirs, file: r.theirs });
      continue;
    }
    rows.push({ seq: 0, figure: name, ours: r.ours, theirs: r.theirs, difference: r.difference, cause: r.cause, explanation: r.explanation, source_file: sourceFile });
    added++;
  }
  rows.forEach((r, i) => (r.seq = i));
  return { rows, kept: saved.length, added, changed };
}

/** The first sheet of an .xlsx that holds the template, as plain values. Formulas give their saved result. */
export async function readCaPackGrid(bytes: ArrayBuffer): Promise<Grid[]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  return wb.worksheets
    .filter((ws) => ws.state === "visible")
    .map((ws) => {
      const cells = new Map<string, GridValue>();
      const formulas = new Map<string, string>();
      const plain = (v: unknown): GridValue => {
        if (v === null || v === undefined) return null;
        if (typeof v === "number" || typeof v === "string" || v instanceof Date) return v;
        if (typeof v === "object") {
          const o = v as { result?: unknown; richText?: Array<{ text?: string }>; text?: unknown; error?: unknown };
          if (o.error !== undefined) return null;
          if (o.richText) return o.richText.map((t) => t.text ?? "").join("");
          if ("result" in o) return plain(o.result);
          if (typeof o.text === "string") return o.text;
        }
        return null;
      };
      ws.eachRow((row, r) =>
        row.eachCell((cell, c) => {
          const v = plain(cell.value);
          if (v !== null && v !== "") cells.set(`${r},${c}`, v);
          const f = (cell.value as { formula?: unknown } | null)?.formula;
          if (typeof f === "string" && f) formulas.set(`${r},${c}`, f);
        }),
      );
      return { sheet: ws.name, rows: ws.rowCount, cols: ws.columnCount, cells, formulas };
    });
}

/** Reads an uploaded workbook: the first visible sheet in the template. */
export async function readCaPack(bytes: ArrayBuffer): Promise<CaPack | { error: string }> {
  let grids: Grid[];
  try {
    grids = await readCaPackGrid(bytes);
  } catch {
    return { error: "The file could not be opened as an Excel workbook (.xlsx)." };
  }
  let first: { error: string } | null = null;
  for (const g of grids) {
    const pack = caPackFromGrid(g);
    if (!("error" in pack)) return pack;
    first ??= pack;
  }
  return first ?? { error: "The workbook has no visible sheet." };
}
