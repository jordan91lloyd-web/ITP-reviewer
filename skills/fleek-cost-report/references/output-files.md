# Output files

`scripts/build-report.mjs` lays out the pack from one `report.json` (the layout itself is in `scripts/build-pack.mjs`, which Holdpoint's Cost Reports tab also uses, so both produce the same files). You supply the figures and the words; the script does the layout and every total, so the pack looks the same every month and the arithmetic cannot drift.

## The files

`--layout both` (the default) writes two layouts so they can be compared. Once Fleek settles on one, pass `fleek` or `current`.

**Fleek layout**

- `<no> <job> CR <Mon YY>.xlsx`, the working file:
  - **Summary.** Where we're at (this month, last month, movement), then the checks: open items, every code matches Procore, whole project ties, Annex A profit ties, groups add up, contract sum.
  - **To confirm.** Every forecast check, every money-to-chase item, every `[PM to confirm]` in the text, the cost reporting checklist and your own questions. Each item has a Status dropdown (Open, Confirmed, Not needed, Updated), plus a column each for the PM's answer or revised figure, initials and date. The open count is at the top.
  - **Groups.** Every code grouped by cause. Each group's figures are `SUMIF`s on the All codes sheet, so moving a code to another group updates the totals.
  - **Top 20.** The current Top 20 layout: Procore columns D to Q, formulas for G, M, N, P and Q, and a reason per code.
  - **Movements.** Every code that moved by $1,000 or more, worst first, with the reason.
  - **Trend.** Snapshot trend, cost of one month's delay, spend rate, and the codes that keep getting worse.
  - **Registers.** Money to chase, variations not approved, unsigned commitments, change events with no revenue, open EOTs and NODs, and unapproved recoveries.
  - **Annex A.** The Monthly Project Status Report, on one consistent basis (below).
  - **All codes.** Every code and every column. It is the source for the other sheets, and has a hidden check column holding Procore's own under / (over).
- `<no> <job> CR <Mon YY>.docx`, the report. It has seven sections:
  1. Where we're at, with a headline table.
  2. What's driving it, with the group table and a paragraph per group.
  3. To confirm, with each item's status.
  4. Where it's heading.
  5. Procurement and subcontractors.
  6. Client variations and commercial.
  7. Program and cost of delay.

  Every `[PM to confirm]` is highlighted yellow.

**Current template**

- `<no> <job> CR <Mon YY> - current template.docx` is the existing "Monthly Cost Report, Forecast & Program Review" form, with its questions word for word and the answers under each.
- `<no> <job> Annex A <Mon YY> - current template.xlsx` holds four sheets: Annex A, Top 20, Movements and All codes.

**Colours**

- Blue headers: figures typed from Procore.
- Green headers: Excel formulas.
- Yellow cells: for the PM to fill in or confirm.

Losses are shown in brackets.

## Annex A, fixed

The October Bowey Annex A had two problems:

- It built "total cost" two ways that did not agree ($25,994,928 and $26,018,611).
- It left the contingency totals row blank.

The generated Annex A uses one basis throughout:

| Line | How it is worked out |
|------|----------------------|
| Total contract sum | Original + provisional sum and other budget adjustments (Procore's approved budget changes) + approved head contract variations. This equals Procore's revised budget. |
| Gross profit on approved figures | Total contract sum less forecast final cost |
| Profit including pending | The approved figure plus pending variations. This equals Procore's projected over / under, and the Summary sheet checks it. |
| Original cost | Original budget less the margin code |
| Cost summary | Prelims (Fleek staff codes) + contingency (forecast to complete on contingency codes) + direct costs (the rest). The total is checked against forecast final cost. |
| Work in progress | Earned value = cost to date ÷ forecast final cost × contract sum, compared with what has been claimed |

## report.json

Copy tool output fields across unchanged where marked. Field names are fixed. Leave a field out if you do not have it.

```jsonc
{
  "project": { "name": "181 Blair Street, North Bondi", "short_name": "Blair St", "number": "007",
               "address": "…", "pm": "…", "ca": "…", "site_manager": "…", "cm": "…" },  // null → [PM to confirm]
  "month": "2026-11",                       // the report month
  "prepared": "2026-12-13",
  "prepared_by": "…",
  "basis": "All figures from Procore (November budget snapshot, taken 8 Dec 2026), ex GST.",
  "compared_to": "October Budget snapshot (25 Nov 2026)",
  // "compared_label": "\"April 25\" snapshot",   // only when the snapshot compared with is NOT last month's: heads the comparison columns instead of "Last month"

  // Copied from get_cost_report (code_columns: "full")
  "headline": {},                            // headline
  "budget_totals": {},                       // budget_totals
  "cost_codes": { "columns": "…", "rows": [] },   // cost_codes; must include "original budget"
  "held_budget": {},                         // checks.held_budget
  "forecast_checks": { "format": "…", "rows": [] },  // checks.forecast
  "money_to_chase": { "format": "…", "rows": [] },   // checks.money_to_chase
  "cash_position": {},                       // cash_position
  "client_claims": {},                       // client_claims
  "variations": {},                          // head_contract_variations.not_yet_approved
  "commitments_not_executed": {},            // commitments.not_executed
  "commitments_summary": { "revised_value": 0, "count": 0 },
  "change_events_no_revenue": {},            // change_events.cost_without_revenue
  "eots": { "format": "…", "rows": [] },     // eots_and_delay_notices.format + .head_contract.open
  "unapproved_recoveries": {},               // unapproved_recoveries_in_forecast
  "trend": {},                               // the whole get_cost_trend result

  // Yours
  "contract_sum_check": "No: head contracts total $10,327,938, budget $10,668,792 (gap $340,854)",
  "program": { "commencement": null, "contract_pc": "2026-10-21", "revised_contract_pc": null, "forecast_pc": "2027-04-29", "source": "EOT register" },
                                             // revised_contract_pc: the date for PC after approved extensions of time; delay is measured from it
  "not_known": { "variations": "why" },      // optional: a register that could not be read (variations, commitments, change_events, eots,
                                             // unapproved_recoveries, money_to_chase). Printed as "Not known", never "None" or nil
  "data_check": { "complete": true, "problems": [] },  // optional: whether everything was read in full and tied to Procore's totals
  "groups": [ { "name": "Site running (time-related)", "codes": ["1-39.OC", "…"], "reason": "…" } ],
  "reasons": { "1-39.OC": "Why it is over or why it moved" },
  "confirm": [ { "id": "pm:contract-sum-gap", "area": "Contract sum", "item": "…", "figure": 340854, "why": "…", "who": "CA" } ],
  "answers": {
    "summary": [], "drivers": [], "heading": [],
    "changes": [], "risks_not_costed": [],
    "packages_to_let": [], "replacement_labour": [], "sub_claims": [],
    "variations_submitted": [], "variations_outstanding": [], "notices_eots": [],
    "on_program": [], "critical_path": [],
    "forecast_reflects_pc": [], "extended_prelims": [], "overtime": [], "delay_recovery": [],
    "focus": []
  },
  "annex": {
    "program_pct": 0.62,
    "trade_value_total": null,
    "trade_value_let": null,                 // default: commitments_summary.revised_value
    "contingency": [ { "description": "…", "last": 40000, "this": 0, "reason": "…" } ],
    "opportunities": [ { "description": "…", "value": 49000, "likelihood": 0.85, "notes": "…" } ],
    "risks": [],
    "prelims_codes": [], "contingency_codes": [], "margin_codes": []  // optional; found by description if left out
  }
}
```

Rules for the content:

- **Groups.** Every code with a result goes in exactly one group. A code left out lands in "Not grouped yet", highlighted amber, and the run fails the `not_grouped` check. The script adds up each group itself. Do not put group totals in the reason text unless they match the Groups sheet.
- **Answers.** Each answer is a list of lines. A line starting `- ` becomes a bullet. Every `[PM to confirm: what]` becomes a To confirm item labelled with its section.
- **Confirm ids.** These must stay the same month to month so answers carry forward: `pm:<short-slug>` for your own questions. Check and money-to-chase ids are made by the script.
- **Not known is not nil.** If a tool call for a register fails or comes back partial, do not leave the section out (it would print "None."). Put the reason in `not_known` and the problem in `data_check.problems`: the files then say "Not known", leave the cell for the CA to fill in and raise it on To confirm.
- **Lists that are cut short.** Where a register gives a count and a total with only some rows (`variations.total` and `.value`, `commitments_not_executed.total` and `.value`, `change_events_no_revenue.count` and `.total`), pass them through: the sheet prints the register's own total and how many rows are not listed.
- **Figures in the text.** Take them from the tool output or the generated sheets, never round them differently in two places.

## Carry forward

Next month, pass the PM's filled workbook with `--previous`.

When the report is stored in Holdpoint, the answers are kept there instead (one list per project). Holdpoint passes them to the builder as `answers` (by item id: status, answer, initials, date, the month first raised, and an optional `note` for the History column); they win over anything read from a previous workbook. `buildPack` also returns the To confirm items it made (`confirm`), which is how Holdpoint knows which questions to carry.

**To confirm sheet.** The script reads it back by the Ref column:

- An item that comes up again keeps its status and answer, with "Open since …" or "Answered …" in the History column.
- An item that has gone stays in last month's file.
- Anything new is marked "New this month".

**Annex A.** This month's figures become next month's Last month column, read by the hidden key in column H.

The PM should only change the yellow cells, and never the Ref column.
