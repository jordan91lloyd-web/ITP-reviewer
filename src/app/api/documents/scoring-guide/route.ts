// ─── GET /api/documents/scoring-guide ────────────────────────────────────────
// The ITP scoring guide as a PDF in the Signal layout. Built on request from
// lib/scoring-guide.ts, which reads its numbers from the scoring engine, so the
// download always matches how reviews are scored today.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { FRAMEWORK_VERSION, scoringGuideDoc } from "@/lib/scoring-guide";
import { renderGuidePdf } from "@/components/GuidePDF";

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "itp_reviews", "view");
  if (auth.error) return auth.error;

  const pdf = await renderGuidePdf(scoringGuideDoc());
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="signal-itp-scoring-guide-${FRAMEWORK_VERSION}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
