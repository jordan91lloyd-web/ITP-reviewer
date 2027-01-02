// ─── GET /api/documents/download ─────────────────────────────────────────────
// Streams the company's scoring guide after the permission check. The bucket
// is private: there is no public or signed link to the file.

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { requirePermission } from "@/lib/route-auth";

const BUCKET = "documents";

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "itp_reviews", "view");
  if (auth.error) return auth.error;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const companyId = process.env.FLEEK_COMPANY_ID ?? "default";
  if (!url || !key) return NextResponse.json({ error: "Storage is not configured." }, { status: 503 });

  const { data, error } = await createClient(url, key).storage.from(BUCKET).download(`${companyId}/scoring-guidelines.docx`);
  if (error || !data) return NextResponse.json({ error: "No scoring guide has been uploaded." }, { status: 404 });

  const bytes = Buffer.from(await data.arrayBuffer());
  // The upload accepts .docx, .doc and .pdf under one stored name: say what the bytes are.
  const isPdf = bytes.subarray(0, 4).toString("latin1") === "%PDF";
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const [type, ext] = isPdf
    ? ["application/pdf", "pdf"]
    : isZip
      ? ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"]
      : ["application/msword", "doc"];

  return new NextResponse(bytes, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="scoring-guidelines.${ext}"`,
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
