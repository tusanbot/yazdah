-- Local league: registration window, formats, automatic scheduler and per-match rewards.
alter table public.group_local_leagues
  add column if not exists format text not null default 'round_robin',
  add column if not exists status text not null default 'registration',
  add column if not exists registration_deadline_at timestamptz,
  add column if not exists started_at timestamptz,
  add column if not exists cancelled_at timestamptz;
alter table public.group_local_league_entries
  add column if not exists reward_group_currency bigint not null default 0,
  add column if not exists reward_coins bigint not null default 0,
  add column if not exists final_rank integer;

create table if not exists public.group_local_league_treasuries(
  telegram_chat_id bigint primary key references public.telegram_game_groups(telegram_chat_id) on delete cascade,
  balance bigint not null default 0 check(balance>=0),
  total_earned bigint not null default 0,
  updated_at timestamptz not null default now()
);
create table if not exists public.group_local_league_rewards(
  id uuid primary key default gen_random_uuid(),
  telegram_chat_id bigint not null references public.telegram_game_groups(telegram_chat_id) on delete cascade,
  competition_id uuid not null references public.competitions(id) on delete cascade,
  user_id uuid references public.game_users(id) on delete set null,
  club_id uuid references public.clubs(id) on delete set null,
  reward_type text not null,
  group_currency bigint not null default 0,
  coins bigint not null default 0,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);

-- Replaced by the full RPC definitions in the live migration:
-- activate_group_local_league(chat, actor, format): opens a 24-hour registration window.
-- join_group_local_league(chat, user, club): accepts only the club owner; max 32 entries.
-- start_group_local_league(chat): starts after the deadline with >=4 entries; creates a
-- round-robin schedule or a knockout bracket and sets first kickoff to 23:00 Asia/Tehran.
-- process_group_local_league_tick(): starts/cancels expired registrations and resolves due matches.
-- reward_group_local_league_match(): credits group-shop currency and regular club coins per match;
-- host treasury accumulates a base award per completed fixture.

alter table public.group_local_league_treasuries enable row level security;
alter table public.group_local_league_rewards enable row level security;
revoke all on public.group_local_league_treasuries,public.group_local_league_rewards from public,anon,authenticated;
