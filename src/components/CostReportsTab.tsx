"use client";

// ─── Cost Reports tab ─────────────────────────────────────────────────────────
// The monthly cost reports captured from Procore and kept in Holdpoint:
// projects down the side, months across the top. Open a month for the full
// report and its Excel and Word files, or set two months against each other.
// Reports are captured through Claude (capture_cost_report); this tab only
// reads what is stored.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Minus, RefreshCw } from "lucide-react";
import type { ReportHeader, ReportMarks } from "@/lib/cost-report-store/store";
import { COST_REPORTS_HASH, hashToView, viewToHash, type CostReportsView } from "@/lib/cost-report-store/store-rules";
import ReportView from "./cost-reports/ReportView";
import CompareView from "./cost-reports/CompareView";
import { MonthEndView, MonthlyView, ScorecardView } from "./cost-reports/PortfolioViews";
import { ApiError, ErrorBox, Loading, Note, StatusPill, buttonStyle, cardStyle, dayLabel, getJson, money, monthLabel, pct, signedMoney, thStyle, toneColor } from "./cost-reports/parts";

interface ListResponse {
  reports: ReportHeader[];
  /** What each report has, by report id. Null when it could not be read. */
  marks?: Record<string, ReportMarks> | null;
  can_edit: boolean;
  capped: boolean;
}

type View = CostReportsView;

const sameView = (x: View, y: View) => viewToHash(x) === viewToHash(y);
/** The address without its # part. */
const pageUrl = () => window.location.pathname + window.location.search;

/** The report that stands for a project's month: the final version if there is one, else the latest. */
function pickForMonth(versions: ReportHeader[]): ReportHeader {
  const sorted = [...versions].sort((x, y) => y.version - x.version);
  return sorted.find((r) => r.status === "final") ?? sorted[0];
}

const MAX_MONTHS = 12;

/** What a report can have beyond its figures, shown on its cell in the grid. */
const MARKS: Array<[keyof ReportMarks, string, string]> = [
  ["analysed", "Analysis", "The written analysis is saved"],
  ["files", "Files", "Excel and Word files are built"],
  ["compared", "CA", "Set against the CA's report"],
];

