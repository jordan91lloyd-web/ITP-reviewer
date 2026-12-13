# Analysis method

Taken from the run sheet behind The Bowey October 2026 report. That run sheet is the model for how Fleek wants a job's position explained.

## 1. Where we're at

Three or four sentences:

- Forecast final cost against budget, and over or under. ("Forecast final cost is $25.99M against a budget of $24.39M. We're $1.61M over.")
- Last month's position and the movement. ("Last month we were $150k under, so we've gone backwards $1.76M since the September report.")
- The true position once the held and released budget is taken out. ("That $1.61M already uses the full $1.15M margin and about $600k of other budget we've released or are holding. Take those out and we're about $3.36M over.")

## 2. Held and released budget

These codes hold money that is not a trade cost: margin, contingency, insurance, GSW, project charges, and any "released" or "risk" allowance. On The Bowey in October 2026 the PM also counted PT (the post-tensioning code, released after its scope was absorbed elsewhere). Find these codes by description in the cost code table. Names and choices vary between projects, so list the codes you counted and ask the user to confirm the list. A plain trade saving is not held budget.

Their under-budget amount props up the headline number, so always:

- show it as its own group ("Held and released budget: $1.75M under. Margin $1.15M, insurance $229k...")
- give the position without it ("Take those out and we're about $X over").

## 3. Group every code by cause

The report narrative often covers only the top 20 overruns. The run sheet covers **every** code, so the groups reconcile exactly to the total.

How to group:

1. Start from the cause, not the trade number. Use the forecast notes, forecast line items, the movement against last month and the commitment vendor to decide why a code is over or under.
2. Typical groups (use what fits the job, and name them in plain words):
   - **The job's running longer.** Site running costs that grow with time: labour hire, scaffold, crane, bins, small tools, traffic control, site sheds, hoist, temporary services.
   - **Staff.** Fleek staff codes (site manager, foreman, project engineer, CA, PM). Keep separate from site running costs.
   - **A failed or replaced subcontractor.** Every code that subcontractor touched, including codes that came in under. Give the three ways it can be quoted and say which one you lead with:
     - gross: the overruns on the codes that went over
     - net: across all the codes involved
     - true extra: what the replacement contractors cost over the original subcontractor's contracts. Only give this if the PM supplies the original contract values or they are in the forecast notes. Procore's commitments now show the replacements, not the original.
   - **A defective trade.** The cost of fixing and finishing their work, less what was recovered through a deed, backcharge or set-off. Say how much Fleek is out of pocket.
   - **Services.** Electrical, hydraulics, mechanical, fire, authorities. Note items left out of subcontracts.
   - **Consultants.** Architect, engineers, certifier, with the reason (extra time, extra scope).
   - **Latent conditions.** Amounts above the provisional sum, and what is still to be recovered from the client.
   - **Other trades.** Net savings and small overruns that do not belong elsewhere. List the big ones.
   - **Held and released budget.** See section 2.
3. Every code goes into exactly one group. Codes on budget with no movement can go in "Other trades".
4. If a code's cause is not clear from Procore: for anything over about $50k, put it in the group the evidence best supports (vendor, notes on related codes, timing), mark it "(cause to confirm)" and add it to Things to sort out. Smaller unclear codes go in "Other trades". Never write a reason the notes do not support.
5. Group by cause where the notes give one. A trade group ("Structure") is fine when the codes share one story, such as one defective subcontractor.

## 4. Reconcile

Show a table: each group's net figure, the total overruns, the savings groups, and "Total over budget (ties to the report)". The total must equal the headline over/under to the dollar. If it does not, find the missing code before going further.

## 5. New this month or already known

For each group, say how much of it is new this month (the movement against the comparison snapshot) and how much was already in last month's figures. ("$773k of this is new this month." "This was already in last month's numbers, so it isn't new.")

## 6. How the run sheet lines up with the report

When the report narrative uses top-20 groups, add a table with three columns: the report's figure, the run sheet's figure, and why they differ (which codes one includes and the other doesn't). Both must reach the same total. Point out any wording error found on the way ("Group 1 says $1.6M, it's actually $1.68M").

## 7. Things to sort out

Short items, one line each, each with a dollar figure. Name the person to chase only if the forecast notes or the user name them. Typical items:

- recoveries already taken off the forecast but not approved, listed one by one, and the total
- costs known but not in the forecast (a backcharge withdrawn, a stair scaffold not yet priced)
- a change in Procore since the report figures were taken ("Procore now has an extra $26.5k on 1-14. If that's right, we're $1.64M over, not $1.61M.")
- savings available (dropping a dogman, ending a hire early)
- every failed check from SKILL.md step 5.

## 8. Voice

Write it the way the October run sheet reads:

- Short sentences. "We" for Fleek. The PM and CM are the audience.
- Lead with the number, then the reason. ("Scaffold $271k: the site now runs to March.")
- Rounded figures in prose, exact in tables.
- Plain words: "over", "under", "going backwards", "out of pocket". No "variance analysis", no "it should be noted".
- No em dashes.
