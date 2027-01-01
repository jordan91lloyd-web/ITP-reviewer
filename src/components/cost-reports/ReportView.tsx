"use client";

// ─── Cost Reports tab: one stored report ─────────────────────────────────────
// Everything Holdpoint holds for a project's month: headline on both profit
// bases, every cost code against last month, the checks and registers, the
// tie-outs that show the capture was complete, and the Excel and Word files.
// Reads Holdpoint only (/api/cost-reports/...); nothing here touches Procore.

import { Fragment, useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Download, FileSpreadsheet, FileText, Search, XCircle } from "lucide-react";
import type { FinalInfo, ReportHeader, StoredComparisonRow, StoredFile, StoredItem, StoredLine, StoredReport } from "@/lib/cost-report-store/store";
import SummaryView from "./SummaryView";
import TrendView from "./TrendView";
import { AnalysisBody, CaPackReader, ComparisonBody, FinalControl, QuestionsBody, type AnalysisCheckData } from "./ReviewSections";
import { notKnown } from "@/lib/cost-report-store/report-json";
import { comparisonIsLastMonth, snapshotInWords } from "@/lib/cost-report-store/store-rules";
import {
  ApiError, ErrorBox, GroupHeading, JUMP_OFFSET, Loading, Note, Pill, PipeTable, Section, Shown, StatusPill,
  buttonStyle, cardStyle, dateTimeLabel, dayLabel, getJson, money, monthLabel, numOrNull, numStyle, obj, pct, pipe, primaryButtonStyle,
  signedMoney, signedPct, strArr, tdStyle, thStyle, toneColor,
} from "./parts";

type ReportData = StoredReport & {
  lines: StoredLine[];
  files: StoredFile[];
  registers: Record<string, number>;
  versions: ReportHeader[];
  /** Every question the project carries, whichever month raised it. */
  items: StoredItem[];
  comparison: StoredComparisonRow[];
  final: FinalInfo | null;
  analysis_check: AnalysisCheckData | null;
};

interface Props {
  reportId: string;
  /** Every stored report, for the "compare with" list. */
  allReports: ReportHeader[];
  canEdit: boolean;
  onBack: () => void;
  onOpen: (id: string) => void;
  onCompare: (a: string, b: string) => void;
  onFilesChanged?: () => void;
}

/** The page's padding above its first line. The jump bar sticks this far up, so nothing shows above it while scrolling. */
const PAGE_PAD = 16;

/** Number headings that wrap onto two lines, so a wide table fits a laptop screen. */
const wrapHead: CSSProperties = { ...thStyle, textAlign: "right", whiteSpace: "normal", lineHeight: 1.3, verticalAlign: "bottom", minWidth: 80 };

const FIGURE_ROWS: Array<[key: string, label: string, positiveIs: "good" | "bad" | "neutral"]> = [
  ["original_budget", "Original budget", "neutral"],
  ["approved_budget_changes", "Approved budget changes", "neutral"],
  ["approved_variations", "Approved head contract variations", "good"],
  ["revised_budget", "Revised budget (contract sum)", "good"],
  ["pending_variations", "Pending variations (not approved)", "neutral"],
  ["committed", "Committed costs", "neutral"],
  ["direct_costs", "Direct costs", "neutral"],
  ["pending_cost_changes", "Pending cost changes", "bad"],
  ["job_to_date", "Job to date costs", "neutral"],
  ["forecast_to_complete", "Forecast to complete", "neutral"],
  ["estimated_cost_at_completion", "Forecast final cost", "bad"],
  ["over_under", "Procore projected over / (under)", "good"],
];

const CHECK_LABELS: Record<string, string> = {
  budget_change_withdrawn: "Approved budget changes fell",
  budget_changes_not_nil: "Budget changes do not net to nil",
  cost_above_forecast_final: "Spend above forecast final cost",
  cost_without_budget: "Cost on a line with no budget",
  cost_to_date_fell: "Cost to date fell",
  double_count_corrected: "Double count corrected",
  forecast_removed: "Forecast taken out",
  held_budget_released: "Held budget released",
  moved_without_note: "Moved without a note",
  negative_forecast: "Negative forecast",
  pending_cost_change_dropped: "Pending cost change dropped",
  possible_double_count: "Possible double count",
};

const REGISTER_LABELS: Record<string, string> = {
  head_contracts: "Head contracts",
  client_claims: "Client claims",
  variations: "Client variations",
  commitment_variations: "Commitment variations",
  change_events: "Change events",
  commitments: "Commitments",
  subcontractor_invoices: "Subcontractor invoices",
  eots: "EOTs and notices of delay",
  budget_changes: "Budget changes",
  direct_costs: "Direct costs",
  cashflow: "Cashflow forecast",
};

const FILE_KINDS: Record<string, string> = {
  workbook: "Excel workbook",
  report: "Word report",
  annex_a: "Annex A workbook (current template)",
  cr_form: "CR form (current template)",
};

// ── Headline card ────────────────────────────────────────────────────────────

function Stat({ label, value, sub, change, changeIs = "good", changeLabel = "since last month" }: { label: string; value: string; sub?: string; change?: number | null; changeIs?: "good" | "bad" | "neutral"; changeLabel?: string }) {
  return (
    <div style={{ ...cardStyle, padding: "12px 14px", minWidth: 0 }}>
      <div style={{ fontSize: 11, color: "var(--hp-text-muted)", textTransform: "uppercase", letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontSize: 19, fontWeight: 600, color: "var(--hp-warm-900)", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: "var(--hp-text-secondary)", marginTop: 2 }}>{sub}</div>}
      {change !== undefined && (
        <div style={{ fontSize: 12, marginTop: 4, color: change === null ? "var(--hp-text-muted)" : toneColor(change, changeIs) }}>
          {change === null ? "No earlier month to compare" : `${signedMoney(change)} ${changeLabel}`}
        </div>
      )}
    </div>
  );
}

// ── Files ────────────────────────────────────────────────────────────────────

