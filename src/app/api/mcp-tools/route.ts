// ─── GET /api/mcp-tools — catalog of the Holdpoint MCP tools ──────────────────
// Feeds the dashboard's Claude Tools tab: every tool Claude can call through
// /api/mcp, grouped by area, with inputs, plus the URL to connect Claude to.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { buildToolCatalog } from "@/lib/mcp/catalog";
import { MCP_SERVER_VERSION } from "@/lib/mcp/tools/system";

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "itp_reviews", "view");
  if (auth.error) return auth.error;

  const groups = buildToolCatalog();
  const tools = groups.flatMap((g) => g.tools);

  return NextResponse.json({
    server_url: process.env.MCP_SERVER_URL || `${request.nextUrl.origin}/api/mcp`,
    // Public OAuth client id (PKCE, no secret). The server has no dynamic
    // client registration, so Claude's "Add custom connector" needs it typed
    // in under Advanced settings.
    oauth_client_id: process.env.MCP_OAUTH_CLIENT_ID || null,
    version: MCP_SERVER_VERSION,
    counts: {
      total: tools.length,
      read: tools.filter((t) => t.kind === "read").length,
      write: tools.filter((t) => t.kind === "write").length,
    },
    groups,
  });
}
