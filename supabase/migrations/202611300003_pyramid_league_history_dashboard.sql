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
      where exists(select 1 from public.competition_entries e where e.competition_id=s.competition_id and e.club_id=p_club_id)
      order by case when s.status='running' then 0 else 1 end,s.started_at desc limit 1),
    'history',(select coalesce(jsonb_agg(jsonb_build_object('competitionId',s.competition_id,'seasonNo',s.season_no,
      'status',s.status,'championClubId',s.champion_club_id,'promoted',s.promoted_club_ids,'relegated',s.relegated_club_ids,
      'startedAt',s.started_at,'completedAt',s.completed_at) order by s.started_at desc),'[]'::jsonb)
      from (select s.* from public.pyramid_league_seasons s
        where exists(select 1 from public.competition_entries e where e.competition_id=s.competition_id and e.club_id=p_club_id)
        order by s.started_at desc limit 10) s),
    'standings',(select coalesce(jsonb_agg(jsonb_build_object('clubId',e.club_id,'clubName',c.name,'points',e.points,
      'played',e.played,'wins',e.wins,'draws',e.draws,'losses',e.losses,'goalsFor',e.goals_for,
      'goalsAgainst',e.goals_against,'goalDifference',e.goals_for-e.goals_against)
      order by e.points desc,(e.goals_for-e.goals_against) desc,e.goals_for desc,c.name),'[]'::jsonb)
      from public.competition_entries e join public.clubs c on c.id=e.club_id
      where e.competition_id=(select s.competition_id from public.pyramid_league_seasons s
        where exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
        order by case when s.status='running' then 0 else 1 end,s.started_at desc limit 1)),
    'matches',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'homeClubId',m.home_club_id,
      'homeClubName',hc.name,'awayClubId',m.away_club_id,'awayClubName',ac.name,'kickoffAt',m.kickoff_at,
      'round',m.competition_round,'status',m.status,'homeScore',m.home_score,'awayScore',m.away_score,
      'playerOfMatchId',m.match_data->>'playerOfMatchId')
      order by m.kickoff_at,m.competition_round),'[]'::jsonb)
      from public.matches m join public.clubs hc on hc.id=m.home_club_id join public.clubs ac on ac.id=m.away_club_id
      where m.competition_id=(select s.competition_id from public.pyramid_league_seasons s
        where exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
        order by case when s.status='running' then 0 else 1 end,s.started_at desc limit 1)),
    'topScorers',(select coalesce(jsonb_agg(z.item order by z.goals desc,z.rating_total desc),'[]'::jsonb)
      from (select jsonb_build_object('playerId',ps.player_id,'playerName',p.full_name,
        'clubId',ps.club_id,'clubName',c.name,'goals',ps.goals,'appearances',ps.appearances,
        'averageRating',round(ps.rating_total/nullif(ps.appearances,0),2)) as item,
        ps.goals,ps.rating_total
        from public.pyramid_league_player_stats ps join public.players p on p.id=ps.player_id
        join public.clubs c on c.id=ps.club_id
        where ps.competition_id=(select s.competition_id from public.pyramid_league_seasons s
          where exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
          order by case when s.status='running' then 0 else 1 end,s.started_at desc limit 1)
        order by ps.goals desc,ps.rating_total desc limit 10) z),
    'bestPlayers',(select coalesce(jsonb_agg(z.item order by z.avg_rating desc,z.potm desc),'[]'::jsonb)
      from (select jsonb_build_object('playerId',ps.player_id,'playerName',p.full_name,
        'clubId',ps.club_id,'clubName',c.name,'appearances',ps.appearances,'goals',ps.goals,
        'averageRating',round(ps.rating_total/nullif(ps.appearances,0),2),'playerOfMatchCount',ps.player_of_match_count) as item,
        ps.rating_total/nullif(ps.appearances,0) as avg_rating,ps.player_of_match_count as potm
        from public.pyramid_league_player_stats ps join public.players p on p.id=ps.player_id
        join public.clubs c on c.id=ps.club_id
        where ps.competition_id=(select s.competition_id from public.pyramid_league_seasons s
          where exists(select 1 from public.competition_entries x where x.competition_id=s.competition_id and x.club_id=p_club_id)
          order by case when s.status='running' then 0 else 1 end,s.started_at desc limit 1)
        order by avg_rating desc,ps.player_of_match_count desc limit 10) z)
  ) into v_result;
  return v_result;
end;
$$;


revoke all on function public.get_pyramid_league_dashboard(uuid) from public,anon,authenticated;
grant execute on function public.get_pyramid_league_dashboard(uuid) to service_role;
