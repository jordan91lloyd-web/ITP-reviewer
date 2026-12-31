---
name: fleek-cost-report
description: Fleek Constructions monthly cost report for a Procore project, from live Procore data through the HoldPoint connector. Produces the run sheet (where the job is at, every cost code grouped by cause, things to sort out), draft answers for the Monthly Cost Report, Forecast and Program Review sections, Annex A figures and the top overruns and movements annexures, as an Excel workbook (with a To confirm sheet carried month to month) and a Word report. Runs Fleek's checks, including whether the forecast can be trusted, margin trend, spend rate, program dates and the cost of a month's delay. Also checks a pack someone else prepared, and gives a one-page position across every live job. Use when Jordy asks to prepare, check or explain a cost report, CR, month-end report, forecast, EAC, margin, cash position, delay or "where is this job at financially". Needs the HoldPoint connector. Read only: never changes Procore.
---

# Fleek monthly cost report

The job: tell the PM, CM and directors where a project is at financially, what moved since last month and why, and what needs chasing. Every figure is traceable to Procore or clearly marked as the PM's input.

Three modes:

- **Prepare**: build the report from Procore (the usual request).
- **Check**: the user supplies a pack (PDF, Word, Excel). Compare every figure in it with Procore and run the checks in step 5. Report what does not tie, figure by figure.
- **Portfolio**: "how are the jobs tracking", a directors' overview. See "Portfolio" below.

## Ground rules

- **No invented numbers.** A figure comes from a HoldPoint tool, from last month's issued report, or from the PM. Anything Procore does not hold goes in as `[PM to confirm: what is needed]`. Never estimate a figure to fill a gap.
- **Ex GST.** Prose uses rounded figures ($1.61M, $353k). Annex A and tables use exact figures. In tables, losses and overruns go in brackets: (1,609,236).
- **State the basis every time:** which budget view, which snapshot you compared to, and when the data was pulled ("All figures from Procore as at 18 Nov, ex GST").
- **Read only.** Never create, edit or approve anything in Procore. If a fix is needed in Procore (a missing snapshot, an unapproved recovery), say who should do it.
- **Procore rate limit is per user per hour.** One get_cost_report, one get_cost_trend and up to about 15 get_cost_code_detail calls is plenty for one report. get_cost_portfolio is about 6 calls per project: run it once, not per question.
- Write in plain Australian English, the way the run sheet in `references/report-format.md` reads. If the fleek-document-style skill is available, follow it for anything issued. No em dashes.

**If `get_cost_report` is not in your tool list**, stop and tell the user: "The HoldPoint connector here doesn't have the cost report tools yet. Start a new chat (or disconnect and reconnect HoldPoint in Settings, Connectors) and ask again." Do not rebuild the report from raw `procore_get` calls. It takes many calls, responses get cut off, and snapshot columns are easy to misread.

## Step 1. Pin down the project, month and comparison

1. Find the project with `list_projects` (search by name or number).
2. Report month: the month just ended, unless the user says otherwise. Use `as_of` only to reproduce a past report (it takes a snapshot name, id or date).
3. The comparison ("last month") must be the budget snapshot that **last month's issued report used**. If the user named it, use it and go to step 2. Otherwise call `get_cost_report` once with `sections: []`, `top: 5`, `include_all_codes: false` to see `compared_to` and `other_snapshots`, then decide:
   - One snapshot for last month: use it.
   - More than one for last month (for example "Sept 2026 Forecast" and "Sept 2026 Rev 1"): **ask which one last month's report used.** They can give very different movements. Do not pick for the user.
   - Newest snapshot older than about six weeks: Procore has no "last month" for this job. Ask for last month's issued report (or look for it with `search_documents`, for example "cost report" or "CR" plus the month) and take the Last Month figures from it. Tell the user to take a budget snapshot at each month end, named "<Month YYYY> Cost Report", so next month can be compared in Procore.
   - No snapshot yet for the report month: the current figures are live Procore. Say so, and remind the user to snapshot the budget once the report is final.
4. Budget view: the tool defaults to the standard budget view. If figures come back empty, or the user's report quotes a forecasting view, re-run with `budget_view` set to that view's name ("Procore Standard Forecast"). Both should give the same totals.

## Step 2. Pull the data

