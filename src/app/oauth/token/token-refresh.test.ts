import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";

// ── Minimal in-memory PostgREST stand-in for mcp_oauth_tokens ───────────────
type Row = Record<string, unknown>;
let rows: Row[] = [];
let rotatedAtColumnExists = true;
let insertFails = false;
let updateFails = false;
let updateCommitsThenErrors = false;
let deleteFails = false;
let selectFails = false;
let codes: Row[] = [];

function query(table: string) {
  let op: "select" | "update" | "delete" | "insert" = "select";
  let patch: Row = {};
  let returning = false;
  const preds: ((r: Row) => boolean)[] = [];
  const q: Record<string, unknown> = {};
  const run = () => {
    if (table === "mcp_oauth_codes") {
      const hit = codes.filter((r) => preds.every((p) => p(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, patch));
      return { data: op === "select" || returning ? hit.map((r) => ({ ...r })) : null, error: null };
    }
    if (table !== "mcp_oauth_tokens") return { data: null, error: null };
    if (op === "select" && selectFails) return { data: null, error: { message: "fetch failed" } };
    if (op === "update" && updateFails) return { data: null, error: { message: "timeout", code: "57014" } };
    if (op === "delete" && deleteFails) {
      deleteFails = false; // fail the next delete only
      return { data: null, error: { message: "timeout", code: "57014" } };
    }
    if (op === "update" && "rotated_at" in patch && !rotatedAtColumnExists) {
      return { data: null, error: { message: "column rotated_at does not exist", code: "PGRST204" } };
    }
    const hit = rows.filter((r) => preds.every((p) => p(r)));
    if (op === "delete") rows = rows.filter((r) => !hit.includes(r));
    if (op === "update") hit.forEach((r) => Object.assign(r, patch));
    if (op === "update" && updateCommitsThenErrors) return { data: null, error: { message: "fetch failed" } };
    return { data: op === "select" || returning ? hit.map((r) => ({ ...r })) : null, error: null };
  };
  Object.assign(q, {
    select: () => {
      if (op !== "select") returning = true;
      return q;
    },
    insert: async (row: Row) => {
      if (insertFails) return { error: { message: "insert failed" } };
      rows.push({ rotated_at: null, ...row });
      return { error: null };
    },
    update: (p: Row) => ((op = "update"), (patch = p), q),
    delete: () => ((op = "delete"), q),
    eq: (c: string, v: unknown) => (preds.push((r) => r[c] === v), q),
    is: (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), q),
    not: (c: string, _o: string, v: unknown) => (preds.push((r) => (r[c] ?? null) !== v), q),
    lt: (c: string, v: string) => (preds.push((r) => String(r[c]) < v), q),
    single: async () => {
      const { data } = run();
      const list = (data as Row[]) ?? [];
      return list.length === 1 ? { data: list[0], error: null } : { data: null, error: { message: "not one row" } };
    },
    maybeSingle: async () => {
      const { data, error } = run();
      if (error) return { data: null, error };
      const list = (data as Row[]) ?? [];
      return { data: list[0] ?? null, error: null };
    },
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
  });
  return q;
}

vi.mock("@/lib/mcp-oauth", () => ({
  validateClientId: (id: string) => id === "client-1",
  verifyPkce: () => true,
  generateToken: (() => {
    let n = 0;
    return () => `tok-${++n}`;
  })(),
  hashToken: (t: string) => createHash("sha256").update(t).digest("hex"),
  supabaseMcpClient: () => ({ from: (t: string) => query(t) }),
  logMcpRequest: () => {},
}));

let accessVerdict: "allowed" | "denied" | "unknown" = "allowed";
vi.mock("@/lib/access-policy", () => ({ userAccessCheck: async () => accessVerdict }));

import { POST } from "./route";

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const future = (s: number) => new Date(Date.now() + s * 1000).toISOString();

function refresh(token: string) {
  return POST(
    new Request("https://x/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: "client-1", refresh_token: token }).toString(),
    }) as never,
  );
}

