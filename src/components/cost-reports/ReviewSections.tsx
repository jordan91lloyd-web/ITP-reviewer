"use client";

// ─── Cost Reports tab: the review parts of a stored report ───────────────────
// What sits on top of the captured figures: the written analysis (groups,
// reasons, section answers), the questions the project carries from month to
// month, our figures beside the CA's report, and marking the report final.
// Reads and writes Holdpoint only (/api/cost-reports/...), never Procore.

import { Fragment, useMemo, useRef, useState } from "react";
import type { FinalInfo, ReportHeader, StoredComparisonRow, StoredItem } from "@/lib/cost-report-store/store";
import type { AnalysisCheck } from "@/lib/cost-report-store/analysis";
import { CAUSE_LABELS, isTypedIn, type Cause } from "@/lib/cost-report-store/ca-comparison";
import { raisedFor } from "@/lib/cost-report-store/store-rules";
import { ApiError, Note, Pill, buttonStyle, dateTimeLabel, getJson, money, monthLabel, numStyle, obj, pct, primaryButtonStyle, signedMoney, strArr, tdStyle, thStyle, toneColor } from "./parts";

const inputStyle = { fontSize: 12, padding: "6px 8px", borderRadius: 6, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-surface)", color: "var(--hp-text-primary)", width: "100%" } as const;
const errorOf = (e: unknown) => (e instanceof ApiError ? [e.message, e.hint].filter(Boolean).join(" ") : e instanceof Error ? e.message : "That did not work.");

// ── Final ────────────────────────────────────────────────────────────────────

/** "Mark final" for a draft; who marked it and why for a final report. */
export function FinalControl({ header, final, canEdit, onDone }: { header: ReportHeader; final: FinalInfo | null; canEdit: boolean; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (header.status !== "draft") {
    if (header.status !== "final" || !final?.finalised_at) return null;
    return (
      <Note>
        Marked final {dateTimeLabel(final.finalised_at)}
        {final.finalised_by ? ` by ${final.finalised_by}` : ""}. A final report is never changed: a correction is a new capture.
        {final.notes ? ` Accepted although the capture was not complete: ${final.notes}` : ""}
      </Note>
    );
  }
  if (!canEdit) return null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await getJson(`/api/cost-reports/${header.id}/final`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) });
      setAsking(false);
      onDone();
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  if (!asking) {
    return (
      <div style={{ marginTop: 8 }}>
        <button type="button" onClick={() => setAsking(true)} style={buttonStyle}>
          Mark final...
        </button>
      </div>
    );
  }
  return (
    <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-surface)", maxWidth: 640 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--hp-text-primary)" }}>
        Mark version {header.version} of {monthLabel(header.report_month)} final?
      </div>
      <Note>It becomes the version of the month that stands and cannot be changed afterwards. A correction is a new capture; marking that one final keeps this one as superseded.</Note>
      {!header.complete && (
        <div style={{ marginTop: 8 }}>
          <Note tone="bad">This capture is not complete. Say why it is being accepted as it is: the reason is kept with the report.</Note>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={1000} aria-label="Reason for accepting an incomplete capture" style={{ ...inputStyle, marginTop: 6 }} />
        </div>
      )}
      {error && <Note tone="bad">{error}</Note>}
      <div className="flex items-center gap-2" style={{ marginTop: 10 }}>
        <button type="button" onClick={submit} disabled={busy || (!header.complete && !reason.trim())} style={{ ...primaryButtonStyle, opacity: busy || (!header.complete && !reason.trim()) ? 0.6 : 1 }}>
          {busy ? "Saving..." : "Mark final"}
        </button>
        <button type="button" onClick={() => setAsking(false)} disabled={busy} style={buttonStyle}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── The written analysis ─────────────────────────────────────────────────────

