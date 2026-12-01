-- Migration 0004: Journal tags and mood (Stage C2)
-- Additive and rerunnable. Nothing existing is dropped, renamed or re-permissioned.
-- Review, then run manually in the Supabase SQL editor. The app never runs this file.
-- After it succeeds, set JOURNAL_EXTENDED to true in js/data/repository.js.

-- 1. Composite unique key, so a tag can only reference an entry with the same account and author.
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
drop trigger if exists journal_entry_tags_account_immutable on public.journal_entry_tags;
create trigger journal_entry_tags_account_immutable before update on public.journal_entry_tags
  for each row execute function public.guard_account_id_immutable();

-- 5. RLS: the same rule as journal_entries (the author only, and only while a member of the account).
alter table public.journal_entry_tags enable row level security;
drop policy if exists journal_entry_tags_own on public.journal_entry_tags;
create policy journal_entry_tags_own on public.journal_entry_tags
  for all to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));
