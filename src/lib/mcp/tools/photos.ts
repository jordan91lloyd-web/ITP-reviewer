// ─── Site photos ─────────────────────────────────────────────────────────────
// Lets Claude SEE Procore photos, not just their details. Each picture is
// downloaded on the server, shrunk, and returned as image data: its Procore URL
// never leaves the server. Re-encoding also drops EXIF (GPS, device).

import sharp from "sharp";
import { z } from "zod";
import { defineReadTool } from "../core/define-tool";
import { ToolError } from "../core/errors";
import { ResultWithImages, type ToolImage } from "../core/result";
import { errorMessage, mapLimit, norm } from "./shared";

const TIME_ZONE = "Australia/Sydney";
const LONG_EDGE = 1200;
const MAX_PHOTOS = 8;
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
const MAX_PAGES = 5;

export interface ProcorePhoto {
  id: number;
  url: string | null;
  thumbnail_url: string | null;
  filename: string | null;
  description: string | null;
  taken_at: string | null;
  created_at: string;
  image_category_name: string | null;
  image_category_private?: boolean;
  private?: boolean;
  permanently_deleted?: boolean;
  location: { name: string } | null;
  uploader?: { name?: string } | null;
}

function offsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - at.getTime();
}

/** UTC start and end of a Sydney calendar day, allowing for daylight saving. */
export function sydneyDayRange(date: string): { from: string; to: string } {
  const start = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== date) {
    throw new ToolError(`"${date}" is not a valid date.`, "Use YYYY-MM-DD.");
  }
  // UTC midnight minus 12 h is around midday the day before in Sydney; clocks
  // only change at 2–3am, so that offset still applies at the coming midnight.
  const midnight = (utcMidnight: number) => utcMidnight - offsetMs(new Date(utcMidnight - 12 * 3600_000));
  const next = new Date(start);
  next.setUTCDate(next.getUTCDate() + 1);
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  return { from: iso(midnight(start.getTime())), to: iso(midnight(next.getTime()) - 1000) };
}

const takenAt = (p: ProcorePhoto) => p.taken_at ?? p.created_at;

/** Picks up to `limit` photos: turns between albums, spread across the day within each. */
export function pickSpread(photos: ProcorePhoto[], limit: number): ProcorePhoto[] {
  const albums = new Map<string, ProcorePhoto[]>();
  for (const p of [...photos].sort((a, b) => Date.parse(takenAt(a)) - Date.parse(takenAt(b)))) {
    const key = p.image_category_name ?? "";
    albums.set(key, [...(albums.get(key) ?? []), p]);
  }
  const groups = [...albums.values()].sort((a, b) => b.length - a.length);
  const quota = groups.map(() => 0);
  let left = Math.min(limit, photos.length);
  while (left > 0) {
    for (let i = 0; i < groups.length && left > 0; i++) {
      if (quota[i] < groups[i].length) { quota[i]++; left--; }
    }
  }
  return groups.flatMap((g, i) =>
    Array.from({ length: quota[i] }, (_, k) => g[Math.floor(((k + 0.5) * g.length) / quota[i])]),
  );
}

async function shrink(bytes: Uint8Array): Promise<Buffer> {
  return sharp(bytes, { failOn: "none" })
    .rotate()
    .resize({ width: LONG_EDGE, height: LONG_EDGE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 72, mozjpeg: true })
    .toBuffer();
}

const localTime = (iso: string) =>
  new Date(iso).toLocaleString("en-AU", { timeZone: TIME_ZONE, dateStyle: "medium", timeStyle: "short" });

const summary = (p: ProcorePhoto) => ({
  id: p.id,
  album: p.image_category_name,
  location: p.location?.name ?? null,
  description: p.description || null,
  taken: p.taken_at ? localTime(p.taken_at) : null,
  uploaded: localTime(p.created_at),
  uploaded_by: p.uploader?.name ?? null,
});

const getSitePhotos = defineReadTool({
  name: "get_site_photos",
  title: "Look at site photos",
  description:
    "Shows you the actual pictures from a project's Procore Photos tool for one day (by upload date, Sydney time), so you can describe the work under way. " +
    "Returns a spread across albums and times, plus photo counts per album. Album names often give the building, level or unit. " +
    "Use 'album' to look closer at one album, or 'photo_ids' for specific photos. " +
    "Does NOT include photos attached to inspections, observations or other records, and skips private photos. " +
    "Say what a photo appears to show; a photo cannot prove compliance, falls or membrane thickness. Describe the work, not the people.",
  input: z.object({
    project_id: z.number().int().describe("Procore project id (from list_projects)."),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Upload date in Sydney time, YYYY-MM-DD."),
    album: z.string().optional().describe("Only albums whose name contains this, e.g. 'Wellington L2'."),
    photo_ids: z.array(z.number().int()).max(MAX_PHOTOS).optional().describe("Show exactly these photos from that day (ids from an earlier call)."),
    limit: z.number().int().min(0).max(MAX_PHOTOS).optional().describe(`Photos to show (default 6, max ${MAX_PHOTOS}). 0 returns album counts only.`),
  }),
  handler: async ({ project_id, date, album, photo_ids, limit = 6 }, ctx) => {
    const { from, to } = sydneyDayRange(date);
    const procore = await ctx.procore();
    const { items, mayHaveMore } = await procore.getAllPages<ProcorePhoto>("/rest/v1.0/images", {
      query: { project_id, "filters[created_at]": `${from}...${to}`, sort: "created_at" },
      maxPages: MAX_PAGES,
    });

    const live = items.filter((p) => !p.permanently_deleted);
    const visible = live.filter((p) => !p.private && !p.image_category_private);
    const matching = album ? visible.filter((p) => norm(p.image_category_name).includes(norm(album))) : visible;

    const counts = new Map<string, number>();
    for (const p of matching) {
      const name = p.image_category_name ?? "(no album)";
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    const chosen = photo_ids?.length
      ? matching.filter((p) => photo_ids.includes(p.id))
      : pickSpread(matching, limit);

    const loaded = await mapLimit(chosen, 3, async (p) => {
      let error = "no file available";
      // The thumbnail is the fallback for formats sharp can't read (e.g. HEIC).
      for (const url of [p.url, p.thumbnail_url]) {
        if (!url) continue;
        try {
          return { photo: p, jpeg: await shrink((await procore.download(url, MAX_PHOTO_BYTES)).bytes) };
        } catch (err) {
          error = errorMessage(err);
        }
      }
      return { photo: p, error };
    });

    const images: ToolImage[] = [];
    const shown: unknown[] = [];
    const failed: unknown[] = [];
    for (const r of loaded) {
      if (!r.jpeg) { failed.push({ id: r.photo.id, reason: r.error }); continue; }
      shown.push(summary(r.photo));
      images.push({
        label: `Photo ${r.photo.id} (${r.photo.image_category_name ?? "no album"}, ${localTime(takenAt(r.photo))})`,
        bytes: r.jpeg,
        mimeType: "image/jpeg",
      });
    }

    return new ResultWithImages({
      project_id,
      date,
      photos_that_day: matching.length,
      count_is_minimum: mayHaveMore,
      private_photos_skipped: live.length - visible.length,
      albums: [...counts].map(([name, photos]) => ({ name, photos })).sort((a, b) => b.photos - a.photos).slice(0, 50),
      shown,
      ...(failed.length ? { failed } : {}),
      ...(photo_ids?.length ? { not_found: photo_ids.filter((id) => !chosen.some((p) => p.id === id)) } : {}),
    }, images);
  },
});

export const photoTools = [getSitePhotos];
