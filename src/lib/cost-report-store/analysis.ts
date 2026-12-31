// ─── The written part of a cost report ───────────────────────────────────────
// The capture stores the figures. The analysis is the words Claude writes on
// top of them: cost codes grouped by cause, the reason each code is over or
// moved, questions for the PM, the answers to the report's sections and the
// Annex A lists. This checks an analysis against the stored cost codes before
// it is saved, so a group cannot name a code the report does not have and no
// code with a result is silently left out. Pure: no database.

import { z } from "zod";
import type { StoredLine } from "./store";
import { costCodeTable } from "./report-json";

const line = z.string().max(2000);
const lines = z.array(line).max(60);

export const ANSWER_KEYS = [
  "summary", "drivers", "heading", "changes", "risks_not_costed", "packages_to_let", "replacement_labour", "sub_claims",
  "variations_submitted", "variations_outstanding", "notices_eots", "on_program", "critical_path", "forecast_reflects_pc",
  "extended_prelims", "overtime", "delay_recovery", "focus",
] as const;

const answersShape = Object.fromEntries(ANSWER_KEYS.map((k) => [k, lines.optional().describe(`Lines for the "${k.replace(/_/g, " ")}" section. A line starting "- " is a bullet. Write [PM to confirm: what] for anything only the PM knows.`)])) as Record<(typeof ANSWER_KEYS)[number], z.ZodOptional<typeof lines>>;

export const analysisSchema = z.object({
  project: z
    .object({
      short_name: z.string().max(60).optional().describe("Short job name for file names, e.g. 'Blair St'."),
      address: z.string().max(200).nullable().optional().describe("Site address."),
      pm: z.string().max(100).nullable().optional().describe("Project manager's name."),
      ca: z.string().max(100).nullable().optional().describe("Contract administrator's name."),
      site_manager: z.string().max(100).nullable().optional().describe("Site manager's name."),
      cm: z.string().max(100).nullable().optional().describe("Construction manager's name."),
    })
    .optional()
    .describe("Who is on the job. Leave a name out (or null) if it is not known: the files then ask the PM."),
  groups: z
    .array(
      z.object({
        name: z.string().min(1).max(80).describe("Group name, by cause, e.g. 'Site running (time-related)'."),
        codes: z.array(z.string().min(1).max(40)).min(1).max(300).describe("Cost codes in this group, exactly as the stored report lists them."),
        reason: z.string().max(2000).describe("Why this group is over or under, in plain words. No group totals: the workbook adds them up."),
      }),
    )
    .max(30)
    .describe("Every cost code with a figure, in exactly one group."),
  reasons: z.record(z.string().max(40), z.string().max(2000)).describe("Cost code → why it is over budget or why it moved this month. Needed for the 20 biggest overruns and every code that moved $1,000 or more."),
  confirm: z
    .array(
      z.object({
        id: z.string().regex(/^pm:[a-z0-9][a-z0-9-]{1,60}$/).describe("Stays the same month to month so the answer carries forward: 'pm:' then a short slug, e.g. 'pm:contract-sum-gap'."),
        area: z.string().min(1).max(60).describe("What it is about, e.g. 'Contract sum'."),
        item: z.string().min(1).max(400).describe("The question or thing to confirm."),
        figure: z.number().nullable().optional().describe("The dollar figure it concerns, if any."),
        why: z.string().max(1000).optional().describe("Why it matters."),
        who: z.string().max(40).optional().describe("Who should answer: PM, CA, Site…"),
      }),
    )
    .max(80)
    .default([])
    .describe("Your own questions for the PM. The forecast checks and money to chase are added to the To confirm sheet automatically."),
  answers: z.object(answersShape).default({}).describe("The answers to the report's sections, each a list of lines."),
  annex: z
    .object({
      program_pct: z.number().min(0).max(1).nullable().optional().describe("Program complete as a fraction (0.62 = 62%), from the PM or the program. Null if not known."),
      trade_value_total: z.number().nullable().optional().describe("Total trade value, if known."),
      trade_value_let: z.number().nullable().optional().describe("Trade value let. Leave out to use the stored commitments total."),
      contingency: z.array(z.object({ description: z.string().max(300), last: z.number().nullable().optional(), this: z.number().nullable().optional(), reason: z.string().max(600).optional() })).max(40).optional().describe("Contingency movements."),
      opportunities: z.array(z.object({ description: z.string().max(300), value: z.number().nullable().optional(), likelihood: z.number().min(0).max(1).nullable().optional(), notes: z.string().max(600).optional() })).max(40).optional().describe("Opportunities not in the forecast."),
      risks: z.array(z.object({ description: z.string().max(300), value: z.number().nullable().optional(), likelihood: z.number().min(0).max(1).nullable().optional(), notes: z.string().max(600).optional() })).max(40).optional().describe("Risks not in the forecast."),
      prelims_codes: z.array(z.string().max(40)).max(100).optional().describe("Fleek staff preliminaries codes, if the automatic pick by description is wrong."),
      contingency_codes: z.array(z.string().max(40)).max(40).optional().describe("Contingency codes, if the automatic pick is wrong."),
      margin_codes: z.array(z.string().max(40)).max(40).optional().describe("Margin codes, if the automatic pick is wrong."),
    })
    .default({})
    .describe("Annex A lists and the few figures Procore does not hold."),
  contract_sum_check: z.string().max(400).optional().describe("Only to replace the automatic line on whether the head contracts add up to the budget's contract sum."),
});

