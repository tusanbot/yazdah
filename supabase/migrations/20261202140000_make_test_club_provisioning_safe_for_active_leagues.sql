-- Safe retry of isolated test-club provisioning after the designated local league has started.
-- A running league and its competition fixtures are deliberately left untouched.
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
  v_group_count integer:=0;
  v_local_status text;
  v_local_competition uuid;
  v_local_enabled boolean;
  v_local_minimum_teams integer;
  v_local_test_clubs jsonb:='[]'::jsonb;
  v_result jsonb:='[]'::jsonb;
begin
  insert into public.telegram_game_groups(telegram_chat_id,title,linked_by_user_id)
  values(-1002356353761,'گروه تست یازده',null)
  on conflict(telegram_chat_id) do nothing;

  insert into public.group_local_leagues(
    telegram_chat_id,enabled,format,status,minimum_teams,registration_minutes,first_match_delay_minutes,
    registration_deadline_at
  ) values(-1002356353761,true,'round_robin','registration',4,5,2,now()+interval '5 minutes')
  on conflict(telegram_chat_id) do nothing;

  select status,competition_id,enabled,minimum_teams
    into v_local_status,v_local_competition,v_local_enabled,v_local_minimum_teams
  from public.group_local_leagues
  where telegram_chat_id=-1002356353761
  for update;

  if v_local_status<>'running' and v_local_competition is null then
    if v_local_status is distinct from 'registration' or not coalesce(v_local_enabled,false) then
      update public.group_local_leagues set
        enabled=true,status='registration',minimum_teams=4,registration_minutes=5,
        first_match_delay_minutes=2,registration_deadline_at=now()+interval '5 minutes',
        started_at=null,cancelled_at=null
      where telegram_chat_id=-1002356353761;
    else
      update public.group_local_leagues set
        minimum_teams=4,registration_minutes=5,first_match_delay_minutes=2,
        registration_deadline_at=case
          when registration_deadline_at is null or registration_deadline_at<=now()
            then now()+interval '5 minutes'
          else registration_deadline_at
        end
      where telegram_chat_id=-1002356353761;
    end if;

    v_local_1:=public.ensure_yazdah_test_club('local',1);
    v_local_2:=public.ensure_yazdah_test_club('local',2);
    insert into public.group_local_league_entries(telegram_chat_id,user_id,club_id)
    values
      (-1002356353761,(v_local_1->>'userId')::uuid,(v_local_1->>'clubId')::uuid),
      (-1002356353761,(v_local_2->>'userId')::uuid,(v_local_2->>'clubId')::uuid)
    on conflict do nothing;
    v_local_test_clubs:=jsonb_build_array(v_local_1,v_local_2);
    v_local_status:='registration';
  else
    -- These are configuration defaults for the next local league only. The current
    -- competition, its entries, status, and fixtures remain unchanged.
    update public.group_local_leagues set
      minimum_teams=4,registration_minutes=5,first_match_delay_minutes=2
    where telegram_chat_id=-1002356353761;
  end if;

  select status,competition_id,minimum_teams
    into v_local_status,v_local_competition,v_local_minimum_teams
  from public.group_local_leagues
  where telegram_chat_id=-1002356353761;

  select count(*) into v_group_count
  from public.group_local_league_entries
  where telegram_chat_id=-1002356353761;

  -- Six isolated clubs are queued beside the two real clubs already waiting in one tier.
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
    'localLeague',jsonb_build_object(
      'chatId',-1002356353761,
      'minimumTeams',v_local_minimum_teams,
      'status',v_local_status,
      'competitionId',v_local_competition,
      'registeredTeams',v_group_count,
      'alreadyRunning',v_local_status='running',
      'syntheticClubs',v_local_test_clubs
    ),
    'pyramid',jsonb_build_object(
      'tierId',v_pyramid_tier,
      'newTestClubsQueued',v_created,
      'waitingAfterProvision',v_waiting,
      'requiredTeams',8,
      'testClubs',v_result
    )
  );
end;
$$;

revoke all on function public.provision_yazdah_test_clubs() from public,anon,authenticated;
grant execute on function public.provision_yazdah_test_clubs() to service_role;
