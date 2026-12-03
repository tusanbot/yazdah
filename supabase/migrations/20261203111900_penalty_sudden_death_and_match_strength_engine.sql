-- Continue tied penalty shootouts through paired sudden-death kicks.
CREATE OR REPLACE FUNCTION public.submit_group_penalty_action(
  p_game_id uuid, p_user_id uuid, p_action jsonb, p_auto boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  g public.group_games%rowtype;
  v_users uuid[]; v_actions jsonb; v_round integer; v_value text;
  v_shooter uuid; v_keeper uuid; v_goal boolean;
  v_results jsonb; v_scores jsonb; v_top integer; v_ties uuid[]; v_winner uuid;
  v_phase text; v_kick_number integer;
BEGIN
  SELECT * INTO g FROM public.group_games WHERE id=p_game_id FOR UPDATE;
  IF NOT FOUND OR g.game_type<>'penalty' OR g.status<>'active' THEN
    RAISE EXCEPTION 'group_game_not_active' USING errcode='22023';
  END IF;
  IF NOT p_auto AND g.deadline_at<=now() THEN RAISE EXCEPTION 'group_game_turn_expired' USING errcode='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.group_game_participants WHERE game_id=p_game_id AND user_id=p_user_id AND status='active') THEN
    RAISE EXCEPTION 'group_game_participant_required' USING errcode='42501';
  END IF;
  SELECT array_agg(user_id ORDER BY joined_at) INTO v_users FROM public.group_game_participants WHERE game_id=p_game_id;
  IF coalesce(array_length(v_users,1),0)<>2 THEN RAISE EXCEPTION 'group_game_needs_two_players' USING errcode='22023'; END IF;

  v_round:=coalesce((g.state->>'round')::integer,1);
  v_phase:=CASE WHEN v_round<=10 THEN 'regulation' ELSE 'sudden_death' END;
  v_kick_number:=ceil(v_round/2.0)::integer;
  v_value:=CASE WHEN p_auto THEN (ARRAY['left','center','right'])[1+floor(random()*3)::integer] ELSE p_action->>'choice' END;
  IF v_value NOT IN ('left','center','right') THEN RAISE EXCEPTION 'penalty_choice_invalid' USING errcode='22023'; END IF;
  v_actions:=coalesce(g.state->'actions','{}'::jsonb);
  IF v_actions ? p_user_id::text THEN RAISE EXCEPTION 'group_game_action_already_submitted' USING errcode='23505'; END IF;
  v_actions:=v_actions||jsonb_build_object(p_user_id::text,v_value);
  IF (SELECT count(*) FROM jsonb_object_keys(v_actions))<2 THEN
    UPDATE public.group_games SET state=jsonb_set(state,'{actions}',v_actions,true),deadline_at=now()+interval '30 seconds' WHERE id=p_game_id;
    RETURN jsonb_build_object('completed',false,'roundResolved',false,'answered',1,'total',2,'round',v_round,'phase',v_phase);
  END IF;

  v_shooter:=CASE WHEN mod(v_round,2)=1 THEN v_users[1] ELSE v_users[2] END;
  v_keeper:=CASE WHEN v_shooter=v_users[1] THEN v_users[2] ELSE v_users[1] END;
  v_goal:=(v_actions->>v_shooter::text)<>(v_actions->>v_keeper::text);
  IF v_goal THEN UPDATE public.group_game_participants SET score=score+1 WHERE game_id=p_game_id AND user_id=v_shooter; END IF;
  SELECT coalesce(jsonb_object_agg(user_id::text,score),'{}'::jsonb) INTO v_scores
    FROM public.group_game_participants WHERE game_id=p_game_id;
  v_results:=coalesce(g.state->'roundResults','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
    'round',v_round,'kickNumber',v_kick_number,'phase',v_phase,'shooterId',v_shooter,'keeperId',v_keeper,
    'shooterChoice',v_actions->>v_shooter::text,'keeperChoice',v_actions->>v_keeper::text,'goal',v_goal,'scores',v_scores));

  -- Five kicks per side are mandatory; sudden death is judged after complete pairs only.
  IF v_round>=10 AND mod(v_round,2)=0 THEN
    SELECT max(score) INTO v_top FROM public.group_game_participants WHERE game_id=p_game_id;
    SELECT array_agg(user_id) INTO v_ties FROM public.group_game_participants WHERE game_id=p_game_id AND score=v_top;
    IF coalesce(array_length(v_ties,1),0)=1 THEN v_winner:=v_ties[1]; END IF;
  END IF;

  IF v_winner IS NOT NULL THEN
    UPDATE public.group_game_participants SET status=CASE WHEN user_id=v_winner THEN 'winner' ELSE 'completed' END WHERE game_id=p_game_id;
    UPDATE public.group_games SET status='completed',completed_at=now(),deadline_at=NULL,winner_user_id=v_winner,
      state=state||jsonb_build_object('round',v_round,'roundResults',v_results,'winner',v_winner,
        'finalScores',v_scores,'actions','{}'::jsonb,'shootoutResolved',true)
      WHERE id=p_game_id;
    IF g.prize_pool>0 THEN PERFORM public.settle_group_game_prize(p_game_id,ARRAY[v_winner]); END IF;
    RETURN jsonb_build_object('completed',true,'roundResolved',true,'round',v_round,'phase',v_phase,
      'goal',v_goal,'shooterId',v_shooter,'keeperId',v_keeper,'scores',v_scores,'winner',v_winner);
  END IF;

  UPDATE public.group_games SET
    state=jsonb_set(jsonb_set(state,'{round}',to_jsonb(v_round+1),true),'{actions}','{}'::jsonb,true)
      ||jsonb_build_object('roundResults',v_results,'finalScores',v_scores),
    current_round=v_round+1,deadline_at=now()+interval '30 seconds'
    WHERE id=p_game_id;
  RETURN jsonb_build_object('completed',false,'roundResolved',true,'round',v_round,'nextRound',v_round+1,
    'phase',v_phase,'goal',v_goal,'shooterId',v_shooter,'keeperId',v_keeper,'scores',v_scores);
