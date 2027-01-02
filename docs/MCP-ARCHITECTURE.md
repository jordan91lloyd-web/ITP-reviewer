# Holdpoint MCP — Architecture

> Status: foundation built Dec 2026. This document is the contract every new
> MCP tool is built against. Read it before adding or changing a tool.

## Purpose

Holdpoint's MCP server (`/api/mcp`) is the **Procore connector for Claude**.
There is no official Procore connector, so this is how Claude (Desktop, Code,
web, mobile) reads and works in Procore — acting as the signed-in Procore user,
with that user's Procore permissions.

## Design principles

1. **Comprehensive reads, curated writes.** Claude can read *anything* the user
   can see in Procore through two generic tools backed by Procore's OpenAPI
   spec. Everything that **changes** Procore goes through a purpose-built
   write tool with preview → confirm → verify → audit.
2. **Few, well-described tools beat many thin ones.** Every tool description is
   loaded into Claude's context on every conversation. Add a dedicated tool
   only when a workflow is frequent, needs several API calls, needs data
   shaping, or writes. Otherwise the generic read tools cover it.
3. **One foundation.** All tools share one Procore client, one result
   format, one error format and one write-safety framework. No tool talks to
   `fetch` or Supabase directly for Procore work.
4. **Safe by default.** Results are size-capped, presigned file URLs never
   leave the server, writes are capped per call, and nothing writes without an
   explicit confirmation of the exact previewed change.
5. **Grow by evidence.** If Claude repeatedly uses `procore_get` for the same
   job, promote that job to a dedicated tool.

## Layers

```
src/app/api/mcp/route.ts          HTTP + auth (static bearer / OAuth) → ToolContext
src/lib/mcp/
  registry.ts                      registerAllTools(): the single list of tool modules
  core/
    context.ts                     ToolContext: identity, company, lazy Procore client
    procore-client.ts              ProcoreClient: auth, company scoping, retries,
                                   timeouts, pagination, typed ProcoreApiError
    procore-cache.ts               per-user GET cache (TTL per endpoint) and
                                   X-Rate-Limit-* tracking / gate
    define-tool.ts                 defineReadTool / defineWriteTool → registration,
                                   annotations, error capture, logging, audit
    write-guard.ts                 preview/confirm tokens (HMAC over the exact args)
    result.ts                      toolOk / toolError, sanitising, size caps, list caps
    errors.ts                      ToolError + friendly messages for Procore errors
  procore-api/
    index.json                     generated compact index of every Procore operation
    api-index.ts                   search + path matching over the index
  tools/
    system.ts                      ping, whoami
    procore-api.ts                 search_procore_api, describe_procore_endpoint, procore_get
    projects.ts                    list_projects
    inspections.ts                 list_inspections, get_inspection_detail,
                                   create_inspections, set_inspection_descriptions
    templates.ts                   list_templates
    locations.ts                   list_locations
    documents.ts                   search_documents, search_correspondence, list_document_folders,
                                   create_document_folders, copy_documents
    people.ts                      get_project_team, search_people, directory_health
    work.ts                        get_outstanding_items
    reviews.ts                     get_itp_review_status, get_itp_review
    template-compare.ts            list_company_templates, get_template_detail, compare_project_templates
    financials.ts                  get_cost_report, get_cost_code_detail (read-only cost reporting)
    cost-analysis.ts               get_cost_trend, get_cost_portfolio
    cost-checks.ts                 pure forecast checks, held budget, run rates (unit-tested)
    cost-data.ts                   every register read in full, with a completeness record per section
    cost-position.ts               pure: profit on two bases, claims per head contract, tie-outs (unit-tested)
    cost-sections.ts               pure: complete registers → the summaries get_cost_report shows
    cost-capture.ts                builds the full record capture_cost_report stores
    cost-store.ts                  capture_cost_report (saves to Holdpoint only), get_cost_report_history
    cost-store-analysis.ts         save_cost_report_analysis, answer_cost_report_questions, save_cost_report_comparison,
                                   finalise_cost_report (all Holdpoint only), get_cost_report_review
    photos.ts                      get_site_photos (returns pictures, not URLs)
    shared.ts                      mapLimit, resolveProjects, norm, plainText…
    <domain>.ts                    future: action-plans, uploads
scripts/build-procore-api-index.ts regenerates procore-api/index.json from docs/procore-api
```

## Identity and auth

- **OAuth path** (Claude.ai / Desktop): acts as the `procore_user_id` bound to
  the OAuth token. That id is always taken from the approving user's session,
  never from client input.
- **Static bearer path** (`MCP_BEARER_TOKEN`, Claude Code / curl): acts as
  `MCP_PROCORE_USER_ID`.
- Tokens come from `getValidToken(companyId, userId)` (`token-store.ts`), which
  refreshes and persists rotated refresh tokens.
