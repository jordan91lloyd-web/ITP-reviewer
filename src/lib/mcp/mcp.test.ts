import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/audit", () => ({
  AUDIT_ACTIONS: { MCP_WRITE: "mcp_write", MCP_WRITE_FAILED: "mcp_write_failed" },
  logAuditEvent: vi.fn(async () => {}),
}));
vi.mock("@/lib/token-store", () => ({ getValidToken: vi.fn(async () => "token") }));

import { logAuditEvent } from "@/lib/audit";
import { defineReadTool, defineWriteTool, registerTools, type McpServerArg } from "./core/define-tool";
import type { ToolContext } from "./core/context";
import { ALL_TOOLS } from "./registry";
import { buildToolCatalog, typeLabel } from "./catalog";
import { matchOperation, searchOperations } from "./procore-api/api-index";

process.env.MCP_CONFIRM_SECRET = "test-secret";

type Handler = (args: unknown) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

function fakeServer() {
  const tools = new Map<string, { config: Record<string, unknown>; handler: Handler }>();
  const server = {
    registerTool: (name: string, config: Record<string, unknown>, handler: Handler) => tools.set(name, { config, handler }),
  } as unknown as McpServerArg;
  return { server, tools };
}

const ctx: ToolContext = {
  authPath: "oauth",
  procoreUserId: "42",
  companyId: 598,
  procore: async () => {
    throw new Error("no Procore in tests");
  },
};

const parse = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0].text);

describe("registry", () => {
  it("has unique, snake_case tool names and descriptions on every input", () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of ALL_TOOLS) {
      expect(t.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(t.description.length).toBeGreaterThan(30);
      for (const [key, schema] of Object.entries(t.input.shape)) {
        if (t.name === "ping" || t.name === "whoami") continue;
        expect((schema as z.ZodTypeAny).description, `${t.name}.${key} needs .describe()`).toBeTruthy();
      }
    }
  });

  it("marks read tools read-only and write tools not", () => {
    const { server, tools } = fakeServer();
    registerTools(server, ctx, ALL_TOOLS);
    expect((tools.get("procore_get")!.config.annotations as Record<string, unknown>).readOnlyHint).toBe(true);
    expect((tools.get("create_inspections")!.config.annotations as Record<string, unknown>).readOnlyHint).toBe(false);
    expect(String(tools.get("create_inspections")!.config.description)).toContain("WRITES TO LIVE PROCORE");
  });
});

describe("tool catalog (Claude Tools tab)", () => {
  it("lists every registered tool once, with inputs and write limits", () => {
    const groups = buildToolCatalog();
    const tools = groups.flatMap((g) => g.tools);
    expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort());

    const create = tools.find((t) => t.name === "create_inspections")!;
    expect(create.kind).toBe("write");
    expect(create.max_items).toBeGreaterThan(0);
    expect(create.inputs.length).toBeGreaterThan(0);
    expect(create.inputs.every((i) => i.description && i.type)).toBe(true);
    expect(create.inputs.some((i) => i.required)).toBe(true);

    expect(tools.find((t) => t.name === "ping")!.inputs).toEqual([]);
    expect(JSON.parse(JSON.stringify(groups))).toEqual(groups); // plain JSON
  });

  it("labels types readably", () => {
    expect(typeLabel({ type: "integer" })).toBe("number");
    expect(typeLabel({ type: "array", items: { type: "string" } })).toBe("string[]");
    expect(typeLabel({ enum: ["a", "b"] })).toBe("a | b");
    expect(typeLabel({ anyOf: [{ type: "string" }, { type: "null" }] })).toBe("string");
    expect(typeLabel({ type: "array", items: { enum: ["rfi", "submittal"] } })).toBe("(rfi | submittal)[]");
  });

  it("lists the fields inside arrays of objects (write tools)", () => {
    const tools = buildToolCatalog().flatMap((g) => g.tools);
    const copy = tools.find((t) => t.name === "copy_documents")!;
    const names = copy.inputs.map((i) => i.name);
    expect(names).toContain("items");
    expect(names).toContain("items[].source_type");
    expect(copy.inputs.find((i) => i.name === "items[].source_type")!.required).toBe(true);
  });
});