beforeEach(() => {
  rotatedAtColumnExists = true;
  insertFails = false;
  updateFails = false;
  updateCommitsThenErrors = false;
  deleteFails = false;
  selectFails = false;
  accessVerdict = "allowed";
  codes = [];
  rows = [
    {
      access_token_hash: hash("A0"),
      refresh_token_hash: hash("R0"),
      client_id: "client-1",
      procore_user_id: "42",
      scope: null,
      expires_at: future(3600),
      refresh_expires_at: future(90 * 86400),
      rotated_at: null,
    },
  ];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("connector refresh rotation", () => {
  it("issues a new pair and leaves the old one in a short grace period", async () => {
    const res = await refresh("R0");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.refresh_token).toBeTruthy();
    const old = rows.find((r) => r.refresh_token_hash === hash("R0"))!;
    expect(old.rotated_at).toBeTruthy();
    expect(new Date(old.refresh_expires_at as string).getTime() - Date.now()).toBeLessThanOrEqual(61_000);
    // New refresh token lasts ~90 days.
    const fresh = rows.find((r) => r.refresh_token_hash === hash(body.refresh_token))!;
    expect(new Date(fresh.refresh_expires_at as string).getTime() - Date.now()).toBeGreaterThan(89 * 86400 * 1000);
  });

  it("honours ONE retry within the grace period, then the old token is dead", async () => {
    expect((await refresh("R0")).status).toBe(200);
    expect((await refresh("R0")).status).toBe(200); // lost-response retry
    expect(rows.some((r) => r.refresh_token_hash === hash("R0"))).toBe(false);
    const third = await refresh("R0");
    expect(third.status).toBe(400);
    expect((await third.json()).error).toBe("invalid_grant");
  });

  it("still rotates (with grace) before the migration adds rotated_at", async () => {
    rotatedAtColumnExists = false;
    const res = await refresh("R0");
    expect(res.status).toBe(200);
    const old = rows.find((r) => r.refresh_token_hash === hash("R0"))!;
    expect(new Date(old.refresh_expires_at as string).getTime() - Date.now()).toBeLessThanOrEqual(61_000);
  });

  it("a failed insert on the one allowed reuse keeps the old token usable", async () => {
    expect((await refresh("R0")).status).toBe(200);
    insertFails = true;
    expect((await refresh("R0")).status).toBe(500);
    insertFails = false;
    expect((await refresh("R0")).status).toBe(200); // the retry still gets its one reuse
    expect((await refresh("R0")).status).toBe(400);
  });

  it("a transient rotation failure changes nothing and asks the client to retry", async () => {
    updateFails = true;
    const res = await refresh("R0");
    expect(res.status).toBe(503);
    updateFails = false;
    expect(rows.find((r) => r.refresh_token_hash === hash("R0"))!.rotated_at).toBeNull();
    expect((await refresh("R0")).status).toBe(200);
  });

  it("an unknown access answer (slow Procore) doesn't break the refresh", async () => {
    accessVerdict = "unknown";
    expect((await refresh("R0")).status).toBe(200);
  });

  it("ends the chain when the user has been removed from the allowlist", async () => {
    accessVerdict = "denied";
    const res = await refresh("R0");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_grant");
    expect(rows).toHaveLength(0);
  });
});

describe("connector token endpoint: transient failures and code reuse", () => {
  it("a database error on the lookup asks Claude to retry instead of calling the token invalid", async () => {
    selectFails = true;
    const res = await refresh("R0");
    expect(res.status).toBe(503);
    selectFails = false;
    expect((await refresh("R0")).status).toBe(200);
  });

  it("a rotation that committed but reported an error still issues (no stranded token)", async () => {
    updateCommitsThenErrors = true;
    const res = await refresh("R0");
    expect(res.status).toBe(200);
    expect(rows.find((r) => r.refresh_token_hash === hash("R0"))!.rotated_at).toBeTruthy();
  });

  it("a failed claim on the one allowed reuse asks the client to retry instead of disconnecting it", async () => {
    expect((await refresh("R0")).status).toBe(200);
    const before = rows.length;
    deleteFails = true;
    const res = await refresh("R0");
    expect(res.status).toBe(503);
    expect(rows.length).toBe(before); // the pair issued for the failed claim was withdrawn
    expect((await refresh("R0")).status).toBe(200);
  });

  it("an authorization code can be exchanged only once, even concurrently", async () => {
    codes = [{
      code: "C1", client_id: "client-1", redirect_uri: "https://claude.ai/cb", code_challenge: "x",
      expires_at: future(600), used: false, procore_user_id: "42", scope: null,
    }];
    const exchange = () => POST(
      new Request("https://x/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code", client_id: "client-1", code: "C1",
          redirect_uri: "https://claude.ai/cb", code_verifier: "v",
        }).toString(),
      }) as never,
    );
    const statuses = (await Promise.all([exchange(), exchange()])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 400]);
  });
});