const ANSWER_LABELS: Record<string, string> = {
  summary: "Where we're at",
  drivers: "What is driving the result",
  heading: "Where the job is heading",
  changes: "Changes since last month",
  risks_not_costed: "Risks not costed",
  packages_to_let: "Packages still to let",
  replacement_labour: "Replacement labour",
  sub_claims: "Subcontractor claims",
  variations_submitted: "Variations submitted",
  variations_outstanding: "Variations outstanding",
  notices_eots: "Notices and extensions of time",
  on_program: "On program?",
  critical_path: "Critical path",
  forecast_reflects_pc: "Does the forecast reflect the completion date?",
  extended_prelims: "Extended preliminaries",
  overtime: "Overtime",
  delay_recovery: "Delay recovery",
  focus: "Focus for next month",
};

/** The answers shown above the groups table. */
const LEAD_ANSWERS = ["summary", "drivers", "heading", "changes"];
/** Sentences are hard to read across a 1,400 px card. */
const PROSE_WIDTH = 920;

export type AnalysisCheckData = AnalysisCheck & { groups: Array<{ group: string; codes: number; over_under: number; movement: number | null }> };

/** The saved analysis: each group with what it adds up to and why, the reasons by code, and the section answers. */
export function AnalysisBody({ analysis, check }: { analysis: unknown; check: AnalysisCheckData | null }) {
  const a = obj(analysis);
  const groups = Array.isArray(a.groups) ? (a.groups as unknown[]).map((g) => obj(g)) : [];
  const reasons = Object.entries(obj(a.reasons)).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim());
  const answers = obj(a.answers);
  const answered = Object.keys(ANSWER_LABELS).filter((k) => strArr(answers[k]).some((l) => l.trim()));
  const extra = Object.keys(answers).filter((k) => !(k in ANSWER_LABELS) && strArr(answers[k]).some((l) => l.trim()));
  const totals = new Map((check?.groups ?? []).map((g) => [g.group, g]));
  const hasMovement = (check?.groups ?? []).some((g) => g.movement !== null);
  // Read in the order of the report: where the job is at first, then the groups behind it, then the section answers.
  const lead = answered.filter((k) => LEAD_ANSWERS.includes(k));
  const rest = [...answered.filter((k) => !LEAD_ANSWERS.includes(k)), ...extra];
  const answerBlock = (k: string) => (
    <div key={k} style={{ maxWidth: PROSE_WIDTH }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--hp-text-primary)" }}>{ANSWER_LABELS[k] ?? k.replace(/_/g, " ")}</div>
      {strArr(answers[k]).map((l, i) =>
        l.startsWith("- ") ? (
          <div key={i} style={{ fontSize: 13, color: "var(--hp-text-primary)", lineHeight: 1.55, paddingLeft: 14, textIndent: -10 }}>
            • {l.slice(2)}
          </div>
        ) : (
          <p key={i} style={{ fontSize: 13, color: "var(--hp-text-primary)", lineHeight: 1.55, marginTop: 3 }}>
            {l}
          </p>
        ),
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      {!check && <Note tone="warn">This analysis was saved in an older shape, so its groups cannot be added up here. Save it again to check it against the stored cost codes.</Note>}
      {check && check.problems.length > 0 && <Note tone="bad">The saved analysis no longer matches the stored cost codes: {check.problems.join(" ")}</Note>}
      {check && check.stats.not_grouped.length > 0 && (
        <Note tone="warn">
          {check.stats.not_grouped.length} cost code{check.stats.not_grouped.length === 1 ? " is" : "s are"} in no group and show{check.stats.not_grouped.length === 1 ? "s" : ""} as &quot;Not grouped yet&quot; in the files: {check.stats.not_grouped.slice(0, 20).join(", ")}
          {check.stats.not_grouped.length > 20 ? ` and ${check.stats.not_grouped.length - 20} more` : ""}.
        </Note>
      )}
      {check && check.stats.reasons_missing.length > 0 && (
        <Note tone="warn">
          No reason is given for {check.stats.reasons_missing.length} of the codes the report lists (the 20 biggest overruns and every code that moved $1,000 or more): {check.stats.reasons_missing.slice(0, 20).join(", ")}
          {check.stats.reasons_missing.length > 20 ? ` and ${check.stats.reasons_missing.length - 20} more` : ""}.
        </Note>
      )}

      {lead.map(answerBlock)}

      {groups.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table className="w-full" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ backgroundColor: "var(--hp-warm-50)" }}>
                <th style={thStyle}>Group</th>
                <th style={{ ...thStyle, textAlign: "right" }}>Codes</th>
                <th style={{ ...thStyle, textAlign: "right" }}>Over / (under)</th>
                {hasMovement && <th style={{ ...thStyle, textAlign: "right" }}>Movement</th>}
                <th style={thStyle}>Why</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g, i) => {
                const t = totals.get(String(g.name));
                return (
                  <tr key={i} style={{ borderTop: "1px solid var(--hp-border)" }}>
                    <td style={{ ...tdStyle, fontWeight: 500, whiteSpace: "nowrap" }}>{String(g.name ?? "")}</td>
                    <td style={numStyle}>{t ? t.codes : strArr(g.codes).length}</td>
                    <td style={{ ...numStyle, color: toneColor(t?.over_under ?? null) }}>{t ? money(t.over_under) : "-"}</td>
                    {hasMovement && <td style={{ ...numStyle, color: toneColor(t?.movement ?? null) }}>{t && t.movement !== null ? signedMoney(t.movement) : "-"}</td>}
                    <td style={{ ...tdStyle, lineHeight: 1.5 }}>{String(g.reason ?? "")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Note>Totals are added up from the stored cost codes. A negative over / (under) is over budget.</Note>
        </div>
      )}

      {reasons.length > 0 && (
        <details>
          <summary style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-primary)", cursor: "pointer" }}>Reasons by cost code ({reasons.length})</summary>
          <table className="w-full" style={{ borderCollapse: "collapse", marginTop: 6 }}>
            <tbody>
              {reasons.map(([code, why]) => (
                <tr key={code} style={{ borderTop: "1px solid var(--hp-border)" }}>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap", fontWeight: 500, width: 110 }}>{code}</td>
                  <td style={{ ...tdStyle, lineHeight: 1.5 }}>{why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      {rest.map(answerBlock)}
      {!groups.length && !reasons.length && !answered.length && <Note>The saved analysis has no groups, reasons or answers.</Note>}
    </div>
  );
}

// ── Questions carried forward ────────────────────────────────────────────────

const KIND_ORDER = ["pm", "chase", "check", "text"];
const kindRank = (kind: string) => { const n = KIND_ORDER.indexOf(kind); return n < 0 ? KIND_ORDER.length : n; };
const KIND_LABELS: Record<string, string> = { pm: "Question", check: "Forecast check", chase: "Money to chase", text: "Report wording" };
const STATUS_TONE: Record<StoredItem["status"], "warn" | "good" | "neutral"> = { open: "warn", answered: "good", closed: "good", dropped: "neutral" };
const STATUS_LABEL: Record<StoredItem["status"], string> = { open: "Open", answered: "Answered", closed: "Closed", dropped: "Not needed" };

type Filter = "open" | "month" | "all";

/**
 * The project's questions: asked once, carried each month until answered. An
 * answer recorded here shows on the next To confirm sheet built.
 */
export function QuestionsBody({ projectId, month, items, canEdit, onChanged }: { projectId: number; month: string; items: StoredItem[]; canEdit: boolean; onChanged: (items: StoredItem[]) => void }) {
  const [filter, setFilter] = useState<Filter>("open");
  const [editing, setEditing] = useState<string | null>(null);
  const [status, setStatus] = useState<StoredItem["status"]>("answered");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shown = useMemo(
    () =>
      items
        .filter((i) => (filter === "all" ? true : filter === "month" ? raisedFor(i, month) : i.status === "open"))
        // The questions written for the PM first, then money to chase, the checks, and the report wording. The order within a kind is kept.
        .map((i, n) => ({ i, n }))
        .sort((x, y) => kindRank(x.i.kind) - kindRank(y.i.kind) || x.n - y.n)
        .map((x) => x.i),
    [items, filter, month],
  );
  const openCount = items.filter((i) => i.status === "open").length;
  const older = items.filter((i) => i.status === "open" && (i.first_month ?? month) < month).length;

  const start = (i: StoredItem) => {
    setEditing(i.ref);
    setStatus(i.status === "open" ? "answered" : i.status);
    setAnswer(i.answer ?? "");
    setError(null);
  };
  const save = async (ref: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await getJson<{ items: StoredItem[]; not_found: string[] }>("/api/cost-reports/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, answers: [{ ref, status, answer }] }),
      });
      if (res.not_found.length) setError("That question is no longer held. Reload the page.");
      else setEditing(null);
      onChanged(res.items);
    } catch (e) {
      setError(errorOf(e));
    } finally {
      setBusy(false);
    }
  };

  if (!items.length) {
    return <Note>No questions are recorded for this project yet. They are recorded when the report&apos;s files are built: the forecast checks, the money to chase and the questions in the analysis, each carried to next month until it is answered.</Note>;
  }
  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 8 }}>
        {([["open", `Open (${openCount})`], ["month", `Raised in ${monthLabel(month, true)}`], ["all", `All (${items.length})`]] as Array<[Filter, string]>).map(([k, text]) => (
          <button key={k} type="button" onClick={() => setFilter(k)} style={{ ...buttonStyle, ...(filter === k ? { backgroundColor: "var(--hp-warm-100)", fontWeight: 600 } : {}) }}>
            {text}
          </button>
        ))}
        {older > 0 && <span style={{ fontSize: 12, color: "var(--hp-significant)" }}>{older} open from an earlier month</span>}
      </div>
      {!shown.length ? (
        <Note>None.</Note>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="w-full" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ backgroundColor: "var(--hp-warm-50)" }}>
                <th style={thStyle}>Kind</th>
                <th style={thStyle}>Question</th>
                <th style={{ ...thStyle, textAlign: "right" }}>Amount</th>
                <th style={thStyle}>First raised</th>
                <th style={thStyle}>Last raised</th>
                <th style={thStyle}>Status</th>
                <th style={thStyle}>Answer</th>
                {canEdit && <th style={thStyle} />}
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <Fragment key={i.ref}>
                  <tr style={{ borderTop: "1px solid var(--hp-border)" }}>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{KIND_LABELS[i.kind] ?? i.kind}</td>
                    <td style={{ ...tdStyle, lineHeight: 1.5, minWidth: 320 }}>
                      {i.question}
                      <div style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>{i.ref}</div>
                    </td>
                    <td style={numStyle}>{i.amount === null ? "-" : money(i.amount, false)}</td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{i.first_month ? monthLabel(i.first_month, true) : "-"}</td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap", color: i.last_month && i.last_month < month ? "var(--hp-text-muted)" : undefined }} title={i.last_month && i.last_month < month ? "This month's report did not raise it again" : undefined}>
                      {i.last_month ? monthLabel(i.last_month, true) : "-"}
                    </td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                      <Pill tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Pill>
                    </td>
                    <td style={{ ...tdStyle, lineHeight: 1.5, minWidth: 200 }}>
                      {i.answer ?? ""}
                      {i.answer && i.answered_by && <div style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>{i.answered_by}, {dateTimeLabel(i.updated_at)}</div>}
                    </td>
                    {canEdit && (
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                        {editing !== i.ref && (
                          <button type="button" onClick={() => start(i)} style={buttonStyle}>
                            {i.status === "open" ? "Answer" : "Change"}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                  {editing === i.ref && (
                    <tr>
                      <td colSpan={canEdit ? 8 : 7} style={{ ...tdStyle, backgroundColor: "var(--hp-warm-50)" }}>
                        <div className="flex flex-col gap-2" style={{ maxWidth: 760 }}>
                          <div className="flex items-center gap-2">
                            <label htmlFor={`status-${i.ref}`} style={{ fontSize: 12, color: "var(--hp-text-secondary)" }}>
                              Mark as
                            </label>
                            <select id={`status-${i.ref}`} value={status} onChange={(e) => setStatus(e.target.value as StoredItem["status"])} style={{ ...buttonStyle, cursor: "default" }}>
                              <option value="answered">Answered</option>
                              <option value="closed">Closed (dealt with)</option>
                              <option value="dropped">Not needed</option>
                              <option value="open">Open again</option>
                            </select>
                          </div>
                          {status !== "open" && (
                            <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={2} maxLength={2000} placeholder="What was said or done, and by whom" aria-label="Answer" style={inputStyle} />
                          )}
                          {error && <Note tone="bad">{error}</Note>}
                          <div className="flex items-center gap-2">
                            <button type="button" onClick={() => save(i.ref)} disabled={busy || (status !== "open" && !answer.trim())} style={{ ...primaryButtonStyle, opacity: busy || (status !== "open" && !answer.trim()) ? 0.6 : 1 }}>
                              {busy ? "Saving..." : "Save"}
                            </button>
                            <button type="button" onClick={() => setEditing(null)} disabled={busy} style={buttonStyle}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Note>An answer saved here shows on the To confirm sheet the next time the files are built, for this month or a later one. A question keeps its place until it is answered, even if a later report stops raising it.</Note>
    </div>
  );
}

// ── Ours against the CA's ────────────────────────────────────────────────────

const CAUSE_TONE: Record<Cause, "good" | "warn" | "bad" | "info" | "neutral"> = { match: "good", timing: "info", basis: "info", ca_error: "bad", our_error: "bad", missing_in_procore: "warn", unresolved: "warn" };
const SHORT_CAUSE: Record<Cause, string> = { match: "Match", timing: "Timing", basis: "Basis", ca_error: "CA error", our_error: "Our error", missing_in_procore: "Missing in Procore", unresolved: "Unresolved" };

interface CaPackResult {
  saved: boolean;
  file: { name: string; sheet: string; project_name: string | null; report_month_text: string | null; prepared_by: string | null; date_prepared: string | null; columns: { current: string | null } };
  warnings: string[];
  not_found: string[];
  rows: Array<{ figure: string; ours: number | null; theirs: number | null; difference: number | null; cause: string; percent: boolean; cell: string | null }>;
  matched: number;
  already_saved: number;
  would_add: number;
  changed_since_saved: Array<{ figure: string; saved: number | null; file: number | null }>;
  comparison?: StoredComparisonRow[];
}

/**
 * Reads the CA's Excel status report: shows what it found beside our figures,
 * and saves the figures not yet compared. A cause is never guessed, and a row
 * already saved is never changed.
 */
export function CaPackReader({ reportId, onSaved }: { reportId: string; onSaved: (rows: StoredComparisonRow[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [found, setFound] = useState<CaPackResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (f: File, save: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.set("file", f);
      if (save) body.set("save", "1");
      const res = await getJson<CaPackResult>(`/api/cost-reports/${reportId}/ca-pack`, { method: "POST", body });
      if (save && res.comparison) {
        onSaved(res.comparison);
        setFound(null);
        setFile(null);
      } else setFound(res);
    } catch (e) {
      setError(errorOf(e));
      if (!save) setFound(null);
    } finally {
      setBusy(false);
    }
  };
  const show = (r: CaPackResult["rows"][number], v: number | null) => (v === null ? "Not known" : r.percent ? pct(v) : money(v));

  return (
    <div style={{ marginBottom: 10 }}>
      <input
        ref={input}
        type="file"
        accept=".xlsx"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = "";
          setFile(f);
          if (f) void send(f, false);
        }}
      />
      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" onClick={() => input.current?.click()} disabled={busy} style={buttonStyle}>
          {busy && !found ? "Reading..." : "Read the CA's Excel file..."}
        </button>
        <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>Their Monthly Project Status Report (.xlsx). The figures are read from it and set beside ours; the file is not kept.</span>
      </div>
      {error && <div style={{ marginTop: 6 }}><Note tone="bad">{error}</Note></div>}
      {found && file && (
        <div style={{ marginTop: 8, border: "1px solid var(--hp-border)", borderRadius: 8, padding: 10 }}>
          <div style={{ fontSize: 12, color: "var(--hp-text-secondary)", marginBottom: 6 }}>
            <strong style={{ color: "var(--hp-text-primary)" }}>{found.file.name}</strong>: {found.file.project_name ?? "no project name"}, report month {found.file.report_month_text ?? "not given"}
            {found.file.prepared_by ? `, prepared by ${found.file.prepared_by}` : ""}
            {found.file.date_prepared ? ` on ${found.file.date_prepared}` : ""}. {found.matched} of {found.rows.length} figures match ours.
          </div>
          {found.warnings.map((w) => (
            <div key={w} style={{ marginBottom: 4 }}><Note tone="warn">{w}</Note></div>
          ))}
          {found.not_found.length > 0 && <div style={{ marginBottom: 4 }}><Note>Not in this file: {found.not_found.join("; ")}.</Note></div>}
          {found.changed_since_saved.map((c) => (
            <div key={c.figure} style={{ marginBottom: 4 }}>
              <Note tone="warn">
                {c.figure}: the saved comparison has the CA at {c.saved === null ? "not shown" : money(c.saved)}, and this file shows {c.file === null ? "nothing" : money(c.file)}. The saved row is left as it is.
              </Note>
            </div>
          ))}
          <div style={{ overflowX: "auto" }}>
            <table className="w-full" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ backgroundColor: "var(--hp-warm-50)" }}>
                  <th style={thStyle}>Figure</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Ours (Holdpoint)</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Theirs (CA)</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Ours less theirs</th>
                  <th style={thStyle}>Their cell</th>
                  <th style={thStyle}></th>
                </tr>
              </thead>
              <tbody>
                {found.rows.map((r) => (
                  <tr key={r.figure} style={{ borderTop: "1px solid var(--hp-border)" }}>
                    <td style={{ ...tdStyle, fontWeight: 500 }}>{r.figure}</td>
                    <td style={numStyle}>{show(r, r.ours)}</td>
                    <td style={numStyle}>{show(r, r.theirs)}</td>
                    <td style={{ ...numStyle, color: r.cause === "match" ? "var(--hp-text-muted)" : undefined }}>{r.difference === null ? "-" : r.percent ? `${r.difference > 0 ? "+" : ""}${r.difference.toFixed(2)} pts` : signedMoney(r.difference)}</td>
                    <td style={{ ...tdStyle, color: "var(--hp-text-muted)" }}>{r.cell ?? ""}</td>
                    <td style={tdStyle}><Pill tone={r.cause === "match" ? "good" : "warn"}>{r.cause === "match" ? "Match" : "Differs"}</Pill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 8 }}>
            <button type="button" onClick={() => void send(file, true)} disabled={busy || found.would_add === 0} style={found.would_add === 0 ? buttonStyle : primaryButtonStyle}>
              {busy ? "Saving..." : found.would_add === 0 ? "Nothing new to save" : `Save ${found.would_add} figure${found.would_add === 1 ? "" : "s"}`}
            </button>
            <button type="button" onClick={() => { setFound(null); setFile(null); }} disabled={busy} style={buttonStyle}>Cancel</button>
            <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>
              {found.already_saved > 0 ? `${found.already_saved} figures are already saved for this report and stay as they are. ` : ""}A figure that differs is saved as unresolved: the cause is for a person (or Claude) to give, with the evidence.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Our stored figures beside the contract administrator's report, each difference with its cause. */
export function ComparisonBody({ rows }: { rows: StoredComparisonRow[] }) {
  if (!rows.length) {
    return <Note>Not compared with the CA&apos;s report yet. Read their Excel file above, or ask Claude to compare this month with the CA&apos;s pack in SharePoint: each figure is set beside theirs here, with the cause of any difference.</Note>;
  }
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.cause, (counts.get(r.cause) ?? 0) + 1);
  const files = [...new Set(rows.map((r) => r.source_file).filter((f): f is string => !!f))];
  const isPct = (figure: string) => /%\)?\s*$/.test(figure);
  const show = (figure: string, v: number | null) => (v === null ? "Not known" : isPct(figure) ? pct(v) : money(v));
  const unresolved = rows.filter((r) => r.cause === "unresolved").length;
  return (
    <div>
      <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 8 }}>
        {(Object.keys(SHORT_CAUSE) as Cause[])
          .filter((c) => counts.get(c))
          .map((c) => (
            <Pill key={c} tone={CAUSE_TONE[c]} title={CAUSE_LABELS[c]}>
              {SHORT_CAUSE[c]}: {counts.get(c)}
            </Pill>
          ))}
        <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>
          {rows.length} figures compared{rows[0].created_at ? `, saved ${dateTimeLabel(rows[0].created_at)}` : ""}
          {rows[0].created_by ? ` by ${rows[0].created_by}` : ""}
        </span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ backgroundColor: "var(--hp-warm-50)" }}>
              <th style={thStyle}>Figure</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Ours (Holdpoint)</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Theirs (CA)</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Ours less theirs</th>
              <th style={thStyle}>Cause</th>
              <th style={thStyle}>Evidence</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const cause = (r.cause in SHORT_CAUSE ? r.cause : "unresolved") as Cause;
              return (
                <tr key={r.seq} style={{ borderTop: "1px solid var(--hp-border)" }}>
                  <td style={{ ...tdStyle, fontWeight: 500 }}>{r.figure}</td>
                  <td style={{ ...numStyle, color: r.ours === null ? "var(--hp-text-muted)" : undefined }}>{show(r.figure, r.ours)}</td>
                  <td style={{ ...numStyle, color: r.theirs === null ? "var(--hp-text-muted)" : undefined }}>{r.theirs === null ? "Not shown" : show(r.figure, r.theirs)}</td>
                  <td style={{ ...numStyle, color: cause === "match" ? "var(--hp-text-muted)" : undefined }}>{r.difference === null ? "-" : isPct(r.figure) ? `${r.difference > 0 ? "+" : ""}${r.difference.toFixed(2)} pts` : signedMoney(r.difference)}</td>
                  <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                    <Pill tone={CAUSE_TONE[cause]} title={CAUSE_LABELS[cause]}>
                      {SHORT_CAUSE[cause]}
                    </Pill>
                  </td>
                  <td style={{ ...tdStyle, lineHeight: 1.5, minWidth: 280 }}>{r.explanation ?? ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {unresolved > 0 && <Note tone="warn">{unresolved} difference{unresolved === 1 ? " has" : "s have"} no cause yet.</Note>}
      <Note>
        Our figure is read from this stored report, never typed in{rows.some((r) => isTypedIn(r.figure)) ? ", except the rows marked as typed in: Holdpoint does not store those, so their evidence says where the figure came from" : ""}. Timing = the two were read on different dates. Basis = both right, measured differently. An error on either side is only recorded with evidence.
        {files.length ? ` CA file${files.length === 1 ? "" : "s"}: ${files.join("; ")}.` : ""}
      </Note>
    </div>
  );
}
