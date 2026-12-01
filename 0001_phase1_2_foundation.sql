-- =====================================================================
-- Orvian Phase 1.2: database foundation (corrected review version)
-- Run in the Supabase SQL Editor (Dashboard > SQL Editor > New query).
-- Safe to re-run: tables, indexes, functions, triggers and policies are
-- created with IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Re-running never deletes user data. Nothing here inserts demo data.
-- Safe to re-run for objects already matching this migration.
-- CREATE TABLE IF NOT EXISTS does not reconcile existing schema differences.
-- Review schema changes separately before applying an updated migration.
--
-- Conventions:
--   * Every workspace table has account_id and is scoped by account membership.
--   * Personal tables (dashboard_preferences, journal_entries) are also
--     restricted to their author.
--   * Owner/admin-only tables (integration_settings) are hidden from members.
--   * Cross-references (task -> project, goal -> project, file -> project,
--     habit log -> habit) must point to rows in the same account.
--   * Creator columns (created_by, uploaded_by, connected_by) are set on insert
--     to NULL or auth.uid(). On update they cannot be changed to another user.
--   * An account always keeps at least one owner (see guard_last_owner).
--   * Deleting an account is allowed; the cascade is not blocked.
--   * activity_logs is append-only (RLS, grants and a trigger).
--   * integration_settings must not contain secret-looking keys.
--     Google OAuth client secrets, refresh tokens and API keys belong in
--     Supabase Vault or Edge Function secrets, never in this table.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Helper used by a CHECK constraint (no secret-looking keys)
-- ---------------------------------------------------------------------

-- Walks every object key at any depth, including objects inside arrays, and
-- rejects keys that look like secrets (case-insensitive substring match).
-- Only keys are checked, never values. NULL input returns false.
create or replace function public.settings_contain_secret_keys(p jsonb)
returns boolean
language sql
immutable
as $$
  with recursive walk(v) as (
    select p
    union all
    select c.value
    from walk w
    cross join lateral (
      select e.value
      from jsonb_each(case when jsonb_typeof(w.v) = 'object' then w.v else '{}'::jsonb end) e
      union all
      select a.value
      from jsonb_array_elements(case when jsonb_typeof(w.v) = 'array' then w.v else '[]'::jsonb end) a
    ) c
  )
  select exists (
    select 1
    from walk w
    cross join lateral jsonb_object_keys(
      case when jsonb_typeof(w.v) = 'object' then w.v else '{}'::jsonb end
    ) as key_rows(key)
    where key_rows.key ~* '(token|secret|passw(or)?d|pwd|api[_-]?key|auth[_-]?key|private[_-]?key|credential)'
  )
$$;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