function FilesCard({ report, files, canEdit, onBuilt }: { report: ReportData; files: StoredFile[]; canEdit: boolean; onBuilt: (files: StoredFile[]) => void }) {
  const [building, setBuilding] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "muted" | "warn" | "bad" } | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);

  const build = async (layout: "fleek" | "current") => {
    setBuilding(layout);
    setMessage(null);
    try {
      const res = await getJson<{ built: StoredFile[]; files: StoredFile[]; questions?: { reopened: number; recorded: boolean; note?: string; error?: string }; summary: { open_items: number; ties: boolean; claimed_to_date_known: boolean; not_grouped: string[]; capture_complete: boolean | null; not_known: string[] } }>(
        `/api/cost-reports/${report.header.id}/files`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ layout }) },
      );
      onBuilt(res.files);
      const s = res.summary;
      const q = res.questions;
      const aboutQuestions = q?.error ? ` ${q.error}` : (q?.note ? ` ${q.note}` : "") + (q?.reopened ? ` ${q.reopened} answered question${q.reopened === 1 ? " is" : "s are"} open again: the figure changed.` : "");
      const gaps = [
        ...(s.claimed_to_date_known ? [] : ["claimed to date (the cash cells are left to fill in)"]),
        ...s.not_known.filter((k) => k !== "money_to_chase").map((k) => k.replace(/_/g, " ")),
      ];
      setMessage(
        s.ties
          ? {
              text:
                `Built ${res.built.length} files. The workbook's cost codes add up to the stored figures. ${s.open_items} item${s.open_items === 1 ? "" : "s"} on its To confirm sheet.` +
                (gaps.length ? ` Shown as Not known in the files: ${gaps.join(", ")}.` : "") +
                (s.capture_complete === false ? " The capture itself is not complete: see the data check." : "") +
                aboutQuestions,
              tone: s.capture_complete === false || q?.error ? "bad" : "muted",
            }
          : { text: `Built ${res.built.length} files, but the workbook's cost codes do not add up to the stored projected over/(under). Check the report's data check before using them.`, tone: "bad" },
      );
    } catch (e) {
      setMessage({ text: e instanceof ApiError ? `${e.message}${e.hint ? ` ${e.hint}` : ""}` : "Building the files failed.", tone: "bad" });
    } finally {
      setBuilding(null);
    }
  };

  // Newest first from the server: the first of each kind is the current one.
  const seen = new Set<string>();
  const latest: StoredFile[] = [];
  const earlier: StoredFile[] = [];
  for (const f of files) {
    if (seen.has(f.kind)) earlier.push(f);
    else {
      seen.add(f.kind);
      latest.push(f);
    }
  }
  const order = ["workbook", "report", "annex_a", "cr_form"];
  latest.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));

  const row = (f: StoredFile) => (
    <div key={f.id} className="flex items-center gap-2 flex-wrap" style={{ padding: "6px 0", borderTop: "1px solid var(--hp-border-light)" }}>
      {/\.xlsx$/i.test(f.file_name) ? <FileSpreadsheet className="h-4 w-4 shrink-0" style={{ color: "var(--hp-sage-500)" }} /> : <FileText className="h-4 w-4 shrink-0" style={{ color: "var(--hp-minor)" }} />}
      <div className="flex-1 min-w-0">
        <div style={{ fontSize: 13, color: "var(--hp-text-primary)", wordBreak: "break-word" }}>{f.file_name}</div>
        <div style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>
          {FILE_KINDS[f.kind] ?? f.kind} · built {dateTimeLabel(f.created_at)}
          {f.size_bytes ? ` · ${Math.max(1, Math.round(f.size_bytes / 1024))} KB` : ""}
        </div>
      </div>
      <a href={`/api/cost-reports/files/${f.id}`} download={f.file_name} className="inline-flex items-center gap-1" style={{ ...buttonStyle, textDecoration: "none" }}>
        <Download className="h-3 w-3" /> Download
      </a>
    </div>
  );

  return (
    <div style={{ ...cardStyle, padding: "12px 14px" }}>
      <div className="flex items-center gap-2 flex-wrap">
        <span style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)" }}>Files</span>
        <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>Built from the figures stored here, and kept in Holdpoint.</span>
        {canEdit && (
          <div className="flex items-center gap-2" style={{ marginLeft: "auto" }}>
            <button type="button" disabled={building !== null} onClick={() => build("fleek")} style={{ ...primaryButtonStyle, opacity: building ? 0.6 : 1 }}>
              {building === "fleek" ? "Building..." : latest.some((f) => f.kind === "workbook") ? "Rebuild Excel and Word" : "Build Excel and Word"}
            </button>
            <button type="button" disabled={building !== null} onClick={() => build("current")} style={{ ...buttonStyle, opacity: building ? 0.6 : 1 }} title="The five-section CR form and Annex A the CAs use today">
              {building === "current" ? "Building..." : "Build in the current template"}
            </button>
          </div>
        )}
      </div>
      {message && <Note tone={message.tone}>{message.text}</Note>}
      {!report.analysis && (
        <Note>
          The reasons, groups and answers have not been written for this month yet, so those parts of the files are left for the PM.{report.header.complete ? " The figures, registers and checks are complete." : ""}
        </Note>
      )}
      {!report.header.complete && (
        <Note tone="bad">
          This capture is not complete. In the files, anything that was not read from Procore shows as Not known, and each problem is listed on the To confirm sheet. Capture the month again before issuing them.
        </Note>
      )}
      <div style={{ marginTop: 8 }}>
        {latest.length === 0 && <Note>No files built yet{canEdit ? "." : ". Someone with edit access can build them."}</Note>}
        {latest.map(row)}
        {earlier.length > 0 && (
          <>
            <button type="button" onClick={() => setShowEarlier((v) => !v)} style={{ fontSize: 12, color: "var(--hp-text-secondary)", background: "none", border: "none", cursor: "pointer", padding: "6px 0" }}>
              {showEarlier ? "Hide" : "Show"} earlier builds ({earlier.length})
            </button>
            {showEarlier && earlier.map(row)}
          </>
        )}
      </div>
    </div>
  );
}

// ── Cost codes ───────────────────────────────────────────────────────────────

type CodeView = "figures" | "moved" | "over" | "notes" | "all";
type CodeSort = "code" | "movement" | "over";

const lineKey = (l: StoredLine) => `${l.seq}`;
const blank = (l: StoredLine) =>
  [l.original_budget, l.approved_budget_changes, l.approved_variations, l.revised_budget, l.pending_variations, l.pending_cost_changes, l.committed, l.direct_costs, l.job_to_date, l.forecast_to_complete, l.forecast_final_cost, l.over_under, l.prev_forecast_final_cost, l.prev_over_under, l.prev_revised_budget, l.prev_job_to_date, l.prev_forecast_to_complete].every((v) => Math.abs(v ?? 0) < 0.005);
/**
 * How the page names what the report is compared with. "Last month" only when the
 * snapshot is last month's: a job with no monthly snapshots is compared with an older
 * one, and the page then names it.
 */
interface ComparedWords { isLastMonth: boolean; title: string; lower: string; possessive: string }
function comparedWords(h: Pick<ReportHeader, "report_month" | "compare_snapshot_name">): ComparedWords {
  const name = h.compare_snapshot_name;
  const isLastMonth = !name || comparisonIsLastMonth(h.report_month, name);
  return isLastMonth
    ? { isLastMonth, title: "Last month", lower: "last month", possessive: "last month's" }
    : { isLastMonth, title: snapshotInWords(name), lower: `the ${snapshotInWords(name)}`, possessive: `the ${snapshotInWords(name)}'s` };
}

/** Over/(under) movement since last month: positive is better. Null when there was no comparison. */
const movement = (l: StoredLine) => (l.prev_over_under === null ? null : Math.round((l.over_under - l.prev_over_under) * 100) / 100);

