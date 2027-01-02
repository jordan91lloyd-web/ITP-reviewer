# CLAUDE.md — Holdpoint

## Name (read first)

Since 2 Jan 2027 the app is shown to people as **Signal** (Signal Building Consultants, the owner's own business): screens, PDFs, the Claude approval page, error messages and tool descriptions all say Signal. The logo and name lockup are in `src/components/SignalLogo.tsx`. Inside the code the old name stays and must not be renamed: the `holdpoint_session` cookie, the `holdpoint_*` tables, the `--hp-*` colour variables, `target: "holdpoint"` on write tools, the MCP server name and the connector people already added to Claude as "HoldPoint". This file and the docs still say Holdpoint: read it as Signal.

## What Holdpoint is (scope — read first)

As of Dec 2026 Holdpoint is deliberately **three things only**:

1. **ITP Reviewer** — QA managers log in with Procore, pick a project, and run Claude reviews of closed ITP inspections. Each review scores the evidence package 0–100 with a band, commercial confidence, evidence gaps, key issues and next actions. Results are stored in Supabase.
2. **Procore MCP server** (`/api/mcp`) — exposes Procore tools to Claude (Desktop / Code / web). There is no official Procore connector for Claude, so this is it. **This is the part we are actively building out.**
3. **Cost Reports** — monthly cost reports captured from Procore through the MCP (`capture_cost_report`) and kept in Supabase, with a **Cost Reports** tab: a grid of projects by month, the full report, any two months side by side, and the Excel and Word files to download. Jordy's own check on the CAs' reports, not a replacement for them. Plan and stages: `docs/COST-REPORT-STORE-DESIGN.md`.

Everything else (Company, Insights, Report, Queue, Hold Points, Action Plans, Inspections creator, Resourcing, Monitoring, Digest, Drawing Changes, Photo Classifier, Site Compliance, background bulk queue + crons) was **removed** in Dec 2026. The full previous app is preserved at git tag **`full-version-2026-12`** — restore from there rather than rebuilding from memory. New Procore capabilities should normally be added as **MCP tools**, not new app tabs.

---

## Saving work

`bash save.sh "message"` commits all changes (except `.claude/worktrees` and anything secret-looking) and pushes the **current branch**. Prefer normal git on a feature branch: commit only the files you changed, and only push or merge when the user asks.

Before committing, run `npm run check` (type-check + tests) and fix failures — a broken type-check fails the Vercel build.

---

## Commands

| Command | What it does |
|---------|--------------|
| `npm run dev` | Dev server on port 3010 (Procore login works locally — `PROCORE_REDIRECT_URI=http://localhost:3010`) |
| `npm run fresh` | Delete `.next` and restart dev (use when the dev server serves stale code) |
| `npx tsc --noEmit` | Type-check the whole project (run before every commit) |
| `npm run build` | Full production build — same as Vercel |
| `npx tsx scripts/test-endpoints.ts` | Probe live **production** Procore REST endpoints (read-only GETs) using the stored token — for checking endpoint shapes |

**Never run `npm run build` / `next build` while the dev server is running** — both use `.next/`, and the build corrupts the running dev server ("Cannot find module './NNNN.js'", unstyled pages). Stop the dev server first, or after building run `npm run fresh`.

**Local dev uses the live Procore, Supabase and Claude accounts.** Anything done locally is real (reviews are saved, Claude is billed). Keep tests small.

---

## The ITP review engine (scoring framework v2)

Files: `src/lib/prompt.ts` (framework + prompt), `src/lib/scoring-engine.ts` (points/total/band), `src/lib/claude.ts` (Claude call + validation), `src/lib/scoring.ts` (company guide), `src/lib/discipline-guides.ts`, `src/lib/image-prep.ts`, `src/lib/types.ts`.

- Used by `/api/procore/import` (Procore pipeline; `dry_run: true` reviews without saving) and `/api/review` (manual upload on `/`).
- **Run Reviews** / **Auto-update closed ITPs** run reviews one after another **from the browser** (no background queue). After each review, `/api/procore/generate-action-items` adds action items.
- **Claude judges, code calculates.** Claude reads the package and returns a STATE + reason per dimension (`dimension_assessment`). `scoring-engine.ts` converts states to points with the tier weights, totals and bands. Claude's own total (if any) is kept only as `model_reported_total`.
- **`SCORING_FRAMEWORK_V2` is always the core** of the prompt. The company Word guide (Supabase) and the discipline guide are supplementary context added after it; the framework wins on conflicts. The hardcoded v1 fallback text is no longer injected.
- Each review stores `scoring_framework` ("v2.0"), `model`, `dimension_assessment` and `score_cap_note` in `review_data`.
- Photos are auto-rotated and resized to 1600 px (JPEG q80) before sending — large phone photos are no longer skipped. Selection still takes the 10 smallest ORIGINALS first (document photos).
- Prompt caching: system prompt (framework + company guide) and discipline notes are cached blocks.
- Model `claude-sonnet-5-6` (moved from `claude-sonnet-4-6` on 2 Jan 2027), effort `medium` set explicitly, `MAX_TOKENS = 32000` (the model always thinks first and thinking counts toward the limit), streamed and gathered with `.finalMessage()`, `@anthropic-ai/sdk` 1.x (API version 2026-10-21: no temperature/top_p/top_k). `ITP_REVIEW_MODEL` and `ITP_REVIEW_EFFORT` in Vercel change either without a deploy (`ITP_REVIEW_MODEL=claude-sonnet-4-6` goes back to the old model, which runs with no thinking and 16000 tokens). Never turn thinking off or send a thinking budget: Sonnet 5.6 rejects both.
- An answer that is not valid JSON is asked for once more with the same files (`askOnce` in `claude.ts`) before the import route falls back to dropping the photos, which can lose evidence such as a photographed engineer email.
- **The guides people read** (How it works page, the Scoring Guide PDF at `/api/documents/scoring-guide`, the 15 discipline guide PDFs at `/api/admin/documents/discipline-guide?id=`, all `itp_reviews` view) come from `src/lib/scoring-guide.ts` and are drawn by `src/components/GuidePDF.tsx`. Its numbers are read from `scoring-engine.ts`; its words must follow `SCORING_FRAMEWORK_V2`, so change both in the same commit (`scoring-guide.test.ts` checks the version and the figures). The discipline guide text in `discipline-guides.ts` is both printed and given to Claude: keep its layout (`## `, `Applies to:`, `### `, `- `, ` → `), the engine's state names, and nothing that scores down a NEVER DEDUCT item; re-run a few calibration ITPs after changing it. The old Word guideline (v1.0, April 2026, in the `documents` bucket and `public/documents`) is no longer offered for download but is still given to reviews as background through `scoring.ts`.
- Calibration: `npx tsx scripts/calibrate-scoring.ts [--list | project:inspection …]` re-scores reviewed ITPs via dry_run and prints old vs new (results in `calibration/`, git-ignored). Each run costs real Claude usage.

### Framework v2 in brief

| Dimension | Tier 1 (Structural) | Tier 2 (Waterproofing) | Tier 3 (Standard) |
|-----------|--------|--------|--------|
| D1 Independent verification | 35 | 30 | 20 |
| D2 Technical testing | 25 | 30 | 10 |
| D3 ITP record | 25 | 25 | 45 |
| D4 Material traceability | 10 | 5 | 15 |
| D5 Photos / physical evidence | 5 | 10 | 10 |

- States → share of points: full 100%, minor_gap 85%, partial 60%, declared_only 50%, missing 0%, not_applicable / not_retrieved excluded.
- Bands: compliant 85–100 (defensible), minor_gaps 70–84, significant_gaps 50–69, critical_risk 0–49.
- **Critical-dimension cap:** Tier 1/2 capped at 84 if D1 or D2 is partial / declared_only / missing.
- **"Full" = core evidence present** (see the framework text). **NEVER DEDUCT:** mill/material certificates, subcontractor ITPs (absent/open/unsigned), internal QC audit checklists (QT_OQ forms), individual truck dockets / slump when results or dockets exist, cover measurements when an engineer inspected the reo, drawing revision refs, file format, counter-signatures, duplicates, N/A items.
- Commercial confidence (HIGH/MEDIUM/LOW) is a separate judgement and does not affect the score.

## Tech stack

- **Next.js 15** (App Router, TypeScript), **React 19**, Node.js runtime everywhere (never `runtime = "edge"` — mammoth/msgreader need Node)
- **Tailwind CSS 3** + **HP CSS custom properties** (`--hp-*` in `globals.css`) applied via inline `style={{}}`. Look (Jan 2027): deep petrol and petrol with one orange accent (`--hp-orange`, text on it `--hp-on-orange`, never white), Archivo font, square panels; Tailwind `gray` and `blue` are remapped to petrol tones in `tailwind.config.ts`. Red, amber and green are for status only. Follow `docs/STYLE-GUIDE.md` for any screen work
- **Anthropic SDK** (`@anthropic-ai/sdk` 1.x) + **sharp** (photo resizing)
- **Procore REST API** (OAuth 2.0)
- **Supabase** — database + Storage
- **mammoth** (`.docx` → text), **msgreader** (`.msg` → text), **jszip** (bulk PDF zip), **@react-pdf/renderer** (PDFs), **lucide-react** (icons)
- **mcp-handler** v2 + `@modelcontextprotocol/server` for the MCP server
- Live at https://itp-reviewer.vercel.app (Vercel; auto-deploys from `main`)

---

## Auth, identity and permissions (security-critical)

- **Sessions (persistent login).** The browser holds only `holdpoint_session`, a signed httpOnly cookie naming the Procore user (`src/lib/session.ts`, key derived from `SUPABASE_SERVICE_ROLE_KEY`, sliding 400 days). Procore tokens live **only** in Supabase `procore_tokens`: never put a Procore refresh token in a cookie again. Procore refresh tokens are single-use (any refresh attempt, even a failed one, kills the token), and when the cookie and the store each held a copy the web app and the Claude connector kept logging each other out. Each cookie carries a random session id `sid` and its signed-in time `authAt`, both kept across sliding re-issue. Website Disconnect revokes only that browser's `sid` (`holdpoint_revoked_sessions`) and keeps the stored Procore tokens, so Claude stays connected. Admin sign-out-everywhere: set `holdpoint_user_sessions.valid_after` by hand (see the migration). Revocation reads are cached 60 s; on a Supabase error the last-known answer is used, and a missing table means nothing is revoked (`src/lib/session-revocation.ts`).
- **Login policy is re-checked after sign-in** (`src/lib/access-policy.ts`): the email allowlist and Fleek company membership (cached 6 h) on every `requirePermission`/`requireAuth`, in `/api/auth/me` and `/api/permissions`, when a connector is approved (`/oauth/authorize`), on the code exchange, and on every connector token refresh (`userAccessCheck`: only a definite "denied" refuses, so a Procore outage never disconnects Claude. A user with no `procore_tokens` row at all counts as denied: delete the row to cut someone's connector off. The check is capped at 3 s so a slow Procore never stalls Claude's refresh, and the in-flight `getValidToken` is handed to `after()` so a single-use Procore refresh always finishes and saves after the response is sent. The token endpoint answers 503, never `invalid_grant`, when Supabase errors, because `invalid_grant` makes Claude drop the connector). Removing someone from `ALLOWED_EMAILS` or the Procore company ends their web and connector access.
- `resolveAccessToken()` (`src/lib/resolve-token.ts`) returns the caller's own token: session → `getValidToken(company, user)`; else a raw `procore_access_token` cookie (legacy browsers and internal scripts). **Never add a fallback to a stored/pinned user's token** for requests without their own session — that previously let anonymous requests act as an admin.
- Caller identity comes only from Procore `/me` for that token, via `verifiedEmailForToken()` (`src/lib/verified-identity.ts`, cached per token hash). **Never trust the `holdpoint_user_email` cookie or any client-supplied identity.**
- Every API route must gate access with `requirePermission` (`src/lib/route-auth.ts`):

  ```ts
  const auth = await requirePermission(request, "itp_reviews", "view");
  if (auth.error) return auth.error;
  // auth.token, auth.email are available
  ```

  Modules (`src/lib/permissions.ts`): `itp_reviews`, `admin`, `audit`, `cost_reports`. Levels `none < view < edit < admin`. **There is no per-user permission screen** (the Permissions tab, templates, bulk screen and directory sync were removed in Jan 2027). The rule is one pure function, `levelFor`: the owner (`saas_users.is_super_admin`) has admin on everything; everyone else who passes the login policy has what `EVERYONE` says (ITP Reviews, edit) and nothing else. Cost Reports, the audit log and admin are the owner's only, because Cost Reports reads Holdpoint's own tables and Procore's permissions do not guard it. To open a module to everyone, add it to `EVERYONE`. `saas_permissions` and the template tables are left in Supabase, unused.
- Server-side fetches of URLs from requests or Procore data: use `isSafeFetchUrl()` and only attach the Procore token when `shouldSendProcoreAuth()` is true (`src/lib/safe-url.ts`). Never substring-match hostnames.
- **A company id sent by the browser is never trusted.** Holdpoint serves one company: a route that takes `company_id` calls `wrongCompany()` (`src/lib/own-company.ts`) and refuses anything but `FLEEK_COMPANY_ID`. A change to a review (override, reset) also calls `projectRefusal()`: the caller must be able to see the review's project in Procore (403 if not, 503 if Procore cannot say).
- **Disconnect Claude for one user:** `POST /api/permissions/connector { email }` (owner only; no screen). It deletes that user's connector tokens and unused approval codes only; they can connect again while they still have access.
- The scoring guide sits in the private `documents` bucket and is only served by `/api/documents/download` after the permission check. No bucket is public: never use `getPublicUrl`.
- Never log `Authorization`, cookies or tokens.

---

## Supabase

All tables have RLS enabled. **Every server-side route uses `SUPABASE_SERVICE_ROLE_KEY`**, not the anon key (the anon key silently returns empty results).

```ts
const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);
```

- PostgREST returns at most 1000 rows per request with no error — page with `.range()` for company-wide queries, and always check `error`.
- Schema changes: add a new timestamped `.sql` in `supabase/migrations/` (never edit an existing one) and tell the user to run it in the Supabase SQL Editor. Many tables (e.g. `procore_tokens`, `saas_*`, `mcp_oauth_*`) were created by hand and have no migration.
- Removed features left their tables behind (e.g. `holdpoint_registers`, `resourcing_snapshots`, `bulk_queue_jobs`). They are unused; don't drop them without asking.

---

## Environment variables

```
ANTHROPIC_API_KEY, PROCORE_ENV=production, PROCORE_CLIENT_ID, PROCORE_CLIENT_SECRET,
PROCORE_REDIRECT_URI, FLEEK_COMPANY_ID=598134325535477, ALLOWED_EMAIL_DOMAINS, ALLOWED_EMAILS,
NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY,
MCP_BEARER_TOKEN, MCP_SERVER_URL, MCP_OAUTH_CLIENT_ID, MCP_PROCORE_USER_ID
```

Never commit secrets and never edit `.env.local` — tell the user what to add.

---

## MCP Server

`/api/mcp` exposes Procore tools to Claude. Built on `mcp-handler` v2.

**Read `docs/MCP-ARCHITECTURE.md` before adding or changing any MCP tool.** Procore GETs are cached per user (`core/procore-cache.ts`) and the client tracks Procore's rate-limit headers; see the architecture doc. It defines the layers (`src/lib/mcp/core/*`), the tool contract (`defineReadTool` / `defineWriteTool`), the preview → confirm → verify → audit write framework, and the checklist for new tools. Tools live in `src/lib/mcp/tools/<domain>.ts` and are listed in `src/lib/mcp/registry.ts`.

Testing: `npm test` (Vitest) and `npx tsx scripts/mcp-call.ts list | <tool> '<json>'` against the local dev server (uses `MCP_BEARER_TOKEN` from `.env.local`; set `MCP_URL` to target production).

### Auth paths
1. **Static bearer token** — `MCP_BEARER_TOKEN`. Used by Claude Code and curl. Acts as `MCP_PROCORE_USER_ID`.
2. **OAuth-issued bearer token** — SHA-256 hash lookup in `mcp_oauth_tokens`. Used by Claude.ai/Desktop. Acts as the `procore_user_id` bound to the token (always derived from the approving user's session — never from form input).
3. **No valid token** → 401 with RFC 9728 metadata pointer.

The handler is built per request (not module scope) because identity differs per request. MCP tools get Procore tokens via `getValidToken(companyId, userId)` from `token-store.ts`.

### OAuth endpoints
| Route | Method | Purpose |
|-------|--------|---------|
| `/.well-known/oauth-protected-resource[/api/mcp]` | GET | RFC 9728 Protected Resource Metadata |
| `/.well-known/oauth-authorization-server` | GET | RFC 8414 Authorization Server Metadata |
| `/oauth/authorize` | GET/POST | Authorization + approve (303 redirect, not 307) |
| `/oauth/token` | POST | Token exchange / refresh |

Gotchas: `docs/MCP-OAUTH-GOTCHAS.md`.

### Tools

| Tool | Kind | Purpose |
|------|------|---------|
| `ping`, `whoami` | read | Health check; who the session acts as in Procore, and Procore request limit left |
| `search_procore_api`, `describe_procore_endpoint`, `procore_get` | read | Generic layer: find, describe and call **any documented GET** endpoint (~3,200 operations indexed from `docs/procore-api`) |
| `list_projects`, `list_locations`, `list_templates` | read | Projects; location tree; project inspection templates |
| `list_inspections`, `get_inspection_detail` | read | Inspection summaries; sections/items/answers (attachment **counts only**) |
| `list_company_templates`, `get_template_detail`, `compare_project_templates` | read | Company template library; template sections/items; project vs company master diff (via `synced_to`) |
| `get_project_team`, `search_people`, `directory_health` | read | Project roles + contacts; directory lookup; duplicate/placeholder/stale-role checks |
| `get_outstanding_items` | read | Open/overdue RFIs, submittals, observations, correspondence with ball in court and "person left the project" flags |
| `get_itp_review_status`, `get_itp_review` | read | Closed ITPs vs Holdpoint reviews (reviewed / changed / not reviewed, scores, how many scored on an older framework); one review's detail (Supabase `review_records`) incl. dimension states, whether the ITP changed in Procore since, and whether a re-review is due |
| `get_cost_report` | read | Month-end cost report for one project: headline (contract sum, variations, cost at completion, profit/(loss), margin, movement vs a monthly budget snapshot), every cost code vs last month, top overruns/movements with forecast line items + notes, unapproved recoveries in forecast, client claims & cash position, variations, change events, commitments, sub invoices, EOTs/NODs, flags. `as_of` reproduces a past month `code_columns: "full"` adds every budget column to the cent (for the skill's Excel workbook) |
| `get_cost_code_detail` | read | One budget code: figures vs snapshot, forecast notes + every forecast line, direct cost lines, change-event lines. `as_of` shows it as at a past snapshot |
| `get_cost_trend` | read | One project over its snapshots: over/(under) and margin trend, codes that keep getting worse, actual monthly spend on time-related codes vs forecast to complete (completion date from notes or `completion_date`), cost of one month's delay |
| `get_cost_portfolio` | read | Every live job on one line: result, margin, movement since latest snapshot, held budget and position without it, forecast checks. ~6 calls per project |
| `capture_cost_report` | SAVE (Holdpoint only) | Reads everything Procore holds for one project's cost report (every cost code and column, every forecast line and note, every record of each register, program dates) fresh, and saves it in Supabase as a new draft version for the month. Records whether every register was read in full and whether the figures tie to Procore's own totals. `dry_run` reads and checks without saving. Never changes Procore |
| `get_cost_report_history` | read | The stored reports: month on month for a project (or all), one stored report in full, or one of its registers. Reads Supabase, not Procore |
| `save_cost_report_analysis` | SAVE (Holdpoint only) | The written half of a stored draft report: cost code groups by cause, a reason per code, section answers, PM questions, Annex settings. Checked against the stored cost codes (every code in one group, reasons for the 20 biggest overruns and every move of $1,000 or more), then the Excel and Word files are built and the questions recorded. Can record answers to earlier questions in the same call |
| `answer_cost_report_questions` | SAVE (Holdpoint only) | Record answers to a project's carried questions (answered / closed / dropped / reopened). They show on the next To confirm sheet |
| `save_cost_report_comparison` | SAVE (Holdpoint only) | Ours against the CA's report, figure by figure. Our figure is always read from the stored report, never typed in; each difference needs a cause (timing, basis, CA error, our error, missing in Procore, unresolved) and the evidence |
| `finalise_cost_report` | SAVE (Holdpoint only) | Mark a stored draft final. Final reports are never changed; an earlier final for the month becomes superseded. An incomplete capture needs a reason |
| `get_cost_report_review` | read | One stored report's analysis with group totals, the project's carried questions and answers, the CA comparison, and whether it is final |
| `get_program_dates` | read | Contract PC, revised PC (approved variation days), forecast PC and delay, with every source side by side: project dates, head contract, variation schedule impact, Procore Schedule (if imported), forecast notes, EOT/NOD register. `get_cost_trend` uses it for the completion date |

`get_cost_report` also returns `checks`: forecast checks (double counts, spend above forecast final cost, pending changes dropped, unbudgeted cost, cost to date falling, negative forecasts, held budget released, approved budget changes withdrawn or not netting to nil…), held budget and money to chase. The pure logic is in `tools/cost-checks.ts` (unit-tested); the two extra tools are in `tools/cost-analysis.ts`.
| `search_documents`, `search_correspondence`, `list_document_folders` | read | Project/company Documents search; correspondence (NCR, Audit…) with attachments; browse folders |
| `get_site_photos` | read | Shows Claude the actual pictures from a project's Photos tool for one Sydney day: up to 8, spread across albums and times, shrunk to 1200 px; album counts; skips private photos |
| `create_inspections`, `set_inspection_descriptions` | WRITE | Inspections from a project template (max 25); set descriptions (warns on closed) |
| `create_document_folders` | WRITE | Idempotent folder paths in company or project Documents (max 30 new) |
| `copy_documents` | WRITE | Copy any document (project/company file, correspondence or any record attachment) into company or project Documents (max 15 files / 150 MB), skip-if-exists, read-back |

Financials are **read-only against Procore** by design — never add a tool that writes financial data to Procore. `capture_cost_report` saves to Holdpoint's own tables only (`defineWriteTool` with `target: "holdpoint"`), gated by the `cost_reports` permission module (`src/lib/cost-report-store/access.ts`). Profit is always given on two bases, each with its own contract sum: approved figures only, and including pending client variations (`tools/cost-position.ts`); Procore's projected over/(under) usually counts pending variations. Client claims are counted per head contract (latest approved or submitted claim up to `report_month`; drafts and claims sent back never count), never the highest-numbered claim across contracts. A figure that rests on a register not read in full is null (not known), never nil. A capture is compared with the snapshot named for the month before, and is saved whole or not at all (`saving` → `draft` after a summed read-back). Registers are read through `tools/cost-data.ts`, which reads to Procore's `Total` count and reports completeness. Plan and stages: `docs/COST-REPORT-STORE-DESIGN.md`. Budget rows: see Procore API rule 10. Snapshot `summary_rows` do not tie to the snapshot, so sum detail rows (see `tools/financials.ts`). The old v1.0 `detail_rows` calls (fallback only) ignore `page`: one page with `per_page=1000`, de-duplicated.

**Cost Reports tab** (`components/CostReportsTab.tsx` and `components/cost-reports/`, routes under `/api/cost-reports`, all gated by `requirePermission(request, "cost_reports", …)`). It reads Holdpoint's tables only, never Procore (one exception: the Month end capture route, below). The Excel and Word files are laid out by one builder, `skills/fleek-cost-report/scripts/build-pack.mjs` (bytes in, bytes out), used by both the skill's command line (`build-report.mjs`) and Holdpoint (`cost-report-store/pack.ts`, fed by `report-json.ts`): change the layout there, once. Built files go to the private `cost-reports` bucket with a row in `cost_report_files`; a download is always streamed by `/api/cost-reports/files/{id}` after the permission check, never a public or signed link. `npx tsx scripts/build-cost-report-pack.ts <project_id> <YYYY-MM>` builds a stored report's files locally without saving. The report page also shows the saved analysis, the questions carried forward (answered in the tab or by `answer_cost_report_questions`), ours against the CA's report, and a Mark final control. One build path serves the tab, the tools and the local script: `cost-report-store/build.ts` (`buildStoredReport` → `buildSaveAndRecord`), which passes earlier answers to the builder and records the To confirm items worth carrying (`pm:`, `check:`, `chase:`, `text:` ids) in `cost_report_items`. The analysis rules are in `cost-report-store/analysis.ts`, the comparison rules in `cost-report-store/ca-comparison.ts`, and the rules for carried questions (an answered one opens again when its figure changes) and for which version stays final in `cost-report-store/store-rules.ts` (all pure, unit-tested); the tools are in `tools/cost-store-analysis.ts`. Only a draft can be changed (`draftReport` in `store.ts`). A report opens on its **Summary** (the month on one page: result, why it moved, biggest overruns, what is uncertain, cash, program, to sort out, differences from the CA); **Annex A (CA layout)** shows the status report line for line as the CAs submit it, this month beside last; **Full detail** is everything else, unchanged. Both short views and their two one-page PDFs (`/api/cost-reports/{id}/summary`, `?format=annex-pdf|summary-pdf`, drawn by `components/cost-reports/SummaryPDF.tsx`) come from one pure definition, `cost-report-store/summary.ts` (`buildSummary`, unit-tested): change a figure there, once. Its Annex A lines and formulas must stay in step with `annexSheet` in `build-pack.mjs`. `npx tsx scripts/build-cost-summary-pdf.ts <project_id> <YYYY-MM>` writes both PDFs locally. The report page also has a **Trend** view (the job over its stored months, and codes that keep getting worse). `trendOf` in `portfolio.ts` also raises two forecast flags there: the same profit to the dollar at three or more points while $50,000 or more of codes got worse and others got better (`held_profit`), and savings of $25,000 or more that were later given back (`savings_not_held`).

**Month-end readiness** (`cost-report-store/readiness.ts`, pure, unit-tested): from one capture, whether the month looks reconciled in Procore (client claim submitted, subcontractor invoices and direct costs approved, the month's snapshot taken, a last-month comparison, the forecast touched, no budget change pulled back) and who can fix each item. It never blocks a report. The same function serves the Summary, the summary PDF, `capture_cost_report`'s result (`month_end_readiness`, dry run included) and the Month end page. `pendingCash` there gives what is still to land on cash (draft claims after the one counted, invoices not yet approved); "cash if both go through" is labelled an estimate.

**Pages across jobs** (tab switch on the grid; logic in `cost-report-store/portfolio.ts`, pure, unit-tested): **All jobs by month** (`/api/cost-reports/monthly`: client claims, approved subcontractor invoices and direct costs by month, read from each job's newest capture, whose registers hold the job's whole history; a claim left in draft before a later approved claim is counted only when the contract's claims add up to that claim's total to date, and a head contract with no countable claim is left out); **Against the CAs** (`/api/cost-reports/scorecard`: matches and causes for every month compared); **Month end** (`POST /api/cost-reports/capture`, `cost_reports` edit: the same `collectCostReport` + `saveCapture` as the tool, one job after another from the browser, `dry_run` to check without saving). The capture route is the **only** Cost Reports route that reads Procore: with the caller's own token, read only. The written analysis still comes through Claude. The monthly table prints as one landscape page per measure (`/api/cost-reports/monthly?format=pdf&metric=…&months=…`, `components/cost-reports/MonthlyPDF.tsx`). Readiness does not raise today's unapproved invoices or draft direct costs against a month read more than 45 days after it closed (a backfilled month): they are shown as a note.

**Reading the CA's Excel file** (`cost-report-store/ca-pack.ts`; `caPackFromGrid` is pure and unit-tested, exceljs is used only to turn the workbook into a grid): finds the headline figures of Fleek's "Monthly Project Status Report" template by their labels (rows move between jobs), each with the cell and any formula it came from. `POST /api/cost-reports/{id}/ca-pack` (`cost_reports` edit, multipart `file`, `save=1` to save) sets them beside the stored report through `buildComparison`. It never guesses a cause (a difference is saved as unresolved) and never changes or drops a row already saved (`mergeWithSaved`): only figures not yet compared are added. The file is read in memory and not kept. `npx tsx scripts/read-ca-pack.ts <file.xlsx> [<project_id> <YYYY-MM>]` prints what it finds. The CAs' packs are kept in SharePoint, one per job per month.

Regenerate the API index after refreshing Procore docs: `npm run build:procore-index`.

The dashboard's **Claude Tools** tab (`components/ClaudeToolsTab.tsx`, fed by `/api/mcp-tools` → `lib/mcp/catalog.ts`) lists every tool straight from the registry, grouped by `TOOL_GROUPS` in `registry.ts`, with a "Connect Claude" box. When you add a tool module, put it in a group there. The tab is visible to anyone with `itp_reviews` view.

### MCP rules
1. **Tools never throw** — the `define-tool` wrapper converts errors to `{ isError: true }` with actionable hints. Don't bypass it.
2. **Every Procore call goes through `ctx.procore()`** (`core/procore-client.ts`) — never raw `fetch`.
3. **Writes only via `defineWriteTool`** (preview → confirm_token → apply → read-back → audit). No generic write tool. A confirm token is single use: its hash is written to `mcp_used_confirm_tokens` before the write (`core/used-tokens.ts`), so a repeated apply call writes nothing.
4. **Cap every list result.** Default 50, hard max 200. Inspection detail caps items at 300.
5. **Never return attachment or photo URLs.** `toolOk()` strips them; don't work around it. To show a picture, return its shrunken bytes with `ResultWithImages` (`core/result.ts`).

---

## Procore API rules

1. **Always use `view=extended`** on `/rest/v1.0/checklist/lists/{id}` (`getInspectionDetail`). Without it: scores of 18/100. Procore has marked this path deprecated since 2022 (no removal date) and names `/rest/v1.0/projects/{project_id}/checklist/lists/{id}` as the replacement. **Do not switch to it**: tested 2 Jan 2027, it returns the header only, with no sections or items, with or without `view=extended`. A move off the old path needs sections and items read separately and a review that scores the same before and after.
2. **Send `company_id` as both a query param AND the `Procore-Company-Id` header** on project/inspection endpoints. (Several helpers in `procore.ts` currently send only the header — fix when touching them.)
3. **Never send `Authorization` to S3 presigned URLs** (S3 returns 400). Use `shouldSendProcoreAuth()`.
4. `procoreGet` retries 429/502/503/504 with backoff; `procoreGetAllPages` pages until a short page (logs if it hits its cap).
5. **Confirm endpoint shapes against developers.procore.com** (or `docs/procore-api/`) — never recall them from memory.
6. `getValidToken` in `token-store.ts` must not be modified casually — the web app and MCP tools both depend on it. It is the only place that refreshes Procore tokens: single-flight per user, re-reads the row if another instance won the refresh race, retries the save of a refreshed pair (and keeps it in memory if Supabase still refuses), and keeps a 60 s in-memory cache. Never refresh a Procore token anywhere else.
7. Procore rotates refresh tokens: a refresh must be saved with `upsertToken` (awaited) or the user has to log in again.
8. The Claude connector's own OAuth tokens (`/oauth/token`): access 1 h, refresh 90 days sliding; a rotated refresh token (`rotated_at`) is honoured ONCE more within 60 s so a retried refresh doesn't disconnect Claude, then deleted.
9. **Check Procore's changes when the monthly "API Changelog" email arrives**: `node scripts/procore-api-check.mjs --refresh` downloads Procore's current specification into `docs/procore-api`, says what was added, removed or newly deprecated, and lists every deprecated endpoint Holdpoint's own code calls with its removal date. Then `npm run build:procore-index`. Never swap an endpoint for its named replacement on the strength of the notice: fetch the same record both ways and compare first (rule 1 and rule 10 are why).
10. **Budget rows are read from Procore's v2.0 endpoints** (moved 2 Jan 2027; Procore removes the v1.0 `detail_rows` and `summary_rows` calls on 30 Sep 2027). `fetchBudgetRows` and `fetchBudgetSummary` in `tools/financials.ts` take `{ projectId, viewId, snapshotId? }` and read `/rest/v2.0/companies/{company_id}/projects/{project_id}/budget_views/{id}/detail_rows` (a snapshot by `source_snapshot_id`, 100 rows a page, checked against Procore's `Total`) and `summary_rows`. `tools/budget-rows.ts` (pure, unit-tested) turns the v2.0 shape back into the v1.0 row shape the rest of the cost tools read: values sit under `column_<id>` as `{ reference }`; names come from the view's own column list for the live budget (`/rest/v1.0/budget_views/{id}/budget_detail_columns`, not deprecated) and from the v2.0 Budget View for a snapshot, where a trailing view number ("Pending VARs 2") is dropped; the cost code id is the `wbs_code` segment item of the project's `cost_code` segment. Proven side by side on six jobs and 41 budgets (live and snapshots, 3,777 rows) to the cent. If v2.0 fails for a reason other than access or the request limit, the v1.0 call is tried while it still exists; `PROCORE_BUDGET_API=v1` in Vercel forces v1.0 without a deploy. Remove both fallbacks after 30 Sep 2027.

---

## ITP engine rules that must never be broken

1. **Never change weights, state values or the cap** without updating `scoring-engine.ts` and `SCORING_FRAMEWORK_V2` together, bumping `SCORING_FRAMEWORK_VERSION`, and re-running the calibration script.
2. **`MAX_TOKENS` ≥ 16000** in `claude.ts` for the written review (was truncating at 4096), plus room for thinking on a thinking model (32000 in total).
3. **Output length limits in the prompt are mandatory.** Exceeding them causes truncation.
4. **Never apply `Missing` when partial evidence exists.** Use `Partial`. Missing = 0 points.
5. **N/A is excluded from the denominator.** High N/A counts are correct for small-scope ITPs.
6. **`commercial_confidence` is independent of `total_score`.**
7. **All evidence formats are equivalent** when content is clear. Never penalise format.
8. **PDFs are passed natively to Claude**, not parsed to text. `.msg`/`.docx` are converted to text; `.doc` is rejected.
9. **Procore evidence order:** PDFs first, then max 10 images (smallest originals first, resized via `image-prep.ts`), then `.msg`/`.docx` text. Total budget 20 MB.
10. **No assistant prefill** — Sonnet 4.6 and newer reject it. Shape JSON with the prompt (or structured outputs after the SDK upgrade).
11. **Review history lives in Supabase** (`review_records`), never the filesystem. Vercel has no writable filesystem.
12. **Manual import UI** lists inspections with `status === "closed"` AND `name.startsWith("itp")`; the dashboard endpoint shows all statuses.

### Code patterns
- `sections` state in `ReviewResults` is the single source of truth for collapse state.
- `logAuditEvent()` and `scoring.ts` never throw (fire-and-forget / silent fallback).
- HP CSS custom properties via inline `style={{}}`, not Tailwind arbitrary values.
- Windows environment: Git Bash — prefix `MSYS_NO_PATHCONV=1` on commands with a leading `/` argument. Screenshots: `MSYS_NO_PATHCONV=1 npx tsx scripts/screenshot.ts /path`.

---

## Reference docs — read when the topic comes up

| Doc | Read when... |
|-----|-------------|
| `docs/STYLE-GUIDE.md` | Adding or changing anything on screen: colours, type, buttons, corners, wording |
| `docs/MCP-OAUTH-GOTCHAS.md` | Debugging MCP auth, OAuth flow, token issues, connector problems |
| `docs/PROCORE-BULK-ITP-API.md` | Bulk ITP creation, tracker linking, test records, assigning parties (useful for new MCP tools) |
| `docs/BULK-ITP-BUILDER-DESIGN.md` | Planning a bulk ITP run on any project |
| `docs/PROCORE-EDITOR-AUTOMATION.md` | Editing Procore checklist templates via the Procore UI |
| `docs/BONDI-RUN-NOTES.md` | Bondi Rd project (598134326053879) history, template IDs, apartment groupings |
| `docs/procore-api/` | Vendored Procore REST API reference |
