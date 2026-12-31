-- ─── Cost report store ───────────────────────────────────────────────────────
-- Monthly cost reports captured from Procore by the Claude connector
-- (capture_cost_report), kept project by project and month by month so they can
-- be read back, compared and downloaded. See docs/COST-REPORT-STORE-DESIGN.md.
--
-- Holdpoint's own data only: nothing here is written back to Procore.
-- Safe to run more than once. Until it is run, capture_cost_report and
-- get_cost_report_history say the tables are missing; every other tool works.

-- cost_reports: one row per captured report. A project and month can have
-- several versions; a final version is never changed, a new version is added.
create table if not exists cost_reports (
  id                   uuid primary key default gen_random_uuid(),
  company_id           text not null,
  project_id           bigint not null,
  project_name         text,
  project_number       text,
  report_month         text not null check (report_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  version              integer not null check (version >= 1),
  -- 'saving' = being written: hidden from every read until its rows are saved
  -- and checked, then it becomes a draft.
  status               text not null default 'draft' check (status in ('saving', 'draft', 'final', 'superseded')),
  -- Where the budget figures came from: the live budget, or a budget snapshot.
  source               text not null check (source in ('live', 'snapshot')),
  budget_view_id       bigint,
  budget_view_name     text,
  as_of_snapshot_id    bigint,
  as_of_snapshot_name  text,
  compare_snapshot_id  bigint,
  compare_snapshot_name text,
  captured_at          timestamptz not null default now(),
  captured_by          text,
  captured_by_procore_user_id text,
  capture_schema       integer not null,
  skill_version        text,
  -- True only when every register was read to its last row and every tie-out passed.
  complete             boolean not null default false,
  -- Headline figures as numbers, for listing and month-on-month queries. Ex GST.
  revised_budget          numeric(16,2),
  pending_variations      numeric(16,2),
  forecast_final_cost     numeric(16,2),
  job_to_date             numeric(16,2),
  profit_approved         numeric(16,2),
  margin_approved_pct     numeric,
  profit_incl_pending     numeric(16,2),
  margin_incl_pending_pct numeric,
  claimed_to_date         numeric(16,2),
  retention_held          numeric(16,2),
  cash_position           numeric(16,2),
  -- The rest of the capture.
  headline             jsonb not null default '{}'::jsonb,
  totals               jsonb not null default '{}'::jsonb,
  derived              jsonb not null default '{}'::jsonb,
  program              jsonb,
  completeness         jsonb not null default '{}'::jsonb,
  -- Written later by the analysis step (the commentary and answers).
  analysis             jsonb,
  finalised_at         timestamptz,
  finalised_by         text,
  notes                text,
  unique (company_id, project_id, report_month, version)
);
create index if not exists cost_reports_project_month_idx on cost_reports (company_id, project_id, report_month desc, version desc);

-- cost_report_lines: one row per budget (cost) code in a report.
create table if not exists cost_report_lines (
  id                      bigint generated always as identity primary key,
  report_id               uuid not null references cost_reports (id) on delete cascade,
  seq                     integer not null,
  code                    text not null,
  description             text,
  budget_line_item_id     bigint,
  budgeted                boolean,
  -- 'removed' = in the comparison snapshot but gone from the budget at capture
  -- (figures are zero); 'new' = not in the comparison (previous figures are zero).
  line_status             text not null default 'current' check (line_status in ('current', 'new', 'removed')),
  original_budget         numeric(16,2),
  approved_budget_changes numeric(16,2),
  approved_variations     numeric(16,2),
  revised_budget          numeric(16,2),
  pending_variations      numeric(16,2),
  pending_cost_changes    numeric(16,2),
  committed               numeric(16,2),
  direct_costs            numeric(16,2),
  job_to_date             numeric(16,2),
  forecast_to_complete    numeric(16,2),
  forecast_final_cost     numeric(16,2),
  over_under              numeric(16,2),
  prev_revised_budget       numeric(16,2),
  prev_job_to_date          numeric(16,2),
  prev_forecast_to_complete numeric(16,2),
  prev_forecast_final_cost  numeric(16,2),
  prev_over_under           numeric(16,2),
  -- Every column of the budget view by its Procore name, to the cent.
  columns                 jsonb not null default '{}'::jsonb,
  previous_columns        jsonb,
  forecast_notes          text,
  forecast_lines          jsonb not null default '[]'::jsonb,
  detail                  jsonb not null default '{}'::jsonb
);
create index if not exists cost_report_lines_report_idx on cost_report_lines (report_id, seq);
create index if not exists cost_report_lines_code_idx on cost_report_lines (code);

-- cost_report_registers: every record of each register as it stood at capture
-- (client claims, variations, change events, commitments, subcontractor
-- invoices, EOTs, direct costs, cashflow...). One row per record.
create table if not exists cost_report_registers (
  id         bigint generated always as identity primary key,
  report_id  uuid not null references cost_reports (id) on delete cascade,
  register   text not null,
  seq        integer not null,
  item_key   text,
  data       jsonb not null
);
create index if not exists cost_report_registers_report_idx on cost_report_registers (report_id, register, seq);

-- cost_report_items: things to confirm or sort out, carried month to month.
-- `ref` stays the same from one month's report to the next for the same item.
create table if not exists cost_report_items (
  id          uuid primary key default gen_random_uuid(),
  company_id  text not null,
  project_id  bigint not null,
  report_id   uuid references cost_reports (id) on delete set null,
  ref         text not null,
  kind        text not null default 'to_confirm',
  code        text,
  question    text not null,
  amount      numeric(16,2),
  status      text not null default 'open' check (status in ('open', 'answered', 'closed', 'dropped')),
  answer      text,
  answered_by text,
  first_month text,
  last_month  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, project_id, ref)
);

