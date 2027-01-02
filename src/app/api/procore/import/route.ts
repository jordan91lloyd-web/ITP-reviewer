// ─── POST /api/procore/import ─────────────────────────────────────────────────
// Imports a Procore inspection into the existing QA review engine.
//
// Flow:
//   1. Fetch full inspection detail (items, responses, attachments) using
//      view=extended so every question + answer + comment + attachment is
//      returned inline
//   2. Fetch the parent project so we can include project name + number in
//      the text bundle (otherwise the reviewer has no way to extract them)
//   3. Build a rich text representation of the inspection form covering
//      every item, answer, comment, and attachment
//   4. Collect attachment references from every location Procore uses
//      (top-level, responses[], items[], items[].response, etc.)
//   5. Download each supported attachment (PDF, JPG, PNG) — skip others
//   6. Pass the assembled file bundle to runBundleReview()
//   7. Save the result to local review history
//   8. Return review result + import summary
//
// If some files fail to download, the review continues with whatever was
// imported. The import only aborts if the inspection itself cannot be loaded.

import { wrongCompany } from "@/lib/own-company";
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import {
  getInspectionDetail,
  getInspectionItems,
  getProcoreProject,
  downloadFile,
  type ProcoreInspection,
  type ProcoreInspectionItem,
  type ProcoreAttachment,
  type ProcorePhoto,
  type ProcoreProject,
} from "@/lib/procore";
import { runBundleReview } from "@/lib/claude";
import { prepareImageForClaude } from "@/lib/image-prep";
import { selectPhotos } from "@/lib/photo-selection";
import { appendRecord } from "@/lib/history";
import type { ProcessedFile, SkippedFile } from "@/lib/types";
import { logAuditEvent, resolveAuditUser, AUDIT_ACTIONS } from "@/lib/audit";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MsgReader = require("msgreader").default as new (buf: Buffer) => {
  getFileData(): { error?: string; subject?: string; senderName?: string; senderEmail?: string; body?: string };
};
import mammoth from "mammoth";

// Vercel function time limit: Claude review of up to 20 MB of evidence; kept under bulk-queue/process (300s), which waits on this route.
export const maxDuration = 280;

// Supported MIME types for direct processing.
// Images under 4 MB are included — they can contain valuable evidence such
// as document photos (test certificates, signed reports, compliance certs).
// Images over 4 MB are skipped to stay safely under Claude's per-image API
// limit. PDFs are always prioritised first in the bundle budget.
const SUPPORTED = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
]);

// MIME types that can be converted to plain text before sending to Claude.
// .msg (Outlook emails) — extracted via msgreader (subject + sender + body)
// .docx (Word documents) — extracted via mammoth (raw text)
// .doc (legacy Word) — not supported; users should re-save as .docx
const SUPPORTED_TEXT = new Set([
  "application/vnd.ms-outlook",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
]);

/**
 * Extract plain text from an Outlook .msg buffer.
 * Returns "" on any failure or if the body is empty.
 */
function extractMsgText(buffer: Buffer): string {
  try {
    const reader = new MsgReader(buffer);
    const data = reader.getFileData();
    if (data.error) return "";
    const parts: string[] = [];
    if (data.subject)    parts.push(`Subject: ${data.subject}`);
    if (data.senderName) parts.push(`From: ${data.senderName}${data.senderEmail ? ` <${data.senderEmail}>` : ""}`);
    if (data.body)       parts.push(`\n${data.body.trim()}`);
    return parts.join("\n").trim();
  } catch {
    return "";
  }
}

/**
 * Extract plain text from a .docx buffer using mammoth.
 * Returns "" on any failure or if the result is empty.
 */
async function extractDocxText(buffer: Buffer): Promise<string> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    return result.value?.trim() ?? "";
  } catch {
    return "";
  }
}

