"use client";

// ─── Cost Reports tab: the short views of one stored report ──────────────────
// "Summary" is Holdpoint's own one-page reading of the month. "Annex A" is the
// status report laid out line for line as the contract administrators submit
// it, for ticking off against theirs. Both read /api/cost-reports/{id}/summary,
// the same figures the two PDFs print.

import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, FileText, XCircle } from "lucide-react";
import { ReadinessList } from "./PortfolioViews";
import { brief, type CodeMove, type CostSummary, type SummaryLine } from "@/lib/cost-report-store/summary";
import { ApiError, ErrorBox, Loading, Note, buttonStyle, cardStyle, dayLabel, getJson, money, numStyle, pct, signedMoney, signedPct, tdStyle, thStyle, toneColor } from "./parts";

export type ShortView = "summary" | "annex";

const show = (l: Pick<SummaryLine, "percent">, v: number | null, cents: boolean) => (l.percent ? pct(v) : money(v, cents));
const moveOf = (l: SummaryLine) => (l.now === null || l.prev === null ? null : Math.round((l.now - l.prev) * 100) / 100);
/** Is a rise in this line good news? Costs and overclaims are not. */
const riseIs = (key: string): "good" | "bad" | "neutral" =>
  /^(eac|total_cost|costs|prelims|direct|balance_costs)$/.test(key) ? "bad" : /^(contract_original|abc|hcv|contract_total|pending|claimed|retention|retention_subs|contingency|balance_claims|earned)$/.test(key) ? "neutral" : "good";

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section style={{ ...cardStyle, overflow: "hidden" }}>
      <header className="flex items-baseline gap-2 flex-wrap" style={{ padding: "9px 14px", borderBottom: "1px solid var(--hp-border-light)" }}>
        <h3 style={{ fontSize: 13, fontWeight: 600, color: "var(--hp-text-primary)" }}>{title}</h3>
        {note && <span style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>{note}</span>}
      </header>
      {children}
    </section>
  );
}