-- One profile per auth user.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- An account is a shared workspace (personal or team).
create table if not exists public.accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Membership: links users to accounts with a role.
create table if not exists public.account_members (
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (account_id, user_id)
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  description text,
  status text not null default 'active' check (status in ('active', 'on_hold', 'completed', 'archived')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  description text,
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  done boolean not null default false,
  due_at timestamptz,
  completed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  location text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint events_end_after_start check (ends_at is null or ends_at >= starts_at)
);

create table if not exists public.habits (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  description text,
  archived boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One log per habit per day.
create table if not exists public.habit_logs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  habit_id uuid not null references public.habits(id) on delete cascade,
  log_date date not null default current_date,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint habit_logs_one_per_day unique (habit_id, log_date)
);

create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  title text not null default 'Untitled' check (char_length(title) <= 300),
  body text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Per-user dashboard layout and display settings within an account.
create table if not exists public.dashboard_preferences (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  layout jsonb not null default '{}'::jsonb check (jsonb_typeof(layout) = 'object'),
  theme text not null default 'system' check (theme in ('system', 'light', 'dark')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint dashboard_preferences_one_per_user unique (account_id, user_id)
);

create table if not exists public.goals (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  description text,
  target_date date,
  progress smallint not null default 0 check (progress between 0 and 100),
  status text not null default 'active' check (status in ('active', 'achieved', 'abandoned')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Private journal: visible only to its author within the account.
create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null default current_date,
  title text check (title is null or char_length(title) <= 200),
  body text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Account-defined modules (configuration only, no executable code).
create table if not exists public.custom_modules (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  key text not null check (key ~ '^[a-z0-9][a-z0-9_-]{1,59}$'),
  name text not null check (char_length(name) between 1 and 120),
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  enabled boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint custom_modules_key_per_account unique (account_id, key)
);

-- Metadata for uploaded files. The binary lives in Supabase Storage;
-- storage_path points to it. Storage bucket policies are configured later,
-- with the File Hub.
create table if not exists public.files (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  name text not null check (char_length(name) between 1 and 255),
  storage_path text not null unique check (char_length(storage_path) between 1 and 1024),
  mime_type text check (mime_type is null or char_length(mime_type) <= 255),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Append-only audit trail. Enforced by RLS, grants and a trigger (section 4).
create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (char_length(action) between 1 and 100),
  entity_type text check (entity_type is null or char_length(entity_type) <= 100),
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

-- Per-account integration configuration. Owners and admins only.
-- Non-secret settings only. Keys that look like secrets (token, secret,
-- password, api_key, private_key, credential) are rejected at any depth.
-- Store Google OAuth secrets and refresh tokens in Supabase Vault or
-- Edge Function secrets instead.
create table if not exists public.integration_settings (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  provider text not null check (char_length(provider) between 1 and 60),
  enabled boolean not null default false,
  settings jsonb not null default '{}'::jsonb
    check (
      jsonb_typeof(settings) = 'object'
      and not public.settings_contain_secret_keys(settings)
    ),
  connected_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint integration_settings_one_per_provider unique (account_id, provider)
);

-- ---------------------------------------------------------------------
-- 2. Indexes (foreign keys and common query paths)
-- ---------------------------------------------------------------------

create index if not exists account_members_user_idx on public.account_members (user_id);
create index if not exists account_members_owner_idx on public.account_members (account_id) where role = 'owner';
create index if not exists projects_account_idx on public.projects (account_id, status);
create index if not exists tasks_account_done_idx on public.tasks (account_id, done, due_at);
create index if not exists tasks_project_idx on public.tasks (project_id);
create index if not exists events_account_start_idx on public.events (account_id, starts_at);
create index if not exists habits_account_idx on public.habits (account_id, archived);
create index if not exists habit_logs_account_date_idx on public.habit_logs (account_id, log_date);
create index if not exists habit_logs_habit_idx on public.habit_logs (habit_id);
create index if not exists notes_account_updated_idx on public.notes (account_id, updated_at desc);
create index if not exists dashboard_preferences_user_idx on public.dashboard_preferences (user_id);
create index if not exists goals_account_status_idx on public.goals (account_id, status, target_date);
create index if not exists goals_project_idx on public.goals (project_id);
create index if not exists journal_entries_author_date_idx on public.journal_entries (account_id, user_id, entry_date desc);
create index if not exists custom_modules_account_idx on public.custom_modules (account_id, enabled);
create index if not exists files_account_created_idx on public.files (account_id, created_at desc);
create index if not exists files_project_idx on public.files (project_id);
create index if not exists files_uploaded_by_idx on public.files (uploaded_by);
create index if not exists activity_logs_account_created_idx on public.activity_logs (account_id, created_at desc);
create index if not exists activity_logs_actor_idx on public.activity_logs (actor_id);
create index if not exists integration_settings_account_idx on public.integration_settings (account_id);
create index if not exists integration_settings_connected_by_idx on public.integration_settings (connected_by);

-- ---------------------------------------------------------------------
-- 3. Helper functions (security definer, fixed search_path)
-- ---------------------------------------------------------------------

-- Returns the caller's role in an account, or null if not a member.
create or replace function public.account_role(p_account uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select m.role from public.account_members m
  where m.account_id = p_account and m.user_id = auth.uid()
$$;

create or replace function public.is_account_member(p_account uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.account_role(p_account) is not null
$$;

-- ---------------------------------------------------------------------
-- 4. Triggers
-- ---------------------------------------------------------------------

-- Keep updated_at current.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
drop trigger if exists accounts_touch on public.accounts;
create trigger accounts_touch before update on public.accounts
  for each row execute function public.touch_updated_at();
drop trigger if exists projects_touch on public.projects;
create trigger projects_touch before update on public.projects
  for each row execute function public.touch_updated_at();
drop trigger if exists tasks_touch on public.tasks;
create trigger tasks_touch before update on public.tasks
  for each row execute function public.touch_updated_at();
drop trigger if exists events_touch on public.events;
create trigger events_touch before update on public.events
  for each row execute function public.touch_updated_at();
drop trigger if exists habits_touch on public.habits;
create trigger habits_touch before update on public.habits
  for each row execute function public.touch_updated_at();
drop trigger if exists notes_touch on public.notes;
create trigger notes_touch before update on public.notes
  for each row execute function public.touch_updated_at();
drop trigger if exists dashboard_preferences_touch on public.dashboard_preferences;
create trigger dashboard_preferences_touch before update on public.dashboard_preferences
  for each row execute function public.touch_updated_at();
drop trigger if exists goals_touch on public.goals;
create trigger goals_touch before update on public.goals
  for each row execute function public.touch_updated_at();
drop trigger if exists journal_entries_touch on public.journal_entries;
create trigger journal_entries_touch before update on public.journal_entries
  for each row execute function public.touch_updated_at();
drop trigger if exists custom_modules_touch on public.custom_modules;
create trigger custom_modules_touch before update on public.custom_modules
  for each row execute function public.touch_updated_at();
drop trigger if exists files_touch on public.files;
create trigger files_touch before update on public.files
  for each row execute function public.touch_updated_at();
drop trigger if exists integration_settings_touch on public.integration_settings;
create trigger integration_settings_touch before update on public.integration_settings
  for each row execute function public.touch_updated_at();

-- Keep completed_at in step with done. Runs BEFORE INSERT OR UPDATE.
-- INSERT: old is not defined, so it is handled separately.
create or replace function public.sync_task_completion()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.done then
      new.completed_at := now();
    else
      new.completed_at := null;
    end if;
    return new;
  end if;

  if new.done and old.done is distinct from true then
    -- false -> true: record the completion time now
    new.completed_at := now();
  elsif new.done then
    -- true -> true: keep the stored timestamp, ignore any client-supplied value
    new.completed_at := old.completed_at;
  else
    -- true -> false, or false -> false: no completion timestamp
    new.completed_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists tasks_completion on public.tasks;
create trigger tasks_completion before insert or update on public.tasks
  for each row execute function public.sync_task_completion();

-- Create a profile when a user signs up (used once auth is enabled).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, left(
    coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)),
    120
  ))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- The creator of an account becomes its owner.
create or replace function public.handle_new_account()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.created_by, auth.uid()) is not null then
    insert into public.account_members (account_id, user_id, role)
    values (new.id, coalesce(new.created_by, auth.uid()), 'owner')
    on conflict (account_id, user_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists on_account_created on public.accounts;
create trigger on_account_created
  after insert on public.accounts
  for each row execute function public.handle_new_account();

-- Last-owner protection.
--
-- Design: one statement-level AFTER trigger per event (UPDATE and DELETE),
-- each with its own transition table. Each fires once per statement, after
-- all of the statement's row changes are visible to the trigger.
--
-- Correctness under READ COMMITTED (the PostgreSQL and Supabase default):
--   * Each SQL statement inside a plpgsql function takes a new snapshot when
--     it starts. The recount below is a new statement, so it starts after the
--     advisory lock is granted.
--   * Two transactions that each remove a different owner of the same account
--     serialise on the transaction-level advisory lock. The second to get the
--     lock starts its recount only after the first has committed or rolled
--     back, so it sees the first's result. If both removals would leave zero
--     owners, one of them raises. The lock is released at commit or rollback.
--   * Multi-row statements are covered: the recount sees all rows removed by
--     the statement, and the guard runs once per affected account.
--   * Inserts can never reduce the owner count, so no insert guard is needed.
--   * Accounts are independent: each account has its own lock key.
--
-- Limits:
--   * The guarantee assumes READ COMMITTED. The function raises an error under
--     any other isolation level rather than running unsafely. Such a check only
--     runs for accounts that still exist, so account deletion is unaffected.
--   * Two transactions that touch several accounts in opposite orders can
--     deadlock. PostgreSQL aborts one of them, and the caller can retry.
--
-- Intentional behaviour kept:
--   * Deleting an account: the parent row is already gone, so the guard is
--     skipped and no advisory lock is taken.
--   * Deleting a sole-owner auth user: the membership cascade is rejected.
--     Transfer ownership first, or delete the account.
create or replace function public.guard_last_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  owner_count integer;
begin
  for r in
    select distinct o.account_id from old_rows o order by o.account_id
  loop
    -- Account deletion cascade: the account row is gone, so nothing to guard.
    if not exists (select 1 from public.accounts a where a.id = r.account_id) then
      continue;
    end if;

    if current_setting('transaction_isolation') <> 'read committed' then
      raise exception 'Membership changes require READ COMMITTED isolation (current: %)',
        current_setting('transaction_isolation')
        using errcode = 'feature_not_supported';
    end if;

    perform pg_advisory_xact_lock(
      hashtext('orvian_owner_guard'),
      hashtext(r.account_id::text)
    );

    select count(*) into owner_count
      from public.account_members m
      where m.account_id = r.account_id and m.role = 'owner';

    if owner_count = 0 then
      raise exception 'Account % must keep at least one owner', r.account_id
        using errcode = 'check_violation';
    end if;
  end loop;
  return null;
end;
$$;

-- Remove earlier versions of these triggers, if present from a previous run.
drop trigger if exists account_members_last_owner on public.account_members;
drop trigger if exists account_members_last_owner_stmt on public.account_members;
drop trigger if exists account_members_last_owner_upd on public.account_members;
drop trigger if exists account_members_last_owner_del on public.account_members;

create trigger account_members_last_owner_upd
  after update on public.account_members
  referencing old table as old_rows
  for each statement execute function public.guard_last_owner();

create trigger account_members_last_owner_del
  after delete on public.account_members
  referencing old table as old_rows
  for each statement execute function public.guard_last_owner();

-- Membership keys are immutable. Role changes stay allowed. The last-owner
-- guard (guard_last_owner, statement-level) still runs on every role change.
create or replace function public.guard_membership_keys()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.account_id is distinct from old.account_id
     or new.user_id is distinct from old.user_id then
    raise exception 'account_id and user_id on account_members cannot be changed'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

drop trigger if exists account_members_keys_immutable on public.account_members;
create trigger account_members_keys_immutable
  before update on public.account_members
  for each row execute function public.guard_membership_keys();

-- Creator attribution is set on insert by policy. On update, the creator
-- column may not be changed to another user. It may be cleared to NULL only
-- by the ON DELETE SET NULL cascade from auth.users. The trigger checks that the
-- referenced auth.users row no longer exists; it does not rely on auth.uid().
-- Ordinary edits of other columns are unaffected.
-- The column name is passed as a trigger argument.
create or replace function public.guard_creator_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  col text := tg_argv[0];
  old_v text := to_jsonb(old) ->> tg_argv[0];
  new_v text := to_jsonb(new) ->> tg_argv[0];
begin
  -- Unchanged value: always allowed (ordinary edits of other columns).
  if new_v is not distinct from old_v then
    return new;
  end if;

  -- The only permitted change is the ON DELETE SET NULL cascade from
  -- auth.users. Proof of cascade: the referenced auth user no longer exists.
  -- Clients have no privilege to delete auth.users, and a direct UPDATE that
  -- clears the column while the user still exists is rejected. auth.uid() is
  -- deliberately not used, because it does not prove a cascade.
  -- Security definer lets this function read auth.users for the check.
  if new_v is null and old_v is not null
     and not exists (select 1 from auth.users u where u.id = old_v::uuid) then
    return new;
  end if;

  raise exception 'Creator attribution (%) on % cannot be changed', col, tg_table_name
    using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists accounts_creator_immutable on public.accounts;
create trigger accounts_creator_immutable before update on public.accounts
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists projects_creator_immutable on public.projects;
create trigger projects_creator_immutable before update on public.projects
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists tasks_creator_immutable on public.tasks;
create trigger tasks_creator_immutable before update on public.tasks
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists events_creator_immutable on public.events;
create trigger events_creator_immutable before update on public.events
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists habits_creator_immutable on public.habits;
create trigger habits_creator_immutable before update on public.habits
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists habit_logs_creator_immutable on public.habit_logs;
create trigger habit_logs_creator_immutable before update on public.habit_logs
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists notes_creator_immutable on public.notes;
create trigger notes_creator_immutable before update on public.notes
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists goals_creator_immutable on public.goals;
create trigger goals_creator_immutable before update on public.goals
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists custom_modules_creator_immutable on public.custom_modules;
create trigger custom_modules_creator_immutable before update on public.custom_modules
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists files_creator_immutable on public.files;
create trigger files_creator_immutable before update on public.files
  for each row execute function public.guard_creator_immutable('uploaded_by');
drop trigger if exists integration_settings_creator_immutable on public.integration_settings;
create trigger integration_settings_creator_immutable before update on public.integration_settings
  for each row execute function public.guard_creator_immutable('connected_by');

-- Append-only audit log.
-- Blocks UPDATE and DELETE for every role except the two cases below:
--   * DELETE while the parent account is being deleted (cascade);
--   * UPDATE that only clears actor_id after the auth user is deleted
--     (ON DELETE SET NULL). All other columns must be unchanged.
create or replace function public.guard_activity_logs_append_only()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.accounts a where a.id = old.account_id) then
      return old; -- account cascade
    end if;
    raise exception 'activity_logs is append-only' using errcode = 'insufficient_privilege';
  end if;

  if old.actor_id is not null and new.actor_id is null
     and not exists (select 1 from auth.users u where u.id = old.actor_id)
     and new.id = old.id
     and new.account_id = old.account_id
     and new.action = old.action
     and new.entity_type is not distinct from old.entity_type
     and new.entity_id is not distinct from old.entity_id
     and new.metadata = old.metadata
     and new.created_at = old.created_at then
    return new; -- actor deleted: ON DELETE SET NULL
  end if;

  raise exception 'activity_logs is append-only' using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists activity_logs_append_only on public.activity_logs;
create trigger activity_logs_append_only
  before update or delete on public.activity_logs
  for each row execute function public.guard_activity_logs_append_only();

-- ---------------------------------------------------------------------
-- 4b. Workspace account_id immutability
-- Rejects any change to account_id on an existing row. Inserts and deletes
-- are not affected (BEFORE UPDATE only), so account creation, initial inserts
-- and ON DELETE CASCADE keep working. account_members is excluded because
-- guard_membership_keys() already protects its account_id and user_id.
-- Reusable: the same function is attached to each table below.
create or replace function public.guard_account_id_immutable()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.account_id is distinct from old.account_id then
    raise exception 'account_id on % cannot be changed', tg_table_name
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_account_id_immutable() from public, anon, authenticated;

drop trigger if exists projects_account_immutable on public.projects;
create trigger projects_account_immutable before update on public.projects
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists tasks_account_immutable on public.tasks;
create trigger tasks_account_immutable before update on public.tasks
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists events_account_immutable on public.events;
create trigger events_account_immutable before update on public.events
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists habits_account_immutable on public.habits;
create trigger habits_account_immutable before update on public.habits
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists habit_logs_account_immutable on public.habit_logs;
create trigger habit_logs_account_immutable before update on public.habit_logs
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists notes_account_immutable on public.notes;
create trigger notes_account_immutable before update on public.notes
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists dashboard_preferences_account_immutable on public.dashboard_preferences;
create trigger dashboard_preferences_account_immutable before update on public.dashboard_preferences
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists goals_account_immutable on public.goals;
create trigger goals_account_immutable before update on public.goals
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists journal_entries_account_immutable on public.journal_entries;
create trigger journal_entries_account_immutable before update on public.journal_entries
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists custom_modules_account_immutable on public.custom_modules;
create trigger custom_modules_account_immutable before update on public.custom_modules
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists files_account_immutable on public.files;
create trigger files_account_immutable before update on public.files
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists activity_logs_account_immutable on public.activity_logs;
create trigger activity_logs_account_immutable before update on public.activity_logs
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists integration_settings_account_immutable on public.integration_settings;
create trigger integration_settings_account_immutable before update on public.integration_settings
  for each row execute function public.guard_account_id_immutable();

-- ---------------------------------------------------------------------
-- 5. Row Level Security
-- Every table has RLS enabled. Workspace tables use separate select,
-- insert, update and delete policies. Insert policies also check the
-- creator column (created_by / uploaded_by must be null or auth.uid()).
-- Update policies do not change who the creator is: that is enforced
-- by the guard_creator_immutable triggers in section 4.
-- Policies are dropped by name first so the script can be re-run.
-- ---------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.accounts enable row level security;
alter table public.account_members enable row level security;
alter table public.projects enable row level security;
alter table public.tasks enable row level security;
alter table public.events enable row level security;
alter table public.habits enable row level security;
alter table public.habit_logs enable row level security;
alter table public.notes enable row level security;
alter table public.dashboard_preferences enable row level security;
alter table public.goals enable row level security;
alter table public.journal_entries enable row level security;
alter table public.custom_modules enable row level security;
alter table public.files enable row level security;
alter table public.activity_logs enable row level security;
alter table public.integration_settings enable row level security;

-- profiles: users see and edit only their own profile.
drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = auth.uid());
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- accounts: members read; any signed-in user can create one as themselves;
-- owners and admins edit; only owners delete.
-- Creation uses a plain INSERT without RETURNING, because the owner row is
-- added by trigger after the insert and is not yet visible to the SELECT policy.
drop policy if exists accounts_select on public.accounts;
create policy accounts_select on public.accounts
  for select to authenticated
  using (public.is_account_member(id));
drop policy if exists accounts_insert on public.accounts;
create policy accounts_insert on public.accounts
  for insert to authenticated
  with check (created_by = auth.uid());
drop policy if exists accounts_update on public.accounts;
create policy accounts_update on public.accounts
  for update to authenticated
  using (public.account_role(id) in ('owner', 'admin'))
  with check (public.account_role(id) in ('owner', 'admin'));
drop policy if exists accounts_delete on public.accounts;
create policy accounts_delete on public.accounts
  for delete to authenticated
  using (public.account_role(id) = 'owner');

-- account_members: members see their account's roster.
-- Owners add any role. Admins add plain members only.
-- Owners change roles. Owners remove anyone, admins remove plain members,
-- and anyone can remove themselves. The last-owner trigger guards all of it.
drop policy if exists account_members_select on public.account_members;
create policy account_members_select on public.account_members
  for select to authenticated
  using (user_id = auth.uid() or public.is_account_member(account_id));
drop policy if exists account_members_insert on public.account_members;
create policy account_members_insert on public.account_members
  for insert to authenticated
  with check (
    public.account_role(account_id) = 'owner'
    or (public.account_role(account_id) = 'admin' and role = 'member')
  );
drop policy if exists account_members_update on public.account_members;
create policy account_members_update on public.account_members
  for update to authenticated
  using (public.account_role(account_id) = 'owner')
  with check (public.account_role(account_id) = 'owner');
drop policy if exists account_members_delete on public.account_members;
create policy account_members_delete on public.account_members
  for delete to authenticated
  using (
    user_id = auth.uid()
    or public.account_role(account_id) = 'owner'
    or (public.account_role(account_id) = 'admin' and role = 'member')
  );

-- projects: any member reads and writes. Creator must be the caller on insert.
drop policy if exists projects_member on public.projects;
drop policy if exists projects_select on public.projects;
create policy projects_select on public.projects
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists projects_insert on public.projects;
create policy projects_insert on public.projects
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
  );
drop policy if exists projects_update on public.projects;
create policy projects_update on public.projects
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));
drop policy if exists projects_delete on public.projects;
create policy projects_delete on public.projects
  for delete to authenticated
  using (public.is_account_member(account_id));

