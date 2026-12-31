// Fleek monthly cost report: lays out the Excel workbook and Word report from one
// report object (see ../references/output-files.md for its fields).
//
// This is the one builder. Two things call it:
//   - build-report.mjs, the skill's command line wrapper (report.json in, files out)
//   - Holdpoint (src/lib/cost-report-store/pack.ts), which builds the same files
//     from a cost report stored in Supabase.
// It reads no files and writes none: bytes in, bytes out.
//
//   fleek layout:   <project> CR <Mon YY>.xlsx  (Summary, To confirm, Groups, Top 20, Movements,
//                   Trend, Registers, Annex A, All codes) and <project> CR <Mon YY>.docx
//   current layout: <project> CR <Mon YY> - current template.docx (the five-section CR form)
//                   and <project> Annex A <Mon YY> - current template.xlsx (Annex A, Top 20,
//                   Movements, All codes)
// Every total is an Excel formula. Figures typed from Procore have blue headers, formulas
// have green headers, and cells for the PM to fill are yellow. With a previous workbook, the
// PM's answers on last month's "To confirm" sheet and last month's Annex A figures carry forward.

import ExcelJS from "exceljs";
import {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, Packer, PageNumber, Paragraph,
  ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
} from "docx";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Builds the pack.
 * @param {object} R the report object
 * @param {{ layout?: "fleek" | "current" | "both", previous?: Buffer | ArrayBuffer | null, previousName?: string, answers?: Record<string, { status?: string, answer?: string, initials?: string, date?: string, since?: string, note?: string }> }} [opts]
 *   previous: the bytes of last month's Fleek workbook, saved from Excel (so its formulas hold results).
 *   answers: To confirm answers kept outside a workbook (Holdpoint keeps them with the project), by item id. They win over the workbook's.
 * @returns {Promise<{ files: Array<{ name: string, kind: string, layout: string, mime: string, buffer: Buffer }>, summary: object, confirm: Array<{ id: string, area: string, item: string, figure: number | null, why: string, who: string, status: string }> }>}
 */
