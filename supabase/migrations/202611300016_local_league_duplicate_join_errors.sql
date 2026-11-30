-- Return stable, user-friendly errors for duplicate local league registrations.
create or replace function public.join_group_local_league(p_chat_id bigint,p_user_id uuid,p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_league public.group_local_leagues%rowtype;
  v_count integer;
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
  insert into public.group_local_league_entries(telegram_chat_id,user_id,club_id)
    values(p_chat_id,p_user_id,p_club_id);
  return jsonb_build_object(
    'joined',true,'count',v_count+1,'minimumTeams',4,
    'registrationDeadlineAt',v_league.registration_deadline_at
  );
end;
$$;
revoke all on function public.join_group_local_league(bigint,uuid,uuid) from public,anon,authenticated;
grant execute on function public.join_group_local_league(bigint,uuid,uuid) to service_role;