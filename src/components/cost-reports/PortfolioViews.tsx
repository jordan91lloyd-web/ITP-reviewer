"use client";

// ─── Cost Reports tab: the pages that look across jobs ───────────────────────
//   MonthlyView   — every job by month: invoiced to clients, claimed against
//                   us by subcontractors, direct costs
//   ScorecardView — how often our figures matched the CAs', and why not
//   MonthEndView  — check each job is ready, then capture the month, one job
//                   after another from the browser
// The first two read Holdpoint only. Month end is the one page that asks the
// server to read Procore (read only), through /api/cost-reports/capture.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, HelpCircle, Info, Loader2 } from "lucide-react";
import type { ReportHeader } from "@/lib/cost-report-store/store";
import { pickForMonth, type MonthlyActivity, type MonthlyMetric, type Scorecard } from "@/lib/cost-report-store/portfolio";
import type { Readiness } from "@/lib/cost-report-store/readiness";
import { CAUSE_LABELS, type Cause } from "@/lib/cost-report-store/ca-comparison";
import { ApiError, ErrorBox, Loading, Note, StatusPill, buttonStyle, cardStyle, dayLabel, getJson, money, monthLabel, numStyle, pct, primaryButtonStyle, signedMoney, tdStyle, thStyle } from "./parts";

function useLoad<T>(url: string): { data: T | null; error: { message: string; hint: string | null } | null; retry: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{ message: string; hint: string | null } | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    getJson<T>(url).then(
      (d) => { if (!cancelled) setData(d); },
      (e) => { if (!cancelled) setError({ message: e instanceof Error ? e.message : "Could not read this page.", hint: e instanceof ApiError ? e.hint : null }); },
    );
    return () => { cancelled = true; };
  }, [url, n]);
  return { data, error, retry: () => setN((x) => x + 1) };
}

const sticky = { position: "sticky" as const, left: 0, backgroundColor: "var(--hp-surface)" };

// ─── Every job by month ──────────────────────────────────────────────────────

const METRICS: Array<[MonthlyMetric, string, string]> = [
  ["invoiced", "Invoiced to clients", "Client claims by the month their period ends, up to the latest claim that is approved or submitted on each head contract. Draft claims after it are not counted."],
  ["sub_claims", "Claimed against us", "Subcontractor invoices that are approved, by the month their period ends."],
  ["direct_costs", "Direct costs", "Supplier invoices and other direct costs that are not drafts, by their date."],
];

