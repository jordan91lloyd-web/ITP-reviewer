// ─── /api/permissions/connector ──────────────────────────────────────────────
// The Claude connector, per user. The owner only (admin module). No screen uses
// it since the Permissions tab was removed: call it by hand when needed.
// GET  → { connected: string[] }   emails that have a live Claude connector
// POST { email } → ends that user's Claude connector: every connector token and
//      unused approval code issued for them is deleted. Their website login
//      and their stored Procore sign-in are untouched, and they can connect
//      Claude again while they still have access to Holdpoint.

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requirePermission } from "@/lib/route-auth";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

const COMPANY_ID = process.env.FLEEK_COMPANY_ID ?? "";

function db() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "admin", "admin");
  if (auth.error) return auth.error;

  const supabase = db();
  const { data: tokens, error } = await supabase
    .from("mcp_oauth_tokens")
    .select("procore_user_id")
    .gt("refresh_expires_at", new Date().toISOString())
    .limit(1000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const ids = [...new Set((tokens ?? []).map((t) => String(t.procore_user_id)))];
  if (!ids.length) return NextResponse.json({ connected: [] });

  const { data: users, error: usersError } = await supabase
    .from("saas_users")
    .select("email, procore_user_id")
    .eq("company_id", COMPANY_ID)
    .in("procore_user_id", ids);
  if (usersError) return NextResponse.json({ error: usersError.message }, { status: 500 });
  return NextResponse.json({ connected: (users ?? []).map((u) => String(u.email).toLowerCase()) });
}

export async function POST(request: NextRequest) {
  const auth = await requirePermission(request, "admin", "admin");
  if (auth.error) return auth.error;

  let body: { email?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const email = typeof body.email === "string" ? body.email.toLowerCase().trim() : "";
  if (!email) return NextResponse.json({ error: "email is required" }, { status: 400 });

  const supabase = db();
  const { data: user, error: userError } = await supabase
    .from("saas_users")
    .select("email, name, procore_user_id")
    .eq("company_id", COMPANY_ID)
    .eq("email", email)
    .maybeSingle();
  if (userError) return NextResponse.json({ error: userError.message }, { status: 500 });
  if (!user) return NextResponse.json({ error: "No such user." }, { status: 404 });
  if (!user.procore_user_id) {
    return NextResponse.json({ error: "This user has no Procore id on record. They need to log in to Holdpoint once first." }, { status: 409 });
  }

  const id = String(user.procore_user_id);
  const { data: removed, error: tokenError } = await supabase.from("mcp_oauth_tokens").delete().eq("procore_user_id", id).select("access_token_hash");
  if (tokenError) return NextResponse.json({ error: tokenError.message }, { status: 500 });
  const { error: codeError } = await supabase.from("mcp_oauth_codes").delete().eq("procore_user_id", id);
  if (codeError) return NextResponse.json({ error: codeError.message }, { status: 500 });

  void logAuditEvent({
    company_id: COMPANY_ID,
    user_id: auth.email,
    user_name: auth.email,
    user_email: auth.email,
    action: AUDIT_ACTIONS.CLAUDE_CONNECTOR_DISCONNECTED,
    entity_name: user.name ?? email,
    details: { target_email: email, tokens_removed: removed?.length ?? 0 },
  });

  return NextResponse.json({ success: true, tokens_removed: removed?.length ?? 0 });
}
