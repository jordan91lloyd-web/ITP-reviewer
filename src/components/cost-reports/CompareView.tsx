"use client";

// ─── Cost Reports tab: two stored reports side by side ───────────────────────
// Sets what each report held against the other: headline figures and every
// cost code. The earlier month (or lower version) is always on the left.

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { ArrowLeft, CheckCircle2, Search, XCircle } from "lucide-react";
import type { CodeDiff, ReportComparison } from "@/lib/cost-report-store/compare";
import type { ReportHeader } from "@/lib/cost-report-store/store";
import {
  ApiError, ErrorBox, Loading, Note, Pill, StatusPill,
  buttonStyle, cardStyle, getJson, money, monthLabel, numStyle, pct, signedMoney, signedPct, tdStyle, thStyle, toneColor,
} from "./parts";

interface Props {
  a: string;
  b: string;
  onBack: () => void;
  onOpen: (id: string) => void;
}

type Show = "changed" | "all";
type Sort = "cost" | "code" | "result";

const title = (h: ReportHeader) => `${monthLabel(h.report_month)} v${h.version}`;

/** Which way is good for each headline figure. */
const GOOD: Record<string, "good" | "bad" | "neutral"> = {
  "Forecast final cost": "bad",
  "Spent to date": "neutral",
  "Pending variations": "neutral",
};

/** Number headings wrap onto two lines, so eleven columns fit a laptop screen. */
const numHead: CSSProperties = { ...thStyle, textAlign: "right", whiteSpace: "normal", lineHeight: 1.3, verticalAlign: "bottom", minWidth: 84 };