export function MonthlyView() {
  const { data, error, retry } = useLoad<MonthlyActivity>("/api/cost-reports/monthly");
  const [metric, setMetric] = useState<MonthlyMetric>("invoiced");
  const [span, setSpan] = useState(12);
  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={retry} />;
  if (!data) return <Loading what="every job's claims and invoices" />;

  const months = data.months.slice(-span).reverse();
  const meta = METRICS.find((m) => m[0] === metric)!;
  const pendingOf = (p: MonthlyActivity["projects"][number]) => (metric === "invoiced" ? p.draft_claims : metric === "sub_claims" ? p.pending_invoices : p.draft_direct_costs);
  const pendingLabel = metric === "invoiced" ? "Draft claims" : metric === "sub_claims" ? "Not yet approved" : "In draft";
  const notKnown = data.not_known[metric];
  const pendingTotal = data.projects.reduce((s, p) => s + (pendingOf(p) ?? 0), 0);
  const undated = data.projects.reduce((s, p) => s + p.undated, 0);
  const earlierDrafts = data.projects.reduce((s, p) => s + p.earlier_drafts_counted, 0);
  const leftOut = data.projects.reduce((s, p) => s + p.contracts_left_out, 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1" role="group" aria-label="What to show">
          {METRICS.map(([key, label]) => (
            <button key={key} type="button" onClick={() => setMetric(key)} aria-pressed={metric === key} style={metric === key ? primaryButtonStyle : buttonStyle}>
              {label}
            </button>
          ))}
        </div>
        <select value={span} onChange={(e) => setSpan(Number(e.target.value))} style={{ ...buttonStyle, cursor: "default", marginLeft: "auto" }} aria-label="How many months">
          <option value={6}>Last 6 months</option>
          <option value={12}>Last 12 months</option>
          <option value={24}>Last 24 months</option>
          <option value={1000}>Every month</option>
        </select>
        <a href={`/api/cost-reports/monthly?format=pdf&metric=${metric}&months=${Math.min(span, 12)}`} target="_blank" rel="noreferrer" style={{ ...buttonStyle, textDecoration: "none" }} title="One landscape page: this table for the last 12 months (or 6), with a total for the period">
          PDF
        </a>
      </div>
      <Note>
        {meta[2]} Each job&apos;s figures are from its most recent capture, which holds every claim and invoice the job has had, so a month can be shown even where no report was captured for it. Ex GST.
      </Note>
      <div style={{ ...cardStyle, overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead>
            <tr>
              <th style={{ ...thStyle, ...sticky, backgroundColor: undefined, minWidth: 260, zIndex: 1 }}>Project</th>
              {months.map((m) => (
                <th key={m} style={{ ...thStyle, textAlign: "right" }}>{monthLabel(m, true)}</th>
              ))}
              <th style={{ ...thStyle, textAlign: "right" }} title="Not counted in the months">{pendingLabel}</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ backgroundColor: "var(--hp-bg)" }}>
              <td style={{ ...tdStyle, fontWeight: 600, ...sticky, backgroundColor: "var(--hp-bg)" }}>All jobs</td>
              {months.map((m) => (
                <td key={m} style={{ ...numStyle, fontWeight: 600 }}>{money(data.totals[metric][m] ?? 0, false)}</td>
              ))}
              <td style={{ ...numStyle, fontWeight: 600, color: "var(--hp-text-secondary)" }}>{money(pendingTotal, false)}</td>
            </tr>
            {data.projects.map((p) => {
              const by = p[metric];
              const pending = pendingOf(p);
              return (
                <tr key={p.project_id} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                  <td style={{ ...tdStyle, ...sticky }}>
                    {p.project_name}
                    <div style={{ fontSize: 10, color: "var(--hp-text-muted)" }}>as Procore held it on {dayLabel(p.as_at)}</div>
                  </td>
                  {months.map((m) => {
                    const v = by === null ? null : (by[m] ?? 0);
                    return (
                      <td key={m} style={{ ...numStyle, color: v === 0 ? "var(--hp-text-muted)" : v !== null && v < 0 ? "var(--hp-critical)" : undefined }}>
                        {v === null ? "Not known" : v === 0 ? "-" : money(v, false)}
                      </td>
                    );
                  })}
                  <td style={{ ...numStyle, color: "var(--hp-text-secondary)" }}>{pending === null ? "Not known" : pending === 0 ? "-" : money(pending, false)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {notKnown.length > 0 && <Note tone="bad">Not read in full at capture, so shown as not known and left out of the totals: {notKnown.join(", ")}.</Note>}
      {metric === "invoiced" && earlierDrafts > 0 && (
        <Note>
          {earlierDrafts} earlier claim{earlierDrafts === 1 ? " is" : "s are"} still marked draft in Procore but counted here, because a later claim was approved on top of {earlierDrafts === 1 ? "it" : "them"} and each contract&apos;s claims add up to its approved total to date.
          {leftOut > 0 ? ` ${leftOut} head contract${leftOut === 1 ? "" : "s"} with no approved or submitted claim (old copies and their offsets) ${leftOut === 1 ? "is" : "are"} left out.` : ""}
        </Note>
      )}
      {undated > 0 && <Note tone="warn">{undated} record{undated === 1 ? " has" : "s have"} no date in Procore to place {undated === 1 ? "it" : "them"} in a month, and {undated === 1 ? "is" : "are"} left out.</Note>}
      <Note>
        Showing {months.length} of {data.months.length} months. The last column is money not counted in any month yet: draft client claims, subcontractor invoices not yet approved, or direct costs still in draft.
      </Note>
    </div>
  );
}

// ─── Ours against the CAs' ───────────────────────────────────────────────────

const causeLabel = (c: string) => CAUSE_LABELS[c as Cause] ?? c.replace(/_/g, " ");

export function ScorecardView({ onOpen }: { onOpen: (reportId: string) => void }) {
  const { data, error, retry } = useLoad<Scorecard & { months_stored: number }>("/api/cost-reports/scorecard");
  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={retry} />;
  if (!data) return <Loading what="the comparisons with the CAs' reports" />;
  if (!data.rows.length) {
    return (
      <div style={{ ...cardStyle, padding: 20 }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>No month has been set against a CA&apos;s report yet</div>
        <Note>Give Claude the CA&apos;s pack for a month and ask it to compare it with the stored report. Each figure is then recorded here as a match or with the cause of the difference.</Note>
      </div>
    );
  }
  const o = data.overall;
  const causes = Object.keys(o.by_cause).filter((c) => c !== "match").sort((a, b) => o.by_cause[b] - o.by_cause[a]);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        {[
          ["Figures that matched", o.match_pct === null ? "Not known" : pct(o.match_pct), `${o.matched} of ${o.figures} figures`],
          ["Months compared", String(o.reports), `of ${data.months_stored} job-months stored`],
          ["Our errors", String(o.by_cause.our_error ?? 0), "Figures where Holdpoint was wrong"],
          ["CA errors", String(o.by_cause.ca_error ?? 0), "Figures where the CA's report was wrong"],
        ].map(([label, value, sub]) => (
          <div key={label} style={{ ...cardStyle, padding: "10px 14px" }}>
            <div style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>{label}</div>
            <div style={{ fontSize: 20, fontWeight: 600, color: "var(--hp-text-primary)", fontVariantNumeric: "tabular-nums" }}>{value}</div>
            <div style={{ fontSize: 11, color: "var(--hp-text-secondary)" }}>{sub}</div>
          </div>
        ))}
      </div>
      <div style={{ ...cardStyle, overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead>
            <tr>
              <th style={thStyle}>Project</th>
              <th style={thStyle}>Month</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Matched</th>
              {causes.map((c) => (
                <th key={c} style={{ ...thStyle, textAlign: "right" }}>{causeLabel(c)}</th>
              ))}
              <th style={thStyle}>Largest difference</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.report_id} onClick={() => onOpen(r.report_id)} style={{ borderTop: "1px solid var(--hp-border-light)", cursor: "pointer" }} title="Open this report">
                <td style={tdStyle}>{r.project_name}</td>
                <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>
                  {monthLabel(r.month)} <span style={{ color: "var(--hp-text-muted)" }}>v{r.version}</span> <StatusPill status={r.status} />
                </td>
                <td style={numStyle}>
                  {r.matched} of {r.figures} <span style={{ color: "var(--hp-text-muted)" }}>({pct(r.match_pct)})</span>
                </td>
                {causes.map((c) => (
                  <td key={c} style={{ ...numStyle, color: r.by_cause[c] ? (c === "our_error" || c === "unresolved" ? "var(--hp-critical)" : undefined) : "var(--hp-text-muted)" }}>{r.by_cause[c] ?? "-"}</td>
                ))}
                <td style={tdStyle}>
                  {r.largest ? (
                    <>
                      {signedMoney(r.largest.difference, false)} <span style={{ color: "var(--hp-text-secondary)" }}>{r.largest.figure} ({causeLabel(r.largest.cause).toLowerCase()})</span>
                    </>
                  ) : (
                    <span style={{ color: "var(--hp-text-muted)" }}>None</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Note>
        One row for each month that has been set against the CA&apos;s report (the newest version compared). A difference is ours less theirs. &ldquo;Timing&rdquo; and &ldquo;basis&rdquo; mean both reports can be right; &ldquo;our error&rdquo; and &ldquo;unresolved&rdquo; are the ones that count against trusting Holdpoint&apos;s figures.
      </Note>
    </div>
  );
}

// ─── Month end ───────────────────────────────────────────────────────────────

interface CaptureResult {
  saved: boolean;
  report_id: string | null;
  version: number | null;
  budget_figures_from: string;
  compared_to: string | null;
  complete: boolean;
  problems: string[];
  profit_approved: number | null;
  margin_approved_pct: number | null;
  readiness: Readiness;
}
type JobState = { phase: "idle" } | { phase: "working"; doing: "check" | "capture" } | { phase: "done"; result: CaptureResult } | { phase: "failed"; message: string; hint: string | null };

const sydneyMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
const earlier = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

export function MonthEndView({ reports, canEdit, onOpen, onCaptured }: { reports: ReportHeader[]; canEdit: boolean; onOpen: (reportId: string) => void; onCaptured: () => void }) {
  const thisMonth = sydneyMonth();
  const monthChoices = useMemo(() => [thisMonth, earlier(thisMonth), earlier(earlier(thisMonth))], [thisMonth]);
  const [month, setMonth] = useState(monthChoices[1]);
  const [jobs, setJobs] = useState<Record<number, JobState>>({});
  const [open, setOpen] = useState<number | null>(null);
  const [running, setRunning] = useState<null | "check" | "capture">(null);
  const stop = useRef(false);

  const projects = useMemo(() => {
    const by = new Map<number, { id: number; name: string; versions: ReportHeader[] }>();
    for (const r of reports) {
      if (!by.has(r.project_id)) by.set(r.project_id, { id: r.project_id, name: r.project_name ?? `Project ${r.project_id}`, versions: [] });
      if (r.report_month === month) by.get(r.project_id)!.versions.push(r);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [reports, month]);

  useEffect(() => { setJobs({}); setOpen(null); }, [month]);

  const run = useCallback(
    async (projectId: number, doing: "check" | "capture") => {
      setJobs((j) => ({ ...j, [projectId]: { phase: "working", doing } }));
      try {
        const result = await getJson<CaptureResult>("/api/cost-reports/capture", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_id: projectId, report_month: month, dry_run: doing === "check" }),
        });
        setJobs((j) => ({ ...j, [projectId]: { phase: "done", result } }));
        if (result.saved) onCaptured();
      } catch (e) {
        setJobs((j) => ({ ...j, [projectId]: { phase: "failed", message: e instanceof Error ? e.message : "The request failed.", hint: e instanceof ApiError ? e.hint : null } }));
      }
    },
    [month, onCaptured],
  );

  // One job after another: Procore limits requests per hour, and a capture is 30 to 60 of them.
  const runAll = async (doing: "check" | "capture") => {
    stop.current = false;
    setRunning(doing);
    for (const p of projects) {
      if (stop.current) break;
      await run(p.id, doing);
    }
    setRunning(null);
  };

  const done = projects.map((p) => jobs[p.id]).filter((s): s is Extract<JobState, { phase: "done" }> => s?.phase === "done");
  const ready = done.filter((s) => s.result.readiness.ready).length;
  const busy = running !== null || Object.values(jobs).some((s) => s.phase === "working");

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <label style={{ fontSize: 12, color: "var(--hp-text-secondary)" }}>
          Month{" "}
          <select value={month} onChange={(e) => setMonth(e.target.value)} disabled={busy} style={{ ...buttonStyle, cursor: "default", marginLeft: 4 }}>
            {monthChoices.map((m) => (
              <option key={m} value={m}>{monthLabel(m)}</option>
            ))}
          </select>
        </label>
        <span style={{ fontSize: 12, color: "var(--hp-text-secondary)" }}>
          {done.length > 0 ? `${done.length} of ${projects.length} jobs read. ${ready} look${ready === 1 ? "s" : ""} reconciled.` : `${projects.length} jobs.`}
        </span>
        <div className="flex items-center gap-2" style={{ marginLeft: "auto" }}>
          {running ? (
            <button type="button" onClick={() => { stop.current = true; }} style={buttonStyle}>Stop after this job</button>
          ) : (
            <>
              <button type="button" disabled={!canEdit || busy} onClick={() => runAll("check")} style={{ ...buttonStyle, opacity: !canEdit || busy ? 0.5 : 1 }}>Check every job</button>
              <button
                type="button"
                disabled={!canEdit || busy}
                onClick={() => { if (window.confirm(`Capture ${monthLabel(month)} for all ${projects.length} jobs? Each is saved as a new draft version. Procore is only read. This takes a few minutes.`)) void runAll("capture"); }}
                style={{ ...primaryButtonStyle, opacity: !canEdit || busy ? 0.5 : 1 }}
              >
                Capture every job
              </button>
            </>
          )}
        </div>
      </div>
      <Note>
        &ldquo;Check&rdquo; reads the job from Procore now and says whether {monthLabel(month)} looks reconciled, without saving. &ldquo;Capture&rdquo; does the same read and saves it as a new draft version. Procore is only ever read. The written reasons for each cost code are still added by asking Claude; everything else on the report is ready as soon as the capture is saved.
        {!canEdit && " You need edit access to Cost Reports to run these."}
      </Note>
      <div style={{ ...cardStyle, overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          <thead>
            <tr>
              <th style={thStyle}>Project</th>
              <th style={thStyle}>Stored for {monthLabel(month, true)}</th>
              <th style={thStyle}>Ready for month end?</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Profit on approved figures</th>
              <th style={thStyle}></th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => {
              const s: JobState = jobs[p.id] ?? { phase: "idle" };
              const stored = p.versions.length ? pickForMonth(p.versions) : null;
              const isOpen = open === p.id && s.phase === "done";
              return (
                <FragmentRows key={p.id}>
                  <tr style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    <td style={{ ...tdStyle, fontWeight: 500 }}>{p.name}</td>
                    <td style={tdStyle}>
                      {stored ? (
                        <button type="button" onClick={() => onOpen(s.phase === "done" && s.result.report_id ? s.result.report_id : stored.id)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: 12, color: "var(--hp-text-primary)", textDecoration: "underline" }}>
                          v{s.phase === "done" && s.result.version ? s.result.version : stored.version}, {dayLabel(stored.captured_at)}
                        </button>
                      ) : s.phase === "done" && s.result.report_id ? (
                        <button type="button" onClick={() => onOpen(s.result.report_id!)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: 12, textDecoration: "underline" }}>v{s.result.version}, just now</button>
                      ) : (
                        <span style={{ color: "var(--hp-text-muted)" }}>Nothing yet</span>
                      )}
                    </td>
                    <td style={tdStyle}>
                      {s.phase === "idle" && <span style={{ color: "var(--hp-text-muted)" }}>Not checked</span>}
                      {s.phase === "working" && (
                        <span className="inline-flex items-center gap-1" style={{ color: "var(--hp-text-secondary)" }}>
                          <Loader2 className="h-3 w-3 animate-spin" /> {s.doing === "check" ? "Reading Procore..." : "Reading Procore and saving..."}
                        </span>
                      )}
                      {s.phase === "failed" && (
                        <span style={{ color: "var(--hp-critical)" }}>
                          {s.message}
                          {s.hint ? <span style={{ color: "var(--hp-text-secondary)" }}> {s.hint}</span> : null}
                        </span>
                      )}
                      {s.phase === "done" && (
                        <button type="button" onClick={() => setOpen(isOpen ? null : p.id)} className="inline-flex items-start gap-1 text-left" style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: 12, color: "var(--hp-text-primary)" }} aria-expanded={isOpen}>
                          {s.result.readiness.ready ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--hp-compliant)", marginTop: 1 }} /> : <AlertTriangle className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--hp-significant)", marginTop: 1 }} />}
                          <span>
                            {s.result.readiness.ready ? "Looks reconciled" : `${s.result.readiness.outstanding} outstanding`}
                            {s.result.saved ? <span style={{ color: "var(--hp-text-secondary)" }}> · saved as v{s.result.version}</span> : <span style={{ color: "var(--hp-text-secondary)" }}> · not saved</span>}
                            {!s.result.complete && <span style={{ color: "var(--hp-critical)" }}> · data check failed</span>}
                            <span style={{ color: "var(--hp-text-muted)" }}> · {isOpen ? "hide" : "show"}</span>
                          </span>
                        </button>
                      )}
                    </td>
                    <td style={numStyle}>
                      {s.phase === "done" ? (
                        <>
                          {money(s.result.profit_approved, false)} <span style={{ color: "var(--hp-text-muted)" }}>{pct(s.result.margin_approved_pct)}</span>
                        </>
                      ) : stored ? (
                        <span style={{ color: "var(--hp-text-secondary)" }}>{money(stored.profit_approved, false)}</span>
                      ) : (
                        ""
                      )}
                    </td>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap", textAlign: "right" }}>
                      <button type="button" disabled={!canEdit || busy} onClick={() => run(p.id, "check")} style={{ ...buttonStyle, padding: "3px 9px", opacity: !canEdit || busy ? 0.5 : 1 }}>Check</button>{" "}
                      <button type="button" disabled={!canEdit || busy} onClick={() => run(p.id, "capture")} style={{ ...buttonStyle, padding: "3px 9px", opacity: !canEdit || busy ? 0.5 : 1 }}>Capture</button>
                    </td>
                  </tr>
                  {isOpen && s.phase === "done" && (
                    <tr>
                      <td colSpan={5} style={{ padding: "4px 10px 12px 28px", backgroundColor: "var(--hp-bg)" }}>
                        <ReadinessList readiness={s.result.readiness} />
                        <div style={{ fontSize: 11, color: "var(--hp-text-muted)", marginTop: 4 }}>
                          Budget figures from the {s.result.budget_figures_from}. {s.result.compared_to ? `Compared with "${s.result.compared_to.trim()}".` : "No comparison snapshot."}
                        </div>
                      </td>
                    </tr>
                  )}
                </FragmentRows>
              );
            })}
          </tbody>
        </table>
      </div>
      <Note>Jobs listed are the ones with a report already stored. A new job is captured the first time by asking Claude, and appears here after that.</Note>
    </div>
  );
}