-- tasks: project must be in the same account (insert and update).
drop policy if exists tasks_member on public.tasks;
drop policy if exists tasks_select on public.tasks;
create policy tasks_select on public.tasks
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists tasks_insert on public.tasks;
create policy tasks_insert on public.tasks
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
    and (project_id is null or exists (
      select 1 from public.projects p where p.id = project_id and p.account_id = tasks.account_id
    ))
  );
drop policy if exists tasks_update on public.tasks;
create policy tasks_update on public.tasks
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (
    public.is_account_member(account_id)
    and (project_id is null or exists (
      select 1 from public.projects p where p.id = project_id and p.account_id = tasks.account_id
    ))
  );
drop policy if exists tasks_delete on public.tasks;
create policy tasks_delete on public.tasks
  for delete to authenticated
  using (public.is_account_member(account_id));

-- events
drop policy if exists events_member on public.events;
drop policy if exists events_select on public.events;
create policy events_select on public.events
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists events_insert on public.events;
create policy events_insert on public.events
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
  );
drop policy if exists events_update on public.events;
create policy events_update on public.events
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));
drop policy if exists events_delete on public.events;
create policy events_delete on public.events
  for delete to authenticated
  using (public.is_account_member(account_id));

-- habits
drop policy if exists habits_member on public.habits;
drop policy if exists habits_select on public.habits;
create policy habits_select on public.habits
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists habits_insert on public.habits;
create policy habits_insert on public.habits
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
  );
