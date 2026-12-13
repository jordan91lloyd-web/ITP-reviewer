// ─── Scoring calibration run ─────────────────────────────────────────────────
// Re-scores a representative set of already-reviewed ITPs with the CURRENT
// scoring code (via the import route's dry_run mode — nothing is saved) and
// prints old vs new side by side.
//
//   npx tsx scripts/calibrate-scoring.ts            # pick a default set (~14)
//   npx tsx scripts/calibrate-scoring.ts --list     # show the set, don't run
//   npx tsx scripts/calibrate-scoring.ts <project_id>:<inspection_id> ...
//
// Needs the local dev server (npm run dev) and .env.local. Each review is a
// real Claude call (costs API usage, ~2–3 min each).

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { createClient } from "@supabase/supabase-js";

for (const l of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const BASE = process.env.HOLDPOINT_URL ?? "http://localhost:3010";
const COMPANY = process.env.FLEEK_COMPANY_ID!;
const CAMMERAY = 598134325775776; // 006 - 451 Miller Street Cammeray (structural reference set)

type Row = {
  id: string; procore_project_id: number; procore_inspection_id: number; inspection_title: string;
  reviewed_at: string; score: number; score_band: string;
  review_data: { inspection_header?: { tier?: string }; commercial_confidence?: { rating?: string } } | null;
};

const tierOf = (r: Row) => {
  const t = String(r.review_data?.inspection_header?.tier ?? "");
  return t.includes("1") ? "T1" : t.includes("2") ? "T2" : t.includes("3") ? "T3" : "?";
};

async function latestReviews(): Promise<Row[]> {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const rows: Row[] = [];
  for (let f = 0; ; f += 1000) {
    const { data, error } = await db
      .from("review_records")
      .select("id,procore_project_id,procore_inspection_id,inspection_title,reviewed_at,score,score_band,review_data")
      .eq("company_id", COMPANY).neq("score_band", "reset").order("id").range(f, f + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data as Row[]));
    if (data.length < 1000) break;
  }
  const latest = new Map<string, Row>();
  for (const r of rows) {
    const k = `${r.procore_project_id}:${r.procore_inspection_id}`;
    const c = latest.get(k);
    if (!c || r.reviewed_at > c.reviewed_at) latest.set(k, r);
  }
  return [...latest.values()].filter((r) => r.review_data);
}

/** A spread across tiers and quality: what "good" and "weak" look like today. */
function pickDefaultSet(all: Row[]): Row[] {
  const conf = (r: Row) => r.review_data?.commercial_confidence?.rating;
  const by = (pred: (r: Row) => boolean, sort: (a: Row, b: Row) => number, n: number) => all.filter(pred).sort(sort).slice(0, n);
  const desc = (a: Row, b: Row) => b.score - a.score;
  const asc = (a: Row, b: Row) => a.score - b.score;
  const picked = [
    ...by((r) => r.procore_project_id === CAMMERAY && tierOf(r) === "T1" && r.score >= 76 && r.score <= 84, desc, 4), // "good ~80" reference
    ...by((r) => tierOf(r) === "T1" && conf(r) === "high", desc, 2),                                                 // best structural
    ...by((r) => tierOf(r) === "T1" && r.score >= 60 && r.score <= 70, desc, 1),                                       // middling structural
    ...by((r) => tierOf(r) === "T1" && r.score < 40, asc, 1),                                                          // weak structural
    ...by((r) => tierOf(r) === "T2" && r.score >= 74, desc, 2),                                                        // good waterproofing
    ...by((r) => tierOf(r) === "T2" && r.score < 35, asc, 1),                                                          // weak waterproofing
    ...by((r) => tierOf(r) === "T3" && r.score >= 65, desc, 2),                                                        // good standard trade
    ...by((r) => tierOf(r) === "T3" && r.score < 30, asc, 1),                                                          // weak standard trade
  ];
  const seen = new Set<string>();
  return picked.filter((r) => { const k = r.id; if (seen.has(k)) return false; seen.add(k); return true; });
}

async function procoreToken(): Promise<string> {
  const { getValidToken } = await import("../src/lib/token-store");
  const t = await getValidToken(COMPANY, process.env.MCP_PROCORE_USER_ID!);
  if (!t) throw new Error("No Procore token for MCP_PROCORE_USER_ID — log in to Holdpoint first.");
  return t;
}

(async () => {
  const args = process.argv.slice(2);
  const all = await latestReviews();
  let set: Row[];
  const explicit = args.filter((a) => /^\d+:\d+$/.test(a));
  if (explicit.length) {
    const byKey = new Map(all.map((r) => [`${r.procore_project_id}:${r.procore_inspection_id}`, r]));
    set = explicit.map((k) => byKey.get(k)).filter((r): r is Row => !!r);
  } else {
    set = pickDefaultSet(all);
  }

  console.log(`Calibration set (${set.length}):`);
  for (const r of set) console.log(`  ${tierOf(r)}  old ${String(r.score).padStart(3)} ${r.score_band.padEnd(16)} conf=${r.review_data?.commercial_confidence?.rating ?? "-"}  ${r.inspection_title}  [${r.procore_project_id}:${r.procore_inspection_id}]`);
  if (args.includes("--list")) return;

  const token = await procoreToken();
  const results: Array<Record<string, unknown>> = [];
  for (const [i, r] of set.entries()) {
    process.stdout.write(`\n[${i + 1}/${set.length}] ${r.inspection_title} … `);
    const t0 = Date.now();
    try {
      const res = await fetch(`${BASE}/api/procore/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `procore_access_token=${token}` },
        body: JSON.stringify({ project_id: r.procore_project_id, inspection_id: r.procore_inspection_id, company_id: Number(COMPANY), dry_run: true }),
        signal: AbortSignal.timeout(600_000),
      });
      const j = await res.json();
      if (!res.ok || !j.success) throw new Error(j.error ?? `HTTP ${res.status}`);
      const n = j.result;
      const states = Object.fromEntries(Object.entries(n.dimension_assessment ?? {}).map(([k, v]) => [k.slice(0, 2), (v as { state: string }).state]));
      results.push({
        itp: r.inspection_title, project: r.procore_project_id, inspection: r.procore_inspection_id, tier: tierOf(r),
        old_score: r.score, old_band: r.score_band, new_score: n.total_score, new_band: n.score_band,
        delta: n.total_score - r.score, states, cap: n.score_cap_note ?? null, confidence: n.commercial_confidence?.rating,
        reasons: n.dimension_assessment, explanation: n.score_breakdown?.scoring_explanation, model_reported_total: n.model_reported_total,
      });
      console.log(`old ${r.score} → new ${n.total_score} (${n.score_band}) ${JSON.stringify(states)} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    } catch (err) {
      results.push({ itp: r.inspection_title, error: err instanceof Error ? err.message : String(err) });
      console.log(`ERROR: ${err instanceof Error ? err.message : err}`);
    }
  }

  mkdirSync("calibration", { recursive: true });
  const file = `calibration/scoring-v2-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`;
  writeFileSync(file, JSON.stringify(results, null, 2));
  console.log(`\nSaved ${file}`);
  console.log("\nSummary (old → new):");
  for (const r of results) {
    if (r.error) { console.log(`  ERROR  ${r.itp}: ${r.error}`); continue; }
    console.log(`  ${r.tier}  ${String(r.old_score).padStart(3)} → ${String(r.new_score).padStart(3)}  ${String(r.new_band).padEnd(16)} ${r.itp}${r.cap ? "  [capped]" : ""}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
