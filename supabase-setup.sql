-- ResumeAI direct-counter setup
-- Run this entire file in the Supabase SQL Editor once.

create table if not exists public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    username text not null default 'user',
    plan text not null default 'Free',
    generations_used integer not null default 0,
    created_at timestamptz not null default now()
);

alter table public.profiles
    add column if not exists username text default 'user';

alter table public.profiles
    add column if not exists plan text not null default 'Free';

alter table public.profiles
    add column if not exists generations_used integer not null default 0;

alter table public.profiles
    add column if not exists created_at timestamptz not null default now();

update public.profiles
set
    username = coalesce(nullif(username, ''), 'user'),
    plan = case
        when lower(coalesce(plan, 'Free')) = 'pro' then 'Pro'
        else 'Free'
    end,
    generations_used = greatest(coalesce(generations_used, 0), 0);

alter table public.profiles
    drop constraint if exists profiles_plan_check;

alter table public.profiles
    add constraint profiles_plan_check
    check (plan in ('Free', 'Pro'));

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
        generations_used
    )
    values (
        new.id,
        coalesce(
            nullif(new.raw_user_meta_data ->> 'username', ''),
            nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
            'user'
        ),
        'Free',
        0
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
    created_at
)
select
    id,
    coalesce(
        nullif(raw_user_meta_data ->> 'username', ''),
        nullif(split_part(coalesce(email, ''), '@', 1), ''),
        'user'
    ),
    'Free',
    0,
    created_at
from auth.users
on conflict (id) do nothing;

-- Old counter functions are no longer used by the backend.
drop function if exists public.reserve_generation(uuid);
drop function if exists public.consume_generation(uuid);
drop function if exists public.refund_generation(uuid);
