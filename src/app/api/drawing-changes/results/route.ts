// GET /api/drawing-changes/results?company_id=X&project_id=Y
// or  /api/drawing-changes/results?scan_id=X
// or  /api/drawing-changes/results?company_id=X&project_id=Y&all=true
//     (returns all changes across all scans for the project)
// Returns scan metadata + changes grouped by discipline.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "drawing_changes", "view");
  if (auth.error) return auth.error;

  const scanId = request.nextUrl.searchParams.get("scan_id");
  const companyId = request.nextUrl.searchParams.get("company_id");
  const projectId = request.nextUrl.searchParams.get("project_id");
  const all = request.nextUrl.searchParams.get("all") === "true";

  const supabase = getSupabase();

  // ── All changes for a project (across all scans) ────────────────────────
  if (all && companyId && projectId) {
    const { data: allChanges, error: changesErr } = await supabase
      .from("drawing_revision_changes")
      .select("*")
      .eq("company_id", companyId)
      .eq("project_id", projectId)
      .order("discipline", { ascending: true })
      .order("drawing_number", { ascending: true })
      .order("created_at", { ascending: true });

    if (changesErr) {
      return NextResponse.json({ error: changesErr.message }, { status: 500 });
    }

    const changes = allChanges ?? [];

    // Group by discipline
    const byDiscipline: Record<string, typeof changes> = {};
    for (const change of changes) {
      const disc = change.discipline || "Other";
      if (!byDiscipline[disc]) byDiscipline[disc] = [];
      byDiscipline[disc].push(change);
    }

    // All scans
    const { data: scanList } = await supabase
      .from("drawing_revision_scans")
      .select("id, created_at, status, total_drawings, completed_drawings, failed_drawings")
      .eq("company_id", companyId)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(20);

    // Unique drawings scanned
    const uniqueDrawings = new Set(changes.map((c) => c.drawing_number));

    return NextResponse.json({
      scan: null,
      changes,
      by_discipline: byDiscipline,
      all_scans: scanList ?? [],
      summary: {
        total_changes: changes.length,
        total_drawings_scanned: uniqueDrawings.size,
        total_scans: scanList?.length ?? 0,
      },
    });
  }

  // ── Single scan ─────────────────────────────────────────────────────────
  let scanQuery = supabase
    .from("drawing_revision_scans")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1);

  if (scanId) {
    scanQuery = supabase
      .from("drawing_revision_scans")
      .select("*")
      .eq("id", scanId)
      .limit(1);
  } else if (companyId && projectId) {
    scanQuery = supabase
      .from("drawing_revision_scans")
      .select("*")
      .eq("company_id", companyId)
      .eq("project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(1);
  } else {
    return NextResponse.json(
      { error: "scan_id or (company_id + project_id) required" },
      { status: 400 }
    );
  }

  const { data: scans, error: scanErr } = await scanQuery;
  if (scanErr) {
    return NextResponse.json({ error: scanErr.message }, { status: 500 });
  }
  if (!scans || scans.length === 0) {
    return NextResponse.json({ scan: null, changes: [], by_discipline: {}, all_scans: [] });
  }

  const scan = scans[0];

  const { data: changes, error: changesErr } = await supabase
    .from("drawing_revision_changes")
    .select("*")
    .eq("scan_id", scan.id)
    .order("discipline", { ascending: true })
    .order("drawing_number", { ascending: true })
    .order("created_at", { ascending: true });

  if (changesErr) {
    return NextResponse.json({ error: changesErr.message }, { status: 500 });
  }

  const byDiscipline: Record<string, typeof changes> = {};
  for (const change of changes ?? []) {
    const disc = change.discipline || "Other";
    if (!byDiscipline[disc]) byDiscipline[disc] = [];
    byDiscipline[disc].push(change);
  }

  let allScans: { id: string; created_at: string; status: string; total_drawings: number; completed_drawings: number }[] = [];
  if (scan.company_id && scan.project_id) {
    const { data: scanList } = await supabase
      .from("drawing_revision_scans")
      .select("id, created_at, status, total_drawings, completed_drawings")
      .eq("company_id", scan.company_id)
      .eq("project_id", scan.project_id)
      .order("created_at", { ascending: false })
      .limit(20);
    allScans = scanList ?? [];
  }

  return NextResponse.json({
    scan,
    changes: changes ?? [],
    by_discipline: byDiscipline,
    all_scans: allScans,
  });
}
