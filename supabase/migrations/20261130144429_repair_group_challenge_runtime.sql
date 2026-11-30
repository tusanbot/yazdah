-- Normalize the draft state shape expected by the Telegram/API readers and pick RPC.
CREATE OR REPLACE FUNCTION public.normalize_group_draft_pools()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  IF NEW.game_type='draft' AND NEW.status='active'
     AND NEW.state ? 'goalkeeper' AND NOT (NEW.state ? 'pools') THEN
    NEW.state := NEW.state || jsonb_build_object(
      'pools', jsonb_build_object(
        'goalkeeper', coalesce(NEW.state->'goalkeeper','[]'::jsonb),
        'defender', coalesce(NEW.state->'defender','[]'::jsonb),
        'midfielder', coalesce(NEW.state->'midfielder','[]'::jsonb),
        'attacker', coalesce(NEW.state->'attacker','[]'::jsonb)
      )
    );
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS group_games_normalize_draft_pools ON public.group_games;
CREATE TRIGGER group_games_normalize_draft_pools
BEFORE INSERT OR UPDATE OF status,state ON public.group_games
FOR EACH ROW EXECUTE FUNCTION public.normalize_group_draft_pools();

UPDATE public.group_games
SET state=state || jsonb_build_object(
  'pools',jsonb_build_object(
    'goalkeeper',coalesce(state->'goalkeeper','[]'::jsonb),
    'defender',coalesce(state->'defender','[]'::jsonb),
    'midfielder',coalesce(state->'midfielder','[]'::jsonb),
    'attacker',coalesce(state->'attacker','[]'::jsonb)
  )
)
WHERE game_type='draft' AND status='active'
  AND state ? 'goalkeeper' AND NOT (state ? 'pools');

