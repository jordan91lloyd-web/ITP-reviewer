// ─── GET /api/admin/documents/discipline-guide?id=<guide-id> ─────────────────
// One discipline guide as a PDF in the Signal layout (components/GuidePDF.tsx).
// The words are the same text the review is given (lib/discipline-guides.ts).
// Open to anyone who can see ITP reviews: it is reference reading, linked from
// the How it works page.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { DISCIPLINE_GUIDES } from "@/lib/discipline-guides";
import { disciplineGuideDoc } from "@/lib/scoring-guide";
import { renderGuidePdf } from "@/components/GuidePDF";

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "itp_reviews", "view");
  if (auth.error) return auth.error;

  const id = new URL(request.url).searchParams.get("id");
  const guide = id ? DISCIPLINE_GUIDES.find((g) => g.id === id) : null;
  if (!guide) return NextResponse.json({ error: "Guide not found." }, { status: 404 });

  const pdf = await renderGuidePdf(disciplineGuideDoc(guide));
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="signal-discipline-guide-${guide.id}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
