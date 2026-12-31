# Monthly cost reports in Holdpoint: build plan

Status: stages 1 and 2 built 31 Dec 2026 on branch `feat/cost-report-store`; stages 3 and 4 to come. No project figures in this file (they stay in Supabase and `cost-reports/`, which is git-ignored).

## Purpose

An independent monthly cost report per project, kept separate from the CA's. Each month it is saved, downloadable, compared with last month and with the CA's report, and the lessons improve the next one.

The CA's report in SharePoint stays Fleek's issued report. Ours is a check on it. Read only against Procore and SharePoint.

## What you will see

A **Cost Reports** tab:

- **Grid:** projects down the side, months across the top. Each cell shows margin, movement and whether the report is draft or final.
- **Report page:** headline, movement, groups, top overruns, every cost code, registers, questions, and what could not be obtained.
- **Downloads:** the Excel and Word files for any month, including earlier versions.
- **Compare:** any two months, or ours against the CA's, line by line.
- **Open questions:** carried forward until answered.

## Monthly flow

1. **Capture.** Holdpoint pulls the complete data set from Procore straight into storage. Figures are not copied by Claude.
2. **Analyse.** Claude reads the capture and earlier months, then writes the reasons, groups and questions.
3. **Check.** Totals must tie to Procore. A report with a failed or incomplete section cannot be marked final without a recorded reason.
4. **Build.** The Excel and Word files are generated and saved.
5. **Compare.** Claude reads the CA's pack from SharePoint and records each difference and its cause.
6. **Learn.** Confirmed causes become changes to the skill or its checks.

## Accuracy work (do this first)

| Gap today | Fix |
|---|---|
| Lists are cut short: 15 rows by default, change events always at most 10, open subcontract EOTs 5, forecast lines 5 per code in the main report, notes shortened | Capture stores every row and full notes. Caps stay only on what is shown in chat |
| No record of whether a pull was complete | Completeness list per capture: section, rows expected, rows stored, errors, page limits reached |
| The headline profit includes pending variations, but its margin % divides by the approved contract sum | Report profit and margin on both bases, each using its matching contract sum |
| The latest non-draft claim can be older than the report month, which can change the sign of the cash position | Show the claim number and period beside cash. Warn when it is not the report month's claim, and list later drafts separately |
| Budget and registers can be from different dates | Store the date of each. Label registers "as at capture" when the budget is a month-end snapshot |
| Monthly cashflow is only pulled on request | Include it in the capture where the project has a cashflow forecast view |

Screenshots of the budget are not the main source: the API gives the same budget to the cent, with every row. Use a Procore budget export or screenshot as a spot check in the trial, and wherever the two disagree.

## Storage (Supabase)

| Table | Holds |
|---|---|
| `cost_reports` | Project, month, version, draft/final, snapshot used, comparison snapshot, capture time, skill version, headline figures, completeness, commentary |
| `cost_report_lines` | One row per cost code per report version, every budget column, notes, group and reason |
| `cost_report_registers` | Full variations, commitments, claims, change events, EOTs, forecast lines and subcontract invoices |
| `cost_report_items` | Open questions and checks, with a reference that stays the same each month, answer, date, status |
| `cost_report_comparisons` | Our figure, the CA's figure, source file and modified date, difference, cause, who was right, action |
| `cost_report_files` | Generated files, in a new **private** bucket |

- The existing `documents` bucket is public, so it must not be used.
- A final report is never overwritten. A correction creates a new version.
- RLS on every table, server-side access only.

## Access

- New permission module `cost_reports`, default none.
- Web routes use `requirePermission`. Downloads go through the server, with no public links.
- The MCP tools must check the same permission. Procore's own permissions do not protect data once it is in Supabase.

## Tools for Claude

- `capture_cost_report`: pull and store one project and month, and return a summary plus the completeness list.
- `save_cost_report_analysis`: save groups, reasons, answers and questions, then run the tie checks and build the files.
- `get_cost_report_history`: read past months, one code over time, or open questions.
- `save_cost_report_comparison`: record differences from the CA's report.

These write to Holdpoint only, never to Procore. The current write wrapper describes every write as "live Procore", so it needs a Holdpoint version that keeps the preview, confirm and audit steps.

The file builder moves from the skill's script into Holdpoint, so the same files can be produced from Claude Code, Claude.ai or the tab.

## Ours against the CA's

Each difference gets one cause:

- **Timing:** pulled on different dates
- **Basis:** both right, measured differently (for example with or without pending variations)
- **CA error**, **our error**, or **missing in Procore**
- **Unresolved**

"Who was right" is only recorded with evidence. The CA's report is not assumed correct, and neither is ours.

Accuracy is tracked as: headline figures that match, differences explained, errors on each side, and later, how each month's forecast compared with the final result.

## Stages

1. **Accuracy and capture:** the fixes above, tables, private storage and permission. Done when a Blair St capture ties to Procore to the cent and every section is complete or explained.
2. **Tab and downloads:** done when the November and December Blair St reports can be opened, compared and downloaded.
3. **CA comparison and history:** done when both Blair St months are compared with the CA's packs and every difference has a cause.
4. **More projects:** The Bowey next, then the rest a few at a time because of Procore's hourly limit.

