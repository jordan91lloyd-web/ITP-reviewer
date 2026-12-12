-- ── score_overrides + review_records.review_data ─────────────────────────────
-- This file previously contained only the text "npx tsc --noEmit" (a pasted
-- command, not SQL), which would make `supabase db push` fail here and block
-- every later migration. Rebuilt on 2026-12-12 from how the code uses these
-- objects (src/app/api/dashboard/override/route.ts, dashboard/inspections,
-- cron/weekly-insights, lib/history.ts).
--
-- Fully idempotent: on the live database (where these already exist) it is a
-- no-op; on a fresh database it creates what the app expects.

-- Full ReviewResult JSON for the dashboard side panel
alter table public.review_records
  add column if not exists review_data jsonb;

-- Admin score overrides — append-only; latest row per review wins
create table if not exists public.score_overrides (
  id               uuid        primary key default gen_random_uuid(),
  review_record_id uuid        not null references public.review_records(id) on delete cascade,
  company_id       text,
  original_score   integer,
  override_score   integer     not null,
  note             text,
  created_by       text,
  created_at       timestamptz not null default now()
);

create index if not exists score_overrides_review_record_idx
  on public.score_overrides (review_record_id, created_at desc);

-- All tables have RLS on; server routes use the service-role key.
alter table public.score_overrides enable row level security;
