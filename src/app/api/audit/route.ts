// ─── GET /api/audit ───────────────────────────────────────────────────────────
// Returns paginated audit log entries for a company.
//
// Query params:
//   company_id  — required
//   action      — optional filter e.g. "review_run"
//   project_id  — optional Procore project ID filter
//   user_name   — optional exact user_name filter
//   from        — optional ISO date string (inclusive)
//   to          — optional ISO date string (inclusive, treated as end-of-day)
//   page        — 1-based page number (default 1)
//   limit       — rows per page (default 50, max 100)

import { wrongCompany } from "@/lib/own-company";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requirePermission } from "@/lib/route-auth";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "audit", "view");
  if (auth.error) return auth.error;

  const sp         = request.nextUrl.searchParams;
  const company_id = sp.get("company_id");
  {
    const refused = company_id ? wrongCompany(company_id) : null;
    if (refused) return refused;
  }
  if (!company_id) {
    return NextResponse.json({ error: "company_id is required." }, { status: 400 });
  }

  const action     = sp.get("action")     ?? null;
  const project_id = sp.get("project_id") ?? null;
  const user_name  = sp.get("user_name")  ?? null;
  const from       = sp.get("from")       ?? null;
  const to         = sp.get("to")         ?? null;
  const page       = Math.max(1, parseInt(sp.get("page")  ?? "1",  10));
  const limit      = Math.min(100, Math.max(1, parseInt(sp.get("limit") ?? "50", 10)));
  const offset     = (page - 1) * limit;

  let query = supabase
    .from("audit_log")
    .select("*", { count: "exact" })
    .eq("company_id", company_id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (action)     query = query.eq("action",     action);
  if (project_id) query = query.eq("project_id", project_id);
  if (user_name)  query = query.eq("user_name",  user_name);
  if (from)       query = query.gte("created_at", from);
  if (to) {
    // Treat "to" as end-of-day by appending T23:59:59Z if no time component
    const toEnd = to.includes("T") ? to : `${to}T23:59:59Z`;
    query = query.lte("created_at", toEnd);
  }

  const { data, error, count } = await query;

  if (error) {
    console.error("[audit/route] Supabase error:", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const total       = count ?? 0;
  const total_pages = Math.max(1, Math.ceil(total / limit));

  return NextResponse.json({
    events:      data ?? [],
    total,
    page,
    limit,
    total_pages,
  });
}
