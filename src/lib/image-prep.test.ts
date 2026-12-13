import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { prepareImageForClaude, TARGET_LONG_EDGE } from "./image-prep";

async function noiseJpeg(width: number, height: number, orientation?: number) {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24; // pseudo-noise → large file
  let img = sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 98 });
  if (orientation) img = img.withMetadata({ orientation });
  return img.toBuffer();
}

describe("prepareImageForClaude", () => {
  it("shrinks a large phone photo to the target size", async () => {
    const big = await noiseJpeg(4032, 3024);
    expect(big.length).toBeGreaterThan(4 * 1024 * 1024);
    const out = await prepareImageForClaude(big, "image/jpeg");
    const meta = await sharp(out.buffer).metadata();
    expect(out.resized).toBe(true);
    expect(out.mediaType).toBe("image/jpeg");
    expect(Math.max(meta.width!, meta.height!)).toBe(TARGET_LONG_EDGE);
    expect(out.buffer.length).toBeLessThan(big.length / 3);
  });

  it("applies EXIF rotation (portrait phone photos stay portrait)", async () => {
    const rotated = await noiseJpeg(1200, 900, 6); // stored landscape, displayed portrait
    const out = await prepareImageForClaude(rotated, "image/jpeg");
    const meta = await sharp(out.buffer).metadata();
    expect(meta.height!).toBeGreaterThan(meta.width!);
  });

  it("passes small images through untouched", async () => {
    const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#888" } }).png().toBuffer();
    const out = await prepareImageForClaude(small, "image/png");
    expect(out.resized).toBe(false);
    expect(out.buffer).toBe(small);
  });

  it("rejects non-images", async () => {
    await expect(prepareImageForClaude(Buffer.from("not an image"), "image/jpeg")).rejects.toThrow();
  });
});
