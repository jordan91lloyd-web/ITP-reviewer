// Fleek monthly cost report builder, command line.
//
//   node build-report.mjs <report.json> [--out <folder>] [--previous <last month's Fleek workbook.xlsx>] [--layout fleek|current|both]
//
// Reads the report.json the fleek-cost-report skill writes (see ../references/output-files.md)
// and writes the pack beside it. The layout itself is in build-pack.mjs, which Holdpoint
// also uses, so a report built here and one built in Holdpoint are laid out the same.

import fs from "node:fs";
import path from "node:path";
import { buildPack } from "./build-pack.mjs";

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const input = argv.find((a, i) => !a.startsWith("--") && !(i > 0 && argv[i - 1].startsWith("--")));
if (!input) {
  console.error("Usage: node build-report.mjs <report.json> [--out <folder>] [--previous <last month.xlsx>] [--layout fleek|current|both]");
  process.exit(1);
}
const R = JSON.parse(fs.readFileSync(input, "utf8").replace(/^\uFEFF/, ""));
const outDir = opt("out") ?? path.dirname(path.resolve(input));
fs.mkdirSync(outDir, { recursive: true });
const previousFile = opt("previous");

let pack;
try {
  pack = await buildPack(R, {
    layout: opt("layout") ?? "both",
    previous: previousFile ? fs.readFileSync(previousFile) : null,
    previousName: previousFile ? path.basename(previousFile) : undefined,
  });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const written = [];
for (const f of pack.files) {
  const file = path.join(outDir, f.name);
  fs.writeFileSync(file, f.buffer);
  written.push(file);
}
console.log(JSON.stringify({ written, ...pack.summary }, null, 2));
