// ─── Tool definitions ─────────────────────────────────────────────────────────
// defineReadTool / defineWriteTool produce a ToolDef. registerTools() wires a
// list of ToolDefs onto the MCP server with:
//   • MCP annotations (read-only / destructive hints) set from the tool kind
//   • error capture — tools never throw to the client
//   • timing + structured logs
//   • for writes: the preview → confirm → apply flow and audit logging
//
// Tool handlers return plain data; this module turns it into MCP results.

import { z } from "zod";
import type { createMcpHandler } from "mcp-handler";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import type { ToolContext } from "./context";
import { describeError } from "./errors";
import { ResultWithImages, toolError, toolOk, toolOkWithImages, type ToolResult } from "./result";
import { issueConfirmToken, verifyConfirmToken } from "./write-guard";
import { claimConfirmToken } from "./used-tokens";

/** The `server` object handed to the createMcpHandler callback. */
export type McpServerArg = Parameters<Parameters<typeof createMcpHandler>[0]>[0];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObjectSchema = z.ZodObject<any>;

interface BaseToolSpec<S extends AnyObjectSchema> {
  /** snake_case verb_noun, e.g. list_inspections */
  name: string;
  title: string;
  /** What it returns, when to use it, and what it does NOT do. */
  description: string;
  input: S;
}

