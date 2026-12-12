// ─── POST /api/procore/bulk-queue/process ─────────────────────────────────────
// Processes ONE queued item from a bulk_queue_jobs row and returns.
// Called by GET /api/cron/process-queue every 2 minutes — no self-chaining.
// Can also be called directly for manual triggering.

import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedCronRequest } from "@/lib/cron-auth";
import { createClient } from "@supabase/supabase-js";
import { getValidToken } from "@/lib/token-store";

export const maxDuration = 300;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

interface QueueItem {
  inspection_id: number;
  project_id:    string;
  status:        "queued" | "processing" | "done" | "failed";
  error?:        string;
  started_at?:   string;   // set when an item is claimed (used to detect stuck items)
  attempts?:     number;   // how many times the item has been claimed
}

type JobRow = {
  id: string;
  status: string;
  items: QueueItem[] | null;
  company_id: string;
  user_id?: string | null;
  updated_at: string;
};

type ClaimResult =
  | { kind: "not_found" }
  | { kind: "not_running"; status: string }
  | { kind: "busy" }
  | { kind: "completed" }
  | { kind: "claimed"; item: QueueItem; companyId: string; userId: string | undefined };

/** Item still being worked on by another run (claimed within STALE window). */
const PROCESSING_STALE_MS = 10 * 60 * 1000;

function finalStatus(items: QueueItem[]): string | undefined {
  if (items.some(i => i.status === "queued" || i.status === "processing")) return undefined;
  return items.some(i => i.status === "failed") ? "failed" : "completed";
}

async function readJob(jobId: string): Promise<JobRow | null> {
  const { data, error } = await supabase
    .from("bulk_queue_jobs")
    .select("*")
    .eq("id", jobId)
    .single();
  if (error || !data) return null;
  return data as JobRow;
}

/**
 * Writes items (and optional status) only if the row's updated_at still equals
 * `expectedUpdatedAt`. Returns true if the write won.
 */
async function casWrite(
  jobId: string,
  expectedUpdatedAt: string,
  items: QueueItem[],
  status?: string,
): Promise<boolean> {
  const patch: Record<string, unknown> = { items, updated_at: new Date().toISOString() };
  if (status) patch.status = status;
  const { data, error } = await supabase
    .from("bulk_queue_jobs")
    .update(patch)
    .eq("id", jobId)
    .eq("updated_at", expectedUpdatedAt)
    .select("id");
  if (error) {
    console.error("[bulk-queue/process] casWrite error:", error.message);
    return false;
  }
  return (data?.length ?? 0) > 0;
}

async function claimNextItem(jobId: string): Promise<ClaimResult> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const job = await readJob(jobId);
    if (!job) return { kind: "not_found" };
    if (job.status !== "running") return { kind: "not_running", status: job.status };

    const items = [...(job.items ?? [])];
    const now = Date.now();

    // Another run is still working on an item — don't start a second one.
    const activeElsewhere = items.some(
      i => i.status === "processing" && i.started_at && now - new Date(i.started_at).getTime() < PROCESSING_STALE_MS,
    );
    if (activeElsewhere) return { kind: "busy" };

    const idx = items.findIndex(i => i.status === "queued");
    if (idx === -1) {
      const status = finalStatus(items);
      if (status) await casWrite(jobId, job.updated_at, items, status);
      return { kind: "completed" };
    }

    const claimed: QueueItem = {
      ...items[idx],
      status: "processing",
      started_at: new Date().toISOString(),
      attempts: (items[idx].attempts ?? 0) + 1,
    };
    items[idx] = claimed;

    if (await casWrite(jobId, job.updated_at, items)) {
      return {
        kind: "claimed",
        item: claimed,
        companyId: job.company_id,
        userId: job.user_id ?? undefined,
      };
    }
    // Lost the race — someone else changed the job. Re-read and try again.
  }
  return { kind: "busy" };
}

/**
 * Re-reads the job and patches only the item for `inspectionId`, so we never
 * overwrite progress written by another run. Closes the job when nothing is
 * left queued or processing.
 */
