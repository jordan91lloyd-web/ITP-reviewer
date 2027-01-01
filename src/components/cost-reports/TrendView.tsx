"use client";

// ─── Cost Reports tab: one job over its stored months ────────────────────────
// Margin month by month as a line, the headline figures as a table under it,
// and the cost codes that keep getting worse. Reads /api/cost-reports/trend
// (Holdpoint only).

import { useEffect, useState } from "react";
import type { Trend, TrendCode, TrendPoint } from "@/lib/cost-report-store/portfolio";
import { ApiError, ErrorBox, Loading, Note, cardStyle, getJson, money, monthLabel, numStyle, pct, signedMoney, tdStyle, thStyle, toneColor } from "./parts";

const labelOf = (p: TrendPoint) => (p.month ? monthLabel(p.month, true) : p.label);

/** Margin on approved figures at each point: one series, so one ink and no legend. */
function MarginChart({ points }: { points: TrendPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const known = points.map((p, i) => ({ i, v: p.margin_approved_pct })).filter((x): x is { i: number; v: number } => x.v !== null);
  if (known.length < 2) return null;
  const W = 720;
  const H = 200;
  const pad = { l: 46, r: 56, t: 16, b: 30 };
  const lo = Math.min(0, ...known.map((k) => k.v));
  const hi = Math.max(0, ...known.map((k) => k.v));
  const span = hi - lo || 1;
  // Placed by date, so a gap of five months looks like five months. The opening comparison
  // snapshot has no month of its own: it sits one month before the first stored month.
  const count = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  const firstMonth = points.find((p) => p.month)?.month ?? null;
  const at = points.map((p, i) => (p.month ? count(p.month) : firstMonth ? count(firstMonth) - 1 : i));
  const t0 = Math.min(...at);
  const t1 = Math.max(...at);
  const x = (i: number) => pad.l + (t1 === t0 ? 0 : ((at[i] - t0) / (t1 - t0)) * (W - pad.l - pad.r));
  // Axis labels from the newest back, dropping any that would sit on top of the one after it.
  const labelled = new Set<number>();
  let nextLeft = Infinity;
  for (let i = points.length - 1; i >= 0; i--) {
    const width = i === 0 && !points[i].month ? 96 : 40;
    if (x(i) + width / 2 <= nextLeft - 6 || i === points.length - 1) {
      labelled.add(i);
      nextLeft = x(i) - width / 2;
    }
  }
  const edge = (i: number, side: -1 | 1) => { const j = i + side; return j < 0 ? 0 : j >= points.length ? W : (x(i) + x(j)) / 2; };
  const y = (v: number) => pad.t + (1 - (v - lo) / span) * (H - pad.t - pad.b);
  const ticks = [lo, lo + span / 2, hi];
  const last = known[known.length - 1];
  return (
    <div style={{ padding: "10px 14px 4px" }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hp-text-primary)" }}>Margin on approved figures</div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Margin on approved figures, month by month. The same figures are in the table below." style={{ width: "100%", maxWidth: W, height: "auto", display: "block" }} onMouseLeave={() => setHover(null)}>
        {ticks.map((t, k) => (
          <g key={k}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--hp-border-light)" strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="var(--hp-text-muted)">{t.toFixed(1)}%</text>
          </g>
        ))}
        {lo < 0 && hi > 0 && <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="var(--hp-border)" strokeWidth={1} />}
        <polyline fill="none" stroke="var(--hp-warm-800)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={known.map((k) => `${x(k.i)},${y(k.v)}`).join(" ")} />
        {known.map((k) => (
          <circle key={k.i} cx={x(k.i)} cy={y(k.v)} r={hover === k.i ? 5 : 4} fill="var(--hp-warm-800)" stroke="var(--hp-surface)" strokeWidth={2} />
        ))}
        <text x={x(last.i) + 8} y={y(last.v) + 4} fontSize={11} fontWeight={600} fill="var(--hp-text-primary)">{last.v.toFixed(2)}%</text>
        {points.map((p, i) =>
          labelled.has(i) ? (
            <text key={i} x={x(i)} y={H - 10} textAnchor={i === 0 ? "start" : "middle"} fontSize={10} fill="var(--hp-text-muted)">{labelOf(p).slice(0, 18)}</text>
          ) : null,
        )}
        {hover !== null && points[hover].margin_approved_pct !== null && (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} stroke="var(--hp-border)" strokeWidth={1} />
            <text x={Math.min(Math.max(x(hover), pad.l + 60), W - pad.r - 60)} y={pad.t - 4} textAnchor="middle" fontSize={11} fill="var(--hp-text-primary)">
              {labelOf(points[hover])}: {points[hover].margin_approved_pct!.toFixed(2)}%, {money(points[hover].profit_approved, false)}
            </text>
          </g>
        )}
        {/* Hit areas wider than the marks. */}
        {points.map((_, i) => (
          <rect key={i} x={edge(i, -1)} y={0} width={Math.max(1, edge(i, 1) - edge(i, -1))} height={H} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
    </div>
  );
}

function CodeTable({ title, note, codes, points, running }: { title: string; note: string; codes: TrendCode[]; points: TrendPoint[]; running?: boolean }) {
  return (
    <section style={{ ...cardStyle, overflow: "hidden" }}>
      <header className="flex items-baseline gap-2 flex-wrap" style={{ padding: "9px 14px", borderBottom: "1px solid var(--hp-border-light)" }}>
        <h3 style={{ fontSize: 13, fontWeight: 600 }}>{title}</h3>
        <span style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>{note}</span>
      </header>
      {codes.length === 0 ? (
        <p style={{ ...tdStyle, color: "var(--hp-text-muted)", padding: "10px 14px" }}>None.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={thStyle}>Cost code</th>
                {points.map((p, i) => (
                  <th key={i} style={{ ...thStyle, textAlign: "right" }}>{labelOf(p)}</th>
                ))}
                <th style={{ ...thStyle, textAlign: "right" }}>Change</th>
                {running && <th style={{ ...thStyle, textAlign: "right" }}>Months running</th>}
              </tr>
            </thead>
            <tbody>
              {codes.map((c) => (
                <tr key={c.code + (c.description ?? "")} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                  <td style={tdStyle}>
                    <b>{c.code}</b> {c.description}
                  </td>
                  {c.series.map((v, i) => (
                    <td key={i} style={{ ...numStyle, color: v !== null && v < 0 ? "var(--hp-critical)" : undefined }}>{v === null ? "" : money(v, false)}</td>
                  ))}
                  <td style={{ ...numStyle, color: toneColor(c.change) }}>{signedMoney(c.change, false)}</td>
                  {running && <td style={numStyle}>{c.worse_running}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function TrendView({ projectId, onOpen }: { projectId: number; onOpen: (reportId: string) => void }) {
  const [d, setD] = useState<(Trend & { project_name: string | null }) | null>(null);
  const [error, setError] = useState<{ message: string; hint: string | null } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setD(null);
    setError(null);
    getJson<Trend & { project_name: string | null }>(`/api/cost-reports/trend?project_id=${projectId}`).then(
      (r) => { if (!cancelled) setD(r); },
      (e) => { if (!cancelled) setError({ message: e instanceof Error ? e.message : "Could not read the trend.", hint: e instanceof ApiError ? e.hint : null }); },
    );
    return () => { cancelled = true; };
  }, [projectId, reload]);
  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={() => setReload((n) => n + 1)} />;
  if (!d) return <Loading what="the trend" />;

  const rows: Array<[string, (p: TrendPoint) => string, ((p: TrendPoint) => number | null)?]> = [
    ["Contract sum", (p) => money(p.contract_sum, false)],
    ["Forecast final cost", (p) => money(p.forecast_final_cost, false)],
    ["Profit on approved figures", (p) => money(p.profit_approved, false), (p) => p.profit_approved],
    ["Margin on approved figures", (p) => pct(p.margin_approved_pct), (p) => p.margin_approved_pct],
    ["Profit incl. pending variations", (p) => money(p.profit_incl_pending, false), (p) => p.profit_incl_pending],
    ["Costs to date", (p) => money(p.job_to_date, false)],
    ["Claimed to date incl. retention", (p) => (p.month ? money(p.claimed_to_date, false) : "")],
    ["Cash position", (p) => (p.month ? money(p.cash_position, false) : ""), (p) => p.cash_position],
    ["Contingency left in the forecast", (p) => (p.month ? money(p.contingency_left, false) : "")],
  ];
  const stored = d.points.filter((p) => p.month).length;
  return (
    <div className="flex flex-col gap-4">
      <section style={{ ...cardStyle, overflow: "hidden" }}>
        <MarginChart points={d.points} />
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={thStyle}></th>
                {d.points.map((p, i) => (
                  <th key={i} style={{ ...thStyle, textAlign: "right" }}>
                    {p.report_id ? (
                      <button type="button" onClick={() => onOpen(p.report_id!)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", font: "inherit", color: "inherit", textDecoration: "underline" }}>{labelOf(p)}</button>
                    ) : (
                      <span title="The comparison snapshot of the first stored month">{labelOf(p)}</span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, show, tone]) => (
                <tr key={label} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                  <td style={tdStyle}>{label}</td>
                  {d.points.map((p, i) => (
                    <td key={i} style={{ ...numStyle, color: tone && (tone(p) ?? 0) < 0 ? "var(--hp-critical)" : undefined }}>{show(p)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {stored < 3 && (
        <Note tone="warn">
          Only {stored} month{stored === 1 ? " is" : "s are"} stored for this job{d.points.length > stored ? ", plus the snapshot the first one was compared with" : ""}. A trend needs more: capture each month end, or capture earlier months from their Procore budget snapshots.
        </Note>
      )}
      {(d.held_profit || d.savings_not_held.length > 0) && (
        <section style={cardStyle}>
          <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Forecast worth a second look</h3>
          {d.held_profit && (
            <p style={{ margin: "0 0 8px", fontSize: 13 }}>
              <strong>The same profit at {d.held_profit.at.length} of {d.held_profit.points_with_profit} points.</strong> Profit on approved figures was {money(d.held_profit.profit, false)} at{" "}
              {d.held_profit.at.map((i) => labelOf(d.points[i])).join(", ")}. On the way to those points cost codes got worse by {money(d.held_profit.worse, false)} and others got better by{" "}
              {money(d.held_profit.better, false)}. A forecast rarely lands on the same profit twice: check the savings below are real.
            </p>
          )}
          {d.savings_not_held.length > 0 && (
            <div style={{ overflowX: "auto" }}>
              <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 13 }}>
                <thead>
                  <tr>
                    <th style={thStyle}>Savings that did not hold</th>
                    <th style={thStyle}>Shown at</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>Saving shown</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>Later given back</th>
                  </tr>
                </thead>
                <tbody>
                  {d.savings_not_held.map((c) => (
                    <tr key={c.code}>
                      <td style={tdStyle}><strong>{c.code}</strong> {c.description}</td>
                      <td style={tdStyle}>{labelOf(d.points[c.improved_at])}</td>
                      <td style={numStyle}>{money(c.improved, false)}</td>
                      <td style={{ ...numStyle, color: "var(--hp-critical)" }}>{money(c.given_back, false)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--hp-text-muted)" }}>A code whose over / (under) improved by $25,000 or more at one point and lost half or more of that later. Budget added before its cost is forecast reads the same way.</p>
            </div>
          )}
        </section>
      )}
      {d.steps >= 2 && <CodeTable title="Cost codes that keep getting worse" note="over / (under) fell by $1,000 or more at each of the last two or more steps" codes={d.keeps_getting_worse} points={d.points} running />}
      <CodeTable title="Biggest falls over the period" note="over / (under) at each point; change from the first to the last" codes={d.biggest_falls} points={d.points} />
    </div>
  );
}
