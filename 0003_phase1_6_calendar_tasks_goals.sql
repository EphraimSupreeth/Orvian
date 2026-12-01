-- =====================================================================
-- Orvian Phase 1.6, Stage A: Calendar (events), Tasks and Goals schema.
-- Requires 0001_phase1_2_foundation.sql. Does not touch 0002.
-- Non-destructive and safe to re-run:
--   * ADD COLUMN IF NOT EXISTS only adds missing columns; no column is dropped or retyped.
--   * Existing rows are kept. New columns are nullable or have a default.
--   * Constraints are dropped by name if present, then re-added. Existing rows
--     are checked by the re-add, so a failure here means bad data, not a schema clash.
--   * Policies are dropped by name and re-created with the same names.
-- Review before running. Do not run it automatically.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Calendar: public.events
-- Existing columns (0001): id, account_id, title, location, starts_at, ends_at,
-- created_by, created_at, updated_at, with ends_at >= starts_at.
-- Added: description, all_day, category, color.
-- ---------------------------------------------------------------------

alter table public.events add column if not exists description text;
alter table public.events add column if not exists all_day boolean not null default false;
alter table public.events add column if not exists category text;
alter table public.events add column if not exists color text;

alter table public.events drop constraint if exists events_description_check;
alter table public.events add constraint events_description_check
  check (description is null or char_length(description) <= 5000);

alter table public.events drop constraint if exists events_category_check;
alter table public.events add constraint events_category_check
  check (category is null or char_length(category) between 1 and 60);

alter table public.events drop constraint if exists events_color_check;
alter table public.events add constraint events_color_check
  check (color is null or color ~ '^#[0-9A-Fa-f]{6}$');

-- End-time rules for Stage B (documentation only; no schema change).
-- Timed events (all_day = false):
--   * ends_at NULL means an instant at starts_at.
--   * Effective end = coalesce(ends_at, starts_at).
-- All-day events (all_day = true):
--   * starts_at is local midnight of the first day.
--   * ends_at is local midnight of the day AFTER the last day (exclusive). A single day
--     therefore has ends_at = starts_at + 1 day.
--   * ends_at NULL means a single day: effective end = starts_at + 1 day.
-- Conditional effective-end expression for Stage B queries:
--   case when all_day then coalesce(ends_at, starts_at + interval '1 day')
--        else coalesce(ends_at, starts_at) end
-- Overlap for a window [from, to). An instant event exactly at from is included:
--   starts_at < to
--   and (eff_end > from or (eff_end = starts_at and starts_at >= from))
--   where eff_end is the expression above. The second branch covers instant events
--   (ends_at NULL or ends_at = starts_at) that start at or after from.
-- Index note: (account_id, starts_at) serves the starts_at < to bound. The index on
--   (account_id, ends_at) does not serve coalesce(); it is kept for ordinary end-date filters.
create index if not exists events_account_end_idx on public.events (account_id, ends_at);
create index if not exists events_account_category_idx on public.events (account_id, category);

-- ---------------------------------------------------------------------
-- 2. Tasks: public.tasks
-- Existing columns (0001): id, account_id, project_id, title, description, priority
-- ('low','medium','high'), done, due_at, completed_at, created_by, timestamps.
-- Added: category. Completion is kept consistent by the sync_task_completion trigger.
-- ---------------------------------------------------------------------

alter table public.tasks add column if not exists category text;

alter table public.tasks drop constraint if exists tasks_category_check;
alter table public.tasks add constraint tasks_category_check
  check (category is null or char_length(category) between 1 and 60);

-- Preflight (read-only, run by hand BEFORE executing this migration on a database with existing tasks).
-- Lists rows that tasks_completion_consistent would reject. Expected result: zero rows.
--   select id, account_id, done, completed_at from public.tasks
--   where (done and completed_at is null) or (not done and completed_at is not null);
-- If rows are returned, the re-add of this constraint fails. This migration does not backfill;
-- decide how to correct those rows first. A done task with NULL completed_at also blocks later
-- updates, because sync_task_completion keeps the stored NULL while done stays true.
alter table public.tasks drop constraint if exists tasks_completion_consistent;
alter table public.tasks add constraint tasks_completion_consistent
  check ((done and completed_at is not null) or (not done and completed_at is null));

create index if not exists tasks_account_category_idx on public.tasks (account_id, category);
-- Overdue and upcoming open tasks.
create index if not exists tasks_account_open_due_idx on public.tasks (account_id, due_at) where done = false;

-- ---------------------------------------------------------------------
-- 3. Goals: public.goals
-- Existing columns (0001): id, account_id, project_id, title, description, target_date,
-- progress (0-100), status ('active','achieved','abandoned'), created_by, timestamps.
-- Added: archived_at (archive is a timestamp, so status values stay unchanged).
-- ---------------------------------------------------------------------

alter table public.goals add column if not exists archived_at timestamptz;

create index if not exists goals_account_archived_idx on public.goals (account_id, archived_at);

-- Target for the composite foreign key from goal_milestones: a goal and its account must match.
-- Rerun-safe: the constraint is never dropped (goal_milestones depends on it, and CASCADE is not used).
-- It is added only when missing. If a constraint with this name exists but has a different
-- definition, the migration stops so the difference can be reviewed by hand.
do $$
declare
  existing_def text;
  existing_type "char";
