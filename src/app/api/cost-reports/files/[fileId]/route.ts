// ─── GET /api/cost-reports/files/{fileId} — download one built file ──────────
// The bucket is private and there are no signed links: the bytes are read with
// the service role after the permission check and streamed back from here.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { AUDIT_ACTIONS, logAuditEvent, resolveAuditUser } from "@/lib/audit";
import { readFile } from "@/lib/cost-report-store/store";
import { COST_REPORTS_COMPANY_ID, failed, isUuid, notFound } from "@/lib/cost-report-store/web";

export async function GET(request: NextRequest, context: { params: Promise<{ fileId: string }> }) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const { fileId } = await context.params;
  if (!isUuid(fileId)) return notFound("File");
  try {
    const found = await readFile(COST_REPORTS_COMPANY_ID, fileId);
    if (!found) return notFound("File");
    const { file, bytes } = found;

    const user = await resolveAuditUser(auth.token);
    void logAuditEvent({
      company_id: COST_REPORTS_COMPANY_ID,
      ...user,
      action: AUDIT_ACTIONS.COST_REPORT_FILE_DOWNLOADED,
      details: { file_id: file.id, report_id: file.report_id, file_name: file.file_name },
    });

    // An ASCII fallback name plus the real name (RFC 5987) for anything else.
    const ascii = file.file_name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": file.mime_type ?? "application/octet-stream",
        "Content-Length": String(bytes.length),
        "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return failed(err, "Downloading the file");
  }
}
