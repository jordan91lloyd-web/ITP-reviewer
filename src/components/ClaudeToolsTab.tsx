"use client";

// ─── Claude Tools tab ─────────────────────────────────────────────────────────
// Shows every tool the Holdpoint MCP server gives Claude, from the live
// registry (/api/mcp-tools), and how to connect Claude to it.

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Copy, Check, Search, PenLine, Eye, Plug } from "lucide-react";
import type { CatalogGroup, CatalogTool } from "@/lib/mcp/catalog";

interface CatalogResponse {
  server_url: string;
  oauth_client_id: string | null;
  version: string;
  counts: { total: number; read: number; write: number };
  groups: CatalogGroup[];
}

type KindFilter = "all" | "read" | "write";

function KindBadge({ kind, target }: { kind: "read" | "write"; target?: "procore" | "holdpoint" }) {
  const write = kind === "write";
  return (
    <span
      className="inline-flex items-center gap-1 shrink-0"
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: "2px 8px",
        borderRadius: 999,
        backgroundColor: write ? "var(--hp-significant-bg)" : "var(--hp-compliant-bg)",
        color: write ? "var(--hp-significant)" : "var(--hp-compliant)",
      }}
    >
      {write ? <PenLine className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
      {write ? (target === "holdpoint" ? "Saves to Holdpoint" : "Writes to Procore") : "Read only"}
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        // navigator.clipboard is missing outside secure contexts (e.g. LAN http).
        if (!navigator.clipboard) return;
        navigator.clipboard.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => {},
        );
      }}
      className="inline-flex items-center gap-1"
      style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, border: "1px solid var(--hp-border)", backgroundColor: "var(--hp-surface)", color: "var(--hp-text-secondary)", cursor: "pointer" }}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/**
 * First sentence of a description, for the collapsed summary line. Splits at a
 * full stop followed by a capital letter, so "e.g. 'Handover'" doesn't cut it
 * short. No regex lookbehind: older Safari can't parse it.
 */
function firstSentence(text: string): string {
  const m = /\.\s+(?=[A-Z])/.exec(text);
  return m ? text.slice(0, m.index + 1) : text;
}

