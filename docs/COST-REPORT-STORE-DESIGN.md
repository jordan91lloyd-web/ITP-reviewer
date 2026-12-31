# Monthly cost reports in Holdpoint: build plan

Status: stages 1, 2 and 3 built 31 Dec 2026 on branch `feat/cost-report-store`; stage 4 (more projects) started the same day with The Bowey, Kellett St and Kimberly St, and by the end of it every live job with a budget had its December report stored. No project figures in this file (they stay in Supabase and `cost-reports/`, which is git-ignored).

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
- `get_cost_report_history`: read past months, one stored report in full, or one of its registers.
- `save_cost_report_comparison`: record differences from the CA's report.
- `answer_cost_report_questions`: record answers to the questions carried from month to month.
- `finalise_cost_report`: mark a draft final.
- `get_cost_report_review`: read the analysis, the questions, the comparison and whether the report is final.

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
4. **More projects:** The Bowey, Kellett St and Kimberly St first, then the rest a few at a time because of Procore's hourly limit.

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

Not in stage 2 (built in stage 3, below): the reasons, groups and answers (`save_cost_report_analysis`), so those parts of the files are still left for the PM; marking a report final; the CA comparison; open questions carried forward; carrying last month's To confirm answers into a workbook built in Holdpoint (the builder supports it from a previous workbook, the tab does not pass one yet).

### Stage 3 status (31 Dec 2026)

Built on the same branch. No new tables were needed: the first migration already had them.

- **Analysis** (`save_cost_report_analysis`, `cost-report-store/analysis.ts`). The groups, reasons, section answers and PM questions are saved on the draft report and checked against its stored cost codes before anything is saved: every code in exactly one group, a reason for each of the 20 biggest overruns and every move of $1,000 or more, question ids that stay the same each month. Group totals are always added up from the stored codes, never typed. The preview does a trial build and warns if the pack would not tie. Whether it ties depends on the stored figures, not on the analysis, so it is a warning and not a block.
- **Questions carried forward** (`cost_report_items`, `cost-report-store/build.ts`). When files are built, the To confirm items worth carrying (PM questions, forecast checks, money to chase, wording left open) are recorded per project with the month first and last raised. Checklist and data items belong to their own month and are not carried. An answer is recorded in the tab or with `answer_cost_report_questions`, and shows on the next To confirm sheet with "Open since" or "Raised, answered" and the Sydney date it was given. Nothing is deleted when a later report stops raising a question. The rules are in `cost-report-store/store-rules.ts` (pure, unit-tested):
  - An answered question that comes back with a figure a dollar or more different is open again, with the earlier answer kept beside it. The answer was given for the old figure. With the same figure, or no figure, the answer stays.
  - A month's questions follow its newest version that has not been superseded. Building another version's files again changes nothing, and the build says so.
  - Building an earlier month again never changes what a later month recorded. Its sheet shows what is known on the day it is built, so it can show an answer given since.
  - If the questions cannot be recorded, the files are still kept and the build reports the failure.
- **Final** (`finalise_cost_report`, and Mark final in the tab). Only a draft can be changed. A final report is never changed: a correction is a new capture, and an earlier final for the month becomes superseded. An incomplete capture can only be made final with a reason. Of the versions of a month that read as final, the one marked last stays and the rest become superseded. That is checked after every marking, so a marking whose second step failed can be run again.
- **The report a tool writes to.** A tool given a project and month works out which version that means. The version is signed into the confirm token, so if a newer capture is saved (or another version is marked final) between the preview and the apply, nothing is written and the tool has to be previewed again.
- **Ours against the CA's** (`save_cost_report_comparison`, `cost-report-store/ca-comparison.ts`). Our figure is read from the stored report by name (a headline figure, or one column of one cost code), never typed in. The difference is ours less theirs. A difference of more than half a cent cannot be recorded as a match, and any cause other than match or unresolved needs the evidence written down. A figure Holdpoint does not store as one number (several codes added up, one register record) can be given as an "other" row; it has to say where it came from, match or not, and its name is saved with "(ours typed in, not from the stored report)" after it. The unresolved total adds dollars only: percentages and figures that are not known are counted apart. A comparison is a record about a report, not part of it, so it can be saved or replaced after the report is final. Each save replaces the one before.
- **Tab.** The report page shows the analysis, the questions (open, raised this month, all) with an answer form, the comparison with its causes and evidence, and the final control.

What the Blair St comparison taught us, as rules:

- **Use the CA's cut-off.** The CA's report is built from the budget snapshot they take for the month, not from Procore on the last day. Captured from that same snapshot (`as_of`), our budget figures matched the CA's report to the cent. A live capture later in the month differs by every invoice and forecast change entered since, which is timing, not an error. So capture the month from its own snapshot once the CA has taken it, and keep a live capture only as an early look. Next month's report compares against that same snapshot.
- **A snapshot report has no forecast line items.** Procore keeps them only for the live budget, so they show as not known. Forecast notes are kept.
- **Draft client claims.** A CA may count a claim that is still a draft in Procore. We do not, and the comparison records it as a basis difference with the claim's own figures as evidence, plus a question asking whether it has been issued.
- **Late changes land in the earlier snapshot.** A budget change entered after the CA drew their figures but before the snapshot was taken shows in our month and in the CA's following month. Recorded as timing.
- **Pending variations.** Procore's pending column carries every variation still marked pending, however old. If the CA lists fewer, the difference stays unresolved until the PM says whether the old ones are dead.

Checked on Blair St: both months are compared with the CA's workbooks (December from the CA's snapshot and from the live capture, November from its snapshot). Every difference has a cause and evidence except one, pending variations, which is unresolved and raised as a question for the PM. The December analysis is saved, the files built from it tie, and its questions are recorded.

