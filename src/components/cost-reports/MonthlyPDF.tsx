// ─── Every job by month, on one landscape page ───────────────────────────────
// The same table as the tab's "All jobs by month" page: one metric, the months
// asked for, a total for the period and what is not yet counted. Figures come
// from monthlyActivity() in cost-report-store/portfolio.ts; nothing is worked
// out here beyond the period total.

import React from "react";
import { Document, Page, View, Text, StyleSheet } from "@react-pdf/renderer";
import type { MonthlyActivity, MonthlyMetric } from "@/lib/cost-report-store/portfolio";

const C = { navy: "#1F3864", text: "#1A1A1A", muted: "#666666", rule: "#C9CED6", grey: "#F2F2F2", red: "#C00000" } as const;

const s = StyleSheet.create({
  page: { paddingTop: 26, paddingBottom: 36, paddingHorizontal: 28, fontSize: 7.5, fontFamily: "Helvetica", color: C.text },
  title: { fontSize: 14, fontFamily: "Helvetica-Bold", color: C.navy },
  sub: { fontSize: 8, color: C.muted, marginTop: 2 },
  head: { flexDirection: "row", paddingVertical: 3, paddingHorizontal: 4, borderBottomWidth: 0.8, borderBottomColor: C.navy, borderBottomStyle: "solid", marginTop: 10 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: C.rule, borderBottomStyle: "solid", paddingVertical: 3, paddingHorizontal: 4 },
  th: { fontSize: 7, color: C.muted, fontFamily: "Helvetica-Bold" },
  num: { textAlign: "right" },
  bold: { fontFamily: "Helvetica-Bold" },
  note: { fontSize: 7.5, color: C.muted, marginTop: 6 },
  footer: { position: "absolute", bottom: 14, left: 28, right: 28, fontSize: 7, color: C.muted, flexDirection: "row", justifyContent: "space-between" },
});

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthShort = (m: string) => `${SHORT[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(2, 4)}`;
const day = (iso: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso); return m ? `${Number(m[3])} ${SHORT[Number(m[2]) - 1]} ${m[1]}` : iso; };
/** Whole dollars, brackets for negatives, a dash for nil. */
const money = (v: number) => { const n = Math.round(v); if (n === 0) return "-"; const t = Math.abs(n).toLocaleString("en-AU"); return n < 0 ? `(${t})` : t; };

export const MONTHLY_PDF_TEXT: Record<MonthlyMetric, { title: string; rule: string; pending: string }> = {
  invoiced: { title: "Invoiced to clients", rule: "Client claims by the month their period ends, up to the latest claim approved or submitted on each head contract.", pending: "Draft claims" },
  sub_claims: { title: "Claimed against us by subcontractors", rule: "Subcontractor invoices that are approved, by the month their period ends.", pending: "Not yet approved" },
  direct_costs: { title: "Direct costs", rule: "Supplier invoices and other direct costs that are not drafts, by their date.", pending: "In draft" },
};

export interface MonthlyPDFProps {
  data: MonthlyActivity;
  metrics: MonthlyMetric[];
  /** Months to print, oldest first. */
  months: string[];
  printed: string;
}

