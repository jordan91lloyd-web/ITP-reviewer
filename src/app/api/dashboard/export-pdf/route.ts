// ─── POST /api/dashboard/export-pdf ──────────────────────────────────────────
// Thin audit-logging endpoint called by the client whenever a bulk PDF export
// is initiated. The actual export is performed client-side; this route exists
// solely to record the action in the audit trail.
//
// Body: { company_id, inspection_count, export_type, inspection_names }

import { wrongCompany } from "@/lib/own-company";
import { NextRequest, NextResponse } from "next/server";
import { logAuditEvent, resolveAuditUser, AUDIT_ACTIONS } from "@/lib/audit";
import { requirePermission } from "@/lib/route-auth";

export async function POST(request: NextRequest) {
  const auth = await requirePermission(request, "itp_reviews", "view");
  if (auth.error) return auth.error;
  const accessToken = auth.token;

  let body: {
    company_id:        string;
    inspection_count:  number;
    export_type:       "separate" | "zip";
    inspection_names?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { company_id, inspection_count, export_type, inspection_names } = body;
  {
    const refused = company_id ? wrongCompany(company_id) : null;
    if (refused) return refused;
  }
  if (!company_id || inspection_count == null || !export_type) {
    return NextResponse.json(
      { error: "company_id, inspection_count, and export_type are required." },
      { status: 400 }
    );
  }

  const auditUser = await resolveAuditUser(accessToken);
  void logAuditEvent({
    ...auditUser,
    company_id,
    action: AUDIT_ACTIONS.PDF_EXPORTED,
    details: {
      inspection_count,
      export_type,
      inspection_names: inspection_names ?? [],
    },
  });

  return NextResponse.json({ ok: true });
}