export interface ReadToolSpec<S extends AnyObjectSchema> extends BaseToolSpec<S> {
  handler: (args: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
}

export interface WritePreview {
  /** Human-readable one-line summary of the change, shown first to the user. */
  summary: string;
  /** Exactly what will be changed (records, fields, before/after). */
  changes: unknown;
  /** Problems found while planning. If non-empty, no confirm_token is issued. */
  blockers?: string[];
  /** Non-fatal notes for the user (e.g. "2 items already exist and will be skipped"). */
  warnings?: string[];
}

export interface WriteResult {
  summary: string;
  /** Per-record outcome, including read-back verification. */
  results: unknown;
  /** True only when every change was confirmed by reading Procore back. */
  fully_confirmed: boolean;
  /** Optional entity info for the audit log. */
  audit?: { project_id?: string; entity_type?: "inspection" | "project"; entity_id?: string; entity_name?: string };
}

export interface WriteToolSpec<S extends AnyObjectSchema> extends BaseToolSpec<S> {
  /** Max records one call may change — a blast-radius limit. */
  maxItems: number;
  /** True if the change deletes or overwrites data in a way that's hard to undo. */
  destructive: boolean;
  /**
   * What the tool changes. "procore" (default): live Procore data. "holdpoint":
   * only Holdpoint's own database; Procore is read, never changed.
   */
  target?: "procore" | "holdpoint";
  /**
   * Optional. Names the record the arguments resolve to right now (e.g. a
   * report id when the caller gave a month). It is signed into the
   * confirm_token and worked out again before apply: if the same arguments
   * would now land on a different record, nothing is written. Must NOT write.
   */
  state?: (args: z.infer<S>, ctx: ToolContext) => Promise<string>;
  /** Validate + resolve + describe the change. Must NOT write. */
  preview: (args: z.infer<S>, ctx: ToolContext) => Promise<WritePreview>;
  /** Perform the change, then read back to verify. Only called after a valid confirm_token. `state` is the checked value from `state()`, when the tool has one. */
  apply: (args: z.infer<S>, ctx: ToolContext, state?: string) => Promise<WriteResult>;
}

export type ToolDef =
  | ({ kind: "read" } & ReadToolSpec<AnyObjectSchema>)
  | ({ kind: "write" } & WriteToolSpec<AnyObjectSchema>);

export function defineReadTool<S extends AnyObjectSchema>(spec: ReadToolSpec<S>): ToolDef {
  return { kind: "read", ...(spec as unknown as ReadToolSpec<AnyObjectSchema>) };
}

export function defineWriteTool<S extends AnyObjectSchema>(spec: WriteToolSpec<S>): ToolDef {
  return { kind: "write", ...(spec as unknown as WriteToolSpec<AnyObjectSchema>) };
}

const WRITE_STEPS =
  "1) Call WITHOUT confirm_token → returns a preview of exactly what will change and a confirm_token. Nothing is written.\n" +
  "2) Show the preview to the user. Only if they agree, call again with the SAME arguments plus confirm_token.\n" +
  "Never invent or reuse a confirm_token; it is tied to these exact arguments and expires after 15 minutes.";
const WRITE_PROTOCOL = "\n\nWRITES TO LIVE PROCORE — two-step:\n" + WRITE_STEPS;
const HOLDPOINT_WRITE_PROTOCOL = "\n\nSAVES TO HOLDPOINT ONLY (Procore is read, never changed) — two-step:\n" + WRITE_STEPS;

function log(tool: string, ctx: ToolContext, phase: string, startedAt: number, extra = "") {
  const s = ctx.procoreStats?.();
  const usage = s ? ` procore=${s.calls} cached=${s.cacheHits}` : "";
  console.log(
    `[mcp:${tool}] ${phase} user=${ctx.procoreUserId ?? "none"} auth=${ctx.authPath} ${Date.now() - startedAt}ms${usage}${extra ? " " + extra : ""}`,
  );
}

function userKey(ctx: ToolContext) {
  return `${ctx.authPath}:${ctx.procoreUserId ?? "none"}`;
}

async function runRead(def: Extract<ToolDef, { kind: "read" }>, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const t0 = Date.now();
  try {
    const data = await def.handler(args as never, ctx);
    log(def.name, ctx, "ok", t0);
    return data instanceof ResultWithImages ? toolOkWithImages(data) : toolOk(data);
  } catch (err) {
    const msg = describeError(err);
    log(def.name, ctx, "error", t0, msg.split("\n")[0]);
    return toolError(msg);
  }
}

async function runWrite(def: Extract<ToolDef, { kind: "write" }>, rawArgs: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const t0 = Date.now();
  const { confirm_token, ...args } = rawArgs as { confirm_token?: string } & Record<string, unknown>;

  try {
    // ── Phase 1: preview ────────────────────────────────────────────────────
    if (!confirm_token) {
      // Read first: the token must name what the preview was drawn from.
      const state = def.state ? await def.state(args as never, ctx) : undefined;
      const preview = await def.preview(args as never, ctx);
      const blocked = (preview.blockers ?? []).length > 0;
      log(def.name, ctx, blocked ? "preview-blocked" : "preview", t0);
      return toolOk({
        phase: "preview",
        nothing_written: true,
        ...preview,
        confirm_token: blocked ? null : issueConfirmToken(def.name, userKey(ctx), args, Date.now(), state),
        next_step: blocked
          ? "Resolve the blockers, then preview again."
          : "Show this preview to the user. If they agree, call this tool again with the same arguments plus confirm_token.",
      });
    }

    // ── Phase 2: apply ──────────────────────────────────────────────────────
    const state = def.state ? await def.state(args as never, ctx) : undefined;
    const check = verifyConfirmToken(confirm_token, def.name, userKey(ctx), args, Date.now(), state);
    if (!check.ok) {
      log(def.name, ctx, "confirm-rejected", t0);
      return toolError(check.reason);
    }
    if ((await claimConfirmToken(confirm_token, def.name)) === "already_used") {
      log(def.name, ctx, "confirm-reused", t0);
      return toolError("This confirm_token has already been used, so nothing more was written. Run the tool again without confirm_token to get a fresh preview.");
    }

    const result = await def.apply(args as never, ctx, state);
    log(def.name, ctx, "applied", t0, `fully_confirmed=${result.fully_confirmed}`);
    void logAuditEvent({
      company_id: String(ctx.companyId),
      user_id: ctx.procoreUserId ?? "unknown",
      user_name: `MCP (${ctx.authPath})`,
      action: AUDIT_ACTIONS.MCP_WRITE,
      entity_type: result.audit?.entity_type,
      entity_id: result.audit?.entity_id,
      entity_name: result.audit?.entity_name,
      project_id: result.audit?.project_id,
      details: { tool: def.name, summary: result.summary, fully_confirmed: result.fully_confirmed, args },
    });
    return toolOk({ phase: "applied", ...result });
  } catch (err) {
    const msg = describeError(err);
    log(def.name, ctx, confirm_token ? "apply-error" : "preview-error", t0, msg.split("\n")[0]);
    if (confirm_token) {
      void logAuditEvent({
        company_id: String(ctx.companyId),
        user_id: ctx.procoreUserId ?? "unknown",
        user_name: `MCP (${ctx.authPath})`,
        action: AUDIT_ACTIONS.MCP_WRITE_FAILED,
        details: { tool: def.name, error: msg, args },
      });
    }
    return toolError(msg);
  }
}

export function registerTools(server: McpServerArg, ctx: ToolContext, defs: ToolDef[]) {
  const seen = new Set<string>();
  for (const def of defs) {
    if (seen.has(def.name)) throw new Error(`Duplicate MCP tool name: ${def.name}`);
    seen.add(def.name);

    if (def.kind === "read") {
      server.registerTool(
        def.name,
        {
          title: def.title,
          description: def.description,
          inputSchema: def.input,
          annotations: { title: def.title, readOnlyHint: true, openWorldHint: true },
        },
        async (args: unknown) => runRead(def, args, ctx),
      );
    } else {
      const input = def.input.extend({
        confirm_token: z
          .string()
          .optional()
          .describe("Omit to preview. Pass the token from the preview (with identical arguments) to apply."),
      });
      server.registerTool(
        def.name,
        {
          title: def.title,
          description: `${def.description}\nCapped at ${def.maxItems} record${def.maxItems === 1 ? "" : "s"} per call.${def.target === "holdpoint" ? HOLDPOINT_WRITE_PROTOCOL : WRITE_PROTOCOL}`,
          inputSchema: input,
          annotations: {
            title: def.title,
            readOnlyHint: false,
            destructiveHint: def.destructive,
            idempotentHint: false,
            openWorldHint: true,
          },
        },
        async (args: unknown) => runWrite(def, args as Record<string, unknown>, ctx),
      );
    }
  }
}