function MetricPage({ data, metric, months, printed }: { data: MonthlyActivity; metric: MonthlyMetric; months: string[]; printed: string }) {
  const text = MONTHLY_PDF_TEXT[metric];
  const pendingOf = (p: MonthlyActivity["projects"][number]) => (metric === "invoiced" ? p.draft_claims : metric === "sub_claims" ? p.pending_invoices : p.draft_direct_costs);
  const W = { name: 150, month: (786 - 150 - 54 - 54) / Math.max(months.length, 1), total: 54, pending: 54 };
  const sum = (by: Record<string, number>) => months.reduce((t, m) => t + (by[m] ?? 0), 0);
  const notKnown = data.not_known[metric];
  const earlierDrafts = metric === "invoiced" ? data.projects.reduce((t, p) => t + p.earlier_drafts_counted, 0) : 0;
  const asAt = data.projects.map((p) => p.as_at).sort();
  const cell = (v: number | null, bold = false) => (
    <Text style={[s.num, { width: W.month }, bold ? s.bold : {}, v !== null && v < 0 ? { color: C.red } : {}, v === 0 ? { color: C.muted } : {}]}>{v === null ? "n/k" : money(v)}</Text>
  );
  return (
    <Page size="A4" orientation="landscape" style={s.page}>
      <Text style={s.title}>All jobs by month: {text.title.toLowerCase()}</Text>
      <Text style={s.sub}>
        {monthShort(months[0])} to {monthShort(months[months.length - 1])}. Whole dollars, ex GST. {text.rule}
      </Text>
      <View style={s.head}>
        <Text style={[s.th, { width: W.name }]}>Project</Text>
        {months.map((m) => (
          <Text key={m} style={[s.th, s.num, { width: W.month }]}>{monthShort(m)}</Text>
        ))}
        <Text style={[s.th, s.num, { width: W.total }]}>Period total</Text>
        <Text style={[s.th, s.num, { width: W.pending }]}>{text.pending}</Text>
      </View>
      {data.projects.map((p) => {
        const by = p[metric];
        const pending = pendingOf(p);
        return (
          <View key={p.project_id} style={s.row} wrap={false}>
            <Text style={{ width: W.name }}>{p.project_name.length > 38 ? `${p.project_name.slice(0, 37)}...` : p.project_name}</Text>
            {months.map((m) => <React.Fragment key={m}>{cell(by === null ? null : (by[m] ?? 0))}</React.Fragment>)}
            <Text style={[s.num, s.bold, { width: W.total }]}>{by === null ? "n/k" : money(sum(by))}</Text>
            <Text style={[s.num, { width: W.pending, color: C.muted }]}>{pending === null ? "n/k" : money(pending)}</Text>
          </View>
        );
      })}
      <View style={[s.row, { backgroundColor: C.grey, borderBottomWidth: 0.8, borderBottomColor: C.navy }]}>
        <Text style={[s.bold, { width: W.name }]}>All jobs</Text>
        {months.map((m) => <React.Fragment key={m}>{cell(data.totals[metric][m] ?? 0, true)}</React.Fragment>)}
        <Text style={[s.num, s.bold, { width: W.total }]}>{money(sum(data.totals[metric]))}</Text>
        <Text style={[s.num, s.bold, { width: W.pending }]}>{money(data.projects.reduce((t, p) => t + (pendingOf(p) ?? 0), 0))}</Text>
      </View>
      <Text style={s.note}>
        &quot;{text.pending}&quot; is in Procore but not counted in the months.
        {earlierDrafts > 0 ? ` ${earlierDrafts} earlier claims still marked draft in Procore are counted, because a later claim was approved on top of them and each contract's claims add up to its approved total to date.` : ""}
        {notKnown.length > 0 ? ` n/k = not known: the register was not read in full for ${notKnown.join(", ")}, so they are left out of the totals.` : ""}
      </Text>
      <View style={s.footer} fixed>
        <Text>Holdpoint cost reports. From each job&apos;s newest capture of Procore ({asAt.length ? (asAt[0].slice(0, 10) === asAt[asAt.length - 1].slice(0, 10) ? day(asAt[0]) : `${day(asAt[0])} to ${day(asAt[asAt.length - 1])}`) : "none"}).</Text>
        <Text>Printed {printed}</Text>
      </View>
    </Page>
  );
}

export function MonthlyPDF({ data, metrics, months, printed }: MonthlyPDFProps) {
  return (
    <Document title="All jobs by month" author="Holdpoint">
      {metrics.map((m) => <MetricPage key={m} data={data} metric={m} months={months} printed={printed} />)}
    </Document>
  );
}