- The company is `FLEEK_COMPANY_ID`. Every Procore request sends it as both the
  `company_id` query parameter and the `Procore-Company-Id` header.

## The Procore client (`core/procore-client.ts`)

- `get / post / patch / put / delete(path, { query, body })` and
  `getAllPages(path, { query, maxPages, perPage })`.
- Paths are absolute REST paths (`/rest/v1.0/...`); `{company_id}` is filled in
  automatically.
- Retries: GET retries 429 and 502/503/504 with backoff (honours
  `Retry-After`). Writes retry **only** 429 (the request was not processed) —
  never on 5xx, which may have partially applied.
- 30s timeout per request.
- **Cache** (`core/procore-cache.ts`): every GET is cached in module memory,
  keyed by a hash of the user's token + the full URL, so users never share data.
  TTL by endpoint (`ttlFor`): budget snapshot rows 6 h (frozen), live budget
  rows 2 min, budget views / projects 10 min, everything else 45 s. Any write
  by that user clears their cache. Pass `{ cache: false }` to force a fresh read.
- **Rate limit**: each response's `X-Rate-Limit-Limit/Remaining/Reset` is kept per
  user. At 0 remaining the client waits out a short (spike) window and throws
  `RateLimitError` (a ToolError with the reset time) for a long (hourly) one,
  instead of retrying into the wall. `procore.rateLimit()` / `hourlyLow(n)` let a
  tool check before fanning out; `whoami` shows the current figures.
- Every tool log line ends `procore=<calls> cached=<hits>`.
- Failures throw `ProcoreApiError { status, method, path, detail }`; the tool
  wrapper turns these into actionable messages (401 → reconnect, 403 →
  Procore permission, 404 → check ids, 422 → validation detail, 429 → wait).

## Tool contract (`core/define-tool.ts`)

```ts
export const listThings = defineReadTool({
  name: "list_things",             // snake_case verb_noun
  title: "List things",
  description: "What it returns, when to use it, what it does NOT do.",
  input: z.object({ ... }),        // every field .describe()d
  handler: async (args, ctx) => ({ ...payload }),
});
```

- **Never throw to the client.** The wrapper catches everything and returns
  `{ isError: true }` with a readable message.
- **Results are JSON**, sanitised (`result.ts`): keys that look like file URLs
  and any presigned URL values are replaced with `"[omitted]"`; output is
  capped at ~60k characters with an explicit truncation notice.
- **Lists** use `capList(items, limit)` → `{ total, returned, truncated, items }`.
  Default limit 50, hard max 200.
- **Pictures**: a read tool may return `new ResultWithImages(payload, images)`. The
  JSON goes first, then a caption and the image bytes for each picture. Shrink them
  first (this also drops EXIF/GPS): images are capped at 3.5 MB of base64 per result
  because Vercel rejects responses over 4.5 MB. Never return the URL instead.
- **Annotations** are set automatically: read tools are `readOnlyHint: true`;
  write tools are `readOnlyHint: false`, `destructiveHint` as declared.

### Naming

| Prefix | Meaning |
|---|---|
| `list_*` | Many records, summary fields, filters, capped |
| `get_*` | One record in detail |
| `search_*` | Free-text lookup |
| `create_* / update_* / set_* / delete_* / copy_*` | Writes (always `defineWriteTool`) |

## Write safety (`core/write-guard.ts`)

Every write tool has two phases driven by one optional argument, `confirm_token`:

1. **Preview** (no `confirm_token`): the tool validates inputs, resolves names,
   checks for conflicts and returns **exactly what it will change**, plus a
   `confirm_token`. Nothing is written.
2. **Apply** (with the `confirm_token` from the preview): the token is an HMAC
   over the tool name, the acting user and the canonical arguments, valid for
   15 minutes. If any argument changed since the preview, the token does not
   match and nothing is written. The tool then writes, **reads back** to
   verify, and records an audit event (`mcp_write` / `mcp_write_failed`).

A tool whose arguments can point at different records over time (a project and
month, where the record is "the latest version") also gives `state`: a function
that names the record the arguments resolve to right now. It is signed into
the token, worked out again before apply, and handed to `apply` as its third
argument. If the same arguments would now land on a different record, the
token does not match and nothing is written. Use it whenever apply would
otherwise look the record up again.