function ToolCard({ tool, open, onToggle }: { tool: CatalogTool; open: boolean; onToggle: () => void }) {
  const panelId = `tool-${tool.name}`;
  return (
    <div style={{ border: "1px solid var(--hp-border)", borderRadius: 8, backgroundColor: "var(--hp-surface)" }}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="w-full text-left flex items-start gap-2"
        style={{ padding: "10px 12px", background: "none", border: "none", cursor: "pointer" }}
      >
        {open
          ? <ChevronDown className="h-4 w-4 mt-0.5 shrink-0" style={{ color: "var(--hp-text-muted)" }} />
          : <ChevronRight className="h-4 w-4 mt-0.5 shrink-0" style={{ color: "var(--hp-text-muted)" }} />}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)" }}>{tool.title}</span>
            <code style={{ fontSize: 12, color: "var(--hp-text-muted)" }}>{tool.name}</code>
            <KindBadge kind={tool.kind} target={tool.target} />
          </div>
          {!open && (
            <div style={{ fontSize: 13, color: "var(--hp-text-secondary)", marginTop: 2 }}>{firstSentence(tool.description)}</div>
          )}
        </div>
      </button>

      {open && (
        <div id={panelId} style={{ padding: "0 12px 12px 36px" }}>
          <p style={{ fontSize: 13, color: "var(--hp-text-secondary)", whiteSpace: "pre-line", lineHeight: 1.5 }}>
            {tool.description}
          </p>

          {tool.kind === "write" && tool.target === "holdpoint" && (
            <p style={{ fontSize: 12, color: "var(--hp-significant)", marginTop: 8 }}>
              Saves to Holdpoint only: Procore is read, never changed. Works in two steps: the first call only previews what will
              be saved, and Claude is told to show you the preview and ask before saving. What was saved is read back and logged
              in the audit trail.
            </p>
          )}
          {tool.kind === "write" && tool.target !== "holdpoint" && (
            <p style={{ fontSize: 12, color: "var(--hp-significant)", marginTop: 8 }}>
              Writes in two steps: the first call only previews the change, and Claude is told to show you the preview and ask
              before making it. At most {tool.max_items} records per call
              {tool.destructive ? "; this change is hard to undo." : "."} Every change is read back from Procore and logged in the audit trail.
            </p>
          )}

          {tool.inputs.length > 0 && (
            <table className="w-full" style={{ marginTop: 10, fontSize: 12, borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ color: "var(--hp-text-muted)", textAlign: "left" }}>
                  <th style={{ padding: "4px 8px 4px 0", fontWeight: 500 }}>Input</th>
                  <th style={{ padding: "4px 8px", fontWeight: 500 }}>Type</th>
                  <th style={{ padding: "4px 0 4px 8px", fontWeight: 500 }}>What it is</th>
                </tr>
              </thead>
              <tbody>
                {tool.inputs.map((inp) => (
                  <tr key={inp.name} style={{ borderTop: "1px solid var(--hp-border-light)", verticalAlign: "top" }}>
                    <td style={{ padding: "5px 8px 5px 0", whiteSpace: "nowrap" }}>
                      <code style={{ color: "var(--hp-text-primary)" }}>{inp.name}</code>
                      {inp.required && <span style={{ color: "var(--hp-critical)", marginLeft: 2 }} title="Required">*</span>}
                    </td>
                    <td style={{ padding: "5px 8px", color: "var(--hp-text-muted)", maxWidth: 220, wordBreak: "break-word" }}>{inp.type}</td>
                    <td style={{ padding: "5px 0 5px 8px", color: "var(--hp-text-secondary)" }}>{inp.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

export default function ClaudeToolsTab() {
  const [data, setData] = useState<CatalogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [openTools, setOpenTools] = useState<Set<string>>(new Set());

  useEffect(() => {
    fetch("/api/mcp-tools")
      .then(async (r) => {
        if (r.status === 401) throw new Error("Your Procore session has ended. Reload the page and connect to Procore again.");
        if (r.status === 403) throw new Error("You don't have access to this page.");
        if (!r.ok) throw new Error("Couldn't load the tool list.");
        return r.json();
      })
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, []);

  const groups = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.groups
      .map((g) => ({
        ...g,
        tools: g.tools.filter(
          (t) =>
            (kind === "all" || t.kind === kind) &&
            (!q || t.name.includes(q) || t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)),
        ),
      }))
      .filter((g) => g.tools.length > 0);
  }, [data, query, kind]);

  const visibleNames = groups.flatMap((g) => g.tools.map((t) => t.name));
  const allVisibleOpen = visibleNames.length > 0 && visibleNames.every((n) => openTools.has(n));

  const toggle = (name: string) =>
    setOpenTools((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  if (error) {
    return <div style={{ padding: 24, fontSize: 14, color: "var(--hp-critical)" }}>{error}</div>;
  }
  if (!data) {
    return <div style={{ padding: 24, fontSize: 14, color: "var(--hp-text-muted)" }}>Loading tools...</div>;
  }

  return (
    <div className="flex-1 overflow-y-auto" style={{ padding: "20px 24px" }}>
      <div className="max-w-5xl mx-auto flex flex-col gap-5">
        {/* Header */}
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: "var(--hp-warm-900)" }}>Claude Tools</h1>
          <p style={{ fontSize: 13, color: "var(--hp-text-secondary)", marginTop: 4 }}>
            What Claude can do in Procore through the Holdpoint connector. There are {data.counts.total} tools: {data.counts.read} read only
            and {data.counts.write} that write to Procore. Claude acts as you, so it only sees what your Procore account can see.
          </p>
        </div>

        {/* Connect */}
        <div style={{ border: "1px solid var(--hp-border)", borderRadius: 10, backgroundColor: "var(--hp-surface)", padding: 16 }}>
          <div className="flex items-center gap-2" style={{ fontSize: 14, fontWeight: 600, color: "var(--hp-text-primary)" }}>
            <Plug className="h-4 w-4" /> Connect Claude
          </div>
          <ol style={{ fontSize: 13, color: "var(--hp-text-secondary)", marginTop: 8, paddingLeft: 18, listStyle: "decimal", lineHeight: 1.7 }}>
            <li>In Claude (web or desktop), open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.</li>
            <li>
              Name it <b>HoldPoint</b> and paste this URL:
              <div className="flex items-center gap-2" style={{ marginTop: 4 }}>
                <code style={{ fontSize: 12, padding: "4px 8px", borderRadius: 6, backgroundColor: "var(--hp-bg)", border: "1px solid var(--hp-border-light)", color: "var(--hp-text-primary)" }}>
                  {data.server_url}
                </code>
                <CopyButton text={data.server_url} />
              </div>
            </li>
            {data.oauth_client_id && (
              <li>
                Open <b>Advanced settings</b> and paste this as the <b>OAuth Client ID</b> (leave the secret blank):
                <div className="flex items-center gap-2" style={{ marginTop: 4 }}>
                  <code style={{ fontSize: 12, padding: "4px 8px", borderRadius: 6, backgroundColor: "var(--hp-bg)", border: "1px solid var(--hp-border-light)", color: "var(--hp-text-primary)" }}>
                    {data.oauth_client_id}
                  </code>
                  <CopyButton text={data.oauth_client_id} />
                </div>
              </li>
            )}
            <li>Click <b>Connect</b> and approve with your Procore login. The connector then works in Claude on your phone too.</li>
            <li>Ask Claude something like &ldquo;which closed ITPs on my project haven&apos;t been reviewed?&rdquo;</li>
          </ol>
        </div>

        {/* Filters */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-1" style={{ minWidth: 220, border: "1px solid var(--hp-border)", borderRadius: 8, padding: "6px 10px", backgroundColor: "var(--hp-surface)" }}>
            <Search className="h-4 w-4" style={{ color: "var(--hp-text-muted)" }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tools"
              className="flex-1 outline-none"
              style={{ fontSize: 13, background: "transparent" }}
            />
          </div>
          <div className="flex items-center gap-1">
            {(["all", "read", "write"] as KindFilter[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                aria-pressed={kind === k}
                style={{
                  fontSize: 12,
                  padding: "5px 12px",
                  borderRadius: 6,
                  border: "none",
                  cursor: "pointer",
                  fontWeight: kind === k ? 500 : 400,
                  backgroundColor: kind === k ? "var(--hp-warm-100)" : "transparent",
                  color: kind === k ? "var(--hp-warm-800)" : "var(--hp-text-secondary)",
                }}
              >
                {k === "all" ? "All" : k === "read" ? "Read only" : "Writes"}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setOpenTools((prev) => {
                const next = new Set(prev);
                for (const n of visibleNames) {
                  if (allVisibleOpen) next.delete(n);
                  else next.add(n);
                }
                return next;
              })
            }
            style={{ fontSize: 12, color: "var(--hp-text-secondary)", background: "none", border: "none", cursor: "pointer" }}
          >
            {allVisibleOpen ? "Collapse all" : "Expand all"}
          </button>
        </div>

        {/* Tool groups */}
        {groups.length === 0 && (
          <div style={{ fontSize: 13, color: "var(--hp-text-muted)" }}>No tools match.</div>
        )}
        {groups.map((g) => (
          <section key={g.group}>
            <h2 style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, color: "var(--hp-text-muted)", marginBottom: 8 }}>
              {g.group} <span style={{ fontWeight: 400 }}>({g.tools.length})</span>
            </h2>
            <div className="flex flex-col gap-2">
              {g.tools.map((t) => (
                <ToolCard key={t.name} tool={t} open={openTools.has(t.name)} onToggle={() => toggle(t.name)} />
              ))}
            </div>
          </section>
        ))}

        <p style={{ fontSize: 11, color: "var(--hp-text-muted)", paddingBottom: 12 }}>Holdpoint MCP server v{data.version}</p>
      </div>
    </div>
  );
}