1. `get_cost_report` with `project_id`, `compare_to` (the snapshot from step 1), `as_of` if reproducing, `top: 20`, `code_columns: "full"`. The full columns (original budget, approved budget changes, approved variations, pending variations and pending cost changes, to the cent) feed the workbook. If the result says `cost_codes_omitted`, call again with `sections: []`, `top: 5` and `code_columns: "full"` to get the full code table.
2. `get_cost_code_detail` for each code you need to explain and the top-overrun notes do not already cover: usually the top 10 overruns, the biggest movements, and anything flagged. Give it `compare_to` too, so it shows last month's notes.
3. `get_cost_trend` with `project_id` (and `completion_date` if the PM gives one). Without it, the tool takes the forecast PC from `get_program_dates` (an imported program, then forecast notes, then project settings) and returns contract PC, revised PC and delay under `program`. Call `get_program_dates` yourself for the program section (it also lists the EOT and NOD register and variation time). It returns the over/(under) and margin at every snapshot, codes that have got worse at 3 or more snapshots, actual monthly spend on time-related codes against their forecast to complete, and `cost_of_one_month_delay`. Skip it only when reproducing an old month.
4. For the open RFI count in Annex A or the older status form, use `get_outstanding_items`.
5. Monthly cashflow (only if asked, or for the older form's cashflow annex): see "Monthly cashflow" in `references/procore-sources.md`.

`references/procore-sources.md` says which tool field feeds each report figure.

## Step 3. Analyse

Follow `references/analysis-method.md`. In short:

1. **Where we're at.** Forecast final cost against budget, over or under, last month's figure, and the movement.
2. **Is the movement real?** Read `checks.forecast` before writing anything. A `double_count_corrected`, `held_budget_released`, `forecast_removed` or `pending_cost_change_dropped` finding means part of the movement is a correction or a released allowance, not a saving. Say so in "Where we're at", with the amount ("$486k better, but $352k of that is October's double count coming out"). `cost_above_forecast_final` and `possible_double_count` mean the current figure is wrong by at least that amount. `cost_to_date_fell` means cost already booked on a code went down (an invoice deleted, sent back or moved), which usually takes the forecast final cost down with it: name it as the reason for the improvement and ask what happened, do not call it a saving. `budget_change_withdrawn` and `budget_changes_not_nil` have no cost code: they are about Procore's approved budget changes column, which moves the contract sum with no client variation behind it. Lead "Where we're at" with either one when it is there ("$1.7M worse, but $1.65M of that is a budget change put back to draft, with no change in cost") and ask whether the client has agreed to the money.
3. **True position.** `checks.held_budget` gives the held budget codes, their amount and `position_without_it`. Confirm the code list with the PM (add PT or a released allowance if they count it) and say what the result would be without it.
4. **What's driving it.** Put every cost code into one group by cause, not just the top 20. Each group gets a net figure, the codes in it, and a plain reason taken from the forecast notes and line items. The groups must add to the total over or under to the dollar.
5. **New or known.** For each group, say how much is new this month (movement against the snapshot) and how much was already in last month's numbers.
6. **How it lines up with the report.** If the report narrative uses the top 20 and the run sheet uses every code, show both and why they differ.
7. **Where it is heading.** From `get_cost_trend`: one sentence on the margin trend across the snapshots ("10.6% at tender, 3.7% now, worst -1.5% in October"), the codes that keep getting worse (they are being under-forecast; expect them to move again), and any `under_forecast` codes whose forecast to complete will not cover the current spend rate to completion.

## Step 4. Write it up

Use the layouts in `references/report-format.md`:

1. **Run sheet** (always). Where we're at, what's driving it, the group table, how it lines up with the report, things to sort out, where to find the detail.
2. **Cost report sections 1 to 5** (draft answers). Section 1 comes mostly from Procore. Sections 2 to 5 take what Procore holds (unsigned commitments, variations, EOTs and NODs, forecast notes about program) and leave the rest as `[PM to confirm]`.
3. **Annex A figures** with this month, last month and the difference, using the formulas in `references/report-format.md`.
4. **Annexures**: top 20 overruns with a reason for each, and a movements summary (every code that moved, last month against now, and why).
5. **Money to chase**: the `checks.money_to_chase` rows as a short list in the run sheet, each with its figure (work done but not claimed, old variations, cost on unbudgeted lines, change events with no revenue, notes that mention a backcharge). Unclaimed work is cash, not profit: say so.
6. **Questions for the PM**: one line per open point, specific and answerable ("12-01.S: October had $352k forecast on top of the Alpha Z commitment. Was that a double count?"). Take them from the forecast checks, `under_forecast`, the contract sum gap and every `[PM to confirm]`. Put the questions in the chat. If the user asks to send them, use the fleek-outlook-drafts skill to put them in an Outlook draft to the PM: a draft only, never sent.

Show the headline and run sheet in the chat first, then build the files (step 4a).

## Step 4a. Build the files (every month, same layout)

The pack is laid out by `scripts/build-report.mjs`, not by hand, so it looks the same every month and every total is an Excel formula. You write the figures and words into one `report.json`; the script does the layout and the arithmetic. `references/output-files.md` gives the report.json fields and what each file contains.

1. Write `report.json`. Copy the tool output fields across as they are (`headline`, `budget_totals`, `cost_codes` from the full-column call, `checks.*`, the registers, `get_cost_trend`), then add the groups, a reason per code for the top 20 and the movements, the PM questions and the section answers. Anything Procore does not hold is `[PM to confirm: what is needed]` in the text: the script turns each one into a line on the To confirm sheet.
2. Find last month's Fleek workbook (the PM's filled copy, usually in the project's `4. Contract Administration/4.2 Cost Reports` folder on SharePoint). Download it and pass it with `--previous`: the PM's answers and last month's Annex A figures carry forward.
3. Run it. The first time on a machine, run `npm install` in `scripts/`.

   ```
   node scripts/build-report.mjs report.json --out <folder> [--previous <last month.xlsx>] [--layout fleek|current|both]
   ```

   `both` (the default for now, so the two can be compared) writes four files: the Fleek layout (`<no> <job> CR <Mon YY>.xlsx` and `.docx`) and the current template (`… - current template.docx` and `… Annex A <Mon YY> - current template.xlsx`).
4. Read the script's output before handing anything over. `ties` must be true and `not_grouped` empty. If not, fix the groups in report.json and run it again. Never hand over a pack that does not tie.
5. If Excel is on the machine, open the workbook, recalculate and confirm the Summary sheet's checks all say "Yes" (except the contract sum check, which is answered by the CA).
6. Give the user the file paths. Saving to SharePoint or Procore is the user's call: ask first, and use the fleek-file-path-length skill for the name.

If Node is not available (Claude.ai), build the same sheets and sections with the xlsx and docx skills, following `references/output-files.md`. If the user supplies their own template, fill that.

## Step 4b. Keeping the month in Holdpoint

When the user wants the month kept in Holdpoint (the Cost Reports tab), the report is stored there and Holdpoint builds the files with the same layout script. Use this in place of step 4a.

1. `capture_cost_report` stores the month from Procore. Capture it from the month's own budget snapshot (`as_of`) once the CA has taken it, so it is cut off where the CA's report is. A live capture is an early look.
2. Write the analysis as in steps 3 and 4 and save it with `save_cost_report_analysis`. It checks the groups and reasons against the stored cost codes, builds the Excel and Word files and records the questions. Read its preview: `ties` must be true and `not_grouped` empty.
3. Last month's answers come from Holdpoint, not from a workbook. Record what the PM says with `answer_cost_report_questions`. `get_cost_report_review` shows the open questions. An answered question that comes back with a different figure is opened again with the earlier answer beside it, so check it still holds.
4. To check against the CA's report, read their workbook, then save the comparison with `save_cost_report_comparison`. Give the CA's figure and name ours (for example `forecast_final_cost`, `code:20-01.S:forecast_final_cost`): Holdpoint reads our figure from the stored report. Every difference needs a cause and the evidence. Neither report is assumed to be right. Leave it unresolved if the cause is not known.
5. `finalise_cost_report` marks the month final. It cannot be undone, so only when the user asks.

The files are downloaded from the Cost Reports tab.

## Step 5. Checks (run every time, report every failure)

Report each failed check under "Things to sort out" with the figure, why it matters and who would fix it.

1. **Snapshot.** The comparison is the snapshot last month's report used (step 1).
2. **Contract sum.** The head contract's revised contract sum (Prime Contract) equals the budget's revised budget. If not, find the gap before quoting margin. It is usually provisional sum adjustments or approved variations not yet pushed into the budget.
3. **Pending variations.** If the budget has pending VARs, Procore's projected over/under includes them. Quote profit on approved figures and show the "including pending" figure separately, labelled.
4. **Unapproved recoveries.** List every negative forecast line (`unapproved_recoveries_in_forecast`) with its amount and status. "If these don't come through, the loss goes up by $X."
5. **Unexplained overruns.** Over-budget codes with no forecast notes or line items (`flags`), and codes that moved $10k or more with no note (`moved_without_note`).
6. **Uncoded costs.** Costs sitting on a code that is not in the budget (`cost_without_budget`).
7. **Old variations.** Head contract variations not approved and older than 30 days: count and value.
8. **Unsigned commitments.** Subcontracts and purchase orders not executed.
9. **Client claims.** The latest client claim is for last month. If the newest claim in Procore is older than about 45 days, say claims are not being entered in Procore and the cash figures are stale.
10. **Forecast to the forecast completion date.** Prelims, staff and site-running codes are forecast out to the current forecast PC date (from the EOT register, forecast notes or the PM). Flag any that stop earlier, and every `get_cost_trend` `under_forecast` row (actual spend rate × months left is more than the forecast to complete). Check that the completion date the trend tool used is the current one.
11. **Original contract sum unchanged.** It should not move month to month. Variations go in the variations line.
12. **Copy errors.** A figure repeated where it should not be (contingency equal to profit, this month equal to last month on a line that must have moved). A typed figure that differs from Procore by a transposed digit.
13. **Wording against numbers.** Every dollar figure in the narrative matches the tables. Gross and net are not mixed: if a figure can be quoted three ways (gross overrun on the codes that went over, net across all the codes involved, true extra over the original contract), pick one and say which.
14. **Totals tie.** The top 20 sheet, the movements summary, the run sheet groups and Annex A all reach the same total over/under.
15. **Pack contents (check mode).** Every attachment is for this project (project number and name on it) and this month. A pack once went out with another project's safety inspection, progress claim, budget and variations in it.
16. **Row cap.** If the tool warns that the budget hit 1,000 rows, say totals may be incomplete.
17. **Forecast checks.** Every row of `checks.forecast`, with its amount. Each is a question for the PM, not a conclusion: give the check's reason and leave the answer open until the PM confirms.

## Portfolio

When the user asks about several jobs or all of them, call `get_cost_portfolio` once (narrow it with `project_ids` or `contains` if they name some). Show a table, worst margin first: project, over/(under), margin, movement and the snapshot it is since, position without held budget, and the largest check. Then a few lines on what a director needs to know:

- jobs whose result depends on held budget (positive over/(under) but negative without it)
- jobs whose movement includes `held_budget_released` or a large correction
- jobs with no snapshot, or a snapshot older than 45 days (their movement isn't "this month")

Offer to run the full cost report on any one of them. Do not run get_cost_report for every job.

**Status is today's, not month end's.** Procore gives the current status of variations, commitments and claims. When reproducing a past month, work out "at month end" from approval and execution dates where the tool gives them, and say where you could not. Items approved after month end but before the report was written still count as open for that month: say so, so they are not counted twice next month.

## What Procore does not hold

Ask the PM for these, or leave them marked. Never fill them in yourself:

- Risks and opportunities not costed in the forecast, procurement status and quotes, program commentary and critical path, design and authority issues.
- Provisional sum adjustments when they are not separate lines in Procore.
- Payments out and bank cash (they come from the accounts system).
- Fleek staff costs not yet entered as direct costs.
- WHS figures, procurement % let, labour plot, QA and Procore usage comments (older status form).

## Reference files

- `references/analysis-method.md`: grouping by cause, held budget, reconciliation, the run sheet's voice.
- `references/report-format.md`: run sheet layout, cost report sections 1 to 5 with their prompts, Annex A fields and formulas, annexures, and the older status form.
- `references/procore-sources.md`: which HoldPoint tool and field gives each figure, monthly cashflow, and known Procore quirks.
- `references/output-files.md`: the report.json fields, the sheets and sections in each file, and how the To confirm sheet carries forward.
- `scripts/build-report.mjs`: lays out the Excel and Word files from report.json. It needs `scripts/build-pack.mjs` beside it (the layout, shared with Holdpoint).
