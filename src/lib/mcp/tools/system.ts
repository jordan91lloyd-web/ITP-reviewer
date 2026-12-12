// ─── System tools: ping, whoami ──────────────────────────────────────────────

import { z } from "zod";
import { defineReadTool } from "../core/define-tool";
import { API_INDEX_INFO } from "../procore-api/api-index";

export const MCP_SERVER_VERSION = "0.3.0";

interface ProcoreMe { id: number; login: string; name: string }

export const systemTools = [
  defineReadTool({
    name: "ping",
    title: "Ping",
    description:
      "Health check. Confirms the Holdpoint MCP server is reachable and reports which Procore account this session acts as. Does not call Procore.",
    input: z.object({}),
    handler: async (_args, ctx) => ({
      status: "ok",
      server: "holdpoint",
      version: MCP_SERVER_VERSION,
      auth: ctx.authPath,
      procore_user_id: ctx.procoreUserId,
      company_id: ctx.companyId,
      procore_api_index: API_INDEX_INFO,
    }),
  }),

  defineReadTool({
    name: "whoami",
    title: "Who am I in Procore",
    description:
      "Returns the Procore user this session acts as (id, name, email) by asking Procore directly. Use it to confirm the connector is signed in as the right person before doing work.",
    input: z.object({}),
    handler: async (_args, ctx) => {
      const procore = await ctx.procore();
      const me = await procore.get<ProcoreMe>("/rest/v1.0/me");
      return {
        procore_user_id: me.id,
        name: me.name,
        email: me.login,
        company_id: ctx.companyId,
        auth: ctx.authPath,
      };
    },
  }),
];
