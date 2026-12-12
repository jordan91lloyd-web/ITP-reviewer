// ─── MCP errors ───────────────────────────────────────────────────────────────
// ToolError: an expected, user-facing failure ("that project doesn't exist").
// ProcoreApiError: a non-2xx from Procore, with enough context to explain it.
// describeError(): turns either (or anything else) into a message Claude can
// act on — what went wrong and what to do next.

export class ToolError extends Error {
  constructor(message: string, readonly hint?: string) {
    super(message);
    this.name = "ToolError";
  }
}

export class ProcoreApiError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    readonly detail: string,
  ) {
    super(`Procore ${method} ${path} returned ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "ProcoreApiError";
  }
}

/** Pulls a short, readable reason out of a Procore error body. */
export function extractProcoreDetail(body: string): string {
  const text = body.trim();
  if (!text) return "";
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of ["message", "error", "errors", "reason"]) {
      const v = j[key];
      if (v === undefined || v === null) continue;
      parts.push(typeof v === "string" ? v : JSON.stringify(v));
    }
    if (parts.length) return parts.join(" — ").slice(0, 600);
  } catch {
    // not JSON — fall through
  }
  // HTML error pages are noise; keep a short plain-text excerpt only.
  if (text.startsWith("<")) return "";
  return text.slice(0, 300);
}

const STATUS_HINTS: Record<number, string> = {
  400: "The request was malformed — check parameter names and types against describe_procore_endpoint.",
  401: "The Procore session for this account has expired. Log in to Holdpoint (itp-reviewer.vercel.app) with this Procore account, then retry.",
  403: "This Procore account does not have permission for that. It needs the right permission in Procore for this tool/project.",
  404: "Not found — check the ids (project, inspection, template…) belong to this company and project.",
  422: "Procore rejected the values — see the detail for which field.",
  429: "Procore is rate-limiting this account. Wait a minute and retry, or narrow the request.",
};

export function describeError(err: unknown): string {
  if (err instanceof ToolError) {
    return err.hint ? `${err.message}\nHint: ${err.hint}` : err.message;
  }
  if (err instanceof ProcoreApiError) {
    const hint = STATUS_HINTS[err.status] ?? (err.status >= 500 ? "Procore had a server error — retry shortly." : "");
    return `${err.message}${hint ? `\nHint: ${hint}` : ""}`;
  }
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return "Procore did not respond in time. Retry, or narrow the request (fewer pages / a filter).";
    }
    return err.message;
  }
  return String(err);
}
