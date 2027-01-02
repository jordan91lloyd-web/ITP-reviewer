-- 2 Jan 2027
-- 1. Confirm tokens of the Claude connector's write tools are single use.
--    A row is written when a token is used; a second use of the same token
--    is refused. Only a hash of the token is kept. Rows older than a day can
--    be deleted at any time (a token lasts 15 minutes).
create table if not exists mcp_used_confirm_tokens (
  token_hash text primary key,
  tool       text not null,
  used_at    timestamptz not null default now()
);
alter table mcp_used_confirm_tokens enable row level security;

-- 2. The scoring guide is no longer readable by anyone with the link.
--    Holdpoint serves it through /api/documents/download after the
--    permission check. Run this only once that route is live.
update storage.buckets set public = false where id = 'documents';
