create or replace function public.enrich_pyramid_league_start_notice()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_club_id uuid;
  v_teams text;
  v_fixture text;
begin
  select cm.club_id into v_club_id
  from public.game_users gu
  join public.club_memberships cm on cm.user_id=gu.id and cm.role='owner'
  where gu.telegram_user_id=new.telegram_user_id
  limit 1;

  select string_agg(c.name,'، ' order by c.name) into v_teams
  from public.competition_entries e
  join public.clubs c on c.id=e.club_id
  where e.competition_id=new.competition_id;

  if v_club_id is not null then
    select h.name||' - '||a.name into v_fixture
    from public.matches m
    join public.clubs h on h.id=m.home_club_id
    join public.clubs a on a.id=m.away_club_id
    where m.competition_id=new.competition_id
      and (m.home_club_id=v_club_id or m.away_club_id=v_club_id)
    order by m.competition_round,m.kickoff_at
    limit 1;
  end if;

  new.message_text:=new.message_text
    || case when v_teams is not null then E'\n\n👥 باشگاه‌های حاضر:\n'||v_teams else '' end
    || case when v_fixture is not null then E'\n⚽ بازی نخست شما: '||v_fixture else '' end;
  return new;
end;
$$;

drop trigger if exists pyramid_league_start_notice_details on public.pyramid_league_notification_outbox;
create trigger pyramid_league_start_notice_details
before insert on public.pyramid_league_notification_outbox
for each row execute function public.enrich_pyramid_league_start_notice();

revoke all on function public.enrich_pyramid_league_start_notice() from public,anon,authenticated;