Claude is instructed (in each write tool's description) to show the preview
to the user and only call again with the token after the user agrees.

Additional rules for write tools:

- A per-call cap (`maxItems`) on how many records one call may change.
- Serial requests with a small pause (Procore rate limits).
- Report per-record outcome: `confirmed`, `failed` (with reason) or
  `unconfirmed` (2xx but not found on read-back).
- Never treat a 2xx as proof — always read back.

Secret: `MCP_CONFIRM_SECRET` (falls back to a hash of
`SUPABASE_SERVICE_ROLE_KEY` so it works without extra setup).

## Generic read layer (`tools/procore-api.ts`)

- `search_procore_api(query)` — ranked search over all ~3,200 Procore
  operations (method, path, summary, area, key parameters).
- `describe_procore_endpoint(method, path)` — full parameter list for one
  operation.
- `procore_get(path, query, pages, fields, limit)` — calls any **documented GET**
  endpoint (validated against the index), with company scoping, pagination,
  field projection (`fields`) to keep results small, and the standard caps.
  Non-GET methods are refused — writes need a dedicated tool.

The index is generated from `docs/procore-api/procore-api-docs/openapi-raw`
by `npx tsx scripts/build-procore-api-index.ts` and committed as
`src/lib/mcp/procore-api/index.json`. Re-run it when the Procore docs are
refreshed.

## Financials (`tools/financials.ts`)

Read-only cost reporting, modelled on Fleek's monthly cost report pack (CR Word template, Annex A status report, budget export, top 20 overruns, movements, EOT register). Never add a tool that writes financial data to Procore.

- **Profit has two bases, and a % always shares its contract sum** (`cost-position.ts`): approved = revised budget − forecast final cost, ÷ revised budget; including pending = that plus pending client variations, ÷ (revised budget + pending variations). Procore's "Projected over/under" column is detected by arithmetic (`overUnderBasis`), not assumed; on Fleek's standard view it includes pending variations. Never divide the including-pending figure by the approved contract sum.
- **Client claims are counted per head contract** (`claimsPosition`): each contract's latest approved or submitted claim for a period ending on or before the report month, added across contracts (drafts and claims sent back to be revised never count; with nothing countable the figure is not known, not nil). A job can have contracts that only ever hold drafts (Blair St has two); the highest-numbered claim across contracts is meaningless. A claim for the month is often entered weeks later, so the result warns when the latest counted claim is for an earlier month.
- **Registers are read in full** (`cost-data.ts` `fetchAllRows`): pages until Procore's `Total` header is reached (a short page alone is not trusted, because an over-large `per_page` is silently cut down), and each section reports complete / partial / failed with rows kept against Procore's count. Display caps live in `cost-sections.ts`; totals are always over every record.
- **Tie-outs** (`identityTies`, `summaryTie`): the budget columns must add up across (revised budget, forecast final cost, over/under), per code and in total, and the codes must add up to Procore's own totals (`budget_views/{id}/summary_rows`, `group_by=biller`, live view only). `get_cost_report` returns them in `data_check`.
- **Cost report store** (`cost-capture.ts`, `cost-store.ts`, `src/lib/cost-report-store/`): `capture_cost_report` reads everything fresh (`cache: false`) and saves one report per project, month and version in Supabase (`cost_reports`, `cost_report_lines`, `cost_report_registers`; migration `20261231000001_cost_reports.sql`). It is a `defineWriteTool` with `target: "holdpoint"`: same preview → confirm → read-back → audit steps, but it only ever writes to Holdpoint. All or nothing (a failed save removes the report row), never overwrites (a new version each time), and every call checks the caller's `cost_reports` permission using the email Procore reports for the token. Verified 31 Dec 2026 on Blair St: 33 Procore requests, every register complete, 17 tie-outs pass, and the approved direct costs and approved commitments in the registers equal the budget's Direct Costs and Committed columns to the cent. Plan: `docs/COST-REPORT-STORE-DESIGN.md`.
- **Analysis, questions, comparison, final** (`cost-store-analysis.ts`; rules in `cost-report-store/analysis.ts`, `ca-comparison.ts`, `build.ts`). All four save tools are `defineWriteTool` with `target: "holdpoint"` and never call Procore. The preview does the whole check (and a trial build of the files for an analysis), so apply only saves what the preview showed, then reads it back: the analysis by a key-sorted compare (jsonb does not keep key order), a comparison by row count and sums. In a comparison our figure is resolved from the stored report by name (a key of `REPORT_FIGURES`, or `code:<cost code>:<column>`); only an `other:<what it is>` row may carry a typed figure of ours (a sum of several codes, a figure from one register record), and it is marked as not read from the store. Only a draft can be changed; `finalise_cost_report` is the one way to make a report final from Claude. The three tools that take a project and month give `state` (the report id), so they write to the version that was previewed or not at all. The rules for carried questions and for which final stands are in `cost-report-store/store-rules.ts`.

- **Current figures** come from the budget view's v2.0 `detail_rows` (live, or a snapshot by `source_snapshot_id` for `as_of`), turned back into the v1.0 row shape by `tools/budget-rows.ts` (CLAUDE.md, Procore API rule 10). Rows carry the view's columns as named keys ("Revised budget", "Estimated Cost at Completion", …); `figures()` maps names to roles by pattern, so renamed views still work. Forecast to complete = `budget_forecast.amount`.
- **Comparison** is another snapshot of the same view (`budget_view_snapshots`; approval status from the v2 project status snapshots). Projects keep several snapshots a month, so the tool always reports which one it used and lists the others.
- **The "why"** is the per-code forecast notes plus `manual_forecast_line_items`. Negative forecast lines are client recoveries not yet approved.
- **Other sections** (each fails on its own with a hint, never the whole report): prime contract + summary, client claims (`payment_applications` g702), prime change orders, change events (cost with no revenue), commitments (v2 extended), subcontractor invoices (`requisitions`), EOT / NOD correspondence.
- **Quirks:** `detail_rows` ignore `page` (fetch one page of 1000, de-duplicate). Snapshot `summary_rows` do not tie to the snapshot — always sum detail rows. Results use one pipe-delimited line per cost code to fit the 60k cap; if still too big the full table is dropped with instructions to re-call with `sections: []`.
- Verified 13 Dec 2026: `as_of: "October 2026 Rev 1", compare_to: "Sept 2026 Forecast"` on Bondi reproduces the October report to the cent (EAC $25,994,928.29, over/(under) –$1,609,235.91, movement –$1,758,806.44).
- **Checks and analysis** (`cost-checks.ts`, pure): forecast checks run on the figures already fetched (no extra calls) and are questions for the PM, not conclusions. Double count = forecast to complete ≥ max($5k, 20% of committed) on a line whose commitment is ≥ 95% of its budget. Cost to date $5,000 or more lower on a code than at the comparison is flagged (`cost_to_date_fell`): booked cost does not normally go down. Two checks are for the whole budget and carry no cost code (`budgetChangeChecks`): approved budget changes $5,000 or more lower than at the comparison (`budget_change_withdrawn`, naming the change put back to draft), and approved budget changes that do not net to nil (`budget_changes_not_nil`); a code whose move is its budget change coming or going is not flagged as moved without a note. The check wording says "last month" only when the snapshot compared with is named for last month, otherwise it names the snapshot. Creep counts over/(under) getting worse, not forecast final cost rising, so approved variations don't count. Run rate = job-to-date increase between the snapshot nearest 90 days ago (at least 28 days) and live; cost of delay takes the higher of that and the per-month / per-week forecast line rates (staff costs are posted in lumps). The portfolio skips month-on-month checks where the latest snapshot is more than 45 days old.

## Rate limits

Procore limits requests per user per hour, and every tool call spends the *user's* quota. Cross-project tools run with low concurrency (2–4) and batch large jobs (e.g. compare_project_templates does 25 templates per call). When adding a tool that fans out across projects, keep concurrency low and offer filters (project_ids, contains) so Claude can narrow the request. Catch `RateLimitError` in the per-project loop, stop starting new projects, and return what you have with `stopped_early` (see `search_documents`, `search_correspondence`, `get_cost_portfolio`).

## Adding a tool — checklist

1. Can `procore_get` already do it well? If yes, stop — or improve its docs.
2. Pick the domain module in `tools/`; create one if the domain is new and add
   it to `registry.ts`.
3. Confirm every endpoint shape in `docs/procore-api/` (never from memory).
4. Read tool → `defineReadTool`; anything that changes Procore →
   `defineWriteTool` with `preview` + `apply` + read-back.
5. Describe every input. Say in the description what the tool does *not* do.
6. Add/extend unit tests for any pure logic (`npm test`).
7. Test locally over MCP (`scripts/mcp-call.ts`), then from Claude.
8. Update the tool table in `CLAUDE.md`.

## Roadmap

| Phase | Tools |
|---|---|
| 1 — Foundation (done) | core layers, generic read layer, existing tools migrated |
| 2 — Workflows (done Dec 2026) | documents (search, folders, copy any document), people & directory, outstanding items / ball in court, ITP review status, template library + project-vs-company comparison |
| 2b — Financials (Dec 2026) | get_cost_report (+ checks), get_cost_code_detail, get_cost_trend, get_cost_portfolio (read-only) |
| 2c — Cost report store, stage 1 (Dec 2026) | complete register reads with completeness, profit on two bases, claims per head contract, tie-outs, capture_cost_report, get_cost_report_history |
| 2d — Cost report store, stage 2 (Dec 2026) | Cost Reports tab (grid, report, compare), /api/cost-reports routes, one file builder shared with the skill, files kept in the private bucket |
| 2e — Cost report store, stage 3 (Dec 2026) | saved analysis checked against the stored cost codes, questions carried month to month, CA comparison with our figure read from the store, marking final |
| 3 — Next | action plans from an outline, upload from Claude Code (local files / OneDrive-synced SharePoint), evidence register export, run_itp_review, company-template item editing |