drop policy if exists habits_update on public.habits;
create policy habits_update on public.habits
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));
drop policy if exists habits_delete on public.habits;
create policy habits_delete on public.habits
  for delete to authenticated
  using (public.is_account_member(account_id));

-- habit_logs: habit must be in the same account (insert and update).
drop policy if exists habit_logs_member on public.habit_logs;
drop policy if exists habit_logs_select on public.habit_logs;
create policy habit_logs_select on public.habit_logs
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists habit_logs_insert on public.habit_logs;
create policy habit_logs_insert on public.habit_logs
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
    and exists (
      select 1 from public.habits h where h.id = habit_id and h.account_id = habit_logs.account_id
    )
  );
drop policy if exists habit_logs_update on public.habit_logs;
create policy habit_logs_update on public.habit_logs
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (
    public.is_account_member(account_id)
    and exists (
      select 1 from public.habits h where h.id = habit_id and h.account_id = habit_logs.account_id
    )
  );
drop policy if exists habit_logs_delete on public.habit_logs;
create policy habit_logs_delete on public.habit_logs
  for delete to authenticated
  using (public.is_account_member(account_id));

-- notes
drop policy if exists notes_member on public.notes;
drop policy if exists notes_select on public.notes;
create policy notes_select on public.notes
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists notes_insert on public.notes;
create policy notes_insert on public.notes
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
  );
