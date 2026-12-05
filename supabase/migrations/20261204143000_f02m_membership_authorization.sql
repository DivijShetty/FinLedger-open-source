-- F02-M: membership-based authorization -----------------------------------------
-- Separates initial registration eligibility (private.can_register) from ongoing
-- access (private.access_granted). Existing RLS policies keep calling
-- private.is_allowed(), which now delegates to access_granted(), so the
-- ownership predicates themselves are unchanged and fail closed.
--
-- Registration modes (public.app_config.registration_mode):
--   single_owner : new users must be on public.app_allowlist
--   invite       : allowlist OR a live, unconsumed, unexpired invite for the email
--   public       : any confirmed email
--   closed       : nobody new (existing active memberships keep working)
-- Existing members keep access regardless of mode; only disabling a membership
-- revokes it, and that is an administrator action on public.app_memberships.

-- 1. Server-controlled registration configuration -------------------------------
create table public.app_config (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true,
  registration_mode text not null default 'single_owner'
    check (registration_mode in ('single_owner', 'invite', 'public', 'closed')),
  updated_at timestamptz not null default now(),
  constraint app_config_singleton_key unique (singleton),
  constraint app_config_singleton_true check (singleton)
);
insert into public.app_config (registration_mode) values ('single_owner');
create trigger app_config_updated_at before update on public.app_config
  for each row execute function public.set_updated_at();
revoke all on public.app_config from anon, authenticated;
grant all on public.app_config to service_role;
alter table public.app_config enable row level security;
comment on table public.app_config is
  'Server-side registration configuration. Administrator/service-role managed; no client grants.';

-- 2. Persistent memberships ----------------------------------------------------
create table public.app_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'disabled')),
  admitted_via text not null
    check (admitted_via in ('single_owner', 'invite', 'public', 'migration')),
  created_at timestamptz not null default now(),
  disabled_at timestamptz,
  constraint app_memberships_disabled_at check ((status = 'disabled') = (disabled_at is not null))
);
revoke all on public.app_memberships from anon, authenticated;
grant all on public.app_memberships to service_role;
alter table public.app_memberships enable row level security;
comment on table public.app_memberships is
  'Persistent application membership. Admin-managed only; users cannot change their own status.';
create trigger app_memberships_audit after insert or update or delete on public.app_memberships
  for each row execute function private.audit_row();

-- 3. Invitations (initial admission only) ---------------------------------------
-- Google sign-in already proves the email, so email-bound invites need no token:
-- inserting a row for the address is the credential, and provisioning consumes it
-- atomically. This avoids a copy-paste token flow with no security gain here.
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email)),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index invites_live_email_uidx on public.invites (email) where consumed_at is null;
create index invites_email_idx on public.invites (email);
revoke all on public.invites from anon, authenticated;
grant all on public.invites to service_role;
alter table public.invites enable row level security;
comment on table public.invites is
  'Email-bound, expiring, single-use invitations. Admin-managed; consumed atomically at provisioning.';

-- 4. Authorization functions ----------------------------------------------------
create or replace function private.registration_mode() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select registration_mode from public.app_config where singleton), 'closed');
$$;

create or replace function private.can_register(p_uid uuid) returns boolean
language plpgsql stable security definer set search_path = public, auth as $$
declare
  u record;
  v_mode text;
begin
  select lower(email) as email, email_confirmed_at into u from auth.users where id = p_uid;
  if not found or u.email_confirmed_at is null then return false; end if;
  v_mode := private.registration_mode();
  if v_mode = 'closed' then return false; end if;
  if v_mode = 'public' then return true; end if;
  if exists (select 1 from public.app_allowlist where email = u.email) then return true; end if;
  if v_mode = 'invite' and exists (
    select 1 from public.invites
    where email = u.email and consumed_at is null and expires_at > now()
  ) then return true; end if;
  return false;
end; $$;

create or replace function private.access_granted() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1
    from auth.users u
    join public.app_memberships m on m.user_id = u.id
    where u.id = auth.uid()
      and u.email_confirmed_at is not null
      and m.status = 'active'
  );
$$;

-- Compatibility wrapper: every RLS policy and privileged RPC calls this name.
create or replace function private.is_allowed() returns boolean
language sql stable security definer set search_path = public as $$
  select private.access_granted();
$$;

create or replace function private.access_state() returns text
language plpgsql stable security definer set search_path = public, auth as $$
declare
  v_status text;