export async function buildPack(R, opts = {}) {
  const layout = opts.layout ?? "both";

  // ─── Helpers ────────────────────────────────────────────────────────────────

  const STATUSES = ["Open", "Confirmed", "Not needed", "Updated"];
  const NUM = '#,##0;(#,##0);"-"';
  const NUM2 = '#,##0.00;(#,##0.00);"-"';
  const PCT = '0.0%;(0.0%);"-"';
  const C = { navy: "FF1F3864", green: "FF375623", greenFill: "FFE2EFDA", blueFill: "FFDDEBF7", yellow: "FFFFF2CC", amber: "FFFFE699", grey: "FFF2F2F2", red: "FFC00000", white: "FFFFFFFF" };

  const n = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    const x = Number(String(v ?? "").replace(/[$,\s]/g, ""));
    return Number.isFinite(x) ? x : 0;
  };
  const r2 = (x) => Math.round(x * 100) / 100;
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const [yy, mm] = String(R.month ?? "").split("-").map(Number);
  const monthLong = yy && mm ? `${MONTHS[mm - 1]} ${yy}` : String(R.month ?? "");
  const monthShort = yy && mm ? `${MONTHS[mm - 1].slice(0, 3)} ${String(yy).slice(2)}` : String(R.month ?? "");
  const fmtDate = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
  };
  const money = (x) => {
    const v = Math.round(n(x));
    const s = Math.abs(v).toLocaleString("en-AU");
    return v < 0 ? `($${s})` : `$${s}`;
  };
  const short = (x) => {
    const v = n(x);
    const a = Math.abs(v);
    const s = a >= 1e6 ? `$${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `$${Math.round(a / 1e3)}k` : `$${Math.round(a)}`;
    return v < 0 ? `(${s})` : s;
  };
  const safeName = (s) => String(s).replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();

  /** "a | b | c" format + rows → objects keyed by column name. */
  function parseTable(format, rows) {
    const cols = String(format ?? "").split("|").map((c) => c.trim());
    return (rows ?? []).map((row) => {
      const cells = String(row).split(" | ");
      // A description may itself contain " | ": join the overflow into the second column.
      while (cells.length > cols.length && cols.length >= 2) cells.splice(1, 2, `${cells[1]} | ${cells[2]}`);
      return Object.fromEntries(cols.map((c, i) => [c, (cells[i] ?? "").trim()]));
    });
  }

  // ─── Data ───────────────────────────────────────────────────────────────────

  const P = R.project ?? {};
  const projectTitle = P.name ?? "Project";
  const fileStem = safeName(`${P.number ? `${P.number} ` : ""}${P.short_name ?? projectTitle.replace(/^\d+\s*-\s*/, "")} CR ${monthShort}`);
  const H = R.headline ?? {};
  // The heading of every comparison column. "Last month" unless the report says the snapshot
  // compared with is not last month's (compared_label), in which case the snapshot is named.
  const LM = R.compared_label ? String(R.compared_label) : "Last month";
  const MOVED = R.compared_label ? "Moved since then" : "Moved this month";
  const BT = R.budget_totals ?? {};
  const bt = (name, which = "current") => {
    const v = BT[name];
    return v && typeof v === "object" ? n(v[which]) : which === "current" ? n(v) : 0;
  };
  /** Last month's figure, or null when there is no last month to compare with. A real nil stays 0. */
  const btHasPrev = (name) => {
    const v = BT[name];
    return !!v && typeof v === "object" && v.previous !== undefined && v.previous !== null;
  };
  const btPrev = (name) => (btHasPrev(name) ? bt(name, "previous") : null);

  if (!R.cost_codes?.columns || !/original budget/.test(R.cost_codes.columns)) {
    throw new Error('The report needs cost_codes with every budget column (the table must include "original budget").');
  }
  const compared = /prev over\/\(under\)/.test(R.cost_codes.columns);
  const codes = parseTable(R.cost_codes.columns, R.cost_codes.rows).map((c) => ({
    code: c.code,
    description: c.description,
    original: n(c["original budget"]),
    abc: n(c["approved budget changes"]),
    hcv: n(c["approved head contract variations"]),
    revised: n(c["revised budget"]),
    pendingVars: n(c["pending variations"]),
    committed: n(c.committed),
    direct: n(c["direct costs"]),
    pendingCost: n(c["pending cost changes"]),
    jtd: n(c["job to date"]),
    ftc: n(c["forecast to complete"]),
    eac: n(c["est. cost at completion"]),
    ou: n(c["over/(under)"]),
    prevOu: compared ? n(c["prev over/(under)"]) : null,
    ftcMove: compared ? n(c["FTC movement"]) : null,
  }));
  const reasons = R.reasons ?? {};

  // Groups: every code with a result goes in exactly one group, so the groups always tie.
  const groupOf = new Map();
  for (const g of R.groups ?? []) for (const code of g.codes ?? []) if (!groupOf.has(code)) groupOf.set(code, g.name);
  const UNGROUPED = "Not grouped yet";
  for (const c of codes) {
    c.group = groupOf.get(c.code) ?? (Math.abs(c.ou) >= 0.5 || Math.abs(c.prevOu ?? 0) >= 0.5 ? UNGROUPED : "");
  }
  const groups = [...(R.groups ?? [])];
  if (codes.some((c) => c.group === UNGROUPED)) groups.push({ name: UNGROUPED, reason: "[PM to confirm: these codes have a result but no group yet]" });

  const total = (k) => r2(codes.reduce((s, c) => s + n(c[k]), 0));
  const T = {
    original: total("original"), revised: total("revised"), pendingVars: total("pendingVars"), jtd: total("jtd"),
    ftc: total("ftc"), eac: total("eac"), ou: total("ou"), prevOu: compared ? total("prevOu") : null,
  };

  // Figures for the summary and Annex A.
  const contractOriginal = n(H.original_contract_sum) || bt("Original budget");
  const hcvNow = n(H.approved_variations) || bt("Approved Head Contract Variations");
  const abcNow = bt("Approved budget changes");
  // Contract sum = revised budget: original + approved budget changes (provisional sum and other adjustments) + approved variations.
  const contractNow = n(H.revised_contract_sum) || contractOriginal + abcNow + hcvNow;
  const pendingNow = n(H.pending_variations) || bt("Pending VARs");
  const pendingPrev = bt("Pending VARs", "previous");
  const eacNow = n(H.forecast_cost_at_completion) || T.eac;
  const eacPrev = n(H.previous?.forecast_cost_at_completion);
  const hasPrev = !!H.previous;
  const heldPrev = R.held_budget && R.held_budget.previous !== undefined && R.held_budget.previous !== null ? n(R.held_budget.previous) : null;
  // What the capture could not read: shown as "Not known", never as none or nil.
  const NK = R.not_known ?? {};
  const NK_LABELS = {
    variations: "Client variations not yet approved", commitments: "Commitments (unsigned, and trade value let)", change_events: "Change events with cost but no client revenue",
    eots: "Open EOTs and delay notices", unapproved_recoveries: "Unapproved recoveries in the forecast", money_to_chase: "Money to chase",
  };
  const held = R.held_budget ?? null;
  const cash = R.cash_position ?? {};
  const claim = R.client_claims?.latest_claim ?? null;
  // Claimed to date is null when no client claim could be counted, or the claims could not be read. Not known is not nil.
  const claimedKnown = cash.claimed_from_client_incl_retention !== null && cash.claimed_from_client_incl_retention !== undefined;

  // Prelims (Fleek staff) and contingency for the Annex A cost summary.
  const prelimRe = R.annex?.prelims_pattern ? new RegExp(R.annex.prelims_pattern, "i") : /site manager|project manager|site engineer|project engineer|contracts? admin|foreman|cadet|construction manager|whs.?e? manager|project coordinator/i;
  const prelimCodes = new Set(R.annex?.prelims_codes ?? codes.filter((c) => prelimRe.test(c.description)).map((c) => c.code));
  // The original budget includes the margin code, so the original cost is the original budget less margin.
  const marginCodes = new Set(R.annex?.margin_codes ?? codes.filter((c) => /margin|profit/i.test(c.description)).map((c) => c.code));
  const contingencyCodes = new Set(R.annex?.contingency_codes ?? codes.filter((c) => /contingenc/i.test(c.description)).map((c) => c.code));

  // ─── Previous month (carry forward) ─────────────────────────────────────────

  const prevAnswers = new Map();
  const prevAnnex = new Map();
  let prevMonthLabel = "";
  const previousFile = opts.previous ?? null;
  if (previousFile) {
    const pwb = new ExcelJS.Workbook();
    await pwb.xlsx.load(previousFile);
    const val = (cell) => {
      const v = cell?.value;
      if (v && typeof v === "object" && "result" in v) return v.result;
      if (v && typeof v === "object" && "richText" in v) return v.richText.map((t) => t.text).join("");
      return v;
    };
    prevMonthLabel = String(val(pwb.getWorksheet("Summary")?.getCell("B3")) ?? opts.previousName ?? "last month");
    const tc = pwb.getWorksheet("To confirm");
    tc?.eachRow((row, i) => {
      if (i < 6) return;
      const ref = String(val(row.getCell(1)) ?? "").trim();
      if (!ref) return;
      prevAnswers.set(ref, {
        status: String(val(row.getCell(8)) ?? "Open"),
        answer: val(row.getCell(9)) ?? "",
        initials: val(row.getCell(10)) ?? "",
        date: val(row.getCell(11)) ?? "",
        since: String(val(row.getCell(12)) ?? "").match(/open since (.+)$/i)?.[1] ?? prevMonthLabel,
      });
    });
    const an = pwb.getWorksheet("Annex A");
    an?.eachRow((row) => {
      const key = String(val(row.getCell(8)) ?? "").trim();
      if (!key) return;
      // % let is in column D of its row; everything else is "this month" in column C.
      const v = val(row.getCell(key === "trade_pct" ? 4 : 3));
      // "Not known" or a blank is not nil: leave it out so last month shows blank.
      if (typeof v === "number" && Number.isFinite(v)) prevAnnex.set(key, v);
    });
  }

  // Answers kept outside a workbook (Holdpoint keeps them with the project).
  const keptAnswers = opts.answers ?? null;
  for (const [id, a] of Object.entries(keptAnswers ?? {})) {
    prevAnswers.set(id, { status: a.status ?? "Open", answer: a.answer ?? "", initials: a.initials ?? "", date: a.date ?? "", since: a.since ?? (prevMonthLabel || "an earlier month"), note: a.note });
  }

  // ─── Items to confirm ───────────────────────────────────────────────────────

  const confirm = [];
  const seen = new Set();
  const addConfirm = (item) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    confirm.push(item);
  };
  if (!claimedKnown) {
    addConfirm({ id: "data:claimed-not-known", area: "Cash position", item: "Claimed to date is not known", figure: null, why: cash.not_known ?? "No client claim in Procore could be counted, so the cash position cannot be worked out.", who: "CA" });
  }
  for (const [key, why] of Object.entries(NK)) {
    addConfirm({ id: `data:${key}-not-known`, area: "Data", item: `${NK_LABELS[key] ?? key}: not known`, figure: null, why: String(why), who: "CA" });
  }
  (R.data_check?.problems ?? []).forEach((problem, i) => {
    addConfirm({ id: `data:problem:${String(problem).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 50)}:${i + 1}`, area: "Data check", item: String(problem), figure: null, why: "Found when the figures were read from Procore. Capture the month again before relying on this report.", who: "Report preparer" });
  });
  for (const c of R.confirm ?? []) addConfirm({ id: c.id ?? `pm:${c.item}`.slice(0, 80), area: c.area ?? "PM", item: c.item, figure: c.figure ?? null, why: c.why ?? "", who: c.who ?? "PM" });
  const checkLabels = {
    possible_double_count: "Possible double count", double_count_corrected: "Double count corrected since last month", negative_forecast: "Negative forecast",
    cost_above_forecast_final: "Spend above forecast final cost", pending_cost_change_dropped: "Pending cost change dropped", cost_without_budget: "Cost with no budget",
    held_budget_released: "Held budget released", forecast_removed: "Forecast removed", moved_without_note: "Moved with no forecast note",
    cost_to_date_fell: "Cost to date fell", budget_change_withdrawn: "Approved budget changes fell", budget_changes_not_nil: "Approved budget changes do not net to nil",
  };
  for (const f of parseTable(R.forecast_checks?.format ?? "check | code | amount | detail", R.forecast_checks?.rows)) {
    // Two budget lines can share a code (two "Uncoded" lines): each finding keeps its own item.
    let id = `check:${f.check}:${f.code}`;
    for (let k = 2; seen.has(id); k++) id = `check:${f.check}:${f.code}:${k}`;
    addConfirm({ id, area: "Forecast check", item: f.code ? `${f.code}: ${checkLabels[f.check] ?? f.check}` : `Whole budget: ${checkLabels[f.check] ?? f.check}`, figure: n(f.amount), why: f.detail, who: f.code ? "PM" : "PM / CA" });
  }
  for (const m of parseTable(R.money_to_chase?.format ?? "item | amount | detail", R.money_to_chase?.rows)) {
    addConfirm({ id: `chase:${m.item}`.slice(0, 80), area: "Money to chase", item: m.item, figure: n(m.amount), why: m.detail, who: "PM / CA" });
  }
  const ANSWER_LABELS = {
    summary: "Where we're at", drivers: "What's driving it", heading: "Where it's heading", changes: "Forecast changes", risks_not_costed: "Risks not in the forecast",
    packages_to_let: "Packages to let", replacement_labour: "Replacement labour", sub_claims: "Subcontractor claims", variations_submitted: "Variations submitted",
    variations_outstanding: "Variations outstanding", notices_eots: "Notices and EOTs", on_program: "Program", critical_path: "Critical path",
    forecast_reflects_pc: "Forecast to completion", extended_prelims: "Extended prelims", overtime: "Overtime and acceleration", delay_recovery: "Delay cost recovery", focus: "Project focus",
  };
  for (const [key, lines] of Object.entries(R.answers ?? {})) {
    for (const m of [lines].flat().join("\n").matchAll(/\[PM to confirm:?\s*([^\]]*)\]/g)) {
      const what = m[1].trim();
      const label = ANSWER_LABELS[key] ?? key;
      addConfirm({ id: `text:${key}:${what.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 60)}`, area: "Report wording", item: what ? `${label}: ${what}` : `${label}: answer needed`, figure: null, why: "Left open in the report text.", who: "PM" });
    }
  }
  for (const g of R.groups ?? []) for (const m of String(g.reason ?? "").matchAll(/\[PM to confirm:?\s*([^\]]*)\]/g)) {
    addConfirm({ id: `text:group:${g.name}`.slice(0, 80), area: "Report wording", item: `${g.name}: ${m[1].trim() || "reason needed"}`, figure: null, why: "Left open in the report text.", who: "PM" });
  }
  const CHECKLIST = [
    "Approved variations approved and transferred in software",
    "Purchase orders and subcontracts closed out where required",
    "Cost forecasting completed",
    "Cashflow forecast (revenue and cost) completed and submitted, totals match current contract sum and cost forecast",
  ];
  for (const item of CHECKLIST) addConfirm({ id: `checklist:${item.slice(0, 40)}`, area: "Checklist", item, figure: null, why: "Annex A cost reporting checklist.", who: "PM" });
  for (const c of confirm) {
    const p = prevAnswers.get(c.id);
    c.status = p?.status && STATUSES.includes(p.status) ? p.status : "Open";
    c.answer = p?.answer ?? "";
    c.initials = p?.initials ?? "";
    c.date = p?.date ?? "";
    c.note = p ? (p.note ?? (c.status === "Open" ? `Open since ${p.since}` : `Answered ${p.since}`)) : previousFile || keptAnswers ? "New this month" : "";
  }
  const openCount = confirm.filter((c) => c.status === "Open").length;

  // ─── Excel ──────────────────────────────────────────────────────────────────

  function newBook() {
    const wb = new ExcelJS.Workbook();
    wb.creator = "Fleek cost report builder";
    wb.calcProperties.fullCalcOnLoad = true;
    return wb;
  }
  const F = (formula, result) => ({ formula, result: result === undefined ? undefined : r2(result) });
  function style(cell, s) {
    if (s.fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: s.fill } };
    if (s.font) cell.font = { name: "Arial", size: 9, ...s.font };
    if (s.fmt) cell.numFmt = s.fmt;
    if (s.wrap || s.align || s.border) cell.alignment = { vertical: "top", wrapText: !!s.wrap, horizontal: s.align };
    if (s.border) cell.border = { top: { style: "thin", color: { argb: "FFBFBFBF" } }, bottom: { style: "thin", color: { argb: "FFBFBFBF" } }, left: { style: "thin", color: { argb: "FFBFBFBF" } }, right: { style: "thin", color: { argb: "FFBFBFBF" } } };
  }
  /** Sheets are created up front in reading order, then filled; this reuses the empty one. */
  function sheet(wb, name, widths, frozen = 0) {
    const ws = wb.getWorksheet(name) ?? wb.addWorksheet(name);
    if (frozen) ws.views = [{ state: "frozen", ySplit: frozen }];
    ws.columns = widths.map((w) => ({ width: w }));
    return ws;
  }
  function title(ws, text, sub) {
    ws.getCell("A1").value = text;
    style(ws.getCell("A1"), { font: { bold: true, size: 13, color: { argb: C.navy } } });
    if (sub) {
      ws.getCell("A2").value = sub;
      style(ws.getCell("A2"), { font: { italic: true, size: 9, color: { argb: "FF595959" } } });
    }
  }
  /** Header row; kinds: "p" typed from Procore (blue), "f" formula (green), "i" PM input (yellow), "" plain. */
  function header(ws, rowNo, labels, kinds = []) {
    labels.forEach((label, i) => {
      const cell = ws.getRow(rowNo).getCell(i + 1);
      cell.value = label;
      const k = kinds[i] ?? "";
      style(cell, {
        fill: k === "f" ? C.green : k === "i" ? "FFBF8F00" : C.navy,
        font: { bold: true, color: { argb: C.white } },
        wrap: true,
        border: true,
      });
    });
    ws.getRow(rowNo).height = 30;
  }
  function legend(ws, rowNo) {
    const items = [["Blue header: typed from Procore", C.navy], ["Green header: Excel formula", C.green], ["Yellow cell: PM to fill in or confirm", "FFBF8F00"]];
    items.forEach(([text, colour], i) => {
      const cell = ws.getRow(rowNo).getCell(1 + i * 3);
      cell.value = text;
      style(cell, { font: { size: 8, bold: true, color: { argb: colour } } });
    });
  }
  const inputCell = (cell, value) => {
    cell.value = value ?? null;
    style(cell, { fill: C.yellow, border: true, wrap: true });
  };

  // All codes: the source every other sheet points at. Same column letters as the Top 20 sheet.
  const CODE_COLS = ["Group", "Cost code", "Description", "(D) Original budget", "(E) Approved budget changes", "(F) Approved head contract variations", "(G) Revised budget = D+E+F", "(H) Committed costs", "(I) Direct costs", "(J) Pending variations", "(K) Pending cost changes", "(L) Job to date (info only)", "(M) Projected budget = G+J", "(N) Projected costs = H+I+K", "(O) Forecast to complete", "(P) Est. cost at completion = N+O", "(Q) Projected under / (over) = M-P", `(R) ${LM} under / (over)`, "(S) Movement = Q-R", "Reason", "Procore under / (over) (check)"];
  const CODE_KINDS = ["i", "p", "p", "p", "p", "p", "f", "p", "p", "p", "p", "p", "f", "f", "p", "f", "f", "p", "f", "i", "p"];
  const FIRST = 5;
  const codeRow = new Map();

  function codeRowValues(r, c, withGroup) {
    return [
      withGroup ? c.group : null, c.code, c.description, c.original, c.abc, c.hcv, F(`D${r}+E${r}+F${r}`, c.original + c.abc + c.hcv),
      c.committed, c.direct, c.pendingVars, c.pendingCost, c.jtd, F(`G${r}+J${r}`, c.revised + c.pendingVars), F(`H${r}+I${r}+K${r}`, c.committed + c.direct + c.pendingCost),
      c.ftc, F(`N${r}+O${r}`, c.committed + c.direct + c.pendingCost + c.ftc), F(`M${r}-P${r}`, c.revised + c.pendingVars - (c.committed + c.direct + c.pendingCost + c.ftc)),
    ];
  }
  function styleNumberRow(row, from, to, fmt = NUM) {
    for (let i = from; i <= to; i++) style(row.getCell(i), { fmt, border: true });
  }

  function allCodesSheet(wb) {
    const ws = sheet(wb, "All codes", [22, 11, 30, 13, 12, 13, 13, 13, 12, 12, 12, 13, 13, 13, 13, 13, 14, 14, 12, 50, 13], 4);
    title(ws, `${projectTitle}: every cost code, ${monthLong}`, `${R.basis ?? ""} Compared with ${R.compared_to ?? "no snapshot"}. Under / (over): brackets = over budget.`);
    legend(ws, 3);
    header(ws, 4, CODE_COLS, CODE_KINDS);
    codes.forEach((c, i) => {
      const r = FIRST + i;
      codeRow.set(c.code, r);
      const row = ws.getRow(r);
      const vals = codeRowValues(r, c, true);
      vals.forEach((v, k) => (row.getCell(k + 1).value = v));
      row.getCell(18).value = c.prevOu;
      row.getCell(19).value = compared ? F(`Q${r}-R${r}`, c.ou - (c.prevOu ?? 0)) : null;
      row.getCell(20).value = reasons[c.code] ?? null;
      row.getCell(21).value = c.ou;
      styleNumberRow(row, 4, 19);
      style(row.getCell(21), { fmt: NUM, font: { color: { argb: "FF808080" } } });
      style(row.getCell(1), { border: true, wrap: true, fill: c.group === UNGROUPED ? C.amber : undefined });
      style(row.getCell(2), { border: true });
      style(row.getCell(3), { border: true, wrap: true });
      style(row.getCell(20), { border: true, wrap: true });
    });
    const last = FIRST + codes.length - 1;
    const t = last + 1;
    const tr = ws.getRow(t);
    tr.getCell(2).value = "Whole project";
    tr.getCell(3).value = "All cost codes";
    for (let col = 4; col <= 21; col++) {
      if (col === 20) continue;
      const L = ws.getColumn(col).letter;
      tr.getCell(col).value = F(`SUM(${L}${FIRST}:${L}${last})`);
    }
    tr.getCell(17).value = F(`SUM(Q${FIRST}:Q${last})`, T.ou);
    styleNumberRow(tr, 4, 21);
    for (let col = 1; col <= 21; col++) style(tr.getCell(col), { font: { bold: true }, fill: C.grey, fmt: col >= 4 ? NUM : undefined, border: true });
    const chk = t + 2;
    ws.getCell(`B${chk}`).value = "Rows where the formula result differs from Procore by more than $1:";
    ws.getCell(`Q${chk}`).value = F(`SUMPRODUCT(--(ABS(Q${FIRST}:Q${last}-U${FIRST}:U${last})>1))`, 0);
    style(ws.getCell(`Q${chk}`), { font: { bold: true, color: { argb: C.red } } });
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: last, column: 21 } };
    return { ws, first: FIRST, last, total: t };
  }

  function top20Sheet(wb, ac) {
    const ws = sheet(wb, "Top 20", [4, 11, 30, 13, 12, 13, 13, 13, 12, 12, 12, 13, 13, 13, 13, 13, 14, 70], 4);
    title(ws, `${projectTitle}: top 20 overruns, ${monthLong}`, `${R.basis ?? ""} Ranked by projected under / (over). Brackets = over budget.`);
    legend(ws, 3);
    header(ws, 4, ["#", ...CODE_COLS.slice(1, 17), "Reason for overrun"], ["", ...CODE_KINDS.slice(1, 17), "i"]);
    const top = codes.filter((c) => c.ou < -0.5).sort((a, b) => a.ou - b.ou).slice(0, 20);
    top.forEach((c, i) => {
      const r = 5 + i;
      const row = ws.getRow(r);
      const vals = codeRowValues(r, c, false);
      vals[0] = i + 1;
      vals.forEach((v, k) => (row.getCell(k + 1).value = v));
      row.getCell(18).value = reasons[c.code] ?? "[PM to confirm: reason]";
      styleNumberRow(row, 4, 17);
      style(row.getCell(18), { border: true, wrap: true, fill: reasons[c.code] ? undefined : C.yellow });
      style(row.getCell(3), { border: true, wrap: true });
    });
    const t = 5 + top.length;
    const tr = ws.getRow(t);
    tr.getCell(2).value = "Top 20";
    tr.getCell(17).value = F(`SUM(Q5:Q${t - 1})`, top.reduce((s, c) => s + c.ou, 0));
    tr.getCell(18).value = F(`"Whole project: "&TEXT('All codes'!Q${ac.total},"#,##0;(#,##0)")&". Other codes net: "&TEXT('All codes'!Q${ac.total}-Q${t},"#,##0;(#,##0)")`);
    for (let col = 1; col <= 18; col++) style(tr.getCell(col), { font: { bold: true }, fill: C.grey, fmt: NUM, border: true });
    ws.getCell(`B${t + 2}`).value = "How the columns work: G = D+E+F. M = G+J. N = H+I+K. P = N+O. Q = M-P. L (job to date) is for information and is not in any total.";
    style(ws.getCell(`B${t + 2}`), { font: { italic: true, size: 8 } });
  }

  function movementsSheet(wb) {
    const ws = sheet(wb, "Movements", [11, 30, 22, 14, 14, 14, 14, 70], 4);
    title(ws, `${projectTitle}: what moved since ${R.compared_to ?? "last month"}`, "Every code whose under / (over) moved by $1,000 or more, worst first. Positive movement = better.");
    legend(ws, 3);
    header(ws, 4, ["Cost code", "Description", "Group", `${LM} under / (over)`, "This month under / (over)", "Movement", "Forecast to complete movement", "Why it moved"], ["p", "p", "i", "p", "f", "f", "p", "i"]);
    if (!compared) {
      ws.getCell("A5").value = "No snapshot to compare with, so there are no movements this month.";
      return;
    }
    const moved = codes.filter((c) => Math.abs(c.ou - (c.prevOu ?? 0)) >= 1000).sort((a, b) => (a.ou - a.prevOu) - (b.ou - b.prevOu));
    moved.forEach((c, i) => {
      const r = 5 + i;
      const row = ws.getRow(r);
      const src = codeRow.get(c.code);
      row.values = [c.code, c.description, c.group, F(`'All codes'!R${src}`, c.prevOu), F(`'All codes'!Q${src}`, c.ou), F(`E${r}-D${r}`, c.ou - c.prevOu), c.ftcMove, reasons[c.code] ?? "[PM to confirm: why it moved]"];
      styleNumberRow(row, 4, 7);
      style(row.getCell(2), { border: true, wrap: true });
      style(row.getCell(8), { border: true, wrap: true, fill: reasons[c.code] ? undefined : C.yellow });
    });
    const t = 5 + moved.length;
    const tr = ws.getRow(t);
    tr.getCell(1).value = "Codes listed";
    tr.getCell(6).value = F(`SUM(F5:F${t - 1})`);
    tr.getCell(8).value = F(`"Whole project movement: "&TEXT('All codes'!S${FIRST + codes.length},"#,##0;(#,##0)")`);
    for (let col = 1; col <= 8; col++) style(tr.getCell(col), { font: { bold: true }, fill: C.grey, fmt: NUM, border: true });
  }

  function groupsSheet(wb, ac) {
    const ws = sheet(wb, "Groups", [34, 40, 15, 15, 15, 70], 4);
    title(ws, `${projectTitle}: what's driving the result`, "Every cost code sits in one group (column A of All codes), so the groups add up to the whole project. Change a code's group there and this sheet updates.");
    legend(ws, 3);
    header(ws, 4, ["Group", "Codes", "Under / (over) now", LM, MOVED, "Reason"], ["i", "", "f", "f", "f", "i"]);
    const rng = (col) => `'All codes'!$${col}$${ac.first}:$${col}$${ac.last}`;
    groups.forEach((g, i) => {
      const r = 5 + i;
      const row = ws.getRow(r);
      const members = codes.filter((c) => c.group === g.name);
      const now = members.reduce((s, c) => s + c.ou, 0);
      const prev = members.reduce((s, c) => s + (c.prevOu ?? 0), 0);
      row.values = [g.name, members.map((c) => c.code).join(", "), F(`SUMIF(${rng("A")},A${r},${rng("Q")})`, now), compared ? F(`SUMIF(${rng("A")},A${r},${rng("R")})`, prev) : null, compared ? F(`C${r}-D${r}`, now - prev) : null, g.reason ?? ""];
      styleNumberRow(row, 3, 5);
      style(row.getCell(1), { border: true, wrap: true, font: { bold: true } });
      style(row.getCell(2), { border: true, wrap: true, font: { size: 8 } });
      style(row.getCell(6), { border: true, wrap: true, fill: g.name === UNGROUPED ? C.amber : undefined });
    });
    const t = 5 + groups.length;
    const tr = ws.getRow(t);
    tr.getCell(1).value = "Total";
    tr.getCell(3).value = F(`SUM(C5:C${t - 1})`, T.ou);
    if (compared) {
      tr.getCell(4).value = F(`SUM(D5:D${t - 1})`, T.prevOu);
      tr.getCell(5).value = F(`SUM(E5:E${t - 1})`, T.ou - T.prevOu);
    }
    tr.getCell(6).value = F(`IF(ABS(C${t}-'All codes'!Q${ac.total})<1,"Ties to the whole project","Does not tie: "&TEXT(C${t}-'All codes'!Q${ac.total},"#,##0;(#,##0)")&" is in codes with no group")`);
    for (let col = 1; col <= 6; col++) style(tr.getCell(col), { font: { bold: true }, fill: C.grey, fmt: NUM, border: true });
  }

  function confirmSheet(wb) {
    const ws = sheet(wb, "To confirm", [14, 4, 15, 40, 13, 60, 10, 12, 45, 9, 11, 18], 5);
    title(ws, `${projectTitle}: items to confirm, ${monthLong}`, "Each item needs a status. Open = not answered yet. Confirmed = the figure stands. Not needed = no action. Updated = changed in Procore or the report (say how in the answer column).");
    ws.getCell("A3").value = "Open items:";
    ws.getCell("C3").value = F(`COUNTIF(H6:H${5 + confirm.length},"Open")`, openCount);
    style(ws.getCell("C3"), { font: { bold: true, size: 12, color: { argb: C.red } } });
    ws.getCell("D3").value = previousFile ? `Answers carried forward from ${prevMonthLabel}. Items answered last month keep their answer; check they still hold.` : "";
    style(ws.getCell("D3"), { font: { italic: true, size: 8 } });
    header(ws, 5, ["Ref (do not edit)", "#", "Area", "Item", "Figure", "Why it matters", "Who", "Status", "PM answer or revised figure", "Initials", "Date", "History"], ["", "", "", "", "p", "", "", "i", "i", "i", "i", ""]);
    ws.getColumn(1).hidden = false;
    confirm.forEach((c, i) => {
      const r = 6 + i;
      const row = ws.getRow(r);
      row.values = [c.id, i + 1, c.area, c.item, c.figure, c.why, c.who, c.status, c.answer, c.initials, c.date, c.note];
      for (let col = 1; col <= 12; col++) style(row.getCell(col), { border: true, wrap: true });
      style(row.getCell(1), { font: { size: 7, color: { argb: "FF808080" } }, border: true });
      style(row.getCell(5), { fmt: NUM, border: true });
      for (const col of [8, 9, 10, 11]) style(row.getCell(col), { fill: C.yellow, border: true, wrap: true });
      row.getCell(8).dataValidation = { type: "list", allowBlank: false, formulae: [`"${STATUSES.join(",")}"`] };
      row.getCell(11).numFmt = "dd/mm/yyyy";
    });
    const end = 5 + confirm.length;
    ws.addConditionalFormatting({
      ref: `H6:H${end}`,
      rules: [
        { type: "expression", formulae: ['$H6="Open"'], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: C.amber } } } },
        { type: "expression", formulae: ['$H6<>"Open"'], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: C.greenFill } } } },
      ],
    });
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: end, column: 12 } };
  }

  function trendSheet(wb) {
    const ws = sheet(wb, "Trend", [30, 13, 15, 15, 15, 15, 11, 15, 12]);
    title(ws, `${projectTitle}: where it's heading`, R.trend?.trend?.note ?? "");
    let r = 4;
    const block = (heading, format, rows, numericFrom, kinds) => {
      ws.getCell(`A${r}`).value = heading;
      style(ws.getCell(`A${r}`), { font: { bold: true, size: 11, color: { argb: C.navy } } });
      r++;
      const objs = parseTable(format, rows);
      const cols = String(format ?? "").split("|").map((c) => c.trim());
      header(ws, r, cols, kinds);
      r++;
      const start = r;
      for (const o of objs) {
        const row = ws.getRow(r);
        cols.forEach((col, i) => {
          const v = o[col];
          row.getCell(i + 1).value = i >= numericFrom && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v;
          style(row.getCell(i + 1), { border: true, fmt: i >= numericFrom ? NUM : undefined });
        });
        r++;
      }
      return { start, end: r - 1 };
    };
    const tr = R.trend ?? {};
    if (tr.trend?.rows?.length) {
      block("Result at each snapshot", tr.trend.format, tr.trend.rows, 2);
      ws.getCell(`A${r}`).value = tr.trend.summary ?? "";
      style(ws.getCell(`A${r}`), { font: { italic: true } });
      r += 2;
    }
    if (tr.cost_of_one_month_delay?.rows?.length) {
      const b = block("Cost of one month's delay", tr.cost_of_one_month_delay.format, tr.cost_of_one_month_delay.rows, 2);
      ws.getCell(`A${r}`).value = "Per month (floor)";
      ws.getCell(`E${r}`).value = F(`SUM(E${b.start}:E${b.end})`, tr.cost_of_one_month_delay.per_month);
      style(ws.getCell(`A${r}`), { font: { bold: true } });
      style(ws.getCell(`E${r}`), { font: { bold: true }, fmt: NUM, fill: C.grey });
      r++;
      ws.getCell(`A${r}`).value = tr.cost_of_one_month_delay.note ?? "";
      style(ws.getCell(`A${r}`), { font: { italic: true, size: 8 } });
      r += 2;
    }
    if (tr.spend_rate) {
      const s = tr.spend_rate;
      ws.getCell(`A${r}`).value = "Spend rate against forecast";
      style(ws.getCell(`A${r}`), { font: { bold: true, size: 11, color: { argb: C.navy } } });
      r++;
      for (const [k, v] of Object.entries(s)) {
        if (Array.isArray(v) || (v && typeof v === "object")) continue;
        ws.getCell(`A${r}`).value = k.replace(/_/g, " ");
        ws.getCell(`B${r}`).value = v;
        r++;
      }
      const under = s.under_forecast;
      if (under?.rows?.length) block("Codes spending faster than their forecast", under.format, under.rows, 2);
      r++;
    }
    if (tr.creeping_codes?.rows?.length) block("Codes that keep getting worse", tr.creeping_codes.format, tr.creeping_codes.rows, 2);
  }

  function registersSheet(wb) {
    const ws = sheet(wb, "Registers", [14, 46, 24, 14, 14, 14, 14]);
    title(ws, `${projectTitle}: registers from Procore`, `Status as at ${fmtDate(R.prepared)}.`);
    let r = 4;
    // x.notKnown: why the register is not known. x.incomplete: what was not checked.
    // x.count / x.total: the whole register's count and total when only some rows are listed.
    const block = (heading, format, rows, numericCols = [], x = {}) => {
      ws.getCell(`A${r}`).value = heading;
      style(ws.getCell(`A${r}`), { font: { bold: true, size: 11, color: { argb: C.navy } } });
      r++;
      const remark = (text, fill) => {
        ws.getCell(`A${r}`).value = text;
        ws.mergeCells(`A${r}:G${r}`);
        style(ws.getCell(`A${r}`), { font: { italic: !fill, bold: !!fill }, wrap: true, fill });
        ws.getRow(r).height = text.length > 110 ? 26 : 14;
        r++;
      };
      if (x.notKnown) {
        remark(`Not known: ${x.notKnown}`, C.amber);
        r++;
        return;
      }
      if (!rows?.length) {
        ws.getCell(`A${r}`).value = "None.";
        r++;
        if (x.incomplete) remark(x.incomplete, C.amber);
        r++;
        return;
      }
      const cols = String(format).split("|").map((c) => c.trim());
      header(ws, r, cols);
      r++;
      const start = r;
      for (const o of parseTable(format, rows)) {
        cols.forEach((col, i) => {
          const cell = ws.getRow(r).getCell(i + 1);
          cell.value = numericCols.includes(col) ? n(o[col]) : o[col];
          style(cell, { border: true, wrap: true, fmt: numericCols.includes(col) ? NUM : undefined });
        });
        r++;
      }
      const end = r - 1;
      const listed = end - start + 1;
      const known = typeof x.count === "number" && Number.isFinite(x.count);
      const more = known && x.count > listed ? x.count - listed : 0;
      if (more) remark(`Plus ${more} more not listed here: the ${listed} shown are the largest or oldest. The whole register is kept in Holdpoint.`);
      const amountCol = cols.findIndex((c) => numericCols.includes(c));
      if (amountCol >= 0) {
        const L = ws.getColumn(amountCol + 1).letter;
        ws.getCell(`A${r}`).value = known ? `Total (${x.count} item${x.count === 1 ? "" : "s"})` : "Total";
        // The register's own total where it is known (to the cent, and it covers rows not listed); else the rows added up.
        ws.getCell(`${L}${r}`).value = typeof x.total === "number" && Number.isFinite(x.total) ? r2(x.total) : F(`SUM(${L}${start}:${L}${end})`);
        style(ws.getCell(`${L}${r}`), { font: { bold: true }, fmt: typeof x.total === "number" ? NUM2 : NUM, fill: C.grey });
        style(ws.getCell(`A${r}`), { font: { bold: true } });
        r++;
      }
      if (x.incomplete) remark(x.incomplete, C.amber);
      r++;
    };
    const numOr = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    block("Money to chase", R.money_to_chase?.format ?? "item | amount | detail", R.money_to_chase?.rows, ["amount"], { incomplete: NK.money_to_chase });
    block("Client variations not yet approved", R.variations?.format, R.variations?.rows, ["amount"], { notKnown: NK.variations, count: numOr(R.variations?.total), total: numOr(R.variations?.value) });
    block("Commitments not executed (unsigned)", R.commitments_not_executed?.format, R.commitments_not_executed?.rows, ["revised value"], { notKnown: NK.commitments, count: numOr(R.commitments_not_executed?.total), total: numOr(R.commitments_not_executed?.value) });
    block("Change events with cost but no client revenue", R.change_events_no_revenue?.format, R.change_events_no_revenue?.rows, ["cost", "revenue"], { notKnown: NK.change_events, count: numOr(R.change_events_no_revenue?.count), total: numOr(R.change_events_no_revenue?.total) });
    block("Open EOTs and delay notices", R.eots?.format, R.eots?.rows, [], { notKnown: NK.eots });
    block("Unapproved recoveries in the forecast", R.unapproved_recoveries?.format ?? "line", R.unapproved_recoveries?.lines ?? R.unapproved_recoveries?.rows, [], { notKnown: NK.unapproved_recoveries });
  }

  /** Annex A, Monthly Project Status Report. Column H holds a key per row so next month can read it back. */
  function annexSheet(wb, ac) {
    const ws = sheet(wb, "Annex A", [50, 17, 17, 17, 17, 60, 2, 4]);
    ws.getColumn(8).hidden = true;
    title(ws, "Monthly Project Status Report (Annex A)", `${projectTitle}. ${R.basis ?? ""}`);
    const A = R.annex ?? {};
    const pg = R.program ?? {};
    const last = (key, fallback) => (prevAnnex.has(key) ? prevAnnex.get(key) : fallback ?? null);
    const acQ = `'All codes'!`;
    let r = 4;
    const kv = (label, value, input) => {
      ws.getCell(`A${r}`).value = label;
      style(ws.getCell(`A${r}`), { font: { bold: true } });
      if (input) inputCell(ws.getCell(`B${r}`), value);
      else ws.getCell(`B${r}`).value = value;
      r++;
    };
    kv("Report month", monthLong);
    kv("Project", projectTitle);
    kv("Project address", P.address ?? "[PM to confirm]", !P.address);
    kv("Project manager", P.pm ?? "[PM to confirm]", !P.pm);
    kv("Contracts admin", P.ca ?? "[PM to confirm]", !P.ca);
    kv("Site manager", P.site_manager ?? "[PM to confirm]", !P.site_manager);
    kv("Construction manager", P.cm ?? "[PM to confirm]", !P.cm);
    kv("Date prepared", fmtDate(R.prepared));
    r++;
    const sec = (text) => {
      ws.getCell(`A${r}`).value = text;
      style(ws.getCell(`A${r}`), { font: { bold: true, size: 11, color: { argb: C.white } }, fill: C.navy });
      for (let col = 2; col <= 6; col++) style(ws.getCell(r, col), { fill: C.navy });
      r++;
    };
    // Contract dates
    sec("Contract dates");
    header(ws, r, ["", "Commencement (site)", "Original date for PC", "Current forecast PC", "Delay (months)", "Source"], ["", "i", "i", "i", "f", ""]);
    r++;
    const dateCell = (cell, iso) => {
      const d = iso ? new Date(iso) : null;
      inputCell(cell, d && !Number.isNaN(d.getTime()) ? d : null);
      cell.numFmt = "dd/mm/yyyy";
    };
    ws.getCell(`A${r}`).value = "Contract dates";
    dateCell(ws.getCell(`B${r}`), pg.commencement);
    dateCell(ws.getCell(`C${r}`), pg.contract_pc);
    dateCell(ws.getCell(`D${r}`), pg.forecast_pc);
    // Delay is measured from the revised date for PC (approved extensions of time) where there is one.
    const base = `IF(ISNUMBER(C${r + 1}),C${r + 1},C${r})`;
    ws.getCell(`E${r}`).value = F(`IF(AND(ISNUMBER(${base}),ISNUMBER(D${r})),ROUND((D${r}-${base})/30.44,1),"")`);
    ws.getCell(`F${r}`).value = pg.source ?? "";
    r++;
    ws.getCell(`A${r}`).value = "Revised date for PC (approved extensions of time)";
    dateCell(ws.getCell(`C${r}`), pg.revised_contract_pc);
    ws.getCell(`F${r}`).value = pg.revised_contract_pc ? "Delay is measured from this date." : "Leave blank if no extension of time is approved: delay is then measured from the original date.";
    r += 2;

    // Financial overview: one consistent basis (approved contract sum less forecast final cost).
    sec("Financial overview (ex GST)");
    header(ws, r, ["", "Original", "This month", LM, "Movement", "Notes"], ["", "p", "p", "p", "f", ""]);
    r++;
    const rows = {};
    const line = (key, label, orig, now, prev, note, opts = {}) => {
      rows[key] = r;
      ws.getCell(`A${r}`).value = label;
      ws.getCell(`B${r}`).value = orig;
      ws.getCell(`C${r}`).value = now;
      ws.getCell(`D${r}`).value = prev;
      if (!opts.noMove) ws.getCell(`E${r}`).value = F(`IF(ISNUMBER(D${r}),C${r}-D${r},"")`);
      ws.getCell(`F${r}`).value = note ?? "";
      ws.getCell(`H${r}`).value = key;
      for (let col = 1; col <= 6; col++) style(ws.getCell(r, col), { border: true, wrap: col === 6 || col === 1, fmt: col >= 2 && col <= 5 ? opts.fmt ?? NUM2 : undefined, font: opts.bold ? { bold: true } : undefined, fill: opts.bold ? C.grey : undefined });
      if (opts.inputPrev && (prev === null || prev === undefined)) style(ws.getCell(`D${r}`), { fill: C.yellow });
      r++;
    };
    line("contract_original", "Contract sum (original)", contractOriginal, contractOriginal, last("contract_original", contractOriginal), "Should not change month to month. Variations go below.");
    line("abc", "Provisional sum and other budget adjustments", 0, abcNow, last("abc", btPrev("Approved budget changes")), "Approved budget changes in Procore. Check each one is a real contract adjustment, not a cost transfer.");
    line("hcv", "Approved head contract variations", 0, hcvNow, last("hcv", btPrev("Approved Head Contract Variations")), "From the Procore budget.");
    line("contract_total", "Total contract sum", F(`B${rows.contract_original}+B${rows.abc}+B${rows.hcv}`), F(`C${rows.contract_original}+C${rows.abc}+C${rows.hcv}`, contractNow), F(`IF(AND(ISNUMBER(D${rows.contract_original}),ISNUMBER(D${rows.hcv})),D${rows.contract_original}+N(D${rows.abc})+D${rows.hcv},"")`), "Must equal the head contract's revised contract sum.", { bold: true });
    const marginRefs = codes.filter((c) => marginCodes.has(c.code)).map((c) => `${acQ}D${codeRow.get(c.code)}`);
    const marginOrig = codes.filter((c) => marginCodes.has(c.code)).reduce((s, c) => s + c.original, 0);
    line("eac", "Forecast final cost (estimated cost at completion)", F(`${acQ}D${ac.total}${marginRefs.length ? "-" + marginRefs.join("-") : ""}`, T.original - marginOrig), F(`${acQ}P${ac.total}`, eacNow), last("eac", hasPrev && H.previous.forecast_cost_at_completion !== undefined && H.previous.forecast_cost_at_completion !== null ? eacPrev : null), `Procore budget, all codes. Original = original budget less the margin code${marginRefs.length ? ` (${[...marginCodes].join(", ")})` : ""}.`);
    line("gp", "Gross profit / (loss) on approved figures", F(`B${rows.contract_total}-B${rows.eac}`), F(`C${rows.contract_total}-C${rows.eac}`, contractNow - eacNow), F(`IF(AND(ISNUMBER(D${rows.eac}),ISNUMBER(D${rows.contract_total})),D${rows.contract_total}-D${rows.eac},"")`), "Contract sum less forecast final cost. Pending variations are not in this figure.", { bold: true });
    line("margin", "Margin on approved figures", F(`IF(B${rows.contract_total},B${rows.gp}/B${rows.contract_total},0)`), F(`IF(C${rows.contract_total},C${rows.gp}/C${rows.contract_total},0)`), F(`IF(AND(ISNUMBER(D${rows.gp}),D${rows.contract_total}<>0),D${rows.gp}/D${rows.contract_total},"")`), "Profit ÷ total contract sum.", { fmt: PCT });
    line("pending", "Pending variations (not yet approved)", 0, pendingNow, last("pending", btPrev("Pending VARs")), "Included in Procore's projected over / under.");
    line("gp_pending", "Gross profit / (loss) including pending variations", null, F(`C${rows.gp}+C${rows.pending}`, contractNow - eacNow + pendingNow), F(`IF(AND(ISNUMBER(D${rows.gp}),ISNUMBER(D${rows.pending})),D${rows.gp}+D${rows.pending},"")`), "Procore's projected over / under. Quote with the label.");
    if (held) line("held", "Held budget still under spend (margin, contingency, insurance and similar)", null, n(held.under_budget), last("held", heldPrev), `Codes: ${(held.codes ?? []).join(", ")}. Not a trade saving.`);
    if (held) line("without_held", "Result without held budget", null, F(`C${rows.gp_pending}-C${rows.held}`, contractNow - eacNow + pendingNow - n(held.under_budget)), F(`IF(AND(ISNUMBER(D${rows.gp_pending}),ISNUMBER(D${rows.held})),D${rows.gp_pending}-D${rows.held},"")`), "What the job makes from the work itself.", { bold: true });
    r++;

    sec("Cost summary");
    header(ws, r, ["", "Original budget", "This month", LM, "Movement", "Notes"], ["", "p", "f", "p", "f", ""]);
    r++;
    const sumCodes = (set, col) => {
      const refs = codes.filter((c) => set.has(c.code)).map((c) => `${acQ}${col}${codeRow.get(c.code)}`);
      return refs.length ? refs.join("+") : "0";
    };
    const prelimEac = codes.filter((c) => prelimCodes.has(c.code)).reduce((s, c) => s + c.eac, 0);
    const prelimOrig = codes.filter((c) => prelimCodes.has(c.code)).reduce((s, c) => s + c.original, 0);
    const contFtc = codes.filter((c) => contingencyCodes.has(c.code)).reduce((s, c) => s + c.ftc, 0);
    line("prelims", "Fleek staff prelims (SM, PM, SE, CA, foreman)", F(sumCodes(prelimCodes, "D"), prelimOrig), F(sumCodes(prelimCodes, "P"), prelimEac), last("prelims"), `Codes: ${[...prelimCodes].join(", ") || "none found"}.`, { inputPrev: true });
    line("contingency", "Contingency still in the forecast", null, F(sumCodes(contingencyCodes, "O"), contFtc), last("contingency"), `Forecast to complete on ${[...contingencyCodes].join(", ") || "no contingency code"}.`, { inputPrev: true });
    line("direct", "Direct costs (everything else)", F(`'All codes'!D${ac.total}-B${rows.prelims}`), F(`C${rows.eac}-C${rows.prelims}-C${rows.contingency}`, eacNow - prelimEac - contFtc), last("direct"), "Forecast final cost less prelims and contingency.", { inputPrev: true });
    line("cost_check", "Total (ties to forecast final cost)", null, F(`C${rows.prelims}+C${rows.contingency}+C${rows.direct}`, eacNow), null, "", { bold: true, noMove: true });
    r++;

    sec("Cash position (ex GST)");
    header(ws, r, ["", "Claimed incl retention", "Costs to date", "Cash position", "Retention held by client", "Cash position less retention"], ["", "p", "p", "f", "p", "f"]);
    r++;
    rows.cash = r;
    ws.getCell(`A${r}`).value = claim ? `Head contract claims (to claim ${claim.number}, ${claim.period ?? ""})` : "Head contract claims";
    if (claimedKnown) ws.getCell(`B${r}`).value = n(cash.claimed_from_client_incl_retention);
    else inputCell(ws.getCell(`B${r}`), "Not known");
    ws.getCell(`C${r}`).value = n(cash.costs_to_date) || F(`${acQ}L${ac.total}`, T.jtd);
    ws.getCell(`D${r}`).value = F(`IF(ISNUMBER(B${r}),B${r}-C${r},"Not known")`, claimedKnown ? n(cash.claimed_from_client_incl_retention) - n(cash.costs_to_date) : undefined);
    if (claimedKnown) ws.getCell(`E${r}`).value = n(cash.retention_held_by_client);
    else inputCell(ws.getCell(`E${r}`), null);
    ws.getCell(`F${r}`).value = F(`IF(AND(ISNUMBER(D${r}),ISNUMBER(E${r})),D${r}-E${r},"Not known")`, claimedKnown ? n(cash.claimed_from_client_incl_retention) - n(cash.costs_to_date) - n(cash.retention_held_by_client) : undefined);
    ws.getCell(`H${r}`).value = "cash";
    for (let col = 1; col <= 6; col++) style(ws.getCell(r, col), { border: true, wrap: col === 1, fmt: col > 1 ? NUM2 : undefined });
    r += 2;
    header(ws, r, ["Work in progress", "Revenue earned (cost to date ÷ forecast final cost × contract sum)", "Over / (under) claimed", "Margin earned to date", "Balance to claim", "Balance to spend"], ["", "f", "f", "f", "f", "f"]);
    r++;
    const cr = rows.cash;
    ws.getCell(`A${r}`).value = "Percentage of completion";
    ws.getCell(`B${r}`).value = F(`IF(C${rows.eac},C${cr}/C${rows.eac}*C${rows.contract_total},0)`);
    ws.getCell(`C${r}`).value = F(`IF(ISNUMBER(B${cr}),B${cr}-B${r},"Not known")`);
    ws.getCell(`D${r}`).value = F(`B${r}-C${cr}`);
    ws.getCell(`E${r}`).value = F(`IF(ISNUMBER(B${cr}),C${rows.contract_total}-B${cr},"Not known")`);
    ws.getCell(`F${r}`).value = F(`C${rows.eac}-C${cr}`);
    for (let col = 1; col <= 6; col++) style(ws.getCell(r, col), { border: true, fmt: col > 1 ? NUM2 : undefined });
    r += 2;

    // Variations pending
    sec("Variations not yet approved (register in the workbook)");
    const vars = parseTable(R.variations?.format, R.variations?.rows);
    header(ws, r, ["Variation", "Status", "Value", "Age (days)", "", "Notes"], ["p", "p", "p", "p", "", "i"]);
    r++;
    const vStart = r;
    const varsCount = typeof R.variations?.total === "number" ? R.variations.total : null;
    const varsValue = typeof R.variations?.value === "number" ? R.variations.value : null;
    if (NK.variations) {
      ws.getCell(`A${r}`).value = `Not known: ${NK.variations}`;
      ws.mergeCells(`A${r}:F${r}`);
      style(ws.getCell(`A${r}`), { font: { bold: true }, wrap: true, fill: C.amber });
      ws.getRow(r).height = 26;
      r++;
    }
    for (const v of NK.variations ? [] : vars) {
      ws.getCell(`A${r}`).value = `${v.number} ${v.title}`;
      ws.getCell(`B${r}`).value = v.status;
      ws.getCell(`C${r}`).value = n(v.amount);
      ws.getCell(`D${r}`).value = n(v["age days"]);
      inputCell(ws.getCell(`F${r}`), null);
      for (let col = 1; col <= 4; col++) style(ws.getCell(r, col), { border: true, wrap: col === 1, fmt: col === 3 ? NUM2 : undefined });
      r++;
    }
    if (!NK.variations && varsCount !== null && varsCount > vars.length) {
      ws.getCell(`A${r}`).value = `Plus ${varsCount - vars.length} more not listed here (the oldest ${vars.length} are shown). The total below covers all ${varsCount}.`;
      style(ws.getCell(`A${r}`), { font: { italic: true }, wrap: true });
      r++;
    }
    ws.getCell(`A${r}`).value = varsCount !== null && !NK.variations ? `Total (${varsCount} variation${varsCount === 1 ? "" : "s"})` : "Total";
    // Not known is left for the CA to fill in. Otherwise the register's own total, to the cent.
    if (NK.variations) inputCell(ws.getCell(`C${r}`), null);
    else ws.getCell(`C${r}`).value = varsValue !== null ? r2(varsValue) : F(vars.length ? `SUM(C${vStart}:C${r - 1})` : "0");
    style(ws.getCell(`C${r}`), { font: { bold: true }, fmt: NUM2, fill: NK.variations ? C.yellow : C.grey });
    r += 2;

    // Contingencies, opportunities, risks: PM tables
    const pmTable = (heading, cols, items, valueCol, likelihoodCol) => {
      sec(heading);
      header(ws, r, cols, cols.map(() => "i"));
      r++;
      const start = r;
      const list = items?.length ? items : [{}, {}, {}];
      for (const it of list) {
        const vals = cols.map((c) => it[c.toLowerCase().split(" ")[0]] ?? null);
        vals.forEach((v, i) => {
          inputCell(ws.getCell(r, i + 1), v);
          if (i === valueCol || (heading.startsWith("Contingenc") && i >= 1 && i <= 3)) ws.getCell(r, i + 1).numFmt = NUM2;
          if (i === likelihoodCol) ws.getCell(r, i + 1).numFmt = "0%";
        });
        r++;
      }
      ws.getCell(`A${r}`).value = "Totals";
      if (valueCol !== null) {
        const L = ws.getColumn(valueCol + 1).letter;
        ws.getCell(`${L}${r}`).value = F(`SUM(${L}${start}:${L}${r - 1})`);
        style(ws.getCell(`${L}${r}`), { font: { bold: true }, fmt: NUM2, fill: C.grey });
      }
      if (likelihoodCol !== null) {
        const V = ws.getColumn(valueCol + 1).letter;
        const Lk = ws.getColumn(likelihoodCol + 1).letter;
        ws.getCell(`${Lk}${r}`).value = F(`IF(SUM(${V}${start}:${V}${r - 1}),SUMPRODUCT(${V}${start}:${V}${r - 1},${Lk}${start}:${Lk}${r - 1})/SUM(${V}${start}:${V}${r - 1}),0)`);
        style(ws.getCell(`${Lk}${r}`), { font: { bold: true }, fmt: "0%", fill: C.grey });
      }
      if (heading.startsWith("Contingenc")) {
        for (let i = start; i < r; i++) ws.getCell(`D${i}`).value = F(`IF(AND(ISNUMBER(B${i}),ISNUMBER(C${i})),C${i}-B${i},"")`);
        for (const col of ["B", "C", "D"]) {
          ws.getCell(`${col}${r}`).value = F(`SUM(${col}${start}:${col}${r - 1})`);
          style(ws.getCell(`${col}${r}`), { font: { bold: true }, fmt: NUM2, fill: C.grey });
        }
      }
      style(ws.getCell(`A${r}`), { font: { bold: true } });
      r += 2;
    };
    pmTable("Contingencies", ["Description", "Last month", "This month", "Variance", "", "Reason for movement"], A.contingency, null, null);
    pmTable("Opportunities (not in the forecast)", ["Description", "Value", "Likelihood", "", "", "Notes"], A.opportunities, 1, 2);
    pmTable("Risks (not in the forecast)", ["Description", "Value", "Likelihood", "", "", "Notes"], A.risks, 1, 2);

    sec("Project productivity");
    header(ws, r, ["", "Last month", "This month", "", "", "Notes"], ["", "p", "f", "", "", ""]);
    r++;
    const prod = (key, label, now, prev, note, input) => {
      ws.getCell(`A${r}`).value = label;
      ws.getCell(`B${r}`).value = prev;
      if (input) inputCell(ws.getCell(`C${r}`), now);
      else ws.getCell(`C${r}`).value = now;
      ws.getCell(`F${r}`).value = note;
      ws.getCell(`H${r}`).value = key;
      for (const col of ["B", "C"]) ws.getCell(`${col}${r}`).numFmt = "0%";
      for (let col = 1; col <= 6; col++) style(ws.getCell(r, col), { border: true });
      if (prev === null || prev === undefined) style(ws.getCell(`B${r}`), { fill: C.yellow, fmt: "0%" });
      r++;
    };
    prod("program_pct", "Construction program % complete", A.program_pct ?? null, last("program_pct"), "From the construction program.", true);
    prod("cost_pct", "Cost % complete (cost to date ÷ forecast final cost)", F(`IF(C${rows.eac},C${rows.cash}/C${rows.eac},0)`), last("cost_pct"), "");
    prod("claim_pct", "Progress claim % complete (claimed ÷ contract sum)", F(`IF(AND(C${rows.contract_total}<>0,ISNUMBER(B${rows.cash})),B${rows.cash}/C${rows.contract_total},"Not known")`), last("claim_pct"), "");
    r++;

    sec("Trade management");
    header(ws, r, ["", "Total trade value", "Trade value let", "% let", "Last month % let", "Notes"], ["", "i", "p", "f", "p", ""]);
    r++;
    ws.getCell(`A${r}`).value = "Trade lets";
    inputCell(ws.getCell(`B${r}`), A.trade_value_total ?? null);
    const tradeLet = A.trade_value_let ?? (R.commitments_summary && typeof R.commitments_summary.revised_value === "number" ? R.commitments_summary.revised_value : null);
    // Not known (the commitments were not read) is left to fill in, never shown as nil.
    if (tradeLet === null) inputCell(ws.getCell(`C${r}`), null);
    else ws.getCell(`C${r}`).value = tradeLet;
    ws.getCell(`D${r}`).value = F(`IF(AND(N(B${r})<>0,ISNUMBER(C${r})),C${r}/B${r},"")`);
    ws.getCell(`E${r}`).value = last("trade_pct");
    ws.getCell(`F${r}`).value = NK.commitments ? `Trade value let is not known: ${NK.commitments}` : "Trade value let = revised value of commitments in Procore.";
    ws.getCell(`H${r}`).value = "trade_pct";
    ws.getCell(`H${r}`).note = "Next month reads % let from column D of this row.";
    for (const col of ["B", "C"]) ws.getCell(`${col}${r}`).numFmt = NUM2;
    for (const col of ["D", "E"]) ws.getCell(`${col}${r}`).numFmt = "0%";
    r += 2;

    sec("Cost reporting checklist");
    for (const item of CHECKLIST) {
      ws.getCell(`A${r}`).value = item;
      style(ws.getCell(`A${r}`), { wrap: true, border: true });
      const c = confirm.find((x) => x.item === item);
      inputCell(ws.getCell(`B${r}`), c && c.status !== "Open" ? (c.status === "Not needed" ? "N/A" : "Yes") : null);
      ws.getCell(`B${r}`).dataValidation = { type: "list", allowBlank: true, formulae: ['"Yes,No,N/A"'] };
      r++;
    }
    r++;
    sec("Project focus and critical issues");
    inputCell(ws.getCell(`A${r}`), (R.answers?.focus ?? []).join("\n") || "[PM to confirm]");
    ws.mergeCells(`A${r}:F${r}`);
    ws.getRow(r).height = 60;
    return rows;
  }

  function summarySheet(wb, ac, annexRows) {
    const ws = sheet(wb, "Summary", [52, 18, 18, 18, 50]);
    title(ws, `${projectTitle}: cost report ${monthLong}`);
    ws.getCell("A3").value = "Report month";
    ws.getCell("B3").value = monthLong;
    ws.getCell("A4").value = "Figures";
    ws.getCell("B4").value = R.basis ?? "";
    ws.getCell("A5").value = "Compared with";
    ws.getCell("B5").value = R.compared_to ?? "No snapshot";
    ws.getCell("A6").value = "Prepared";
    ws.getCell("B6").value = `${fmtDate(R.prepared)}${R.prepared_by ? ` by ${R.prepared_by}` : ""}`;
    for (let i = 3; i <= 6; i++) style(ws.getCell(`A${i}`), { font: { bold: true } });
    header(ws, 8, ["Where we're at", "This month", LM, "Movement", "Notes"], ["", "f", "f", "f", ""]);
    const an = (key, col) => `'Annex A'!${col}${annexRows[key]}`;
    const rowsDef = [
      ["Total contract sum", "contract_total", NUM, "Approved variations only."],
      ["Forecast final cost", "eac", NUM, ""],
      ["Profit / (loss) on approved figures", "gp", NUM, "The figure to quote."],
      ["Margin on approved figures", "margin", PCT, ""],
      ["Pending variations", "pending", NUM, "Not approved yet."],
      ["Profit / (loss) including pending variations", "gp_pending", NUM, "Procore's projected over / under."],
      ...(held ? [["Held budget still under spend", "held", NUM, "Margin, contingency, insurance and similar."], ["Result without held budget", "without_held", NUM, "What the job makes from the work itself."]] : []),
    ];
    let r = 9;
    for (const [label, key, fmt, note] of rowsDef) {
      ws.getCell(`A${r}`).value = label;
      ws.getCell(`B${r}`).value = F(an(key, "C"));
      ws.getCell(`C${r}`).value = F(an(key, "D"));
      ws.getCell(`D${r}`).value = F(`IF(ISNUMBER(C${r}),B${r}-C${r},"")`);
      ws.getCell(`E${r}`).value = note;
      for (let col = 1; col <= 5; col++) style(ws.getCell(r, col), { border: true, fmt: col >= 2 && col <= 4 ? fmt : undefined, font: /^Profit|^Result/.test(label) ? { bold: true } : undefined });
      r++;
    }
    r++;
    header(ws, r, ["Checks", "Result", "", "", "What to do"], ["", "f", "", "", ""]);
    r++;
    const checks = [
      ["Items still open on the To confirm sheet", F(`'To confirm'!C3`, openCount), "Answer each one before the report is issued."],
      ["Every code's under / (over) matches Procore", F(`IF('All codes'!Q${ac.total + 2}=0,"Yes",'All codes'!Q${ac.total + 2}&" rows differ")`), "If not, the budget has columns the formulas do not cover. Check the All codes sheet."],
      ["Whole project ties to Procore's projected over / under", F(`IF(ABS('All codes'!Q${ac.total}-${n(H.forecast_profit_loss) || T.ou})<1,"Yes","No")`), "If not, the budget may have hit the 1,000 row limit or a code was missed."],
      ["Annex A profit including pending equals Procore's projected over / under", F(`IF(ABS(${an("gp_pending", "C")}-'All codes'!Q${ac.total})<1,"Yes","No: check the contract sum lines in Annex A")`), R.over_under_note ?? "If not, a contract sum line is missing or typed wrongly."],
      ["Groups add up to the whole project", F(`IF(COUNTIF('All codes'!A${ac.first}:A${ac.last},"${UNGROUPED}")=0,"Yes",COUNTIF('All codes'!A${ac.first}:A${ac.last},"${UNGROUPED}")&" codes not grouped")`), "Give every code a group in column A of All codes."],
      ["Contract sum in the budget equals the head contract", R.contract_sum_check ?? "[PM to confirm]", "If not, find the gap before quoting margin."],
      // The checks above compare this workbook with itself. This one is the reading of Procore: every register to its last row, and the cost codes against Procore's own budget totals.
      ...(R.data_check
        ? [[
            "Everything was read from Procore in full and ties to Procore's own totals",
            R.data_check.complete ? "Yes" : `No: ${(R.data_check.problems ?? []).length || "some"} problem${(R.data_check.problems ?? []).length === 1 ? "" : "s"}, listed on To confirm`,
            "If not, capture the month again. Until then a figure marked Not known is missing, not nil.",
          ]]
        : []),
    ];
    for (const [label, value, todo] of checks) {
      ws.getCell(`A${r}`).value = label;
      ws.getCell(`B${r}`).value = value;
      ws.getCell(`E${r}`).value = todo;
      for (let col = 1; col <= 5; col++) style(ws.getCell(r, col), { border: true, wrap: col === 5 });
      r++;
    }
    r++;
    ws.getCell(`A${r}`).value = "Sheets";
    style(ws.getCell(`A${r}`), { font: { bold: true } });
    r++;
    for (const [name, what] of [
      ["To confirm", "Every check, money to chase and open question, with a status for the PM."],
      ["Groups", "Every cost code grouped by cause. Adds up to the whole project."],
      ["Top 20", "The 20 biggest overruns, every Procore column, with the reason."],
      ["Movements", `Every code that moved $1,000 or more since ${R.compared_label ? R.compared_to : "last month"}, and why.`],
      ["Trend", "Result at each snapshot, cost of a month's delay, spend rate."],
      ["Registers", "Variations, unsigned commitments, change events, EOTs from Procore."],
      ["Annex A", "Monthly Project Status Report."],
      ["All codes", "Every cost code: the source for the other sheets."],
    ]) {
      ws.getCell(`A${r}`).value = name;
      ws.getCell(`B${r}`).value = what;
      r++;
    }
  }

  async function buildFleekWorkbook() {
    const wb = newBook();
    for (const name of ["Summary", "To confirm", "Groups", "Top 20", "Movements", "Trend", "Registers", "Annex A", "All codes"]) wb.addWorksheet(name);
    const ac = allCodesSheet(wb);
    const annexRows = annexSheet(wb, ac);
    summarySheet(wb, ac, annexRows);
    confirmSheet(wb);
    groupsSheet(wb, ac);
    top20Sheet(wb, ac);
    movementsSheet(wb);
    trendSheet(wb);
    registersSheet(wb);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  async function buildCurrentWorkbook() {
    const wb = newBook();
    for (const name of ["Annex A", "Top 20", "Movements", "All codes"]) wb.addWorksheet(name);
    const ac = allCodesSheet(wb);
    annexSheet(wb, ac);
    top20Sheet(wb, ac);
    movementsSheet(wb);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  // ─── Word ───────────────────────────────────────────────────────────────────

  const FONT = "Arial";
  /** Text with [PM to confirm ...] picked out in yellow. */
  function runs(text, base = {}) {
    const out = [];
    const re = /\[PM to confirm[^\]]*\]/g;
    let last = 0;
    for (const m of String(text).matchAll(re)) {
      if (m.index > last) out.push(new TextRun({ text: text.slice(last, m.index), font: FONT, size: 20, ...base }));
      out.push(new TextRun({ text: m[0], font: FONT, size: 20, highlight: "yellow", bold: true, ...base }));
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(new TextRun({ text: text.slice(last), font: FONT, size: 20, ...base }));
    return out;
  }
  const para = (text, opts = {}) => new Paragraph({ children: runs(text, opts.run), spacing: { after: 100 }, ...opts.p });
  const bullet = (text) => new Paragraph({ children: runs(text), bullet: { level: 0 }, spacing: { after: 60 } });
  const heading = (text, level = HeadingLevel.HEADING_1) =>
    new Paragraph({ heading: level, spacing: { before: 240, after: 120 }, children: [new TextRun({ text, font: FONT, bold: true, size: level === HeadingLevel.HEADING_1 ? 26 : 22, color: "1F3864" })] });
  /** An answer led by a bold label, for the Fleek layout. */
  function labelled(label, lines) {
    const list = (Array.isArray(lines) ? lines : lines ? [lines] : []).filter(Boolean);
    if (!list.length) list.push("[PM to confirm]");
    const [first, ...rest] = list;
    const lead = /^\s*[-•]\s+/.test(first) ? [new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: `${label}:`, font: FONT, bold: true, size: 20 })] }), ...answer([first])]
      : [new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: `${label}: `, font: FONT, bold: true, size: 20 }), ...runs(first)] })];
    return [...lead, ...answer(rest, "")].filter((x) => x);
  }
  /** Answer lines: "- text" becomes a bullet, anything else a paragraph. Empty → PM to confirm. */
  function answer(lines, fallback = "[PM to confirm]") {
    const list = Array.isArray(lines) ? lines : lines ? [lines] : [];
    if (!list.length) return fallback ? [para(fallback)] : [];
    return list.map((l) => (/^\s*[-•]\s+/.test(l) ? bullet(l.replace(/^\s*[-•]\s+/, "")) : para(l)));
  }
  function wordTable(headers, rows, widths, opts = {}) {
    const border = { style: BorderStyle.SINGLE, size: 4, color: "BFBFBF" };
    const borders = { top: border, bottom: border, left: border, right: border };
    const cell = (text, head, i, extra = {}) =>
      new TableCell({
        width: { size: widths[i], type: WidthType.DXA },
        borders,
        shading: head ? { type: ShadingType.CLEAR, fill: "1F3864", color: "auto" } : extra.fill ? { type: ShadingType.CLEAR, fill: extra.fill, color: "auto" } : undefined,
        margins: { top: 40, bottom: 40, left: 80, right: 80 },
        children: [new Paragraph({ alignment: opts.right?.includes(i) && !head ? AlignmentType.RIGHT : AlignmentType.LEFT, children: runs(String(text ?? ""), head ? { bold: true, color: "FFFFFF", size: 18 } : { size: 18, bold: !!extra.bold }) })],
      });
    return new Table({
      width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
      columnWidths: widths,
      rows: [
        new TableRow({ tableHeader: true, children: headers.map((h, i) => cell(h, true, i)) }),
        ...rows.map((r) => new TableRow({ children: r.cells.map((t, i) => cell(t, false, i, r)) })),
      ],
    });
  }
  function doc(children, footerText) {
    return new Document({
      styles: { default: { document: { run: { font: FONT, size: 20 } } } },
      sections: [{
        properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
        footers: {
          default: new Footer({
            children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: `${footerText}   Page `, font: FONT, size: 16, color: "808080" }), new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 16, color: "808080" })] })],
          }),
        },
        children,
      }],
    });
  }
  const people = () => [`PM: ${P.pm ?? "[PM to confirm]"}`, `CA: ${P.ca ?? "[PM to confirm]"}`, `Site manager: ${P.site_manager ?? "[PM to confirm]"}`, `CM: ${P.cm ?? "[PM to confirm]"}`].join("   ");
  const A_ = R.answers ?? {};
  const gpApproved = contractNow - eacNow;
  const gpPending = gpApproved + pendingNow;
  const gpApprovedPrev = H.previous ? n(H.previous.revised_contract_sum) - eacPrev : null;
  // Last month on the same basis as this month: approved profit plus pending variations.
  // Where the budget totals do not carry last month's pending variations, fall back to Procore's projected over / under for last month.
  const gpPrev = !H.previous ? null : btHasPrev("Pending VARs") ? gpApprovedPrev + pendingPrev : H.previous.forecast_profit_loss !== undefined && H.previous.forecast_profit_loss !== null ? n(H.previous.forecast_profit_loss) : null;
  const marginApproved = contractNow ? (gpApproved / (contractNow)) * 100 : 0;
  const delay = R.trend?.cost_of_one_month_delay?.per_month;
  /** Delay or gain against the date for PC: the revised date (approved extensions of time) where there is one. Null when a date is missing. */
  const programDelay = (() => {
    const from = R.program?.revised_contract_pc ?? R.program?.contract_pc;
    if (!from || !R.program?.forecast_pc) return null;
    const a = new Date(from);
    const b = new Date(R.program.forecast_pc);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
    const m = Math.round(((b - a) / 86400000 / 30.44) * 10) / 10;
    const against = R.program?.revised_contract_pc ? "the revised date for PC" : "the contract date for PC";
    return m > 0 ? `${m} months delay against ${against}` : m < 0 ? `${-m} months ahead of ${against}` : "On program";
  })();

  async function buildFleekDoc(workbookName) {
    const groupRows = groups.map((g) => {
      const members = codes.filter((c) => c.group === g.name);
      const now = members.reduce((s, c) => s + c.ou, 0);
      const prev = members.reduce((s, c) => s + (c.prevOu ?? 0), 0);
      return { g, now, move: now - prev, count: members.length };
    });
    const children = [
      new Paragraph({ children: [new TextRun({ text: projectTitle, font: FONT, bold: true, size: 32, color: "1F3864" })] }),
      new Paragraph({ spacing: { after: 120 }, children: [new TextRun({ text: `Cost report, ${monthLong}`, font: FONT, size: 26, color: "1F3864" })] }),
      para(people(), { run: { size: 18 } }),
      para(`${R.basis ?? ""} Compared with ${R.compared_to ?? "no snapshot"}. Detail in ${workbookName}.`, { run: { size: 18, italics: true, color: "595959" } }),

      heading("1. Where we're at"),
      ...answer(A_.summary, `The job is forecast to make ${short(gpApproved)} (${marginApproved.toFixed(2)}%) on approved figures${pendingNow ? `, or ${short(gpPending)} including ${short(pendingNow)} of pending variations` : ""}.`),
      wordTable(
        ["", "This month", LM, "Movement"],
        [
          { cells: ["Total contract sum", money(contractNow), H.previous ? money(n(H.previous.revised_contract_sum)) : "", H.previous ? money(contractNow - n(H.previous.revised_contract_sum)) : ""] },
          { cells: ["Forecast final cost", money(eacNow), hasPrev ? money(eacPrev) : "", hasPrev ? money(eacNow - eacPrev) : ""] },
          { cells: ["Profit / (loss) on approved figures", money(gpApproved), H.previous ? money(gpApprovedPrev) : "", H.previous ? money(gpApproved - gpApprovedPrev) : ""], bold: true },
          { cells: ["Pending variations", money(pendingNow), btHasPrev("Pending VARs") ? money(pendingPrev) : "", btHasPrev("Pending VARs") ? money(pendingNow - pendingPrev) : ""] },
          { cells: ["Profit / (loss) including pending", money(gpPending), gpPrev !== null ? money(gpPrev) : "", gpPrev !== null ? money(gpPending - gpPrev) : ""], bold: true },
          ...(held ? [{ cells: ["Held budget still under spend", money(held.under_budget), heldPrev !== null ? money(heldPrev) : "", heldPrev !== null ? money(n(held.under_budget) - heldPrev) : ""] }, { cells: ["Result without held budget", money(gpPending - n(held.under_budget)), gpPrev !== null && heldPrev !== null ? money(gpPrev - heldPrev) : "", gpPrev !== null && heldPrev !== null ? money(gpPending - n(held.under_budget) - (gpPrev - heldPrev)) : ""], bold: true }] : []),
        ],
        [4400, 1800, 1800, 1638],
        { right: [1, 2, 3] },
      ),

      heading("2. What's driving it"),
      ...answer(A_.drivers, "Every cost code is in one group below. The groups add up to the whole result."),
      wordTable(
        ["Group", "Codes", "Under / (over)", "Moved this month"],
        [
          ...groupRows.map(({ g, now, move, count }) => ({ cells: [g.name, String(count), money(now), compared ? money(move) : ""], fill: g.name === UNGROUPED ? "FFE699" : undefined })),
          { cells: ["Total", String(codes.filter((c) => c.group).length), money(T.ou), compared ? money(T.ou - T.prevOu) : ""], bold: true },
        ],
        [4600, 900, 2000, 2138],
        { right: [1, 2, 3] },
      ),
      ...groupRows.filter(({ g }) => g.reason).flatMap(({ g, now }) => [new Paragraph({ spacing: { before: 120, after: 40 }, children: [new TextRun({ text: `${g.name}: ${money(now)}`, font: FONT, bold: true, size: 20 })] }), ...answer(g.reason)]),

      heading("3. To confirm before this report is issued"),
      para(`${openCount} item${openCount === 1 ? "" : "s"} open. Answer them on the To confirm sheet of ${workbookName}; next month's report carries the answers forward.`),
      wordTable(
        ["#", "Item", "Figure", "Who", "Status"],
        confirm.filter((c) => c.area !== "Checklist").map((c, i) => ({ cells: [String(i + 1), c.item, c.figure !== null && c.figure !== undefined ? money(c.figure) : "", c.who, c.status], fill: c.status === "Open" ? "FFF2CC" : undefined })),
        [500, 5300, 1400, 1200, 1238],
        { right: [2] },
      ),

      heading("4. Where it's heading"),
      ...answer(A_.heading, R.trend?.trend?.summary ?? "[PM to confirm]"),
      ...(delay ? [para(`A month's delay costs at least ${money(delay)} in time-related costs (prelims, staff and hire). Detail on the Trend sheet.`)] : []),

      heading("5. Procurement and subcontractors"),
      ...labelled("Still to let", A_.packages_to_let),
      ...labelled("Replacement labour or work done for subcontractors", A_.replacement_labour),
      ...labelled("Subcontractor claims, backcharges and final accounts", A_.sub_claims),

      heading("6. Client variations and commercial"),
      ...labelled("Variations priced and submitted", A_.variations_submitted),
      ...labelled("Not yet approved", A_.variations_outstanding),
      ...labelled("Notices, EOTs and claims", A_.notices_eots),

      heading("7. Program and cost of delay"),
      para(`Contract completion: ${fmtDate(R.program?.contract_pc) || "[PM to confirm]"}${R.program?.revised_contract_pc ? ` (revised to ${fmtDate(R.program.revised_contract_pc)} by approved extensions of time)` : ""}. Forecast completion: ${fmtDate(R.program?.forecast_pc) || "[PM to confirm]"}.${programDelay ? ` ${programDelay}.` : ""}`),
      ...labelled("On program", A_.on_program),
      ...labelled("Critical path", A_.critical_path),
      ...labelled("Forecast runs to the completion date", A_.forecast_reflects_pc),
      ...labelled("Extended prelims", A_.extended_prelims),
      ...labelled("Overtime or acceleration", A_.overtime),
      ...labelled("Delay costs to recover", A_.delay_recovery),
    ];
    return Packer.toBuffer(doc(children, `${projectTitle}, cost report ${monthLong}`));
  }

  /** The existing "Monthly Cost Report, Forecast & Program Review" form, answered. */
  async function buildCurrentDoc() {
    const q = (text) => new Paragraph({ spacing: { before: 160, after: 80 }, children: [new TextRun({ text: `• ${text}`, font: FONT, bold: true, size: 20 })] });
    const field = (label, value) => new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: `${label}: `, font: FONT, bold: true, size: 20 }), ...runs(value || "[PM to confirm]")] });
    const delayMonths = programDelay ?? "[PM to confirm: contract completion date]";
    const children = [
      new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: "Cost Report & Program Review", font: FONT, size: 16, color: "808080" })] }),
      new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: "MONTHLY COST REPORT, FORECAST & PROGRAM REVIEW", font: FONT, bold: true, size: 28 })] }),
      field("Project", projectTitle),
      field("Date", fmtDate(R.prepared)),
      para(people()),
      heading("1. COST REPORT & FORECAST"),
      field("Current Forecasted Project Cost", money(eacNow)),
      field("Contingency Included", money(codes.filter((c) => contingencyCodes.has(c.code)).reduce((s, c) => s + c.ftc, 0))),
      field("Forecast Profit & Margin", `${money(gpApproved)} (${marginApproved.toFixed(2)}%) on approved figures${pendingNow ? `; ${money(gpPending)} including pending variations` : ""}`),
      field("Movement from Previous Month", gpPrev !== null ? `${money(gpPending - gpPrev)} (including pending variations, against ${R.compared_to})` : "[PM to confirm]"),
      q("What has changed in the forecast since last month? Break down each trade/package movement, why it has changed, and any additional risk & allowance included."),
      ...answer(A_.changes),
      ...(A_.risks_not_costed?.length ? [para("Risks not costed in forecast:", { run: { bold: true } }), ...answer(A_.risks_not_costed)] : []),
      q("Please attach current budget Procore doc & previous month snapshot doc."),
      para("Attached: the All codes, Top 20 and Movements sheets of the Annex A workbook, from Procore."),
      heading("2. PROCUREMENT & SUBCONTRACTORS"),
      q("What packages are still to be awarded? What quotes have been received, and how do they compare against the current budget?"),
      ...answer(A_.packages_to_let),
      q("Any additional labour, replacement contractors or works being completed on behalf of subcontractors? If so what allowances have been made?"),
      ...answer(A_.replacement_labour),
      q("Are there any major subcontractor claims, variations, backcharges or final account risks?"),
      ...answer(A_.sub_claims),
      q("Please attach the current Procurement Register."),
      para("[PM to confirm: attach the procurement register]"),
      heading("3. CLIENT VARIATIONS & COMMERCIAL"),
      q("Have all current client variations identified been priced and submitted?"),
      ...answer(A_.variations_submitted),
      q("What variations remain unapproved or outstanding?"),
      ...answer(A_.variations_outstanding),
      q("Are there any outstanding notices, EOTs, claims or contractual issues?"),
      ...answer(A_.notices_eots),
      q("Please attach the current Variation Register."),
      para("Variations not yet approved are listed in Annex A; the full register is in Procore."),
      q("Please attach the current EOT Register."),
      para("[PM to confirm: attach the EOT register]"),
      heading("4. PROGRAM"),
      field("Contract Completion", R.program?.revised_contract_pc ? `${fmtDate(R.program.revised_contract_pc)} (revised by approved extensions of time; originally ${fmtDate(R.program?.contract_pc) || "not known"})` : fmtDate(R.program?.contract_pc)),
      field("Forecast Completion", fmtDate(R.program?.forecast_pc)),
      field("Current Delay / Gain", delayMonths),
      q("Are we on program? If not what's causing delay?"),
      ...answer(A_.on_program),
      q("What has changed since the last program update? What's currently on critical path and which trades are behind or impacting it?"),
      ...answer(A_.critical_path),
      q("Please attach the current Construction Program."),
      para("[PM to confirm: attach the construction program]"),
      q("Please attach the Contract Program."),
      para("[PM to confirm: attach the contract program]"),
      heading("5. PROGRAM COST IMPACT"),
      q("Does the current cost forecast reflect the forecast completion date?"),
      ...answer(A_.forecast_reflects_pc),
      q("Have extended preliminaries and site costs been allowed for and what does it cost for every month we are behind if we need to extend?"),
      ...answer(A_.extended_prelims, delay ? `Each extra month costs at least ${money(delay)} in time-related costs. [PM to confirm: extended prelims allowed to the forecast completion date]` : "[PM to confirm]"),
      q("Are overtime, acceleration or additional labour costs expected?"),
      ...answer(A_.overtime),
      q("Are there delay costs that can be recovered from the client or subcontractors?"),
      ...answer(A_.delay_recovery),
    ];
    return Packer.toBuffer(doc(children, `${projectTitle}, cost report ${monthLong}`));
  }

  // ─── Run ────────────────────────────────────────────────────────────────────

  const files = [];
  if (layout === "fleek" || layout === "both") {
    const workbookName = `${fileStem}.xlsx`;
    files.push({ name: workbookName, kind: "workbook", layout: "fleek", mime: XLSX, buffer: await buildFleekWorkbook() });
    files.push({ name: `${fileStem}.docx`, kind: "report", layout: "fleek", mime: DOCX, buffer: await buildFleekDoc(workbookName) });
  }
  if (layout === "current" || layout === "both") {
    files.push({ name: `${fileStem.replace(" CR ", " Annex A ")} - current template.xlsx`, kind: "annex_a", layout: "current", mime: XLSX, buffer: await buildCurrentWorkbook() });
    files.push({ name: `${fileStem} - current template.docx`, kind: "cr_form", layout: "current", mime: DOCX, buffer: await buildCurrentDoc() });
  }
  return {
    files,
    // Every To confirm item with the id it keeps from month to month.
    confirm: confirm.map((c) => ({ id: c.id, area: c.area, item: c.item, figure: c.figure ?? null, why: c.why ?? "", who: c.who ?? "", status: c.status })),
    summary: {
      open_items: openCount,
      codes: codes.length,
      groups: groups.length,
      not_grouped: codes.filter((c) => c.group === UNGROUPED).map((c) => c.code),
      whole_project_under_over: T.ou,
      procore_projected_over_under: n(H.forecast_profit_loss),
      ties: Math.abs(T.ou - n(H.forecast_profit_loss || T.ou)) < 1,
      claimed_to_date_known: claimedKnown,
      // The reading of Procore itself (null when the report did not come with a data check).
      capture_complete: R.data_check ? !!R.data_check.complete : null,
      not_known: Object.keys(NK),
    },
  };
}
