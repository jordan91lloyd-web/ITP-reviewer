// ─── /api/cost-reports/items — the questions a project carries ───────────────
// GET  ?project_id= — every question the project's cost reports have raised,
//      with its answer and the months it was first and last raised.
// POST { project_id, answers: [{ ref, status, answer }] } — record answers, so
//      next month's To confirm sheet shows them instead of asking again.
//      Needs edit access.
// Holdpoint's own data only: nothing here reads or changes Procore.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/route-auth";
import { AUDIT_ACTIONS, logAuditEvent, resolveAuditUser } from "@/lib/audit";
import { answerItems, listItems, type ItemAnswer } from "@/lib/cost-report-store/store";
import { COST_REPORTS_COMPANY_ID, badRequest, failed } from "@/lib/cost-report-store/web";

const STATUSES = ["open", "answered", "closed", "dropped"] as const;

function projectId(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,18}$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function GET(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "view");
  if (auth.error) return auth.error;
  const id = projectId(request.nextUrl.searchParams.get("project_id"));
  if (id === null) return badRequest("project_id is needed.");
  try {
    return NextResponse.json({ items: await listItems(COST_REPORTS_COMPANY_ID, id) });
  } catch (err) {
    return failed(err, "Reading the questions");
  }
}

export async function POST(request: NextRequest) {
  const auth = await requirePermission(request, "cost_reports", "edit");
  if (auth.error) return auth.error;
  const body = (await request.json().catch(() => ({}))) as { project_id?: unknown; answers?: unknown };
  const id = projectId(body.project_id);
  if (id === null) return badRequest("project_id is needed.");
  if (!Array.isArray(body.answers) || !body.answers.length || body.answers.length > 50) return badRequest("answers must list 1 to 50 answers.");

  const answers: ItemAnswer[] = [];
  for (const raw of body.answers as unknown[]) {
    const a = (raw ?? {}) as { ref?: unknown; status?: unknown; answer?: unknown };
    if (typeof a.ref !== "string" || !a.ref.trim() || a.ref.length > 200) return badRequest("Each answer needs the question's ref.");
    if (typeof a.status !== "string" || !(STATUSES as readonly string[]).includes(a.status)) return badRequest(`status must be one of: ${STATUSES.join(", ")}.`);
    const answer = typeof a.answer === "string" ? a.answer.trim().slice(0, 2000) : "";
    if (a.status !== "open" && !answer) return badRequest("Say what the answer is.");
    answers.push({ ref: a.ref.trim(), status: a.status as ItemAnswer["status"], answer: a.status === "open" ? null : answer });
  }

  try {
    const res = await answerItems(COST_REPORTS_COMPANY_ID, id, answers, auth.email);
    if (res.saved.length) {
      const user = await resolveAuditUser(auth.token);
      void logAuditEvent({
        company_id: COST_REPORTS_COMPANY_ID,
        ...user,
        action: AUDIT_ACTIONS.COST_REPORT_QUESTION_ANSWERED,
        entity_type: "project",
        entity_id: String(id),
        project_id: String(id),
        details: { answers: answers.filter((a) => res.saved.includes(a.ref)).map((a) => ({ ref: a.ref, status: a.status })) },
      });
    }
    return NextResponse.json({ saved: res.saved, not_found: res.unknown, items: await listItems(COST_REPORTS_COMPANY_ID, id) });
  } catch (err) {
    return failed(err, "Saving the answer");
  }
}
