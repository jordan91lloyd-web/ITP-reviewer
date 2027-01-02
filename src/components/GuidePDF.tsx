// ─── GuidePDF ────────────────────────────────────────────────────────────────
// The Signal layout for reference documents: the ITP scoring guide and the
// fifteen discipline guides. One layout for all of them; the words come from
// lib/scoring-guide.ts. Rendered on the server with @react-pdf/renderer.
//
// The built-in Helvetica has no arrow character, so a situation and its result
// are set in two columns instead of being joined by "→".

import React from "react";
import { Document, Page, View, Text, Svg, Path, StyleSheet, Font, renderToBuffer } from "@react-pdf/renderer";
import type { GuideBlock, GuideDoc } from "@/lib/scoring-guide";

const C = {
  deep: "#06191D",
  petrol: "#0B3A42",
  ink: "#0B1D21",
  soft: "#51646A",
  line: "#D3DAD9",
  tint: "#EDF0EE",
  orange: "#FF5A1F",
  pale: "#D5E2E2",
};

const PAD = 44;

// Words are never split across lines.
Font.registerHyphenationCallback((word) => [word]);

const s = StyleSheet.create({
  page: { paddingTop: 84, paddingBottom: 62, paddingHorizontal: PAD, fontFamily: "Helvetica", fontSize: 9.5, lineHeight: 1.45, color: C.ink },
  band: { position: "absolute", top: 0, left: 0, right: 0, height: 56, backgroundColor: C.deep, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: PAD },
  brand: { flexDirection: "row", alignItems: "center" },
  name: { color: "#FFFFFF", fontFamily: "Helvetica-Bold", fontSize: 15, lineHeight: 1, marginLeft: 8 },
  small: { color: "#FFFFFF", fontSize: 7.5, lineHeight: 1, marginLeft: 8, marginTop: 3 },
  product: { color: C.pale, fontSize: 9 },
  title: { fontSize: 28, lineHeight: 1.05, letterSpacing: -0.6, color: C.ink },
  lead: { fontSize: 11, lineHeight: 1.45, color: C.soft, marginTop: 8, maxWidth: 430 },
  rule: { width: 44, height: 2, backgroundColor: C.orange, marginTop: 14, marginBottom: 4 },
  heading: { fontFamily: "Helvetica-Bold", fontSize: 11.5, color: C.petrol, borderTopWidth: 1, borderTopColor: C.line, paddingTop: 9, marginTop: 14, marginBottom: 5 },
  sub: { fontFamily: "Helvetica-Bold", marginTop: 5, marginBottom: 4 },
  text: { marginBottom: 5 },
  item: { flexDirection: "row", marginBottom: 3 },
  dash: { width: 8, height: 1.5, backgroundColor: C.orange, marginTop: 6, marginRight: 7 },
  itemText: { flex: 1 },
  table: { marginTop: 2, marginBottom: 6 },
  head: { flexDirection: "row", backgroundColor: C.tint, paddingVertical: 4, paddingHorizontal: 6 },
  headText: { fontFamily: "Helvetica-Bold", fontSize: 8, color: C.soft },
  row: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.line, paddingVertical: 5, paddingHorizontal: 6 },
  cell: { fontSize: 9, paddingRight: 8 },
  first: { fontFamily: "Helvetica-Bold", color: C.petrol },
  outcome: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.line, paddingVertical: 5 },
  when: { width: "58%", paddingRight: 12 },
  then: { width: "42%", fontFamily: "Helvetica-Bold", color: C.petrol },
  // Placed from the top (A4 is 842 pt high): with a line height on the page,
  // react-pdf does not draw a fixed footer placed from the bottom.
  footer: { position: "absolute", top: 797, left: PAD, right: PAD, borderTopWidth: 1, borderTopColor: C.line, paddingTop: 7, flexDirection: "row", justifyContent: "space-between" },
  footerText: { fontSize: 7.5, color: C.soft },
});

function Mark() {
  return (
    <Svg width={23} height={24} viewBox="0 0 92 96">
      <Path d="M0 62h24v34H0zM34 34h24v62H34z" fill="#FFFFFF" />
      <Path d="M68 0h24v96H68z" fill={C.orange} />
    </Svg>
  );
}

function Block({ block }: { block: GuideBlock }) {
  switch (block.kind) {
    case "heading":
      // Kept with what follows so a heading never sits alone at the foot of a page.
      return <Text style={s.heading} minPresenceAhead={40}>{block.text}</Text>;
    case "subheading":
      return <Text style={s.sub} minPresenceAhead={30}>{block.text}</Text>;
    case "text":
      return <Text style={s.text}>{block.text}</Text>;
    case "list":
      return (
        <View>
          {block.items.map((item, i) => (
            <View key={i} style={s.item} wrap={false}>
              <View style={s.dash} />
              <Text style={s.itemText}>{item}</Text>
            </View>
          ))}
        </View>
      );
    case "table":
      return (
        <View style={s.table}>
          <View style={s.head} fixed={false}>
            {block.head.map((h, i) => (
              <Text key={i} style={[s.headText, { width: `${block.widths[i]}%` }]}>{h}</Text>
            ))}
          </View>
          {block.rows.map((row, r) => (
            <View key={r} style={s.row} wrap={false}>
              {row.map((cell, i) => (
                <Text key={i} style={[s.cell, { width: `${block.widths[i]}%` }, i === 0 ? s.first : {}]}>{cell}</Text>
              ))}
            </View>
          ))}
        </View>
      );
    case "outcomes":
      return (
        <View style={s.table}>
          {block.rows.map((row, i) => (
            <View key={i} style={s.outcome} wrap={false}>
              {row.then ? (
                <>
                  <Text style={s.when}>{row.when}</Text>
                  <Text style={s.then}>{row.then}</Text>
                </>
              ) : (
                <Text style={{ width: "100%", color: C.soft }}>{row.when}</Text>
              )}
            </View>
          ))}
        </View>
      );
  }
}

export function GuidePDF({ doc, printed }: { doc: GuideDoc; printed: string }) {
  return (
    <Document title={doc.title} author="Signal Building Consultants">
      <Page size="A4" style={s.page}>
        <View style={s.band} fixed>
          <View style={s.brand}>
            <Mark />
            <View>
              <Text style={s.name}>Signal</Text>
              <Text style={s.small}>Building Consultants</Text>
            </View>
          </View>
          <Text style={s.product}>ITP Reviewer</Text>
        </View>

        <View style={s.footer} fixed>
          <Text style={s.footerText}>Signal Building Consultants  ·  {doc.footer}  ·  {printed}</Text>
          <Text style={s.footerText} render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>

        <Text style={s.title}>{doc.title}</Text>
        {doc.lead ? <Text style={s.lead}>{doc.lead}</Text> : null}
        <View style={s.rule} />

        {doc.blocks.map((block, i) => <Block key={i} block={block} />)}
      </Page>
    </Document>
  );
}

/** The finished PDF file for a guide. */
export async function renderGuidePdf(doc: GuideDoc): Promise<Uint8Array> {
  const printed = new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "Australia/Sydney" });
  return new Uint8Array(await renderToBuffer(<GuidePDF doc={doc} printed={printed} />));
}
