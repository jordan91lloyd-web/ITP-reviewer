import { describe, expect, it } from "vitest";
import { capList, clampLimit, MAX_IMAGE_BASE64_CHARS, MAX_RESULT_CHARS, OMITTED, pickFields, ResultWithImages, sanitize, toolOk, toolOkWithImages } from "./result";
import { canonicalize, CONFIRM_TTL_MS, issueConfirmToken, verifyConfirmToken } from "./write-guard";
import { buildUrl, ProcoreClient } from "./procore-client";
import { describeError, extractProcoreDetail, ProcoreApiError, ToolError } from "./errors";

process.env.MCP_CONFIRM_SECRET = "test-secret";

describe("sanitize", () => {
  it("removes file URLs by key and presigned URLs by value, keeps ordinary fields", () => {
    const out = sanitize({
      name: "ITP 005",
      url: "https://storage.procore.com/a.pdf",
      thumbnail_url: "https://x/y.png",
      signed_by: "Lance Bowden",
      note: "https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Signature=abc",
      website: "https://example.com",
      attachments: [{ id: 1, download_url: "https://x" }],
      count: 3,
      url_missing: null,
    }) as Record<string, unknown>;
    expect(out.name).toBe("ITP 005");
    expect(out.url).toBe(OMITTED);
    expect(out.thumbnail_url).toBe(OMITTED);
    expect(out.signed_by).toBe("Lance Bowden");
    expect(out.note).toBe(OMITTED);
    expect(out.website).toBe("https://example.com");
    expect((out.attachments as Array<Record<string, unknown>>)[0].download_url).toBe(OMITTED);
    expect(out.count).toBe(3);
  });
});

describe("lists and fields", () => {
  it("clamps limits to 1..200 with default 50", () => {
    expect(clampLimit(undefined)).toBe(50);
    expect(clampLimit(0)).toBe(1);
    expect(clampLimit(999)).toBe(200);
  });

  it("capList reports totals and truncation", () => {
    const l = capList(Array.from({ length: 120 }, (_, i) => i), 100);
    expect(l).toMatchObject({ total: 120, returned: 100, truncated: true });
    expect(l.items).toHaveLength(100);
  });

  it("pickFields supports dot paths and arrays", () => {
    const rows = [{ id: 1, name: "A", vendor: { id: 9, name: "Acme" }, extra: true }];
    expect(pickFields(rows, ["id", "vendor.name"])).toEqual([{ id: 1, vendor: { name: "Acme" } }]);
  });

  it("toolOk caps very large results with a notice", () => {
    const big = { text: "x".repeat(MAX_RESULT_CHARS * 2) };
    const t = (toolOk(big).content[0] as { text: string }).text;
    expect(t.length).toBeLessThan(MAX_RESULT_CHARS + 400);
    expect(t).toContain("truncated");
  });
});

describe("toolOkWithImages", () => {
  const jpeg = (size: number) => ({ label: "Photo 1", bytes: new Uint8Array(size), mimeType: "image/jpeg" as const });

  it("sends the JSON first, then a caption and the picture, and still strips URLs", () => {
    const { content } = toolOkWithImages(new ResultWithImages({ url: "https://x/y.jpg?sig=1" }, [jpeg(3)]));
    expect(content.map((c) => c.type)).toEqual(["text", "text", "image"]);
    expect((content[0] as { text: string }).text).toContain(OMITTED);
    expect(content[2]).toEqual({ type: "image", data: "AAAA", mimeType: "image/jpeg" });
  });

  it("leaves out pictures that would exceed the response limit and says so", () => {
    const { content } = toolOkWithImages(new ResultWithImages({}, [jpeg(MAX_IMAGE_BASE64_CHARS), jpeg(3)]));
    expect(content.filter((c) => c.type === "image")).toHaveLength(1);
    expect((content[1] as { text: string }).text).toContain("left out");
  });
});

describe("write guard", () => {
  const args = { project_id: 1, ids: [3, 2, 1], note: "x" };

  it("accepts the token for identical args regardless of key order", () => {
    const token = issueConfirmToken("create_x", "oauth:42", args);
    const reordered = { note: "x", ids: [3, 2, 1], project_id: 1 };
    expect(verifyConfirmToken(token, "create_x", "oauth:42", reordered)).toEqual({ ok: true });
  });

  it("rejects changed args, another tool, another user, and expired tokens", () => {
    const now = Date.now();
    const token = issueConfirmToken("create_x", "oauth:42", args, now);
    expect(verifyConfirmToken(token, "create_x", "oauth:42", { ...args, ids: [3, 2] }).ok).toBe(false);
    expect(verifyConfirmToken(token, "delete_x", "oauth:42", args).ok).toBe(false);
    expect(verifyConfirmToken(token, "create_x", "oauth:7", args).ok).toBe(false);
    expect(verifyConfirmToken(token, "create_x", "oauth:42", args, now + CONFIRM_TTL_MS + 1).ok).toBe(false);
    expect(verifyConfirmToken("garbage", "create_x", "oauth:42", args).ok).toBe(false);
  });

  it("canonicalize sorts keys and drops undefined", () => {
    expect(canonicalize({ b: 1, a: { d: undefined, c: 2 } })).toBe('{"a":{"c":2},"b":1}');
  });
});

describe("procore client helpers", () => {
  it("buildUrl encodes arrays Procore-style and skips empty values", () => {
    const u = buildUrl("https://api.procore.com", "/rest/v1.0/x", { "filters[id]": [1, 2], a: "", b: undefined, c: 0 });
    expect(u.search).toBe("?filters%5Bid%5D%5B%5D=1&filters%5Bid%5D%5B%5D=2&c=0");
  });

  it("resolvePath fills company_id and rejects other placeholders or non-REST paths", () => {
    const c = new ProcoreClient("t", 598, "https://api.procore.com");
    expect(c.resolvePath("/rest/v1.0/companies/{company_id}/users")).toBe("/rest/v1.0/companies/598/users");
    expect(() => c.resolvePath("/rest/v1.0/projects/{project_id}/rfis")).toThrow(/placeholder/);
    expect(() => c.resolvePath("https://evil.tld/rest")).toThrow(/must start/);
  });
});

describe("errors", () => {
  it("extracts readable detail from JSON and ignores HTML pages", () => {
    expect(extractProcoreDetail('{"errors":{"name":["is required"]}}')).toContain("is required");
    expect(extractProcoreDetail("<html><body>500</body></html>")).toBe("");
  });

  it("adds actionable hints", () => {
    expect(describeError(new ProcoreApiError(403, "GET", "/rest/v1.0/x", ""))).toMatch(/permission/i);
    expect(describeError(new ToolError("Nope", "Do this"))).toBe("Nope\nHint: Do this");
  });
});
