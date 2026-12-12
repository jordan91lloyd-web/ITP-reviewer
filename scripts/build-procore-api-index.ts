// ─── Build the Procore API index for the MCP server ─────────────────────────
// Reads every OpenAPI file in docs/procore-api/procore-api-docs/openapi-raw and
// writes a compact index to src/lib/mcp/procore-api/index.json:
//   one entry per operation — method, path, summary, area, parameters, and the
//   top-level request-body fields for write operations.
//
// Run after refreshing the Procore docs:
//   npx tsx scripts/build-procore-api-index.ts

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";

const SRC = join(process.cwd(), "docs/procore-api/procore-api-docs/openapi-raw");
const OUT = join(process.cwd(), "src/lib/mcp/procore-api/index.json");
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

type Json = Record<string, unknown>;

interface Param { n: string; in: "path" | "query"; r?: 1; d?: string; e?: string[] }
interface Op {
  m: string;          // method (upper)
  p: string;          // path
  s: string;          // summary
  a: string;          // area (tag / file)
  d?: string;         // short description
  q: Param[];         // parameters
  b?: string[];       // request body fields (writes): "wrapper.field" or "field"
  x?: 1;              // deprecated
}

function clean(s: unknown, max: number): string {
  if (typeof s !== "string") return "";
  return s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")   // markdown links → text
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function resolveRef(doc: Json, ref: string): Json | undefined {
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = doc;
  for (const part of ref.slice(2).split("/")) cur = cur && typeof cur === "object" ? (cur as Json)[part] : undefined;
  return cur as Json | undefined;
}

function deref(doc: Json, v: unknown): Json | undefined {
  if (!v || typeof v !== "object") return undefined;
  const ref = (v as Json).$ref;
  return typeof ref === "string" ? resolveRef(doc, ref) : (v as Json);
}

function bodyFields(doc: Json, op: Json): string[] | undefined {
  const content = (deref(doc, op.requestBody)?.content ?? {}) as Json;
  const json = (content["application/json"] ?? content["multipart/form-data"]) as Json | undefined;
  const schema = deref(doc, json?.schema);
  const props = schema?.properties as Json | undefined;
  if (!props) return undefined;
  const out: string[] = [];
  for (const [k, v] of Object.entries(props)) {
    const inner = deref(doc, v)?.properties as Json | undefined;
    if (inner && Object.keys(inner).length) {
      for (const ik of Object.keys(inner).slice(0, 40)) out.push(`${k}.${ik}`);
    } else {
      out.push(k);
    }
  }
  return out.slice(0, 60);
}

const ops = new Map<string, Op>();
let files = 0;

for (const file of readdirSync(SRC).filter((f) => f.endsWith(".json")).sort()) {
  files++;
  const doc = JSON.parse(readFileSync(join(SRC, file), "utf8")) as Json;
  const area = file.replace(/\.json$/, "");
  for (const [rawPath, item] of Object.entries((doc.paths ?? {}) as Json)) {
    const path = decodeURIComponent(rawPath).split("?")[0];
    if (!path.startsWith("/rest/")) continue;
    const pathItem = item as Json;
    const sharedParams = (pathItem.parameters ?? []) as unknown[];
    for (const method of METHODS) {
      const op = pathItem[method] as Json | undefined;
      if (!op) continue;
      const key = `${method.toUpperCase()} ${path}`;
      if (ops.has(key)) continue;

      const params: Param[] = [];
      const seen = new Set<string>();
      for (const raw of [...sharedParams, ...((op.parameters ?? []) as unknown[])]) {
        const p = deref(doc, raw);
        if (!p || (p.in !== "path" && p.in !== "query")) continue;
        const name = String(p.name);
        if (seen.has(name) || name === "company_id" && p.in === "query") continue;
        seen.add(name);
        const schema = deref(doc, p.schema);
        const enums = Array.isArray(schema?.enum) ? (schema!.enum as unknown[]).map(String).slice(0, 12) : undefined;
        params.push({
          n: name,
          in: p.in as "path" | "query",
          ...(p.required ? { r: 1 as const } : {}),
          ...(clean(p.description, 120) ? { d: clean(p.description, 120) } : {}),
          ...(enums?.length ? { e: enums } : {}),
        });
      }

      const tags = op.tags as string[] | undefined;
      const entry: Op = {
        m: method.toUpperCase(),
        p: path,
        s: clean(op.summary, 120) || key,
        a: tags?.[0] ?? area,
        q: params,
      };
      const desc = clean(op.description, 220);
      if (desc && desc !== entry.s) entry.d = desc;
      if (method !== "get") {
        const b = bodyFields(doc, op);
        if (b?.length) entry.b = b;
      }
      if (op.deprecated) entry.x = 1;
      ops.set(key, entry);
    }
  }
}

const list = [...ops.values()].sort((a, b) => a.p.localeCompare(b.p) || a.m.localeCompare(b.m));
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ generated_at: new Date().toISOString().slice(0, 10), source_files: files, operations: list }));
const gets = list.filter((o) => o.m === "GET").length;
console.log(`Indexed ${list.length} operations (${gets} GET) from ${files} files → ${OUT}`);
