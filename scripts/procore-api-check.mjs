// ─── Procore API check ──────────────────────────────────────────────────────
// Lists every Procore endpoint Holdpoint's own code calls and says which are
// deprecated (and when Procore removes them), using the stored specification in
// docs/procore-api/procore-api-docs/openapi-raw.
//
//   node scripts/procore-api-check.mjs             check the code against the stored spec
//   node scripts/procore-api-check.mjs --refresh   first download Procore's current spec
//                                                  (public, no sign-in), say what changed,
//                                                  then check. Run `npm run build:procore-index` after.
//
// Run it when Procore's monthly "API Changelog" email arrives. It reads the spec
// only: it never calls the Procore API and changes nothing in Procore.

import fs from "node:fs";
import path from "node:path";

const RAW = path.join(process.cwd(), "docs/procore-api/procore-api-docs/openapi-raw");
const SITE = "https://developers.procore.com";
const METHODS = ["get", "post", "patch", "put", "delete"];
const CODE_DIRS = ["src/lib", "src/app"];
const SKIP = /\.test\.|[\\/]procore-api[\\/]index\.json$/;

function loadOps(dir) {
  const ops = new Map();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const doc = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const [p, item] of Object.entries(doc.paths ?? {})) {
      for (const m of METHODS) {
        const o = item[m];
        if (!o) continue;
        const params = [...(item.parameters ?? []), ...(o.parameters ?? [])].map((x) => x.name).filter(Boolean).sort();
        ops.set(`${m.toUpperCase()} ${p}`, { deprecated: !!o.deprecated, sunset: o["x-sunset"] ?? null, since: o["x-deprecated-at"] ?? null, params });
      }
    }
  }
  return ops;
}

async function getJson(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "docs-snapshot" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 2) throw new Error(`${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

async function refresh() {
  const before = loadOps(RAW);
  const groups = await getJson(`${SITE}/api/v1/resource_groups`);
  const version = (l) => parseFloat(l.split("version=rest_v")[1]);
  const built = new Map();
  let next = 0;
  // Each version is fetched on its own: the "latest" link keeps only the newest version of each call.
  async function worker() {
    while (next < groups.length) {
      const g = groups[next++];
      const links = g.links.filter((l) => !l.includes("version=latest")).sort((a, b) => version(b) - version(a));
      let merged = null;
      for (const l of links) {
        const doc = await getJson(SITE + l);
        if (!merged) merged = { ...doc, paths: {} };
        for (const [p, item] of Object.entries(doc.paths ?? {})) if (!(p in merged.paths)) merged.paths[p] = item;
      }
      if (merged) built.set(`${g.resource_name_id}.json`, merged);
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  // Write only after every download worked, so a failed run leaves the stored copy whole.
  for (const [name, doc] of built) fs.writeFileSync(path.join(RAW, name), JSON.stringify(doc, null, 1));
  for (const f of fs.readdirSync(RAW)) if (f.endsWith(".json") && !built.has(f)) fs.unlinkSync(path.join(RAW, f));

  const after = loadOps(RAW);
  const added = [...after.keys()].filter((k) => !before.has(k));
  const removed = [...before.keys()].filter((k) => !after.has(k));
  const newlyDeprecated = [...after].filter(([k, v]) => v.deprecated && before.has(k) && !before.get(k).deprecated);
  console.log(`Procore spec refreshed: ${built.size} resources, ${after.size} operations (${added.length} added, ${removed.length} removed, ${newlyDeprecated.length} newly deprecated).`);
  for (const k of removed) console.log(`  removed            ${k}`);
  for (const [k, v] of newlyDeprecated) console.log(`  newly deprecated   ${k}${v.sunset ? `  (removed ${v.sunset})` : ""}`);
  console.log("");
}

function codeUses() {
  const uses = new Map();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(e.name) && !SKIP.test(full)) {
        fs.readFileSync(full, "utf8").split(/\r?\n/).forEach((line, i) => {
          for (const m of line.matchAll(/\/rest\/v[0-9.]+\/[A-Za-z0-9_/${}.-]+/g)) {
            const p = m[0].replace(/\$\{[^}]*\}/g, "{}").replace(/\{[a-z_]+\}/g, "{}").replace(/[./]+$/, "");
            if (/\/\d+(\/|$)/.test(p)) continue; // an example path in a description
            if (!uses.has(p)) uses.set(p, []);
            uses.get(p).push(`${full.replace(/\\/g, "/")}:${i + 1}`);
          }
        });
      }
    }
  };
  CODE_DIRS.forEach(walk);
  return uses;
}

function check() {
  const ops = loadOps(RAW);
  const byShape = new Map();
  for (const [k, v] of ops) {
    const [m, p] = k.split(" ");
    const shape = p.replace(/\{[^}]*\}/g, "{}");
    if (!byShape.has(shape)) byShape.set(shape, []);
    byShape.get(shape).push({ method: m, path: p, ...v });
  }
  const uses = codeUses();
  const deprecated = [], unknown = [];
  let ok = 0;
  for (const [p, where] of [...uses].sort()) {
    // The code does not say which method it uses, so a path counts as deprecated only when its GET is
    // (Holdpoint reads far more than it writes), or when it has no GET and every method is deprecated.
    const hits = byShape.get(p);
    if (!hits) { unknown.push({ p, where }); continue; }
    const get = hits.find((h) => h.method === "GET");
    const dep = get ? (get.deprecated ? get : null) : hits.every((h) => h.deprecated) ? hits[0] : null;
    if (dep) deprecated.push({ p: `${dep.method} ${dep.path}`, sunset: dep.sunset, since: dep.since, where });
    else ok++;
  }
  console.log(`Holdpoint calls ${uses.size} Procore paths: ${ok} current, ${deprecated.length} deprecated, ${unknown.length} not in the spec.\n`);
  for (const d of deprecated.sort((a, b) => String(a.sunset ?? "9").localeCompare(String(b.sunset ?? "9")))) {
    console.log(`DEPRECATED  ${d.p}`);
    console.log(`            ${d.sunset ? `Procore removes it on ${d.sunset}` : "no removal date given"}${d.since ? ` (deprecated ${d.since})` : ""}`);
    console.log(`            used in ${d.where.join(", ")}\n`);
  }
  for (const u of unknown) console.log(`NOT IN SPEC ${u.p}\n            used in ${u.where.join(", ")}\n`);
}

if (process.argv.includes("--refresh")) await refresh();
check();
