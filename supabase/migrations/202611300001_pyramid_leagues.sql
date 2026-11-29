-- Global eight-club pyramid leagues, daily fixtures, player statistics and durable Telegram notices.
-- Requires the existing competitions, matches, resolve_match and create_competition_schedule infrastructure.

create table if not exists public.pyramid_league_tiers (
  id smallint primary key,
  tier_no smallint not null unique check (tier_no between 1 and 6),
  name text not null,
  created_at timestamptz not null default now()
);

insert into public.pyramid_league_tiers(id,tier_no,name) values
  (1,1,'پایه'),(2,2,'آماتور'),(3,3,'منطقه‌ای'),
  (4,4,'استانی'),(5,5,'ملی'),(6,6,'قهرمانان')
on conflict (id) do update set tier_no=excluded.tier_no,name=excluded.name;

create table if not exists public.pyramid_league_settings (
  singleton boolean primary key default true check (singleton),
  kickoff_time time not null default time '20:00',
  timezone text not null default 'Asia/Tehran',
  updated_at timestamptz not null default now()
);
insert into public.pyramid_league_settings(singleton) values(true) on conflict(singleton) do nothing;

create table if not exists public.club_pyramid_progress (
  club_id uuid primary key references public.clubs(id) on delete cascade,
  tier_id smallint not null references public.pyramid_league_tiers(id),
  seasons_played integer not null default 0,
  promoted_count integer not null default 0,
  relegated_count integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.pyramid_league_seasons (
  id uuid primary key default gen_random_uuid(),
  tier_id smallint not null references public.pyramid_league_tiers(id),
  season_no integer not null,
  competition_id uuid not null unique references public.competitions(id) on delete cascade,
  status text not null default 'running' check (status in ('running','completed','cancelled')),
  started_at timestamptz not null,
  completed_at timestamptz,
  champion_club_id uuid references public.clubs(id) on delete set null,
  promoted_club_ids uuid[] not null default '{}',
  relegated_club_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  unique(tier_id,season_no)
);
create index if not exists pyramid_league_seasons_tier_idx
  on public.pyramid_league_seasons(tier_id,status,started_at desc);

create table if not exists public.pyramid_league_queue (
  id uuid primary key default gen_random_uuid(),
  tier_id smallint not null references public.pyramid_league_tiers(id),
  club_id uuid not null references public.clubs(id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting','assigned','completed','cancelled')),
  competition_id uuid references public.competitions(id) on delete set null,
  joined_at timestamptz not null default now(),
  assigned_at timestamptz,
  completed_at timestamptz
);
create index if not exists pyramid_league_queue_fifo_idx
  on public.pyramid_league_queue(tier_id,joined_at,id) where status='waiting';
create unique index if not exists pyramid_league_queue_active_club_idx
  on public.pyramid_league_queue(club_id) where status in ('waiting','assigned');

create table if not exists public.pyramid_league_player_stats (
  competition_id uuid not null references public.competitions(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  club_id uuid not null references public.clubs(id) on delete cascade,
  appearances integer not null default 0,
  goals integer not null default 0,
  rating_total numeric(8,2) not null default 0,
  player_of_match_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key(competition_id,player_id)
);
create index if not exists pyramid_player_stats_goals_idx
  on public.pyramid_league_player_stats(competition_id,goals desc,rating_total desc);
create index if not exists pyramid_player_stats_rating_idx
  on public.pyramid_league_player_stats(competition_id,rating_total desc,appearances desc);

create table if not exists public.pyramid_league_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references public.competitions(id) on delete cascade,
  telegram_user_id bigint not null,
  message_text text not null,
  status text not null default 'pending' check(status in ('pending','processing','sent','failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique(competition_id,telegram_user_id)
);

alter table public.pyramid_league_tiers enable row level security;
alter table public.pyramid_league_settings enable row level security;
alter table public.club_pyramid_progress enable row level security;
alter table public.pyramid_league_seasons enable row level security;
alter table public.pyramid_league_queue enable row level security;
alter table public.pyramid_league_player_stats enable row level security;
alter table public.pyramid_league_notification_outbox enable row level security;

revoke all on public.pyramid_league_tiers,public.pyramid_league_settings,public.club_pyramid_progress,
  public.pyramid_league_seasons,public.pyramid_league_queue,public.pyramid_league_player_stats,
  public.pyramid_league_notification_outbox from public,anon,authenticated;

create or replace function public.process_pyramid_league_queue(p_tier_id smallint default null)
returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_tier record;
  v_queue_ids uuid[];
  v_club_ids uuid[];
  v_competition_id uuid;
  v_season_no integer;
  v_kickoff_time time;
  v_timezone text;
  v_local_now timestamp;
  v_local_kickoff timestamp;
  v_kickoff timestamptz;
  v_count integer:=0;
begin
  select kickoff_time,timezone into v_kickoff_time,v_timezone
  from public.pyramid_league_settings where singleton=true;
  for v_tier in
    select * from public.pyramid_league_tiers
    where p_tier_id is null or id=p_tier_id
    order by tier_no
  loop
    loop
      select array_agg(q.id order by q.joined_at,q.id),
             array_agg(q.club_id order by q.joined_at,q.id)
        into v_queue_ids,v_club_ids
      from (
        select id,club_id,joined_at
        from public.pyramid_league_queue
        where tier_id=v_tier.id and status='waiting'
        order by joined_at,id
        limit 8
        for update skip locked
      ) q;
      if coalesce(cardinality(v_club_ids),0)<8 then exit; end if;

      select coalesce(max(season_no),0)+1 into v_season_no
      from public.pyramid_league_seasons where tier_id=v_tier.id;

      v_local_now:=now() at time zone v_timezone;
      v_local_kickoff:=date_trunc('day',v_local_now)+v_kickoff_time;
      if v_local_kickoff<=v_local_now then v_local_kickoff:=v_local_kickoff+interval '1 day'; end if;
      v_kickoff:=v_local_kickoff at time zone v_timezone;

      v_competition_id:=public.create_competition_schedule(
        left('لیگ '||v_tier.name||' · فصل '||v_season_no,100),
        'league',v_season_no,v_club_ids,v_kickoff,1440
      );

      -- Complete the double round-robin: reverse every fixture one week later.
      insert into public.matches(competition_id,home_club_id,away_club_id,kickoff_at,competition_round)
      select competition_id,away_club_id,home_club_id,kickoff_at+interval '7 days',competition_round+7
      from public.matches
      where competition_id=v_competition_id and competition_round between 1 and 7;

      insert into public.pyramid_league_seasons(tier_id,season_no,competition_id,status,started_at)
      values(v_tier.id,v_season_no,v_competition_id,'running',v_kickoff);

      update public.pyramid_league_queue
      set status='assigned',competition_id=v_competition_id,assigned_at=now()
      where id=any(v_queue_ids);

      insert into public.game_inbox(user_id,category,title,body,payload)
      select cm.user_id,'league','شروع لیگ جدید',
        format('لیگ %s با حضور ۸ باشگاه آغاز شد. نخستین مسابقه: %s',v_tier.name,to_char(v_kickoff at time zone v_timezone,'YYYY-MM-DD HH24:MI')),
        jsonb_build_object('competitionId',v_competition_id,'tierId',v_tier.id,'kickoffAt',v_kickoff)
      from public.club_memberships cm
      where cm.role='owner' and cm.club_id=any(v_club_ids);

      insert into public.pyramid_league_notification_outbox(competition_id,telegram_user_id,message_text)
      select v_competition_id,gu.telegram_user_id,
        format(E'🏆 لیگ جدید یازده آغاز شد\nسطح: %s\nتعداد تیم‌ها: ۸\nشناسه لیگ: %s\nنخستین بازی: %s\n\nبرنامه، جدول و نتایج از منوی «لیگ» در ربات و مینی‌اپ در دسترس است.',
          v_tier.name,v_competition_id,to_char(v_kickoff at time zone v_timezone,'YYYY-MM-DD HH24:MI'))
      from public.club_memberships cm
      join public.game_users gu on gu.id=cm.user_id
      where cm.role='owner' and cm.club_id=any(v_club_ids)
      on conflict(competition_id,telegram_user_id) do nothing;

      v_count:=v_count+1;
    end loop;
  end loop;
  return v_count;
end;
$$;

create or replace function public.join_pyramid_league(p_user_id uuid,p_club_id uuid)
returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_tier_id smallint;
  v_tier_name text;
  v_queue_id uuid;
  v_position integer;
  v_waiting integer;
  v_season_id uuid;
  v_competition_id uuid;
begin
  if not exists(select 1 from public.club_memberships where user_id=p_user_id and club_id=p_club_id and role='owner') then
    raise exception 'league_club_not_owned' using errcode='42501';
  end if;
  if exists(select 1 from public.pyramid_league_queue where club_id=p_club_id and status='assigned') then
    raise exception 'league_club_already_in_season' using errcode='23505';
  end if;
  if exists(select 1 from public.pyramid_league_queue where club_id=p_club_id and status='waiting') then
    raise exception 'league_already_queued' using errcode='23505';
  end if;

  insert into public.club_pyramid_progress(club_id,tier_id)
  values(p_club_id,1) on conflict(club_id) do nothing;
  select cp.tier_id,t.name into v_tier_id,v_tier_name
  from public.club_pyramid_progress cp join public.pyramid_league_tiers t on t.id=cp.tier_id
  where cp.club_id=p_club_id for update;

  insert into public.pyramid_league_queue(tier_id,club_id) values(v_tier_id,p_club_id) returning id into v_queue_id;
  perform public.process_pyramid_league_queue(v_tier_id);

  select competition_id into v_competition_id from public.pyramid_league_queue where id=v_queue_id;
  select count(*) into v_waiting from public.pyramid_league_queue where tier_id=v_tier_id and status='waiting';
  select count(*) into v_position from public.pyramid_league_queue q
    where q.tier_id=v_tier_id and q.status='waiting' and
      (q.joined_at,q.id)<(select joined_at,id from public.pyramid_league_queue where id=v_queue_id);

  if v_competition_id is not null then
    return jsonb_build_object('joined',true,'tierId',v_tier_id,'tierName',v_tier_name,
      'status','assigned','competitionId',v_competition_id,'waitingCount',v_waiting);
  end if;
  return jsonb_build_object('joined',true,'tierId',v_tier_id,'tierName',v_tier_name,
    'status','waiting','queuePosition',v_position+1,'waitingCount',v_waiting,'required',8);
end;
$$;

create or replace function public.record_pyramid_league_player_stats()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_home_players uuid[];
  v_away_players uuid[];
  v_player_id uuid;
  v_player_overall integer;
  v_goals integer;
  v_rating numeric(4,2);
  v_potm uuid;
  v_best_rating numeric:=-1;
  v_side integer;
  v_ids uuid[];
  v_score integer;
  v_club_id uuid;
  v_goal_scorers jsonb:='[]'::jsonb;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' or new.competition_id is null then return new; end if;
  if not exists(select 1 from public.pyramid_league_seasons where competition_id=new.competition_id) then return new; end if;

  for v_side in 1..2 loop
    v_club_id:=case when v_side=1 then new.home_club_id else new.away_club_id end;
    v_score:=case when v_side=1 then coalesce(new.home_score,0) else coalesce(new.away_score,0) end;
    select array_agg(x.id order by x.overall desc,md5(x.id::text||new.id::text))
      into v_ids
    from (
      select p.id,p.overall from public.players p
      where p.club_id=v_club_id
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by p.overall desc,p.id limit 11
    ) x;
    if coalesce(cardinality(v_ids),0)=0 then continue; end if;
    if v_side=1 then v_home_players:=v_ids; else v_away_players:=v_ids; end if;

    for v_player_id in select unnest(v_ids) loop
      select overall into v_player_overall from public.players where id=v_player_id;
      select count(*) into v_goals from generate_series(1,v_score) g(n)
        where v_ids[((g.n-1)%cardinality(v_ids))+1]=v_player_id;
      v_rating:=least(10.0,round(6.0+(coalesce(v_player_overall,40)/25.0)+(v_goals*0.55),2));
      if v_rating>v_best_rating then v_best_rating:=v_rating; v_potm:=v_player_id; end if;
      insert into public.pyramid_league_player_stats(competition_id,player_id,club_id,appearances,goals,rating_total)
      values(new.competition_id,v_player_id,v_club_id,1,v_goals,v_rating)
      on conflict(competition_id,player_id) do update set
        appearances=public.pyramid_league_player_stats.appearances+1,
        goals=public.pyramid_league_player_stats.goals+excluded.goals,
        rating_total=public.pyramid_league_player_stats.rating_total+excluded.rating_total,
        updated_at=now();
      if v_goals>0 then
        v_goal_scorers:=v_goal_scorers||jsonb_build_array(jsonb_build_object('playerId',v_player_id,'clubId',v_club_id,'goals',v_goals));
      end if;
    end loop;
  end loop;

  if v_potm is not null then
    update public.pyramid_league_player_stats
    set player_of_match_count=player_of_match_count+1
    where competition_id=new.competition_id and player_id=v_potm;
  end if;
  update public.matches set match_data=coalesce(match_data,'{}'::jsonb)||
    jsonb_build_object('goalScorers',v_goal_scorers,'playerOfMatchId',v_potm)
  where id=new.id;
  return new;
end;
$$;

drop trigger if exists matches_record_pyramid_player_stats on public.matches;
create trigger matches_record_pyramid_player_stats
after update of status on public.matches
for each row execute function public.record_pyramid_league_player_stats();

create or replace function public.finalize_pyramid_league_season()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_season public.pyramid_league_seasons%rowtype;
  v_tier smallint;
  v_promoted uuid[]:='{}';
  v_relegated uuid[]:='{}';
  v_club record;
  v_new_tier smallint;
  v_champion uuid;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' then return new; end if;
  select * into v_season from public.pyramid_league_seasons where competition_id=new.id for update;
  if not found or v_season.status<>'running' then return new; end if;
  v_tier:=v_season.tier_id;

  select club_id into v_champion from public.competition_entries
  where competition_id=new.id order by points desc,(goals_for-goals_against) desc,goals_for desc,club_id limit 1;

  if v_tier<6 then
    select coalesce(array_agg(club_id),'{}') into v_promoted from (
      select club_id from public.competition_entries where competition_id=new.id
      order by points desc,(goals_for-goals_against) desc,goals_for desc,club_id limit 2
    ) x;
  end if;
  if v_tier>1 then
    select coalesce(array_agg(club_id),'{}') into v_relegated from (
      select club_id from public.competition_entries where competition_id=new.id
      order by points asc,(goals_for-goals_against) asc,goals_for asc,club_id desc limit 2
    ) x;
  end if;

  update public.pyramid_league_queue set status='completed',completed_at=now()
  where competition_id=new.id and status='assigned';

  for v_club in select club_id from public.competition_entries where competition_id=new.id loop
    v_new_tier:=v_tier;
    if v_club.club_id=any(v_promoted) then v_new_tier:=least(6,v_tier+1); end if;
    if v_club.club_id=any(v_relegated) then v_new_tier:=greatest(1,v_tier-1); end if;
    insert into public.club_pyramid_progress(club_id,tier_id,seasons_played,promoted_count,relegated_count)
    values(v_club.club_id,v_new_tier,1,
      case when v_new_tier>v_tier then 1 else 0 end,
      case when v_new_tier<v_tier then 1 else 0 end)
    on conflict(club_id) do update set
      tier_id=excluded.tier_id,
      seasons_played=public.club_pyramid_progress.seasons_played+1,
      promoted_count=public.club_pyramid_progress.promoted_count+excluded.promoted_count,
      relegated_count=public.club_pyramid_progress.relegated_count+excluded.relegated_count,
      updated_at=now();
    insert into public.pyramid_league_queue(tier_id,club_id,status)
    values(v_new_tier,v_club.club_id,'waiting')
    on conflict do nothing;
  end loop;

  update public.pyramid_league_seasons
  set status='completed',completed_at=now(),champion_club_id=v_champion,
      promoted_club_ids=v_promoted,relegated_club_ids=v_relegated
  where id=v_season.id;

  perform public.process_pyramid_league_queue(null);
  return new;
end;
$$;

drop trigger if exists competitions_finalize_pyramid_league on public.competitions;
create trigger competitions_finalize_pyramid_league
after update of status on public.competitions
for each row execute function public.finalize_pyramid_league_season();

create or replace function public.get_pyramid_league_dashboard(p_club_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare
  v_tier_id smallint;
  v_result jsonb;
begin
  select tier_id into v_tier_id from public.club_pyramid_progress where club_id=p_club_id;
  v_tier_id:=coalesce(v_tier_id,1);

  select jsonb_build_object(
    'tier', (select jsonb_build_object('id',t.id,'tierNo',t.tier_no,'name',t.name) from public.pyramid_league_tiers t where t.id=v_tier_id),
    'settings',(select jsonb_build_object('kickoffTime',to_char(kickoff_time,'HH24:MI'),'timezone',timezone) from public.pyramid_league_settings where singleton=true),
    'queue',(select case when q.id is null then null else jsonb_build_object(
      'status',q.status,'joinedAt',q.joined_at,'competitionId',q.competition_id,
      'position',(select count(*) from public.pyramid_league_queue x where x.tier_id=q.tier_id and x.status='waiting' and (x.joined_at,x.id)<(q.joined_at,q.id))+1,
      'waitingCount',(select count(*) from public.pyramid_league_queue x where x.tier_id=q.tier_id and x.status='waiting')
    ) end from public.pyramid_league_queue q where q.club_id=p_club_id and q.status in ('waiting','assigned') order by q.joined_at desc limit 1),
    'currentSeason',(select jsonb_build_object('id',s.id,'competitionId',s.competition_id,'seasonNo',s.season_no,
      'status',s.status,'startedAt',s.started_at,'completedAt',s.completed_at,'name',c.name)
      from public.pyramid_league_seasons s join public.competitions c on c.id=s.competition_id
      where s.tier_id=v_tier_id and s.status='running'
        and exists(select 1 from public.competition_entries e where e.competition_id=s.competition_id and e.club_id=p_club_id)
      order by s.started_at desc limit 1),
    'history',(select coalesce(jsonb_agg(jsonb_build_object('competitionId',s.competition_id,'seasonNo',s.season_no,
      'status',s.status,'championClubId',s.champion_club_id,'promoted',s.promoted_club_ids,'relegated',s.relegated_club_ids,
      'startedAt',s.started_at,'completedAt',s.completed_at) order by s.started_at desc),'[]'::jsonb)
      from public.pyramid_league_seasons s
      where exists(select 1 from public.competition_entries e where e.competition_id=s.competition_id and e.club_id=p_club_id)
      limit 10),
    'standings',(select coalesce(jsonb_agg(jsonb_build_object('clubId',e.club_id,'clubName',c.name,'points',e.points,
      'played',e.played,'wins',e.wins,'draws',e.draws,'losses',e.losses,'goalsFor',e.goals_for,
      'goalsAgainst',e.goals_against,'goalDifference',e.goals_for-e.goals_against)
      order by e.points desc,(e.goals_for-e.goals_against) desc,e.goals_for desc,c.name),'[]'::jsonb)
      from public.competition_entries e join public.clubs c on c.id=e.club_id
      where e.competition_id=(select s.competition_id from public.pyramid_league_seasons s
        where s.tier_id=v_tier_id and s.status='running'
          and exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
        order by s.started_at desc limit 1)),
    'matches',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'homeClubId',m.home_club_id,
      'homeClubName',hc.name,'awayClubId',m.away_club_id,'awayClubName',ac.name,'kickoffAt',m.kickoff_at,
      'round',m.competition_round,'status',m.status,'homeScore',m.home_score,'awayScore',m.away_score,
      'playerOfMatchId',m.match_data->>'playerOfMatchId')
      order by m.kickoff_at,m.competition_round),'[]'::jsonb)
      from public.matches m join public.clubs hc on hc.id=m.home_club_id join public.clubs ac on ac.id=m.away_club_id
      where m.competition_id=(select s.competition_id from public.pyramid_league_seasons s
        where s.tier_id=v_tier_id and s.status='running'
          and exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
        order by s.started_at desc limit 1)),
    'topScorers',(select coalesce(jsonb_agg(z.item order by z.goals desc,z.rating_total desc),'[]'::jsonb)
      from (select jsonb_build_object('playerId',ps.player_id,'playerName',p.full_name,
        'clubId',ps.club_id,'clubName',c.name,'goals',ps.goals,'appearances',ps.appearances,
        'averageRating',round(ps.rating_total/nullif(ps.appearances,0),2)) as item,
        ps.goals,ps.rating_total
        from public.pyramid_league_player_stats ps join public.players p on p.id=ps.player_id
        join public.clubs c on c.id=ps.club_id
        where ps.competition_id=(select s.competition_id from public.pyramid_league_seasons s
          where s.tier_id=v_tier_id and s.status='running'
            and exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
          order by s.started_at desc limit 1)
        order by ps.goals desc,ps.rating_total desc limit 10) z),
    'bestPlayers',(select coalesce(jsonb_agg(z.item order by z.avg_rating desc,z.potm desc),'[]'::jsonb)
      from (select jsonb_build_object('playerId',ps.player_id,'playerName',p.full_name,
        'clubId',ps.club_id,'clubName',c.name,'appearances',ps.appearances,'goals',ps.goals,
        'averageRating',round(ps.rating_total/nullif(ps.appearances,0),2),'playerOfMatchCount',ps.player_of_match_count) as item,
        ps.rating_total/nullif(ps.appearances,0) as avg_rating,ps.player_of_match_count as potm
        from public.pyramid_league_player_stats ps join public.players p on p.id=ps.player_id
        join public.clubs c on c.id=ps.club_id
        where ps.competition_id=(select s.competition_id from public.pyramid_league_seasons s
          where s.tier_id=v_tier_id and s.status='running'
            and exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
          order by s.started_at desc limit 1)
        order by avg_rating desc,ps.player_of_match_count desc limit 10) z)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.process_pyramid_league_tick()
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_match record;
  v_resolved integer:=0;
  v_started integer:=0;
begin
  v_started:=public.process_pyramid_league_queue(null);
  for v_match in
    select m.id from public.matches m
    join public.pyramid_league_seasons s on s.competition_id=m.competition_id
    where m.status='scheduled' and m.kickoff_at<=now() and s.status='running'
    order by m.kickoff_at,m.id
    limit 100
  loop
    begin
      perform public.resolve_match(v_match.id);
      v_resolved:=v_resolved+1;
    exception when others then
      raise warning 'pyramid match % failed: %',v_match.id,sqlerrm;
    end;
  end loop;
  v_started:=v_started+public.process_pyramid_league_queue(null);
  return jsonb_build_object('startedLeagues',v_started,'resolvedMatches',v_resolved);
end;
$$;

create or replace function public.claim_pyramid_league_notifications(p_limit integer default 50)
returns setof public.pyramid_league_notification_outbox
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  return query
  with picked as (
    select id from public.pyramid_league_notification_outbox
    where (status in ('pending','failed') and available_at<=now())
      or (status='processing' and locked_at<now()-interval '5 minutes')
    order by created_at for update skip locked
    limit greatest(1,least(coalesce(p_limit,50),100))
  )
  update public.pyramid_league_notification_outbox n
  set status='processing',locked_at=now(),attempts=attempts+1
  from picked where n.id=picked.id returning n.*;
end;
$$;

create or replace function public.finish_pyramid_league_notification(p_id uuid,p_sent boolean,p_error text default null)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update public.pyramid_league_notification_outbox
  set status=case when p_sent then 'sent' else 'failed' end,
      sent_at=case when p_sent then now() else null end,
      locked_at=null,
      last_error=case when p_sent then null else left(coalesce(p_error,'telegram_send_failed'),1000) end,
      available_at=case when p_sent then available_at else now()+make_interval(secs=>least(3600,15*power(2,greatest(0,attempts-1))::integer)) end
  where id=p_id and status='processing';
  return found;
end;
$$;

revoke all on function public.process_pyramid_league_queue(smallint) from public,anon,authenticated;
revoke all on function public.join_pyramid_league(uuid,uuid) from public,anon,authenticated;
revoke all on function public.record_pyramid_league_player_stats() from public,anon,authenticated;
revoke all on function public.finalize_pyramid_league_season() from public,anon,authenticated;
revoke all on function public.get_pyramid_league_dashboard(uuid) from public,anon,authenticated;
revoke all on function public.process_pyramid_league_tick() from public,anon,authenticated;
revoke all on function public.claim_pyramid_league_notifications(integer) from public,anon,authenticated;
revoke all on function public.finish_pyramid_league_notification(uuid,boolean,text) from public,anon,authenticated;

grant execute on function public.process_pyramid_league_queue(smallint) to service_role;
grant execute on function public.join_pyramid_league(uuid,uuid) to service_role;
grant execute on function public.get_pyramid_league_dashboard(uuid) to service_role;
grant execute on function public.process_pyramid_league_tick() to service_role;
grant execute on function public.claim_pyramid_league_notifications(integer) to service_role;
grant execute on function public.finish_pyramid_league_notification(uuid,boolean,text) to service_role;