function FragmentRows({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

export function ReadinessList({ readiness }: { readiness: Readiness }) {
  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <tbody>
        {readiness.items.map((x) => (
          <tr key={x.key} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
            <td style={{ ...tdStyle, width: 26, paddingRight: 0 }}>
              {x.state === "ok" ? (
                <CheckCircle2 className="h-3.5 w-3.5" style={{ color: "var(--hp-compliant)", marginTop: 2 }} aria-label="Done" />
              ) : x.state === "todo" ? (
                <AlertTriangle className="h-3.5 w-3.5" style={{ color: "var(--hp-significant)", marginTop: 2 }} aria-label="Outstanding" />
              ) : x.state === "unknown" ? (
                <HelpCircle className="h-3.5 w-3.5" style={{ color: "var(--hp-text-muted)", marginTop: 2 }} aria-label="Not known" />
              ) : (
                <Info className="h-3.5 w-3.5" style={{ color: "var(--hp-text-muted)", marginTop: 2 }} aria-label="Note" />
              )}
            </td>
            <td style={{ ...tdStyle, fontWeight: 600, whiteSpace: "nowrap", width: 230 }}>{x.label}</td>
            <td style={{ ...tdStyle, lineHeight: 1.45, color: x.state === "ok" ? "var(--hp-text-secondary)" : "var(--hp-text-primary)" }}>
              {x.detail}
              {x.who && <span style={{ color: "var(--hp-text-muted)" }}> {x.who}.</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
