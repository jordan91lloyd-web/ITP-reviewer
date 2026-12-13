---
name: fleek-cost-report
description: Fleek Constructions monthly cost report for a Procore project, built from live Procore data through the HoldPoint connector. Produces the run sheet (where the job is at, every cost code grouped by cause, things to sort out), draft answers for the "Monthly Cost Report, Forecast & Program Review" sections, the Annex A Monthly Project Status Report figures and the top overruns and movements annexures, then runs Fleek's checks. Also checks a cost report pack someone else prepared against Procore. Use whenever Jordy asks to run, prepare, draft, update, check or explain a cost report, CR, month-end report, forecast to complete, cost to complete, EAC, margin, profit or loss, cash position, or "where is this project at financially", including "do the Bowey cost report", "how did Federation move this month" or "check this CR". Needs the HoldPoint connector (get_cost_report, get_cost_code_detail). Read only: never changes Procore.
---

# Fleek monthly cost report

The job: tell the PM, CM and directors where a project is at financially, what moved since last month and why, and what needs chasing. Every figure is traceable to Procore or clearly marked as the PM's input.

Two modes:

- **Prepare**: build the report from Procore (the usual request).
- **Check**: the user supplies a pack (PDF, Word, Excel). Compare every figure in it with Procore and run the checks in step 5. Report what does not tie, figure by figure.

## Ground rules

- **No invented numbers.** A figure comes from a HoldPoint tool, from last month's issued report, or from the PM. Anything Procore does not hold goes in as `[PM to confirm: what is needed]`. Never estimate a figure to fill a gap.
- **Ex GST.** Prose uses rounded figures ($1.61M, $353k). Annex A and tables use exact figures. In tables, losses and overruns go in brackets: (1,609,236).
- **State the basis every time:** which budget view, which snapshot you compared to, and when the data was pulled ("All figures from Procore as at 18 Nov, ex GST").
- **Read only.** Never create, edit or approve anything in Procore. If a fix is needed in Procore (a missing snapshot, an unapproved recovery), say who should do it.
- **Procore rate limit is per user per hour.** One get_cost_report and up to about 15 get_cost_code_detail calls is plenty for one report.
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

1. `get_cost_report` with `project_id`, `compare_to` (the snapshot from step 1), `as_of` if reproducing, `top: 20`. If the result says `cost_codes_omitted`, call again with `sections: []` and `top: 5` to get the full code table.
2. `get_cost_code_detail` for each code you need to explain and the top-overrun notes do not already cover: usually the top 10 overruns, the biggest movements, and anything flagged. Give it `compare_to` too, so it shows last month's notes.
3. For the open RFI count in Annex A or the older status form, use `get_outstanding_items`.
4. Monthly cashflow (only if asked, or for the older form's cashflow annex): see "Monthly cashflow" in `references/procore-sources.md`.

`references/procore-sources.md` says which tool field feeds each report figure.

## Step 3. Analyse

Follow `references/analysis-method.md`. In short:

1. **Where we're at.** Forecast final cost against budget, over or under, last month's figure, and the movement.
2. **True position.** Add back the held and released budget (margin, contingency, insurance, GSW, PT, project charges and similar) and say what the result would be without it.
3. **What's driving it.** Put every cost code into one group by cause, not just the top 20. Each group gets a net figure, the codes in it, and a plain reason taken from the forecast notes and line items. The groups must add to the total over or under to the dollar.
4. **New or known.** For each group, say how much is new this month (movement against the snapshot) and how much was already in last month's numbers.
5. **How it lines up with the report.** If the report narrative uses the top 20 and the run sheet uses every code, show both and why they differ.

## Step 4. Write it up

Use the layouts in `references/report-format.md`:

1. **Run sheet** (always). Where we're at, what's driving it, the group table, how it lines up with the report, things to sort out, where to find the detail.
2. **Cost report sections 1 to 5** (draft answers). Section 1 comes mostly from Procore. Sections 2 to 5 take what Procore holds (unsigned commitments, variations, EOTs and NODs, forecast notes about program) and leave the rest as `[PM to confirm]`.
3. **Annex A figures** with this month, last month and the difference, using the formulas in `references/report-format.md`.
4. **Annexures**: top 20 overruns with a reason for each, and a movements summary (every code that moved, last month against now, and why).

Show the headline and run sheet in the chat first. Produce Word or Excel files only when the user asks: use the docx skill for the report and run sheet and the xlsx skill for the annexures. If the user supplies their own template, fill that.

## Step 5. Checks (run every time, report every failure)

Report each failed check under "Things to sort out" with the figure, why it matters and who would fix it.

1. **Snapshot.** The comparison is the snapshot last month's report used (step 1).
2. **Contract sum.** The head contract's revised contract sum (Prime Contract) equals the budget's revised budget. If not, find the gap before quoting margin. It is usually provisional sum adjustments or approved variations not yet pushed into the budget.
3. **Pending variations.** If the budget has pending VARs, Procore's projected over/under includes them. Quote profit on approved figures and show the "including pending" figure separately, labelled.
4. **Unapproved recoveries.** List every negative forecast line (`unapproved_recoveries_in_forecast`) with its amount and status. "If these don't come through, the loss goes up by $X."
5. **Unexplained overruns.** Over-budget codes with no forecast notes or line items.
6. **Uncoded costs.** Costs sitting on a code that is not in the budget.
7. **Old variations.** Head contract variations not approved and older than 30 days: count and value.
8. **Unsigned commitments.** Subcontracts and purchase orders not executed.
9. **Client claims.** The latest client claim is for last month. If the newest claim in Procore is older than about 45 days, say claims are not being entered in Procore and the cash figures are stale.
10. **Forecast to the forecast completion date.** Prelims, staff and site-running codes are forecast out to the current forecast PC date (from the EOT register, forecast notes or the PM). Flag any that stop earlier.
11. **Original contract sum unchanged.** It should not move month to month. Variations go in the variations line.
12. **Copy errors.** A figure repeated where it should not be (contingency equal to profit, this month equal to last month on a line that must have moved). A typed figure that differs from Procore by a transposed digit.
13. **Wording against numbers.** Every dollar figure in the narrative matches the tables. Gross and net are not mixed: if a figure can be quoted three ways (gross overrun on the codes that went over, net across all the codes involved, true extra over the original contract), pick one and say which.
14. **Totals tie.** The top 20 sheet, the movements summary, the run sheet groups and Annex A all reach the same total over/under.
15. **Pack contents (check mode).** Every attachment is for this project (project number and name on it) and this month. A pack once went out with another project's safety inspection, progress claim, budget and variations in it.
16. **Row cap.** If the tool warns that the budget hit 1,000 rows, say totals may be incomplete.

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