begin
  select c.contype, pg_get_constraintdef(c.oid)
    into existing_type, existing_def
  from pg_constraint c
  join pg_class rel on rel.oid = c.conrelid
  join pg_namespace ns on ns.oid = rel.relnamespace
  where ns.nspname = 'public'
    and rel.relname = 'goals'
    and c.conname = 'goals_id_account_key';

  if existing_def is null then
    alter table public.goals add constraint goals_id_account_key unique (id, account_id);
  elsif existing_type <> 'u' or existing_def <> 'UNIQUE (id, account_id)' then
    raise exception 'goals_id_account_key exists with an unexpected definition: % (type %). Review it manually; this migration will not drop it.',
      existing_def, existing_type
      using errcode = 'duplicate_object';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Milestones: new table public.goal_milestones (no existing table, so nothing is duplicated)
-- ---------------------------------------------------------------------

create table if not exists public.goal_milestones (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  goal_id uuid not null,
  title text not null check (char_length(title) between 1 and 200),
  due_date date,
  completed_at timestamptz,
  sort_order integer not null default 0 check (sort_order >= 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Composite key: a milestone's account must be the goal's account. Enforced by the database,
  -- not only by RLS. Deleting the goal removes its milestones.
  constraint goal_milestones_goal_account_fk
    foreign key (goal_id, account_id) references public.goals (id, account_id) on delete cascade
);

create index if not exists goal_milestones_goal_idx on public.goal_milestones (goal_id, sort_order);
create index if not exists goal_milestones_account_due_idx on public.goal_milestones (account_id, due_date);

-- Triggers: reuse the shared functions from 0001 (touch, creator immutability, account immutability).
drop trigger if exists goal_milestones_touch on public.goal_milestones;
create trigger goal_milestones_touch before update on public.goal_milestones
  for each row execute function public.touch_updated_at();

drop trigger if exists goal_milestones_creator_immutable on public.goal_milestones;
create trigger goal_milestones_creator_immutable before update on public.goal_milestones
  for each row execute function public.guard_creator_immutable('created_by');

drop trigger if exists goal_milestones_account_immutable on public.goal_milestones;
create trigger goal_milestones_account_immutable before update on public.goal_milestones
  for each row execute function public.guard_account_id_immutable();

-- ---------------------------------------------------------------------
-- 5. Row Level Security. Same membership model as 0001: a member of the account can read and write.
-- The helper public.is_account_member() is security definer and reads account_members with the
-- caller's uid. Insert and update also check the creator and the goal's account.
-- ---------------------------------------------------------------------

alter table public.goal_milestones enable row level security;

drop policy if exists goal_milestones_select on public.goal_milestones;
create policy goal_milestones_select on public.goal_milestones
  for select to authenticated
  using (public.is_account_member(account_id));

drop policy if exists goal_milestones_insert on public.goal_milestones;
create policy goal_milestones_insert on public.goal_milestones
  for insert to authenticated
  with check (
    public.is_account_member(account_id)
    and (created_by is null or created_by = auth.uid())
  );

drop policy if exists goal_milestones_update on public.goal_milestones;
create policy goal_milestones_update on public.goal_milestones
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));

drop policy if exists goal_milestones_delete on public.goal_milestones;
create policy goal_milestones_delete on public.goal_milestones
  for delete to authenticated
  using (public.is_account_member(account_id));

-- ---------------------------------------------------------------------
-- 6. Privileges. Clients get no anon access and no TRUNCATE.
-- ---------------------------------------------------------------------

revoke all on table public.goal_milestones from public, anon;
revoke truncate on table public.goal_milestones from authenticated;
grant select, insert, update, delete on table public.goal_milestones to authenticated;

-- ---------------------------------------------------------------------
-- 7. Self-check. Read-only. Fails with a clear message if anything is missing.
-- ---------------------------------------------------------------------

do $$
declare
  problems text[] := array[]::text[];
  col text;
begin
  foreach col in array array['description', 'all_day', 'category', 'color'] loop
    if not exists (select 1 from information_schema.columns
                   where table_schema = 'public' and table_name = 'events' and column_name = col) then
      problems := problems || ('events.' || col || ' missing');
    end if;
  end loop;

  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'tasks' and column_name = 'category') then
    problems := problems || 'tasks.category missing';
  end if;

  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'goals' and column_name = 'archived_at') then
    problems := problems || 'goals.archived_at missing';
  end if;

  if not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
                 where n.nspname = 'public' and c.relname = 'goal_milestones' and c.relrowsecurity) then
    problems := problems || 'goal_milestones: RLS not enabled';
  end if;

  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'goal_milestones') <> 4 then
    problems := problems || 'goal_milestones: expected 4 policies';
  end if;

  if has_table_privilege('anon', 'public.goal_milestones', 'SELECT') then
    problems := problems || 'anon has SELECT on goal_milestones';
  end if;

  if array_length(problems, 1) is not null then
    raise exception 'Orvian 0003 self-check failed: %', array_to_string(problems, '; ');
  end if;

  raise notice 'Orvian 0003 self-check passed.';
end;
$$;
