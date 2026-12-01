-- Migration 0007: Vault touch trigger search_path fix
-- Idempotent correction to public.vault_touch_updated_at(). Matches the function already applied remotely.
-- Additive and rerunnable. Does not change any table, policy or grant on vault data.
-- Review, then run manually in the Supabase SQL editor. The app never runs this file.

create or replace function public.vault_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.title, new.description, new.notes, new.category)
     is distinct from (old.title, old.description, old.notes, old.category) then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

revoke execute on function public.vault_touch_updated_at()
from public, anon, authenticated;
