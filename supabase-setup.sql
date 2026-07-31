-- ResumeAI production profile and rolling-generation setup
-- Run this entire file once in the Supabase SQL Editor.
-- It is written as an idempotent migration and can be re-run if needed.

begin;

create table if not exists public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    username text not null default 'User',
    plan text not null default 'Free',
    generations_used integer not null default 0,
    generation_window_started_at timestamptz not null default now(),
    generation_window_ends_at timestamptz not null default (now() + interval '30 days'),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.profiles
    add column if not exists username text default 'User';

alter table public.profiles
    add column if not exists plan text not null default 'Free';

alter table public.profiles
    add column if not exists generations_used integer not null default 0;

alter table public.profiles
    add column if not exists generation_window_started_at timestamptz
    not null default now();

alter table public.profiles
    add column if not exists generation_window_ends_at timestamptz
    not null default (now() + interval '30 days');

alter table public.profiles
    add column if not exists created_at timestamptz not null default now();

alter table public.profiles
    add column if not exists updated_at timestamptz not null default now();

update public.profiles
set
    username = case
        when char_length(coalesce(nullif(trim(username), ''), 'User')) >= 2
        then left(coalesce(nullif(trim(username), ''), 'User'), 40)
        else 'User'
    end,
    plan = case
        when lower(coalesce(plan, 'Free')) = 'pro' then 'Pro'
        else 'Free'
    end,
    generations_used = greatest(coalesce(generations_used, 0), 0),
    generation_window_started_at = coalesce(
        generation_window_started_at,
        now()
    ),
    generation_window_ends_at = case
        when generation_window_ends_at is null
          or generation_window_ends_at <= generation_window_started_at
        then coalesce(generation_window_started_at, now()) + interval '30 days'
        else generation_window_ends_at
    end,
    updated_at = coalesce(updated_at, now());

alter table public.profiles
    alter column username set not null;

alter table public.profiles
    drop constraint if exists profiles_plan_check;

alter table public.profiles
    add constraint profiles_plan_check
    check (plan in ('Free', 'Pro'));

alter table public.profiles
    drop constraint if exists profiles_generations_used_check;

alter table public.profiles
    add constraint profiles_generations_used_check
    check (generations_used >= 0);

alter table public.profiles
    drop constraint if exists profiles_username_length_check;

alter table public.profiles
    add constraint profiles_username_length_check
    check (char_length(username) between 2 and 40);

alter table public.profiles
    drop constraint if exists profiles_generation_window_check;

alter table public.profiles
    add constraint profiles_generation_window_check
    check (generation_window_ends_at > generation_window_started_at);

create or replace function public.set_profile_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists set_profile_updated_at
on public.profiles;

create trigger set_profile_updated_at
before update on public.profiles
for each row
execute function public.set_profile_updated_at();

create or replace function public.create_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.profiles (
        id,
        username,
        plan,
        generations_used,
        generation_window_started_at,
        generation_window_ends_at
    )
    values (
        new.id,
        left(
            case
                when char_length(
                    coalesce(
                        nullif(trim(new.raw_user_meta_data ->> 'username'), ''),
                        nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
                        'User'
                    )
                ) >= 2
                then coalesce(
                    nullif(trim(new.raw_user_meta_data ->> 'username'), ''),
                    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
                    'User'
                )
                else 'User'
            end,
            40
        ),
        'Free',
        0,
        now(),
        now() + interval '30 days'
    )
    on conflict (id) do nothing;

    return new;
end;
$$;

drop trigger if exists create_profile_after_signup
on auth.users;

drop trigger if exists on_auth_user_created
on auth.users;

create trigger create_profile_after_signup
after insert on auth.users
for each row
execute function public.create_user_profile();

insert into public.profiles (
    id,
    username,
    plan,
    generations_used,
    generation_window_started_at,
    generation_window_ends_at,
    created_at,
    updated_at
)
select
    id,
    left(
        case
            when char_length(
                coalesce(
                    nullif(trim(raw_user_meta_data ->> 'username'), ''),
                    nullif(split_part(coalesce(email, ''), '@', 1), ''),
                    'User'
                )
            ) >= 2
            then coalesce(
                nullif(trim(raw_user_meta_data ->> 'username'), ''),
                nullif(split_part(coalesce(email, ''), '@', 1), ''),
                'User'
            )
            else 'User'
        end,
        40
    ),
    'Free',
    0,
    now(),
    now() + interval '30 days',
    created_at,
    now()
from auth.users
on conflict (id) do nothing;

-- Remove old counter implementations before installing the atomic functions.
drop function if exists public.reserve_generation(uuid);
drop function if exists public.consume_generation(uuid);
drop function if exists public.refund_generation(uuid);

create or replace function public.consume_generation(p_user_id uuid)
returns table (
    allowed boolean,
    plan text,
    generations_used integer,
    generations_remaining integer,
    generation_window_started_at timestamptz,
    generation_window_ends_at timestamptz,
    consumed boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
    v_profile public.profiles%rowtype;
    v_now timestamptz := clock_timestamp();
begin
    select p.*
    into v_profile
    from public.profiles as p
    where p.id = p_user_id
    for update;

    if v_profile.id is null then
        raise exception 'Profile not found for user %', p_user_id;
    end if;

    if lower(v_profile.plan) = 'pro' then
        return query
        select
            true,
            'Pro'::text,
            v_profile.generations_used,
            null::integer,
            v_profile.generation_window_started_at,
            v_profile.generation_window_ends_at,
            false;
        return;
    end if;

    if v_profile.generation_window_ends_at <= v_now then
        update public.profiles as p
        set
            generations_used = 0,
            generation_window_started_at = v_now,
            generation_window_ends_at = v_now + interval '30 days'
        where p.id = p_user_id
        returning p.* into v_profile;
    end if;

    if v_profile.generations_used >= 10 then
        return query
        select
            false,
            'Free'::text,
            v_profile.generations_used,
            0,
            v_profile.generation_window_started_at,
            v_profile.generation_window_ends_at,
            false;
        return;
    end if;

    update public.profiles as p
    set generations_used = p.generations_used + 1
    where p.id = p_user_id
    returning p.* into v_profile;

    return query
    select
        true,
        'Free'::text,
        v_profile.generations_used,
        greatest(10 - v_profile.generations_used, 0),
        v_profile.generation_window_started_at,
        v_profile.generation_window_ends_at,
        true;
end;
$$;

create or replace function public.refund_generation(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.profiles as p
    set generations_used = greatest(p.generations_used - 1, 0)
    where p.id = p_user_id
      and lower(p.plan) <> 'pro'
      and p.generation_window_ends_at > clock_timestamp()
      and p.generations_used > 0;
end;
$$;

alter table public.profiles enable row level security;

drop policy if exists "Users can view own profile"
on public.profiles;

create policy "Users can view own profile"
on public.profiles
for select
to authenticated
using (auth.uid() = id);

revoke all on public.profiles from anon;
revoke all on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant all on public.profiles to service_role;

revoke all on function public.consume_generation(uuid) from public;
revoke all on function public.consume_generation(uuid) from anon;
revoke all on function public.consume_generation(uuid) from authenticated;
grant execute on function public.consume_generation(uuid) to service_role;

revoke all on function public.refund_generation(uuid) from public;
revoke all on function public.refund_generation(uuid) from anon;
revoke all on function public.refund_generation(uuid) from authenticated;
grant execute on function public.refund_generation(uuid) to service_role;

commit;
