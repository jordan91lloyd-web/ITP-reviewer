// ─── MCP tool catalog ────────────────────────────────────────────────────────
// Plain-JSON description of every registered MCP tool, for the dashboard's
// Claude Tools tab. Built from the live registry so the page can never drift
// from what Claude actually sees.

import { z } from "zod";
import type { ToolDef } from "./core/define-tool";
import { TOOL_GROUPS } from "./registry";

export interface CatalogInput {
  name: string;
  type: string;
  required: boolean;
  description: string;
}

export interface CatalogTool {
  name: string;
  title: string;
  kind: "read" | "write";
  description: string;
  inputs: CatalogInput[];
  /** Write tools only: most records one call may change. */
  max_items?: number;
  /** Write tools only: hard-to-undo change. */
  destructive?: boolean;
}

export interface CatalogGroup {
  group: string;
  tools: CatalogTool[];
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};

/** Short human type label, e.g. "string", "number[]", "one of: a | b". */
export function typeLabel(s: JsonSchema | undefined): string {
  if (!s) return "any";
  if (s.enum) return s.enum.map(String).join(" | ");
  if (s.const !== undefined) return String(s.const);
  const alts = s.anyOf ?? s.oneOf;
  if (alts) {
    const labels = [...new Set(alts.filter((a) => a.type !== "null").map(typeLabel))];
    return labels.join(" or ") || "any";
  }
  const t = Array.isArray(s.type) ? s.type.filter((x) => x !== "null")[0] : s.type;
  if (t === "array") return `${typeLabel(s.items)}[]`;
  if (t === "integer") return "number";
  return t ?? "any";
}

function inputsOf(def: ToolDef): CatalogInput[] {
  let schema: JsonSchema;
  try {
    schema = z.toJSONSchema(def.input, { io: "input", unrepresentable: "any" }) as JsonSchema;
  } catch {
    // Fall back to field names only rather than failing the whole page.
    return Object.keys(def.input.shape).map((name) => ({ name, type: "any", required: false, description: "" }));
  }
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {}).map(([name, prop]) => ({
    name,
    type: typeLabel(prop),
    required: required.has(name),
    description: prop.description ?? "",
  }));
}

function toCatalogTool(def: ToolDef): CatalogTool {
  const base: CatalogTool = {
    name: def.name,
    title: def.title,
    kind: def.kind,
    description: def.description,
    inputs: inputsOf(def),
  };
  if (def.kind === "write") {
    base.max_items = def.maxItems;
    base.destructive = def.destructive;
  }
  return base;
}

export function buildToolCatalog(groups = TOOL_GROUPS): CatalogGroup[] {
  return groups.map((g) => ({ group: g.group, tools: g.tools.map(toCatalogTool) }));
}
