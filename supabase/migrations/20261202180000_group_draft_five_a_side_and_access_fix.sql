-- Server-authoritative five-a-side match simulation for Legends Draft.
CREATE OR REPLACE FUNCTION public.simulate_group_draft_match(p_team1 jsonb,p_team2 jsonb,p_user1 uuid,p_user2 uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE
 v_attack1 numeric; v_attack2 numeric; v_defense1 numeric; v_defense2 numeric; v_gk1 numeric; v_gk2 numeric;
 v_goals1 integer:=0; v_goals2 integer:=0; v_shoot1 integer:=0; v_shoot2 integer:=0;
 v_events jsonb:='[]'::jsonb; v_i integer; v_minute integer; v_chance numeric; v_winner uuid;
BEGIN
 IF jsonb_array_length(COALESCE(p_team1->'fieldPlayers','[]'::jsonb))<>4 OR jsonb_array_length(COALESCE(p_team2->'fieldPlayers','[]'::jsonb))<>4
   OR p_team1->'goalkeeper' IS NULL OR p_team2->'goalkeeper' IS NULL THEN
   RAISE EXCEPTION 'draft_match_requires_five_players_per_team' USING errcode='22023';
 END IF;
 SELECT COALESCE(AVG((x->>'attack')::numeric),0) INTO v_attack1 FROM jsonb_array_elements(p_team1->'fieldPlayers') x;
 SELECT COALESCE(AVG((x->>'attack')::numeric),0) INTO v_attack2 FROM jsonb_array_elements(p_team2->'fieldPlayers') x;
 SELECT COALESCE(AVG((x->>'defense')::numeric),0) INTO v_defense1 FROM jsonb_array_elements(p_team1->'fieldPlayers') x;
 SELECT COALESCE(AVG((x->>'defense')::numeric),0) INTO v_defense2 FROM jsonb_array_elements(p_team2->'fieldPlayers') x;
 v_gk1:=COALESCE((p_team1->'goalkeeper'->>'defense')::numeric,0); v_gk2:=COALESCE((p_team2->'goalkeeper'->>'defense')::numeric,0);
 v_defense1:=v_defense1*0.68+v_gk1*0.32; v_defense2:=v_defense2*0.68+v_gk2*0.32;
 FOR v_i IN 1..12 LOOP
  v_minute:=greatest(1,least(90,round((v_i-0.5)*90/12)::integer));
  v_chance:=greatest(0.035,least(0.34,0.13+(v_attack1-v_defense2)*0.0035));
  IF random()<v_chance THEN v_goals1:=v_goals1+1; v_events:=v_events||jsonb_build_array(jsonb_build_object('minute',v_minute,'teamUserId',p_user1,'type','goal')); END IF;
  v_chance:=greatest(0.035,least(0.34,0.13+(v_attack2-v_defense1)*0.0035));
  IF random()<v_chance THEN v_goals2:=v_goals2+1; v_events:=v_events||jsonb_build_array(jsonb_build_object('minute',v_minute,'teamUserId',p_user2,'type','goal')); END IF;
 END LOOP;
 IF v_goals1=v_goals2 THEN
  FOR v_i IN 1..5 LOOP
   IF random()<greatest(0.48,least(0.88,0.68+(v_attack1-v_gk2)*0.0025)) THEN v_shoot1:=v_shoot1+1; END IF;
   IF random()<greatest(0.48,least(0.88,0.68+(v_attack2-v_gk1)*0.0025)) THEN v_shoot2:=v_shoot2+1; END IF;
  END LOOP;
  IF v_shoot1=v_shoot2 THEN
   FOR v_i IN 1..10 LOOP
    EXIT WHEN v_shoot1<>v_shoot2;
    IF random()<greatest(0.48,least(0.88,0.68+(v_attack1-v_gk2)*0.0025)) THEN v_shoot1:=v_shoot1+1; END IF;
    IF random()<greatest(0.48,least(0.88,0.68+(v_attack2-v_gk1)*0.0025)) THEN v_shoot2:=v_shoot2+1; END IF;
   END LOOP;
  END IF;
  IF v_shoot1<>v_shoot2 THEN v_winner:=CASE WHEN v_shoot1>v_shoot2 THEN p_user1 ELSE p_user2 END; END IF;
 ELSE v_winner:=CASE WHEN v_goals1>v_goals2 THEN p_user1 ELSE p_user2 END;
 END IF;
 RETURN jsonb_build_object('team1Goals',v_goals1,'team2Goals',v_goals2,'winnerUserId',v_winner,'events',v_events,
  'shootout',CASE WHEN v_goals1=v_goals2 THEN jsonb_build_object('team1',v_shoot1,'team2',v_shoot2) ELSE NULL END,
  'team1Attack',round(v_attack1)::integer,'team2Attack',round(v_attack2)::integer,'team1Defense',round(v_defense1)::integer,'team2Defense',round(v_defense2)::integer);
END;
$function$;
REVOKE ALL ON FUNCTION public.simulate_group_draft_match(jsonb,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.simulate_group_draft_match(jsonb,jsonb,uuid,uuid) TO service_role;
create or replace function public.pick_group_draft_player(p_game_id uuid,p_user_id uuid,p_card_id text,p_auto boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare g public.group_games%rowtype; v_card jsonb; v_pool jsonb; v_picks jsonb; v_users uuid[]; v_other uuid; v_round int; v_next uuid; v_starter uuid; v_lineup1 jsonb; v_lineup2 jsonb; v_score1 int; v_score2 int; v_winner uuid; v_formation1 text; v_formation2 text; v_key text; v_match jsonb; v_attack_factor numeric; v_defense_factor numeric;
begin
  select * into g from public.group_games where id=p_game_id for update;
  if not found or g.game_type<>'draft' or g.status<>'active' then raise exception 'draft_not_active' using errcode='22023'; end if;
  if not p_auto and (g.state->>'currentTurn')::uuid<>p_user_id then raise exception 'draft_not_your_turn' using errcode='42501'; end if;
  if not p_auto and g.deadline_at<=now() then raise exception 'draft_turn_expired' using errcode='22023'; end if;
  select array_agg(user_id order by joined_at) into v_users from public.group_game_participants where game_id=p_game_id;
  v_round:=(g.state->>'round')::int;
  v_key:=case when v_round=1 then 'goalkeeper' else null end;
  if p_auto then
    select value into v_card from jsonb_array_elements(
      case when v_round=1 then g.state->'pools'->'goalkeeper'
      else (g.state->'pools'->'defender')||(g.state->'pools'->'midfielder')||(g.state->'pools'->'attacker') end
    ) where not (g.state->'used' ? (value->>'id')) order by random() limit 1;
  else
    select value into v_card from jsonb_array_elements(
      case when v_round=1 then g.state->'pools'->'goalkeeper'
      else (g.state->'pools'->'defender')||(g.state->'pools'->'midfielder')||(g.state->'pools'->'attacker') end
    ) where value->>'id'=p_card_id and not (g.state->'used' ? p_card_id) limit 1;
  end if;
  if v_card is null then raise exception 'draft_card_unavailable' using errcode='22023'; end if;
  if v_round=1 and v_card->>'position_group'<>'goalkeeper' then raise exception 'draft_goalkeeper_required' using errcode='22023'; end if;
  if v_round>1 and v_card->>'position_group'='goalkeeper' then raise exception 'draft_field_player_required' using errcode='22023'; end if;
  v_attack_factor:=case v_card->>'position_group' when 'goalkeeper' then 0.20 when 'defender' then 0.48 when 'midfielder' then 0.82 else 1.00 end;
  v_defense_factor:=case v_card->>'position_group' when 'goalkeeper' then 1.00 when 'defender' then 1.00 when 'midfielder' then 0.80 else 0.48 end;
  v_card:=v_card||jsonb_build_object('attack',round((v_card->>'overall')::numeric*v_attack_factor)::integer,'defense',round((v_card->>'overall')::numeric*v_defense_factor)::integer);
  v_picks:=coalesce(g.state->'picks'->(p_user_id::text),'[]'::jsonb)||jsonb_build_array(v_card);
  update public.group_game_participants set picks=v_picks where game_id=p_game_id and user_id=p_user_id;
  perform public.record_group_mission_event(g.telegram_chat_id,p_user_id,'draft_pick','draft-pick:'||p_game_id||':'||p_user_id||':'||v_round);
  update public.group_games set state=jsonb_set(
    jsonb_set(state,array['picks',p_user_id::text],v_picks,true),
    '{used}',coalesce(state->'used','[]'::jsonb)||to_jsonb(v_card->>'id'),true
  ) where id=p_game_id;
  select * into g from public.group_games where id=p_game_id;
  if (select count(*) from public.group_game_participants where game_id=p_game_id and jsonb_array_length(picks)>=v_round) = 2 then
    if v_round=5 then
      select formation into v_formation1 from public.group_game_participants where game_id=p_game_id and user_id=v_users[1];
      select formation into v_formation2 from public.group_game_participants where game_id=p_game_id and user_id=v_users[2];
      v_lineup1:=public.normalize_group_draft_lineup(g.state->'picks'->v_users[1]::text,v_formation1);
      v_lineup2:=public.normalize_group_draft_lineup(g.state->'picks'->v_users[2]::text,v_formation2);
      v_match:=public.simulate_group_draft_match(v_lineup1,v_lineup2,v_users[1],v_users[2]);
      v_score1:=(v_match->>'team1Goals')::integer;
      v_score2:=(v_match->>'team2Goals')::integer;
      v_winner:=nullif(v_match->>'winnerUserId','null')::uuid;
      update public.group_game_participants set score=case user_id when v_users[1] then v_score1 else v_score2 end,status=case when v_winner is null then 'completed' when user_id=v_winner then 'winner' else 'completed' end where game_id=p_game_id;
      update public.group_games set status='completed',completed_at=now(),deadline_at=null,winner_user_id=v_winner,
        state=state||jsonb_build_object('resolvedLineups',jsonb_build_object(v_users[1]::text,v_lineup1,v_users[2]::text,v_lineup2),'scores',jsonb_build_object(v_users[1]::text,v_score1,v_users[2]::text,v_score2),'matchResult',v_match)
        where id=p_game_id;
      if g.prize_pool>0 then perform public.settle_group_game_prize(p_game_id,case when v_winner is null then array[v_users[1],v_users[2]] else array[v_winner] end); end if;
      perform public.record_group_mission_event(g.telegram_chat_id,v_users[1],'game_completed','complete:'||p_game_id||':'||v_users[1]);
      perform public.record_group_mission_event(g.telegram_chat_id,v_users[2],'game_completed','complete:'||p_game_id||':'||v_users[2]);
      if v_winner is not null then perform public.record_group_mission_event(g.telegram_chat_id,v_winner,'game_won','win:'||p_game_id||':'||v_winner); end if;
      perform public.record_group_mission_event(g.telegram_chat_id,v_users[1],'group_game_completed','group-complete:'||p_game_id);
      return jsonb_build_object('completed',true,'winner',v_winner,'scores',jsonb_build_object(v_users[1]::text,v_score1,v_users[2]::text,v_score2));
    end if;
    v_starter:=case when (g.state->>'roundStarter')::uuid=v_users[1] then v_users[2] else v_users[1] end;
    v_round:=v_round+1;
    update public.group_games set state=jsonb_set(
      jsonb_set(jsonb_set(state,'{round}',to_jsonb(v_round),true),'{roundStarter}',to_jsonb(v_starter),true),
      '{currentTurn}',to_jsonb(v_starter),true
    ),current_round=v_round,deadline_at=now()+interval '30 seconds'
    where id=p_game_id;
  else
    select user_id into v_next from public.group_game_participants where game_id=p_game_id and user_id<>p_user_id;
    update public.group_games set state=jsonb_set(state,'{currentTurn}',to_jsonb(v_next),true),deadline_at=now()+interval '30 seconds' where id=p_game_id;
  end if;
  return jsonb_build_object('completed',false,'round',v_round,'currentTurn',(select state->>'currentTurn' from public.group_games where id=p_game_id));
end;
$$;
GRANT SELECT ON public.group_games,public.group_game_participants TO service_role;
