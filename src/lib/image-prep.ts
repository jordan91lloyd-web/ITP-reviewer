// ─── Image preparation for Claude ────────────────────────────────────────────
// Phone site photos are typically 4–12 MB; the import pipeline used to skip
// anything over 4 MB, so Claude never saw much of the photographic evidence.
// Here every photo is auto-rotated and resized to ~1600 px on the long edge
// (JPEG q80) — about what Claude processes anyway (larger images are
// downscaled by the API), clear enough to read labels and see reinforcement,
// and typically 200–600 KB. Smaller, already-light images pass through.

import sharp from "sharp";

export const TARGET_LONG_EDGE = 1600;
const PASS_THROUGH_BYTES = 1.5 * 1024 * 1024;

export interface PreparedImage {
  buffer: Buffer;
  mediaType: "image/jpeg" | "image/png";
  resized: boolean;
}

/**
 * Returns an image suitable for Claude. Small JPEG/PNGs under 1.5 MB and
 * 1600 px pass through unchanged; everything else is rotated per EXIF,
 * resized to fit 1600×1600 and re-encoded as JPEG. Throws if the bytes
 * aren't a readable image.
 */
export async function prepareImageForClaude(input: Buffer, mime: string): Promise<PreparedImage> {
  const img = sharp(input, { failOn: "none" });
  const meta = await img.metadata();
  const longEdge = Math.max(meta.width ?? 0, meta.height ?? 0);
  const isPassThroughType = mime === "image/jpeg" || mime === "image/png";
  // Phone photos often carry an EXIF rotation tag instead of rotated pixels;
  // normalise those so the image isn't seen sideways.
  const needsRotation = (meta.orientation ?? 1) !== 1;

  if (isPassThroughType && !needsRotation && input.length <= PASS_THROUGH_BYTES && longEdge > 0 && longEdge <= TARGET_LONG_EDGE) {
    return { buffer: input, mediaType: mime as "image/jpeg" | "image/png", resized: false };
  }

  const out = await img
    .rotate() // honour EXIF orientation from phone cameras
    .resize({ width: TARGET_LONG_EDGE, height: TARGET_LONG_EDGE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }) // PNG transparency → white for JPEG
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
  return { buffer: out, mediaType: "image/jpeg", resized: true };
}
