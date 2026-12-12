// ─── Procore API index: search + path matching ───────────────────────────────
// Backed by index.json, generated from Procore's OpenAPI docs by
// scripts/build-procore-api-index.ts. Lets Claude discover any of ~3,200
// Procore operations, and lets procore_get validate that a path is a real,
// documented GET endpoint before calling it.

import rawIndex from "./index.json";

export interface ApiParam { n: string; in: "path" | "query"; r?: 1; d?: string; e?: string[] }
export interface ApiOperation {
  m: string;
  p: string;
  s: string;
  a: string;
  d?: string;
  q: ApiParam[];
  b?: string[];
  x?: 1;
}

interface RawIndex { generated_at: string; source_files: number; operations: ApiOperation[] }
const INDEX = rawIndex as unknown as RawIndex;

export const API_INDEX_INFO = {
  generatedAt: INDEX.generated_at,
  operationCount: INDEX.operations.length,
};

export function allOperations(): readonly ApiOperation[] {
  return INDEX.operations;
}

// ── Search ───────────────────────────────────────────────────────────────────

const STOP = new Set(["a", "an", "the", "of", "for", "to", "in", "on", "and", "or", "by", "with", "list", "get", "show", "all", "procore"]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[{}[\]/_\-.?,:()]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t));
}

function versionOf(path: string): number {
  const m = path.match(/^\/rest\/v(\d+)\.(\d+)/);
  return m ? Number(m[1]) * 100 + Number(m[2]) : 0;
}

export interface SearchOptions { method?: string; limit?: number; includeDeprecated?: boolean }

// Procore's API names things differently from its UI. Each query term also
// matches these tokens (scored slightly lower than an exact hit).
const SYNONYMS: Record<string, string[]> = {
  inspection: ["checklist", "list"],
  itp: ["checklist", "inspection"],
  template: ["list_template", "list template"],
  directory: ["user", "people", "person", "vendor"],
  team: ["user", "role", "people"],
  member: ["user", "people"],
  person: ["people", "user"],
  people: ["user", "person"],
  staff: ["user", "people"],
  contact: ["user", "people", "vendor"],
  subcontractor: ["vendor", "commitment"],
  contractor: ["vendor"],
  company: ["vendor"],
  diary: ["daily", "log"],
  photo: ["image"],
  document: ["folder", "file", "document"],
  defect: ["punch", "observation"],
  drawing: ["drawing", "revision"],
  spec: ["specification"],
};

function expand(term: string): Array<{ token: string; weight: number }> {
  const alts = (SYNONYMS[term] ?? []).flatMap((s) => tokenize(s)).filter((s) => s !== term);
  return [{ token: term, weight: 1 }, ...alts.map((token) => ({ token, weight: 0.8 }))];
}

/** Path with the version stripped, for collapsing v1.0/v1.1/… duplicates. */
function versionlessKey(op: ApiOperation): string {
  return `${op.m} ${op.p.replace(/^\/rest\/v\d+\.\d+/, "")}`;
}