Older months can be rebuilt where a budget snapshot exists. Claims, variations and commitments for those months would show today's status, so those reports are labelled "rebuilt".

### Stage 4 status (31 Dec 2026)

Three more jobs are in the store: The Bowey (November from the CA's snapshot, compared and analysed, and December live), Kimberly St (November from the CA's snapshot and compared, December live and analysed) and Kellett St (December live). Blair St's December files were built again so the questions first raised in November show as carried.

What the new jobs taught us, as rules. Each one is in the code and tested:

- **A job may have no snapshot for last month.** The capture then compares with the newest snapshot there is, which can be many months old. The report page, the workbook, the Word report and the stored check wording name that snapshot ("April 25" snapshot, Moved since then) instead of saying "Last month" and "Moved this month". The rule is `comparisonIsLastMonth` in `store-rules.ts`; the builder takes the name as `compared_label`.
- **An exact snapshot name wins.** Where one snapshot's name is contained in another's ("November Snapshot" and "LM November Snapshot - Standard"), asking for the shorter name gets that snapshot, not the newest one whose name contains it (`pickSnapshot`).
- **Budget changes are checked for the whole budget.** Procore's approved budget changes column moves the revised budget with no client variation behind it. Two checks with no cost code (`budgetChangeChecks` in `cost-checks.ts`): `budget_change_withdrawn` when the column is $5,000 or more lower than at the comparison, naming any budget change put back to draft or pending since then with the Sydney day it happened; and `budget_changes_not_nil` when the column does not net to nil, because the result read from the budget then counts it as income. A code is no longer flagged as moved without a note when the move is its budget change coming or going.
- **The CA's current column can be last month's.** One CA workbook carried the previous snapshot's figures under the new month. The comparison records each as timing, with a row showing the CA's figure equals our last month figure to the cent, and a question asking whether a corrected report is coming. The snapshot export the CA filed beside the workbook matched ours to the cent.
- **A job with no CA report is captured without a comparison.** Where the only file in the job's cost report folder is not that job's report, nothing is compared and the page says no comparison is saved.
- **Head contracts that offset each other.** A cost plus job can carry a second head contract and a negative one that cancels it. Variations are added across all head contracts, so a variation entered on one with no matching negative on the other is in the contract sum. That is raised as a question, not corrected.
- **Forecast equal to budget.** Where Procore works the forecast to complete out as budget less cost, a code shows nil over or under until it is let, and its forecast moves when its budget moves. The analysis says how many codes are forecast exactly at budget.

**Every live job is in (end of 31 Dec 2026).** All fifteen jobs with a budget have a December report captured live on the last day of the month, each complete and tying to Procore's totals. Eight also have November captured from the CA's own November snapshot (Blair St, Kimberly St, The Bowey, William St, 53-55 Drumalbyn Rd, Old South Head Rd, Military Rd and 80-84 Drumalbyn Rd), and two have December from the CA's December snapshot as well as live (Blair St, Old South Head Rd). The one live job with no budget in Procore is not stored.

What the full run taught us:

- **A budget change can be approved for the snapshot and a draft the rest of the month.** On three jobs the budget change that lifts the contract sum was approved when the CA's snapshot was taken and has been a draft since. A live capture then reads lower than the CA's report by that amount with no change in cost. `budget_change_withdrawn` says so at the top of the report, and the question to settle with the CA is whether that is how they work. Until it is settled, the snapshot capture is the one to compare with the CA, and the live capture is a record of what Procore held on the day.
- **Two snapshots for one month can disagree.** A job can hold an early snapshot and a later one for the same month, taken either side of a budget change. The capture uses the one asked for by name; the other is raised as a question, with both sets of figures.
- **Cost already booked can go down.** One job's cost to date fell on a code between the November snapshot and month end, and its commitment with it, which read as an improvement. `cost_to_date_fell` (`forecastChecks`) now flags any code whose cost to date is $5,000 or more lower than at the comparison. Reports stored before the check was added carry it from their next capture.
- **A credit on a line with no budget is not money to chase.** It is worded as a credit to recode and left out of the "cost on lines with no budget" total.
- **The comparison snapshot can have any name.** Where no snapshot is named for the month before, the newest earlier one is used and named on the page, even when its name says nothing about its month. Check it is the right one before reading the movement.
- **The hourly request limit is real.** Nine captures in a row used up the account's hour. Every tool, including the ones that only read Holdpoint, then refuses until the limit resets, because who is calling is checked with Procore first. A full month-end run of fifteen jobs needs two sittings, or a script that waits.

**The tab was reworked for reading (same day).** The report page leads with the largest forecast check under the headline figures, has a "Jump to" bar that stays on screen, groups its parts under four headings (the report, this month's figures, registers, the capture), puts the checks above the cost code table, and has buttons to the month before and after. The analysis reads summary first. The grid shows, for each month, whether the analysis is saved, the files are built and the report is set against the CA's. The open report is kept in the page address, so Back, Forward, a refresh and a saved link all work (`viewToHash` / `hashToView` in `store-rules.ts`).

Still to do in stage 4: an analysis and a comparison with the CA's report for the jobs captured without one, starting with the CA's November reports in SharePoint; Kimberly St's December comparison once the CA's December report is filed; and a way to remove a draft version that a later capture has replaced.

## Risks

- **No month-end snapshot:** the capture becomes our own record of the budget, but only from the day it runs. Run it on a fixed day each month.
- **Procore request limit:** a capture makes about 30 to 60 calls, each of which can be several pages, and a run of nine used up the account's hourly limit. Capture one job at a time, and keep it to a monthly record per project, not a running copy.
- **One user:** good for a trial. Agree with the directors before anyone else relies on it.