drop policy if exists notes_update on public.notes;
create policy notes_update on public.notes
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));
drop policy if exists notes_delete on public.notes;
create policy notes_delete on public.notes
  for delete to authenticated
  using (public.is_account_member(account_id));

-- goals: project must be in the same account (insert and update).
drop policy if exists goals_member on public.goals;
drop policy if exists goals_select on public.goals;
create policy goals_select on public.goals
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists goals_insert on public.goals;
create policy goals_insert on public.goals
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
    and (project_id is null or exists (
      select 1 from public.projects p where p.id = project_id and p.account_id = goals.account_id
    ))
  );
drop policy if exists goals_update on public.goals;
create policy goals_update on public.goals
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (
    public.is_account_member(account_id)
    and (project_id is null or exists (
      select 1 from public.projects p where p.id = project_id and p.account_id = goals.account_id
    ))
  );
drop policy if exists goals_delete on public.goals;
create policy goals_delete on public.goals
  for delete to authenticated
  using (public.is_account_member(account_id));

-- custom_modules: creator must be the caller on insert.
drop policy if exists custom_modules_member on public.custom_modules;
drop policy if exists custom_modules_select on public.custom_modules;
create policy custom_modules_select on public.custom_modules
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists custom_modules_insert on public.custom_modules;
create policy custom_modules_insert on public.custom_modules
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
  );
drop policy if exists custom_modules_update on public.custom_modules;
create policy custom_modules_update on public.custom_modules
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));
drop policy if exists custom_modules_delete on public.custom_modules;
create policy custom_modules_delete on public.custom_modules
  for delete to authenticated
  using (public.is_account_member(account_id));

-- files: uploader must be the caller on insert; project must be in the same account.
drop policy if exists files_member on public.files;
drop policy if exists files_select on public.files;
create policy files_select on public.files
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists files_insert on public.files;
create policy files_insert on public.files
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (uploaded_by is null or uploaded_by = auth.uid())
    and (project_id is null or exists (
      select 1 from public.projects p where p.id = project_id and p.account_id = files.account_id
    ))
  );
drop policy if exists files_update on public.files;
create policy files_update on public.files
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (
    public.is_account_member(account_id)
    and (project_id is null or exists (
      select 1 from public.projects p where p.id = project_id and p.account_id = files.account_id
    ))
  );
drop policy if exists files_delete on public.files;
create policy files_delete on public.files
  for delete to authenticated
  using (public.is_account_member(account_id));

-- Personal data: only the author, and only while still a member of the account.
drop policy if exists dashboard_preferences_own on public.dashboard_preferences;
create policy dashboard_preferences_own on public.dashboard_preferences
  for all to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists journal_entries_own on public.journal_entries;
create policy journal_entries_own on public.journal_entries
  for all to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));