export type CostAnalysis = z.infer<typeof analysisSchema>;

export interface AnalysisCheck {
  /** Things that stop the save: the analysis disagrees with the stored report. */
  problems: string[];
  /** Things to fix or accept: the save can go ahead. */
  warnings: string[];
  stats: {
    codes_in_report: number;
    groups: number;
    codes_grouped: number;
    not_grouped: string[];
    reasons: number;
    reasons_missing: string[];
    questions: number;
    sections_answered: number;
    pm_to_confirm_markers: number;
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The 20 biggest overruns and every code that moved $1,000 or more: the codes the report must explain. */
export function codesNeedingReasons(table: { columns: string; rows: string[] }): string[] {
  const cols = table.columns.split(" | ");
  const ou = cols.indexOf("over/(under)");
  const mv = cols.indexOf("movement");
  const rows = table.rows.map((r) => r.split(" | "));
  // From 50 cents over, as the Top 20 sheet counts an overrun.
  const over = rows
    .filter((r) => Number(r[ou]) < -0.5)
    .sort((a, b) => Number(a[ou]) - Number(b[ou]))
    .slice(0, 20)
    .map((r) => r[0]);
  const moved = mv < 0 ? [] : rows.filter((r) => Math.abs(Number(r[mv])) >= 1000).map((r) => r[0]);
  return [...new Set([...over, ...moved])];
}

export function checkAnalysis(a: CostAnalysis, lines: StoredLine[]): AnalysisCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  const compared = lines.some((l) => l.prev_over_under !== null);
  // The codes as the file builder sees them (blank lines dropped, repeated codes numbered).
  const table = costCodeTable(lines, compared);
  const codes = table.rows.map((r) => r.split(" | ")[0]);
  const known = new Set(codes);
  const list = (xs: string[], max = 12) => (xs.length > max ? `${xs.slice(0, max).join(", ")} and ${xs.length - max} more` : xs.join(", "));

  // Groups: only codes the report has, each in one group.
  const groupOf = new Map<string, string>();
  const names = new Set<string>();
  for (const g of a.groups) {
    if (names.has(g.name)) problems.push(`Two groups are called "${g.name}".`);
    names.add(g.name);
    const unknown = g.codes.filter((c) => !known.has(c));
    if (unknown.length) problems.push(`Group "${g.name}" names codes that are not in the stored report: ${list(unknown)}.`);
    for (const c of g.codes) {
      const first = groupOf.get(c);
      if (first !== undefined) problems.push(first === g.name ? `Code ${c} is listed twice in group "${g.name}".` : `Code ${c} is in two groups: "${first}" and "${g.name}".`);
      else groupOf.set(c, g.name);
    }
  }
  const notGrouped = codes.filter((c) => !groupOf.has(c));
  if (a.groups.length && notGrouped.length) warnings.push(`${notGrouped.length} cost code${notGrouped.length === 1 ? " is" : "s are"} in no group and will show as "Not grouped yet": ${list(notGrouped)}.`);
  if (!a.groups.length) warnings.push("No groups given: every cost code will show as \"Not grouped yet\".");

  // Reasons: only codes the report has; the ones the report shows must have one.
  const unknownReasons = Object.keys(a.reasons).filter((c) => !known.has(c));
  if (unknownReasons.length) problems.push(`Reasons are given for codes that are not in the stored report: ${list(unknownReasons)}.`);
  const needed = codesNeedingReasons(table);
  const missing = needed.filter((c) => !(a.reasons[c] ?? "").trim());
  if (missing.length) warnings.push(`${missing.length} of the ${needed.length} codes the report lists (the 20 biggest overruns and every code that moved $1,000 or more) have no reason: ${list(missing)}.`);

  // Questions: ids must be unique so answers carry month to month.
  const ids = new Set<string>();
  for (const c of a.confirm) {
    if (ids.has(c.id)) problems.push(`Two questions share the id ${c.id}.`);
    ids.add(c.id);
  }

  // Annex code lists must be real codes too.
  for (const [k, v] of [["prelims_codes", a.annex.prelims_codes], ["contingency_codes", a.annex.contingency_codes], ["margin_codes", a.annex.margin_codes]] as Array<[string, string[] | undefined]>) {
    const unknown = (v ?? []).filter((c) => !known.has(c));
    if (unknown.length) problems.push(`annex.${k} names codes that are not in the stored report: ${list(unknown)}.`);
  }

  const answered = ANSWER_KEYS.filter((k) => (a.answers[k] ?? []).some((l) => l.trim())).length;
  if (!answered) warnings.push("No section answers given: the report's sections will be left for the PM.");
  const markers = ANSWER_KEYS.flatMap((k) => a.answers[k] ?? []).join("\n").match(/\[PM to confirm/g)?.length ?? 0;

  return {
    problems,
    warnings,
    stats: {
      codes_in_report: codes.length,
      groups: a.groups.length,
      codes_grouped: codes.length - notGrouped.length,
      not_grouped: notGrouped,
      reasons: Object.keys(a.reasons).length,
      reasons_missing: missing,
      questions: a.confirm.length,
      sections_answered: answered,
      pm_to_confirm_markers: markers,
    },
  };
}

/** What each group adds up to, from the stored figures: for the preview, so the reasons can be read against the numbers. */
export function groupTotals(a: CostAnalysis, lines: StoredLine[]): Array<{ group: string; codes: number; over_under: number; movement: number | null }> {
  const compared = lines.some((l) => l.prev_over_under !== null);
  const table = costCodeTable(lines, compared);
  const cols = table.columns.split(" | ");
  const ou = cols.indexOf("over/(under)");
  const mv = cols.indexOf("movement");
  const by = new Map(table.rows.map((r) => { const c = r.split(" | "); return [c[0], c] as const; }));
  return a.groups.map((g) => {
    const rows = g.codes.map((c) => by.get(c)).filter((r): r is string[] => !!r);
    return {
      group: g.name,
      codes: rows.length,
      over_under: r2(rows.reduce((s, r) => s + Number(r[ou]), 0)),
      movement: mv < 0 ? null : r2(rows.reduce((s, r) => s + Number(r[mv]), 0)),
    };
  });
}
