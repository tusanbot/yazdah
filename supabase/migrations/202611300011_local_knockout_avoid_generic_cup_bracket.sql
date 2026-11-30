-- Keep the shared cup lifecycle from generating a second bracket for local knockout leagues.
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
    -- 'tournament' avoids the generic 'cup' trigger creating a competing bracket.
    insert into public.competitions(name,competition_type,season,status,starts_at)
      values(left('لیگ حذفی محلی '||title_text,100),'tournament',extract(year from now())::int,'running',kickoff)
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
revoke all on function public.start_group_local_league(bigint) from public,anon,authenticated;
grant execute on function public.start_group_local_league(bigint) to service_role;