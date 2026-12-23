-- ─── Session revocation + connector refresh reuse detection ─────────────────
-- Persistent login (Dec 2026): browsers hold a long-lived signed session
-- cookie (src/lib/session.ts). This table lets the server revoke them.
--
-- holdpoint_user_sessions.valid_after: every web session for this Procore
-- user that started before this time is signed out. Set by Disconnect on
-- the website (signs that user out of the website on every browser; the
-- Claude connector is not affected). Admins can set it by hand to force a
-- user to sign in again:
--   insert into holdpoint_user_sessions (company_id, user_id, valid_after)
--   values ('598134325535477', '<procore user id>', now())
--   on conflict (company_id, user_id) do update set valid_after = now(), updated_at = now();
--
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

create policy "Service role full access"
  on holdpoint_user_sessions
  for all
  to service_role
  using (true)
  with check (true);

-- mcp_oauth_tokens.rotated_at: when this pair's refresh token was exchanged
-- for a new pair. A rotated refresh token is honoured once more within its
-- 60 s grace period (a retried refresh whose response was lost); a second
-- reuse deletes it. See src/app/oauth/token/route.ts.
alter table mcp_oauth_tokens add column if not exists rotated_at timestamptz;