begin
  if auth.uid() is null then return 'unauthenticated'; end if;
  select m.status into v_status from public.app_memberships m where m.user_id = auth.uid();
  if found then
    return case when v_status = 'active' then 'active' else 'disabled' end;
  end if;
  if not exists (
    select 1 from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null
  ) then
    return 'unconfirmed';
  end if;
  if private.registration_mode() = 'invite' then return 'invite_required'; end if;
  return 'registration_closed';
end; $$;

revoke execute on function private.registration_mode(), private.can_register(uuid),
  private.access_granted() from public, anon, authenticated;
revoke execute on function private.access_state() from public, anon;
grant execute on function private.access_state() to authenticated;

-- 5. Atomic provisioning --------------------------------------------------------
create or replace function private.provision_user(p_uid uuid) returns boolean
language plpgsql security definer set search_path = public, auth as $$
declare
  u record;
  v_status text;
  v_mode text;
  v_via text;
  v_invite uuid;
begin
  select id, lower(email) as email, email_confirmed_at, raw_user_meta_data into u
    from auth.users where id = p_uid;
  if not found or u.email_confirmed_at is null then return false; end if;

  -- Deterministic per-user lock: every provision call for this user serializes.
  perform pg_advisory_xact_lock(hashtextextended('finledger:provision:' || p_uid::text, 0));

  select status into v_status from public.app_memberships where user_id = p_uid;
  if found then return v_status = 'active'; end if;  -- disabled members are never re-admitted implicitly

  if not private.can_register(p_uid) then return false; end if;

  if exists (select 1 from public.app_allowlist where email = u.email) then
    v_via := 'single_owner';
  else
    v_mode := private.registration_mode();
    v_via := case when v_mode = 'public' then 'public' else 'invite' end;
  end if;

  if v_via = 'invite' then
    update public.invites
       set consumed_at = now(), consumed_by = p_uid
     where email = u.email and consumed_at is null and expires_at > now()
     returning id into v_invite;
    if v_invite is null then return false; end if;
  end if;

  insert into public.profiles(id, email, display_name, avatar_url)
  values (p_uid, u.email,
          left(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'), 80),
          left(u.raw_user_meta_data ->> 'avatar_url', 500))
  on conflict (id) do nothing;
  insert into public.user_preferences(user_id) values (p_uid)
  on conflict (user_id) do nothing;
  insert into public.categories(user_id, name, kind, is_living_expense)
  select p_uid, c.name, 'expense', c.living from (values
    ('Food & Groceries', true), ('Transport', true), ('Shopping', true), ('Entertainment', true),
    ('Subscriptions', true), ('Mobile & Internet', true), ('Healthcare', true), ('Education', true),
    ('Career', true), ('Family', true), ('Rent', true), ('Utilities', true),
    ('Loan Interest', false), ('Other', true)) as c(name, living)
  on conflict (user_id, kind, (lower(name))) do nothing;
  insert into public.categories(user_id, name, kind)
  select p_uid, n, 'income' from unnest(array['Salary','Freelance','Business','Interest','Gifts','Other']) as n
  on conflict (user_id, kind, (lower(name))) do nothing;

  insert into public.app_memberships(user_id, status, admitted_via)
  values (p_uid, 'active', v_via);
  return true;
end; $$;
revoke execute on function private.provision_user(uuid) from public, anon, authenticated;

-- Denied or failed provisioning must not break authentication itself; the client
-- retries through ensure_profile on every protected load.
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform private.provision_user(new.id);
  exception when others then
    raise warning 'FinLedger provisioning deferred for %: %', new.id, sqlerrm;
  end;
  return new;
end; $$;
revoke execute on function private.handle_new_user() from public, anon, authenticated;

-- 6. Narrow public wrapper for the UI -------------------------------------------
create or replace function public.access_state() returns text
language sql security invoker set search_path = public as $$
  select private.access_state();
$$;
revoke execute on function public.access_state() from public, anon;
grant execute on function public.access_state() to authenticated;

-- 7. Backfill the existing installation -----------------------------------------
-- Every existing profile becomes an active member. No financial rows are touched.
insert into public.app_memberships (user_id, status, admitted_via, created_at)
select p.id, 'active', 'migration', coalesce(p.created_at, now())
  from public.profiles p
 where not exists (select 1 from public.app_memberships m where m.user_id = p.id);