describe("read tools", () => {
  it("never throw — errors come back as isError", async () => {
    const { server, tools } = fakeServer();
    registerTools(server, ctx, [
      defineReadTool({ name: "boom", title: "Boom", description: "Always fails for testing purposes.", input: z.object({}), handler: async () => { throw new Error("kaboom"); } }),
    ]);
    const res = await tools.get("boom")!.handler({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("kaboom");
  });
});

describe("write flow: preview → confirm → apply", () => {
  const apply = vi.fn(async () => ({ summary: "done", results: [], fully_confirmed: true }));
  const def = defineWriteTool({
    name: "set_thing",
    title: "Set thing",
    description: "Sets a thing for testing the write framework.",
    input: z.object({ id: z.number().describe("id"), value: z.string().describe("value") }),
    maxItems: 5,
    destructive: false,
    preview: async (args) => ({ summary: `set ${args.id}`, changes: args, blockers: args.value === "bad" ? ["bad value"] : [] }),
    apply,
  });

  beforeEach(() => {
    apply.mockClear();
    vi.mocked(logAuditEvent).mockClear();
  });

  it("previews without writing, then applies only with a matching token", async () => {
    const { server, tools } = fakeServer();
    registerTools(server, ctx, [def]);
    const call = tools.get("set_thing")!.handler;

    const preview = parse(await call({ id: 1, value: "a" }));
    expect(preview.phase).toBe("preview");
    expect(preview.nothing_written).toBe(true);
    expect(apply).not.toHaveBeenCalled();
    expect(typeof preview.confirm_token).toBe("string");

    // Changed arguments → rejected, nothing applied.
    const tampered = await call({ id: 1, value: "b", confirm_token: preview.confirm_token });
    expect(tampered.isError).toBe(true);
    expect(apply).not.toHaveBeenCalled();

    // Identical arguments → applied and audited.
    const applied = parse(await call({ id: 1, value: "a", confirm_token: preview.confirm_token }));
    expect(applied.phase).toBe("applied");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(logAuditEvent).toHaveBeenCalledTimes(1);
  });

  it("applies nothing when the same arguments now land on a different record", async () => {
    let latest = "report-v1";
    const applied = vi.fn(async (_args: { month: string }, _ctx: unknown, state?: string) => ({ summary: `done ${state}`, results: [], fully_confirmed: true }));
    const byMonth = defineWriteTool({
      name: "finalise_month",
      title: "Finalise month",
      description: "Marks the latest version of a month final, for testing the write framework.",
      input: z.object({ month: z.string().describe("month") }),
      maxItems: 1,
      destructive: false,
      state: async () => latest,
      preview: async (args) => ({ summary: `finalise ${args.month} (${latest})`, changes: { id: latest } }),
      apply: applied,
    });
    const { server, tools } = fakeServer();
    registerTools(server, ctx, [byMonth]);
    const call = tools.get("finalise_month")!.handler;

    const preview = parse(await call({ month: "2026-12" }));
    // A newer version is saved between the preview and the apply.
    latest = "report-v2";
    const stale = await call({ month: "2026-12", confirm_token: preview.confirm_token });
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toContain("previewed against");
    expect(applied).not.toHaveBeenCalled();

    // Previewed again, it applies to the record the preview showed, and apply is told which.
    const again = parse(await call({ month: "2026-12" }));
    const done = parse(await call({ month: "2026-12", confirm_token: again.confirm_token }));
    expect(done.phase).toBe("applied");
    expect(applied).toHaveBeenCalledTimes(1);
    expect(applied.mock.calls[0][2]).toBe("report-v2");
  });

  it("issues no token when the preview has blockers", async () => {
    const { server, tools } = fakeServer();
    registerTools(server, ctx, [def]);
    const preview = parse(await tools.get("set_thing")!.handler({ id: 1, value: "bad" }));
    expect(preview.confirm_token).toBeNull();
    expect(preview.blockers).toEqual(["bad value"]);
  });
});

describe("procore api index", () => {
  it("finds common endpoints", () => {
    const paths = (q: string) => searchOperations(q, { limit: 5 }).map((o) => `${o.m} ${o.p}`);
    expect(paths("project rfis")).toContain("GET /rest/v1.0/projects/{project_id}/rfis");
    expect(paths("company users directory")[0]).toBe("GET /rest/v1.3/companies/{company_id}/users");
    expect(paths("project team users")).toContain("GET /rest/v1.0/projects/{project_id}/users");
    expect(paths("inspection templates project").some((p) => p.includes("/checklist/list_templates"))).toBe(true);
  });

  it("matches concrete paths to documented GET operations only", () => {
    expect(matchOperation("GET", "/rest/v1.0/projects/123/rfis")?.p).toBe("/rest/v1.0/projects/{project_id}/rfis");
    expect(matchOperation("GET", "/rest/v1.0/projects/123/not_a_thing")).toBeNull();
    expect(matchOperation("GET", "/rest/v1.0/companies/598/checklist/list_templates")?.p).toBe(
      "/rest/v1.0/companies/{company_id}/checklist/list_templates",
    );
  });
});
