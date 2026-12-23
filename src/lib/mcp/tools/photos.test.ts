import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../core/context";
import { ResultWithImages } from "../core/result";
import { photoTools, pickSpread, sydneyDayRange, type ProcorePhoto } from "./photos";

const photo = (id: number, album: string, extra: Partial<ProcorePhoto> = {}): ProcorePhoto => ({
  id, url: `https://storage.procore.com/${id}?sig=secret`, thumbnail_url: null, filename: null, description: "",
  taken_at: new Date(Date.UTC(2026, 11, 21, 0, id)).toISOString(), created_at: "2026-12-21T03:00:00Z",
  image_category_name: album, location: null, ...extra,
});

describe("sydneyDayRange", () => {
  it("uses +11 in summer and +10 in winter", () => {
    expect(sydneyDayRange("2026-12-21")).toEqual({ from: "2026-12-20T13:00:00Z", to: "2026-12-21T12:59:59Z" });
    expect(sydneyDayRange("2026-07-01")).toEqual({ from: "2026-06-30T14:00:00Z", to: "2026-07-01T13:59:59Z" });
  });
  it("handles the days the clocks change", () => {
    expect(sydneyDayRange("2026-10-04")).toEqual({ from: "2026-10-03T14:00:00Z", to: "2026-10-04T12:59:59Z" });
    expect(sydneyDayRange("2026-04-05")).toEqual({ from: "2026-04-04T13:00:00Z", to: "2026-04-05T13:59:59Z" });
  });
  it("rejects impossible dates", () => {
    expect(() => sydneyDayRange("2026-02-30")).toThrow(/not a valid date/);
  });
});

describe("pickSpread", () => {
  it("shares picks between albums and spreads them through the day", () => {
    const big = Array.from({ length: 40 }, (_, i) => photo(i, "Big"));
    const picked = pickSpread([...big, photo(100, "Small")], 5);
    expect(picked.filter((p) => p.image_category_name === "Small")).toHaveLength(1);
    expect(picked.filter((p) => p.image_category_name === "Big").map((p) => p.id)).toEqual([5, 15, 25, 35]);
  });
  it("copes with fewer photos than asked for, and with none", () => {
    expect(pickSpread([photo(1, "A")], 6)).toHaveLength(1);
    expect(pickSpread([], 6)).toEqual([]);
  });
});

describe("get_site_photos", () => {
  const run = async (items: ProcorePhoto[], args: Record<string, unknown>) => {
    const bytes = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#888" } }).jpeg().toBuffer();
    const download = vi.fn(async (url: string) => {
      if (url.includes("broken")) throw new Error("Download failed");
      return { bytes, contentType: "image/jpeg" };
    });
    const ctx = { procore: async () => ({ getAllPages: async () => ({ items, mayHaveMore: false }), download }) } as unknown as ToolContext;
    const tool = photoTools[0];
    if (tool.kind !== "read") throw new Error("must be a read tool");
    const out = (await tool.handler({ project_id: 1, date: "2026-12-21", ...args }, ctx)) as ResultWithImages;
    return { out, payload: out.payload as Record<string, unknown>, download };
  };

  it("returns shrunk pictures, skips private photos and exposes no URL", async () => {
    const { out, payload } = await run([photo(1, "L2"), photo(2, "L2", { private: true }), photo(3, "HR", { image_category_private: true })], {});
    expect(out.images).toHaveLength(1);
    expect((await sharp(out.images[0].bytes).metadata()).width).toBe(1200);
    expect(payload.private_photos_skipped).toBe(2);
    expect(JSON.stringify(payload) + out.images[0].label).not.toMatch(/https?:|secret/);
  });

  it("falls back to the thumbnail, and reports a photo it cannot load", async () => {
    const { out, payload } = await run([
      photo(1, "L2", { url: "https://x/broken", thumbnail_url: "https://x/thumb" }),
      photo(2, "L2", { url: "https://x/broken" }),
    ], {});
    expect(out.images).toHaveLength(1);
    expect(payload.failed).toEqual([{ id: 2, reason: "Download failed" }]);
  });

  it("filters by album and downloads nothing when limit is 0", async () => {
    const { payload, download } = await run([photo(1, "Wellington L2"), photo(2, "Bondi L1")], { album: "wellington", limit: 0 });
    expect(payload.albums).toEqual([{ name: "Wellington L2", photos: 1 }]);
    expect(download).not.toHaveBeenCalled();
  });
});