export function searchOperations(query: string, opts: SearchOptions = {}): ApiOperation[] {
  const terms = tokenize(query);
  if (!terms.length) return [];
  const method = opts.method?.toUpperCase();
  const expanded = terms.map(expand);

  const scored: Array<{ op: ApiOperation; score: number }> = [];
  for (const op of INDEX.operations) {
    if (method && op.m !== method) continue;
    if (op.x && !opts.includeDeprecated) continue;
    const summary = tokenize(op.s);
    const area = tokenize(op.a);
    const pathTokens = tokenize(op.p.replace(/\{[^}]+\}/g, " ").replace(/^\/rest\/v\d+\.\d+/, ""));
    const desc = op.d ? tokenize(op.d) : [];

    let score = 0;
    let matched = 0;
    for (const alts of expanded) {
      let best = 0;
      for (const { token: t, weight } of alts) {
        let hit = 0;
        if (summary.includes(t)) hit = 4;
        else if (summary.some((w) => w.startsWith(t) || (t.length > 3 && t.startsWith(w)))) hit = 2;
        if (pathTokens.includes(t)) hit = Math.max(hit, 3);
        else if (pathTokens.some((w) => w.startsWith(t))) hit = Math.max(hit, 1.5);
        if (area.includes(t)) hit = Math.max(hit, 3);
        if (!hit && desc.includes(t)) hit = 1;
        best = Math.max(best, hit * weight);
      }
      if (best) matched++;
      score += best;
    }
    if (!matched) continue;

    // Strongly prefer operations that match every term.
    score *= (matched / terms.length) ** 2;
    // Prefer tight matches: penalise summary/path words the query didn't ask for.
    const extraSummary = Math.max(0, summary.length - matched);
    const extraPath = Math.max(0, pathTokens.length - matched - 1);
    score -= 0.25 * extraSummary + 0.2 * extraPath;
    if (op.m === "GET") score += 1;
    if (/^list /i.test(op.s)) score += 0.5;
    if (/filter.options|recycle.bin|\/sync$|_v\d|bulk/i.test(op.p)) score -= 2;
    scored.push({ op, score });
  }

  scored.sort((a, b) => b.score - a.score || versionOf(b.op.p) - versionOf(a.op.p));

  // Collapse the same endpoint across API versions (keep the highest-scoring,
  // then newest) so results show distinct capabilities.
  const seen = new Set<string>();
  const out: ApiOperation[] = [];
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 30);
  for (const { op } of scored) {
    const key = versionlessKey(op);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(op);
    if (out.length >= limit) break;
  }
  return out;
}

// ── Path matching ────────────────────────────────────────────────────────────

const compiled = new Map<string, RegExp>();
function templateRegex(template: string): RegExp {
  let re = compiled.get(template);
  if (!re) {
    const body = template
      .split("/")
      .map((seg) => (/^\{[^}]+\}$/.test(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("/");
    re = new RegExp(`^${body}$`);
    compiled.set(template, re);
  }
  return re;
}

/**
 * Finds the documented operation for a method + path. Accepts either the
 * template ("/rest/v1.0/projects/{project_id}/rfis") or a concrete path
 * ("/rest/v1.0/projects/123/rfis"). Prefers the most specific template
 * (most literal segments).
 */
export function matchOperation(method: string, path: string): ApiOperation | null {
  const m = method.toUpperCase();
  const clean = path.split("?")[0].replace(/\/+$/, "");
  let best: ApiOperation | null = null;
  let bestLiterals = -1;
  for (const op of INDEX.operations) {
    if (op.m !== m) continue;
    if (op.p === clean) return op;
    if (!templateRegex(op.p).test(clean)) continue;
    const literals = op.p.split("/").filter((s) => s && !s.startsWith("{")).length;
    if (literals > bestLiterals) {
      best = op;
      bestLiterals = literals;
    }
  }
  return best;
}

/** Compact representation for search results. */
export function summarizeOperation(op: ApiOperation) {
  return {
    method: op.m,
    path: op.p,
    summary: op.s,
    area: op.a,
    required: op.q.filter((p) => p.r && p.n !== "company_id").map((p) => p.n),
    key_filters: op.q
      .filter((p) => p.in === "query" && !p.r && !["page", "per_page", "view"].includes(p.n))
      .slice(0, 8)
      .map((p) => p.n),
    ...(op.x ? { deprecated: true } : {}),
  };
}

/** Full representation for describe_procore_endpoint. */
export function describeOperation(op: ApiOperation) {
  return {
    method: op.m,
    path: op.p,
    summary: op.s,
    description: op.d ?? null,
    area: op.a,
    deprecated: !!op.x,
    path_params: op.q.filter((p) => p.in === "path").map((p) => ({ name: p.n, description: p.d ?? null })),
    query_params: op.q
      .filter((p) => p.in === "query")
      .map((p) => ({ name: p.n, required: !!p.r, description: p.d ?? null, ...(p.e ? { allowed: p.e } : {}) })),
    ...(op.b ? { body_fields: op.b } : {}),
  };
}
