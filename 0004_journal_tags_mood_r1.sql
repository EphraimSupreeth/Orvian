-- Migration 0004 (revision 1): Journal tags and mood (Stage C2)
-- Supersedes 0004_journal_tags_mood.sql for review. Run ONLY ONE of the two files.
-- Additive and rerunnable. Nothing existing is dropped, renamed or re-permissioned.
-- Changes from the original: explicit privileges for journal_entry_tags (authenticated: select, insert,
-- update, delete; anon and PUBLIC: none; TRUNCATE revoked), matching the explicit grant pattern in 0001.
-- Review, then run manually in the Supabase SQL editor. The app never runs this file.
-- After it succeeds, set JOURNAL_EXTENDED to true in js/data/repository.js.

-- 1. Composite unique key, so a tag can only reference an entry with the same account and author.
--    (id is already the primary key, so this unique index is valid as a foreign key target.)
create unique index if not exists journal_entries_scope_uidx
  on public.journal_entries (id, account_id, user_id);

-- 2. Optional mood. NULL means no mood, so existing entries are unchanged.
alter table public.journal_entries add column if not exists mood text;
alter table public.journal_entries drop constraint if exists journal_entries_mood_check;
alter table public.journal_entries add constraint journal_entries_mood_check
  check (mood is null or mood in ('great', 'good', 'okay', 'low', 'rough'));

-- 3. Tags: one row per (entry, tag). The composite foreign key ties account_id and user_id to the
--    parent entry, so a tag cannot point at another account's or another author's entry.
create table if not exists public.journal_entry_tags (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null,
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  tag text not null check (char_length(tag) between 1 and 30 and tag = lower(btrim(tag))),
  created_at timestamptz not null default now(),
  constraint journal_entry_tags_entry_fk foreign key (entry_id, account_id, user_id)
    references public.journal_entries (id, account_id, user_id) on delete cascade,
  constraint journal_entry_tags_unique unique (entry_id, tag)
);

create index if not exists journal_entry_tags_scope_tag_idx
  on public.journal_entry_tags (account_id, user_id, tag);

-- 4. Account_id cannot change after insert (same guard as the other workspace tables).
--    guard_account_id_immutable is security invoker and has no client EXECUTE grant. Triggers check EXECUTE
--    only when they are created, so firing it as authenticated works, as it already does for other tables.
drop trigger if exists journal_entry_tags_account_immutable on public.journal_entry_tags;
create trigger journal_entry_tags_account_immutable before update on public.journal_entry_tags
  for each row execute function public.guard_account_id_immutable();

-- 5. Privileges. Explicit, so the result does not depend on Supabase default grants.
--    anon and PUBLIC get nothing. authenticated gets the four DML rights that RLS then filters.
--    TRUNCATE is never granted to client roles. service_role is not touched. Rerunnable.
REVOKE ALL ON TABLE public.journal_entry_tags
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.journal_entry_tags
TO authenticated;

-- 6. RLS: the same rule as journal_entries (the author only, and only while a member of the account).
--    is_account_member() is security definer and already granted to authenticated (0001).
alter table public.journal_entry_tags enable row level security;
drop policy if exists journal_entry_tags_own on public.journal_entry_tags;
create policy journal_entry_tags_own on public.journal_entry_tags
  for all to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));