function LinesTable({ lines, comparedLabel, cents, notes }: { lines: SummaryLine[]; comparedLabel: string; cents: boolean; notes?: boolean }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={thStyle}></th>
            <th style={{ ...thStyle, textAlign: "right" }}>This month</th>
            <th style={{ ...thStyle, textAlign: "right" }}>{comparedLabel}</th>
            <th style={{ ...thStyle, textAlign: "right" }}>Movement</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const m = moveOf(l);
            const weight = l.total ? 600 : 400;
            return (
              <tr key={l.key} style={{ borderTop: "1px solid var(--hp-border-light)", backgroundColor: l.total ? "var(--hp-bg)" : undefined }}>
                <td style={{ ...tdStyle, fontWeight: weight }}>
                  {l.label}
                  {notes && l.note && <div style={{ fontSize: 11, color: "var(--hp-text-muted)", fontWeight: 400 }}>{l.note}</div>}
                </td>
                <td style={{ ...numStyle, fontWeight: weight, color: l.now !== null && l.now < 0 ? "var(--hp-critical)" : undefined }}>{show(l, l.now, cents)}</td>
                <td style={numStyle}>{l.prev === null ? "" : show(l, l.prev, cents)}</td>
                <td style={{ ...numStyle, color: toneColor(m, riseIs(l.key)) }}>{m === null ? "" : l.percent ? signedPct(m) : signedMoney(m, cents)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MovesList({ rows, showMove, reasons, empty }: { rows: CodeMove[]; showMove: boolean; reasons: boolean; empty: string }) {
  if (!rows.length) return <p style={{ ...tdStyle, color: "var(--hp-text-muted)", padding: "10px 14px" }}>{empty}</p>;
  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <tbody>
        {rows.map((m) => {
          const v = showMove ? m.movement : m.over_under;
          return (
            <tr key={m.code} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
              <td style={tdStyle}>
                <b>{m.code}</b> {m.description}
                {reasons && <div style={{ fontSize: 11, color: "var(--hp-text-secondary)", lineHeight: 1.45, marginTop: 1 }}>{m.reason ? brief(m.reason, 260) : "No reason saved yet."}</div>}
              </td>
              <td style={{ ...numStyle, color: toneColor(v) }}>{showMove ? signedMoney(v, false) : money(v, false)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Fact({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: string }) {
  return (
    <tr style={{ borderTop: "1px solid var(--hp-border-light)" }}>
      <td style={tdStyle}>
        {label}
        {note && <div style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>{note}</div>}
      </td>
      <td style={{ ...numStyle, color: tone }}>{value}</td>
    </tr>
  );
}

export default function SummaryView({ reportId, view, onFullDetail }: { reportId: string; view: ShortView; onFullDetail: (section?: string) => void }) {
  const [d, setD] = useState<CostSummary | null>(null);
  const [error, setError] = useState<{ message: string; hint: string | null } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setD(null);
    setError(null);
    getJson<CostSummary>(`/api/cost-reports/${reportId}/summary`).then(
      (r) => { if (!cancelled) setD(r); },
      (e) => { if (!cancelled) setError({ message: e instanceof Error ? e.message : "Could not read the summary.", hint: e instanceof ApiError ? e.hint : null }); },
    );
    return () => { cancelled = true; };
  }, [reportId, reload]);

  if (error) return <ErrorBox message={error.message} hint={error.hint} onRetry={() => setReload((n) => n + 1)} />;
  if (!d) return <Loading what="the summary" />;

  const pdf = (format: "annex-pdf" | "summary-pdf", label: string) => (
    <a href={`/api/cost-reports/${reportId}/summary?format=${format}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5" style={{ ...buttonStyle, textDecoration: "none" }}>
      <FileText className="h-3.5 w-3.5" /> {label}
    </a>
  );
  const dataLine = (
    <div className="flex items-start gap-2" style={{ fontSize: 12, color: d.data.complete ? "var(--hp-text-secondary)" : "var(--hp-critical)" }}>
      {d.data.complete ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--hp-compliant)", marginTop: 2 }} /> : <XCircle className="h-3.5 w-3.5 shrink-0" style={{ marginTop: 2 }} />}
      <span>
        {d.data.complete
          ? "Every register was read in full and the figures tie to Procore's own totals."
          : `Data check failed (${d.data.problems.length || "some"} problem${d.data.problems.length === 1 ? "" : "s"}). Do not rely on these figures until the month is captured again.`}{" "}
        <button type="button" onClick={() => onFullDetail("data")} style={{ background: "none", border: "none", padding: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", fontSize: 12 }}>
          See the data check
        </button>
      </span>
    </div>
  );

  if (view === "annex") {
    const g = d.program;
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <p style={{ fontSize: 12, color: "var(--hp-text-secondary)", lineHeight: 1.5, maxWidth: 820 }}>
            The same lines and formulas as the Annex A the contract administrators submit, on the budget basis: gross profit is total contract sum less forecast final cost, before pending variations. Print it and tick each figure off against theirs.
          </p>
          {pdf("annex-pdf", "Print Annex A (PDF)")}
        </div>
        <p style={{ fontSize: 12, color: "var(--hp-text-secondary)" }}>
          Commencement <b>{dayLabel(g.commencement)}</b> · Original PC <b>{dayLabel(g.contract_pc)}</b>
          {g.revised_pc && <> · Revised PC <b>{dayLabel(g.revised_pc)}</b></>} · Current forecast PC <b>{dayLabel(g.forecast_pc)}</b>
        </p>
        {d.annex.map((sec) => (
          <Card key={sec.title} title={sec.title}>
            <LinesTable lines={sec.lines} comparedLabel={d.project.compared_label} cents notes />
          </Card>
        ))}
        {dataLine}
      </div>
    );
  }

  const r = d.risk;
  const g = d.program;
  const delay = g.delay_days === null ? "Not known" : g.delay_days > 0 ? `${g.delay_days} days late` : g.delay_days < 0 ? `${Math.abs(g.delay_days)} days ahead` : "On time";
  const sort = d.to_sort_out.slice(0, 8);
  const twoCols = { gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))" };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        {dataLine}
        {pdf("summary-pdf", "Print summary (PDF)")}
      </div>

      <Card title="Ready for month end?" note={d.readiness.summary}>
        <ReadinessList readiness={d.readiness} />
      </Card>

      <Card title="1. The result" note={d.project.compared_to ? `against ${d.project.compared_to}` : "no earlier month to compare with"}>
        <LinesTable lines={d.result} comparedLabel={d.project.compared_label} cents={false} />
      </Card>

      <div className="grid gap-4" style={twoCols}>
        <Card title="2. Why it moved" note={d.movement.total === null ? undefined : `${signedMoney(d.movement.total, false)} in all; ${d.movement.codes_moved} code${d.movement.codes_moved === 1 ? "" : "s"} moved $1,000 or more`}>
          <MovesList rows={d.movers} showMove reasons empty={d.project.compared_to ? "No cost code moved $1,000 or more." : "No earlier month to compare with."} />
        </Card>
        <Card title="3. Biggest overruns as they stand">
          <MovesList rows={d.overruns} showMove={false} reasons={false} empty="No cost code is over budget by $1,000 or more." />
        </Card>
      </div>

      <div className="grid gap-4" style={twoCols}>
        <Card title="4. What is uncertain">
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <tbody>
              <Fact label="Pending client variations" value={money(r.pending_variations, false)} note={r.pending_variations_count !== null ? `${r.pending_variations_count} not yet approved. Not in profit on approved figures.` : undefined} />
              <Fact
                label="Unapproved recoveries inside the forecast"
                value={r.unapproved_recoveries.known ? money(r.unapproved_recoveries.total, false) : "Not known"}
                note={r.unapproved_recoveries.known ? `${r.unapproved_recoveries.count} negative forecast line${r.unapproved_recoveries.count === 1 ? "" : "s"}: cost reduced for money not yet agreed.` : "Forecast lines are not held for this report."}
              />
              <Fact label="Contingency still in the forecast" value={money(r.contingency_left, false)} />
              <Fact label="Held budget still under spend" value={money(r.held_budget, false)} note="Margin, contingency, insurance and similar. Not a trade saving." />
              <Fact label="Result without held budget" value={money(r.result_without_held, false)} note="What the job makes from the work itself, including pending variations." tone={toneColor(r.result_without_held)} />
            </tbody>
          </table>
          {r.checks_count > 0 && (
            <div style={{ padding: "8px 14px", borderTop: "1px solid var(--hp-border-light)" }}>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                {r.checks_count} forecast check{r.checks_count === 1 ? "" : "s"} raised.{" "}
                <button type="button" onClick={() => onFullDetail("checks")} style={{ background: "none", border: "none", padding: 0, color: "var(--hp-text-secondary)", textDecoration: "underline", cursor: "pointer", fontSize: 12, fontWeight: 400 }}>
                  See all
                </button>
              </div>
              {r.checks.slice(0, 3).map((c, i) => (
                <div key={i} style={{ fontSize: 12, color: "var(--hp-text-secondary)", lineHeight: 1.45, marginBottom: 3 }}>
                  <b style={{ color: "var(--hp-text-primary)", textTransform: "capitalize" }}>{c.check}</b> ({c.code ?? "whole budget"}){c.amount !== null ? `, ${money(c.amount, false)}` : ""}. {brief(c.detail, 180)}
                </div>
              ))}
            </div>
          )}
        </Card>
        <div className="flex flex-col gap-4">
          <Card title="5. Cash" note={d.cash_as_at ? `as at ${d.cash_as_at}` : undefined}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <tbody>
                {d.cash.map((l) => (
                  <tr key={l.key} style={{ borderTop: "1px solid var(--hp-border-light)", backgroundColor: l.total ? "var(--hp-bg)" : undefined }}>
                    <td style={{ ...tdStyle, fontWeight: l.total ? 600 : 400 }}>{l.label}</td>
                    <td style={{ ...numStyle, fontWeight: l.total ? 600 : 400, color: l.total ? toneColor(l.now) : undefined }}>{money(l.now, false)}</td>
                  </tr>
                ))}
                {d.cash_to_come.known && (d.cash_to_come.draft_claims.count > 0 || d.cash_to_come.pending_invoices.count > 0) && (
                  <>
                    <Fact label={`Client claims not yet issued (${d.cash_to_come.draft_claims.count})`} value={signedMoney(d.cash_to_come.draft_claims.amount, false)} note={d.cash_to_come.draft_claims.rows.map((c) => `Claim ${c.number ?? "?"}, ${(c.status ?? "").replace(/_/g, " ")}`).slice(0, 3).join("; ") || undefined} />
                    <Fact label={`Subcontractor invoices not yet approved (${d.cash_to_come.pending_invoices.count})`} value={signedMoney(-d.cash_to_come.pending_invoices.amount, false)} />
                    <Fact label="Cash if both go through" value={money(d.cash_to_come.cash_if_all_lands, false)} note="An estimate, not the actual position: it takes those invoices as not yet in costs to date." tone={toneColor(d.cash_to_come.cash_if_all_lands)} />
                  </>
                )}
              </tbody>
            </table>
          </Card>
          <Card title="6. Program" note="as Procore holds the dates; confirm with the PM before quoting a delay">
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <tbody>
                <Fact label="Contract date for PC" value={dayLabel(g.contract_pc)} />
                {g.revised_pc && <Fact label="Revised date for PC" value={dayLabel(g.revised_pc)} note={g.approved_eot_days ? `${g.approved_eot_days} days on approved variations.` : undefined} />}
                <Fact label="Forecast PC" value={dayLabel(g.forecast_pc)} />
                <Fact label={g.revised_pc ? "Against the revised date for PC" : "Against the contract date for PC"} value={delay} note={g.open_eots ? `${g.open_eots} EOT or delay notice${g.open_eots === 1 ? "" : "s"} open.` : undefined} tone={g.delay_days !== null && g.delay_days > 0 ? "var(--hp-critical)" : undefined} />
              </tbody>
            </table>
          </Card>
        </div>
      </div>

      <Card title="7. To sort out" note={d.to_sort_out.length ? `${d.to_sort_out.length} open, largest first` : undefined}>
        {sort.length === 0 ? (
          <p style={{ ...tdStyle, color: "var(--hp-text-muted)", padding: "10px 14px" }}>Nothing open.</p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <tbody>
              {sort.map((t, i) => (
                <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                  <td style={{ ...tdStyle, fontWeight: 600, whiteSpace: "nowrap", width: 130 }}>{t.area}</td>
                  <td style={{ ...tdStyle, lineHeight: 1.45 }}>{brief(t.item, 320)}</td>
                  <td style={numStyle}>{t.amount === null ? "" : money(t.amount, false)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {d.to_sort_out.length > sort.length && (
          <div style={{ padding: "8px 14px", borderTop: "1px solid var(--hp-border-light)" }}>
            <button type="button" onClick={() => onFullDetail("questions")} style={{ background: "none", border: "none", padding: 0, color: "var(--hp-text-secondary)", textDecoration: "underline", cursor: "pointer", fontSize: 12 }}>
              {d.to_sort_out.length - sort.length} more under Questions carried forward
            </button>
          </div>
        )}
      </Card>

      {d.ca ? (
        <Card title="8. Against the CA's report" note={`${d.ca.matched} of ${d.ca.rows} figures match`}>
          {d.ca.differences.length === 0 ? (
            <p style={{ ...tdStyle, color: "var(--hp-text-muted)", padding: "10px 14px" }}>Every figure compared matches.</p>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={thStyle}>Figure</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>Ours</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>CA&apos;s</th>
                    <th style={{ ...thStyle, textAlign: "right" }}>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {d.ca.differences.slice(0, 10).map((x, i) => (
                    <tr key={i} style={{ borderTop: "1px solid var(--hp-border-light)" }}>
                      <td style={tdStyle}>
                        {x.figure}
                        <div style={{ fontSize: 11, color: "var(--hp-text-muted)" }}>
                          <span style={{ textTransform: "capitalize" }}>{x.cause.replace(/_/g, " ")}</span>
                          {x.explanation ? `: ${brief(x.explanation, 220)}` : ""}
                        </div>
                      </td>
                      <td style={numStyle}>{x.percent ? pct(x.ours) : money(x.ours, false)}</td>
                      <td style={numStyle}>{x.percent ? pct(x.theirs) : money(x.theirs, false)}</td>
                      <td style={numStyle}>{x.difference === null ? "" : x.percent ? signedPct(x.difference) : signedMoney(x.difference, false)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {d.ca.differences.length > 10 && (
            <div style={{ padding: "8px 14px", borderTop: "1px solid var(--hp-border-light)" }}>
              <button type="button" onClick={() => onFullDetail("comparison")} style={{ background: "none", border: "none", padding: 0, color: "var(--hp-text-secondary)", textDecoration: "underline", cursor: "pointer", fontSize: 12 }}>
                {d.ca.differences.length - 10} more differences in full detail
              </button>
            </div>
          )}
        </Card>
      ) : (
        <Note>No comparison with the CA&apos;s report is saved for this month yet. Once their figures are entered, the differences show here.</Note>
      )}
    </div>
  );
}
