-- Friendly match requests with atomic Tehran-day limits and configurable local-league minimum.
alter table public.group_local_leagues
  add column if not exists minimum_teams integer not null default 4
    check (minimum_teams between 2 and 64),
  add column if not exists registration_minutes integer not null default 1440
    check (registration_minutes between 1 and 10080),
  add column if not exists first_match_delay_minutes integer
    check (first_match_delay_minutes between 1 and 10080);

create table if not exists public.friendly_match_requests (
  id uuid primary key default gen_random_uuid(),
  requester_user_id uuid not null references public.game_users(id) on delete cascade,
  requester_club_id uuid not null references public.clubs(id) on delete cascade,
  opponent_club_id uuid not null references public.clubs(id) on delete cascade,
  mode text not null check (mode in ('immediate','scheduled')),
  kickoff_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected','cancelled')),
  match_id uuid unique references public.matches(id) on delete set null,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (requester_club_id <> opponent_club_id)
);
create index if not exists friendly_requests_requester_recent_idx
  on public.friendly_match_requests(requester_club_id,created_at desc);
create index if not exists friendly_requests_opponent_recent_idx
  on public.friendly_match_requests(opponent_club_id,status,created_at desc);

create table if not exists public.friendly_match_daily_limits (
  club_id uuid not null references public.clubs(id) on delete cascade,
  local_date date not null,
  request_id uuid not null references public.friendly_match_requests(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (club_id,local_date),
  unique (request_id,club_id)
);
create index if not exists friendly_match_daily_request_idx
  on public.friendly_match_daily_limits(request_id);

alter table public.friendly_match_requests enable row level security;
alter table public.friendly_match_daily_limits enable row level security;
revoke all on public.friendly_match_requests,public.friendly_match_daily_limits from public,anon,authenticated;

create or replace function public.create_friendly_match_request(
  p_user_id uuid,
  p_opponent_club_id uuid,
  p_mode text,
  p_kickoff_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_requester_club_id uuid;
  v_opponent_owner uuid;
  v_request_id uuid;
  v_kickoff timestamptz;
  v_local_date date;
begin
  if p_user_id is null or p_opponent_club_id is null or p_mode not in ('immediate','scheduled') then
    raise exception 'friendly_request_input_invalid' using errcode='22023';
  end if;
  select club_id into v_requester_club_id from public.club_memberships
    where user_id=p_user_id and role='owner';
  if v_requester_club_id is null then raise exception 'club_not_found' using errcode='P0002'; end if;
  if v_requester_club_id=p_opponent_club_id then
    raise exception 'friendly_same_club' using errcode='22023';
  end if;
  select user_id into v_opponent_owner from public.club_memberships
    where club_id=p_opponent_club_id and role='owner';
  if v_opponent_owner is null then raise exception 'friendly_opponent_not_found' using errcode='P0002'; end if;
  perform 1 from public.clubs where id in (v_requester_club_id,p_opponent_club_id) order by id for update;
  if p_mode='immediate' then
    v_kickoff:=now();
  else
    if p_kickoff_at is null or p_kickoff_at<now()+interval '5 minutes'
      or p_kickoff_at>now()+interval '30 days' then
      raise exception 'friendly_kickoff_invalid' using errcode='22023';
    end if;
    v_kickoff:=p_kickoff_at;
  end if;
  v_local_date:=(v_kickoff at time zone 'Asia/Tehran')::date;
  insert into public.friendly_match_requests(
    requester_user_id,requester_club_id,opponent_club_id,mode,kickoff_at
  ) values(p_user_id,v_requester_club_id,p_opponent_club_id,p_mode,v_kickoff)
  returning id into v_request_id;

  -- Both clubs reserve their single friendly slot for the Tehran calendar day.
  insert into public.friendly_match_daily_limits(club_id,local_date,request_id)
    values(v_requester_club_id,v_local_date,v_request_id),
          (p_opponent_club_id,v_local_date,v_request_id);

  insert into public.game_inbox(user_id,category,title,body,payload)
  values(v_opponent_owner,'friendly_match','درخواست بازی دوستانه',
    case when p_mode='immediate' then 'یک باشگاه درخواست بازی فوری داده است؛ برای شروع، درخواست را تأیید کن.'
      else 'یک باشگاه برای بازی دوستانه زمان مشخصی پیشنهاد داده است.' end,
    jsonb_build_object('friendlyRequestId',v_request_id,'requesterClubId',v_requester_club_id,'kickoffAt',v_kickoff));

  return jsonb_build_object('requestId',v_request_id,'status','pending','mode',p_mode,
    'kickoffAt',v_kickoff,'localDate',v_local_date);
end;
$$;

create or replace function public.respond_friendly_match_request(
  p_request_id uuid,
  p_user_id uuid,
  p_accept boolean
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  r public.friendly_match_requests%rowtype;
  v_owned_club_id uuid;
  v_match_id uuid;
  v_kickoff timestamptz;
  v_local_date date;
begin
  if p_request_id is null or p_user_id is null or p_accept is null then
    raise exception 'friendly_response_invalid' using errcode='22023';
  end if;
  select club_id into v_owned_club_id from public.club_memberships
    where user_id=p_user_id and role='owner';
  if v_owned_club_id is null then raise exception 'club_not_found' using errcode='P0002'; end if;
  select * into r from public.friendly_match_requests where id=p_request_id for update;
  if not found then raise exception 'friendly_request_not_found' using errcode='P0002'; end if;
  if r.opponent_club_id<>v_owned_club_id then
    raise exception 'friendly_response_not_authorized' using errcode='42501';
  end if;
  if r.status<>'pending' then raise exception 'friendly_request_not_pending' using errcode='22023'; end if;

  if not p_accept then
    update public.friendly_match_requests set status='rejected',responded_at=now(),updated_at=now()
      where id=r.id;
    delete from public.friendly_match_daily_limits where request_id=r.id;
    insert into public.game_inbox(user_id,category,title,body,payload)
    values(r.requester_user_id,'friendly_match','درخواست بازی دوستانه رد شد',
      'باشگاه مقابل درخواست بازی دوستانه را رد کرد.',jsonb_build_object('friendlyRequestId',r.id));
    return jsonb_build_object('status','rejected','requestId',r.id);
  end if;

  if r.mode='immediate' then
    v_local_date:=(now() at time zone 'Asia/Tehran')::date;
    -- If the request crossed Tehran midnight before acceptance, move both reservations
    -- to the actual match day; a collision correctly prevents a second daily friendly.
    begin
      update public.friendly_match_daily_limits set local_date=v_local_date where request_id=r.id;
    exception when unique_violation then
      raise exception 'friendly_daily_limit_reached' using errcode='23505';
    end;
    v_kickoff:=now();
  else
    v_kickoff:=r.kickoff_at;
  end if;
  if r.mode='scheduled' and v_kickoff<=now() then
    raise exception 'friendly_request_time_passed' using errcode='22023';
  end if;
  insert into public.matches(home_club_id,away_club_id,kickoff_at,match_data)
  values(r.requester_club_id,r.opponent_club_id,v_kickoff,
    jsonb_build_object('matchType','friendly','friendlyRequestId',r.id,'friendlyMode',r.mode))
  returning id into v_match_id;
  update public.friendly_match_requests set status='accepted',match_id=v_match_id,
    kickoff_at=v_kickoff,responded_at=now(),updated_at=now() where id=r.id;
  insert into public.game_inbox(user_id,category,title,body,payload)
  values(r.requester_user_id,'friendly_match','درخواست بازی دوستانه تأیید شد',
    case when r.mode='immediate' then 'حریف درخواست بازی فوری را تأیید کرد؛ مسابقه بلافاصله اجرا می‌شود.'
      else 'حریف درخواست بازی دوستانه را تأیید کرد.' end,
    jsonb_build_object('friendlyRequestId',r.id,'matchId',v_match_id,'kickoffAt',v_kickoff));
  return jsonb_build_object('status','accepted','requestId',r.id,'matchId',v_match_id,
    'mode',r.mode,'kickoffAt',v_kickoff,'immediate',(r.mode='immediate'));
end;
$$;

revoke all on function public.create_friendly_match_request(uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.create_friendly_match_request(uuid,uuid,text,timestamptz) to service_role;
revoke all on function public.respond_friendly_match_request(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.respond_friendly_match_request(uuid,uuid,boolean) to service_role;

create or replace function public.activate_group_local_league(
  p_chat_id bigint,p_actor_user_id uuid,p_format text default 'round_robin'
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $fn$
declare
  v_league public.group_local_leagues%rowtype;
  v_min integer:=4;
  v_minutes integer:=1440;
  v_deadline timestamptz;
begin
  if p_format not in ('round_robin','knockout') then
    raise exception 'local_league_format_invalid' using errcode='22023';
  end if;
  select * into v_league from public.group_local_leagues where telegram_chat_id=p_chat_id for update;
  if found and v_league.status='running' then
    raise exception 'local_league_already_started' using errcode='23505';
  end if;
  if found then
    v_min:=coalesce(v_league.minimum_teams,4);
    v_minutes:=coalesce(v_league.registration_minutes,1440);
  end if;
  v_deadline:=now()+make_interval(mins=>v_minutes);
  insert into public.group_local_leagues(
    telegram_chat_id,enabled,activated_by_user_id,activated_at,competition_id,format,status,
    registration_deadline_at,started_at,cancelled_at,minimum_teams,registration_minutes
  ) values (
    p_chat_id,true,p_actor_user_id,now(),null,p_format,'registration',v_deadline,null,null,v_min,v_minutes
  )
  on conflict(telegram_chat_id) do update set
    enabled=true,activated_by_user_id=excluded.activated_by_user_id,activated_at=now(),
    competition_id=null,format=excluded.format,status='registration',
    registration_deadline_at=v_deadline,started_at=null,cancelled_at=null;
  delete from public.group_local_league_entries where telegram_chat_id=p_chat_id;
  return jsonb_build_object(
    'enabled',true,'format',p_format,'status','registration',
    'registrationDeadlineAt',v_deadline,'minimumTeams',v_min
  );
end;
$fn$;

create or replace function public.join_group_local_league(p_chat_id bigint,p_user_id uuid,p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_league public.group_local_leagues%rowtype; v_count integer; v_min integer;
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
  if exists(select 1 from public.group_local_league_entries where telegram_chat_id=p_chat_id and user_id=p_user_id) then
    raise exception 'local_league_already_joined' using errcode='23505';
  end if;
  if exists(select 1 from public.group_local_league_entries where telegram_chat_id=p_chat_id and club_id=p_club_id) then
    raise exception 'local_league_club_already_joined' using errcode='23505';
  end if;
  select count(*) into v_count from public.group_local_league_entries where telegram_chat_id=p_chat_id;
  if v_count>=64 then raise exception 'local_league_full' using errcode='22023'; end if;
  v_min:=coalesce(v_league.minimum_teams,4);
  insert into public.group_local_league_entries(telegram_chat_id,user_id,club_id)
    values(p_chat_id,p_user_id,p_club_id);
  return jsonb_build_object('joined',true,'count',v_count+1,'minimumTeams',v_min,
    'registrationDeadlineAt',v_league.registration_deadline_at);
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
  v_min integer;
begin
  select * into l from public.group_local_leagues where telegram_chat_id=p_chat_id for update;
  if not found then raise exception 'local_league_not_configured' using errcode='P0002'; end if;
  if l.status<>'registration' or l.registration_deadline_at is null or l.registration_deadline_at>now() then
    raise exception 'local_league_registration_not_due' using errcode='22023';
  end if;
  select array_agg(club_id order by joined_at,user_id),count(*) into ids,n
    from public.group_local_league_entries where telegram_chat_id=p_chat_id;
  v_min:=coalesce(l.minimum_teams,4);
  if coalesce(n,0)<v_min then
    update public.group_local_leagues set enabled=false,status='cancelled',cancelled_at=now()
      where telegram_chat_id=p_chat_id;
    return null;
  end if;
  select coalesce(nullif(trim(title),''),'گروه تلگرام') into title_text
    from public.telegram_game_groups where telegram_chat_id=p_chat_id;
  if l.first_match_delay_minutes is not null then
    kickoff:=now()+make_interval(mins=>l.first_match_delay_minutes);
  else
    kickoff:=(date_trunc('day',now() at time zone 'Asia/Tehran')+interval '1 day 23 hours') at time zone 'Asia/Tehran';
  end if;
  if l.format='round_robin' then
    cid:=public.create_competition_schedule(left('لیگ محلی '||title_text,100),
      'league',extract(year from now())::int,ids,kickoff,1440);
    update public.competitions set status='running' where id=cid;
  else
    if n<4 then raise exception 'local_league_knockout_needs_four_clubs' using errcode='22023'; end if;
    insert into public.competitions(name,competition_type,season,status,starts_at)
      values(left('لیگ حذفی محلی '||title_text,100),'tournament',extract(year from now())::int,'running',kickoff)
      returning id into cid;
    insert into public.competition_entries(competition_id,club_id,seed)
      select cid,x.id,x.ord from unnest(ids) with ordinality x(id,ord);
    perform public.create_group_local_league_bracket(cid,ids,kickoff);
  end if;
  update public.group_local_leagues set competition_id=cid,status='running',started_at=now(),enabled=false
    where telegram_chat_id=p_chat_id;
  return cid;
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
  started_chat_ids bigint[]:='{}'::bigint[];
  cancelled_ids bigint[]:='{}'::bigint[];
  v_started_competition_id uuid;
begin
  for x in
    select telegram_chat_id,coalesce(minimum_teams,4) as minimum_teams
    from public.group_local_leagues
    where status='registration' and registration_deadline_at<=now()
    order by registration_deadline_at for update skip locked limit 50
  loop
    if (select count(*) from public.group_local_league_entries where telegram_chat_id=x.telegram_chat_id)>=x.minimum_teams then
      begin
        v_started_competition_id:=public.start_group_local_league(x.telegram_chat_id);
        if v_started_competition_id is not null then
          started_ids:=array_append(started_ids,v_started_competition_id);
          started_chat_ids:=array_append(started_chat_ids,x.telegram_chat_id);
          started:=started+1;
        end if;
      exception when others then
        raise warning 'local league start failed for group %: %',x.telegram_chat_id,sqlerrm;
      end;
    else
      update public.group_local_leagues set enabled=false,status='cancelled',cancelled_at=now()
        where telegram_chat_id=x.telegram_chat_id;
      cancelled_ids:=array_append(cancelled_ids,x.telegram_chat_id);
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
  return jsonb_build_object('started',started,'startedCompetitionIds',started_ids,
    'startedChatIds',started_chat_ids,'cancelled',cancelled,'cancelledChatIds',cancelled_ids,'resolved',resolved);
end;
$$;

revoke all on function public.join_group_local_league(bigint,uuid,uuid) from public,anon,authenticated;
grant execute on function public.join_group_local_league(bigint,uuid,uuid) to service_role;
revoke all on function public.start_group_local_league(bigint) from public,anon,authenticated;
grant execute on function public.start_group_local_league(bigint) to service_role;
revoke all on function public.process_group_local_league_tick() from public,anon,authenticated;
grant execute on function public.process_group_local_league_tick() to service_role;

-- Pre-register the designated test group with a two-team, short-window local-league profile.
-- The two real club owners still join through the normal Telegram-authenticated Mini App flow.
insert into public.telegram_game_groups(telegram_chat_id,title,linked_by_user_id)
values(-1002356353761,'گروه تست یازده',null)
on conflict(telegram_chat_id) do nothing;

insert into public.group_local_leagues(
  telegram_chat_id,enabled,format,status,minimum_teams,registration_minutes,first_match_delay_minutes
) values(-1002356353761,false,'round_robin','cancelled',2,5,2)
on conflict(telegram_chat_id) do update set
  minimum_teams=2,registration_minutes=5,first_match_delay_minutes=2;

revoke all on function public.activate_group_local_league(bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.activate_group_local_league(bigint,uuid,text) to service_role;

grant select,insert,update,delete on public.friendly_match_requests,
  public.friendly_match_daily_limits to service_role;
