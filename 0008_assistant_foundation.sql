-- Migration 0008: AI Life Assistant foundation (Stage 1)
-- Adds conversation and message storage for the assistant, per-user journal AI consent, and two database
-- functions that save each chat exchange atomically (idempotent, serialised per conversation).
-- Additive and rerunnable. Nothing existing is dropped, renamed or re-permissioned.
-- Does not modify any existing table, policy, grant or function.
-- Review, then run manually in the Supabase SQL editor. The app never runs this file.
-- Note: this file has not been applied yet. If it was applied in an earlier revision, re-run the
-- functions and the consent table changes by hand instead of relying on the 'if not exists' clauses.
-- Rollback (manual, destructive, only if the feature is abandoned): drop the assistant functions,
-- drop triggers, then the four tables and public.assistant_guard_scope_immutable(). This deletes all
-- assistant conversations, messages, consents and request claims.
--
-- Relies on existing objects from 0001: public.accounts, public.account_members, public.is_account_member(uuid)
-- (security definer, search_path public, authorises on auth.uid()) and public.touch_updated_at().

-- ---------------------------------------------------------------------
-- 1. Conversations
-- ---------------------------------------------------------------------

create table if not exists public.assistant_conversations (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New conversation' check (char_length(btrim(title)) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Composite key: a message can only reference a conversation with the same account and author.
create unique index if not exists assistant_conversations_scope_uidx
  on public.assistant_conversations (id, account_id, user_id);

create index if not exists assistant_conversations_owner_idx
  on public.assistant_conversations (account_id, user_id, updated_at desc);

-- ---------------------------------------------------------------------
-- 2. Messages
-- ---------------------------------------------------------------------

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  account_id uuid not null,
  user_id uuid not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(btrim(content)) between 1 and 8000),
  -- Client-generated key for one chat request. Shared by the user and assistant rows of that exchange.
  request_id uuid,
  created_at timestamptz not null default now(),
  -- The composite key ties account and author to the conversation. Deleting the conversation removes its messages.
  constraint assistant_messages_conversation_fk
    foreign key (conversation_id, account_id, user_id)
    references public.assistant_conversations (id, account_id, user_id) on delete cascade
);

create index if not exists assistant_messages_conversation_idx
  on public.assistant_messages (conversation_id, created_at);

-- Idempotency: one saved exchange per user, account and request. A duplicate insert is rejected by the database.
create unique index if not exists assistant_messages_request_uidx
  on public.assistant_messages (account_id, user_id, request_id, role)
  where request_id is not null;

-- ---------------------------------------------------------------------
-- 3. Journal AI consent (explicit, per user and account, default FALSE)
-- ---------------------------------------------------------------------
-- Three unambiguous states, enforced by the check constraint:
--   never granted: journal_access = false, granted_at is null,     revoked_at is null
--   granted:       journal_access = true,  granted_at is not null, revoked_at is null
--   revoked:       journal_access = false, granted_at is not null or null, revoked_at is not null
-- Granting again sets granted_at to the new time and clears revoked_at.

create table if not exists public.assistant_journal_consents (
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  journal_access boolean not null default false,
  granted_at timestamptz,
  revoked_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (account_id, user_id),
  constraint assistant_journal_consents_state_check check (
    (journal_access = true and granted_at is not null and revoked_at is null)
    or
    (journal_access = false and (granted_at is null or revoked_at is not null))
  )
);

-- ---------------------------------------------------------------------
-- 4. Triggers
-- ---------------------------------------------------------------------

-- Owner scope (account and user) of assistant rows can never change after insert.
create or replace function public.assistant_guard_scope_immutable()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.account_id is distinct from old.account_id or new.user_id is distinct from old.user_id then
    raise exception 'account and user of % cannot be changed', tg_table_name
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

revoke execute on function public.assistant_guard_scope_immutable() from public, anon, authenticated;

drop trigger if exists assistant_conversations_touch on public.assistant_conversations;
create trigger assistant_conversations_touch before update on public.assistant_conversations
  for each row execute function public.touch_updated_at();

