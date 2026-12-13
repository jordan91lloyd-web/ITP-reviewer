// ─── Fix v1 band labels so they match their own score ───────────────────────
// Under scoring v1 Claude wrote its own band, and ~38% of reviews carry a band
// that doesn't match their score under the app's thresholds (85 / 70 / 50,
// scoreBand.ts) — e.g. a 62 labelled "minor gaps". This sets each band from
// the stored score. SCORES ARE NOT CHANGED. No Claude calls.
//
//   npx tsx scripts/fix-v1-score-bands.ts           # preview only
//   npx tsx scripts/fix-v1-score-bands.ts --apply   # save (backup written first)
//
// Updates review_records.score_band and review_data.score_band, and records the
// old label in review_data.band_corrected. Reset rows and v2+ reviews are skipped.
// Undo: restore score_band / review_data from the backup file in data/.

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { createClient } from "@supabase/supabase-js";
import { getScoreBand } from "../src/lib/scoreBand";

for (const l of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const APPLY = process.argv.includes("--apply");

type Row = { id: string; inspection_title: string; score: number; score_band: string; review_data: Record<string, any> | null };

async function main() {
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

  const rows: Row[] = [];
  for (let f = 0; ; f += 1000) {
    const { data, error } = await db
      .from("review_records")
      .select("id,inspection_title,score,score_band,review_data")
      .neq("score_band", "reset").order("id").range(f, f + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data as Row[]));
    if (data.length < 1000) break;
  }

  const changes = rows
    .filter((r) => r.review_data && !r.review_data.scoring_framework && typeof r.score === "number")
    .map((r) => ({ row: r, band: getScoreBand(r.score)! }))
    .filter((c) => c.band !== c.row.score_band);

  const tally = new Map<string, number>();
  for (const c of changes) {
    const k = `${c.row.score_band} → ${c.band}`;
    tally.set(k, (tally.get(k) ?? 0) + 1);
  }
  console.log(`Review records checked: ${rows.length}. Band labels to correct: ${changes.length}`);
  for (const [k, n] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);

  if (!APPLY) { console.log("\nPreview only — run with --apply to save."); return; }

  mkdirSync("data", { recursive: true });
  const backup = `data/band-fix-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(backup, JSON.stringify(changes.map((c) => ({ id: c.row.id, score_band: c.row.score_band, review_data: c.row.review_data }))));
  console.log(`\nBackup of original rows: ${backup}`);

  const at = new Date().toISOString();
  let ok = 0;
  for (const c of changes) {
    const rd = { ...c.row.review_data!, score_band: c.band, band_corrected: { from: c.row.score_band, at, reason: "v1 band did not match its own score (85/70/50)" } };
    const { error } = await db.from("review_records").update({ score_band: c.band, review_data: rd }).eq("id", c.row.id);
    if (error) console.error(`  FAILED ${c.row.id}: ${error.message}`);
    else ok++;
  }
  console.log(`Updated ${ok}/${changes.length}.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
