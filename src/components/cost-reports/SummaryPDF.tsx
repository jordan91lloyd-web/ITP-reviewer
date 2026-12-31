// ─── Cost report PDFs: the Annex A match sheet and the one-page summary ──────
// Server-side, via @react-pdf/renderer. Both are laid out from the one summary
// object (lib/cost-report-store/summary.ts), the same one the Summary view of
// the tab reads, so the paper and the screen always agree.
//
// React PDF: borderStyle "solid" is required for a border to render, and gap
// is not supported (use margins).

import React from "react";
import { Document, Page, View, Text, StyleSheet } from "@react-pdf/renderer";
import { brief, type CodeMove, type CostSummary, type SummaryLine } from "@/lib/cost-report-store/summary";

const C = { navy: "#1F3864", text: "#1A1A1A", muted: "#666666", rule: "#C9CED6", grey: "#F2F2F2", red: "#C00000", green: "#375623", amber: "#8A6100" } as const;

const s = StyleSheet.create({
  page: { paddingTop: 28, paddingBottom: 40, paddingHorizontal: 32, fontSize: 8.5, fontFamily: "Helvetica", color: C.text },
  title: { fontSize: 14, fontFamily: "Helvetica-Bold", color: C.navy },
  sub: { fontSize: 8.5, color: C.muted, marginTop: 2 },
  band: { backgroundColor: C.navy, color: "#FFFFFF", fontFamily: "Helvetica-Bold", fontSize: 8.5, paddingVertical: 3, paddingHorizontal: 5, marginTop: 9 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: C.rule, borderBottomStyle: "solid", paddingVertical: 2.5, paddingHorizontal: 5 },
  head: { flexDirection: "row", paddingVertical: 2.5, paddingHorizontal: 5, borderBottomWidth: 0.8, borderBottomColor: C.navy, borderBottomStyle: "solid" },
  th: { fontSize: 7.5, color: C.muted, fontFamily: "Helvetica-Bold" },
  num: { textAlign: "right" },
  bold: { fontFamily: "Helvetica-Bold" },
  small: { fontSize: 7.5, color: C.muted },
  footer: { position: "absolute", bottom: 16, left: 32, right: 32, fontSize: 7, color: C.muted, flexDirection: "row", justifyContent: "space-between" },
  cols: { flexDirection: "row" },
});

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthLong = (m: string) => { const [y, mo] = m.split("-").map(Number); return `${MONTHS[mo - 1] ?? m} ${y}`; };
const day = (iso: string | null) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? ""); return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1].slice(0, 3)} ${m[1]}` : "Not in Procore"; };

/** Accounting style: brackets for negatives, cents optional. Null = not known. */
function money(v: number | null, cents = false): string {
  if (v === null) return "Not known";
  const a = Math.abs(v).toLocaleString("en-AU", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  return v < 0 ? `(${a})` : a;
}
const pctText = (v: number | null) => (v === null ? "Not known" : v < 0 ? `(${Math.abs(v).toFixed(2)}%)` : `${v.toFixed(2)}%`);
function value(l: Pick<SummaryLine, "percent">, v: number | null, cents: boolean, blankIfNull = false): string {
  if (v === null && blankIfNull) return "";
  return l.percent ? pctText(v) : money(v, cents);
}
function moveOf(l: SummaryLine): number | null {
  return l.now === null || l.prev === null ? null : Math.round((l.now - l.prev) * 100) / 100;
}
const moveText = (l: SummaryLine, cents: boolean) => { const m = moveOf(l); return m === null ? "" : l.percent ? `${m < 0 ? "(" : ""}${Math.abs(m).toFixed(2)} pts${m < 0 ? ")" : ""}` : money(m, cents); };
const neg = (v: number | null) => (v !== null && v < 0 ? { color: C.red } : {});

function Header({ d, title }: { d: CostSummary; title: string }) {
  const p = d.project;
  return (
    <View>
      <Text style={s.title}>{title}</Text>
      <Text style={[s.sub, s.bold, { color: C.text, fontSize: 10 }]}>{p.name} · {monthLong(p.month)}</Text>
      <Text style={s.sub}>
        Figures from {p.source}, read {day(p.captured)}. Ex GST. {p.compared_to ? `${p.compared_label} is ${p.compared_to}.` : "No earlier month to compare with."}
        {p.status === "final" ? " Final." : ` Draft, version ${p.version}.`}
      </Text>
    </View>
  );
}

function Footer({ d }: { d: CostSummary }) {
  return (
    <View style={s.footer} fixed>
      <Text>
        {d.data.complete ? "Data check: every register read in full; figures tie to Procore's totals." : `DATA CHECK FAILED: ${d.data.problems.length || "some"} problem${d.data.problems.length === 1 ? "" : "s"}. Do not rely on this page.`}
      </Text>
      <Text>Holdpoint · {d.project.name} · {monthLong(d.project.month)}</Text>
    </View>
  );
}

/** Label | this month | last month | movement. */
function Lines({ lines, d, cents, tick }: { lines: SummaryLine[]; d: CostSummary; cents: boolean; tick?: boolean }) {
  const w = tick ? { label: "40%", n: "17%", ca: "9%" } : { label: "46%", n: "18%", ca: "0%" };
  return (
    <View>
      <View style={s.head}>
        <Text style={[s.th, { width: w.label }]}></Text>
        <Text style={[s.th, s.num, { width: w.n }]}>This month</Text>
        <Text style={[s.th, s.num, { width: w.n }]}>{d.project.compared_label}</Text>
        <Text style={[s.th, s.num, { width: w.n }]}>Movement</Text>
        {tick ? <Text style={[s.th, s.num, { width: w.ca }]}>CA agrees</Text> : null}
      </View>
      {lines.map((l) => (
        <View key={l.key} style={[s.row, l.total ? { backgroundColor: C.grey } : {}]} wrap={false}>
          <View style={{ width: w.label }}>
            <Text style={l.total ? s.bold : {}}>{l.label}</Text>
            {tick && l.note ? <Text style={s.small}>{l.note}</Text> : null}
          </View>
          <Text style={[s.num, { width: w.n }, l.total ? s.bold : {}, neg(l.now)]}>{value(l, l.now, cents)}</Text>
          <Text style={[s.num, { width: w.n }, neg(l.prev)]}>{value(l, l.prev, cents, true)}</Text>
          <Text style={[s.num, { width: w.n }, neg(moveOf(l))]}>{moveText(l, cents)}</Text>
          {tick ? <Text style={{ width: w.ca }}></Text> : null}
        </View>
      ))}
    </View>
  );
}

// ── 1. Annex A match sheet ───────────────────────────────────────────────────

export function AnnexMatchPDF({ d }: { d: CostSummary }) {
  const p = d.project;
  const people = [["CM", p.cm], ["PM", p.pm], ["CA", p.ca], ["Site manager", p.site_manager]].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("   ");
  const g = d.program;
  return (
    <Document title={`${p.name} Annex A ${p.month}`} author="Holdpoint">
      <Page size="A4" style={s.page}>
        <Header d={d} title="Monthly Project Status Report (Annex A)" />
        {people ? <Text style={[s.sub, { marginTop: 3 }]}>{people}</Text> : null}
        <Text style={[s.sub, { marginTop: 3 }]}>
          Commencement: {day(g.commencement)}   Original PC: {day(g.contract_pc)}{g.revised_pc ? `   Revised PC: ${day(g.revised_pc)}` : ""}   Current forecast PC: {day(g.forecast_pc)}
        </Text>
        {d.annex.map((sec) => (
          <View key={sec.title} wrap={false}>
            <Text style={s.band}>{sec.title}</Text>
            <Lines lines={sec.lines} d={d} cents tick />
          </View>
        ))}
        <Text style={[s.small, { marginTop: 8 }]}>
          Same lines and formulas as the Annex A the contract administrators submit, on the budget basis: gross profit is total contract sum less forecast final cost, before pending variations
          {d.risk.pending_variations ? ` (${money(d.risk.pending_variations)} pending).` : "."} Tick the CA column where their figure agrees; write theirs beside any that does not.
        </Text>
        <Footer d={d} />
      </Page>
    </Document>
  );
}

// ── 2. One-page summary ──────────────────────────────────────────────────────

function Moves({ title, rows, showMove, empty, reasons = true }: { title: string; rows: CodeMove[]; showMove: boolean; empty: string; reasons?: boolean }) {
  return (
    <View>
      <Text style={s.band}>{title}</Text>
      {rows.length === 0 ? <Text style={[s.small, { padding: 5 }]}>{empty}</Text> : null}
      {rows.map((m) => (
        <View key={m.code} style={s.row} wrap={false}>
          <View style={{ width: "76%" }}>
            <Text><Text style={s.bold}>{m.code}</Text> {m.description}</Text>
            {reasons ? <Text style={s.small}>{m.reason ? brief(m.reason, 120) : "No reason saved yet."}</Text> : null}
          </View>
          <Text style={[s.num, { width: "24%" }, neg(showMove ? m.movement : m.over_under)]}>{money(showMove ? m.movement : m.over_under)}</Text>
        </View>
      ))}
    </View>
  );
}

function Fact({ label, v, note }: { label: string; v: string; note?: string }) {
  return (
    <View style={s.row} wrap={false}>
      <View style={{ width: "64%" }}>
        <Text>{label}</Text>
        {note ? <Text style={s.small}>{note}</Text> : null}
      </View>
      <Text style={[s.num, { width: "36%" }]}>{v}</Text>
    </View>
  );
}

export function SummaryPDF({ d }: { d: CostSummary }) {
  const p = d.project;
  const r = d.risk;
  const g = d.program;
  const delay = g.delay_days === null ? "Not known" : g.delay_days > 0 ? `${g.delay_days} days late` : g.delay_days < 0 ? `${Math.abs(g.delay_days)} days ahead` : "On time";
  // The page must stay one page: the more the month-end box holds, the fewer rows the last two sections get.
  const tight = d.readiness.outstanding >= 4 && !!d.ca;
  const sort = d.to_sort_out.slice(0, d.ca ? 2 : d.readiness.outstanding > 2 ? 3 : 4);
  // With the CA's section to fit as well, one row fewer in each list above it.
  const nMovers = d.ca ? 4 : 5;
  const nOverruns = d.ca ? 5 : 6;
  const diffs = d.ca?.differences.slice(0, tight ? 2 : 3) ?? [];
  return (
    <Document title={`${p.name} cost summary ${p.month}`} author="Holdpoint">
      <Page size="A4" style={s.page}>
        <Header d={d} title="Cost report summary" />
        <View style={{ borderWidth: 0.75, borderStyle: "solid", borderColor: d.readiness.ready ? C.rule : C.red, paddingVertical: 3, paddingHorizontal: 5, marginTop: 5 }}>
          {/* One line a thing, so the page stays a page: the labels are in the lines below, not repeated in the heading. */}
          <Text style={s.bold}>Month end: {d.readiness.ready ? d.readiness.summary : `not reconciled in Procore yet, ${d.readiness.outstanding} thing${d.readiness.outstanding === 1 ? "" : "s"} outstanding.`}</Text>
          {d.readiness.items.filter((x) => x.state === "todo").slice(0, 5).map((x) => (
            <Text key={x.key} style={s.small}>
              {x.label}: {brief(x.detail, 118)}
            </Text>
          ))}
        </View>

        <Text style={s.band}>1. The result</Text>
        <Lines lines={d.result} d={d} cents={false} />

        <View style={s.cols}>
          <View style={{ width: "49%", marginRight: "2%" }}>
            <Moves
              title={`2. Why it moved${d.movement.total !== null ? `: ${money(d.movement.total)} in all` : ""}`}
              rows={d.movers.slice(0, nMovers)}
              showMove
              empty={p.compared_to ? "No cost code moved $1,000 or more." : "No earlier month to compare with."}
            />
            {d.movement.codes_moved > nMovers ? <Text style={[s.small, { paddingHorizontal: 5, paddingTop: 2 }]}>{d.movement.codes_moved} codes moved $1,000 or more; the {nMovers === 5 ? "five" : "four"} largest are shown.</Text> : null}
            <Text style={s.band}>4. What is uncertain</Text>
            <Fact label="Pending client variations" v={money(r.pending_variations)} note={r.pending_variations_count !== null ? `${r.pending_variations_count} not yet approved. Not in profit on approved figures.` : undefined} />
            <Fact
              label="Unapproved recoveries inside the forecast"
              v={r.unapproved_recoveries.known ? money(r.unapproved_recoveries.total) : "Not known"}
              note={r.unapproved_recoveries.known ? `${r.unapproved_recoveries.count} negative forecast line${r.unapproved_recoveries.count === 1 ? "" : "s"}: cost reduced for money not yet agreed.` : "Forecast lines are not held for this report."}
            />
            <Fact label="Contingency still in the forecast" v={money(r.contingency_left)} />
            <Fact label="Held budget still under spend" v={money(r.held_budget)} note="Margin, contingency, insurance and similar. Not a trade saving." />
            <Fact label="Result without held budget" v={money(r.result_without_held)} note="What the job makes from the work itself, including pending variations." />
            <Fact label="Forecast checks raised" v={String(r.checks_count)} note={r.checks.slice(0, 2).map((c) => `${c.check}${c.code ? ` (${c.code})` : ""}${c.amount !== null ? ` ${money(c.amount)}` : ""}`).join("; ") || undefined} />
          </View>
          {/* Two columns that each run on: 2 and 4 on the left, 3, 5 and 6 on the right, so neither waits for the other. */}
          <View style={{ width: "49%" }}>
            <Moves title="3. Biggest overruns as they stand" rows={d.overruns.slice(0, nOverruns)} showMove={false} reasons={false} empty="No cost code is over budget by $1,000 or more." />
            <Text style={s.band}>5. Cash{d.cash_as_at ? ` (as at ${d.cash_as_at.replace(/ for the period.*$/, "")})` : ""}</Text>
            {d.cash.map((l) => (
              <View key={l.key} style={[s.row, l.total ? { backgroundColor: C.grey } : {}]} wrap={false}>
                <Text style={[{ width: "64%" }, l.total ? s.bold : {}]}>{l.label}</Text>
                <Text style={[s.num, { width: "36%" }, l.total ? s.bold : {}, neg(l.now)]}>{money(l.now)}</Text>
              </View>
            ))}
            {d.cash_to_come.known && (d.cash_to_come.draft_claims.count > 0 || d.cash_to_come.pending_invoices.count > 0) ? (
              <View>
                <Fact label={`Client claims not yet issued (${d.cash_to_come.draft_claims.count})`} v={money(d.cash_to_come.draft_claims.amount)} />
                <Fact label={`Subcontractor invoices not yet approved (${d.cash_to_come.pending_invoices.count})`} v={money(d.cash_to_come.pending_invoices.amount === 0 ? 0 : -d.cash_to_come.pending_invoices.amount)} />
                <Fact label="Cash if both go through" v={money(d.cash_to_come.cash_if_all_lands)} note="An estimate." />
              </View>
            ) : null}
            <Text style={s.band}>6. Program</Text>
            <Fact label="Contract date for PC" v={day(g.contract_pc)} />
            {g.revised_pc ? <Fact label="Revised date for PC" v={day(g.revised_pc)} note={g.approved_eot_days ? `${g.approved_eot_days} days on approved variations.` : undefined} /> : null}
            <Fact label="Forecast PC" v={day(g.forecast_pc)} />
            <Fact label={g.revised_pc ? "Against the revised date for PC" : "Against the contract date for PC"} v={delay} note={g.open_eots ? `${g.open_eots} EOT or delay notice${g.open_eots === 1 ? "" : "s"} open.` : undefined} />
          </View>
        </View>

        <Text style={s.band}>7. To sort out{d.to_sort_out.length ? ` (${d.to_sort_out.length})` : ""}</Text>
        {sort.length === 0 ? <Text style={[s.small, { padding: 5 }]}>Nothing open.</Text> : null}
        {sort.map((t, i) => (
          <View key={i} style={s.row} wrap={false}>
            <Text style={[{ width: "16%" }, s.bold]}>{t.area}</Text>
            <Text style={{ width: "70%" }}>{brief(t.item, 92)}</Text>
            <Text style={[s.num, { width: "14%" }]}>{t.amount === null ? "" : money(t.amount)}</Text>
          </View>
        ))}
        {d.to_sort_out.length > sort.length ? <Text style={[s.small, { paddingHorizontal: 5, paddingTop: 2 }]}>{d.to_sort_out.length - sort.length} more in Holdpoint, under Questions carried forward.</Text> : null}

        {d.ca ? (
          <View>
            <Text style={s.band}>8. Against the CA&apos;s report: {d.ca.matched} of {d.ca.rows} figures match</Text>
            {diffs.map((x, i) => (
              <View key={i} style={s.row} wrap={false}>
                <View style={{ width: "52%" }}>
                  <Text>{x.figure}</Text>
                  <Text style={s.small}>{brief(`${x.cause.replace(/_/g, " ")}${x.explanation ? `: ${x.explanation}` : ""}`, 80)}</Text>
                </View>
                <Text style={[s.num, { width: "16%" }]}>{x.percent ? pctText(x.ours) : money(x.ours)}</Text>
                <Text style={[s.num, { width: "16%" }]}>{x.percent ? pctText(x.theirs) : money(x.theirs)}</Text>
                <Text style={[s.num, { width: "16%" }, neg(x.difference)]}>{x.difference === null ? "" : x.percent ? `${x.difference.toFixed(2)} pts` : money(x.difference)}</Text>
              </View>
            ))}
            {d.ca.differences.length > diffs.length ? <Text style={[s.small, { paddingHorizontal: 5, paddingTop: 2 }]}>{d.ca.differences.length - diffs.length} more differences in Holdpoint.</Text> : null}
          </View>
        ) : null}
        <Footer d={d} />
      </Page>
    </Document>
  );
}