drop trigger if exists assistant_conversations_scope_immutable on public.assistant_conversations;
create trigger assistant_conversations_scope_immutable before update on public.assistant_conversations
  for each row execute function public.assistant_guard_scope_immutable();

drop trigger if exists assistant_messages_scope_immutable on public.assistant_messages;
create trigger assistant_messages_scope_immutable before update on public.assistant_messages
  for each row execute function public.assistant_guard_scope_immutable();

drop trigger if exists assistant_journal_consents_touch on public.assistant_journal_consents;
create trigger assistant_journal_consents_touch before update on public.assistant_journal_consents
  for each row execute function public.touch_updated_at();

drop trigger if exists assistant_journal_consents_scope_immutable on public.assistant_journal_consents;
create trigger assistant_journal_consents_scope_immutable before update on public.assistant_journal_consents
  for each row execute function public.assistant_guard_scope_immutable();

-- ---------------------------------------------------------------------
-- 5. Row Level Security
-- ---------------------------------------------------------------------

alter table public.assistant_conversations enable row level security;
alter table public.assistant_messages enable row level security;
alter table public.assistant_journal_consents enable row level security;

-- Personal data: only the owner, and only while still a member of the account.
-- Same rule as dashboard_preferences and journal_entries.
drop policy if exists assistant_conversations_own on public.assistant_conversations;
create policy assistant_conversations_own on public.assistant_conversations
  for all to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));

-- Messages: read and append only. Messages are never edited. They are removed by cascade with their conversation.
drop policy if exists assistant_messages_select_own on public.assistant_messages;
create policy assistant_messages_select_own on public.assistant_messages
  for select to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists assistant_messages_insert_own on public.assistant_messages;
create policy assistant_messages_insert_own on public.assistant_messages
  for insert to authenticated
  with check (user_id = auth.uid() and public.is_account_member(account_id));

drop policy if exists assistant_journal_consents_own on public.assistant_journal_consents;
create policy assistant_journal_consents_own on public.assistant_journal_consents
  for all to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id))
  with check (user_id = auth.uid() and public.is_account_member(account_id));

-- ---------------------------------------------------------------------
-- 6. Privileges (explicit, same pattern as 0001: no anon, no PUBLIC, no TRUNCATE)
-- ---------------------------------------------------------------------

revoke all on table
  public.assistant_conversations, public.assistant_messages, public.assistant_journal_consents
from public, anon;

grant select, insert, update, delete on table public.assistant_conversations to authenticated;
-- No UPDATE or DELETE on messages: they are immutable for clients.
grant select, insert on table public.assistant_messages to authenticated;
grant select, insert, update, delete on table public.assistant_journal_consents to authenticated;

revoke truncate on table
  public.assistant_conversations, public.assistant_messages, public.assistant_journal_consents
from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 7. Save functions (idempotent, atomic, serialised per conversation)
-- ---------------------------------------------------------------------
-- Both functions are SECURITY INVOKER: they run as the caller, so RLS on the tables applies.
-- They take no user ID from the caller. The user is always auth.uid().

-- Returns the exchange saved for this request, or null if none exists.
create or replace function public.assistant_request_replay(p_account_id uuid, p_request_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select case when exists (
    select 1 from public.assistant_messages m
    where m.account_id = p_account_id and m.user_id = auth.uid()
      and m.request_id = p_request_id and m.role = 'user'
  ) then jsonb_build_object(
    'conversation', (
      select jsonb_build_object('id', c.id, 'title', c.title, 'created_at', c.created_at, 'updated_at', c.updated_at)
      from public.assistant_conversations c
      where c.id = (
        select m.conversation_id from public.assistant_messages m
        where m.account_id = p_account_id and m.user_id = auth.uid()
          and m.request_id = p_request_id and m.role = 'user'
      )
    ),
    'messages', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', x.id, 'role', x.role, 'content', x.content, 'created_at', x.created_at
      ) order by x.created_at, x.id), '[]'::jsonb)
      from public.assistant_messages x
      where x.account_id = p_account_id and x.user_id = auth.uid() and x.request_id = p_request_id
    )
  ) end
$$;

