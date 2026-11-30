-- Let competition-entry statistics settle before final standings and local league rewards are finalized.
create or replace function public.advance_competition_lifecycle()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_comp public.competitions%rowtype;
  v_round integer;
  v_remaining integer;
  v_winners uuid[];
  v_i integer;
begin
  select * into v_comp from public.competitions where id=new.competition_id for update;
  if not found or v_comp.status in ('completed','cancelled') then return new; end if;
  if exists(select 1 from public.group_local_leagues where competition_id=v_comp.id) then
    return new;
  end if;

  select max(competition_round) into v_round from public.matches
  where competition_id=v_comp.id and status='completed';
  if v_round is null then return new; end if;

  select count(*) into v_remaining from public.matches
  where competition_id=v_comp.id and competition_round=v_round
    and status not in ('completed','cancelled');
  if v_remaining > 0 then
    update public.competitions set status='running' where id=v_comp.id and status='scheduled';
    return new;
  end if;

  if v_comp.competition_type = 'cup' then
    select array_agg(case when home_score > away_score then home_club_id else away_club_id end
                    order by kickoff_at, id)
      into v_winners
    from public.matches
    where competition_id=v_comp.id and competition_round=v_round and status='completed';

    if cardinality(v_winners) = 1 then
      update public.competitions set status='completed', champion_club_id=v_winners[1], completed_at=now()
      where id=v_comp.id;
    elsif cardinality(v_winners) >= 2 then
      for v_i in 1..(cardinality(v_winners) / 2) loop
        insert into public.matches(competition_id, home_club_id, away_club_id, kickoff_at, competition_round)
        values (v_comp.id, v_winners[v_i*2-1], v_winners[v_i*2], now() + interval '1 day', v_round+1);
      end loop;
      update public.competitions set status='running' where id=v_comp.id;
    end if;
  else
    select count(*) into v_remaining from public.matches
    where competition_id=v_comp.id and status not in ('completed','cancelled');
    if v_remaining=0 and not exists (
      select 1 from public.competition_entries ce
      where ce.competition_id=v_comp.id
        and ce.played <> (select count(*) from public.matches m
          where m.competition_id=v_comp.id and m.status='completed'
            and (m.home_club_id=ce.club_id or m.away_club_id=ce.club_id))
    ) then
      update public.competitions c
      set status='completed',
          champion_club_id=(select club_id from public.competition_entries
            where competition_id=c.id
            order by points desc, (goals_for-goals_against) desc, goals_for desc, club_id limit 1),
          completed_at=now()
      where c.id=v_comp.id;
    end if;
  end if;
  return new;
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
  perform 1 from public.competitions where id=p_competition_id for update;
  loop
    v_changed:=false;
    for s in
      select current_slot.id as slot_id,current_slot.round_no,current_slot.match_no,current_slot.kickoff_at,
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
        where id=s.slot_id;
      if v_home is null and v_away is null then
        update public.group_local_league_bracket_slots set resolved=true,winner_club_id=null where id=s.slot_id;
      elsif v_home is null or v_away is null then
        update public.group_local_league_bracket_slots
          set resolved=true,winner_club_id=coalesce(v_home,v_away) where id=s.slot_id;
      else
        select id into v_match_id from public.matches
          where competition_id=p_competition_id and competition_round=s.round_no
            and home_club_id=v_home and away_club_id=v_away
          order by created_at limit 1;
        if v_match_id is null then
          insert into public.matches(
            competition_id,home_club_id,away_club_id,kickoff_at,status,competition_round
          ) values(p_competition_id,v_home,v_away,s.kickoff_at,'scheduled',s.round_no)
          returning id into v_match_id;
        end if;
        update public.group_local_league_bracket_slots
          set match_id=v_match_id where id=s.slot_id and match_id is null;
      end if;
      v_changed:=true;
    end loop;
    exit when not v_changed;
  end loop;

  select * into v_final from public.group_local_league_bracket_slots
    where competition_id=p_competition_id order by round_no desc,match_no limit 1;
  if found and v_final.resolved and v_final.winner_club_id is not null then
    update public.competitions set champion_club_id=v_final.winner_club_id
      where id=p_competition_id and status<>'completed';
  end if;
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
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' or new.competition_id is null then
    return new;
  end if;
  select telegram_chat_id,format into v_league from public.group_local_leagues
    where competition_id=new.competition_id and status='running';
  if not found or v_league.format<>'knockout' then return new; end if;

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
  update public.group_local_league_bracket_slots set winner_club_id=v_winner,resolved=true where id=v_slot.id;
  perform public.advance_group_local_league_bracket(new.competition_id);
  return new;
end;
$$;

create or replace function public.finalize_local_league_competition_from_entries()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  l record;
  v_champion uuid;
begin
  if new.played<=old.played then return new; end if;
  select format into l from public.group_local_leagues
    where competition_id=new.competition_id and status='running';
  if not found then return new; end if;

  if exists(select 1 from public.matches where competition_id=new.competition_id and status in ('scheduled','live')) then
    return new;
  end if;
  if exists (
    select 1 from public.competition_entries ce
    where ce.competition_id=new.competition_id
      and ce.played <> (
        select count(*) from public.matches m
        where m.competition_id=new.competition_id and m.status='completed'
          and (m.home_club_id=ce.club_id or m.away_club_id=ce.club_id)
      )
  ) then return new; end if;

  if l.format='knockout' then
    select winner_club_id into v_champion from public.group_local_league_bracket_slots
      where competition_id=new.competition_id
      order by round_no desc,match_no limit 1;
  else
    select club_id into v_champion from public.competition_entries
      where competition_id=new.competition_id
      order by points desc,(goals_for-goals_against) desc,goals_for desc,club_id limit 1;
  end if;
  update public.competitions set status='completed',completed_at=coalesce(completed_at,now()),
    champion_club_id=v_champion where id=new.competition_id and status<>'completed';
  return new;
end;
$$;

drop trigger if exists zz_competition_entries_finalize_local_league on public.competition_entries;
create trigger zz_competition_entries_finalize_local_league
after update of played on public.competition_entries
for each row execute function public.finalize_local_league_competition_from_entries();

revoke all on function public.advance_competition_lifecycle() from public,anon,authenticated;
revoke all on function public.advance_group_local_league_bracket(uuid) from public,anon,authenticated;
revoke all on function public.advance_local_league_match() from public,anon,authenticated;
revoke all on function public.finalize_local_league_competition_from_entries() from public,anon,authenticated;
