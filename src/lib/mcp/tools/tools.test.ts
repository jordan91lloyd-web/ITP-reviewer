import { describe, expect, it } from "vitest";
import { splitFolderPath } from "./documents";
import { mapLimit, norm, plainText } from "./shared";
import { unwrapList } from "../core/procore-client";

describe("splitFolderPath", () => {
  it("splits, trims and drops the company root prefix", () => {
    expect(splitFolderPath("Fleek Constructions Pty Ltd/8. 2026 ISO Recertification/ ISO 9001 /", "Fleek Constructions Pty Ltd")).toEqual([
      "8. 2026 ISO Recertification",
      "ISO 9001",
    ]);
    expect(splitFolderPath("a\\b//c", "Root")).toEqual(["a", "b", "c"]);
  });
});

describe("unwrapList", () => {
  it("handles v1 arrays, v2 {data:[...]} envelopes and non-lists", () => {
    expect(unwrapList([1, 2])).toEqual([1, 2]);
    expect(unwrapList({ data: [3] })).toEqual([3]);
    expect(unwrapList({ id: 1 })).toBeNull();
  });
});

describe("shared helpers", () => {
  it("mapLimit preserves order and respects concurrency", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it("norm and plainText", () => {
    expect(norm("  Non  Conformance Report ")).toBe("non conformance report");
    expect(plainText("<p>Hi&nbsp;All,</p><p>see attached &amp; reply</p>")).toBe("Hi All,\nsee attached & reply");
    expect(plainText(null)).toBeNull();
  });
});