-- Saves one exchange (user message and assistant reply) in a single transaction.
-- p_conversation_id null: creates the conversation in the same transaction, so no empty conversation can be left.
-- p_expected_last_id: the newest message id the caller based its context on. If a newer message exists, the save
--   is refused with SQLSTATE 40001 so the reply is never stored out of order.
-- Concurrent writers to one conversation are serialised by a transaction-scoped advisory lock.
-- A duplicate request_id returns the saved exchange and writes nothing.
create or replace function public.assistant_save_exchange(
  p_account_id uuid,
  p_request_id uuid,
  p_conversation_id uuid,
  p_expected_last_id uuid,
  p_title text,
  p_user_content text,
  p_assistant_content text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.assistant_conversations%rowtype;
  v_last uuid;
  v_t timestamptz := clock_timestamp();
  v_replay jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.is_account_member(p_account_id) then
    raise exception 'not a member of this account' using errcode = '42501';
  end if;

  v_replay := public.assistant_request_replay(p_account_id, p_request_id);
  if v_replay is not null then
    return v_replay;
  end if;

  begin
    if p_conversation_id is null then
      insert into public.assistant_conversations (account_id, user_id, title)
        values (p_account_id, v_uid, p_title)
        returning * into v_conv;
    else
      perform pg_advisory_xact_lock(hashtextextended(p_conversation_id::text, 0));
      select * into v_conv from public.assistant_conversations c
        where c.id = p_conversation_id and c.account_id = p_account_id and c.user_id = v_uid;
      if not found then
        raise exception 'conversation not found' using errcode = 'PZ002';
      end if;
      select m.id into v_last from public.assistant_messages m
        where m.conversation_id = p_conversation_id
        order by m.created_at desc, m.id desc limit 1;
      if v_last is distinct from p_expected_last_id then
        raise exception 'conversation changed' using errcode = '40001';
      end if;
    end if;

    insert into public.assistant_messages (conversation_id, account_id, user_id, role, content, request_id, created_at)
      values (v_conv.id, p_account_id, v_uid, 'user', p_user_content, p_request_id, v_t);
    insert into public.assistant_messages (conversation_id, account_id, user_id, role, content, request_id, created_at)
      values (v_conv.id, p_account_id, v_uid, 'assistant', p_assistant_content, p_request_id, v_t + interval '1 millisecond');

    -- Bumped only after both messages are written, in the same transaction.
    update public.assistant_conversations set updated_at = clock_timestamp() where id = v_conv.id;

    return public.assistant_request_replay(p_account_id, p_request_id);
  exception when unique_violation then
    -- A concurrent duplicate of this request committed first. Its exchange is returned. This block's writes are rolled back.
    v_replay := public.assistant_request_replay(p_account_id, p_request_id);
    if v_replay is null then
      raise;
    end if;
    return v_replay;
  end;
end;
$$;

revoke all on function public.assistant_request_replay(uuid, uuid) from public, anon;
-- assistant_save_exchange is internal: it is reached only from assistant_complete_exchange (definer, owner rights).
-- Clients never call it directly, so no client path can write messages without holding a claim.
revoke all on function public.assistant_save_exchange(uuid, uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.assistant_request_replay(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 7b. Request claims (one model call per requestId, processing lease, bounded retries)
-- ---------------------------------------------------------------------
-- One row per (account, user, request_id). Written only through the three claim functions below.
--   processing: claimed by one worker. claim_token and lease_expires_at are set. An expired lease lets a retry take over.
--   completed:  the exchange is saved in the same transaction. conversation_id is set. No token or lease.
--   failed:     the last attempt failed and nothing was saved. The same request_id may claim again, up to 3 attempts.
-- Clients can read only their own rows. Clients have NO insert, update or delete grant on this table: claim state,
-- tokens, attempts and lease timestamps are written only by the three SECURITY DEFINER claim functions below.

create table if not exists public.assistant_chat_requests (
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  status text not null check (status in ('processing', 'completed', 'failed')),
  claim_token uuid,
  attempts integer not null default 0 check (attempts between 0 and 10),
  lease_expires_at timestamptz,
  conversation_id uuid,
  last_error_code text check (last_error_code is null or char_length(last_error_code) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_id, user_id, request_id),
  constraint assistant_chat_requests_state_check check (
    (status = 'processing' and claim_token is not null and lease_expires_at is not null)
    or (status = 'completed' and claim_token is null and lease_expires_at is null and conversation_id is not null)
    or (status = 'failed' and claim_token is null and lease_expires_at is null)
  )
);

drop trigger if exists assistant_chat_requests_touch on public.assistant_chat_requests;
create trigger assistant_chat_requests_touch before update on public.assistant_chat_requests
  for each row execute function public.touch_updated_at();

drop trigger if exists assistant_chat_requests_scope_immutable on public.assistant_chat_requests;
create trigger assistant_chat_requests_scope_immutable before update on public.assistant_chat_requests
  for each row execute function public.assistant_guard_scope_immutable();

alter table public.assistant_chat_requests enable row level security;

drop policy if exists assistant_chat_requests_own on public.assistant_chat_requests;
drop policy if exists assistant_chat_requests_select_own on public.assistant_chat_requests;
create policy assistant_chat_requests_select_own on public.assistant_chat_requests
  for select to authenticated
  using (user_id = auth.uid() and public.is_account_member(account_id));

revoke all on table public.assistant_chat_requests from public, anon, authenticated;
grant select on table public.assistant_chat_requests to authenticated;
revoke truncate on table public.assistant_chat_requests from public, anon, authenticated;

-- Claims a requestId for one model call. Returns one of:
--   {state:'claimed', claimToken}   this caller may call the model
--   {state:'completed', exchange}   the saved exchange (replay, no model call)
--   {state:'in_progress'}           another worker holds a live lease
--   {state:'exhausted'}             three attempts failed; the caller must start a new request
-- Concurrent inserts with the same key: exactly one succeeds (unique key). The others lock the row and decide under the lock.
create or replace function public.assistant_claim_request(
  p_account_id uuid,
  p_request_id uuid,
  p_lease_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.assistant_chat_requests%rowtype;
  v_token uuid;
  v_replay jsonb;
  v_max_attempts constant integer := 3;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 600 then
    raise exception 'invalid lease' using errcode = '22023';
  end if;
  if not public.is_account_member(p_account_id) then
    raise exception 'not a member of this account' using errcode = '42501';
  end if;

  -- A saved exchange always wins.
  v_replay := public.assistant_request_replay(p_account_id, p_request_id);
  if v_replay is not null then
    return jsonb_build_object('state', 'completed', 'exchange', v_replay);
  end if;

  insert into public.assistant_chat_requests (account_id, user_id, request_id, status, claim_token, attempts, lease_expires_at)
    values (p_account_id, v_uid, p_request_id, 'processing', gen_random_uuid(), 1,
            clock_timestamp() + make_interval(secs => p_lease_seconds))
    on conflict (account_id, user_id, request_id) do nothing
    returning claim_token into v_token;
  if v_token is not null then
    return jsonb_build_object('state', 'claimed', 'claimToken', v_token);
  end if;

  -- The row already exists. Lock it and decide under the lock.
  select * into v_row from public.assistant_chat_requests r
    where r.account_id = p_account_id and r.user_id = v_uid and r.request_id = p_request_id
    for update;
  if not found then
    raise exception 'claim row not visible' using errcode = '55000';
  end if;

  if v_row.status = 'completed' then
    v_replay := public.assistant_request_replay(p_account_id, p_request_id);
    if v_replay is null then
      raise exception 'completed claim without a saved exchange' using errcode = '55000';
    end if;
    return jsonb_build_object('state', 'completed', 'exchange', v_replay);
  end if;

  if v_row.status = 'processing' and v_row.lease_expires_at > clock_timestamp() then
    return jsonb_build_object('state', 'in_progress');
  end if;

  -- 'failed', or 'processing' with an expired lease (the worker stopped or timed out).
  if v_row.attempts >= v_max_attempts then
    update public.assistant_chat_requests
      set status = 'failed', claim_token = null, lease_expires_at = null, last_error_code = 'attempts_exhausted'
      where account_id = p_account_id and user_id = v_uid and request_id = p_request_id;
    return jsonb_build_object('state', 'exhausted');
  end if;

  update public.assistant_chat_requests
    set status = 'processing', claim_token = gen_random_uuid(), attempts = v_row.attempts + 1,
        lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds), last_error_code = null
    where account_id = p_account_id and user_id = v_uid and request_id = p_request_id
    returning claim_token into v_token;
  return jsonb_build_object('state', 'claimed', 'claimToken', v_token);
end;
$$;

-- Releases a claim after a failed attempt, so a retry with the same request_id can claim it again.
-- Only the holder of the current token can release. A stale or unknown token changes nothing.
create or replace function public.assistant_release_claim(
  p_account_id uuid,
  p_request_id uuid,
  p_claim_token uuid,
  p_error_code text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  update public.assistant_chat_requests
    set status = 'failed', claim_token = null, lease_expires_at = null,
        last_error_code = left(coalesce(nullif(btrim(p_error_code), ''), 'unknown'), 40)
    where account_id = p_account_id and user_id = v_uid and request_id = p_request_id
      and status = 'processing' and claim_token = p_claim_token;
  return found;
end;
$$;

-- Saves the exchange and marks the claim completed in ONE transaction.
-- Requires the caller to hold the live claim (token matches, status processing, lease not expired).
-- Otherwise raises PZ001 'claim lost' and writes nothing. If the exchange save fails, the whole call rolls back,
-- and the caller releases the claim.
create or replace function public.assistant_complete_exchange(
  p_account_id uuid,
  p_request_id uuid,
  p_claim_token uuid,
  p_conversation_id uuid,
  p_expected_last_id uuid,
  p_title text,
  p_user_content text,
  p_assistant_content text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.assistant_chat_requests%rowtype;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.is_account_member(p_account_id) then
    raise exception 'not a member of this account' using errcode = '42501';
  end if;

  select * into v_row from public.assistant_chat_requests r
    where r.account_id = p_account_id and r.user_id = v_uid and r.request_id = p_request_id
    for update;

  -- Already completed by this same claim (for example a retried response): return the saved exchange.
  if found and v_row.status = 'completed' then
    v_result := public.assistant_request_replay(p_account_id, p_request_id);
    if v_result is not null then
      return v_result;
    end if;
  end if;

  if not found or v_row.status <> 'processing' or v_row.claim_token is distinct from p_claim_token
     or v_row.lease_expires_at <= clock_timestamp() then
         raise exception 'claim lost' using errcode = 'PZ001';
  end if;

  -- Conversation (if new), both messages and the timestamp, all in this transaction.
  v_result := public.assistant_save_exchange(p_account_id, p_request_id, p_conversation_id, p_expected_last_id,
    p_title, p_user_content, p_assistant_content);

  update public.assistant_chat_requests
    set status = 'completed', claim_token = null, lease_expires_at = null, last_error_code = null,
        conversation_id = (v_result -> 'conversation' ->> 'id')::uuid
    where account_id = p_account_id and user_id = v_uid and request_id = p_request_id;

  return v_result;
end;
$$;

revoke all on function public.assistant_claim_request(uuid, uuid, integer) from public, anon;
revoke all on function public.assistant_release_claim(uuid, uuid, uuid, text) from public, anon;
revoke all on function public.assistant_complete_exchange(uuid, uuid, uuid, uuid, uuid, text, text, text) from public, anon;
grant execute on function public.assistant_claim_request(uuid, uuid, integer) to authenticated;
grant execute on function public.assistant_release_claim(uuid, uuid, uuid, text) to authenticated;
grant execute on function public.assistant_complete_exchange(uuid, uuid, uuid, uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 8. Self-check (raises an error if the migration did not take effect)
-- ---------------------------------------------------------------------

do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.assistant_conversations'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.assistant_messages'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.assistant_journal_consents'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.assistant_chat_requests'::regclass) then
    raise exception 'Migration 0008: RLS is not enabled on all assistant tables';
  end if;
end;
$$;