-- Activity log: members read; members append as themselves.
-- No update or delete policy exists, so RLS denies both.
drop policy if exists activity_logs_select on public.activity_logs;
create policy activity_logs_select on public.activity_logs
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists activity_logs_insert on public.activity_logs;
create policy activity_logs_insert on public.activity_logs
  for insert to authenticated
  with check (public.is_account_member(account_id) and actor_id = auth.uid());

-- Integrations: owners and admins only. Members have no access.
-- The old broad FOR ALL policy is dropped so policies cannot overlap.
drop policy if exists integration_settings_admin on public.integration_settings;
drop policy if exists integration_settings_select on public.integration_settings;
create policy integration_settings_select on public.integration_settings
  for select to authenticated
  using (public.account_role(account_id) in ('owner', 'admin'));

drop policy if exists integration_settings_insert on public.integration_settings;
create policy integration_settings_insert on public.integration_settings
  for insert to authenticated
  with check (
    public.account_role(account_id) in ('owner', 'admin')
    and connected_by = auth.uid()
  );

-- connected_by cannot be reassigned on update: guard_creator_immutable enforces it.
drop policy if exists integration_settings_update on public.integration_settings;
create policy integration_settings_update on public.integration_settings
  for update to authenticated
  using (public.account_role(account_id) in ('owner', 'admin'))
  with check (public.account_role(account_id) in ('owner', 'admin'));

drop policy if exists integration_settings_delete on public.integration_settings;
create policy integration_settings_delete on public.integration_settings
  for delete to authenticated
  using (public.account_role(account_id) in ('owner', 'admin'));

-- ---------------------------------------------------------------------
-- 6. Privileges
-- Signed-out (anon) clients get no table access. RLS above limits
-- signed-in users to their own accounts. Grants run after all tables exist.
-- ---------------------------------------------------------------------

-- Explicit privileges for the 16 Orvian tables only. Unrelated tables in the
-- public schema are not touched.
revoke all on table
  public.profiles, public.accounts, public.account_members, public.projects,
  public.tasks, public.events, public.habits, public.habit_logs, public.notes,
  public.dashboard_preferences, public.goals, public.journal_entries,
  public.custom_modules, public.files, public.activity_logs,
  public.integration_settings
from PUBLIC, anon;

grant select, insert, update, delete on table
  public.profiles, public.accounts, public.account_members, public.projects,
  public.tasks, public.events, public.habits, public.habit_logs, public.notes,
  public.dashboard_preferences, public.goals, public.journal_entries,
  public.custom_modules, public.files, public.activity_logs,
  public.integration_settings
to authenticated;

-- Profiles: authenticated users may read and update their own profile only.
-- INSERT and DELETE are not needed by clients. Profile rows are created by
-- handle_new_user() (security definer, runs as the owner) and removed by the
-- ON DELETE CASCADE from auth.users, so neither depends on these grants.
-- Revoke is idempotent, so re-running this migration is safe.
revoke insert, delete on table public.profiles from authenticated;

-- TRUNCATE is never granted to client roles. Revoke it explicitly on all 16
-- Orvian tables so the result does not depend on default grants. Rerunnable.
-- service_role is intentionally not touched.
revoke truncate on table
  public.profiles, public.accounts, public.account_members, public.projects,
  public.tasks, public.events, public.habits, public.habit_logs, public.notes,
  public.dashboard_preferences, public.goals, public.journal_entries,
  public.custom_modules, public.files, public.activity_logs,
  public.integration_settings
from public, anon, authenticated;

-- Audit log is append-only for clients: no UPDATE, DELETE or TRUNCATE.
revoke update, delete, truncate on public.activity_logs from authenticated, anon;

revoke execute on function public.account_role(uuid) from public, anon;
revoke execute on function public.is_account_member(uuid) from public, anon;
grant execute on function public.account_role(uuid) to authenticated;
grant execute on function public.is_account_member(uuid) to authenticated;

revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.handle_new_account() from public, anon, authenticated;
revoke execute on function public.guard_last_owner() from public, anon, authenticated;
revoke execute on function public.guard_membership_keys() from public, anon, authenticated;
revoke execute on function public.guard_creator_immutable() from public, anon, authenticated;
revoke execute on function public.guard_activity_logs_append_only() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
revoke execute on function public.sync_task_completion() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 7. Self-check: verifies RLS, policies, triggers, functions and privileges.
-- Collects every problem and fails with a descriptive message.
-- Read-only (catalog queries only), so it is safe to re-run.
-- ---------------------------------------------------------------------

do $$
declare
  tbl text;
  fn text;
  item text;
  priv text;
  problems text[] := array[]::text[];
  expected text[] := array[
    'profiles', 'accounts', 'account_members', 'projects', 'tasks', 'events',
    'habits', 'habit_logs', 'notes', 'dashboard_preferences', 'goals',
    'journal_entries', 'custom_modules', 'files', 'activity_logs', 'integration_settings'
  ];
  -- Format 'schema.table:trigger_name'
  expected_triggers text[] := array[
    'public.profiles:profiles_touch',
    'public.accounts:accounts_touch',
    'public.projects:projects_touch',
    'public.tasks:tasks_touch',
    'public.events:events_touch',
    'public.habits:habits_touch',
    'public.notes:notes_touch',
    'public.dashboard_preferences:dashboard_preferences_touch',
    'public.goals:goals_touch',
    'public.journal_entries:journal_entries_touch',
    'public.custom_modules:custom_modules_touch',
    'public.files:files_touch',
    'public.integration_settings:integration_settings_touch',
    'public.tasks:tasks_completion',
    'auth.users:on_auth_user_created',
    'public.accounts:on_account_created',
    'public.account_members:account_members_last_owner_upd',
    'public.account_members:account_members_last_owner_del',
    'public.account_members:account_members_keys_immutable',
    'public.activity_logs:activity_logs_append_only',
    'public.accounts:accounts_creator_immutable',
    'public.projects:projects_creator_immutable',
    'public.tasks:tasks_creator_immutable',
    'public.events:events_creator_immutable',
    'public.habits:habits_creator_immutable',
    'public.habit_logs:habit_logs_creator_immutable',
    'public.notes:notes_creator_immutable',
    'public.goals:goals_creator_immutable',
    'public.custom_modules:custom_modules_creator_immutable',
    'public.files:files_creator_immutable',
    'public.integration_settings:integration_settings_creator_immutable',
    'public.projects:projects_account_immutable',
    'public.tasks:tasks_account_immutable',
    'public.events:events_account_immutable',
    'public.habits:habits_account_immutable',
    'public.habit_logs:habit_logs_account_immutable',
    'public.notes:notes_account_immutable',
    'public.dashboard_preferences:dashboard_preferences_account_immutable',
    'public.goals:goals_account_immutable',
    'public.journal_entries:journal_entries_account_immutable',
    'public.custom_modules:custom_modules_account_immutable',
    'public.files:files_account_immutable',
    'public.activity_logs:activity_logs_account_immutable',
    'public.integration_settings:integration_settings_account_immutable'
  ];
  expected_functions text[] := array[
    'settings_contain_secret_keys', 'account_role', 'is_account_member',
    'touch_updated_at', 'sync_task_completion', 'handle_new_user',
    'handle_new_account', 'guard_last_owner', 'guard_membership_keys',
    'guard_creator_immutable', 'guard_activity_logs_append_only',
    'guard_account_id_immutable'
  ];
  -- SECURITY DEFINER functions must pin their search_path.
  definer_functions text[] := array[
    'account_role', 'is_account_member', 'handle_new_user', 'handle_new_account',
    'guard_last_owner', 'guard_membership_keys', 'guard_creator_immutable',
    'guard_activity_logs_append_only'
  ];
