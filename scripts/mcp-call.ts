// ─── Call the Holdpoint MCP server from the command line ─────────────────────
// For testing tools locally the same way Claude calls them (JSON-RPC over HTTP),
// using MCP_BEARER_TOKEN from .env.local (acts as MCP_PROCORE_USER_ID).
//
//   npx tsx scripts/mcp-call.ts list                       # list tools
//   npx tsx scripts/mcp-call.ts <tool> '<json args>'       # call a tool
//   MCP_URL=https://itp-reviewer.vercel.app/api/mcp npx tsx scripts/mcp-call.ts ping
//
// Defaults to http://localhost:3010/api/mcp. Prints the tool's text result.

import { readFileSync } from "fs";

for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

const url = process.env.MCP_URL ?? "http://localhost:3010/api/mcp";
const token = process.env.MCP_BEARER_TOKEN;
if (!token) throw new Error("MCP_BEARER_TOKEN is not set in .env.local");

async function rpc(method: string, params: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 500)}`);
  // Streamable HTTP may answer as SSE: take the last `data:` line.
  const dataLines = text.split(/\r?\n/).filter((l) => l.startsWith("data:"));
  const json = JSON.parse(dataLines.length ? dataLines[dataLines.length - 1].slice(5) : text);
  if (json.error) throw new Error(JSON.stringify(json.error));
  return json.result;
}

const [cmd = "list", rawArgs = "{}"] = process.argv.slice(2);

(async () => {
  if (cmd === "list") {
    const result = await rpc("tools/list", {});
    for (const t of result.tools) {
      const ro = t.annotations?.readOnlyHint ? "read " : "WRITE";
      console.log(`${ro}  ${t.name.padEnd(28)} ${String(t.description).split(/[.\n]/)[0]}`);
    }
    return;
  }
  const result = await rpc("tools/call", { name: cmd, arguments: JSON.parse(rawArgs) });
  if (result.isError) process.exitCode = 1;
  for (const c of result.content ?? []) {
    console.log(c.type === "image" ? `[image ${c.mimeType}, ${Math.round((c.data.length * 0.75) / 1024)} KB]` : c.text);
  }
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
