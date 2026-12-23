-- ─── Session revocation + connector refresh reuse detection ─────────────────
-- Persistent login (Dec 2026): browsers hold a long-lived signed session
-- cookie (src/lib/session.ts). These let the server revoke them. Safe to run
-- more than once. Until it is run, the app works but sessions can't be
-- revoked and connector refresh tokens use plain grace rotation.

-- mcp_oauth_tokens.rotated_at: when this pair's refresh token was exchanged
-- for a new pair. A rotated refresh token is honoured once more within its
-- 60 s grace period (a retried refresh whose response was lost); a second
-- reuse is refused. See src/app/oauth/token/route.ts.
alter table mcp_oauth_tokens add column if not exists rotated_at timestamptz;

-- holdpoint_revoked_sessions: one browser session per row. Website
-- Disconnect records the session id, so that browser and any copy of its
-- cookie stop working; the user's other browsers and the Claude connector
-- are untouched.
create table if not exists holdpoint_revoked_sessions (
  sid        text primary key,
  company_id text not null,
  user_id    text not null,
  revoked_at timestamptz not null default now()
);

alter table holdpoint_revoked_sessions enable row level security;
drop policy if exists "Service role full access" on holdpoint_revoked_sessions;
create policy "Service role full access"
  on holdpoint_revoked_sessions
  for all
  to service_role
  using (true)
  with check (true);

-- holdpoint_user_sessions.valid_after: admin "sign out everywhere". Every
-- web session for this Procore user that signed in before this time is
-- rejected. Set it to force a user to sign in again:
--   insert into holdpoint_user_sessions (company_id, user_id, valid_after)
--   values ('598134325535477', '<procore user id>', now())
--   on conflict (company_id, user_id) do update set valid_after = now(), updated_at = now();
-- Kept separate from procore_tokens on purpose: deleting and re-creating a
-- procore_tokens row must not bring revoked sessions back.
create table if not exists holdpoint_user_sessions (
  company_id  text not null,
  user_id     text not null,
  valid_after timestamptz not null,
  updated_at  timestamptz not null default now(),
  primary key (company_id, user_id)
);

alter table holdpoint_user_sessions enable row level security;
drop policy if exists "Service role full access" on holdpoint_user_sessions;
create policy "Service role full access"
  on holdpoint_user_sessions
  for all
  to service_role
  using (true)
  with check (true);
