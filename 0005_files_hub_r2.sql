-- Migration 0005 (revision 2): Files Hub database and Storage foundation (Stage C3)
-- Supersedes 0005_files_hub.sql and 0005_files_hub_r1.sql for review. Run ONLY ONE of the three files.
-- Additive and rerunnable. Nothing existing is dropped, renamed or re-permissioned.
-- Review, then run manually in the Supabase SQL editor. The app never runs this file.
-- Requires PostgreSQL 15+ (column-list ON DELETE SET NULL) and migrations 0001 and 0002.
-- Does NOT change the existing files_select, files_insert, files_update or files_delete policies.
-- R2 changes: a folder with child folders cannot be deleted (no action on the parent foreign key);
-- storage path structure is validated in every storage policy; folder cycle guard takes an account lock.

-- ============================================================
-- 1. Folders: file_folders (account-scoped, nestable later)
-- ============================================================
-- parent_id is NULL for root folders. The composite foreign key keeps every parent in the same account.
-- Deleting a folder that still has child folders is rejected (NO ACTION). Deleting an empty folder
-- sets its files' folder_id to NULL (see section 2). No file is deleted.
create table if not exists public.file_folders (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  parent_id uuid,
  name text not null check (char_length(name) between 1 and 120 and name = btrim(name)),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint file_folders_scope_uidx unique (id, account_id),
  constraint file_folders_parent_fk foreign key (parent_id, account_id)
    references public.file_folders (id, account_id) on delete no action
);

-- Rerun safety: if an earlier revision created the constraint with SET NULL, replace it with NO ACTION.
alter table public.file_folders drop constraint if exists file_folders_parent_fk;
alter table public.file_folders add constraint file_folders_parent_fk
  foreign key (parent_id, account_id)
  references public.file_folders (id, account_id) on delete no action;

-- Unique name per account and parent (root folders use the nil UUID as the parent key). Case-insensitive.
create unique index if not exists file_folders_name_uidx
  on public.file_folders (account_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index if not exists file_folders_tree_idx on public.file_folders (account_id, parent_id);

-- Rejects a parent that is the folder itself or one of its descendants (no cycles).
-- Takes a transaction-scoped advisory lock per account, so two concurrent moves in the same account
-- are serialised and cannot each miss the other's change. Root moves (parent_id NULL) take no lock.
-- Runs as the caller, so RLS limits the walk to the caller's account. Parents are same-account by the foreign key.
create or replace function public.guard_file_folder_cycle()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.parent_id is null then
    return new;
  end if;
  if new.parent_id = new.id then
    raise exception 'A folder cannot be placed inside itself' using errcode = 'check_violation';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('file_folders:' || new.account_id::text, 0));
  if exists (
    with recursive ancestors(id, parent_id) as (
      select f.id, f.parent_id from public.file_folders f where f.id = new.parent_id
      union
      select f.id, f.parent_id from public.file_folders f join ancestors a on f.id = a.parent_id
    )
    select 1 from ancestors where id = new.id
  ) then
    raise exception 'A folder cannot be moved inside its own subfolder' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_file_folder_cycle() from public, anon, authenticated;

drop trigger if exists file_folders_touch on public.file_folders;
create trigger file_folders_touch before update on public.file_folders
  for each row execute function public.touch_updated_at();
drop trigger if exists file_folders_creator_immutable on public.file_folders;
create trigger file_folders_creator_immutable before update on public.file_folders
  for each row execute function public.guard_creator_immutable('created_by');
drop trigger if exists file_folders_account_immutable on public.file_folders;
create trigger file_folders_account_immutable before update on public.file_folders
  for each row execute function public.guard_account_id_immutable();
drop trigger if exists file_folders_cycle_guard on public.file_folders;
create trigger file_folders_cycle_guard before insert or update of parent_id on public.file_folders
  for each row execute function public.guard_file_folder_cycle();

-- Folders are shared within an account, like files: any active member can work with them.
alter table public.file_folders enable row level security;
drop policy if exists file_folders_select on public.file_folders;
create policy file_folders_select on public.file_folders
  for select to authenticated
  using (public.is_account_member(account_id));
drop policy if exists file_folders_insert on public.file_folders;
create policy file_folders_insert on public.file_folders
  for insert to authenticated
  with check (public.is_account_member(account_id) and (created_by is null or created_by = auth.uid()));
drop policy if exists file_folders_update on public.file_folders;
create policy file_folders_update on public.file_folders
  for update to authenticated
  using (public.is_account_member(account_id))
  with check (public.is_account_member(account_id));
drop policy if exists file_folders_delete on public.file_folders;
create policy file_folders_delete on public.file_folders
  for delete to authenticated
  using (public.is_account_member(account_id));

-- Least privilege: the four DML rights that RLS then filters. No TRUNCATE for client roles.
revoke all on table public.file_folders from public, anon;
grant select, insert, update, delete on table public.file_folders to authenticated;
revoke truncate on table public.file_folders from public, anon, authenticated;

