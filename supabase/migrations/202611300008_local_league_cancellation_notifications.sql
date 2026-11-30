-- Return cancelled local league group ids so the scheduled worker can notify them.
create or replace function public.process_group_local_league_tick()
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  x record;
  started integer:=0;
  cancelled integer:=0;
  resolved integer:=0;
  started_ids uuid[]:='{}'::uuid[];
  cancelled_ids bigint[]:='{}'::bigint[];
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
  return jsonb_build_object(
    'started',started,'startedCompetitionIds',started_ids,
    'cancelled',cancelled,'cancelledChatIds',cancelled_ids,'resolved',resolved
  );
end;
$$;
revoke all on function public.process_group_local_league_tick() from public,anon,authenticated;
grant execute on function public.process_group_local_league_tick() to service_role;