function LineDetail({ l, forecastLinesNote, words }: { l: StoredLine; forecastLinesNote: string | null; words: ComparedWords }) {
  const small: Array<[string, number | null]> = [
    ["Original budget", l.original_budget],
    ["Approved budget changes", l.approved_budget_changes],
    ["Approved variations", l.approved_variations],
    ["Pending variations", l.pending_variations],
    ["Pending cost changes", l.pending_cost_changes],
  ];
  const prev: Array<[string, number | null, number]> = [
    ["Revised budget", l.prev_revised_budget, l.revised_budget],
    ["Job to date", l.prev_job_to_date, l.job_to_date],
    ["Forecast to complete", l.prev_forecast_to_complete, l.forecast_to_complete],
    ["Forecast final cost", l.prev_forecast_final_cost, l.forecast_final_cost],
    ["Over / (under)", l.prev_over_under, l.over_under],
  ];
  const lines = l.forecast_lines.map((f) => obj(f));
  const columns = Object.entries(l.columns ?? {});
  const head = { fontSize: 11, fontWeight: 600, color: "var(--hp-text-muted)", textTransform: "uppercase" as const, letterSpacing: 0.4, marginBottom: 4 };
  return (
    <div className="flex flex-col gap-3" style={{ padding: "10px 12px 12px 34px", backgroundColor: "var(--hp-bg)" }}>
      <div className="flex gap-8 flex-wrap">
        <div>
          <div style={head}>Budget build-up</div>
          {small.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-6" style={{ fontSize: 12 }}>
              <span style={{ color: "var(--hp-text-secondary)" }}>{k}</span>
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{money(v)}</span>
            </div>
          ))}
        </div>
        <div>
          <div style={head}>{words.title} → this month</div>
          {l.prev_over_under === null ? (
            <div style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>{l.status === "new" ? `New this month: not in ${words.possessive} budget.` : "No earlier month to compare."}</div>
          ) : (
            prev.map(([k, was, now]) => (
              <div key={k} className="flex justify-between gap-6" style={{ fontSize: 12 }}>
                <span style={{ color: "var(--hp-text-secondary)" }}>{k}</span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  {money(was)} → {money(now)} <span style={{ color: "var(--hp-text-muted)" }}>({signedMoney(now - (was ?? 0))})</span>
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div>
        <div style={head}>Forecast notes</div>
        <div style={{ fontSize: 12, color: l.forecast_notes ? "var(--hp-text-primary)" : "var(--hp-text-muted)", whiteSpace: "pre-line", lineHeight: 1.5 }}>{l.forecast_notes || "None in Procore."}</div>
      </div>

      <div>
        <div style={head}>Forecast lines{forecastLinesNote ? "" : ` (${lines.length})`}</div>
        {forecastLinesNote ? (
          <div style={{ fontSize: 12, color: "var(--hp-text-muted)", maxWidth: 520 }}>Not known: {forecastLinesNote}</div>
        ) : lines.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>None.</div>
        ) : (
          <table style={{ borderCollapse: "collapse", minWidth: 520 }}>
            <thead>
              <tr>
                <th style={thStyle}>Description</th>
                <th style={{ ...thStyle, textAlign: "right" }}>Qty</th>
                <th style={thStyle}>Unit</th>
                <th style={{ ...thStyle, textAlign: "right" }}>Rate</th>
                <th style={{ ...thStyle, textAlign: "right" }}>Amount</th>
                <th style={thStyle}>Updated</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((f, i) => (
                <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                  <td style={{ ...tdStyle, maxWidth: 520 }}>{String(f.description ?? "(no description)")}</td>
                  <td style={numStyle}>{numOrNull(f.quantity) ?? "-"}</td>
                  <td style={tdStyle}>{String(f.uom ?? "")}</td>
                  <td style={numStyle}>{money(numOrNull(f.unit_cost))}</td>
                  <td style={{ ...numStyle, color: (numOrNull(f.amount) ?? 0) < 0 ? "var(--hp-critical)" : "var(--hp-text-primary)" }}>{money(numOrNull(f.amount))}</td>
                  <td style={tdStyle}>{dayLabel(typeof f.updated_at === "string" ? f.updated_at : null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {columns.length > 0 && (
        <div>
          <div style={head}>Every budget column in Procore</div>
          <div className="flex gap-x-6 gap-y-1 flex-wrap">
            {columns.map(([k, v]) => (
              <span key={k} style={{ fontSize: 12 }}>
                <span style={{ color: "var(--hp-text-secondary)" }}>{k}:</span> <span style={{ fontVariantNumeric: "tabular-nums" }}>{money(typeof v === "number" ? v : Number(v))}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CostCodes({ lines, compared, forecastLinesNote, overUnderNote, words }: { lines: StoredLine[]; compared: boolean; forecastLinesNote: string | null; overUnderNote: string; words: ComparedWords }) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<CodeView>("figures");
  const [sort, setSort] = useState<CodeSort>("code");
  const [open, setOpen] = useState<Set<string>>(new Set());

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = lines.filter((l) => {
      if (q && !`${l.code} ${l.description ?? ""}`.toLowerCase().includes(q)) return false;
      if (view === "all") return true;
      if (blank(l)) return false;
      if (view === "moved") return Math.abs(movement(l) ?? 0) >= 0.005 || l.status !== "current";
      if (view === "over") return l.over_under < -0.005;
      if (view === "notes") return !!l.forecast_notes || l.forecast_lines.length > 0;
      return true;
    });
    if (sort === "movement") rows.sort((a, b) => Math.abs(movement(b) ?? 0) - Math.abs(movement(a) ?? 0));
    else if (sort === "over") rows.sort((a, b) => a.over_under - b.over_under);
    return rows;
  }, [lines, query, view, sort]);

  const sum = (rows: StoredLine[], f: (l: StoredLine) => number | null) => Math.round(rows.reduce((s, l) => s + (f(l) ?? 0), 0) * 100) / 100;
  const total = (f: (l: StoredLine) => number | null) => sum(lines, f);
  const filtered = shown.length !== lines.filter((l) => view === "all" || !blank(l)).length || query.trim() !== "";

  const select = { fontSize: 12, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-surface)", color: "var(--hp-text-secondary)" };
  const cols: Array<[string, (l: StoredLine) => number | null]> = [
    ["Revised budget", (l) => l.revised_budget],
    ["Committed", (l) => l.committed],
    ["Direct costs", (l) => l.direct_costs],
    ["Job to date", (l) => l.job_to_date],
    ["Forecast to complete", (l) => l.forecast_to_complete],
    ["Forecast final cost", (l) => l.forecast_final_cost],
    ["Over / (under)", (l) => l.over_under],
  ];

  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 8 }}>
        <div className="flex items-center gap-2" style={{ minWidth: 220, border: "1px solid var(--hp-border)", borderRadius: 6, padding: "4px 8px", backgroundColor: "var(--hp-surface)" }}>
          <Search className="h-3 w-3" style={{ color: "var(--hp-text-muted)" }} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search code or description" className="flex-1 outline-none" style={{ fontSize: 12, background: "transparent" }} />
        </div>
        <select value={view} onChange={(e) => setView(e.target.value as CodeView)} style={select} aria-label="Which cost codes to show">
          <option value="figures">Codes with figures</option>
          <option value="moved">Moved since {words.lower}</option>
          <option value="over">Over budget</option>
          <option value="notes">With forecast notes or lines</option>
          <option value="all">Every line, including blank ones</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as CodeSort)} style={select} aria-label="Sort cost codes">
          <option value="code">Sort by code</option>
          <option value="movement">Biggest movement first</option>
          <option value="over">Most over budget first</option>
        </select>
        <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>
          {shown.length} of {lines.length} lines
        </span>
      </div>
      <div style={{ overflowX: "auto", border: "1px solid var(--hp-border-light)", borderRadius: 8 }}>
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ ...thStyle, width: 24 }} />
              <th style={thStyle}>Code</th>
              <th style={thStyle}>Description</th>
              {cols.map(([h]) => (
                <th key={h} style={wrapHead}>{h}</th>
              ))}
              {compared && <th style={wrapHead}>{words.title} over / (under)</th>}
              {compared && <th style={wrapHead}>Movement</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const k = lineKey(l);
              const isOpen = open.has(k);
              const mv = movement(l);
              return (
                <Fragment key={k}>
                  <tr
                    onClick={() => setOpen((prev) => { const next = new Set(prev); if (next.has(k)) next.delete(k); else next.add(k); return next; })}
                    style={{ borderTop: "1px solid var(--hp-border-light)", cursor: "pointer", backgroundColor: isOpen ? "var(--hp-warm-100)" : "transparent" }}
                  >
                    <td style={{ ...tdStyle, paddingRight: 0 }}>{isOpen ? <ChevronDown className="h-3 w-3" style={{ color: "var(--hp-text-muted)" }} /> : <ChevronRight className="h-3 w-3" style={{ color: "var(--hp-text-muted)" }} />}</td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap", fontWeight: 500 }}>
                      {l.code} {l.status === "new" && <Pill tone="info">New</Pill>} {l.status === "removed" && <Pill tone="bad" title={`In ${words.possessive} budget, not in this month's`}>Removed</Pill>}
                    </td>
                    <td style={{ ...tdStyle, minWidth: 180 }}>{l.description}</td>
                    {cols.map(([h, f]) => {
                      const v = f(l);
                      return (
                        <td key={h} style={{ ...numStyle, color: h === "Over / (under)" ? toneColor(v) : "var(--hp-text-primary)", fontWeight: h === "Over / (under)" || h === "Forecast final cost" ? 500 : 400 }}>
                          {money(v)}
                        </td>
                      );
                    })}
                    {compared && <td style={numStyle}>{l.prev_over_under === null ? "-" : money(l.prev_over_under)}</td>}
                    {compared && <td style={{ ...numStyle, color: toneColor(mv), fontWeight: 500 }}>{mv === null ? "-" : signedMoney(mv)}</td>}
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={cols.length + 3 + (compared ? 2 : 0)} style={{ padding: 0 }}>
                        <LineDetail l={l} forecastLinesNote={forecastLinesNote} words={words} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={cols.length + 3 + (compared ? 2 : 0)} style={{ ...tdStyle, color: "var(--hp-text-muted)" }}>No cost codes match.</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            {filtered && shown.length > 0 && (
              <tr style={{ borderTop: "1px solid var(--hp-border)" }}>
                <td style={tdStyle} />
                <td style={{ ...tdStyle, color: "var(--hp-text-secondary)" }} colSpan={2}>Shown ({shown.length})</td>
                {cols.map(([h, f]) => (
                  <td key={h} style={{ ...numStyle, color: "var(--hp-text-secondary)" }}>{money(sum(shown, f))}</td>
                ))}
                {compared && <td style={{ ...numStyle, color: "var(--hp-text-secondary)" }}>{money(sum(shown, (l) => l.prev_over_under))}</td>}
                {compared && <td style={{ ...numStyle, color: "var(--hp-text-secondary)" }}>{signedMoney(sum(shown, movement))}</td>}
              </tr>
            )}
            <tr style={{ borderTop: "2px solid var(--hp-border)", backgroundColor: "var(--hp-bg)" }}>
              <td style={tdStyle} />
              <td style={{ ...tdStyle, fontWeight: 600 }} colSpan={2}>Total, all {lines.length} lines</td>
              {cols.map(([h, f]) => (
                <td key={h} style={{ ...numStyle, fontWeight: 600 }}>{money(total(f))}</td>
              ))}
              {compared && <td style={{ ...numStyle, fontWeight: 600 }}>{money(total((l) => l.prev_over_under))}</td>}
              {compared && <td style={{ ...numStyle, fontWeight: 600, color: toneColor(total(movement)) }}>{signedMoney(total(movement))}</td>}
            </tr>
          </tfoot>
        </table>
      </div>
      <Note>Click a code for its budget build-up, {words.possessive} figures, forecast notes and every forecast line. {overUnderNote}</Note>
    </div>
  );
}

// ── A register in full ───────────────────────────────────────────────────────

function cell(v: unknown): { text: string; numeric: boolean } {
  if (v === null || v === undefined || v === "") return { text: "-", numeric: false };
  if (typeof v === "number") return { text: v.toLocaleString("en-AU", { maximumFractionDigits: 2 }), numeric: true };
  if (typeof v === "boolean") return { text: v ? "Yes" : "No", numeric: false };
  if (typeof v === "string") return { text: /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : v, numeric: false };
  return { text: JSON.stringify(v), numeric: false };
}

function RegisterViewer({ reportId, counts }: { reportId: string; counts: Record<string, number> }) {
  const names = Object.keys(REGISTER_LABELS).filter((n) => (counts[n] ?? 0) > 0);
  const [name, setName] = useState<string>(names[0] ?? "");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ total: number; items: unknown[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const PAGE = 100;

  useEffect(() => {
    if (!name) return;
    let cancelled = false;
    setData(null);
    setError(null);
    getJson<{ total: number; items: unknown[] }>(`/api/cost-reports/${reportId}/registers/${name}?offset=${offset}&limit=${PAGE}`).then(
      (d) => { if (!cancelled) setData(d); },
      (e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Could not read the register."); },
    );
    return () => { cancelled = true; };
  }, [reportId, name, offset]);

  if (!names.length) return <Note>No register records are stored with this report.</Note>;
  const items = (data?.items ?? []).map((i) => obj(i));
  const keys = [...new Set(items.flatMap((i) => Object.keys(i)))];

  return (
    <div>
      <div className="flex items-center gap-1 flex-wrap" style={{ marginBottom: 8 }}>
        {names.map((n) => (
          <button key={n} type="button" onClick={() => { setName(n); setOffset(0); }} aria-pressed={name === n} style={{ ...buttonStyle, border: "none", backgroundColor: name === n ? "var(--hp-warm-100)" : "transparent", color: name === n ? "var(--hp-warm-800)" : "var(--hp-text-secondary)", fontWeight: name === n ? 500 : 400 }}>
            {REGISTER_LABELS[n]} ({counts[n]})
          </button>
        ))}
      </div>
      {error && <Note tone="bad">{error}</Note>}
      {!data && !error && <Note>Loading...</Note>}
      {data && (
        <>
          <div style={{ overflowX: "auto", maxHeight: 460, border: "1px solid var(--hp-border-light)", borderRadius: 8 }}>
            <table style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {keys.map((k) => (
                    <th key={k} style={{ ...thStyle, position: "sticky", top: 0 }}>{k.replace(/_/g, " ")}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    {keys.map((k) => {
                      const c = cell(it[k]);
                      return (
                        <td key={k} title={c.text.length > 80 ? c.text : undefined} style={{ ...(c.numeric ? numStyle : tdStyle), maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {c.text}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-2" style={{ marginTop: 8 }}>
            <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>
              {data.total === 0 ? "No records" : `Records ${offset + 1} to ${Math.min(offset + PAGE, data.total)} of ${data.total}`}, as Procore held them when the report was captured.
            </span>
            {offset > 0 && <button type="button" onClick={() => setOffset(Math.max(0, offset - PAGE))} style={buttonStyle}>Previous</button>}
            {offset + PAGE < data.total && <button type="button" onClick={() => setOffset(offset + PAGE)} style={buttonStyle}>Next</button>}
          </div>
        </>
      )}
    </div>
  );
}

// ── Nested values (reconciliations, program sources) ─────────────────────────

function KeyValues({ value, depth = 0 }: { value: unknown; depth?: number }) {
  const o = obj(value);
  return (
    <div style={{ paddingLeft: depth ? 14 : 0 }}>
      {Object.entries(o).map(([k, v]) => {
        const label = k.replace(/_/g, " ");
        if (v && typeof v === "object" && !Array.isArray(v)) {
          const inner = v as Record<string, unknown>;
          // A small table kept as "a | b" rows.
          if (typeof inner.format === "string" && Array.isArray(inner.rows)) {
            const rest = Object.fromEntries(Object.entries(inner).filter(([key]) => key !== "format" && key !== "rows"));
            return (
              <div key={k} style={{ marginTop: 4 }}>
                <div style={{ fontSize: 12, fontWeight: 500, color: "var(--hp-text-secondary)" }}>{label}</div>
                <div style={{ paddingLeft: 14 }}>
                  <PipeTable format={inner.format} rows={strArr(inner.rows)} />
                  <KeyValues value={rest} />
                </div>
              </div>
            );
          }
          // { count, total } on one line.
          const keys = Object.keys(inner);
          if (keys.length === 2 && keys.includes("count") && (keys.includes("total") || keys.includes("claimed"))) {
            return (
              <div key={k} className="flex gap-3" style={{ fontSize: 12, padding: "1px 0" }}>
                <span style={{ color: "var(--hp-text-secondary)", minWidth: 220 }}>{label}</span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>
                  {String(inner.count)} worth {money(numOrNull(inner.total ?? inner.claimed))}
                </span>
              </div>
            );
          }
          return (
            <div key={k} style={{ marginTop: 4 }}>
              <div style={{ fontSize: 12, fontWeight: 500, color: "var(--hp-text-secondary)" }}>{label}</div>
              <KeyValues value={v} depth={depth + 1} />
            </div>
          );
        }
        const notMoney = /days|months|weeks|percent|pct|count|number|rows|calls|records|items|_id$|^id$/.test(k);
        const text = v === null || v === undefined ? "Not known" : typeof v === "number" ? (notMoney ? `${v}${/percent|pct/.test(k) ? "%" : ""}` : Number.isInteger(v) && Math.abs(v) < 1000 && !/total|column|difference|value|amount|claimed/.test(k) ? String(v) : money(v)) : typeof v === "boolean" ? (v ? "Yes" : "No") : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("; ") || "None" : String(v);
        return (
          <div key={k} className="flex gap-3" style={{ fontSize: 12, padding: "1px 0" }}>
            <span style={{ color: "var(--hp-text-secondary)", minWidth: 220 }}>{label}</span>
            <span style={{ color: v === null ? "var(--hp-text-muted)" : "var(--hp-text-primary)", fontVariantNumeric: "tabular-nums" }}>{text}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── The page ─────────────────────────────────────────────────────────────────

export default function ReportView({ reportId, allReports, canEdit, onBack, onOpen, onCompare, onFilesChanged }: Props) {
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<{ message: string; hint: string | null } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set(["overview", "codes", "checks"]));
  const [reload, setReload] = useState(0);
  // Summary first: the full detail is the working papers behind it.
  const [view, setView] = useState<"summary" | "annex" | "trend" | "full">("summary");

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    getJson<ReportData>(`/api/cost-reports/${reportId}`).then(
      (d) => { if (!cancelled) setData(d); },
      (e) => { if (!cancelled) setError({ message: e instanceof Error ? e.message : "Could not read the report.", hint: e instanceof ApiError ? e.hint : null }); },
    );
    return () => { cancelled = true; };
  }, [reportId, reload]);

  const toggle = useCallback((k: string) => setOpen((prev) => { const next = new Set(prev); if (next.has(k)) next.delete(k); else next.add(k); return next; }), []);

  /** Opens a part of the page if it is shut, and scrolls to it. */
  const jump = useCallback((k: string) => {
    setOpen((prev) => (prev.has(k) ? prev : new Set(prev).add(k)));
    requestAnimationFrame(() => document.getElementById(`cr-${k}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);

  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={() => setReload((n) => n + 1)} />;
  if (!data) return <Loading what="the cost report" />;

  const h = data.header;
  const totals = obj(data.totals);
  const cur = obj(obj(totals.current).figures);
  const prev = totals.previous ? obj(obj(totals.previous).figures) : null;
  const profit = obj(totals.profit);
  const prevProfit = totals.previous_profit ? obj(totals.previous_profit) : null;
  const approved = obj(profit.approved);
  const inclPending = obj(profit.including_pending);
  const derived = obj(data.derived);
  const checks = obj(derived.checks);
  const claims = obj(derived.claims);
  const cash = obj(derived.cash_position);
  const completeness = obj(data.completeness);
  const program = obj(data.program);
  const compared = prev !== null;
  const words = comparedWords(h);
  const endsInSnapshot = /snapshot\s*$/i.test(h.compare_snapshot_name ?? "");
  const sinceLabel = `since ${words.lower}`;
  const change = (now: unknown, was: unknown) => (numOrNull(now) === null || numOrNull(was) === null ? null : Math.round(((now as number) - (was as number)) * 100) / 100);

  const findings = Array.isArray(checks.forecast) ? (checks.forecast as unknown[]).map((f) => obj(f)) : [];
  const held = obj(checks.held_budget);
  // The checks are stored largest first.
  const topCheck = findings.length ? findings[0] : null;
  const jumps: Array<[string, string]> = [
    ["files", "Files"],
    ...(data.analysis ? ([["analysis", "Analysis"]] as Array<[string, string]>) : []),
    ["questions", "Questions"],
    ["comparison", "CA comparison"],
    ["overview", "Figures"],
    ["checks", `Checks (${findings.length})`],
    ["codes", "Cost codes"],
    ["claims", "Claims and cash"],
    ["variations", "Variations"],
    ["commitments", "Commitments"],
    ["program", "Program dates"],
    ["data", "Data check"],
  ];
  const chase = pipe(checks.money_to_chase);
  const ties = Array.isArray(completeness.ties) ? (completeness.ties as unknown[]).map((t) => obj(t)) : [];
  const sections = Array.isArray(completeness.sections) ? (completeness.sections as unknown[]).map((s) => obj(s)) : [];
  const problems = strArr(completeness.problems);
  const failedTies = ties.filter((t) => t.ok !== true).length;
  const notRead = strArr(derived.not_read_in_full);
  // What the capture could not read, in the same words the built files use.
  const unknown = notKnown(data);
  // Procore's projected over / (under) usually counts pending variations as income, but that depends on the budget view.
  const overUnderNote =
    profit.procore_basis === "includes_pending_variations" || profit.procore_basis === undefined
      ? "Over / (under) is Procore's projected figure, which counts pending variations as income."
      : `Over / (under) is Procore's projected figure. ${typeof profit.note === "string" ? profit.note : ""}`;
  // No counted claim is not nil: the three claim figures are then not known.
  const claimsKnown = !!derived.claims && claims.nothing_counted !== true;
  const headContractRows = (() => {
    const t = pipe(claims.by_head_contract);
    const cols = (t.format ?? "").split(" | ");
    const counted = cols.indexOf("claim counted");
    const blank = [cols.indexOf("claimed to date incl. retention"), cols.indexOf("retention")];
    if (counted < 0) return t;
    return { ...t, rows: t.rows.map((r) => { const c = r.split(" | "); return c[counted] === "none counted" ? c.map((x, i) => (blank.includes(i) ? "" : x)).join(" | ") : r; }) };
  })();
  const delayDays = numOrNull(program.delay_days);
  // Questions first raised in a later month are not this report's.
  const openItems = data.items.filter((i) => i.status === "open" && (i.first_month ?? h.report_month) <= h.report_month);
  const openFromBefore = openItems.filter((i) => (i.first_month ?? h.report_month) < h.report_month).length;
  const variations = obj(derived.variations);
  const commitments = obj(derived.commitments);
  const changeEvents = obj(derived.change_events);
  const eots = obj(derived.eots);
  const subInvoices = obj(derived.subcontractor_invoices);
  const latestClaim = obj(claims.latest_claim);
  const others = allReports.filter((r) => r.project_id === h.project_id && r.id !== h.id);
  // The same project's months either side: the final version of each if there is one, else the latest.
  const byMonth = new Map<string, ReportHeader>();
  for (const r of [...others].sort((x, y) => x.version - y.version)) {
    const held = byMonth.get(r.report_month);
    if (!held || r.status === "final" || held.status !== "final") byMonth.set(r.report_month, r);
  }
  const otherMonths = [...byMonth.keys()].sort();
  const monthBefore = byMonth.get(otherMonths.filter((m) => m < h.report_month).pop() ?? "") ?? null;
  const monthAfter = byMonth.get(otherMonths.find((m) => m > h.report_month) ?? "") ?? null;
  const registerTotal = Object.values(data.registers).reduce((s, n) => s + n, 0);
  const pcOf = (v: unknown) => (v ? obj(v) : null);
  const contractPc = pcOf(program.contract_pc);
  const revisedPc = pcOf(program.revised_contract_pc);
  const forecastPc = pcOf(program.forecast_pc);

  return (
    <div className="flex-1 overflow-y-auto" style={{ padding: `${PAGE_PAD}px 24px` }}>
      <div className="mx-auto flex flex-col gap-4" style={{ maxWidth: 1400 }}>
        {/* Header */}
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <button type="button" onClick={onBack} className="inline-flex items-center gap-1" style={{ fontSize: 12, color: "var(--hp-text-secondary)", background: "none", border: "none", cursor: "pointer", padding: 0 }}>
              <ArrowLeft className="h-3 w-3" /> All cost reports
            </button>
            {(monthBefore || monthAfter) && (
              <span className="inline-flex items-center gap-1" style={{ marginLeft: "auto" }}>
                {monthBefore && (
                  <button type="button" onClick={() => onOpen(monthBefore.id)} className="inline-flex items-center gap-1" style={buttonStyle} title={`Open this project's ${monthLabel(monthBefore.report_month)} report`}>
                    <ChevronLeft className="h-3 w-3" /> {monthLabel(monthBefore.report_month, true)}
                  </button>
                )}
                {monthAfter && (
                  <button type="button" onClick={() => onOpen(monthAfter.id)} className="inline-flex items-center gap-1" style={buttonStyle} title={`Open this project's ${monthLabel(monthAfter.report_month)} report`}>
                    {monthLabel(monthAfter.report_month, true)} <ChevronRight className="h-3 w-3" />
                  </button>
                )}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 6 }}>
            <h1 style={{ fontSize: 20, fontWeight: 600, color: "var(--hp-warm-900)" }}>
              {h.project_name ?? `Project ${h.project_id}`}: {monthLabel(h.report_month)}
            </h1>
            <StatusPill status={h.status} />
            {h.complete ? (
              <Pill tone="good" title="Every register was read to its last row and every tie-out passed">Complete, ties out</Pill>
            ) : (
              <Pill tone="bad" title="Open the data check below to see what is missing">Incomplete</Pill>
            )}
            <div className="flex items-center gap-2" style={{ marginLeft: "auto" }}>
              {data.versions.length > 1 && (
                <select value={h.id} onChange={(e) => onOpen(e.target.value)} style={{ ...buttonStyle, cursor: "default" }} aria-label="Version">
                  {data.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      Version {v.version} ({v.status}, {dayLabel(v.captured_at)})
                    </option>
                  ))}
                </select>
              )}
              {others.length > 0 && (
                <select value="" onChange={(e) => e.target.value && onCompare(e.target.value, h.id)} style={{ ...buttonStyle, cursor: "default" }} aria-label="Compare with another report">
                  <option value="">Compare with...</option>
                  {others.map((r) => (
                    <option key={r.id} value={r.id}>
                      {monthLabel(r.report_month)} v{r.version} ({r.status})
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
          <p style={{ fontSize: 12, color: "var(--hp-text-secondary)", marginTop: 4, lineHeight: 1.5 }}>
            Version {h.version}. Budget figures {h.source === "snapshot" ? <>from the Procore budget snapshot <b>{h.as_of_snapshot_name ?? "?"}</b></> : <>live from Procore at capture</>}
            {data.budget_view_name ? ` (${data.budget_view_name})` : ""}. Captured {dateTimeLabel(h.captured_at)}
            {h.captured_by ? ` by ${h.captured_by}` : ""}. {!h.compare_snapshot_name ? "No earlier snapshot to compare with." : words.isLastMonth ? <>Last month is the <b>{h.compare_snapshot_name}</b>{endsInSnapshot ? "" : " snapshot"}.</> : <>Compared with the <b>{h.compare_snapshot_name}</b>{endsInSnapshot ? "" : " snapshot"}, which is not last month&apos;s: Procore holds no snapshot named for last month.</>} Registers (claims, variations, commitments) are as
            Procore held them at capture. All figures ex GST.
          </p>
          {notRead.length > 0 && <Note tone="bad">Not read in full from Procore, so the figures that rest on them are shown as not known: {notRead.join(", ")}.</Note>}
          <FinalControl
            header={h}
            final={data.final}
            canEdit={canEdit}
            onDone={() => {
              setReload((n) => n + 1);
              onFilesChanged?.();
            }}
          />
        </div>

        <div role="tablist" aria-label="How much of the report to show" className="flex items-center gap-1 flex-wrap">
          {([["summary", "Summary"], ["annex", "Annex A (CA layout)"], ["trend", "Trend"], ["full", "Full detail"]] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={view === key}
              onClick={() => setView(key)}
              style={{ ...(view === key ? primaryButtonStyle : buttonStyle), cursor: "pointer" }}
            >
              {label}
            </button>
          ))}
          <span style={{ fontSize: 11, color: "var(--hp-text-muted)", marginLeft: 6 }}>
            {view === "summary" ? "The month on one page." : view === "annex" ? "Line for line as the contract administrators submit it." : view === "trend" ? "This job over its stored months." : "Every cost code, register and check behind the figures."}
          </span>
        </div>

        {view === "trend" ? (
          <TrendView projectId={h.project_id} onOpen={onOpen} />
        ) : view !== "full" ? (
          <SummaryView
            reportId={h.id}
            view={view}
            onFullDetail={(section) => {
              setView("full");
              if (section) setTimeout(() => jump(section), 60);
            }}
          />
        ) : (
        <>
        {/* Headline */}
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
          <Stat label="Profit on approved figures" value={money(numOrNull(approved.profit))} sub={`Margin ${pct(numOrNull(approved.margin_pct))} of ${money(numOrNull(approved.contract_sum), false)}`} change={compared ? change(approved.profit, obj(prevProfit?.approved).profit) : null} changeLabel={sinceLabel} />
          <Stat label="Profit incl. pending variations" value={money(numOrNull(inclPending.profit))} sub={`Margin ${pct(numOrNull(inclPending.margin_pct))}, counts ${money(numOrNull(inclPending.pending_variations), false)} not yet approved`} change={compared ? change(inclPending.profit, obj(prevProfit?.including_pending).profit) : null} changeLabel={sinceLabel} />
          <Stat label="Contract sum (revised budget)" value={money(numOrNull(cur.revised_budget))} sub={`Original ${money(numOrNull(cur.original_budget), false)}`} change={compared ? change(cur.revised_budget, prev?.revised_budget) : null} changeLabel={sinceLabel} />
          <Stat label="Forecast final cost" value={money(numOrNull(cur.estimated_cost_at_completion))} sub={`Spent ${money(numOrNull(cur.job_to_date), false)}, to complete ${money(numOrNull(cur.forecast_to_complete), false)}`} change={compared ? change(cur.estimated_cost_at_completion, prev?.estimated_cost_at_completion) : null} changeIs="bad" changeLabel={sinceLabel} />
          <Stat label="Claimed to date incl. retention" value={money(h.claimed_to_date)} sub={h.claimed_to_date === null ? (derived.claims ? "No client claim could be counted" : "The client claims were not read in full") : latestClaim.number !== undefined ? `To claim ${latestClaim.number} (${String(latestClaim.period ?? "")})` : undefined} />
          <Stat label="Cash position" value={money(h.cash_position)} sub={h.cash_position === null ? "Needs claimed to date" : `Claimed less costs to date. Retention held ${money(h.retention_held, false)}`} />
        </div>

        {topCheck && (
          <button type="button" onClick={() => jump("checks")} className="text-left flex items-start gap-2" style={{ ...cardStyle, padding: "10px 14px", cursor: "pointer", borderLeft: "3px solid var(--hp-significant)" }} title="Go to the forecast checks">
            <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: "var(--hp-significant)", marginTop: 1 }} />
            <span style={{ fontSize: 13, color: "var(--hp-text-primary)", lineHeight: 1.5 }}>
              <b>
                {findings.length} forecast check{findings.length === 1 ? "" : "s"} to look at.
              </b>{" "}
              The largest: {CHECK_LABELS[String(topCheck.check)] ?? String(topCheck.check ?? "").replace(/_/g, " ")} ({topCheck.code ? String(topCheck.code) : "whole budget"}), {money(numOrNull(topCheck.amount), false)}.
              <span style={{ color: "var(--hp-text-secondary)" }}> {String(topCheck.detail ?? "")}</span>
            </span>
          </button>
        )}

        <nav aria-label="Parts of this report" className="flex items-center gap-1 flex-wrap" style={{ position: "sticky", top: -PAGE_PAD, zIndex: 5, backgroundColor: "var(--hp-bg)", padding: `${PAGE_PAD}px 0 8px`, marginTop: -PAGE_PAD, borderBottom: "1px solid var(--hp-border-light)" }}>
          <span style={{ fontSize: 11, color: "var(--hp-text-muted)", marginRight: 4 }}>Jump to</span>
          {jumps.map(([key, label]) => (
            <button key={key} type="button" onClick={() => jump(key)} style={{ fontSize: 12, padding: "3px 9px", borderRadius: 999, border: "1px solid var(--hp-border-light)", backgroundColor: "var(--hp-surface)", color: "var(--hp-text-secondary)", cursor: "pointer" }}>
              {label}
            </button>
          ))}
        </nav>

        <GroupHeading>The report</GroupHeading>
        <div id="cr-files" style={{ scrollMarginTop: JUMP_OFFSET }}>
        <FilesCard
          report={data}
          files={data.files}
          canEdit={canEdit}
          onBuilt={(files) => {
            setData((d) => (d ? { ...d, files } : d));
            onFilesChanged?.();
            // A build records the questions the report raises: show them without a reload.
            getJson<{ items: StoredItem[] }>(`/api/cost-reports/items?project_id=${h.project_id}`).then(
              (r) => setData((d) => (d ? { ...d, items: r.items } : d)),
              () => undefined,
            );
          }}
        />
        </div>

        {/* The written part, the questions carried forward, and ours against the CA's */}
        {!!data.analysis && (
          <Section title="Analysis" id="cr-analysis" open={open.has("analysis")} onToggle={() => toggle("analysis")} note={data.analysis_check ? `${data.analysis_check.stats.groups} groups, ${data.analysis_check.stats.reasons} reasons, ${data.analysis_check.stats.sections_answered} sections answered` : undefined}>
            <AnalysisBody analysis={data.analysis} check={data.analysis_check} />
          </Section>
        )}
        <Section
          title="Questions carried forward"
          count={openItems.length}
          note={openItems.length ? `${openItems.length} open${openFromBefore ? `, ${openFromBefore} from an earlier month` : ""}` : data.items.length ? "all answered" : undefined}
          id="cr-questions" open={open.has("questions")}
          onToggle={() => toggle("questions")}
        >
          <QuestionsBody projectId={h.project_id} month={h.report_month} items={data.items} canEdit={canEdit} onChanged={(items) => setData((d) => (d ? { ...d, items } : d))} />
        </Section>
        <Section
          title="Ours against the CA's report"
          count={data.comparison.length || null}
          note={data.comparison.length ? `${data.comparison.filter((c) => c.cause === "match").length} match, ${data.comparison.filter((c) => c.cause !== "match" && c.cause !== "unresolved").length} explained, ${data.comparison.filter((c) => c.cause === "unresolved").length} unresolved` : "not compared yet"}
          id="cr-comparison" open={open.has("comparison")}
          onToggle={() => toggle("comparison")}
        >
          {canEdit && <CaPackReader reportId={h.id} onSaved={(comparison) => setData((d) => (d ? { ...d, comparison } : d))} />}
          <ComparisonBody rows={data.comparison} />
        </Section>

        <GroupHeading>This month&apos;s figures</GroupHeading>
        {/* Financial overview */}
        <Section title="Financial overview" id="cr-overview" open={open.has("overview")} onToggle={() => toggle("overview")} note={compared ? `against ${h.compare_snapshot_name}` : undefined}>
          <div style={{ overflowX: "auto" }}>
            <table className="w-full" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle}>Figure</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>This month</th>
                  {compared && <th style={{ ...thStyle, textAlign: "right" }}>{words.title}</th>}
                  {compared && <th style={{ ...thStyle, textAlign: "right" }}>Movement</th>}
                </tr>
              </thead>
              <tbody>
                {FIGURE_ROWS.map(([key, label, positiveIs]) => {
                  const now = numOrNull(cur[key]);
                  const was = prev ? numOrNull(prev[key]) : null;
                  const mv = change(now, was);
                  return (
                    <tr key={key} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                      <td style={tdStyle}>{label}</td>
                      <td style={numStyle}>{money(now)}</td>
                      {compared && <td style={numStyle}>{money(was)}</td>}
                      {compared && <td style={{ ...numStyle, color: toneColor(mv, positiveIs) }}>{signedMoney(mv)}</td>}
                    </tr>
                  );
                })}
                {([
                  ["Profit on approved figures", approved, obj(prevProfit?.approved), "profit"],
                  ["Margin on approved figures", approved, obj(prevProfit?.approved), "margin_pct"],
                  ["Profit including pending variations", inclPending, obj(prevProfit?.including_pending), "profit"],
                  ["Margin including pending variations", inclPending, obj(prevProfit?.including_pending), "margin_pct"],
                ] as Array<[string, Record<string, unknown>, Record<string, unknown>, string]>).map(([label, a, b, key]) => {
                  const isPct = key === "margin_pct";
                  const now = numOrNull(a[key]);
                  const was = compared ? numOrNull(b[key]) : null;
                  const mv = change(now, was);
                  return (
                    <tr key={label} style={{ borderTop: "1px solid var(--hp-border-light)", backgroundColor: "var(--hp-bg)" }}>
                      <td style={{ ...tdStyle, fontWeight: 600 }}>{label}</td>
                      <td style={{ ...numStyle, fontWeight: 600 }}>{isPct ? pct(now) : money(now)}</td>
                      {compared && <td style={numStyle}>{isPct ? pct(was) : money(was)}</td>}
                      {compared && <td style={{ ...numStyle, color: toneColor(mv) }}>{isPct ? signedPct(mv) : signedMoney(mv)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Note>Profit on approved figures is the revised budget less forecast final cost. {typeof profit.note === "string" ? profit.note : "Procore's projected over / (under) also counts pending variations as income, so quote it with that label."}</Note>
        </Section>

        {/* Checks */}
        <Section title="Forecast checks" count={findings.length} id="cr-checks" open={open.has("checks")} onToggle={() => toggle("checks")} note="Questions for the PM, not conclusions">
          {findings.length === 0 ? (
            <Note>Nothing flagged.</Note>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="w-full" style={{ borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={thStyle}>Check</th>
                    <th style={thStyle}>Code</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>Amount</th>
                    <th style={thStyle}>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {findings.map((f, i) => (
                    <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{CHECK_LABELS[String(f.check)] ?? String(f.check ?? "").replace(/_/g, " ")}</td>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap", fontWeight: 500 }}>{f.code ? String(f.code) : "Whole budget"}</td>
                      <td style={numStyle}>{money(numOrNull(f.amount), false)}</td>
                      <td style={{ ...tdStyle, minWidth: 320 }}>{String(f.detail ?? "")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section title="Held budget and money to chase" id="cr-held" open={open.has("held")} onToggle={() => toggle("held")}>
          <div style={{ fontSize: 13, color: "var(--hp-text-primary)" }}>
            Held budget still under spend: <b>{money(numOrNull(held.amount))}</b>
            {numOrNull(held.previous) !== null && <span style={{ color: "var(--hp-text-secondary)" }}> ({words.lower} {money(numOrNull(held.previous))})</span>}
            {numOrNull(held.amount) !== null && numOrNull(inclPending.profit) !== null && (
              <span style={{ color: "var(--hp-text-secondary)" }}>
                . Without it the job is at <b style={{ color: toneColor((inclPending.profit as number) - (held.amount as number)) }}>{money(Math.round(((inclPending.profit as number) - (held.amount as number)) * 100) / 100)}</b> including pending variations.
              </span>
            )}
          </div>
          <Note>Codes: {strArr(held.codes).join(", ") || "none"}. Margin, contingency, insurance and similar codes are not trade savings.</Note>
          <div style={{ marginTop: 10 }}>
            <PipeTable format={chase.format} rows={chase.rows} empty={unknown.money_to_chase ? "Nothing to chase was found in what could be checked." : "Nothing to chase was found."} />
            {unknown.money_to_chase && <Note tone="bad">{unknown.money_to_chase}</Note>}
          </div>
        </Section>

        {/* Cost codes */}
        <Section title="Cost codes" count={data.lines.length} id="cr-codes" open={open.has("codes")} onToggle={() => toggle("codes")}>
          <CostCodes lines={data.lines} compared={compared} forecastLinesNote={unknown.unapproved_recoveries ?? null} overUnderNote={overUnderNote} words={words} />
        </Section>

        <GroupHeading>Registers</GroupHeading>
        {/* Claims and cash */}
        <Section title="Client claims and cash" count={numOrNull(claims.claims)} id="cr-claims" open={open.has("claims")} onToggle={() => toggle("claims")}>
          {!derived.claims ? (
            <Note tone="bad">The client claims could not be read in full from Procore, so claimed to date and the cash position are not known for this report.</Note>
          ) : (
            <>
              {strArr(claims.warnings).map((w, i) => (
                <div key={i} className="flex items-start gap-2" style={{ fontSize: 12, color: "var(--hp-significant)", marginBottom: 4 }}>
                  <AlertTriangle className="h-3 w-3 shrink-0" style={{ marginTop: 2 }} /> <span>{w}</span>
                </div>
              ))}
              <div className="flex gap-x-8 gap-y-1 flex-wrap" style={{ fontSize: 12, margin: "8px 0" }}>
                {([
                  ["Claimed to date incl. retention", claimsKnown ? claims.claimed_to_date_incl_retention : null],
                  ["Retention held by client", claimsKnown ? claims.retention_held_by_client : null],
                  ["Earned less retention", claimsKnown ? claims.earned_less_retention : null],
                  ["Paid to date", claimsKnown ? claims.paid_to_date : null],
                  ["Costs to date", cash.costs_to_date],
                  ["Cash position", cash.cash_position],
                  ["Balance to claim", cash.balance_to_claim],
                  ["Balance to spend", cash.balance_to_spend],
                  ["Retention held from subcontractors", cash.retention_held_from_subcontractors],
                ] as Array<[string, unknown]>).map(([k, v]) => (
                  <span key={k}>
                    <span style={{ color: "var(--hp-text-secondary)" }}>{k}:</span> <b style={{ fontVariantNumeric: "tabular-nums", color: k === "Cash position" ? toneColor(numOrNull(v)) : "var(--hp-text-primary)" }}>{money(numOrNull(v))}</b>
                  </span>
                ))}
                <span>
                  <span style={{ color: "var(--hp-text-secondary)" }}>Claimed:</span> <b>{pct(numOrNull(cash.percent_claimed))}</b>
                </span>
                <span>
                  <span style={{ color: "var(--hp-text-secondary)" }}>Cost spent:</span> <b>{pct(numOrNull(cash.percent_cost_spent))}</b>
                </span>
              </div>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 8 }}>By head contract</div>
              <PipeTable {...headContractRows} />
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 12 }}>Claims not counted (draft, sent back, or for a later period)</div>
              <PipeTable {...pipe(claims.draft_or_under_review)} empty="None." />
              {numOrNull(obj(claims.draft_or_under_review).total) !== null && (obj(claims.draft_or_under_review).total as number) > pipe(claims.draft_or_under_review).rows.length && (
                <Note>Showing {pipe(claims.draft_or_under_review).rows.length} of {String(obj(claims.draft_or_under_review).total)}. Every claim is in the Client claims register below.</Note>
              )}
              {typeof claims.basis === "string" && <Note>{claims.basis}</Note>}
            </>
          )}
        </Section>

        <Section title="Client variations not yet approved" count={numOrNull(obj(variations.not_yet_approved).total)} id="cr-variations" open={open.has("variations")} onToggle={() => toggle("variations")}>
          {!derived.variations ? (
            <Note tone="bad">The variations register could not be read in full, so this is not known.</Note>
          ) : (
            <>
              <Note>
                {money(numOrNull(obj(variations.not_yet_approved).value))} not yet approved; {String(obj(variations.not_yet_approved).over_30_days ?? 0)} older than 30 days worth {money(numOrNull(obj(variations.not_yet_approved).over_30_days_value))}.
              </Note>
              <PipeTable {...pipe(variations.not_yet_approved)} />
              <Shown rows={pipe(variations.not_yet_approved).rows.length} of={obj(variations.not_yet_approved).total} />
            </>
          )}
        </Section>

        <Section title="Commitments" count={numOrNull(commitments.count)} id="cr-commitments" open={open.has("commitments")} onToggle={() => toggle("commitments")}>
          {!derived.commitments ? (
            <Note tone="bad">The commitments register could not be read in full, so this is not known.</Note>
          ) : (
            <>
              <Note>
                Original value {money(numOrNull(commitments.original_value))}, approved variations {money(numOrNull(commitments.approved_variations))}, revised value {money(numOrNull(commitments.revised_value))}.
              </Note>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 8 }}>Not executed ({String(obj(commitments.not_executed).total ?? 0)}, {money(numOrNull(obj(commitments.not_executed).value))})</div>
              <PipeTable {...pipe(commitments.not_executed)} />
              <Shown rows={pipe(commitments.not_executed).rows.length} of={obj(commitments.not_executed).total} />
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 12 }}>Largest approved variations</div>
              <PipeTable {...pipe(commitments.largest_variations)} />
              <Shown rows={pipe(commitments.largest_variations).rows.length} of={obj(commitments.largest_variations).total} />
            </>
          )}
        </Section>

        <Section title="Change events" count={numOrNull(changeEvents.count)} id="cr-change_events" open={open.has("change_events")} onToggle={() => toggle("change_events")}>
          {!derived.change_events ? (
            <Note tone="bad">The change events could not be read in full, so this is not known.</Note>
          ) : (
            <>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)" }}>
                Cost with no client revenue ({String(obj(changeEvents.cost_without_revenue).count ?? 0)}, {money(numOrNull(obj(changeEvents.cost_without_revenue).total))})
              </div>
              <PipeTable format={typeof changeEvents.format === "string" ? changeEvents.format : undefined} rows={strArr(obj(changeEvents.cost_without_revenue).rows)} />
              <Shown rows={strArr(obj(changeEvents.cost_without_revenue).rows).length} of={obj(changeEvents.cost_without_revenue).count} where="The largest are listed; the total above covers all of them. Every change event is under Registers in full, below." />
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 12 }}>Raised in the last 45 days ({String(obj(changeEvents.recent_45_days).count ?? 0)})</div>
              <PipeTable format={typeof changeEvents.format === "string" ? changeEvents.format : undefined} rows={strArr(obj(changeEvents.recent_45_days).rows)} />
              <Shown rows={strArr(obj(changeEvents.recent_45_days).rows).length} of={obj(changeEvents.recent_45_days).count} />
              {typeof changeEvents.note === "string" && <Note>{changeEvents.note}</Note>}
            </>
          )}
        </Section>

        <Section title="EOTs and notices of delay" count={strArr(obj(eots.head_contract).open).length} id="cr-eots" open={open.has("eots")} onToggle={() => toggle("eots")}>
          {!derived.eots ? (
            <Note tone="bad">The EOT register could not be read in full, so this is not known.</Note>
          ) : (
            <>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)" }}>Head contract, open ({strArr(obj(eots.head_contract).open).length}; {String(obj(eots.head_contract).closed_count ?? 0)} closed)</div>
              <PipeTable format={typeof eots.format === "string" ? eots.format : undefined} rows={strArr(obj(eots.head_contract).open)} />
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 12 }}>Subcontract, open ({String(obj(eots.subcontract).open_count ?? 0)})</div>
              <PipeTable format={typeof eots.format === "string" ? eots.format : undefined} rows={strArr(obj(eots.subcontract).latest_open)} />
            </>
          )}
        </Section>

        <Section title="Subcontractor invoices" count={numOrNull(subInvoices.invoices)} id="cr-sub_invoices" open={open.has("sub_invoices")} onToggle={() => toggle("sub_invoices")}>
          {!derived.subcontractor_invoices ? (
            <Note tone="bad">The subcontractor invoices could not be read in full, so this is not known.</Note>
          ) : (
            <>
              <Note>Awaiting review: {String(obj(subInvoices.awaiting_review).total ?? 0)} worth {money(numOrNull(obj(subInvoices.awaiting_review).claimed))}. Retention held from subcontractors {money(numOrNull(subInvoices.retention_held_from_subcontractors))}.</Note>
              <PipeTable {...pipe(subInvoices.awaiting_review)} />
              <Shown rows={pipe(subInvoices.awaiting_review).rows.length} of={obj(subInvoices.awaiting_review).total} />
            </>
          )}
        </Section>

        <Section title="Program dates" id="cr-program" open={open.has("program")} onToggle={() => toggle("program")} note={delayDays === null ? undefined : delayDays > 0 ? `${delayDays} days (${program.delay_months} months) late on Procore's dates` : delayDays < 0 ? `${-delayDays} days (${Math.abs(Number(program.delay_months))} months) ahead on Procore's dates` : "On program on Procore's dates"}>
          {!data.program ? (
            <Note>Program dates were not captured with this report.</Note>
          ) : (
            <>
              <div className="flex flex-col gap-1" style={{ fontSize: 12 }}>
                {([
                  ["Contract PC", contractPc],
                  ["Revised contract PC", revisedPc],
                  ["Forecast PC", forecastPc],
                ] as Array<[string, Record<string, unknown> | null]>).map(([label, v]) => (
                  <div key={label} className="flex gap-3">
                    <span style={{ color: "var(--hp-text-secondary)", minWidth: 160 }}>{label}</span>
                    <span>{v ? <><b>{dayLabel(String(v.date ?? ""))}</b> <span style={{ color: "var(--hp-text-muted)" }}>({String(v.source ?? "")})</span></> : <span style={{ color: "var(--hp-text-muted)" }}>Not in Procore</span>}</span>
                  </div>
                ))}
              </div>
              {Array.isArray(program.disagreements) && program.disagreements.length > 0 && (
                <Note tone="warn">
                  Other dates in Procore disagree: {(program.disagreements as unknown[]).map((d) => `${dayLabel(String(obj(d).date ?? ""))} (${String(obj(d).source ?? "")})`).join("; ")}.
                </Note>
              )}
              <div style={{ marginTop: 8 }}>
                <KeyValues value={program.sources} />
              </div>
              {typeof program.note === "string" && <Note>{program.note}</Note>}
            </>
          )}
        </Section>

        <GroupHeading>The capture</GroupHeading>
        <Section title="Registers against the budget columns" id="cr-recon" open={open.has("recon")} onToggle={() => toggle("recon")}>
          <KeyValues value={derived.reconciliations} />
        </Section>

        {/* Data check */}
        <Section
          title="Data check"
          id="cr-data" open={open.has("data")}
          onToggle={() => toggle("data")}
          note={h.complete ? `${ties.length} tie-outs pass, every register read in full` : `${failedTies} tie-out${failedTies === 1 ? "" : "s"} failing, ${problems.length} problem${problems.length === 1 ? "" : "s"}`}
        >
          {problems.map((p, i) => (
            <div key={i} className="flex items-start gap-2" style={{ fontSize: 12, color: "var(--hp-critical)", marginBottom: 4 }}>
              <XCircle className="h-3 w-3 shrink-0" style={{ marginTop: 2 }} /> <span>{p}</span>
            </div>
          ))}
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)" }}>
            Tie-outs {completeness.ties_against_procore_totals === true ? "(including against Procore's own budget totals)" : h.source === "snapshot" ? "(Procore gives no totals for a snapshot, so the columns are checked against each other)" : "(not checked against Procore's own totals)"}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="w-full" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, width: 24 }} />
                  <th style={thStyle}>Check</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Should be</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Stored</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Difference</th>
                </tr>
              </thead>
              <tbody>
                {ties.map((t, i) => (
                  <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    <td style={tdStyle}>{t.ok === true ? <CheckCircle2 className="h-3 w-3" style={{ color: "var(--hp-sage-500)" }} /> : <XCircle className="h-3 w-3" style={{ color: "var(--hp-critical)" }} />}</td>
                    <td style={tdStyle}>{String(t.check ?? "")}</td>
                    <td style={numStyle}>{money(numOrNull(t.expected))}</td>
                    <td style={numStyle}>{money(numOrNull(t.actual))}</td>
                    <td style={{ ...numStyle, color: t.ok === true ? "var(--hp-text-muted)" : "var(--hp-critical)" }}>{money(numOrNull(t.difference))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-secondary)", marginTop: 12 }}>What was read from Procore ({String(completeness.procore_requests ?? "?")} requests)</div>
          <div style={{ overflowX: "auto" }}>
            <table className="w-full" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle}>Section</th>
                  <th style={thStyle}>Read</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Rows kept</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Procore&apos;s count</th>
                  <th style={thStyle}>Note</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((s, i) => (
                  <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    <td style={tdStyle}>{String(s.section ?? "").replace(/_/g, " ")}</td>
                    <td style={tdStyle}>
                      <Pill tone={s.status === "complete" ? "good" : s.status === "not_applicable" ? "neutral" : "bad"}>{String(s.status ?? "").replace(/_/g, " ")}</Pill>
                    </td>
                    <td style={numStyle}>{numOrNull(s.rows) ?? "-"}</td>
                    <td style={numStyle}>{numOrNull(s.procore_total) ?? "-"}</td>
                    <td style={{ ...tdStyle, color: s.error ? "var(--hp-critical)" : "var(--hp-text-secondary)" }}>{String(s.error ?? s.note ?? "")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {strArr(completeness.lines_not_adding_up).length > 0 && <Note tone="bad">Cost codes whose columns do not add up across: {strArr(completeness.lines_not_adding_up).join(", ")}.</Note>}
        </Section>

        <Section title="Registers in full" count={registerTotal} id="cr-registers" open={open.has("registers")} onToggle={() => toggle("registers")} note="Every record captured with the report">
          <RegisterViewer reportId={h.id} counts={data.registers} />
        </Section>
        </>
        )}
      </div>
    </div>
  );
}