### Stage 1 status (31 Dec 2026)

Built on branch `feat/cost-report-store`:

- Every register is read to Procore's own row count, with a completeness record (`tools/cost-data.ts`).
- Profit on two bases, each with its own contract sum; claims counted per head contract up to the report month; tie-outs across the budget columns and against Procore's totals (`tools/cost-position.ts`). `get_cost_report`, `get_cost_trend` and `get_cost_portfolio` use them.
- `capture_cost_report` (saves to Holdpoint only, with a `dry_run`) and `get_cost_report_history`.
- Tables, private `cost-reports` bucket and the `cost_reports` permission (`supabase/migrations/20261231000001_cost_reports.sql`).

An independent review of the money logic (second model, 31 Dec 2026) found nine bugs; all are fixed with a test each. The rules that came out of it:

- A figure that rests on a register not read in full is stored as not known (null), never as nil. The same when no client claim can be counted.
- Claims count only when approved or submitted (`approved`, `approved_as_noted`, `under_review`, `pending_owner_approval`). Drafts, claims sent back to be revised and any other status do not. A claim with no period end is placed by its billing date, then its number. Every counted contract is checked for a late claim, except one that is fully claimed.
- Stored cost codes include codes that were in the comparison but have gone from the budget (`line_status` "removed", zero now) and mark new ones, so last month's lines add up to last month's total. A previous line is paired with one current line only.
- The comparison is the snapshot named for the month before the report month (snapshots are taken on no fixed day), not simply the latest one.
- A report row is written as `saving`, hidden from every read, and becomes a draft only after its rows are saved, counted and added up against the header. Otherwise it is removed.
- The tie to Procore's totals only passes when revised budget, forecast final cost and forecast to complete were actually compared. A budget view with no revised budget or forecast final cost column is refused.

Checked on Blair St: a December dry run read 90 cost codes and 1,607 register records in 33 Procore requests, every section complete, 17 tie-outs passing. The 798 approved direct costs equal the budget's Direct Costs column and the 36 approved commitments equal its Committed column, to the cent. November from its snapshot gives the CA's forecast final cost to the cent, with profit shown on both bases.

Stage 1 is done (31 Dec 2026): the migration is run, and Blair St is stored for December 2026 (live, v1, 91 cost codes, 21 tie-outs passing) and November 2026 (from the "November" snapshot, v1). Read back from Holdpoint, the stored December cost codes add up to the headline to the cent.

### Stage 2 status (31 Dec 2026)

Built on the same branch:

- **Cost Reports tab** (`src/components/CostReportsTab.tsx`, `src/components/cost-reports/`): the grid (projects by month, profit and margin on either basis, movement since the month stored before, draft or final, incomplete flagged); the report page (headline on both profit bases, financial overview against last month, every cost code with its budget build-up, forecast notes and every forecast line, forecast checks, held budget and money to chase, claims and cash by head contract, variations, commitments, change events, EOTs, subcontractor invoices, program dates, registers against the budget columns, the tie-outs and what was read from Procore, and every register record in full); and compare (any two months or versions of one project, headline and every cost code, with a check that the code changes add up to the headline change).
- **Routes** under `/api/cost-reports` (list, one report, one register, compare, build files, download), each behind the `cost_reports` permission. They read Holdpoint only.
- **Files.** The skill's builder is now one module, `skills/fleek-cost-report/scripts/build-pack.mjs`, that takes a report object and returns the files as bytes. The skill's command line and Holdpoint both use it, so the layout is the same from either. `report-json.ts` turns a stored report into the builder's report object. Built files are kept in the private bucket (one folder per build, earlier builds stay downloadable) and listed in `cost_report_files`. Builds and downloads are written to the audit log.
- The builder leads with profit on approved figures and shows the figure including pending variations beside it, each month on the same basis. Claimed to date that is not known is left as a cell to fill in and raised on the To confirm sheet, never shown as nil.

Checked on Blair St: both months open in the tab; the December workbook built in the tab and downloaded ties to the stored figures; November against December shows the movement in forecast final cost, and the cost code changes add up to it to the cent.

Not in stage 2 (carried to stage 3): the reasons, groups and answers (`save_cost_report_analysis`), so those parts of the files are still left for the PM; marking a report final; the CA comparison; open questions carried forward; carrying last month's To confirm answers into a workbook built in Holdpoint (the builder supports it from a previous workbook, the tab does not pass one yet).

Older months can be rebuilt where a budget snapshot exists. Claims, variations and commitments for those months would show today's status, so those reports are labelled "rebuilt".

## Risks

- **No month-end snapshot:** the capture becomes our own record of the budget, but only from the day it runs. Run it on a fixed day each month.
- **Procore request limit:** a capture uses about 30 to 60 requests against the hourly limit for the account. Capture one job at a time, and keep it to a monthly record per project, not a running copy.
- **One user:** good for a trial. Agree with the directors before anyone else relies on it.