-- ============================================================
-- 2. Files table enhancements (existing rows are preserved)
-- ============================================================
-- folder_id: NULL means the root. Deleting an empty folder sets folder_id to NULL on its files. No file is deleted.
alter table public.files add column if not exists folder_id uuid;
alter table public.files add column if not exists is_starred boolean not null default false;
-- file_type: a coarse category used for filters. Existing rows default to 'other' and are mapped below.
alter table public.files add column if not exists file_type text not null default 'other';

-- Drop and re-add keeps this rerunnable. The constraint only references the same-account folder.
alter table public.files drop constraint if exists files_folder_scope_fk;
alter table public.files add constraint files_folder_scope_fk
  foreign key (folder_id, account_id) references public.file_folders (id, account_id) on delete set null (folder_id);

alter table public.files drop constraint if exists files_file_type_check;
alter table public.files add constraint files_file_type_check
  check (file_type in ('image', 'pdf', 'document', 'spreadsheet', 'presentation', 'text', 'other'));

-- Map existing rows from mime_type. Only rows still set to 'other' with a known MIME type are changed, so reruns are safe.
update public.files set file_type = case
    when mime_type in ('image/jpeg', 'image/png', 'image/webp') then 'image'
    when mime_type = 'application/pdf' then 'pdf'
    when mime_type in ('application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/rtf') then 'document'
    when mime_type in ('application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv') then 'spreadsheet'
    when mime_type in ('application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation') then 'presentation'
    when mime_type = 'text/plain' then 'text'
    else 'other'
  end
where file_type = 'other'
  and mime_type in (
    'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/rtf',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'text/plain'
  );

-- Indexes for folder listing, starred view and type filters. Existing files indexes are kept.
create index if not exists files_folder_name_idx on public.files (account_id, folder_id, name);
create index if not exists files_starred_idx on public.files (account_id, created_at desc) where is_starred;
create index if not exists files_type_idx on public.files (account_id, file_type, created_at desc);

-- files_select, files_insert, files_update and files_delete (0001) already apply to the new columns.
-- Rename, star and move use files_update, which allows any active account member. Folder_id is checked
-- against the same account by the foreign key above.

-- ============================================================
-- 3. Private Storage bucket: files
-- ============================================================
-- Object path: <account_id>/<client-generated uuid>/<sanitised filename>
-- Private bucket: no public URLs. Downloads and previews use short-lived signed URLs created by the signed-in member.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('files', 'files', false, 52428800,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'image/jpeg',
    'image/png',
    'image/webp'
  ])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Returns true only for the expected structure: <account uuid>/<upload uuid>/<filename>.
-- The filename must be non-empty and must not be '.' or '..'. Splitting on '/' keeps the check exact.
create or replace function public.files_storage_path_valid(p_name text)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(
    array_length(string_to_array(p_name, '/'), 1) = 3
    and (string_to_array(p_name, '/'))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (string_to_array(p_name, '/'))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and length((string_to_array(p_name, '/'))[3]) > 0
    and (string_to_array(p_name, '/'))[3] not in ('.', '..'),
    false
  )
$$;

revoke execute on function public.files_storage_path_valid(text) from public, anon;
grant execute on function public.files_storage_path_valid(text) to authenticated;

-- Returns the account UUID from the first path segment, or NULL when the path is not valid.
-- The cast only runs after files_storage_path_valid() has returned true.
create or replace function public.files_storage_account(p_name text)
returns uuid
language sql
stable
security invoker
set search_path = public
as $$
  select case
    when public.files_storage_path_valid(p_name)
      then ((string_to_array(p_name, '/'))[1])::uuid
  end
$$;

revoke execute on function public.files_storage_account(text) from public, anon;
grant execute on function public.files_storage_account(text) to authenticated;

-- Storage access rules. Each one requires a valid path structure AND a member of that account.
-- Read: the caller must be a member AND a files row for this exact object must exist in that account.
--   A files row can only point at a path, so a row cannot grant access to another account's object.
-- Insert: a member may upload into its own account folder. The metadata row is written after the upload.
-- Delete: a member may remove objects in its own account folder (used for cleanup of failed uploads and deletes).
-- No update policy: files are never overwritten (upsert is off), and renames change only files.name.
-- No public access is granted anywhere.
drop policy if exists files_objects_select on storage.objects;
create policy files_objects_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'files'
    and public.files_storage_path_valid(storage.objects.name)
    and public.is_account_member(public.files_storage_account(storage.objects.name))
    and exists (
      select 1 from public.files f
      where f.storage_path = storage.objects.name
        and f.account_id = public.files_storage_account(storage.objects.name)
    )
  );

drop policy if exists files_objects_insert on storage.objects;
create policy files_objects_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'files'
    and public.files_storage_path_valid(storage.objects.name)
    and public.is_account_member(public.files_storage_account(storage.objects.name))
  );

drop policy if exists files_objects_delete on storage.objects;
create policy files_objects_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'files'
    and public.files_storage_path_valid(storage.objects.name)
    and public.is_account_member(public.files_storage_account(storage.objects.name))
  );