-- Persist the one canonical game message and temporary reply/dice message ids.
CREATE OR REPLACE FUNCTION public.track_group_game_telegram_message(
  p_game_id uuid, p_chat_id bigint, p_message_id bigint, p_kind text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  IF p_kind NOT IN ('main','ephemeral','clear_ephemeral') THEN
    RAISE EXCEPTION 'group_game_message_kind_invalid' USING errcode='22023';
  END IF;
  IF p_kind='main' THEN
    UPDATE public.group_games
      SET settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{telegramMessageId}',to_jsonb(p_message_id),true)
      WHERE id=p_game_id AND telegram_chat_id=p_chat_id;
  ELSIF p_kind='ephemeral' THEN
    UPDATE public.group_games
      SET settings=jsonb_set(
        coalesce(settings,'{}'::jsonb), '{telegramEphemeralMessages}',
        coalesce(settings->'telegramEphemeralMessages','[]'::jsonb) ||
          jsonb_build_array(jsonb_build_object('messageId',p_message_id,'deleteAfter',now()+interval '60 seconds')),
        true
      )
      WHERE id=p_game_id AND telegram_chat_id=p_chat_id;
  ELSE
    UPDATE public.group_games
      SET settings=jsonb_set(coalesce(settings,'{}'::jsonb),'{telegramEphemeralMessages}','[]'::jsonb,true)
      WHERE id=p_game_id AND telegram_chat_id=p_chat_id;
  END IF;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.track_group_game_telegram_message(uuid,bigint,bigint,text) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.track_group_game_telegram_message(uuid,bigint,bigint,text) TO service_role;

-- Penalty turns resolve only after both participants have selected a direction.
CREATE OR REPLACE FUNCTION public.submit_group_penalty_action(
  p_game_id uuid, p_user_id uuid, p_action jsonb, p_auto boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  g public.group_games%rowtype;
  v_users uuid[];
  v_actions jsonb;
  v_round integer;
  v_value text;
  v_shooter uuid;
  v_keeper uuid;
  v_goal boolean;
  v_results jsonb;
  v_scores jsonb;
  v_top integer;
  v_ties uuid[];
  v_winner uuid;
BEGIN
  SELECT * INTO g FROM public.group_games WHERE id=p_game_id FOR UPDATE;
  IF NOT FOUND OR g.game_type<>'penalty' OR g.status<>'active' THEN
    RAISE EXCEPTION 'group_game_not_active' USING errcode='22023';
  END IF;
  IF NOT p_auto AND g.deadline_at<=now() THEN
    RAISE EXCEPTION 'group_game_turn_expired' USING errcode='22023';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.group_game_participants WHERE game_id=p_game_id AND user_id=p_user_id AND status='active') THEN
    RAISE EXCEPTION 'group_game_participant_required' USING errcode='42501';
  END IF;
  SELECT array_agg(user_id ORDER BY joined_at) INTO v_users
    FROM public.group_game_participants WHERE game_id=p_game_id;
  IF coalesce(array_length(v_users,1),0)<>2 THEN
    RAISE EXCEPTION 'group_game_needs_two_players' USING errcode='22023';
  END IF;
  v_round:=coalesce((g.state->>'round')::integer,1);
  v_value:=CASE WHEN p_auto THEN (ARRAY['left','center','right'])[1+floor(random()*3)::integer]
    ELSE p_action->>'choice' END;
  IF v_value NOT IN ('left','center','right') THEN
    RAISE EXCEPTION 'penalty_choice_invalid' USING errcode='22023';
  END IF;
  v_actions:=coalesce(g.state->'actions','{}'::jsonb);
  IF v_actions ? p_user_id::text THEN
    RAISE EXCEPTION 'group_game_action_already_submitted' USING errcode='23505';
  END IF;
  v_actions:=v_actions||jsonb_build_object(p_user_id::text,v_value);
  IF (SELECT count(*) FROM jsonb_object_keys(v_actions))<2 THEN
    UPDATE public.group_games SET state=jsonb_set(state,'{actions}',v_actions,true),
      deadline_at=now()+interval '30 seconds' WHERE id=p_game_id;
    RETURN jsonb_build_object('completed',false,'roundResolved',false,'answered',1,'total',2,'round',v_round);
  END IF;

  v_shooter:=CASE WHEN mod(v_round,2)=1 THEN v_users[1] ELSE v_users[2] END;
  v_keeper:=CASE WHEN v_shooter=v_users[1] THEN v_users[2] ELSE v_users[1] END;
  v_goal:=(v_actions->>v_shooter::text)<>(v_actions->>v_keeper::text);
  IF v_goal THEN
    UPDATE public.group_game_participants SET score=score+1 WHERE game_id=p_game_id AND user_id=v_shooter;
  END IF;
  SELECT coalesce(jsonb_object_agg(user_id::text,score),'{}'::jsonb) INTO v_scores
    FROM public.group_game_participants WHERE game_id=p_game_id;
  v_results:=coalesce(g.state->'roundResults','[]'::jsonb) || jsonb_build_array(jsonb_build_object(
    'round',v_round,'shooterId',v_shooter,'keeperId',v_keeper,
    'shooterChoice',v_actions->>v_shooter::text,'keeperChoice',v_actions->>v_keeper::text,
    'goal',v_goal,'scores',v_scores
  ));

  IF v_round>=10 THEN
    SELECT max(score) INTO v_top FROM public.group_game_participants WHERE game_id=p_game_id;
    SELECT array_agg(user_id) INTO v_ties FROM public.group_game_participants WHERE game_id=p_game_id AND score=v_top;
    v_winner:=CASE WHEN array_length(v_ties,1)=1 THEN v_ties[1] ELSE NULL END;
    UPDATE public.group_game_participants
      SET status=CASE WHEN user_id=v_winner THEN 'winner' ELSE 'completed' END
      WHERE game_id=p_game_id;
    UPDATE public.group_games SET status='completed',completed_at=now(),deadline_at=NULL,winner_user_id=v_winner,
      state=state||jsonb_build_object('roundResults',v_results,'winner',v_winner,'finalScores',v_scores,'actions','{}'::jsonb)
      WHERE id=p_game_id;
    IF g.prize_pool>0 THEN
      PERFORM public.settle_group_game_prize(p_game_id,
        CASE WHEN v_winner IS NOT NULL THEN ARRAY[v_winner] ELSE coalesce(v_ties,'{}'::uuid[]) END);
    END IF;
    RETURN jsonb_build_object('completed',true,'roundResolved',true,'round',v_round,'goal',v_goal,
      'shooterId',v_shooter,'keeperId',v_keeper,'scores',v_scores,'winner',v_winner);
  END IF;

  UPDATE public.group_games SET
    state=jsonb_set(jsonb_set(state,'{round}',to_jsonb(v_round+1),true),'{actions}','{}'::jsonb,true)
      || jsonb_build_object('roundResults',v_results),
    current_round=v_round+1,deadline_at=now()+interval '30 seconds'
    WHERE id=p_game_id;
  RETURN jsonb_build_object('completed',false,'roundResolved',true,'round',v_round,'nextRound',v_round+1,
    'goal',v_goal,'shooterId',v_shooter,'keeperId',v_keeper,'scores',v_scores);
END;
$function$;

-- Survival rounds advance only when every still-active participant has answered.
CREATE OR REPLACE FUNCTION public.submit_group_survival_action(
  p_game_id uuid, p_user_id uuid, p_action jsonb, p_auto boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  g public.group_games%rowtype;
  v_answers jsonb;
  v_round integer;
  v_value text;
  v_correct integer;
  v_total integer;
  v_done integer;
  v_active uuid[];
  v_top integer;
  v_ties uuid[];
  v_winner uuid;
  v_chat bigint;
  v_part record;
BEGIN
  SELECT * INTO g FROM public.group_games WHERE id=p_game_id FOR UPDATE;
  IF NOT FOUND OR g.game_type<>'survival' OR g.status<>'active' THEN
    RAISE EXCEPTION 'group_game_not_active' USING errcode='22023';
  END IF;
  IF NOT p_auto AND g.deadline_at<=now() THEN
    RAISE EXCEPTION 'group_game_turn_expired' USING errcode='22023';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.group_game_participants WHERE game_id=p_game_id AND user_id=p_user_id AND status='active') THEN
    RAISE EXCEPTION 'group_game_participant_required' USING errcode='42501';
  END IF;
  v_round:=coalesce((g.state->>'round')::integer,1);
  v_chat:=g.telegram_chat_id;
  v_answers:=coalesce(g.state->'answers','{}'::jsonb);
  IF v_answers ? p_user_id::text THEN
    RAISE EXCEPTION 'group_game_action_already_submitted' USING errcode='23505';
  END IF;
  v_value:=CASE WHEN p_auto THEN '-1' ELSE p_action->>'answer' END;
  IF v_value NOT IN ('0','1','2','3') THEN
    IF NOT p_auto THEN RAISE EXCEPTION 'survival_answer_invalid' USING errcode='22023'; END IF;
    v_value:='-1';
  END IF;
  v_answers:=v_answers||jsonb_build_object(p_user_id::text,v_value);
  SELECT count(*) INTO v_total FROM public.group_game_participants WHERE game_id=p_game_id AND status='active';
  SELECT count(*) INTO v_done FROM public.group_game_participants
    WHERE game_id=p_game_id AND status='active' AND v_answers ? user_id::text;

  IF v_done<v_total THEN
    UPDATE public.group_games SET state=jsonb_set(state,'{answers}',v_answers,true),
      deadline_at=now()+interval '30 seconds' WHERE id=p_game_id;
    RETURN jsonb_build_object('completed',false,'roundResolved',false,'answered',v_done,'total',v_total,'round',v_round);
  END IF;

  SELECT correct_index INTO v_correct FROM public.group_quiz_questions
    WHERE id=(g.state->'questions'->(v_round-1)->>'id');
  FOR v_part IN SELECT user_id FROM public.group_game_participants
    WHERE game_id=p_game_id AND status='active'
  LOOP
    IF (v_answers->>v_part.user_id::text)::integer=v_correct THEN
      UPDATE public.group_game_participants SET score=score+1 WHERE game_id=p_game_id AND user_id=v_part.user_id;
      PERFORM public.record_group_mission_event(v_chat,v_part.user_id,'survival_survived',
        'survival-round:'||p_game_id||':'||v_round||':'||v_part.user_id);
    ELSE
      UPDATE public.group_game_participants SET status='eliminated' WHERE game_id=p_game_id AND user_id=v_part.user_id;
    END IF;
  END LOOP;
  SELECT array_agg(user_id ORDER BY joined_at) INTO v_active FROM public.group_game_participants
    WHERE game_id=p_game_id AND status='active';

  IF coalesce(array_length(v_active,1),0)<=1 OR v_round>=10 THEN
    IF array_length(v_active,1)=1 THEN
      v_winner:=v_active[1];
    ELSE
      SELECT max(score) INTO v_top FROM public.group_game_participants WHERE game_id=p_game_id AND status='active';
      SELECT array_agg(user_id) INTO v_ties FROM public.group_game_participants
        WHERE game_id=p_game_id AND status='active' AND score=v_top;
      v_winner:=CASE WHEN array_length(v_ties,1)=1 THEN v_ties[1] ELSE NULL END;
    END IF;
    UPDATE public.group_game_participants
      SET status=CASE WHEN user_id=v_winner THEN 'winner' WHEN status='active' THEN 'completed' ELSE status END
      WHERE game_id=p_game_id;
    UPDATE public.group_games SET status='completed',completed_at=now(),deadline_at=NULL,winner_user_id=v_winner,
      state=state||jsonb_build_object('winner',v_winner,'finalScores',(
        SELECT coalesce(jsonb_object_agg(user_id::text,score),'{}'::jsonb)
        FROM public.group_game_participants WHERE game_id=p_game_id
      )) WHERE id=p_game_id;
    IF g.prize_pool>0 THEN
      PERFORM public.settle_group_game_prize(p_game_id,
        CASE WHEN v_winner IS NOT NULL THEN ARRAY[v_winner] ELSE coalesce(v_ties,'{}'::uuid[]) END);
    END IF;
    RETURN jsonb_build_object('completed',true,'roundResolved',true,'round',v_round,'winner',v_winner);
  END IF;

  UPDATE public.group_games SET state=jsonb_set(jsonb_set(state,'{round}',to_jsonb(v_round+1),true),'{answers}','{}'::jsonb,true),
    current_round=v_round+1,deadline_at=now()+interval '30 seconds' WHERE id=p_game_id;
  RETURN jsonb_build_object('completed',false,'roundResolved',true,'round',v_round,'nextRound',v_round+1,'survivors',array_length(v_active,1));
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_group_penalty_action(uuid,uuid,jsonb,boolean) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_group_penalty_action(uuid,uuid,jsonb,boolean) TO service_role;
REVOKE ALL ON FUNCTION public.submit_group_survival_action(uuid,uuid,jsonb,boolean) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_group_survival_action(uuid,uuid,jsonb,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.process_expired_group_games(p_limit integer DEFAULT 50)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  g record;
  p record;
  v_action jsonb;
  v_count integer:=0;
BEGIN
  PERFORM public.process_group_draft_timeouts(p_limit);
  FOR g IN SELECT id,game_type,state FROM public.group_games
    WHERE status='active' AND deadline_at<=now() AND game_type<>'draft'
    ORDER BY deadline_at FOR UPDATE SKIP LOCKED
    LIMIT greatest(1,least(coalesce(p_limit,50),100))
  LOOP
    FOR p IN SELECT user_id FROM public.group_game_participants WHERE game_id=g.id AND status='active'
    LOOP
      IF g.game_type='cards' AND NOT (coalesce(g.state->'selected','{}'::jsonb) ? p.user_id::text) THEN
        v_action:=jsonb_build_object('cardId',null);
      ELSIF g.game_type='penalty' AND NOT (coalesce(g.state->'actions','{}'::jsonb) ? p.user_id::text) THEN
        PERFORM public.submit_group_penalty_action(g.id,p.user_id,'{}'::jsonb,true);
        CONTINUE;
      ELSIF g.game_type='survival' AND NOT (coalesce(g.state->'answers','{}'::jsonb) ? p.user_id::text) THEN
        PERFORM public.submit_group_survival_action(g.id,p.user_id,'{}'::jsonb,true);
        CONTINUE;
      ELSIF g.game_type IN ('quiz','guess') AND NOT (coalesce(g.state->'answers','{}'::jsonb) ? p.user_id::text) THEN
        v_action:='{}'::jsonb;
      ELSE
        CONTINUE;
      END IF;
      PERFORM public.submit_group_game_action(g.id,p.user_id,v_action,true);
    END LOOP;
    v_count:=v_count+1;
  END LOOP;
  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.process_expired_group_games(integer) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.process_expired_group_games(integer) TO service_role;