END;
$function$;
REVOKE ALL ON FUNCTION public.submit_group_penalty_action(uuid,uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_group_penalty_action(uuid,uuid,jsonb,boolean) TO service_role;

-- Position-aware, strength-sensitive deterministic league match engine.
CREATE OR REPLACE FUNCTION public.yazdah_poisson_goals(p_seed bigint,p_lambda numeric)
RETURNS smallint LANGUAGE plpgsql IMMUTABLE SET search_path=public,pg_temp AS $function$
DECLARE
  v_lambda double precision; v_uniform double precision; v_term double precision; v_cumulative double precision; v_goal integer;
BEGIN
  IF p_seed IS NULL OR p_lambda IS NULL THEN RAISE EXCEPTION 'match_poisson_input_invalid' USING errcode='22023'; END IF;
  v_lambda:=greatest(0.08,least(4.5,p_lambda::double precision));
  v_uniform:=((p_seed%4294967295)::double precision+0.5)/4294967295.0;
  v_term:=exp(-v_lambda); v_cumulative:=v_term;
  IF v_uniform<=v_cumulative THEN RETURN 0; END IF;
  FOR v_goal IN 1..10 LOOP
    v_term:=v_term*v_lambda/v_goal; v_cumulative:=v_cumulative+v_term;
    IF v_uniform<=v_cumulative THEN RETURN v_goal::smallint; END IF;
  END LOOP;
  RETURN 10;
END;
$function$;
REVOKE ALL ON FUNCTION public.yazdah_poisson_goals(bigint,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.yazdah_poisson_goals(bigint,numeric) TO service_role;

DO $test$
DECLARE v_low smallint; v_high smallint;
BEGIN
  IF public.yazdah_poisson_goals(2147483648,1.35)<>public.yazdah_poisson_goals(2147483648,1.35) THEN
    RAISE EXCEPTION 'poisson_engine_is_not_deterministic';
  END IF;
  v_low:=public.yazdah_poisson_goals(2147483648,0.2);
  v_high:=public.yazdah_poisson_goals(2147483648,3.5);
  IF v_high<=v_low THEN RAISE EXCEPTION 'poisson_engine_strength_sensitivity_failed'; END IF;
END;
$test$;

CREATE OR REPLACE FUNCTION public.resolve_match(p_match_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE
  v_match public.matches%rowtype;
  v_home_rating numeric:=40; v_away_rating numeric:=40;
  v_home_attack_rating numeric:=40; v_away_attack_rating numeric:=40;
  v_home_defense_rating numeric:=40; v_away_defense_rating numeric:=40;
  v_home_coach_skill numeric:=40; v_away_coach_skill numeric:=40;
  v_home_coach_modifier numeric:=0; v_away_coach_modifier numeric:=0;
  v_home_staff_effect numeric:=0; v_away_staff_effect numeric:=0;
  v_home_facility_attack numeric:=0; v_away_facility_attack numeric:=0;
  v_home_facility_defense numeric:=0; v_away_facility_defense numeric:=0;
  v_home_stadium_bonus numeric:=0;
  v_home_tactics public.club_tactics%rowtype; v_away_tactics public.club_tactics%rowtype;
  v_home_tactic_attack numeric:=0; v_away_tactic_attack numeric:=0;
  v_home_tactic_defense numeric:=0; v_away_tactic_defense numeric:=0;
  v_home_xg numeric:=1.4; v_away_xg numeric:=1.4;
  v_home_seed bigint; v_away_seed bigint; v_home_score smallint; v_away_score smallint; v_result jsonb;
BEGIN
  IF p_match_id IS NULL THEN RAISE EXCEPTION 'match_id_required' USING errcode='22023'; END IF;
  SELECT * INTO v_match FROM public.matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'match_not_found' USING errcode='P0002'; END IF;
  IF v_match.status='completed' THEN
    RETURN jsonb_build_object('match_id',v_match.id,'status',v_match.status,'home_score',v_match.home_score,
      'away_score',v_match.away_score,'match_data',v_match.match_data);
  END IF;
  IF v_match.status<>'scheduled' THEN RAISE EXCEPTION 'match_not_resolvable' USING errcode='22023'; END IF;
  IF v_match.kickoff_at>now() THEN RAISE EXCEPTION 'match_not_started' USING errcode='22023'; END IF;

  -- Resolve the configured starting eleven, not the average of all reserves.
  WITH eligible AS (
    SELECT p.id,p.position,p.overall,p.fitness,s.slot_no
    FROM public.players p
    LEFT JOIN public.club_squad_slots s ON s.club_id=p.club_id AND s.player_id=p.id AND s.slot_no BETWEEN 1 AND 11
    WHERE p.club_id=v_match.home_club_id
      AND ((EXISTS(SELECT 1 FROM public.club_squad_slots x WHERE x.club_id=v_match.home_club_id AND x.slot_no BETWEEN 1 AND 11)
            AND s.slot_no BETWEEN 1 AND 11)
        OR NOT EXISTS(SELECT 1 FROM public.club_squad_slots x WHERE x.club_id=v_match.home_club_id AND x.slot_no BETWEEN 1 AND 11))
  ), selected AS (SELECT * FROM eligible ORDER BY slot_no NULLS LAST,overall DESC,id LIMIT 11)
  SELECT coalesce(avg(overall*(0.70+fitness/333.0)),40),
    coalesce(avg(overall*(0.70+fitness/333.0)*CASE position
      WHEN 'GK' THEN 0.18 WHEN 'CB' THEN 0.55 WHEN 'LB' THEN 0.66 WHEN 'RB' THEN 0.66
      WHEN 'DM' THEN 0.78 WHEN 'CM' THEN 0.92 WHEN 'AM' THEN 1.08
      WHEN 'LW' THEN 1.16 WHEN 'RW' THEN 1.16 WHEN 'ST' THEN 1.22 ELSE 0.8 END),40),
    coalesce(avg(overall*(0.70+fitness/333.0)*CASE position
      WHEN 'GK' THEN 1.28 WHEN 'CB' THEN 1.18 WHEN 'LB' THEN 1.12 WHEN 'RB' THEN 1.12
      WHEN 'DM' THEN 1.04 WHEN 'CM' THEN 0.88 WHEN 'AM' THEN 0.70
      WHEN 'LW' THEN 0.60 WHEN 'RW' THEN 0.60 WHEN 'ST' THEN 0.54 ELSE 0.8 END),40)
  INTO v_home_rating,v_home_attack_rating,v_home_defense_rating FROM selected;

  WITH eligible AS (
    SELECT p.id,p.position,p.overall,p.fitness,s.slot_no
    FROM public.players p
    LEFT JOIN public.club_squad_slots s ON s.club_id=p.club_id AND s.player_id=p.id AND s.slot_no BETWEEN 1 AND 11
    WHERE p.club_id=v_match.away_club_id
      AND ((EXISTS(SELECT 1 FROM public.club_squad_slots x WHERE x.club_id=v_match.away_club_id AND x.slot_no BETWEEN 1 AND 11)
            AND s.slot_no BETWEEN 1 AND 11)
        OR NOT EXISTS(SELECT 1 FROM public.club_squad_slots x WHERE x.club_id=v_match.away_club_id AND x.slot_no BETWEEN 1 AND 11))
  ), selected AS (SELECT * FROM eligible ORDER BY slot_no NULLS LAST,overall DESC,id LIMIT 11)
  SELECT coalesce(avg(overall*(0.70+fitness/333.0)),40),
    coalesce(avg(overall*(0.70+fitness/333.0)*CASE position
      WHEN 'GK' THEN 0.18 WHEN 'CB' THEN 0.55 WHEN 'LB' THEN 0.66 WHEN 'RB' THEN 0.66
      WHEN 'DM' THEN 0.78 WHEN 'CM' THEN 0.92 WHEN 'AM' THEN 1.08
      WHEN 'LW' THEN 1.16 WHEN 'RW' THEN 1.16 WHEN 'ST' THEN 1.22 ELSE 0.8 END),40),
    coalesce(avg(overall*(0.70+fitness/333.0)*CASE position
      WHEN 'GK' THEN 1.28 WHEN 'CB' THEN 1.18 WHEN 'LB' THEN 1.12 WHEN 'RB' THEN 1.12
      WHEN 'DM' THEN 1.04 WHEN 'CM' THEN 0.88 WHEN 'AM' THEN 0.70
      WHEN 'LW' THEN 0.60 WHEN 'RW' THEN 0.60 WHEN 'ST' THEN 0.54 ELSE 0.8 END),40)
  INTO v_away_rating,v_away_attack_rating,v_away_defense_rating FROM selected;

  SELECT * INTO v_home_tactics FROM public.club_tactics WHERE club_id=v_match.home_club_id;
  SELECT * INTO v_away_tactics FROM public.club_tactics WHERE club_id=v_match.away_club_id;
  SELECT coalesce(avg(skill),40) INTO v_home_coach_skill FROM public.club_staff
    WHERE club_id=v_match.home_club_id AND staff_role='coach' AND released_at IS NULL
      AND (contract_until IS NULL OR contract_until>=current_date);
  SELECT coalesce(avg(skill),40) INTO v_away_coach_skill FROM public.club_staff
    WHERE club_id=v_match.away_club_id AND staff_role='coach' AND released_at IS NULL
      AND (contract_until IS NULL OR contract_until>=current_date);
  v_home_coach_modifier:=greatest(-0.25,least(0.9,(v_home_coach_skill-40)/100.0*1.5));
  v_away_coach_modifier:=greatest(-0.25,least(0.9,(v_away_coach_skill-40)/100.0*1.5));

  SELECT least(1.5,coalesce(sum(greatest(0,coalesce((effect_profile->>'match_tactics')::numeric,0))),0)*10)
    INTO v_home_staff_effect FROM public.club_staff WHERE club_id=v_match.home_club_id AND released_at IS NULL
      AND (contract_until IS NULL OR contract_until>=current_date);
  SELECT least(1.5,coalesce(sum(greatest(0,coalesce((effect_profile->>'match_tactics')::numeric,0))),0)*10)
    INTO v_away_staff_effect FROM public.club_staff WHERE club_id=v_match.away_club_id AND released_at IS NULL
      AND (contract_until IS NULL OR contract_until>=current_date);

  SELECT coalesce(sum(level*CASE facility_key WHEN 'training_ground' THEN 0.10 WHEN 'gym' THEN 0.08
      WHEN 'analysis_center' THEN 0.12 WHEN 'medical_center' THEN 0.05 ELSE 0 END),0),
    coalesce(sum(level*CASE facility_key WHEN 'gym' THEN 0.08 WHEN 'analysis_center' THEN 0.10
      WHEN 'medical_center' THEN 0.08 WHEN 'training_ground' THEN 0.04 ELSE 0 END),0)
  INTO v_home_facility_attack,v_home_facility_defense FROM public.club_facilities WHERE club_id=v_match.home_club_id;
  SELECT coalesce(sum(level*CASE facility_key WHEN 'training_ground' THEN 0.10 WHEN 'gym' THEN 0.08
      WHEN 'analysis_center' THEN 0.12 WHEN 'medical_center' THEN 0.05 ELSE 0 END),0),
    coalesce(sum(level*CASE facility_key WHEN 'gym' THEN 0.08 WHEN 'analysis_center' THEN 0.10
      WHEN 'medical_center' THEN 0.08 WHEN 'training_ground' THEN 0.04 ELSE 0 END),0)
  INTO v_away_facility_attack,v_away_facility_defense FROM public.club_facilities WHERE club_id=v_match.away_club_id;
  SELECT coalesce(sum(level*0.04),0) INTO v_home_stadium_bonus
    FROM public.club_facilities WHERE club_id=v_match.home_club_id AND facility_key='stadium';

  v_home_tactic_attack:=case coalesce(v_home_tactics.mentality,'balanced')
    when 'very_attacking' then 0.34 when 'attacking' then 0.18 when 'defensive' then -0.10 when 'very_defensive' then -0.20 else 0 end
    +case coalesce(v_home_tactics.tempo,'normal') when 'fast' then 0.08 when 'slow' then -0.05 else 0 end
    +case coalesce(v_home_tactics.pressing,'standard') when 'high' then 0.08 when 'low' then -0.04 else 0 end
    +case coalesce(v_home_tactics.formation,'4-3-3') when '3-5-2' then 0.10 when '4-2-3-1' then 0.06 when '5-3-2' then -0.08 else 0 end;
  v_away_tactic_attack:=case coalesce(v_away_tactics.mentality,'balanced')
    when 'very_attacking' then 0.34 when 'attacking' then 0.18 when 'defensive' then -0.10 when 'very_defensive' then -0.20 else 0 end
    +case coalesce(v_away_tactics.tempo,'normal') when 'fast' then 0.08 when 'slow' then -0.05 else 0 end
    +case coalesce(v_away_tactics.pressing,'standard') when 'high' then 0.08 when 'low' then -0.04 else 0 end
    +case coalesce(v_away_tactics.formation,'4-3-3') when '3-5-2' then 0.10 when '4-2-3-1' then 0.06 when '5-3-2' then -0.08 else 0 end;
  v_home_tactic_defense:=case coalesce(v_home_tactics.mentality,'balanced')
    when 'very_attacking' then -0.20 when 'attacking' then -0.10 when 'defensive' then 0.18 when 'very_defensive' then 0.30 else 0 end;
  v_away_tactic_defense:=case coalesce(v_away_tactics.mentality,'balanced')
    when 'very_attacking' then -0.20 when 'attacking' then -0.10 when 'defensive' then 0.18 when 'very_defensive' then 0.30 else 0 end;

  v_home_xg:=greatest(0.12,least(4.5,1.40
    +(v_home_attack_rating-v_away_defense_rating)/28.0
    +v_home_coach_modifier-(v_away_coach_modifier*0.5)
    +v_home_staff_effect+v_home_facility_attack-v_away_facility_defense
    +v_home_tactic_attack-v_away_tactic_defense+0.08+v_home_stadium_bonus));
  v_away_xg:=greatest(0.12,least(4.5,1.40
    +(v_away_attack_rating-v_home_defense_rating)/28.0
    +v_away_coach_modifier-(v_home_coach_modifier*0.5)
    +v_away_staff_effect+v_away_facility_attack-v_home_facility_defense
    +v_away_tactic_attack-v_home_tactic_defense));

  v_home_seed:=(('x'||substr(md5(v_match.id::text||':home:poisson-v4'),1,8))::bit(32)::bigint);
  v_away_seed:=(('x'||substr(md5(v_match.id::text||':away:poisson-v4'),1,8))::bit(32)::bigint);
  v_home_score:=public.yazdah_poisson_goals(v_home_seed,v_home_xg);
  v_away_score:=public.yazdah_poisson_goals(v_away_seed,v_away_xg);
  v_result:=jsonb_build_object(
    'engine','yazdah-position-aware-poisson-v4',
    'home_rating',round(v_home_rating,2),'away_rating',round(v_away_rating,2),
    'home_attack_rating',round(v_home_attack_rating,2),'away_attack_rating',round(v_away_attack_rating,2),
    'home_defense_rating',round(v_home_defense_rating,2),'away_defense_rating',round(v_away_defense_rating,2),
    'home_coach_skill',round(v_home_coach_skill,2),'away_coach_skill',round(v_away_coach_skill,2),
    'home_coach_modifier',round(v_home_coach_modifier,3),'away_coach_modifier',round(v_away_coach_modifier,3),
    'home_staff_effect',round(v_home_staff_effect,3),'away_staff_effect',round(v_away_staff_effect,3),
    'home_facility_attack',round(v_home_facility_attack,3),'away_facility_attack',round(v_away_facility_attack,3),
    'home_facility_defense',round(v_home_facility_defense,3),'away_facility_defense',round(v_away_facility_defense,3),
    'home_stadium_bonus',round(v_home_stadium_bonus,3),
    'home_expected_goals',round(v_home_xg,3),'away_expected_goals',round(v_away_xg,3),
    'home_seed',v_home_seed,'away_seed',v_away_seed,'resolved_at',now()
  );

  UPDATE public.matches SET status='completed',home_score=v_home_score,away_score=v_away_score,
    match_data=coalesce(match_data,'{}'::jsonb)||v_result WHERE id=v_match.id;
  IF v_match.competition_id IS NOT NULL THEN
    UPDATE public.competition_entries SET played=played+1,
      wins=wins+case when v_home_score>v_away_score then 1 else 0 end,
      draws=draws+case when v_home_score=v_away_score then 1 else 0 end,
      losses=losses+case when v_home_score<v_away_score then 1 else 0 end,
      points=points+case when v_home_score>v_away_score then 3 when v_home_score=v_away_score then 1 else 0 end,
      goals_for=goals_for+v_home_score,goals_against=goals_against+v_away_score
    WHERE competition_id=v_match.competition_id AND club_id=v_match.home_club_id;
    UPDATE public.competition_entries SET played=played+1,
      wins=wins+case when v_away_score>v_home_score then 1 else 0 end,
      draws=draws+case when v_away_score=v_home_score then 1 else 0 end,
      losses=losses+case when v_away_score<v_home_score then 1 else 0 end,
      points=points+case when v_away_score>v_home_score then 3 when v_away_score=v_home_score then 1 else 0 end,
      goals_for=goals_for+v_away_score,goals_against=goals_against+v_home_score
    WHERE competition_id=v_match.competition_id AND club_id=v_match.away_club_id;
  END IF;
  RETURN jsonb_build_object('match_id',v_match.id,'status','completed','home_score',v_home_score,
    'away_score',v_away_score,'match_data',v_result);
END;
$function$;
REVOKE ALL ON FUNCTION public.resolve_match(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_match(uuid) TO service_role;
