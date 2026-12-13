# Report format

The current Fleek pack, as used for The Bowey in October 2026:

1. **Cost report (Word)**: "Monthly Cost Report, Forecast & Program Review", sections 1 to 5.
2. **Annex A**: Monthly Project Status Report (Excel).
3. **Annexures**: the Procore budget export, the variation register, the EOT register, the movements summary and the top 20 overruns. Letter them the way the PM's template does.
4. **Run sheet**: the PM's working summary that ties it all together.

Older jobs may still use the earlier status form (last section of this file). Use whichever form the user's last report used.

## Run sheet

Title: "<Project> - <Month> cost report run sheet". Then a dated basis line: "<date>. All figures from Procore as at <date and time>, ex GST."

Sections, in order:

1. **Where we're at.** See analysis-method.md, section 1.
2. **What's driving it.** One short paragraph per group: the net figure, the main codes with their amounts, the reason, and whether it is new this month.
3. **Group table.** Each group with its net figure in brackets if over, then "Total overruns", the savings groups, and "Total over budget (ties to the report)".
4. **How this lines up with the cost report.** The three-column table from analysis-method.md, section 6. Skip it if there is no report narrative yet.
5. **Things to sort out.** analysis-method.md, section 7, plus every failed check.
6. **Where to find the detail.** One line per file in the pack.

## Cost report sections 1 to 5

Header line: Project, Date, PM, CA, Site Manager, CM. Take names from last month's report or the user. `get_project_team` roles can be out of date or not match job titles, so mark names taken from it "(confirm)".

Answer each prompt under its heading. Mark anything Procore does not hold as `[PM to confirm: ...]`.

### 1. Cost report & forecast

- Current forecasted project cost: EAC.
- Contingency included: the forecast (EAC) on the contingency code or codes.
- Forecast profit & margin: profit or (loss), and margin %.
- Movement from previous month.
- "What has changed in the forecast since last month? Break down each trade/package movement, why it has changed, and any additional risk & allowance included." Answer: the overall position in two sentences, then the overrun groups, each with its codes and amounts. Name the top codes in each group.
- "Risks not costed in forecast": `[PM to confirm]`, plus anything from the forecast notes that says "not forecast" or "TBC".

### 2. Procurement & subcontractors

- "What packages are still to be awarded? What quotes have been received, and how do they compare against the current budget?" Procore gives unsigned commitments and forecast lines that name a quote. The rest: `[PM to confirm]`.
- "Any additional labour, replacement contractors or works being completed on behalf of subcontractors? If so what allowances have been made?" Use forecast notes and new commitments on codes whose original subcontractor was replaced.
- "Are there any major subcontractor claims, variations, backcharges or final account risks?" Use the largest subcontract variations, backcharge notes and change events.

### 3. Client variations & commercial

- "Have all current client variations identified been priced and submitted?" List head contract variations not yet approved: number, title, amount, age. Separately list the recoveries entered as negative forecast ("Guaranteed HCVs ... entered in Procore as negative forecast"), split into approved by email awaiting formal approval and not yet submitted, if the notes say which.
- "What variations remain in dispute?" `[PM to confirm]` (rejected variations from Procore help).
- "Are there any outstanding notices, EOTs, claims or contractual issues?" Open head contract EOTs and NODs with dates.
- Variation register and EOT register: say which annexure.

### 4. Program

- Contract completion, forecast completion, current delay or gain: `[PM to confirm]` unless the EOT register or forecast notes give the dates.
- "Are we on program? If not what's causing delay?" and "What has changed since the last program update? What is on the critical path?": `[PM to confirm]`, prompted with the open NODs and their titles.

### 5. Program cost impact

- "Does the current cost forecast reflect the forecast completion date?" Check prelims and staff forecast lines run to the forecast PC date (check 10) and answer from that.
- "Have extended preliminaries and site costs been allowed for, and what does each month of delay cost?" Use `get_cost_trend` `cost_of_one_month_delay`: each time-related code at the higher of its actual monthly spend and the monthly rate in its forecast lines. Show the top codes. It is a floor: staff with no forecast rate and nothing posted recently are missing, so ask the PM for those.
- "Are overtime, acceleration or additional labour costs expected?" From forecast notes, else `[PM to confirm]`.
- "Are there delay costs that can be recovered from the client or subcontractors?" Open EOTs and NODs with delay costs, and subcontract NODs.

## Annex A: Monthly Project Status Report

The generated workbook lays this out on one consistent basis (see `output-files.md`, "Annex A, fixed"). The fields below are what the form asks for.

Header: project name, description, address, CM, PM, CA, site manager, report month, prepared by, date. Contract dates: commencement, original PC, current forecast PC.

Fill this month, last month and the difference. Last month comes from the comparison snapshot, or from last month's issued Annex A when there is no snapshot.

**Financial overview**