export default function CompareView({ a, b, onBack, onOpen }: Props) {
  const [data, setData] = useState<ReportComparison | null>(null);
  const [error, setError] = useState<{ message: string; hint: string | null } | null>(null);
  const [show, setShow] = useState<Show>("changed");
  const [sort, setSort] = useState<Sort>("cost");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    getJson<ReportComparison>(`/api/cost-reports/compare?a=${a}&b=${b}`).then(
      (d) => { if (!cancelled) setData(d); },
      (e) => { if (!cancelled) setError({ message: e instanceof Error ? e.message : "Could not compare the reports.", hint: e instanceof ApiError ? e.hint : null }); },
    );
    return () => { cancelled = true; };
  }, [a, b, reload]);

  const rows = useMemo(() => {
    if (!data) return [] as CodeDiff[];
    const q = query.trim().toLowerCase();
    const changed = (c: CodeDiff) => c.presence !== "both" || Object.values(c.change).some((v) => Math.abs(v) >= 0.005);
    const out = data.codes.filter((c) => (show === "all" || changed(c)) && (!q || `${c.code} ${c.description ?? ""}`.toLowerCase().includes(q)));
    if (sort === "cost") out.sort((x, y) => Math.abs(y.change.forecast_final_cost) - Math.abs(x.change.forecast_final_cost));
    else if (sort === "result") out.sort((x, y) => x.change.over_under - y.change.over_under);
    return out;
  }, [data, show, sort, query]);

  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={() => setReload((n) => n + 1)} />;
  if (!data) return <Loading what="the comparison" />;

  const { from, to } = data;
  const sum = (k: keyof CodeDiff["change"]) => Math.round(data.codes.reduce((s, c) => s + c.change[k], 0) * 100) / 100;
  const sameMonth = from.report_month === to.report_month;
  const select = { fontSize: 12, padding: "5px 8px", borderRadius: 6, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-surface)", color: "var(--hp-text-secondary)" };
  const fig = (c: CodeDiff, side: "from" | "to", k: "forecast_final_cost" | "over_under" | "revised_budget") => (c[side] ? c[side]![k] : null);

  return (
    <div className="flex-1 overflow-y-auto" style={{ padding: "16px 24px" }}>
      <div className="mx-auto flex flex-col gap-4" style={{ maxWidth: 1400 }}>
        <div>
          <button type="button" onClick={onBack} className="inline-flex items-center gap-1" style={{ fontSize: 12, color: "var(--hp-text-secondary)", background: "none", border: "none", cursor: "pointer", padding: 0 }}>
            <ArrowLeft className="h-3 w-3" /> All cost reports
          </button>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: "var(--hp-warm-900)", marginTop: 6 }}>
            {to.project_name ?? `Project ${to.project_id}`}: {title(from)} against {title(to)}
          </h1>
          <p style={{ fontSize: 12, color: "var(--hp-text-secondary)", marginTop: 4, lineHeight: 1.5 }}>
            {sameMonth ? "Two versions of the same month." : "Each side is what Holdpoint stored for that month."} Open either report:{" "}
            <button type="button" onClick={() => onOpen(from.id)} style={{ ...buttonStyle, padding: "2px 8px" }}>{title(from)}</button>{" "}
            <button type="button" onClick={() => onOpen(to.id)} style={{ ...buttonStyle, padding: "2px 8px" }}>{title(to)}</button>
          </p>
        </div>

        {/* Headline */}
        <div style={{ ...cardStyle, padding: "12px 14px" }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)", marginBottom: 6 }}>Headline</div>
          <div style={{ overflowX: "auto" }}>
            <table className="w-full" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle}>Figure</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>
                    {title(from)} <StatusPill status={from.status} />
                  </th>
                  <th style={{ ...thStyle, textAlign: "right" }}>
                    {title(to)} <StatusPill status={to.status} />
                  </th>
                  <th style={{ ...thStyle, textAlign: "right" }}>Change</th>
                </tr>
              </thead>
              <tbody>
                {data.headline.map((r) => (
                  <tr key={r.figure} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    <td style={{ ...tdStyle, fontWeight: /^Profit|^Margin/.test(r.figure) ? 600 : 400 }}>{r.figure}</td>
                    <td style={numStyle}>{r.percent ? pct(r.from) : money(r.from)}</td>
                    <td style={numStyle}>{r.percent ? pct(r.to) : money(r.to)}</td>
                    <td style={{ ...numStyle, fontWeight: 500, color: toneColor(r.change, GOOD[r.figure] ?? "good") }}>{r.percent ? signedPct(r.change) : signedMoney(r.change)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(!from.complete || !to.complete) && <Note tone="bad">{[from, to].filter((h) => !h.complete).map(title).join(" and ")} did not pass its data check, so treat the differences with care.</Note>}
        </div>

        {/* Cost codes */}
        <div style={{ ...cardStyle, padding: "12px 14px" }}>
          <div className="flex items-center gap-2 flex-wrap" style={{ marginBottom: 8 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)" }}>Cost codes</span>
            <div className="flex items-center gap-2" style={{ minWidth: 220, border: "1px solid var(--hp-border)", borderRadius: 6, padding: "4px 8px", backgroundColor: "var(--hp-surface)" }}>
              <Search className="h-3 w-3" style={{ color: "var(--hp-text-muted)" }} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search code or description" className="flex-1 outline-none" style={{ fontSize: 12, background: "transparent" }} />
            </div>
            <select value={show} onChange={(e) => setShow(e.target.value as Show)} style={select} aria-label="Which cost codes to show">
              <option value="changed">Only codes that changed</option>
              <option value="all">Every code</option>
            </select>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} style={select} aria-label="Sort">
              <option value="cost">Biggest change in forecast final cost first</option>
              <option value="result">Biggest fall in over / (under) first</option>
              <option value="code">Sort by code</option>
            </select>
            <span style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>
              {rows.length} of {data.codes.length} codes
            </span>
          </div>
          <div style={{ overflowX: "auto", border: "1px solid var(--hp-border-light)", borderRadius: 8 }}>
            <table className="w-full" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={thStyle}>Code</th>
                  <th style={thStyle}>Description</th>
                  <th style={numHead}>Forecast final cost, {monthLabel(from.report_month, true)}</th>
                  <th style={numHead}>Forecast final cost, {monthLabel(to.report_month, true)}</th>
                  <th style={numHead}>Change</th>
                  <th style={numHead}>Revised budget change</th>
                  <th style={numHead}>Spent in between</th>
                  <th style={numHead}>Forecast to complete change</th>
                  <th style={numHead}>Over / (under), {monthLabel(from.report_month, true)}</th>
                  <th style={numHead}>Over / (under), {monthLabel(to.report_month, true)}</th>
                  <th style={numHead}>Change</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.code} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                    <td style={{ ...tdStyle, whiteSpace: "nowrap", fontWeight: 500 }}>
                      {c.code} {c.presence === "only_to" && <Pill tone="info" title={`Not in ${title(from)}`}>New</Pill>}
                      {c.presence === "only_from" && <Pill tone="bad" title={`Not in ${title(to)}`}>Removed</Pill>}
                    </td>
                    <td style={{ ...tdStyle, minWidth: 150 }}>{c.description}</td>
                    <td style={numStyle}>{c.from ? money(fig(c, "from", "forecast_final_cost")) : "—"}</td>
                    <td style={numStyle}>{c.to ? money(fig(c, "to", "forecast_final_cost")) : "—"}</td>
                    <td style={{ ...numStyle, fontWeight: 500, color: toneColor(c.change.forecast_final_cost, "bad") }}>{signedMoney(c.change.forecast_final_cost)}</td>
                    <td style={numStyle}>{signedMoney(c.change.revised_budget)}</td>
                    <td style={numStyle}>{signedMoney(c.change.job_to_date)}</td>
                    <td style={numStyle}>{signedMoney(c.change.forecast_to_complete)}</td>
                    <td style={numStyle}>{c.from ? money(fig(c, "from", "over_under")) : "—"}</td>
                    <td style={numStyle}>{c.to ? money(fig(c, "to", "over_under")) : "—"}</td>
                    <td style={{ ...numStyle, fontWeight: 500, color: toneColor(c.change.over_under) }}>{signedMoney(c.change.over_under)}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={11} style={{ ...tdStyle, color: "var(--hp-text-muted)" }}>{data.codes.length ? "No cost codes match." : "Neither report has cost codes."}</td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: "2px solid var(--hp-border)", backgroundColor: "var(--hp-bg)" }}>
                  <td style={{ ...tdStyle, fontWeight: 600 }} colSpan={2}>Total, all {data.codes.length} codes</td>
                  <td style={{ ...numStyle, fontWeight: 600 }}>{money(from.forecast_final_cost)}</td>
                  <td style={{ ...numStyle, fontWeight: 600 }}>{money(to.forecast_final_cost)}</td>
                  <td style={{ ...numStyle, fontWeight: 600, color: toneColor(sum("forecast_final_cost"), "bad") }}>{signedMoney(sum("forecast_final_cost"))}</td>
                  <td style={{ ...numStyle, fontWeight: 600 }}>{signedMoney(sum("revised_budget"))}</td>
                  <td style={{ ...numStyle, fontWeight: 600 }}>{signedMoney(sum("job_to_date"))}</td>
                  <td style={{ ...numStyle, fontWeight: 600 }}>{signedMoney(sum("forecast_to_complete"))}</td>
                  <td style={numStyle} />
                  <td style={numStyle} />
                  <td style={{ ...numStyle, fontWeight: 600, color: toneColor(sum("over_under")) }}>{signedMoney(sum("over_under"))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="flex items-center gap-2" style={{ fontSize: 12, marginTop: 8, color: data.ties.forecast_final_cost && data.ties.revised_budget ? "var(--hp-sage-500)" : "var(--hp-critical)" }}>
            {data.ties.forecast_final_cost && data.ties.revised_budget ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
            {data.ties.forecast_final_cost && data.ties.revised_budget
              ? "The cost code changes add up to the headline changes in forecast final cost and revised budget."
              : "The cost code changes do not add up to the headline changes. One of the two reports is incomplete: open its data check."}
          </div>
          <Note>Over / (under) is Procore&apos;s projected figure for each code. On most budget views it counts pending variations as income: each report&apos;s own page says which basis its view uses.</Note>
        </div>
      </div>
    </div>
  );
}
