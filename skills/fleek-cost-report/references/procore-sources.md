# Where each figure comes from

All tools are on the HoldPoint connector. Figures are ex GST.

## get_cost_report

With `code_columns: "full"`, `cost_codes` carries every budget column to the cent: original budget, approved budget changes, approved head contract variations, revised budget, pending variations, committed, direct costs, pending cost changes, job to date, forecast to complete, EAC and over/(under), plus last month's over/(under) and the movement. The workbook needs these. Approved budget changes are the "provisional sum and other budget adjustments" line of Annex A.

| Report figure | Field |
|---|---|
| Original contract sum | `head_contract[].original_contract_sum` (the main head contract, not an empty "Major Works" one) |
| Approved variations (HCVs) | `head_contract[].approved_variations`. For Annex A use the budget column "Approved Head Contract Variations" in `budget_totals` instead (see report-format.md) |
| Total / final contract sum | `head_contract[].revised_contract_sum`. Check it against `headline.revised_contract_sum`, which is the budget's revised budget (check 2) |
| Draft and pending variations | `head_contract[].draft_variations`, `pending_variations`; detail in `head_contract_variations.not_yet_approved` |
| Forecast final cost (EAC) | `headline.forecast_cost_at_completion` |
| Forecast to complete | `headline.forecast_to_complete` |
| Profit / (loss), approved figures only | `headline.profit_approved.profit`, with `.margin_pct` and the `.contract_sum` it is a % of. Quote this one as the result |
| Profit / (loss) including pending variations | `headline.profit_including_pending_variations.profit`, `.margin_pct`, `.contract_sum`. Show beside it, labelled. Never put this figure beside a % of the approved contract sum |
| Procore's projected over/under | `headline.forecast_profit_loss`; `headline.forecast_profit_loss_basis` says whether it includes pending variations (it usually does) |
| Is the data complete and does it add up | `data_check.complete`, `data_check.incomplete_sections`, `data_check.ties`. If not complete or a tie fails, say so before quoting figures |
| Movement since last month | `headline.movement` (needs `compare_to`) |
| Budget columns in total | `budget_totals.current`, `.previous`, `.movement` |
| Every code, this month and last | `cost_codes.rows` (columns in `cost_codes.columns`) |
| Top overruns with reasons | `top_overruns` (forecast notes and up to 5 forecast lines each) |
| Biggest movements | `biggest_movements_worse`, `biggest_movements_better` |
| Recoveries in forecast | `unapproved_recoveries_in_forecast` (negative forecast lines) |
| Client claimed to date incl. retention | `client_claims.claimed_to_date_incl_retention`: each head contract's latest approved or submitted claim, added together (drafts and claims sent back to be revised never count). If `client_claims.nothing_counted` is true the figure is not known: do not quote it as nil. Pass `report_month` (YYYY-MM) so later claims are left out. `client_claims.by_head_contract` shows which claim was counted on each contract |
| Claim warnings | `client_claims.warnings`: the month's claim not entered yet, drafts not counted, contracts with only drafts. Read these before quoting cash |
| Retention held by client | `cash_position.retention_held_by_client` |
| Received from client | `head_contract[].paid_to_date` |
| Latest claim number, period, status | `client_claims.latest_claim` (the main head contract's counted claim; `entered_in_procore` is the day it was keyed in) |
| Cash position (claimed less JTD cost) | `cash_position.cash_position` |
| Balance to claim / to spend | `cash_position.balance_to_claim`, `balance_to_spend` |
| Retention held from subcontractors | `cash_position.retention_held_from_subcontractors` |
| Unsigned commitments | `commitments.not_executed` |
| Biggest subcontract variations | `commitments.largest_variations` |
| Sub invoices waiting | `subcontractor_invoices` |
| Change events with cost but no revenue | `change_events.cost_without_revenue` |
| EOTs and NODs (client and subcontract) | `eots_and_delay_notices` |
| Ready-made warnings | `flags` |
| Sections that failed (usually permissions) | `section_errors` |
| Forecast checks (double counts, spend above forecast final cost, pending changes dropped, cost with no budget, negative forecasts, forecasts removed, held budget released, moves with no note) | `checks.forecast` |
| Held budget codes, amount, position without it | `checks.held_budget` |
| Money to chase (unclaimed work, old variations, unbudgeted cost, change events with no revenue, notes mentioning backcharges) | `checks.money_to_chase` |

## get_cost_code_detail

One code: figures this month and last, every forecast line (description, quantity, rate, amount), the full forecast notes and last month's notes, direct cost lines, and open change-event lines. Use it to write the reason for an overrun or a movement. Look up by code ("1-42.OC") or words from the description ("scaffold").

## Monthly cashflow (optional)

Procore holds a monthly spread of forecast to complete in the project's cash flow forecasting view, not in the standard budget view.

1. `procore_get` on `/rest/v1.0/budget_views` with `project_id` to find a forecasting view named like "Cash Flow".
2. `procore_get` on `/rest/v2.0/companies/<company id>/projects/<project id>/advanced_forecastings/rows` (fill in the real ids; `whoami` gives the company id) with query `budget_view_id` set to that view, `per_page: 100`, `pages: 3`, `limit: 200`.
3. Add up `periods[].amount` by `period_date` (YYYY-MM). That gives the forecast spend per month.

If every row has empty `periods`, the project is not spreading its forecast. Say so.

## Known Procore quirks

- Budget detail rows ignore paging: every page returns every row. get_cost_report already handles it. If you query budget rows yourself with `procore_get`, ask for one page only.
- A snapshot's summary rows do not tie to its own totals. Use get_cost_report, which adds up the rows.
- Snapshots record whatever was in the budget when they were taken, including later "Rev" snapshots of the same month. Always name the one you used.
- A 403 error means the connected Procore user lacks access to the Budget, Prime Contracts or Commitments tool on that project. Pass the hint on to the user. Do not work around it.

## get_cost_trend

| Figure | Field |
|---|---|
| Over/(under), margin, forecast final cost and spent to date at each snapshot, and live | `trend.rows` |
| Codes that got worse at 3 or more snapshots (approved variations excluded) | `creeping_codes` |
| Cost of one month's delay, by code | `cost_of_one_month_delay` |
| Actual monthly spend per time-related code, and the window it was measured over | `spend_rate.actual_spend`, `spend_rate.window` |
| Forecast completion date used and months left | `spend_rate.completion`, `spend_rate.months_left` |
| Codes whose forecast to complete won't cover the spend rate to completion | `spend_rate.under_forecast` |

## get_program_dates

| Figure | Field |
|---|---|
| Contract PC and where it came from | `contract_pc` |
| Revised contract PC (approved variation time) | `revised_contract_pc`, `sources.variations_with_time` |
| Forecast PC and where it came from | `forecast_pc` |
| Delay (days, months) | `delay_days`, `delay_months` |
| Dates that disagree with the forecast PC | `disagreements` |
| EOT and NOD register | `sources.eot_register` |

Most jobs keep the program outside Procore. When the contract PC comes from project settings rather than the head contract, or the sources disagree, put the dates in the report as `[PM to confirm]` rather than quoting the delay as fact. `get_cost_trend` returns the same picture under `program`.

## get_cost_portfolio

One line per live job: revised budget, forecast final cost, over/(under), margin, movement since the latest snapshot, held budget, position without it, number of forecast checks and the largest. `flags` lists stale or missing snapshots and jobs with large checks. Month-on-month checks are skipped where the snapshot is more than 45 days old.