| Line | Formula |
|---|---|
| Contract sum | Head contract original contract sum. Same every month |
| Approved HCVs (from Procore) | The budget's "Approved Head Contract Variations" total (`budget_totals`), so that the total contract sum equals the revised budget |
| TOTAL CONTRACT SUM | Contract sum + approved HCVs (= revised budget) |
| Contract cost (EAC from Procore) | Forecast cost at completion |
| TOTAL COST | Same as contract cost |
| GROSS PROFIT | Total contract sum - total cost |
| Gross profit % (margin) | Gross profit / total contract sum |

Annex A works on the **budget basis**: gross profit equals Procore's projected over/under when there are no pending VARs. Last month's figures come from the same columns in the comparison snapshot, never from approval dates. If the head contract's revised sum (Prime Contract) differs from the revised budget, add a note with the gap and its cause (usually variations approved in one and not yet the other); do not change the Annex A figures.

The "Original" column (tender contract sum, cost, profit and margin) does not change. Carry it forward from last month's Annex A.

**Cost summary**

| Line | Formula |
|---|---|
| Prelims (SM, PM, SE, CA, Foreman) | EAC of the Fleek staff codes |
| Contingency | EAC of the contingency code or codes |
| Direct costs (COGS) | EAC less prelims staff and contingency |

If the contingency code has no forecast (EAC $0) but still has budget, report contingency as $0 in the forecast and give the unused budget separately (it sits in the held budget).

The three should add back to EAC. If they don't (the October Bowey sheet was out by about $24k), show the difference rather than forcing it, and note it in Things to sort out. If you can't tell which codes the PM counts as prelims staff, ask.

**Current cash position**

| Line | Formula |
|---|---|
| Invoices / claims incl retention (income) | Client claimed to date incl retention |
| Invoiced costs (expenses) | Job to date costs |
| Cash position | Income - expenses |
| Retention withheld | Retention held by client |
| Cash position less retention | Cash position - retention withheld |

**Work in progress (percentage of completion)**

| Line | Formula |
|---|---|
| Adjusted revenue earned | JTD cost / EAC x total contract sum |
| Current month WIP | Revenue earned - claimed to date. Negative means overclaimed |
| Margin | Revenue earned - JTD cost |

**Forecasted position**

| Line | Formula |
|---|---|
| Balance claims | Total contract sum - claimed to date |
| Balance costs | EAC - JTD cost |

**Variations forecast / pending approval**: variations not yet approved, with estimated, submitted and approved values, and whether they are in the contract sum above. Attach the register.

**Budget / margin movements**: the biggest movements with code and reason. Point to the movements summary.

**Contingencies**: each contingency or allowance code, last month, this month and the variance, with what it was used for.

The formulas were checked against the October 2026 Bowey Annex A to the dollar.

## Annexures

**Top 20 overruns.** Ranked by projected over/under, worst first. Columns: #, cost code, description, original budget, projected budget, projected costs, forecast to complete, EAC, projected under/(over), reason. The reason says, in a few sentences: was it over at last month's report and by how much; the movement since; what has been spent since; what the new forecast to complete covers (from the forecast lines); and how long it runs. Totals tie to the report.

**Movements summary.** Every code that moved since the comparison snapshot: code, description, last month's EAC, this month's EAC, movement. Give a one-line reason for every movement over $10k (from the forecast notes and lines, or "no note in Procore"). Smaller ones can go without. Totals tie to the headline movement.

**Budget export, variation register, EOT register.** These are exports from Procore. The user produces them in Procore. Remind them which ones to attach.

## Older form: Monthly Project Status Report (Rev A, 01/07/23)

Used on 17 Federation Road up to at least February 2026. One Excel sheet plus a Risk & Opportunities register sheet. Annexures in numbered folders: 1 WHSE, 2 current progress claim, 3 budget snapshot, 4 cashflow, 5 variations, 6 design (RFIs, submittals), 7 EOT register, 8 procurement schedule, 9 supporting documents (program), 10 labour plot.

Financials (this month, last month, difference, comments):

| Line | Source |
|---|---|
| Original contract sum | Head contract original. Must not change month to month |
| Provisional sum adjustment | `[PM to confirm]` unless separate in Procore |
| Variations | Head contract approved variations |
| Final contract sum | Original + PS adjustment + variations |
| Final forecast (within Procore budget) | EAC |
| Contingency (within forecast) | EAC of contingency codes |
| Profits / overheads ($) | Final contract sum - final forecast |
| Profits / overheads (%) | Profit / final contract sum |

On Federation the PM took profit as Procore's projected over/under, which includes pending variations. If pending variations exist, show both figures and say which is which.

Cashflow: progress claim number, date and value (latest client claim); head contract claimed to date; cash retention withheld; received to date (head contract paid to date); payments out `[PM to confirm, from accounts]`; current cashflow position = received - payments out.

Variations: total value submitted, total value approved in Procore. EOTs submitted and approved: from the EOT and NOD register. RFIs outstanding: `get_outstanding_items`. Everything else on the form (WHS, programme dates, procurement % let, QA, staff) comes from the PM.
