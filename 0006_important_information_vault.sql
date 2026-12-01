-- Migration 0006: Important Information Vault
-- Additive and rerunnable. Nothing existing is dropped, renamed or re-permissioned.
-- Records are private to their author and scoped to one account (RLS: author AND active member).
-- Do NOT store passwords, payment card numbers, bank logins or authentication secrets here.
-- This is not end-to-end encrypted: protection comes from RLS, grants and account membership.
-- Review, then run manually in the Supabase SQL editor. The app never runs this file.

-- 1. Records
create table if not exists public.vault_records (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  description text not null default '' check (char_length(description) <= 5000),
  notes text not null default '' check (char_length(notes) <= 20000),
  category text not null default 'Other' check (char_length(category) between 1 and 60),
  is_pinned boolean not null default false,
  pinned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vault_records_pin_check check (is_pinned = (pinned_at is not null))
);

-- Composite key so labels can only reference a record with the same account and author.
create unique index if not exists vault_records_scope_uidx
  on public.vault_records (id, account_id, user_id);
create index if not exists vault_records_scope_updated_idx
  on public.vault_records (account_id, user_id, updated_at desc);
create index if not exists vault_records_scope_category_idx
  on public.vault_records (account_id, user_id, category);
create index if not exists vault_records_pinned_idx
  on public.vault_records (account_id, user_id, pinned_at desc) where is_pinned;

-- 2. Labels: one row per (record, label)
create table if not exists public.vault_record_tags (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null,
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  tag text not null check (char_length(tag) between 1 and 30 and tag = lower(btrim(tag))),
  created_at timestamptz not null default now(),
  constraint vault_record_tags_record_fk foreign key (record_id, account_id, user_id)
    references public.vault_records (id, account_id, user_id) on delete cascade,
  constraint vault_record_tags_unique unique (record_id, tag)
);

create index if not exists vault_record_tags_scope_tag_idx
  on public.vault_record_tags (account_id, user_id, tag);

-- 3. updated_at moves only when the content changes, so pinning does not reorder "recently updated".
create or replace function public.vault_touch_updated_at()
returns trigger
language plpgsql
SET search_path = ''
as $$
begin
  if (new.title, new.description, new.notes, new.category)
     is distinct from (old.title, old.description, old.notes, old.category) then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

revoke execute on function public.vault_touch_updated_at() from public, anon, authenticated;

drop trigger if exists vault_records_touch on public.vault_records;
create trigger vault_records_touch before update on public.vault_records
  for each row execute function public.vault_touch_updated_at();

-- 4. account_id cannot change after insert (same guard as the other workspace tables).
drop trigger if exists vault_records_account_immutable on public.vault_records;
create trigger vault_records_account_immutable before update on public.vault_records
  for each row execute function public.guard_account_id_immutable();

drop trigger if exists vault_record_tags_account_immutable on public.vault_record_tags;
create trigger vault_record_tags_account_immutable before update on public.vault_record_tags
  for each row execute function public.guard_account_id_immutable();

-- 5. Privileges: explicit. anon and PUBLIC get nothing. authenticated gets the four DML rights that RLS filters.
--    REVOKE ALL also removes TRUNCATE. service_role is not touched.
revoke all on table public.vault_records from public, anon, authenticated;
grant select, insert, update, delete on table public.vault_records to authenticated;

revoke all on table public.vault_record_tags from public, anon, authenticated;
grant select, insert, update, delete on table public.vault_record_tags to authenticated;

-- 6. RLS: author only, and only while a member of the account. Same rule as journal_entries.
alter table public.vault_records enable row level security;

drop policy if exists vault_records_select on public.vault_records;
create policy vault_records_select on public.vault_records
  for select to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists vault_records_insert on public.vault_records;
create policy vault_records_insert on public.vault_records
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists vault_records_update on public.vault_records;
create policy vault_records_update on public.vault_records
  for update to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists vault_records_delete on public.vault_records;
create policy vault_records_delete on public.vault_records
  for delete to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id));

alter table public.vault_record_tags enable row level security;

drop policy if exists vault_record_tags_select on public.vault_record_tags;
create policy vault_record_tags_select on public.vault_record_tags
  for select to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists vault_record_tags_insert on public.vault_record_tags;
create policy vault_record_tags_insert on public.vault_record_tags
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists vault_record_tags_update on public.vault_record_tags;
create policy vault_record_tags_update on public.vault_record_tags
  for update to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists vault_record_tags_delete on public.vault_record_tags;
create policy vault_record_tags_delete on public.vault_record_tags
  for delete to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id));