/** A copy with every link removed (keys named like a URL, and http values), for the debug block. */
function withoutLinks(value: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (typeof value === "string") return /^https?:\/\//i.test(value) ? "[link removed]" : value;
  if (Array.isArray(value)) return value.map((v) => withoutLinks(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = /url|href|link/i.test(k) ? "[link removed]" : withoutLinks(v, depth + 1);
    return out;
  }
  return value;
}

export async function POST(request: NextRequest) {
  console.log("[procore/import] POST handler called");

  const auth = await requirePermission(request, "itp_reviews", "edit");
  if (auth.error) return auth.error;
  const accessToken = auth.token;

  if (!accessToken) {
    return NextResponse.json({ error: "Not authenticated with Procore." }, { status: 401 });
  }

  // ── Parse body ─────────────────────────────────────────────────────────────
  // dry_run: run the full review and return the result WITHOUT saving it to
  // review history or the audit log — used to calibrate scoring changes.
  let body: { project_id: number; inspection_id: number; company_id: number; dry_run?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { project_id, inspection_id, company_id } = body;
  {
    const refused = company_id ? wrongCompany(company_id) : null;
    if (refused) return refused;
  }
  if (!project_id || !inspection_id || !company_id) {
    return NextResponse.json(
      { error: "project_id, inspection_id, and company_id are required." },
      { status: 400 }
    );
  }

  // ── Top-level safety net ───────────────────────────────────────────────────
  // Any unhandled throw below (e.g. resolveAuditUser, appendRecord, Supabase)
  // is caught here so Next.js always returns a JSON body instead of an empty
  // response that causes "Unexpected end of JSON input" in the browser.
  try {
    return await runImport(request, accessToken, project_id, inspection_id, company_id, body.dry_run === true);
  } catch (err: unknown) {
    const msg   = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? (err.stack ?? "") : "";
    console.error("[procore/import] ⚠ UNHANDLED ERROR — POST handler caught top-level exception:");
    console.error("[procore/import] Error:", msg);
    console.error("[procore/import] Stack:", stack);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

// ── Main import logic (extracted so the top-level try/catch stays clean) ──────
async function runImport(
  _request: NextRequest,
  accessToken: string,
  project_id: number,
  inspection_id: number,
  company_id: number,
  dryRun = false,
): Promise<NextResponse> {
  // Resolve audit user identity once — reused at every log point below
  console.log("[procore/import] Step 1: resolving audit user");
  const auditUser = await resolveAuditUser(accessToken);

  // ── 1. Fetch inspection detail (view=extended) ─────────────────────────────
  console.log(`[procore/import] Step 2: fetching inspection detail (id=${inspection_id}, project=${project_id})`);
  let inspection: ProcoreInspection;
  try {
    inspection = await getInspectionDetail(accessToken, project_id, inspection_id, company_id);
    // Log the shape of what Procore returned so we can diagnose future issues
    const topKeys = Object.keys(inspection as unknown as Record<string, unknown>).sort();
    console.log(`[procore/import] Inspection keys: ${topKeys.join(", ")}`);
    console.log(
      `[procore/import] Inspection counts: ` +
      `items=${inspection.items?.length ?? 0} ` +
      `sections=${inspection.sections?.length ?? 0} ` +
      `responses=${inspection.responses?.length ?? 0} ` +
      `attachments=${inspection.attachments?.length ?? 0}`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[procore/import] Failed to fetch inspection:", msg);
    return NextResponse.json({ error: `Could not load inspection from Procore: ${msg}` }, { status: 502 });
  }

  // ── 1b. Flatten items from whichever shape Procore returned ────────────────
  let allItems: ProcoreInspectionItem[] = [];
  if (inspection.items && inspection.items.length > 0) {
    allItems = inspection.items;
  } else if (inspection.sections && inspection.sections.length > 0) {
    for (const section of inspection.sections) {
      for (const it of section.items ?? []) {
        // Prefix item description with section name for clarity
        allItems.push({
          ...it,
          description: section.name ? `[${section.name}] ${it.description ?? ""}` : it.description,
        });
      }
    }
  }

  // If still empty, fall back to a separate list_items call
  if (allItems.length === 0) {
    console.log(`[procore/import] No items in detail response — trying separate list_items endpoint`);
    allItems = await getInspectionItems(accessToken, project_id, inspection_id, company_id);
    console.log(`[procore/import] Fallback list_items returned ${allItems.length} item(s)`);
  }

  console.log(`[procore/import] Total items to include in text: ${allItems.length}`);

  // ── 2. Fetch project details for name + number ─────────────────────────────
  let project: ProcoreProject | null = null;
  let projectLoadError: string | null = null;
  try {
    project = await getProcoreProject(accessToken, project_id, company_id);
    console.log(`[procore/import] Project: ${project.name} (#${project.project_number ?? "—"})`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    projectLoadError = msg;
    console.warn(`[procore/import] Could not load project details: ${msg}`);
    // Non-fatal — continue without project metadata
  }

  // ── 3. Build text representation of the inspection form ────────────────────
  const inspectionText = buildInspectionText(inspection, allItems, project);
  const safeTitle = inspection.name.replace(/[^a-zA-Z0-9_\-\.]/g, "_");
  const processedFiles: ProcessedFile[] = [
    { kind: "text", filename: `${safeTitle}.txt`, text: inspectionText },
  ];
  const importedFiles: string[] = [`${safeTitle}.txt (inspection form)`];
  const skippedFiles: SkippedFile[] = [];

  // ── 4. Collect all attachment references from every location ───────────────
  type ItemInfo = { itemKey: string; itemPosition: number | null; itemText: string };
  const TOP_LEVEL: ItemInfo = { itemKey: "inspection", itemPosition: null, itemText: "" };
  type AttachmentRef = { filename: string; url: string; content_type: string | null; source: string } & ItemInfo;
  const attachmentRefs: AttachmentRef[] = [];

  // Diagnostic: track attachments we found but couldn't get a URL for, so the
  // UI can tell us the shape we're missing.
  let attachmentsSeenWithoutUrl = 0;
  let firstRawAttachment: unknown = null;

  const resolveAttachmentUrl = (att: ProcoreAttachment): string | null => {
    return (
      att.url ||
      att.file_url ||
      att.download_url ||
      att.view_url ||
      // ⚠ Procore wraps inspection-item file attachments as
      // { id, created_by, attachment: { id, name, filename, url } }
      att.attachment?.url ||
      att.viewable_document?.url ||
      att.prostore_file?.url ||
      att.file?.url ||
      null
    );
  };

  const resolveAttachmentFilename = (att: ProcoreAttachment): string => {
    return (
      att.filename ||
      att.name ||
      att.attachment?.filename ||
      att.attachment?.name ||
      att.prostore_file?.filename ||
      att.prostore_file?.name ||
      att.file?.filename ||
      `attachment_${att.id}`
    );
  };

  const resolveAttachmentContentType = (att: ProcoreAttachment): string | null => {
    return (
      att.content_type ||
      att.attachment?.content_type ||
      att.prostore_file?.content_type ||
      att.file?.content_type ||
      null
    );
  };

  const pushAttachment = (att: ProcoreAttachment | undefined | null, source: string, item: ItemInfo = TOP_LEVEL) => {
    if (!att) return;
    if (firstRawAttachment === null) firstRawAttachment = att;
    const url = resolveAttachmentUrl(att);
    if (!url) {
      attachmentsSeenWithoutUrl++;
      return;
    }
    attachmentRefs.push({
      filename: resolveAttachmentFilename(att),
      url,
      content_type: resolveAttachmentContentType(att),
      source,
      ...item,
    });
  };

  // Photos in Procore come back with slightly different shapes — normalise
  // them to the same AttachmentRef shape so we can download them alongside
  // regular attachments.
  const pushPhoto = (photo: ProcorePhoto | undefined | null, source: string, item: ItemInfo = TOP_LEVEL) => {
    if (!photo) return;
    const url =
      photo.url ??
      photo.image?.url ??
      photo.attachment?.url ??
      null;
    if (!url) return;
    const filename =
      photo.filename ??
      photo.attachment?.filename ??
      `photo_${photo.id}.jpg`;
    const content_type =
      photo.content_type ??
      photo.image?.content_type ??
      photo.attachment?.content_type ??
      "image/jpeg";
    attachmentRefs.push({ filename, url, content_type, source, ...item });
  };

  // Top-level inspection attachments
  for (const att of inspection.attachments ?? []) pushAttachment(att, "inspection");

  // Legacy `responses` structure (older Procore tenants)
  for (const resp of inspection.responses ?? []) {
    for (const att of resp.attachments ?? []) pushAttachment(att, `response ${resp.id}`);
  }

  // Extended `items` structure — attachments + photos may live in many places
  for (const it of allItems) {
    const label = `item ${it.position ?? "?"}`;
    const item: ItemInfo = { itemKey: `item-${it.id}`, itemPosition: it.position ?? null, itemText: [it.name, it.description].filter(Boolean).join(" — ") };

    // Direct attachments on the item
    for (const att of it.attachments ?? []) pushAttachment(att, `${label} attachments`, item);
    // Direct photos on the item (Procore separates photos from attachments)
    for (const p of it.photos ?? []) pushPhoto(p, `${label} photos`, item);

    // Response sub-object
    for (const att of it.response?.attachments ?? []) pushAttachment(att, `${label} response.attachments`, item);
    for (const p of it.response?.photos ?? []) pushPhoto(p, `${label} response.photos`, item);

    // list_item_responses array (newer API)
    for (const r of it.list_item_responses ?? []) {
      for (const att of r.attachments ?? []) pushAttachment(att, `${label} list_item_responses.attachments`, item);
      for (const p of r.photos ?? []) pushPhoto(p, `${label} list_item_responses.photos`, item);
    }

    // Linked observations — their own attachments
    for (const obs of it.observations ?? []) {
      for (const att of obs.attachments ?? []) pushAttachment(att, `${label} observation_${obs.id}`, item);
    }
  }

  // Deduplicate by URL (same file can appear in multiple places)
  const seenUrls = new Set<string>();
  const uniqueAttachmentRefs = attachmentRefs.filter(ref => {
    if (seenUrls.has(ref.url)) return false;
    seenUrls.add(ref.url);
    return true;
  });

  console.log(
    `[procore/import] ${attachmentRefs.length} attachment ref(s) found ` +
    `(${uniqueAttachmentRefs.length} unique). Sources: ` +
    Array.from(new Set(attachmentRefs.map(a => a.source))).join(", ")
  );

  // ── 5. Download and process each attachment ────────────────────────────────
  // Claude's API request size limit is ~32 MB total including base64
  // overhead (~33% bigger than raw bytes). We cap raw attachment bytes at
  // 20 MB so the whole request (text + ~27 MB of base64) stays under the
  // limit with comfortable headroom. PDFs are processed first (critical
  // evidence). Photos are chosen per inspection item (sign-off items first,
  // then spread across the ITP — see photo-selection.ts) and capped at 10.
  const MAX_ATTACHMENT_BYTES_TOTAL = 20 * 1024 * 1024; // 20 MB combined
  // Photos are resized before sending (image-prep.ts), so large phone photos
  // are no longer skipped — this only guards against absurd downloads.
  const MAX_IMAGE_BYTES  = 25 * 1024 * 1024; // 25 MB — max original image download
  const MAX_PDF_BYTES    = 15 * 1024 * 1024; // 15 MB — generous PDF cap
  const MAX_IMAGES       = 10;               // max images per review

  // Split refs by type so PDFs and images can be processed separately.
  const pdfRefs:   typeof uniqueAttachmentRefs = [];
  const imageRefs: typeof uniqueAttachmentRefs = [];
  // Also collect text-convertible refs (msg, docx) for a separate pass.
  // .doc (application/msword) is placed here but rejected during extraction.
  const textRefs: typeof uniqueAttachmentRefs = [];

  for (const ref of uniqueAttachmentRefs) {
    const mime = normaliseMime(ref.content_type, ref.filename);
    if (SUPPORTED.has(mime)) {
      if (mime === "application/pdf") {
        pdfRefs.push(ref);
      } else {
        imageRefs.push(ref);
      }
    } else if (SUPPORTED_TEXT.has(mime)) {
      textRefs.push(ref);
    } else {
      const reason = mime ? `Unsupported type: ${mime}` : "Unknown file type";
      console.log(`[procore/import] Skipping "${ref.filename}" — ${reason}`);
      skippedFiles.push({ filename: ref.filename, reason });
    }
  }

  console.log(`[procore/import] Step 5: downloading files — PDFs: ${pdfRefs.length}, images: ${imageRefs.length}, text-convertible: ${textRefs.length}`);

  let totalBytes = 0;
  let droppedForSize = 0;

  // ── Phase 1: PDFs — always included first, up to per-file and total caps ──
  for (const ref of pdfRefs) {
    try {
      const { buffer, filename, contentType } = await downloadFile(ref.url, accessToken);
      const effectiveMime = normaliseMime(contentType || "application/pdf", filename);

      if (buffer.length > MAX_PDF_BYTES) {
        const sizeMb = parseFloat((buffer.length / 1024 / 1024).toFixed(1));
        const reason = `PDF too large (${sizeMb} MB — limit is ${(MAX_PDF_BYTES / 1024 / 1024).toFixed(0)} MB)`;
        console.log(`[procore/import] Skipping "${filename}" — ${reason}`);
        skippedFiles.push({ filename, reason, size_mb: sizeMb });
        droppedForSize++;
        continue;
      }
      if (totalBytes + buffer.length > MAX_ATTACHMENT_BYTES_TOTAL) {
        const sizeMb = parseFloat((buffer.length / 1024 / 1024).toFixed(1));
        console.log(`[procore/import] Skipping "${filename}" — total budget reached`);
        skippedFiles.push({ filename, reason: "Total attachment budget reached", size_mb: sizeMb });
        droppedForSize++;
        continue;
      }

      // Pass PDF natively so Claude sees all embedded photos, signatures, and
      // stamps — not just extracted text.
      processedFiles.push({ kind: "pdf", filename: effectiveMime === "application/pdf" ? filename : filename, base64: buffer.toString("base64") });
      totalBytes += buffer.length;
      importedFiles.push(filename);
      console.log(
        `[procore/import] PDF: ${filename} (${(buffer.length / 1024).toFixed(0)} KB, ` +
        `total ${(totalBytes / 1024 / 1024).toFixed(1)} MB)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[procore/import] Download failed for "${ref.filename}": ${msg}`);
      skippedFiles.push({ filename: ref.filename, reason: `Download failed: ${msg}` });
    }
  }

  // ── Phase 2: Images — choose which photos to send BEFORE downloading ──────
  // Some ITPs carry hundreds of photos; downloading them all made imports slow
  // and memory-hungry. selectPhotos() orders them: sign-off/test/hold-point
  // items first, then one photo from each item spread across the whole ITP,
  // then a second per item, and so on. We download in that order, a few at a
  // time, and stop once MAX_IMAGES are in (spares cover failed downloads).
  const MAX_IMAGE_ATTEMPTS = MAX_IMAGES * 2;
  const DOWNLOAD_CONCURRENCY = 4;
  const photoQueue = selectPhotos(
    imageRefs.map((ref) => ({ itemKey: ref.itemKey, position: ref.itemPosition, itemText: ref.itemText, ref })),
    imageRefs.length,
  ).map((c) => c.ref);

  let imageCount = 0;
  let imageAttempts = 0;
  let imageOvershoot = 0; // downloaded in the last batch but not needed
  while (imageCount < MAX_IMAGES && imageAttempts < photoQueue.length && imageAttempts < MAX_IMAGE_ATTEMPTS) {
    const batch = photoQueue.slice(imageAttempts, imageAttempts + Math.min(DOWNLOAD_CONCURRENCY, MAX_IMAGE_ATTEMPTS - imageAttempts));
    imageAttempts += batch.length;
    const results = await Promise.allSettled(batch.map((ref) => downloadFile(ref.url, accessToken)));

    for (let i = 0; i < batch.length; i++) {
      const ref = batch[i];
      const res = results[i];
      if (res.status === "rejected") {
        const msg = res.reason instanceof Error ? res.reason.message : String(res.reason);
        console.warn(`[procore/import] Download failed for "${ref.filename}": ${msg}`);
        skippedFiles.push({ filename: ref.filename, reason: `Download failed: ${msg}` });
        continue;
      }
      if (imageCount >= MAX_IMAGES) { imageOvershoot = batch.length - i; break; }

      let { buffer } = res.value;
      const label = ref.itemPosition != null ? `item ${ref.itemPosition} - ${res.value.filename}` : res.value.filename;
      let effectiveMime = normaliseMime(res.value.contentType || normaliseMime(ref.content_type, ref.filename), res.value.filename);
      const sizeMb = parseFloat((buffer.length / 1024 / 1024).toFixed(1));

      if (buffer.length > MAX_IMAGE_BYTES) {
        skippedFiles.push({ filename: label, reason: `Image too large to process (${sizeMb}MB)`, size_mb: sizeMb });
        droppedForSize++;
        continue;
      }
      try {
        const prepared = await prepareImageForClaude(buffer, effectiveMime);
        if (prepared.resized) {
          console.log(`[procore/import] Resized "${label}" ${(buffer.length / 1024).toFixed(0)} KB → ${(prepared.buffer.length / 1024).toFixed(0)} KB`);
        }
        buffer = prepared.buffer;
        effectiveMime = prepared.mediaType;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (buffer.length > 4 * 1024 * 1024) {
          skippedFiles.push({ filename: label, reason: `Image could not be processed (${msg})`, size_mb: sizeMb });
          droppedForSize++;
          continue;
        }
        console.warn(`[procore/import] Could not resize "${label}" (${msg}) — sending original`);
      }
      if (totalBytes + buffer.length > MAX_ATTACHMENT_BYTES_TOTAL) {
        console.log(`[procore/import] Skipping image "${label}" — total budget reached`);
        skippedFiles.push({ filename: label, reason: "Total attachment budget reached", size_mb: sizeMb });
        droppedForSize++;
        continue;
      }

      // Image — constrained to image/jpeg or image/png. For other variants we
      // label as jpeg so they still reach the vision model.
      const mediaType: "image/jpeg" | "image/png" = effectiveMime === "image/png" ? "image/png" : "image/jpeg";
      processedFiles.push({ kind: "image", filename: label, base64: buffer.toString("base64"), mediaType });
      totalBytes += buffer.length;
      imageCount++;
      importedFiles.push(label);
      console.log(
        `[procore/import] Image ${imageCount}/${MAX_IMAGES}: ${label} ` +
        `(${(buffer.length / 1024).toFixed(0)} KB, total ${(totalBytes / 1024 / 1024).toFixed(1)} MB)`
      );
    }
  }

  // One summary line instead of a row per photo (some ITPs have hundreds).
  const photosNotSent = imageRefs.length - imageAttempts + imageOvershoot;
  if (photosNotSent > 0) {
    skippedFiles.push({
      filename: `${photosNotSent} more photo${photosNotSent === 1 ? "" : "s"}`,
      reason: `Photo limit — ${MAX_IMAGES} photos are sent per review, chosen from sign-off/test items first and then spread across the ITP`,
    });
  }

  // ── Phase 3: Text-convertible files (.msg, .docx) ─────────────────────────
  // Each file is downloaded, converted to plain text, and added as a text
  // ProcessedFile. They count against the total bundle budget but NOT against
  // the image cap. .doc (legacy Word) is not supported — users should re-save
  // as .docx.
  for (const ref of textRefs) {
    const mime = normaliseMime(ref.content_type, ref.filename);

    // .doc: reject without downloading — tell user to re-save as .docx
    if (mime === "application/msword") {
      const reason = "Unsupported document type — .doc format not supported, use .docx";
      console.log(`[procore/import] Skipping "${ref.filename}" — ${reason}`);
      skippedFiles.push({ filename: ref.filename, reason });
      continue;
    }

    try {
      const { buffer, filename } = await downloadFile(ref.url, accessToken);
      const sizeMb = parseFloat((buffer.length / 1024 / 1024).toFixed(1));

      if (totalBytes + buffer.length > MAX_ATTACHMENT_BYTES_TOTAL) {
        console.log(`[procore/import] Skipping "${filename}" — total budget reached`);
        skippedFiles.push({ filename, reason: "Total attachment budget reached", size_mb: sizeMb });
        continue;
      }

      let extractedText = "";
      if (mime === "application/vnd.ms-outlook") {
        extractedText = extractMsgText(buffer);
      } else if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
        extractedText = await extractDocxText(buffer);
      }

      if (!extractedText) {
        console.log(`[procore/import] Skipping "${filename}" — text extraction returned empty content`);
        skippedFiles.push({ filename, reason: "Text extraction returned empty content", size_mb: sizeMb });
        continue;
      }

      processedFiles.push({ kind: "text", filename, text: `[${filename}]\n\n${extractedText}` });
      totalBytes += buffer.length;
      importedFiles.push(filename);
      console.log(
        `[procore/import] Text (${mime === "application/vnd.ms-outlook" ? "msg" : "docx"}): ${filename} ` +
        `(${(buffer.length / 1024).toFixed(0)} KB, total ${(totalBytes / 1024 / 1024).toFixed(1)} MB)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[procore/import] Download failed for "${ref.filename}": ${msg}`);
      skippedFiles.push({ filename: ref.filename, reason: `Download failed: ${msg}` });
    }
  }

  // ── 6. Run QA review ───────────────────────────────────────────────────────
  // Count image attachments that were found but not included in the bundle
  // (too large, over the 10-image cap, download failure, or budget exceeded).
  // These are passed to Claude as NOT_RETRIEVED so it excludes them from the
  // D5 denominator instead of scoring them as Missing evidence.
  const imagesIncluded    = processedFiles.filter(f => f.kind === "image").length;
  const notRetrievedImages = Math.max(0, imageRefs.length - imagesIncluded);

  console.log(
    `[procore/import] Files downloaded — total size: ${(totalBytes / 1024 / 1024).toFixed(1)} MB, ` +
    `processedFiles: ${processedFiles.length}, skipped: ${skippedFiles.length}, ` +
    `notRetrievedImages: ${notRetrievedImages} (${imageRefs.length} found, ${imagesIncluded} included)`
  );
  console.log(`[procore/import] Step 6: calling runBundleReview`);

  let reviewResult;
  try {
    reviewResult = await runBundleReview(processedFiles, String(company_id), inspection.name, notRetrievedImages);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Claude can return a 400 if an individual file (usually an image) is
    // malformed or exceeds its per-file limits. Retry once with all image
    // files removed — PDFs and the inspection text are sufficient for a
    // valid review. Only surface the error to the user if the retry also fails.
    const imageFiles = processedFiles.filter(f => f.kind === "image");
    // Only retry without images when the images could plausibly be the cause
    // (a rejected/invalid request, or output too long for the file count).
    // Rate limits / overload are NOT image problems — retrying without photos
    // would just produce a worse review.
    const imageRelated = /\b400\b|invalid_request|image|truncat|could not be parsed/i.test(msg) && !/\b(429|529)\b|rate.?limit|overloaded/i.test(msg);
    if (imageFiles.length > 0 && imageRelated) {
      console.warn(
        `[procore/import] Review failed (${msg}), retrying without ` +
        `${imageFiles.length} image file(s)`
      );
      const filesWithoutImages = processedFiles.filter(f => f.kind !== "image");
      for (const img of imageFiles) {
        skippedFiles.push({ filename: img.filename, reason: "Skipped on retry: Claude API rejected the initial request" });
      }
      try {
        // The photos exist in Procore — tell the reviewer, so D5 is
        // not_retrieved rather than scored as missing photos.
        reviewResult = await runBundleReview(filesWithoutImages, String(company_id), inspection.name, notRetrievedImages + imageFiles.length);
      } catch (err2) {
        const msg2 = err2 instanceof Error ? err2.message : String(err2);
        console.error("[procore/import] Retry without images also failed:", msg2);
        void logAuditEvent({
          ...auditUser, company_id: String(company_id), action: AUDIT_ACTIONS.REVIEW_FAILED,
          entity_type: "inspection", entity_id: String(inspection_id), entity_name: inspection.name,
          project_id: String(project_id), project_name: project?.name ?? undefined,
          details: { error: msg2, file_count: processedFiles.length, files_skipped: skippedFiles.length },
        });
        return NextResponse.json({ error: `QA review failed: ${msg2}` }, { status: 500 });
      }
    } else {
      console.error("[procore/import] Review failed:", msg);
      void logAuditEvent({
        ...auditUser, company_id: String(company_id), action: AUDIT_ACTIONS.REVIEW_FAILED,
        entity_type: "inspection", entity_id: String(inspection_id), entity_name: inspection.name,
        project_id: String(project_id), project_name: project?.name ?? undefined,
        details: { error: msg, file_count: processedFiles.length, files_skipped: skippedFiles.length },
      });
      return NextResponse.json({ error: `QA review failed: ${msg}` }, { status: 500 });
    }
  }

  // ── 7. Save to history ─────────────────────────────────────────────────────
  // discipline_guide_used is already on reviewResult (set in claude.ts).
  // It is stored inside review_data JSONB so the report footer can display it
  // without requiring an ALTER TABLE migration. A dedicated column can be added
  // later: ALTER TABLE review_records ADD COLUMN discipline_guide_used TEXT;

  if (dryRun) {
    console.log(`[procore/import] DRY RUN — not saved. Score: ${reviewResult.total_score} (${reviewResult.score_band})`);
    return NextResponse.json({ success: true, dry_run: true, result: reviewResult, import_summary: { inspection_title: inspection.name, total_files: processedFiles.length, skipped_files: skippedFiles, not_retrieved_images: notRetrievedImages } });
  }

  await appendRecord({
    source: "procore",
    procore_project_id: project_id,
    procore_inspection_id: inspection_id,
    company_id: String(company_id),
    inspection_title: inspection.name,
    reviewed_at: new Date().toISOString(),
    score: reviewResult.total_score,
    score_band: reviewResult.score_band,
    package_assessment: reviewResult.package_assessment,
    procore_updated_at: inspection.updated_at ?? null,
    inspection_number_of_type: reviewResult.inspection_header.inspection_number_of_type ?? null,
    review_data: reviewResult,
    scoring_version_id:    reviewResult.scoring_version_id ?? null,
    scoring_version_label: reviewResult.scoring_version_label ?? null,
  });

  console.log(
    `[procore/import] Complete. Score: ${reviewResult.total_score} ` +
    `(${reviewResult.score_band}), assessment: ${reviewResult.package_assessment}`
  );

  void logAuditEvent({
    ...auditUser, company_id: String(company_id), action: AUDIT_ACTIONS.REVIEW_RUN,
    entity_type: "inspection", entity_id: String(inspection_id), entity_name: inspection.name,
    project_id: String(project_id), project_name: project?.name ?? undefined,
    details: {
      score:                 reviewResult.total_score,
      score_band:            reviewResult.score_band,
      file_count:            processedFiles.length,
      files_skipped:         skippedFiles.length,
      scoring_source:        reviewResult.scoring_source,
      scoring_version_label: reviewResult.scoring_version_label,
    },
  });

  // ── 8. Return ──────────────────────────────────────────────────────────────
  // Count attachments by source so the UI can surface exactly where every
  // attachment came from (or didn't come from).
  const attachmentsBySource: Record<string, number> = {};
  for (const ref of attachmentRefs) {
    attachmentsBySource[ref.source] = (attachmentsBySource[ref.source] ?? 0) + 1;
  }

  const topLevelKeys = Object.keys(inspection as unknown as Record<string, unknown>).sort();

  return NextResponse.json({
    success: true,
    result: reviewResult,
    import_summary: {
      inspection_title:     inspection.name,
      total_files:          processedFiles.length,
      imported_files:       importedFiles,
      skipped_files:        skippedFiles,
      items_included:       allItems.length,
      attachments_found:    uniqueAttachmentRefs.length,
      not_retrieved_images: notRetrievedImages,
    },
    diagnostics: {
      procore_top_level_keys: topLevelKeys,
      counts: {
        items:     inspection.items?.length ?? 0,
        sections:  inspection.sections?.length ?? 0,
        responses: inspection.responses?.length ?? 0,
        topLevelAttachments: inspection.attachments?.length ?? 0,
        flattenedItems: allItems.length,
      },
      attachments_by_source: attachmentsBySource,
      attachments_total: attachmentRefs.length,
      attachments_unique: uniqueAttachmentRefs.length,
      attachments_seen_without_url: attachmentsSeenWithoutUrl,
      attachments_dropped_for_size: droppedForSize,
      attachments_total_bytes: totalBytes,
      first_raw_attachment: withoutLinks(firstRawAttachment),
      project_loaded: !!project,
      project_load_error: projectLoadError,
      project_name:   project?.name ?? null,
      project_number: project?.project_number ?? null,
      sample_items: allItems.slice(0, 5).map(it => ({
        id: it.id,
        position: it.position,
        description: it.description?.slice(0, 100) ?? null,
        has_response: !!it.response,
        has_list_item_responses: (it.list_item_responses?.length ?? 0) > 0,
        direct_attachment_count:
          (it.attachments?.length ?? 0) +
          (it.response?.attachments?.length ?? 0) +
          (it.list_item_responses ?? []).reduce((n, r) => n + (r.attachments?.length ?? 0), 0),
        direct_photo_count:
          (it.photos?.length ?? 0) +
          (it.response?.photos?.length ?? 0) +
          (it.list_item_responses ?? []).reduce((n, r) => n + (r.photos?.length ?? 0), 0),
        answer: it.response?.answer ?? it.list_item_responses?.[0]?.answer ?? null,
      })),
    },
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * Converts the Procore inspection object into a readable text file formatted
 * to mirror the Procore PDF export. This is always the first file in the
 * bundle and serves as the ITP form for Claude's reviewer. It MUST populate
 * every field the reviewer looks up in inspection_header (project_name,
 * project_number, itp_name, itp_number, inspection_number_of_type,
 * closed_by, etc.) so they appear in the final report.
 */
function buildInspectionText(
  insp: ProcoreInspection,
  items: ProcoreInspectionItem[],
  project: ProcoreProject | null
): string {
  const lines: string[] = [];

  // ── Header ───────────────────────────────────────────────────────────────
  lines.push(`PROCORE INSPECTION RECORD — IMPORTED VIA API`);
  lines.push(`═════════════════════════════════════════════════════════════════`);
  lines.push(``);
  lines.push(`This text file is an automatically-generated export of a Procore`);
  lines.push(`Inspection record. Photographs and attached PDFs referenced below`);
  lines.push(`are included as separate files in this same bundle.`);
  lines.push(``);

  // ── Project ──────────────────────────────────────────────────────────────
  const projectNumber = deriveProjectNumber(project);
  const projectName = project?.name ?? project?.display_name ?? "(unknown)";

  lines.push(`PROJECT`);
  lines.push(`───────`);
  lines.push(`Project Name:          ${projectName}`);
  lines.push(`Project Number:        ${projectNumber ?? "(not set in Procore)"}`);
  if (project?.display_name && project.display_name !== project.name) {
    lines.push(`Display Name:          ${project.display_name}`);
  }
  lines.push(``);

  // ── Inspection meta — mirror the fields on the Procore PDF cover page ────
  const numberOfType =
    insp.number ??
    (typeof insp.inspection_number === "number" || typeof insp.inspection_number === "string"
      ? String(insp.inspection_number)
      : null) ??
    (typeof insp.position_of_type === "number" || typeof insp.position_of_type === "string"
      ? String(insp.position_of_type)
      : null);

  lines.push(`INSPECTION / ITP`);
  lines.push(`────────────────`);
  lines.push(`ITP Name:              ${insp.name}`);
  if (insp.list_template_name && insp.list_template_name !== insp.name) {
    lines.push(`Template:              ${insp.list_template_name}`);
  }
  if (insp.identifier) {
    lines.push(`Identifier:            ${insp.identifier}`);
  }
  if (numberOfType) {
    lines.push(`ITP Number of Type:    #${numberOfType}   (the ${ordinal(numberOfType)} inspection of this type on the project)`);
  }
  lines.push(`Status:                ${insp.status}`);
  if (insp.inspection_type?.name) lines.push(`Inspection Type:       ${insp.inspection_type.name}`);
  if (insp.trade?.name)           lines.push(`Trade:                 ${insp.trade.name}`);
  if (insp.location?.name)        lines.push(`Location:              ${insp.location.name}`);

  // Spec section — Procore's current API uses `specification_section`; older
  // tenants used `spec_section`. Support both.
  const specLabel =
    insp.specification_section?.label ??
    insp.specification_section?.number ??
    insp.spec_section?.section_number ??
    null;
  const specDesc =
    insp.specification_section?.description ??
    insp.spec_section?.description ??
    null;
  if (specLabel || specDesc) {
    lines.push(`Spec Section:          ${[specLabel, specDesc].filter(Boolean).join(" ")}`.trim());
  }

  if (insp.inspection_date)            lines.push(`Inspection Date:       ${fmtDate(insp.inspection_date)}`);
  // Procore uses `due_at` on the current API; `due_date` is a legacy fallback
  const dueAt = insp.due_at ?? insp.due_date;
  if (dueAt)                           lines.push(`Due Date:              ${fmtDate(dueAt)}`);
  if (insp.created_at)                 lines.push(`Created At:            ${fmtDate(insp.created_at)}`);
  if (insp.closed_at)                  lines.push(`Closed At:             ${fmtDate(insp.closed_at)}`);
  if (insp.updated_at)                 lines.push(`Last Updated:          ${fmtDate(insp.updated_at)}`);

  if (insp.created_by?.name) lines.push(`Created By:            ${insp.created_by.name}`);
  if (insp.closed_by?.name)  lines.push(`Closed By:             ${insp.closed_by.name}${insp.closed_at ? ` on ${fmtDate(insp.closed_at)}` : ""}`);

  // Inspector(s) — Procore's current API returns `inspectors` plural; we fall
  // back to the singular `inspector` if that's all we have.
  const inspectorNames: string[] = [];
  if (insp.inspectors && insp.inspectors.length > 0) {
    for (const i of insp.inspectors) if (i?.name) inspectorNames.push(i.name);
  } else if (insp.inspector?.name) {
    inspectorNames.push(insp.inspector.name);
  }
  if (inspectorNames.length > 0) {
    lines.push(`Inspector${inspectorNames.length > 1 ? "s" : ""}:            ${inspectorNames.join(", ")}`);
  }

  if (insp.point_of_contact?.name) lines.push(`Point of Contact:      ${insp.point_of_contact.name}`);

  // Responsible party — `responsible_contractor` on older tenants,
  // `responsible_party` on current API
  const responsibleName =
    insp.responsible_contractor?.name ?? insp.responsible_party?.name ?? null;
  if (responsibleName) {
    lines.push(`Responsible Contractor:${responsibleName}`);
  }

  if (insp.assignees && insp.assignees.length > 0) {
    lines.push(`Assignee(s):           ${insp.assignees.map(a => a.name).join(", ")}`);
  }

  // Counts summary (mirrors the bar at the top of the Procore PDF). The
  // current API uses `*_item_count` names; older tenants used `*_count` +
  // `items_count`. Prefer new names, fall back to legacy.
  const conforming  = insp.conforming_item_count ?? insp.conforming_count ?? null;
  const deficient   = insp.deficient_item_count  ?? insp.deficient_count  ?? null;
  const na          = insp.na_item_count         ?? insp.not_applicable_count ?? null;
  const neutral     = insp.neutral_item_count    ?? insp.neutral_count    ?? null;
  const yesCount    = insp.yes_item_count        ?? null;
  const notInspected= insp.not_inspected_item_count ?? null;
  const totalItems  = insp.item_total            ?? insp.item_count       ?? insp.items_count ?? null;

  const counts = [
    totalItems   != null ? `Items: ${totalItems}`        : null,
    conforming   != null ? `Conforming: ${conforming}`   : null,
    deficient    != null ? `Deficient: ${deficient}`     : null,
    na           != null ? `N/A: ${na}`                  : null,
    neutral      != null ? `Neutral: ${neutral}`         : null,
    yesCount     != null ? `Yes: ${yesCount}`            : null,
    notInspected != null ? `Not Inspected: ${notInspected}` : null,
  ].filter(Boolean);
  if (counts.length > 0) {
    lines.push(``);
    lines.push(`Result Counters:       ${counts.join(" · ")}`);
  }

  if (insp.description?.trim()) {
    lines.push(``);
    lines.push(`Description:`);
    lines.push(insp.description.trim());
  }

  // ── Items ────────────────────────────────────────────────────────────────
  lines.push(``);
  lines.push(`═════════════════════════════════════════════════════════════════`);
  lines.push(`INSPECTION ITEMS`);
  lines.push(`═════════════════════════════════════════════════════════════════`);

  if (items.length === 0) {
    lines.push(``);
    lines.push(`(No checklist items were returned by the Procore API for this inspection.`);
    lines.push(`The reviewer should treat this as an incomplete import, not an empty ITP.)`);
  } else {
    for (const it of items) {
      const pos = it.position != null ? `${it.position}. ` : "";
      const desc = it.description?.trim() || it.name?.trim() || "(no description)";
      lines.push(``);
      lines.push(`${pos}${desc}`);

      // Response answers + comments from every shape Procore may use
      const answers: string[] = [];
      const comments: string[] = [];
      let responseAttachmentCount = 0;
      let responsePhotoCount = 0;

      const legacyResp = (insp.responses ?? []).find(r => r.inspection_item?.id === it.id);
      if (legacyResp) {
        if (legacyResp.answer) answers.push(legacyResp.answer);
        if (legacyResp.comment) comments.push(legacyResp.comment);
        responseAttachmentCount += legacyResp.attachments?.length ?? 0;
      }
      if (it.response) {
        if (it.response.answer) answers.push(it.response.answer);
        if (it.response.comment) comments.push(it.response.comment);
        responseAttachmentCount += it.response.attachments?.length ?? 0;
        responsePhotoCount += it.response.photos?.length ?? 0;
      }
      for (const r of it.list_item_responses ?? []) {
        if (r.answer) answers.push(r.answer);
        if (r.comment) comments.push(r.comment);
        responseAttachmentCount += r.attachments?.length ?? 0;
        responsePhotoCount += r.photos?.length ?? 0;
      }

      if (answers.length > 0) lines.push(`   Answer:        ${dedupe(answers).join(" / ")}`);
      for (const c of dedupe(comments)) lines.push(`   Comment:       ${c}`);
      if (it.status) lines.push(`   Status:        ${it.status}`);

      const directAtt = it.attachments?.length ?? 0;
      const directPhotos = it.photos?.length ?? 0;
      const totalAtt = directAtt + responseAttachmentCount;
      const totalPhotos = directPhotos + responsePhotoCount;
      if (totalAtt > 0 || totalPhotos > 0) {
        const parts = [];
        if (totalAtt > 0) parts.push(`${totalAtt} file attachment${totalAtt > 1 ? "s" : ""}`);
        if (totalPhotos > 0) parts.push(`${totalPhotos} photo${totalPhotos > 1 ? "s" : ""}`);
        lines.push(`   Evidence:      ${parts.join(", ")}  (included as separate files in this bundle)`);

        // List filenames so the reviewer can cross-reference which file
        // belongs to which item
        const names: string[] = [];
        for (const a of it.attachments ?? []) names.push(a.filename ?? `attachment_${a.id}`);
        for (const p of it.photos ?? []) names.push(p.filename ?? p.attachment?.filename ?? `photo_${p.id}.jpg`);
        for (const a of it.response?.attachments ?? []) names.push(a.filename ?? `attachment_${a.id}`);
        for (const p of it.response?.photos ?? []) names.push(p.filename ?? `photo_${p.id}.jpg`);
        for (const r of it.list_item_responses ?? []) {
          for (const a of r.attachments ?? []) names.push(a.filename ?? `attachment_${a.id}`);
          for (const p of r.photos ?? []) names.push(p.filename ?? `photo_${p.id}.jpg`);
        }
        for (const n of dedupe(names)) lines.push(`     • ${n}`);
      }

      // Linked observations
      if (it.observations && it.observations.length > 0) {
        lines.push(`   Observations:  ${it.observations.length} linked`);
        for (const o of it.observations) {
          lines.push(`     • ${o.name ?? `observation_${o.id}`}${o.description ? ` — ${o.description}` : ""}`);
        }
      }
    }
  }

  // ── Top-level attachments ────────────────────────────────────────────────
  const topLevelAtt = insp.attachments?.length ?? 0;
  if (topLevelAtt > 0) {
    lines.push(``);
    lines.push(`─── INSPECTION-LEVEL ATTACHMENTS ────────────────────────────────`);
    lines.push(`${topLevelAtt} attachment(s) recorded against the inspection itself.`);
    for (const att of insp.attachments ?? []) {
      lines.push(`  • ${att.filename ?? `attachment_${att.id}`}`);
    }
  }

  return lines.join("\n");
}

// ── Small formatting helpers ───────────────────────────────────────────────

/**
 * Returns Procore's project_number if set, otherwise tries to infer one from
 * the project name. Fleek's convention is that the number is the first token
 * before a space (e.g. "013 222 — 234 Bondi Rd" → "013").
 */
function deriveProjectNumber(project: ProcoreProject | null): string | null {
  if (!project) return null;
  if (project.project_number && project.project_number.trim()) {
    return project.project_number.trim();
  }
  const match = project.name?.match(/^\s*(\d{2,6})(?:\s|[-–—])/);
  return match ? match[1] : null;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleString("en-AU", { timeZone: "Australia/Sydney" });
  } catch {
    return iso;
  }
}

function ordinal(n: string | number): string {
  const num = typeof n === "number" ? n : parseInt(n, 10);
  if (isNaN(num)) return String(n);
  const s = ["th", "st", "nd", "rd"];
  const v = num % 100;
  return num + (s[(v - 20) % 10] || s[v] || s[0]);
}

function dedupe<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}

/**
 * Resolves the effective MIME type from either the content_type field
 * or by inferring from the file extension. Returns "" if unknown.
 */
function normaliseMime(contentType: string | null | undefined, filename: string): string {
  const ct = (contentType ?? "").toLowerCase().split(";")[0].trim();
  if (ct && ct !== "application/octet-stream") return ct;

  // Fall back to extension
  const ext = filename.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "pdf":
      return "application/pdf";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "msg":
      return "application/vnd.ms-outlook";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "doc":
      return "application/msword";
    default:
      return ct || "";
  }
}