-- cost_report_comparisons: our figure beside the contract administrator's for
-- the same month, with the cause of any difference.
create table if not exists cost_report_comparisons (
  id          uuid primary key default gen_random_uuid(),
  report_id   uuid not null references cost_reports (id) on delete cascade,
  seq         integer not null default 0,
  figure      text not null,
  ours        numeric(16,2),
  theirs      numeric(16,2),
  difference  numeric(16,2),
  cause       text not null default 'unresolved'
              check (cause in ('match', 'timing', 'basis', 'ca_error', 'our_error', 'missing_in_procore', 'unresolved')),
  explanation text,
  source_file text,
  created_at  timestamptz not null default now(),
  created_by  text
);
create index if not exists cost_report_comparisons_report_idx on cost_report_comparisons (report_id, seq);

-- cost_report_files: the files built for a report (Excel workbook, Word
-- report...). The bytes live in the private 'cost-reports' storage bucket.
create table if not exists cost_report_files (
  id           uuid primary key default gen_random_uuid(),
  report_id    uuid not null references cost_reports (id) on delete cascade,
  kind         text not null,
  file_name    text not null,
  storage_path text not null,
  mime_type    text,
  size_bytes   bigint,
  sha256       text,
  created_at   timestamptz not null default now(),
  created_by   text
);
create index if not exists cost_report_files_report_idx on cost_report_files (report_id);

-- Row level security: server routes and tools use the service role key only.
do $$
declare t text;
begin
  foreach t in array array['cost_reports', 'cost_report_lines', 'cost_report_registers', 'cost_report_items', 'cost_report_comparisons', 'cost_report_files']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "Service role full access" on %I', t);
    execute format('create policy "Service role full access" on %I for all to service_role using (true) with check (true)', t);
  end loop;
end $$;

-- Private bucket for the report files. No public or signed-in policies: only
-- the service role (server routes, after a permission check) can read or write.
insert into storage.buckets (id, name, public, file_size_limit)
values ('cost-reports', 'cost-reports', false, 52428800)
on conflict (id) do nothing;
