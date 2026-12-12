// ─── Generic Procore read layer ──────────────────────────────────────────────
// Gives Claude read access to ANY documented Procore GET endpoint without a
// dedicated tool per endpoint:
//   search_procore_api      → find the right endpoint
//   describe_procore_endpoint → see its parameters
//   procore_get             → call it (GET only, validated against the index)
// Writes are deliberately NOT generic — they need dedicated tools with
// preview/confirm (see docs/MCP-ARCHITECTURE.md).

import { z } from "zod";
import { defineReadTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { clampLimit, pickFields } from "../core/result";
import {
  describeOperation,
  matchOperation,
  searchOperations,
  summarizeOperation,
} from "../procore-api/api-index";

const MAX_PAGES = 20;

const queryValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]);

export const procoreApiTools = [
  defineReadTool({
    name: "search_procore_api",
    title: "Search the Procore API",
    description:
      "Searches Procore's full REST API (~3,200 operations: RFIs, submittals, drawings, documents, directory, vendors, daily logs, observations, punch, budgets, schedules, inspections/checklists, action plans…) and returns the best-matching endpoints. " +
      "Use this to find how to read something that no dedicated Holdpoint tool covers, then call procore_get. " +
      "Procore's API calls inspections 'checklists' (lists) and inspection templates 'list_templates'. Describe what you want in plain words, e.g. 'project RFIs', 'company users', 'drawing revisions'.",
    input: z.object({
      query: z.string().min(2).describe("Plain-language description of the data, e.g. 'project team users' or 'vendor insurance'."),
      method: z
        .enum(["GET", "POST", "PATCH", "PUT", "DELETE"])
        .optional()
        .describe("Limit to one HTTP method. Defaults to all; only GET endpoints can be called via procore_get."),
      limit: z.number().int().min(1).max(30).optional().describe("Max results (default 10)."),
    }),
    handler: async ({ query, method, limit }) => {
      const results = searchOperations(query, { method, limit: limit ?? 10 });
      return {
        query,
        results: results.map(summarizeOperation),
        next_step: results.length
          ? "Call describe_procore_endpoint for parameters, or procore_get with the path (fill in ids; {company_id} is filled automatically)."
          : "No matches. Try different words (e.g. 'checklist' for inspections, 'users' for people).",
      };
    },
  }),

  defineReadTool({
    name: "describe_procore_endpoint",
    title: "Describe a Procore API endpoint",
    description:
      "Returns the full parameter list (path params, query filters with allowed values, and request-body fields for writes) for one Procore endpoint found via search_procore_api.",
    input: z.object({
      path: z.string().describe("Endpoint path as returned by search_procore_api, e.g. '/rest/v1.0/projects/{project_id}/rfis'."),
      method: z.enum(["GET", "POST", "PATCH", "PUT", "DELETE"]).optional().describe("Defaults to GET."),
    }),
    handler: async ({ path, method }) => {
      const op = matchOperation(method ?? "GET", path);
      if (!op) {
        throw new ToolError(
          `No documented ${method ?? "GET"} endpoint matches ${path}.`,
          "Use search_procore_api to find the right path.",
        );
      }
      return describeOperation(op);
    },
  }),

  defineReadTool({
    name: "procore_get",
    title: "Read any Procore endpoint",
    description:
      "Calls a documented Procore GET endpoint as the signed-in user and returns the data. Read-only — it cannot change anything. " +
      "Pass a concrete path with ids filled in (e.g. '/rest/v1.0/projects/123/rfis'); {company_id} is filled automatically and company_id/Procore-Company-Id are always sent. " +
      "Use 'fields' to return only the attributes you need (keeps results small), 'query' for filters (e.g. {\"filters[status]\": \"open\"}), and 'pages' to fetch more than one page. " +
      "File/download URLs are never returned. Prefer a dedicated Holdpoint tool when one exists.",
    input: z.object({
      path: z.string().describe("Procore REST path starting with /rest/, ids filled in."),
      query: z.record(z.string(), queryValue).optional().describe("Query parameters / filters. Arrays become key[]=a&key[]=b."),
      fields: z
        .array(z.string())
        .max(40)
        .optional()
        .describe("Only return these attributes of each record, e.g. ['id','name','status','assignee.name']. Strongly recommended for list endpoints."),
      pages: z.number().int().min(1).max(MAX_PAGES).optional().describe("Pages to fetch for list endpoints (default 1)."),
      per_page: z.number().int().min(1).max(1000).optional().describe("Rows per page (default 100)."),
      limit: z.number().int().min(1).max(200).optional().describe("Max records to return to you (default 50, max 200)."),
    }),
    handler: async ({ path, query, fields, pages, per_page, limit }, ctx) => {
      const op = matchOperation("GET", path);
      if (!op) {
        throw new ToolError(
          `"${path}" is not a documented Procore GET endpoint.`,
          "Use search_procore_api to find the endpoint; procore_get only calls documented GET endpoints.",
        );
      }
      const procore = await ctx.procore();
      const page = await procore.getAllPages<unknown>(path, {
        query: query as Record<string, string | number | boolean | Array<string | number>> | undefined,
        perPage: per_page,
        maxPages: pages ?? 1,
      });

      const cap = clampLimit(limit);
      const isList = page.items.length !== 1 || /^list|\bindex$|^get .* list/i.test(op.s);
      const shaped = fields?.length ? page.items.map((i) => pickFields(i, fields)) : page.items;

      return {
        endpoint: { path: op.p, summary: op.s },
        request: { path, query: query ?? {} },
        ...(isList
          ? {
              fetched: page.items.length,
              returned: Math.min(page.items.length, cap),
              truncated: page.items.length > cap,
              may_have_more_pages: page.mayHaveMore,
              items: shaped.slice(0, cap),
            }
          : { data: shaped[0] ?? null }),
      };
    },
  }),
];