async function patchItem(jobId: string, inspectionId: number, patch: Partial<QueueItem>): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const job = await readJob(jobId);
    if (!job) return;
    const items = [...(job.items ?? [])];
    const idx = items.findIndex(i => i.inspection_id === inspectionId);
    if (idx === -1) return;
    const next: QueueItem = { ...items[idx], ...patch };
    if (patch.status === "done" || patch.status === "failed") delete next.started_at;
    if (next.error === undefined) delete next.error;
    items[idx] = next;
    if (await casWrite(jobId, job.updated_at, items, finalStatus(items))) return;
  }
  console.error(`[bulk-queue/process] patchItem gave up for job ${jobId} inspection ${inspectionId}`);
}

export async function POST(request: NextRequest) {
  // Internal-only: called by the cron and by bulk-queue/auto with CRON_SECRET.
  // Previously unauthenticated — anyone could trigger reviews (Claude spend)
  // using stored Procore tokens.
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { job_id?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const { job_id } = body;
  if (!job_id) {
    return NextResponse.json({ error: "job_id is required." }, { status: 400 });
  }

  // ── Claim one queued item (compare-and-set on updated_at) ──────────────────
  // Two runs can overlap (cron ticks every 2 min, an import can take longer).
  // The claim only succeeds if nobody changed the job since we read it, so an
  // item can never be picked up twice, and later writes patch only our item.
  const claim = await claimNextItem(job_id);
  if (claim.kind === "not_found")   return NextResponse.json({ error: "Job not found." }, { status: 404 });
  if (claim.kind === "not_running") return NextResponse.json({ message: "Job not running.", status: claim.status });
  if (claim.kind === "busy")        return NextResponse.json({ status: "busy" });
  if (claim.kind === "completed")   return NextResponse.json({ status: "completed" });

  const { item, companyId, userId } = claim;

  // Resolve a fresh token
  if (!userId) {
    await patchItem(job_id, item.inspection_id, { status: "failed", error: "Job missing user_id — re-queue from the dashboard" });
    return NextResponse.json({ status: "token_error" });
  }

  const token = await getValidToken(companyId, userId);
  if (!token) {
    await patchItem(job_id, item.inspection_id, { status: "failed", error: "Token unavailable — please log in again" });
    return NextResponse.json({ status: "token_error" });
  }

  // Call the import route
  const baseUrl = new URL(request.url).origin;
  try {
    const importRes = await fetch(`${baseUrl}/api/procore/import`, {
      method:  "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie:         `procore_access_token=${token}`,
      },
      body: JSON.stringify({
        inspection_id: item.inspection_id,
        project_id:    item.project_id,
        company_id:    companyId,
      }),
    });

    const importData = await importRes.json().catch(() => ({})) as Record<string, unknown>;

    if (!importRes.ok || !importData.success) {
      throw new Error((importData.error as string | undefined) ?? `HTTP ${importRes.status}`);
    }

    await patchItem(job_id, item.inspection_id, { status: "done", error: undefined });

    // Fire generate-action-items (best-effort, no await)
    const result = importData.result as Record<string, unknown> | undefined;
    void fetch(`${baseUrl}/api/procore/generate-action-items`, {
      method:  "POST",
      headers: { "Content-Type": "application/json", Cookie: `procore_access_token=${token}` },
      body:    JSON.stringify({
        inspection_id:    String(item.inspection_id),
        project_id:       item.project_id,
        company_id:       companyId,
        review_summary:   (result?.executive_summary as string | undefined) ?? "",
        key_issues:       ((result?.key_issues as Array<{ title: string }> | undefined) ?? []).map(i => i.title),
        missing_evidence: ((result?.missing_evidence as Array<{ evidence_type: string }> | undefined) ?? []).map(m => m.evidence_type),
        score:            (result?.total_score as number | undefined) ?? 0,
        score_band:       (result?.score_band as string | undefined) ?? "",
        itp_name:         ((result?.inspection_header as Record<string, unknown> | undefined)?.itp_number as string | undefined)
                            ?? String(item.inspection_id),
      }),
    });

  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await patchItem(job_id, item.inspection_id, { status: "failed", error: errMsg });
  }

  return NextResponse.json({ status: "processed", inspection_id: item.inspection_id });
}
