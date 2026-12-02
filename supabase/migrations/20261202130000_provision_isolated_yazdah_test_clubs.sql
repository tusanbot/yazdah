-- Isolated, reversible-by-tag test clubs for the local group league and eight-club pyramid.
alter table public.game_users
  add column if not exists is_test boolean not null default false;
alter table public.clubs
  add column if not exists is_test boolean not null default false;

create or replace function public.ensure_yazdah_test_club(p_kind text, p_ordinal integer)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_telegram_id bigint;
  v_user_id uuid;
  v_club_id uuid;
  v_name text;
  v_slug text;
begin
  if p_kind not in ('local','pyramid') or p_ordinal not between 1 and 6
     or (p_kind='local' and p_ordinal>2) then
    raise exception 'test_club_key_invalid' using errcode='22023';
  end if;

  if p_kind='local' then
    v_telegram_id:=-900000000000000-p_ordinal;
    v_name:=case p_ordinal when 1 then 'تیم آزمایشی محلی ۱' else 'تیم آزمایشی محلی ۲' end;
    v_slug:='qa-yazdah-local-'||lpad(p_ordinal::text,2,'0');
  else
    v_telegram_id:=-900000000000100-p_ordinal;
    v_name:='تیم آزمایشی هرمی '||p_ordinal;
    v_slug:='qa-yazdah-pyramid-'||lpad(p_ordinal::text,2,'0');
  end if;

  insert into public.game_users(telegram_user_id,username,first_name,last_name,language_code,is_test)
  values(v_telegram_id,null,v_name,'مالک سیستمی','fa',true)
  on conflict(telegram_user_id) do update
    set username=null,first_name=excluded.first_name,last_name=excluded.last_name,
        language_code='fa',is_test=true,updated_at=now()
    where public.game_users.is_test=true
  returning id into v_user_id;

  if v_user_id is null then
    raise exception 'reserved_test_telegram_id_conflict' using errcode='23505';
  end if;

  select c.id into v_club_id
  from public.club_memberships cm
  join public.clubs c on c.id=cm.club_id
  where cm.user_id=v_user_id and cm.role='owner';

  if v_club_id is null then
    v_club_id:=public.create_club_for_user(v_user_id,v_name,v_slug,null,null,null);
  else
    if not exists(select 1 from public.clubs where id=v_club_id and is_test) then
      raise exception 'test_owner_has_non_test_club' using errcode='23505';
    end if;
  end if;

  update public.clubs set is_test=true,updated_at=now() where id=v_club_id;
  return jsonb_build_object('userId',v_user_id,'clubId',v_club_id,'name',v_name,'slug',v_slug);
end;
$$;

create or replace function public.suppress_yazdah_test_pyramid_notice()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if exists(select 1 from public.game_users where telegram_user_id=new.telegram_user_id and is_test) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists suppress_yazdah_test_pyramid_notice on public.pyramid_league_notification_outbox;
create trigger suppress_yazdah_test_pyramid_notice
before insert on public.pyramid_league_notification_outbox
for each row execute function public.suppress_yazdah_test_pyramid_notice();

create or replace function public.provision_yazdah_test_clubs()
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_local_1 jsonb;
  v_local_2 jsonb;
  v_test jsonb;
  v_pyramid_tier smallint;
  v_waiting integer;
  v_created integer:=0;
  v_index integer;
  v_group_count integer;
  v_result jsonb:='[]'::jsonb;
begin
  -- Keep the local group threshold at four; never overwrite a league that has started.
  insert into public.telegram_game_groups(telegram_chat_id,title,linked_by_user_id)
  values(-1002356353761,'گروه تست یازده',null)
  on conflict(telegram_chat_id) do nothing;

  insert into public.group_local_leagues(
    telegram_chat_id,enabled,format,status,minimum_teams,registration_minutes,first_match_delay_minutes,
    registration_deadline_at
  ) values(-1002356353761,true,'round_robin','registration',4,5,2,now()+interval '5 minutes')
  on conflict(telegram_chat_id) do update set
    enabled=true,status='registration',minimum_teams=4,registration_minutes=5,
    first_match_delay_minutes=2,registration_deadline_at=now()+interval '5 minutes',
    started_at=null,cancelled_at=null
  where public.group_local_leagues.competition_id is null
    and public.group_local_leagues.status<>'running';

  if not exists(select 1 from public.group_local_leagues
    where telegram_chat_id=-1002356353761 and enabled and status='registration'
      and competition_id is null) then
    raise exception 'test_group_local_league_already_running' using errcode='23505';
  end if;

  v_local_1:=public.ensure_yazdah_test_club('local',1);
  v_local_2:=public.ensure_yazdah_test_club('local',2);

  insert into public.group_local_league_entries(telegram_chat_id,user_id,club_id)
  values
    (-1002356353761,(v_local_1->>'userId')::uuid,(v_local_1->>'clubId')::uuid),
    (-1002356353761,(v_local_2->>'userId')::uuid,(v_local_2->>'clubId')::uuid)
  on conflict do nothing;

  select count(*) into v_group_count from public.group_local_league_entries
  where telegram_chat_id=-1002356353761;

  -- Six additional system-owned test clubs fill the eight-club pyramid tier
  -- alongside the two real clubs that have already requested entry.
  select q.tier_id,count(*) into v_pyramid_tier,v_waiting
  from public.pyramid_league_queue q
  where q.status='waiting'
  group by q.tier_id
  order by count(*) desc,min(q.joined_at),q.tier_id
  limit 1;

  if coalesce(v_waiting,0)<2 then
    raise exception 'pyramid_test_requires_two_existing_waiting_requests' using errcode='22023';
  end if;

  for v_index in 1..6 loop
    select count(*) into v_waiting from public.pyramid_league_queue
    where tier_id=v_pyramid_tier and status='waiting';
    exit when v_waiting>=8;

    v_test:=public.ensure_yazdah_test_club('pyramid',v_index);
    if not exists(select 1 from public.pyramid_league_queue
      where club_id=(v_test->>'clubId')::uuid and status in ('waiting','assigned')) then
      insert into public.club_pyramid_progress(club_id,tier_id)
      values((v_test->>'clubId')::uuid,v_pyramid_tier)
      on conflict(club_id) do update set tier_id=excluded.tier_id;
      perform public.join_pyramid_league((v_test->>'userId')::uuid,(v_test->>'clubId')::uuid);
      v_created:=v_created+1;
    end if;
    v_result:=v_result||jsonb_build_array(v_test);
  end loop;

  perform public.process_pyramid_league_queue(v_pyramid_tier);

  select count(*) into v_waiting from public.pyramid_league_queue
  where tier_id=v_pyramid_tier and status='waiting';

  return jsonb_build_object(
    'localLeague',jsonb_build_object('chatId',-1002356353761,'minimumTeams',4,
      'registrationMinutes',5,'firstMatchDelayMinutes',2,'registeredTeams',v_group_count,
      'syntheticClubs',jsonb_build_array(v_local_1,v_local_2)),
    'pyramid',jsonb_build_object('tierId',v_pyramid_tier,'newTestClubsQueued',v_created,
      'waitingAfterProvision',v_waiting,'requiredTeams',8,'testClubs',v_result)
  );
end;
$$;

revoke all on function public.ensure_yazdah_test_club(text,integer) from public,anon,authenticated;
revoke all on function public.suppress_yazdah_test_pyramid_notice() from public,anon,authenticated;
revoke all on function public.provision_yazdah_test_clubs() from public,anon,authenticated;
grant execute on function public.provision_yazdah_test_clubs() to service_role;
