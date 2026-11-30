-- Complete local-league lifecycle: real knockout bracket, match/player rewards and read models.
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

alter table public.group_local_league_rewards
  add column if not exists player_id uuid references public.players(id) on delete set null;

create table if not exists public.group_local_league_treasuries (
  telegram_chat_id bigint primary key references public.telegram_game_groups(telegram_chat_id) on delete cascade,
  balance bigint not null default 0 check (balance >= 0),
  total_earned bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.group_local_league_player_stats (
  competition_id uuid not null references public.competitions(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  club_id uuid not null references public.clubs(id) on delete cascade,
  user_id uuid references public.game_users(id) on delete set null,
  appearances integer not null default 0,
  goals integer not null default 0,
  rating_total numeric(10,2) not null default 0,
  player_of_match_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (competition_id, player_id)
);

create table if not exists public.group_local_league_bracket_slots (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references public.competitions(id) on delete cascade,
  round_no integer not null check (round_no > 0),
  match_no integer not null check (match_no > 0),
  home_club_id uuid references public.clubs(id) on delete set null,
  away_club_id uuid references public.clubs(id) on delete set null,
  match_id uuid unique references public.matches(id) on delete set null,
  winner_club_id uuid references public.clubs(id) on delete set null,
  resolved boolean not null default false,
  kickoff_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (competition_id, round_no, match_no),
  check (home_club_id is null or away_club_id is null or home_club_id <> away_club_id)
);
create index if not exists group_local_league_bracket_comp_round_idx
  on public.group_local_league_bracket_slots(competition_id, round_no, match_no);
create index if not exists group_local_league_player_stats_rank_idx
  on public.group_local_league_player_stats(competition_id, goals desc, rating_total desc);

create or replace function public.activate_group_local_league(
  p_chat_id bigint, p_actor_user_id uuid, p_format text default 'round_robin'
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_league public.group_local_leagues%rowtype;
begin
  if p_format not in ('round_robin','knockout') then
    raise exception 'local_league_format_invalid' using errcode='22023';
  end if;
  select * into v_league from public.group_local_leagues where telegram_chat_id=p_chat_id for update;
  if found and v_league.status='running' then
    raise exception 'local_league_already_started' using errcode='23505';
  end if;
  insert into public.group_local_leagues(
    telegram_chat_id,enabled,activated_by_user_id,activated_at,competition_id,format,status,
    registration_deadline_at,started_at,cancelled_at
  ) values (
    p_chat_id,true,p_actor_user_id,now(),null,p_format,'registration',now()+interval '24 hours',null,null
  )
  on conflict(telegram_chat_id) do update set
    enabled=true,activated_by_user_id=excluded.activated_by_user_id,activated_at=now(),
    competition_id=null,format=excluded.format,status='registration',
    registration_deadline_at=now()+interval '24 hours',started_at=null,cancelled_at=null;
  delete from public.group_local_league_entries where telegram_chat_id=p_chat_id;
  return jsonb_build_object(
    'enabled',true,'format',p_format,'status','registration',
    'registrationDeadlineAt',now()+interval '24 hours','minimumTeams',4
  );
end;
$$;

create or replace function public.join_group_local_league(p_chat_id bigint,p_user_id uuid,p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_league public.group_local_leagues%rowtype; v_count integer;
begin
  select * into v_league from public.group_local_leagues where telegram_chat_id=p_chat_id for update;
  if not found then raise exception 'local_league_not_configured' using errcode='P0002'; end if;
  if not v_league.enabled or v_league.status<>'registration'
    or v_league.registration_deadline_at is null or v_league.registration_deadline_at<=now() then
    raise exception 'local_league_registration_closed' using errcode='22023';
  end if;
  if not exists(select 1 from public.club_memberships where club_id=p_club_id and user_id=p_user_id and role='owner') then
    raise exception 'local_league_club_not_owned' using errcode='42501';
  end if;
  select count(*) into v_count from public.group_local_league_entries where telegram_chat_id=p_chat_id;
  if v_count>=64 then raise exception 'local_league_full' using errcode='22023'; end if;
  insert into public.group_local_league_entries(telegram_chat_id,user_id,club_id)
    values(p_chat_id,p_user_id,p_club_id);
  return jsonb_build_object(
    'joined',true,'count',v_count+1,'minimumTeams',4,
    'registrationDeadlineAt',v_league.registration_deadline_at
  );
end;
$$;

create or replace function public.advance_group_local_league_bracket(p_competition_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  s record;
  v_home uuid;
  v_away uuid;
  v_match_id uuid;
  v_changed boolean;
  v_final record;
begin
  loop
    v_changed:=false;
    for s in
      select current_slot.id,current_slot.round_no,current_slot.match_no,current_slot.kickoff_at,
        home_source.resolved as home_resolved,home_source.winner_club_id as home_winner,
        away_source.resolved as away_resolved,away_source.winner_club_id as away_winner
      from public.group_local_league_bracket_slots current_slot
      join public.group_local_league_bracket_slots home_source
        on home_source.competition_id=current_slot.competition_id
       and home_source.round_no=current_slot.round_no-1
       and home_source.match_no=(current_slot.match_no*2)-1
      join public.group_local_league_bracket_slots away_source
        on away_source.competition_id=current_slot.competition_id
       and away_source.round_no=current_slot.round_no-1
       and away_source.match_no=current_slot.match_no*2
      where current_slot.competition_id=p_competition_id
        and current_slot.round_no>1 and current_slot.match_id is null
        and not current_slot.resolved
        and home_source.resolved and away_source.resolved
      order by current_slot.round_no,current_slot.match_no
      for update of current_slot
    loop
      v_home:=s.home_winner;
      v_away:=s.away_winner;
      update public.group_local_league_bracket_slots
        set home_club_id=v_home,away_club_id=v_away
        where id=s.id;
      if v_home is null and v_away is null then
        update public.group_local_league_bracket_slots set resolved=true,winner_club_id=null where id=s.id;
      elsif v_home is null or v_away is null then
        update public.group_local_league_bracket_slots
          set resolved=true,winner_club_id=coalesce(v_home,v_away) where id=s.id;
      else
        insert into public.matches(
          competition_id,home_club_id,away_club_id,kickoff_at,status,competition_round
        ) values(p_competition_id,v_home,v_away,s.kickoff_at,'scheduled',s.round_no)
        returning id into v_match_id;
        update public.group_local_league_bracket_slots set match_id=v_match_id where id=s.id;
      end if;
      v_changed:=true;
    end loop;
    exit when not v_changed;
  end loop;

  select * into v_final
  from public.group_local_league_bracket_slots
  where competition_id=p_competition_id
  order by round_no desc,match_no
  limit 1;
  if found and v_final.resolved and v_final.winner_club_id is not null then
    update public.competitions
      set status='completed',completed_at=coalesce(completed_at,now()),champion_club_id=v_final.winner_club_id
      where id=p_competition_id and status<>'completed';
  end if;
end;
$$;

create or replace function public.create_group_local_league_bracket(
  p_competition_id uuid,p_club_ids uuid[],p_first_kickoff timestamptz
) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_count integer:=coalesce(cardinality(p_club_ids),0);
  v_size integer:=1;
  v_rounds integer:=0;
  v_round integer;
  v_match integer;
  v_home uuid;
  v_away uuid;
  v_match_id uuid;
  v_kickoff timestamptz;
begin
  if v_count<4 then raise exception 'local_league_needs_four_clubs' using errcode='22023'; end if;
  while v_size<v_count loop v_size:=v_size*2; end loop;
  while (1 << v_rounds)<v_size loop v_rounds:=v_rounds+1; end loop;

  for v_round in 1..v_rounds loop
    for v_match in 1..(v_size/(1 << v_round)) loop
      v_kickoff:=p_first_kickoff+((v_round-1)*interval '1 day');
      insert into public.group_local_league_bracket_slots(
        competition_id,round_no,match_no,kickoff_at
      ) values(p_competition_id,v_round,v_match,v_kickoff);
    end loop;
  end loop;

  for v_match in 1..(v_size/2) loop
    v_home:=p_club_ids[(v_match*2)-1];
    v_away:=p_club_ids[v_match*2];
    update public.group_local_league_bracket_slots
      set home_club_id=v_home,away_club_id=v_away,
          resolved=(v_home is null or v_away is null),
          winner_club_id=case when v_home is null then v_away when v_away is null then v_home else null end
      where competition_id=p_competition_id and round_no=1 and match_no=v_match;
    if v_home is not null and v_away is not null then
      insert into public.matches(
        competition_id,home_club_id,away_club_id,kickoff_at,status,competition_round
      ) values(p_competition_id,v_home,v_away,p_first_kickoff,'scheduled',1)
      returning id into v_match_id;
      update public.group_local_league_bracket_slots
        set match_id=v_match_id where competition_id=p_competition_id and round_no=1 and match_no=v_match;
    end if;
  end loop;
  perform public.advance_group_local_league_bracket(p_competition_id);
end;
$$;

create or replace function public.start_group_local_league(p_chat_id bigint)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare
  l public.group_local_leagues%rowtype;
  title_text text;
  ids uuid[];
  n integer;
  cid uuid;
  kickoff timestamptz;
begin
  select * into l from public.group_local_leagues where telegram_chat_id=p_chat_id for update;
  if not found then raise exception 'local_league_not_configured' using errcode='P0002'; end if;
  if l.status<>'registration' or l.registration_deadline_at is null or l.registration_deadline_at>now() then
    raise exception 'local_league_registration_not_due' using errcode='22023';
  end if;
  select array_agg(club_id order by joined_at,user_id),count(*)
    into ids,n from public.group_local_league_entries where telegram_chat_id=p_chat_id;
  if coalesce(n,0)<4 then
    update public.group_local_leagues set enabled=false,status='cancelled',cancelled_at=now()
      where telegram_chat_id=p_chat_id;
    return null;
  end if;
  select coalesce(nullif(trim(title),''),'گروه تلگرام') into title_text
    from public.telegram_game_groups where telegram_chat_id=p_chat_id;
  kickoff:=(date_trunc('day',now() at time zone 'Asia/Tehran')+interval '1 day 23 hours') at time zone 'Asia/Tehran';

  if l.format='round_robin' then
    cid:=public.create_competition_schedule(
      left('لیگ محلی '||title_text,100),'league',extract(year from now())::int,ids,kickoff,1440
    );
    update public.competitions set status='running' where id=cid;
  else
    insert into public.competitions(name,competition_type,season,status,starts_at)
      values(left('لیگ حذفی محلی '||title_text,100),'cup',extract(year from now())::int,'running',kickoff)
      returning id into cid;
    insert into public.competition_entries(competition_id,club_id,seed)
      select cid,x.id,x.ord from unnest(ids) with ordinality x(id,ord);
    perform public.create_group_local_league_bracket(cid,ids,kickoff);
  end if;

  update public.group_local_leagues
    set competition_id=cid,status='running',started_at=now(),enabled=false
    where telegram_chat_id=p_chat_id;
  return cid;
end;
$$;

create or replace function public.record_group_local_league_player_stats()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_side integer;
  v_club_id uuid;
  v_score integer;
  v_ids uuid[];
  v_player_id uuid;
  v_player_overall integer;
  v_goals integer;
  v_rating numeric(4,2);
  v_potm uuid;
  v_best_rating numeric:=-1;
  v_goal_scorers jsonb:='[]'::jsonb;
  v_owner uuid;
  v_index integer;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' or new.competition_id is null then
    return new;
  end if;
  if not exists(select 1 from public.group_local_leagues where competition_id=new.competition_id and status='running') then
    return new;
  end if;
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
    select user_id into v_owner from public.group_local_league_entries
      where telegram_chat_id=(select telegram_chat_id from public.group_local_leagues where competition_id=new.competition_id)
        and club_id=v_club_id;
    for v_index in 1..cardinality(v_ids) loop
      v_player_id:=v_ids[v_index];
      select overall into v_player_overall from public.players where id=v_player_id;
      select count(*) into v_goals from generate_series(1,v_score) g(n)
        where v_ids[((g.n-1)%cardinality(v_ids))+1]=v_player_id;
      v_rating:=least(10.0,round(6.0+(coalesce(v_player_overall,40)/25.0)+(v_goals*0.55)
        +case when (v_side=1 and new.home_score>new.away_score) or (v_side=2 and new.away_score>new.home_score) then 0.2
              when new.home_score=new.away_score then 0 else -0.2 end,2));
      if v_rating>v_best_rating then v_best_rating:=v_rating; v_potm:=v_player_id; end if;
      insert into public.group_local_league_player_stats(
        competition_id,player_id,club_id,user_id,appearances,goals,rating_total
      ) values(new.competition_id,v_player_id,v_club_id,v_owner,1,v_goals,v_rating)
      on conflict(competition_id,player_id) do update set
        appearances=public.group_local_league_player_stats.appearances+1,
        goals=public.group_local_league_player_stats.goals+excluded.goals,
        rating_total=public.group_local_league_player_stats.rating_total+excluded.rating_total,
        updated_at=now();
      if v_goals>0 then
        v_goal_scorers:=v_goal_scorers||jsonb_build_array(jsonb_build_object(
          'playerId',v_player_id,'clubId',v_club_id,'goals',v_goals
        ));
      end if;
    end loop;
  end loop;
  if v_potm is not null then
    update public.group_local_league_player_stats set player_of_match_count=player_of_match_count+1
      where competition_id=new.competition_id and player_id=v_potm;
  end if;
  update public.matches set match_data=coalesce(match_data,'{}'::jsonb)||
    jsonb_build_object('localLeagueGoalScorers',v_goal_scorers,'localLeaguePlayerOfMatchId',v_potm)
    where id=new.id;
  return new;
end;
$$;

create or replace function public.reward_group_local_league_match()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  chat_id bigint;
  hu uuid;
  au uuid;
  hr bigint;
  ar bigint;
  host_reward bigint;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' then return new; end if;
  select telegram_chat_id into chat_id from public.group_local_leagues
    where competition_id=new.competition_id and status='running';
  if chat_id is null then return new; end if;
  select user_id into hu from public.group_local_league_entries where telegram_chat_id=chat_id and club_id=new.home_club_id;
  select user_id into au from public.group_local_league_entries where telegram_chat_id=chat_id and club_id=new.away_club_id;
  if hu is null or au is null then return new; end if;
  hr:=20+case when new.home_score>new.away_score then 20 when new.home_score=new.away_score then 10 else 0 end;
  ar:=20+case when new.away_score>new.home_score then 20 when new.home_score=new.away_score then 10 else 0 end;
  host_reward:=10+case when new.home_score=new.away_score then 5 else 10 end;
  perform public.group_wallet_change(chat_id,hu,hr,'local_league_match','local-league:'||new.id||':home');
  perform public.group_wallet_change(chat_id,au,ar,'local_league_match','local-league:'||new.id||':away');
  perform public.post_club_ledger(new.home_club_id,'local-league:'||new.id||':home-coins','local_league_reward',10,'پاداش بازی لیگ محلی');
  perform public.post_club_ledger(new.away_club_id,'local-league:'||new.id||':away-coins','local_league_reward',10,'پاداش بازی لیگ محلی');
  insert into public.group_local_league_treasuries(telegram_chat_id,balance,total_earned)
    values(chat_id,host_reward,host_reward)
  on conflict(telegram_chat_id) do update set
    balance=public.group_local_league_treasuries.balance+excluded.balance,
    total_earned=public.group_local_league_treasuries.total_earned+excluded.total_earned,
    updated_at=now();
  return new;
end;
$$;

create or replace function public.advance_local_league_match()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_league record;
  v_slot record;
  v_winner uuid;
  v_home_rating numeric;
  v_away_rating numeric;
  v_runner_up uuid;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' or new.competition_id is null then
    return new;
  end if;
  select telegram_chat_id,format into v_league from public.group_local_leagues
    where competition_id=new.competition_id and status='running';
  if not found then return new; end if;

  if v_league.format='knockout' then
    select * into v_slot from public.group_local_league_bracket_slots where match_id=new.id for update;
    if not found then return new; end if;
    if new.home_score>new.away_score then
      v_winner:=new.home_club_id;
    elsif new.away_score>new.home_score then
      v_winner:=new.away_club_id;
    else
      select coalesce(avg(overall),0) into v_home_rating from public.players where club_id=new.home_club_id;
      select coalesce(avg(overall),0) into v_away_rating from public.players where club_id=new.away_club_id;
      if v_home_rating>v_away_rating then v_winner:=new.home_club_id;
      elsif v_away_rating>v_home_rating then v_winner:=new.away_club_id;
      else v_winner:=case when (('x'||substr(md5(new.id::text),1,7))::bit(32)::bigint%2)=0 then new.home_club_id else new.away_club_id end;
      end if;
      update public.matches set match_data=coalesce(match_data,'{}'::jsonb)||
        jsonb_build_object('knockoutWinnerClubId',v_winner,'decidedBy','rating_tiebreak') where id=new.id;
    end if;
    update public.group_local_league_bracket_slots
      set winner_club_id=v_winner,resolved=true where id=v_slot.id;
    perform public.advance_group_local_league_bracket(new.competition_id);
  else
    if not exists(select 1 from public.matches where competition_id=new.competition_id and status in ('scheduled','live')) then
      select club_id into v_winner from public.competition_entries
        where competition_id=new.competition_id
        order by points desc,(goals_for-goals_against) desc,goals_for desc,club_id
        limit 1;
      update public.competitions set status='completed',completed_at=coalesce(completed_at,now()),
        champion_club_id=v_winner where id=new.competition_id and status<>'completed';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.finalize_group_local_league_rewards()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  l record;
  e record;
  rank_no integer:=0;
  group_reward bigint;
  coin_reward bigint;
  key text;
  runner_up uuid;
  top_scorer record;
  best_player record;
  match_count integer;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' then return new; end if;
  select telegram_chat_id,format into l from public.group_local_leagues
    where competition_id=new.id and status='running' for update;
  if l.telegram_chat_id is null then return new; end if;

  if l.format='knockout' then
    select case when home_club_id=new.champion_club_id then away_club_id else home_club_id end
      into runner_up from public.matches
      where competition_id=new.id and competition_round=(select max(competition_round) from public.matches where competition_id=new.id)
        and status='completed' order by kickoff_at desc limit 1;
  end if;

  for e in
    select ce.club_id,gle.user_id
    from public.competition_entries ce
    join public.group_local_league_entries gle
      on gle.telegram_chat_id=l.telegram_chat_id and gle.club_id=ce.club_id
    where ce.competition_id=new.id
    order by
      case when ce.club_id=new.champion_club_id then 0 when ce.club_id=runner_up then 1 else 2 end,
      ce.points desc,(ce.goals_for-ce.goals_against) desc,ce.goals_for desc,ce.club_id
  loop
    rank_no:=rank_no+1;
    group_reward:=50+case when rank_no=1 then 300 when rank_no=2 then 150 when rank_no<=4 then 75 else 0 end;
    coin_reward:=25+case when rank_no=1 then 150 when rank_no=2 then 75 when rank_no<=4 then 40 else 0 end;
    key:='local-league-final:'||new.id||':'||e.club_id;
    insert into public.group_local_league_rewards(
      telegram_chat_id,competition_id,user_id,club_id,reward_type,group_currency,coins,idempotency_key
    ) values(
      l.telegram_chat_id,new.id,e.user_id,e.club_id,
      case when rank_no=1 then 'champion' when rank_no=2 then 'runner_up' when rank_no<=4 then 'top_four' else 'participation' end,
      group_reward,coin_reward,key
    ) on conflict(idempotency_key) do nothing;
    if found then
      perform public.group_wallet_change(l.telegram_chat_id,e.user_id,group_reward,'local_league_final_reward',key||':wallet');
      perform public.post_club_ledger(e.club_id,key||':coins','local_league_final_reward',coin_reward,
        case when rank_no=1 then 'جایزه قهرمانی لیگ محلی' when rank_no=2 then 'جایزه نایب‌قهرمانی لیگ محلی' else 'جایزه پایان لیگ محلی' end);
      update public.group_local_league_entries set final_rank=rank_no,
        reward_group_currency=group_reward,reward_coins=coin_reward
        where telegram_chat_id=l.telegram_chat_id and club_id=e.club_id;
    end if;
  end loop;

  select count(*) into match_count from public.matches where competition_id=new.id and status='completed';
  insert into public.group_local_league_treasuries(telegram_chat_id,balance,total_earned)
    values(l.telegram_chat_id,100+(match_count*5),100+(match_count*5))
  on conflict(telegram_chat_id) do update set
    balance=public.group_local_league_treasuries.balance+excluded.balance,
    total_earned=public.group_local_league_treasuries.total_earned+excluded.total_earned,
    updated_at=now();

  select s.player_id,s.club_id,s.user_id,s.goals,s.appearances,s.rating_total,
    p.full_name,p.position
  into top_scorer
  from public.group_local_league_player_stats s join public.players p on p.id=s.player_id
  where s.competition_id=new.id and s.user_id is not null
  order by s.goals desc,s.rating_total/greatest(s.appearances,1) desc,s.player_id limit 1;
  if top_scorer.player_id is not null then
    key:='local-league-top-scorer:'||new.id||':'||top_scorer.player_id;
    insert into public.group_local_league_rewards(
      telegram_chat_id,competition_id,user_id,club_id,player_id,reward_type,group_currency,coins,idempotency_key
    ) values(l.telegram_chat_id,new.id,top_scorer.user_id,top_scorer.club_id,top_scorer.player_id,
      'top_scorer',200,100,key) on conflict(idempotency_key) do nothing;
    if found then
      perform public.group_wallet_change(l.telegram_chat_id,top_scorer.user_id,200,'local_league_player_award',key||':wallet');
      perform public.post_club_ledger(top_scorer.club_id,key||':coins','local_league_player_award',100,'جایزه آقای گل لیگ محلی');
    end if;
  end if;

  select s.player_id,s.club_id,s.user_id,s.goals,s.appearances,s.rating_total,
    p.full_name,p.position
  into best_player
  from public.group_local_league_player_stats s join public.players p on p.id=s.player_id
  where s.competition_id=new.id and s.user_id is not null and s.appearances>0
  order by s.rating_total/greatest(s.appearances,1) desc,s.player_of_match_count desc,s.goals desc,s.player_id limit 1;
  if best_player.player_id is not null then
    key:='local-league-best-player:'||new.id||':'||best_player.player_id;
    insert into public.group_local_league_rewards(
      telegram_chat_id,competition_id,user_id,club_id,player_id,reward_type,group_currency,coins,idempotency_key
    ) values(l.telegram_chat_id,new.id,best_player.user_id,best_player.club_id,best_player.player_id,
      'best_player',150,75,key) on conflict(idempotency_key) do nothing;
    if found then
      perform public.group_wallet_change(l.telegram_chat_id,best_player.user_id,150,'local_league_player_award',key||':wallet');
      perform public.post_club_ledger(best_player.club_id,key||':coins','local_league_player_award',75,'جایزه بهترین بازیکن لیگ محلی');
    end if;
  end if;

  update public.group_local_leagues set status='completed',enabled=false where competition_id=new.id;
  return new;
end;
$$;

create or replace function public.process_group_local_league_tick()
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  x record;
  started integer:=0;
  cancelled integer:=0;
  resolved integer:=0;
  started_ids uuid[]:='{}'::uuid[];
begin
  for x in
    select telegram_chat_id from public.group_local_leagues
    where status='registration' and registration_deadline_at<=now()
    order by registration_deadline_at for update skip locked limit 50
  loop
    if (select count(*) from public.group_local_league_entries where telegram_chat_id=x.telegram_chat_id)>=4 then
      begin
        started_ids:=array_append(started_ids,public.start_group_local_league(x.telegram_chat_id));
        started:=started+1;
      exception when others then
        raise warning 'local league start failed for group %: %',x.telegram_chat_id,sqlerrm;
      end;
    else
      update public.group_local_leagues set enabled=false,status='cancelled',cancelled_at=now()
        where telegram_chat_id=x.telegram_chat_id;
      cancelled:=cancelled+1;
    end if;
  end loop;

  for x in
    select m.id from public.matches m
    join public.group_local_leagues l on l.competition_id=m.competition_id
    where m.status='scheduled' and m.kickoff_at<=now() and l.status='running'
    order by m.kickoff_at limit 100
  loop
    begin
      perform public.resolve_match(x.id);
      resolved:=resolved+1;
    exception when others then
      raise warning 'local league match failed %: %',x.id,sqlerrm;
    end;
  end loop;
  return jsonb_build_object('started',started,'startedCompetitionIds',started_ids,'cancelled',cancelled,'resolved',resolved);
end;
$$;

drop trigger if exists matches_record_group_local_league_player_stats on public.matches;
create trigger matches_record_group_local_league_player_stats
after update of status on public.matches for each row execute function public.record_group_local_league_player_stats();

drop trigger if exists matches_reward_group_local_league on public.matches;
create trigger matches_reward_group_local_league
after update of status on public.matches for each row execute function public.reward_group_local_league_match();

drop trigger if exists matches_advance_local_league on public.matches;
create trigger matches_advance_local_league
after update of status on public.matches for each row execute function public.advance_local_league_match();

drop trigger if exists competitions_finalize_group_local_league_rewards on public.competitions;
create trigger competitions_finalize_group_local_league_rewards
after update of status on public.competitions for each row execute function public.finalize_group_local_league_rewards();

alter table public.group_local_league_treasuries enable row level security;
alter table public.group_local_league_player_stats enable row level security;
alter table public.group_local_league_bracket_slots enable row level security;
revoke all on public.group_local_league_treasuries,public.group_local_league_player_stats,public.group_local_league_bracket_slots from public,anon,authenticated;
revoke all on public.group_local_league_rewards from public,anon,authenticated;

revoke all on function public.activate_group_local_league(bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.activate_group_local_league(bigint,uuid,text) to service_role;
revoke all on function public.join_group_local_league(bigint,uuid,uuid) from public,anon,authenticated;
grant execute on function public.join_group_local_league(bigint,uuid,uuid) to service_role;
revoke all on function public.start_group_local_league(bigint) from public,anon,authenticated;
grant execute on function public.start_group_local_league(bigint) to service_role;
revoke all on function public.process_group_local_league_tick() from public,anon,authenticated;
grant execute on function public.process_group_local_league_tick() to service_role;
revoke all on function public.advance_group_local_league_bracket(uuid) from public,anon,authenticated;
revoke all on function public.create_group_local_league_bracket(uuid,uuid[],timestamptz) from public,anon,authenticated;
revoke all on function public.record_group_local_league_player_stats() from public,anon,authenticated;
revoke all on function public.reward_group_local_league_match() from public,anon,authenticated;
revoke all on function public.advance_local_league_match() from public,anon,authenticated;
revoke all on function public.finalize_group_local_league_rewards() from public,anon,authenticated;