export default function CostReportsTab({ active = true }: { active?: boolean }) {
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<{ message: string; hint: string | null } | null>(null);
  // The page that is open is kept in the address (#cost-reports/report/<id>), so the browser's Back and Forward
  // step between the grid and a report, and a refresh or a saved link comes back to the same report.
  const [view, setViewState] = useState<View>(() => (typeof window === "undefined" ? null : hashToView(window.location.hash)) ?? { kind: "grid" });
  const viewRef = useRef(view);
  viewRef.current = view;
  const activeRef = useRef(active);
  activeRef.current = active;

  /** Opens a page of the tab and adds it to the browser's history. */
  const setView = useCallback((next: View) => {
    if (sameView(viewRef.current, next)) return;
    window.history.pushState(null, "", pageUrl() + viewToHash(next));
    setViewState(next);
  }, []);

  // Back and Forward: show what the address names. An address that is not this tab's is the dashboard's to handle.
  useEffect(() => {
    const follow = () => {
      const named = hashToView(window.location.hash);
      if (named) setViewState((prev) => (sameView(prev, named) ? prev : named));
      else if (activeRef.current) window.history.replaceState(null, "", pageUrl() + viewToHash(viewRef.current));
    };
    window.addEventListener("popstate", follow);
    window.addEventListener("hashchange", follow);
    return () => {
      window.removeEventListener("popstate", follow);
      window.removeEventListener("hashchange", follow);
    };
  }, []);

  // The address names this tab only while the tab is the one showing. Coming back to the tab through Back or
  // Forward, the address already names a page: it wins (the dashboard shows the tab before this tab has read it).
  useEffect(() => {
    const here = window.location.hash;
    if (active) {
      const named = hashToView(here);
      if (named) setViewState((prev) => (sameView(prev, named) ? prev : named));
      else window.history.replaceState(null, "", pageUrl() + viewToHash(viewRef.current));
    } else if (here === COST_REPORTS_HASH || here.startsWith(`${COST_REPORTS_HASH}/`)) {
      window.history.replaceState(null, "", pageUrl());
    }
  }, [active]);
  const [reload, setReload] = useState(0);
  const [basis, setBasis] = useState<"approved" | "pending">("approved");
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    getJson<ListResponse>("/api/cost-reports").then(
      (d) => { if (!cancelled) setData(d); },
      (e) => { if (!cancelled) setError({ message: e instanceof Error ? e.message : "Could not read the cost reports.", hint: e instanceof ApiError ? e.hint : null }); },
    );
    return () => { cancelled = true; };
  }, [reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);

  const marks = data?.marks ?? null;

  const grid = useMemo(() => {
    const reports = data?.reports ?? [];
    const months = [...new Set(reports.map((r) => r.report_month))].sort().reverse();
    const projects = new Map<number, { id: number; name: string; byMonth: Map<string, ReportHeader[]> }>();
    for (const r of reports) {
      let p = projects.get(r.project_id);
      if (!p) {
        p = { id: r.project_id, name: r.project_name ?? `Project ${r.project_id}`, byMonth: new Map() };
        projects.set(r.project_id, p);
      }
      p.byMonth.set(r.report_month, [...(p.byMonth.get(r.report_month) ?? []), r]);
    }
    return { months, projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) };
  }, [data]);

  if (view.kind === "report") {
    return (
      <ReportView
        key={view.id}
        reportId={view.id}
        allReports={data?.reports ?? []}
        canEdit={data?.can_edit ?? false}
        onBack={() => setView({ kind: "grid" })}
        onOpen={(id) => setView({ kind: "report", id })}
        onCompare={(a, b) => setView({ kind: "compare", a, b })}
      />
    );
  }
  if (view.kind === "compare") {
    return <CompareView key={`${view.a}:${view.b}`} a={view.a} b={view.b} onBack={() => setView({ kind: "grid" })} onOpen={(id) => setView({ kind: "report", id })} />;
  }

  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={refresh} />;
  if (!data) return <Loading what="the cost reports" />;

  const PAGES = [
    ["grid", "Reports"],
    ["monthly", "All jobs by month"],
    ["scorecard", "Against the CAs"],
    ["month-end", "Month end"],
  ] as const;
  const pageTabs = (
    <div role="tablist" aria-label="Cost Reports pages" className="flex items-center gap-1 flex-wrap">
      {PAGES.map(([kind, label]) => (
        <button key={kind} type="button" role="tab" aria-selected={view.kind === kind} onClick={() => setView({ kind })} style={{ ...buttonStyle, border: "none", backgroundColor: view.kind === kind ? "var(--hp-warm-100)" : "transparent", color: view.kind === kind ? "var(--hp-warm-900)" : "var(--hp-text-secondary)", fontWeight: view.kind === kind ? 600 : 400 }}>
          {label}
        </button>
      ))}
    </div>
  );
  if (view.kind === "monthly" || view.kind === "scorecard" || view.kind === "month-end") {
    const intro =
      view.kind === "monthly"
        ? "Work invoiced to clients and claimed against us, job by job, month by month."
        : view.kind === "scorecard"
          ? "How Holdpoint's figures have stood up against the contract administrators' reports."
          : "Check each job is reconciled in Procore, then capture the month.";
    return (
      <div className="flex-1 overflow-y-auto" style={{ padding: "20px 24px" }}>
        <div className="mx-auto flex flex-col gap-4" style={{ maxWidth: 1400 }}>
          <div>
            <h1 style={{ fontSize: 20, fontWeight: 600, color: "var(--hp-warm-900)" }}>Cost Reports</h1>
            <p style={{ fontSize: 13, color: "var(--hp-text-secondary)", marginTop: 4 }}>{intro}</p>
          </div>
          {pageTabs}
          {view.kind === "monthly" && <MonthlyView />}
          {view.kind === "scorecard" && <ScorecardView onOpen={(id) => setView({ kind: "report", id })} />}
          {view.kind === "month-end" && <MonthEndView reports={data.reports} canEdit={data.can_edit} onOpen={(id) => setView({ kind: "report", id })} onCaptured={refresh} />}
        </div>
      </div>
    );
  }

  const months = grid.months.slice(0, MAX_MONTHS);
  const profitOf = (r: ReportHeader) => (basis === "approved" ? r.profit_approved : r.profit_incl_pending);
  const marginOf = (r: ReportHeader) => (basis === "approved" ? r.margin_approved_pct : r.margin_incl_pending_pct);
  const pickedReports = picked.map((id) => data.reports.find((r) => r.id === id)).filter((r): r is ReportHeader => !!r);
  const canCompare = pickedReports.length === 2 && pickedReports[0].project_id === pickedReports[1].project_id;
  const togglePick = (id: string) => setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-1), id]));

  return (
    <div className="flex-1 overflow-y-auto" style={{ padding: "20px 24px" }}>
      <div className="mx-auto flex flex-col gap-4" style={{ maxWidth: 1400 }}>
        <div className="flex items-start gap-3 flex-wrap">
          <div className="flex-1" style={{ minWidth: 280 }}>
            <h1 style={{ fontSize: 20, fontWeight: 600, color: "var(--hp-warm-900)" }}>Cost Reports</h1>
            <p style={{ fontSize: 13, color: "var(--hp-text-secondary)", marginTop: 4, lineHeight: 1.5 }}>
              Monthly cost reports captured from Procore and kept in Holdpoint, separate from the CA&apos;s report. Click a month to open it. Tick two months of one
              project to set them side by side. All figures ex GST.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1" role="group" aria-label="Profit basis">
              {(["approved", "pending"] as const).map((b) => (
                <button key={b} type="button" onClick={() => setBasis(b)} aria-pressed={basis === b} style={{ ...buttonStyle, border: "none", backgroundColor: basis === b ? "var(--hp-warm-100)" : "transparent", color: basis === b ? "var(--hp-warm-800)" : "var(--hp-text-secondary)", fontWeight: basis === b ? 500 : 400 }}>
                  {b === "approved" ? "Approved figures" : "Incl. pending variations"}
                </button>
              ))}
            </div>
            <button type="button" onClick={refresh} className="inline-flex items-center gap-1" style={buttonStyle}>
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
        </div>

        {pageTabs}

        {picked.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap" style={{ ...cardStyle, padding: "8px 12px" }}>
            <span style={{ fontSize: 12, color: "var(--hp-text-secondary)" }}>
              Picked: {pickedReports.map((r) => `${r.project_name ?? r.project_id} ${monthLabel(r.report_month)} v${r.version}`).join("  and  ")}
            </span>
            {pickedReports.length === 2 && !canCompare && <span style={{ fontSize: 12, color: "var(--hp-critical)" }}>Pick two months of the same project.</span>}
            <button type="button" disabled={!canCompare} onClick={() => canCompare && setView({ kind: "compare", a: picked[0], b: picked[1] })} style={{ ...buttonStyle, marginLeft: "auto", opacity: canCompare ? 1 : 0.5, cursor: canCompare ? "pointer" : "default" }}>
              Compare
            </button>
            <button type="button" onClick={() => setPicked([])} style={buttonStyle}>Clear</button>
          </div>
        )}

        {grid.projects.length === 0 ? (
          <div style={{ ...cardStyle, padding: 20 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)" }}>No cost reports are stored yet</div>
            <Note>
              A report is captured through Claude with the HoldPoint connector. Ask it, for example: &ldquo;Capture the December cost report for Blair St&rdquo;. Claude shows what it will
              save and asks before saving. Nothing in Procore is changed.
            </Note>
          </div>
        ) : (
          <div style={{ ...cardStyle, overflowX: "auto" }}>
            <table style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, position: "sticky", left: 0, minWidth: 280, zIndex: 1 }}>Project</th>
                  {months.map((m) => (
                    <th key={m} style={{ ...thStyle, textAlign: "right", width: 236, minWidth: 236 }}>{monthLabel(m)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.projects.map((p) => (
                  <tr key={p.id} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    <td style={{ padding: "12px 12px", fontSize: 13, fontWeight: 500, color: "var(--hp-text-primary)", position: "sticky", left: 0, backgroundColor: "var(--hp-surface)", verticalAlign: "top" }}>
                      {p.name}
                      <div style={{ fontSize: 11, fontWeight: 400, color: "var(--hp-text-muted)" }}>
                        {p.byMonth.size} month{p.byMonth.size === 1 ? "" : "s"} stored
                      </div>
                    </td>
                    {months.map((m) => {
                      const versions = p.byMonth.get(m);
                      if (!versions) {
                        return <td key={m} style={{ padding: "10px 12px", textAlign: "right", fontSize: 12, color: "var(--hp-text-muted)", verticalAlign: "top" }}>-</td>;
                      }
                      const r = pickForMonth(versions);
                      // Movement against the month stored before this one, whichever it is.
                      const earlier = [...p.byMonth.keys()].filter((k) => k < m).sort().pop();
                      const before = earlier ? pickForMonth(p.byMonth.get(earlier)!) : null;
                      const now = profitOf(r);
                      const was = before ? profitOf(before) : null;
                      const move = now !== null && was !== null ? Math.round((now - was) * 100) / 100 : null;
                      const isPicked = picked.includes(r.id);
                      const source = r.source === "snapshot" ? `Budget figures from the Procore budget snapshot "${(r.as_of_snapshot_name ?? "").trim()}"` : "Budget figures live from Procore on the day of capture";
                      return (
                        <td key={m} style={{ padding: "5px 6px", verticalAlign: "top" }}>
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => setView({ kind: "report", id: r.id })}
                            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setView({ kind: "report", id: r.id }); } }}
                            title={`Open ${p.name}, ${monthLabel(m)}`}
                            style={{ borderRadius: 8, padding: "7px 10px", textAlign: "right", cursor: "pointer", border: `1px solid ${isPicked ? "var(--hp-warm-800)" : "var(--hp-border-light)"}`, backgroundColor: isPicked ? "var(--hp-warm-100)" : "var(--hp-bg)" }}
                          >
                            <div className="flex items-baseline justify-end gap-2">
                              <span style={{ fontSize: 15, fontWeight: 600, color: toneColor(now), fontVariantNumeric: "tabular-nums" }}>{money(now, false)}</span>
                              <span style={{ fontSize: 12, color: "var(--hp-text-secondary)", fontVariantNumeric: "tabular-nums" }} title="Margin on the contract sum">{pct(marginOf(r))}</span>
                            </div>
                            <div style={{ fontSize: 11, color: move === null ? "var(--hp-text-muted)" : toneColor(move) }}>
                              {move === null ? (before ? "Movement not known" : "First month stored") : `${signedMoney(move, false)} since ${monthLabel(before!.report_month, true)}`}
                            </div>
                            <div className="flex items-center justify-end gap-1" style={{ marginTop: 4, minWidth: 0 }} title={`Version ${r.version}. ${source}, captured ${dayLabel(r.captured_at)}`}>
                              {!r.complete && (
                                <span title="This capture did not pass its data check" className="inline-flex items-center gap-1 shrink-0" style={{ fontSize: 11, color: "var(--hp-critical)" }}>
                                  <AlertTriangle className="h-3 w-3" /> Incomplete
                                </span>
                              )}
                              <span className="shrink-0"><StatusPill status={r.status} /></span>
                              <span style={{ fontSize: 10, color: "var(--hp-text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                v{r.version} · {r.source === "snapshot" ? `snapshot "${(r.as_of_snapshot_name ?? "").trim()}"` : `live, ${dayLabel(r.captured_at)}`}
                              </span>
                            </div>
                            <div className="flex items-center justify-end gap-2" style={{ fontSize: 10, marginTop: 3 }}>
                              {marks &&
                                MARKS.map(([key, label, title]) => {
                                  const has = marks[r.id]?.[key] === true;
                                  return (
                                    <span key={key} title={`${title}: ${has ? "yes" : "not yet"}`} className="inline-flex items-center gap-0.5" style={{ color: has ? "var(--hp-compliant)" : "var(--hp-text-muted)", opacity: has ? 1 : 0.55 }}>
                                      {has ? <Check className="h-3 w-3" /> : <Minus className="h-3 w-3" />} {label}
                                    </span>
                                  );
                                })}
                              <label onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1" style={{ fontSize: 10, color: "var(--hp-text-muted)", cursor: "pointer", marginLeft: 2 }} title="Tick two months of one project to compare them">
                                <input type="checkbox" checked={isPicked} onChange={() => togglePick(r.id)} style={{ width: 12, height: 12 }} /> Compare
                              </label>
                            </div>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Note>
          {basis === "approved"
            ? "Profit on approved figures: revised budget less forecast final cost. Pending variations are not counted."
            : "Profit including pending variations: counts client variations that are not yet approved as income, as Procore's projected over / (under) does."}{" "}
          {grid.months.length > MAX_MONTHS ? `Showing the latest ${MAX_MONTHS} of ${grid.months.length} months. ` : ""}
          {data.capped ? "More than 2,000 report versions are stored; the oldest are not listed here. " : ""}
          The percentage beside each figure is the margin on the contract sum. {marks ? "Under it: whether the written analysis is saved, the Excel and Word files are built, and the report is set against the CA's. " : ""}
          To add a month, ask Claude to capture the cost report for the project.
        </Note>
      </div>
    </div>
  );
}