begin
  -- Tables: RLS enabled and at least one policy.
  foreach tbl in array expected loop
    if not exists (
      select 1 from pg_class rel join pg_namespace ns on ns.oid = rel.relnamespace
      where ns.nspname = 'public' and rel.relname = tbl and rel.relrowsecurity
    ) then
      problems := problems || (tbl || ': RLS not enabled');
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = tbl) then
      problems := problems || (tbl || ': no policies');
    end if;
  end loop;

  -- A. Triggers.
  foreach item in array expected_triggers loop
    if not exists (
      select 1 from pg_trigger tg
      join pg_class rel on rel.oid = tg.tgrelid
      join pg_namespace ns on ns.oid = rel.relnamespace
      where ns.nspname::text || '.' || rel.relname::text = split_part(item, ':', 1)
        and tg.tgname = split_part(item, ':', 2)
        and not tg.tgisinternal
    ) then
      problems := problems || ('missing trigger ' || split_part(item, ':', 2) || ' on ' || split_part(item, ':', 1));
    end if;
  end loop;

  -- C. Helper and trigger functions exist in public.
  foreach fn in array expected_functions loop
    if not exists (
      select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
      where ns.nspname = 'public' and pr.proname = fn
    ) then
      problems := problems || ('missing function public.' || fn || '()');
    end if;
  end loop;

  -- D. SECURITY DEFINER functions pin search_path to public.
  foreach fn in array definer_functions loop
    if not exists (
      select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
      where ns.nspname = 'public' and pr.proname = fn
        and pr.prosecdef and pr.proconfig @> array['search_path=public']
    ) then
      problems := problems || ('public.' || fn || '() must be SECURITY DEFINER with search_path=public');
    end if;
  end loop;

  -- B. anon: no privileges on any Orvian table.
  foreach tbl in array expected loop
    foreach priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] loop
      if has_table_privilege('anon', 'public.' || tbl, priv) then
        problems := problems || ('anon has ' || priv || ' on public.' || tbl);
      end if;
    end loop;
  end loop;

  -- B. authenticated: intended privileges (exceptions noted below).
  foreach tbl in array expected loop
    foreach priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
      continue when tbl = 'profiles' and priv in ('INSERT', 'DELETE');
      continue when tbl = 'activity_logs' and priv in ('UPDATE', 'DELETE');
      if not has_table_privilege('authenticated', 'public.' || tbl, priv) then
        problems := problems || ('authenticated missing ' || priv || ' on public.' || tbl);
      end if;
    end loop;
  end loop;

  -- B. authenticated: must NOT hold these privileges.
  foreach item in array array[
    'public.profiles:INSERT', 'public.profiles:DELETE',
    'public.activity_logs:UPDATE', 'public.activity_logs:DELETE', 'public.activity_logs:TRUNCATE'
  ] loop
    if has_table_privilege('authenticated', split_part(item, ':', 1), split_part(item, ':', 2)) then
      problems := problems || ('authenticated must not have ' || split_part(item, ':', 2) || ' on ' || split_part(item, ':', 1));
    end if;
  end loop;

  -- B. authenticated: must NOT hold TRUNCATE on any Orvian table.
  foreach tbl in array expected loop
    if has_table_privilege('authenticated', 'public.' || tbl, 'TRUNCATE') then
      problems := problems || ('authenticated has TRUNCATE on public.' || tbl);
    end if;
  end loop;

  -- E. account_id immutability: function exists and returns trigger.
  if not exists (
    select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
    where ns.nspname = 'public' and pr.proname = 'guard_account_id_immutable'
      and pr.prorettype = 'trigger'::regtype
  ) then
    problems := problems || 'public.guard_account_id_immutable() must exist and return trigger';
  end if;

  -- E. account_id immutability triggers: BEFORE UPDATE FOR EACH ROW, enabled,
  -- and calling public.guard_account_id_immutable().
  foreach item in array array[
    'public.projects:projects_account_immutable',
    'public.tasks:tasks_account_immutable',
    'public.events:events_account_immutable',
    'public.habits:habits_account_immutable',
    'public.habit_logs:habit_logs_account_immutable',
    'public.notes:notes_account_immutable',
    'public.dashboard_preferences:dashboard_preferences_account_immutable',
    'public.goals:goals_account_immutable',
    'public.journal_entries:journal_entries_account_immutable',
    'public.custom_modules:custom_modules_account_immutable',
    'public.files:files_account_immutable',
    'public.activity_logs:activity_logs_account_immutable',
    'public.integration_settings:integration_settings_account_immutable'
  ] loop
    if not exists (
      select 1
      from pg_trigger tg
      join pg_class rel on rel.oid = tg.tgrelid
      join pg_namespace ns on ns.oid = rel.relnamespace
      join pg_proc pr on pr.oid = tg.tgfoid
      join pg_namespace pn on pn.oid = pr.pronamespace
      where ns.nspname::text || '.' || rel.relname::text = split_part(item, ':', 1)
        and tg.tgname = split_part(item, ':', 2)
        and not tg.tgisinternal
        and tg.tgenabled <> 'D'
        and (tg.tgtype::int & 2) <> 0
        and (tg.tgtype::int & 1) <> 0
        and (tg.tgtype::int & 16) <> 0
        and pn.nspname = 'public'
        and pr.proname = 'guard_account_id_immutable'
    ) then
      problems := problems || ('account_id guard ' || split_part(item, ':', 2) || ' on ' || split_part(item, ':', 1) || ' must be an enabled BEFORE UPDATE FOR EACH ROW trigger calling public.guard_account_id_immutable()');
    end if;
  end loop;

  -- Strengthened inventory and account_id guard checks.
  if array_length(expected_triggers, 1) is distinct from 44 then
    problems := problems || ('expected_triggers must contain 44 entries');
  end if;
  if array_length(expected_functions, 1) is distinct from 12 then
    problems := problems || ('expected_functions must contain 12 entries');
  end if;
  if exists (
    select 1
    from unnest(expected_triggers) as u(value)
    group by value
    having count(*) > 1
  ) then
    problems := problems || ('expected_triggers contains duplicate entries');
  end if;

  if exists (
    select 1
    from unnest(expected_functions) as u(value)
    group by value
    having count(*) > 1
  ) then
    problems := problems || ('expected_functions contains duplicate entries');
  end if;

  if not exists (
    select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
    where ns.nspname = 'public' and pr.proname = 'guard_account_id_immutable'
      and pr.prorettype = 'trigger'::regtype
  ) then
    problems := problems || ('public.guard_account_id_immutable() must return trigger');
  end if;
  if not exists (
    select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
    where ns.nspname = 'public' and pr.proname = 'guard_account_id_immutable'
      and pr.prosecdef = false and pr.proconfig @> array['search_path=public']
  ) then
    problems := problems || ('public.guard_account_id_immutable() must be SECURITY INVOKER with search_path=public');
  end if;
  if has_function_privilege('anon', 'public.guard_account_id_immutable()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.guard_account_id_immutable()', 'EXECUTE') then
    problems := problems || ('anon or authenticated has EXECUTE on public.guard_account_id_immutable()');
  end if;
  if (
    select count(*) from pg_trigger tg
    join pg_class rel on rel.oid = tg.tgrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where not tg.tgisinternal
      and tg.tgenabled <> 'D'
      and tg.tgfoid = 'public.guard_account_id_immutable()'::regprocedure
      and (tg.tgtype::int & 2) <> 0
      and (tg.tgtype::int & 1) <> 0
      and (tg.tgtype::int & 16) <> 0
      and ns.nspname::text || '.' || rel.relname::text || ':' || tg.tgname::text in (
        'public.projects:projects_account_immutable',
        'public.tasks:tasks_account_immutable',
        'public.events:events_account_immutable',
        'public.habits:habits_account_immutable',
        'public.habit_logs:habit_logs_account_immutable',
        'public.notes:notes_account_immutable',
        'public.dashboard_preferences:dashboard_preferences_account_immutable',
        'public.goals:goals_account_immutable',
        'public.journal_entries:journal_entries_account_immutable',
        'public.custom_modules:custom_modules_account_immutable',
        'public.files:files_account_immutable',
        'public.activity_logs:activity_logs_account_immutable',
        'public.integration_settings:integration_settings_account_immutable'
      )
  ) is distinct from 13 then
    problems := problems || ('the 13 account_id guard triggers must be enabled BEFORE UPDATE FOR EACH ROW triggers calling public.guard_account_id_immutable()');
  end if;

  -- F. Catalog inventory: each expected function exists exactly once in public (no overloads).
  foreach fn in array expected_functions loop
    if (
      select count(*) from pg_proc pr
      join pg_namespace ns on ns.oid = pr.pronamespace
      where ns.nspname = 'public' and pr.proname = fn
    ) is distinct from 1 then
      problems := problems || ('public.' || fn || '() must exist exactly once (overloads or duplicates found)');
    end if;
  end loop;

  -- F. Exactly 8 expected functions are SECURITY DEFINER; the listed ones match.
  if (
    select count(*) from pg_proc pr
    join pg_namespace ns on ns.oid = pr.pronamespace
    where ns.nspname = 'public' and pr.prosecdef and pr.proname = any(expected_functions)
  ) is distinct from 8 then
    problems := problems || ('exactly 8 expected public functions must be SECURITY DEFINER');
  end if;

  foreach fn in array definer_functions loop
    if not exists (
      select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
      where ns.nspname = 'public' and pr.proname = fn and pr.prosecdef
    ) then
      problems := problems || ('public.' || fn || '() must be SECURITY DEFINER');
    end if;
  end loop;

  foreach fn in array array['settings_contain_secret_keys', 'touch_updated_at', 'sync_task_completion', 'guard_account_id_immutable'] loop
    if exists (
      select 1 from pg_proc pr join pg_namespace ns on ns.oid = pr.pronamespace
      where ns.nspname = 'public' and pr.proname = fn and pr.prosecdef
    ) then
      problems := problems || ('public.' || fn || '() must be SECURITY INVOKER');
    end if;
  end loop;

  if array_length(problems, 1) is not null then
    raise exception 'Orvian migration self-check failed (% problem(s)): %',
      array_length(problems, 1), array_to_string(problems, '; ');
  end if;

  raise notice 'Orvian migration self-check passed: % tables with RLS and policies, % triggers, % functions, privileges verified.',
    array_length(expected, 1), array_length(expected_triggers, 1), array_length(expected_functions, 1);
end;
$$;
