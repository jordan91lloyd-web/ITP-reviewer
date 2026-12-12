// ─── Tool context ─────────────────────────────────────────────────────────────
// Built once per MCP request in /api/mcp/route.ts and handed to every tool.
// Carries who the call acts as and lazily creates a Procore client for them.

import { getValidToken } from "@/lib/token-store";
import { ProcoreClient } from "./procore-client";
import { ToolError } from "./errors";

export type AuthPath = "static-bearer" | "oauth";

export interface ToolIdentity {
  /** Procore user id this request acts as. Null if none could be resolved. */
  procoreUserId: string | null;
  authPath: AuthPath;
}

export interface ToolContext extends ToolIdentity {
  companyId: number;
  /** Procore client for the acting user (token fetched + refreshed on first use). */
  procore(): Promise<ProcoreClient>;
}

export function companyIdFromEnv(): number {
  const raw = process.env.FLEEK_COMPANY_ID;
  if (!raw || !Number.isFinite(Number(raw))) {
    throw new ToolError("FLEEK_COMPANY_ID is not configured on the server.");
  }
  return Number(raw);
}

export function createToolContext(identity: ToolIdentity): ToolContext {
  let client: Promise<ProcoreClient> | null = null;
  const companyId = companyIdFromEnv();

  return {
    ...identity,
    companyId,
    procore() {
      if (!client) {
        client = (async () => {
          if (!identity.procoreUserId) {
            throw new ToolError(
              identity.authPath === "static-bearer"
                ? "No Procore user to act as."
                : "This connector token has no Procore user recorded against it.",
              identity.authPath === "static-bearer"
                ? "Set MCP_PROCORE_USER_ID so the static bearer token has a pinned account."
                : "Disconnect and reconnect the Holdpoint connector in Claude.",
            );
          }
          const token = await getValidToken(String(companyId), identity.procoreUserId);
          if (!token) {
            throw new ToolError(
              `No valid Procore session for user ${identity.procoreUserId}.`,
              "Log in to Holdpoint (itp-reviewer.vercel.app) with that Procore account, then retry.",
            );
          }
          return new ProcoreClient(token, companyId);
        })();
        // Don't cache a failure — let the next call try again.
        client.catch(() => { client = null; });
      }
      return client;
    },
  };
}
