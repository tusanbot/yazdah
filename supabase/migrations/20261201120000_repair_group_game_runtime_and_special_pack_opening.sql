-- Repair challenge start idempotency, Telegram delivery persistence and special pack opening.
CREATE OR REPLACE FUNCTION public.start_group_game(p_game_id uuid, p_actor_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE g public.group_games%rowtype; v_users uuid[]; v_first uuid; v_state jsonb; v_cards jsonb; v_questions jsonb;
BEGIN
  SELECT * INTO g FROM public.group_games WHERE id=p_game_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'group_game_not_found' USING errcode='P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.group_game_participants p WHERE p.game_id=p_game_id AND p.user_id=p_actor_user_id) THEN
    RAISE EXCEPTION 'group_game_participant_required' USING errcode='42501';
  END IF;
  IF g.status IN ('active','completed','cancelled') THEN RETURN COALESCE(g.state,'{}'::jsonb); END IF;
  IF g.status<>'open' THEN RAISE EXCEPTION 'group_game_not_open' USING errcode='22023'; END IF;
  SELECT array_agg(p.user_id ORDER BY p.joined_at) INTO v_users FROM public.group_game_participants p WHERE p.game_id=p_game_id;
  IF COALESCE(array_length(v_users,1),0)<2 THEN RAISE EXCEPTION 'group_game_needs_two_players' USING errcode='22023'; END IF;
  IF g.game_type IN ('draft','penalty','cards') AND array_length(v_users,1)<>2 THEN RAISE EXCEPTION 'group_game_needs_two_players' USING errcode='22023'; END IF;
  v_first:=v_users[1+floor(random()*array_length(v_users,1))::int];
  IF g.game_type='draft' THEN
    SELECT jsonb_build_object(
      'goalkeeper',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT id,full_name,position_group,overall,rarity,nationality FROM public.group_legend_cards WHERE position_group='goalkeeper' ORDER BY random() LIMIT 10) x),'[]'::jsonb),
      'defender',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT id,full_name,position_group,overall,rarity,nationality FROM public.group_legend_cards WHERE position_group='defender' ORDER BY random() LIMIT 10) x),'[]'::jsonb),
      'midfielder',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT id,full_name,position_group,overall,rarity,nationality FROM public.group_legend_cards WHERE position_group='midfielder' ORDER BY random() LIMIT 10) x),'[]'::jsonb),
      'attacker',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT id,full_name,position_group,overall,rarity,nationality FROM public.group_legend_cards WHERE position_group='attacker' ORDER BY random() LIMIT 10) x),'[]'::jsonb)
    ) INTO v_state;
    IF jsonb_array_length(v_state->'goalkeeper')=0 OR jsonb_array_length(v_state->'defender')=0 OR jsonb_array_length(v_state->'midfielder')=0 OR jsonb_array_length(v_state->'attacker')=0 THEN
      RAISE EXCEPTION 'group_game_cards_unavailable' USING errcode='P0002';
    END IF;
    v_state:=v_state||jsonb_build_object('round',1,'roundStarter',v_first,'currentTurn',v_first,'picks',jsonb_build_object(v_users[1]::text,'[]'::jsonb,v_users[2]::text,'[]'::jsonb),'used','[]'::jsonb,'lastStarter',null);
  ELSIF g.game_type IN ('quiz','survival') THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO v_questions FROM (SELECT id,category,prompt,options,correct_index,explanation FROM public.group_quiz_questions ORDER BY random() LIMIT 10) x;
    IF jsonb_array_length(v_questions)=0 THEN RAISE EXCEPTION 'group_game_questions_unavailable' USING errcode='P0002'; END IF;
    v_state:=jsonb_build_object('questions',v_questions,'round',1,'answers','{}'::jsonb,'activeUsers',to_jsonb(v_users));
  ELSIF g.game_type='guess' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO v_cards FROM (SELECT id,full_name,position_group,overall,rarity,nationality,clues FROM public.group_legend_cards ORDER BY random() LIMIT 10) x;
    v_state:=jsonb_build_object('players',v_cards,'round',1,'answers','{}'::jsonb,'hintLevels',(SELECT jsonb_object_agg(p.user_id::text,1) FROM public.group_game_participants p WHERE p.game_id=p_game_id));
  ELSIF g.game_type='cards' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO v_cards FROM (SELECT id,full_name,position_group,overall,rarity,nationality FROM public.group_legend_cards ORDER BY random() LIMIT 10) x;
    v_state:=jsonb_build_object('round',1,'hands',jsonb_build_object(v_users[1]::text,v_cards,v_users[2]::text,v_cards),'selected','{}'::jsonb,'used',jsonb_build_object(v_users[1]::text,'[]'::jsonb,v_users[2]::text,'[]'::jsonb));
  ELSE
    v_state:=jsonb_build_object('round',1,'actions','{}'::jsonb,'users',to_jsonb(v_users));
  END IF;
  UPDATE public.group_games SET status='active',state=v_state,current_round=1,started_at=COALESCE(started_at,now()),deadline_at=now()+interval '30 seconds',updated_at=now() WHERE id=p_game_id;
  RETURN v_state;
END;
$function$;

CREATE OR REPLACE FUNCTION public.open_special_player_pack(p_user_id uuid,p_club_id uuid,p_pack_key text,p_idempotency_key text)
RETURNS TABLE(opening_id uuid,player_id uuid,pack_key text,charged_amount bigint,balance bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE v_pack public.special_player_packs%rowtype; v_player public.player_catalog%rowtype; v_opening_id uuid; v_player_id uuid; v_balance bigint; v_existing public.special_player_pack_openings%rowtype; v_source text;
BEGIN
  IF p_user_id IS NULL OR p_club_id IS NULL OR p_pack_key NOT IN ('epic','legendary','iconic') OR p_idempotency_key IS NULL OR char_length(trim(p_idempotency_key)) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'special_pack_input_invalid' USING errcode='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.club_memberships cm WHERE cm.club_id=p_club_id AND cm.user_id=p_user_id AND cm.role='owner') THEN RAISE EXCEPTION 'club_owner_required' USING errcode='42501'; END IF;
  PERFORM 1 FROM public.club_economy ce WHERE ce.club_id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_economy_missing' USING errcode='23503'; END IF;
  SELECT spo.* INTO v_existing FROM public.special_player_pack_openings spo WHERE spo.club_id=p_club_id AND spo.idempotency_key=trim(p_idempotency_key);
  IF FOUND THEN
    IF v_existing.pack_key<>p_pack_key THEN RAISE EXCEPTION 'special_pack_idempotency_conflict' USING errcode='23505'; END IF;
    SELECT ce.balance INTO v_balance FROM public.club_economy ce WHERE ce.club_id=p_club_id;
    RETURN QUERY SELECT v_existing.id,v_existing.player_id,v_existing.pack_key,v_existing.charged_amount,v_balance; RETURN;
  END IF;
  SELECT sp.* INTO v_pack FROM public.special_player_packs sp WHERE sp.pack_key=p_pack_key AND sp.active=true FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'special_pack_unavailable' USING errcode='P0002'; END IF;
  v_source:=p_pack_key||'_pack';
  SELECT pc.* INTO v_player FROM public.player_catalog pc WHERE pc.active=true AND pc.player_class='special'
    AND CASE p_pack_key WHEN 'epic' THEN pc.special_tier IN ('star','legend','icon') WHEN 'legendary' THEN pc.special_tier IN ('legend','icon') ELSE pc.special_tier='icon' END
    ORDER BY random() LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'special_pack_pool_empty' USING errcode='P0002'; END IF;
  PERFORM public.post_club_ledger(p_club_id,'special-pack:'||trim(p_idempotency_key),'special_pack_purchase',-v_pack.price,'Open '||v_pack.title);
  v_player_id:=public.acquire_special_player(p_club_id,v_player.id,v_source,trim(p_idempotency_key));
  INSERT INTO public.special_player_pack_openings(club_id,pack_key,idempotency_key,player_id,charged_amount) VALUES(p_club_id,p_pack_key,trim(p_idempotency_key),v_player_id,v_pack.price) RETURNING id INTO v_opening_id;
  SELECT ce.balance INTO v_balance FROM public.club_economy ce WHERE ce.club_id=p_club_id;
  RETURN QUERY SELECT v_opening_id,v_player_id,p_pack_key,v_pack.price,v_balance;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_group_game_telegram_delivery_state(
  p_game_id uuid,p_chat_id bigint,p_message_id bigint DEFAULT NULL,p_rendered_at timestamptz DEFAULT NULL,p_ephemeral_messages jsonb DEFAULT NULL,p_reset_notice boolean DEFAULT false
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE v_settings jsonb;
BEGIN
  IF p_game_id IS NULL OR p_chat_id IS NULL THEN RAISE EXCEPTION 'group_game_delivery_input_invalid' USING errcode='22023'; END IF;
  IF p_message_id IS NOT NULL AND p_message_id<=0 THEN RAISE EXCEPTION 'group_game_message_id_invalid' USING errcode='22023'; END IF;
  IF p_ephemeral_messages IS NOT NULL AND jsonb_typeof(p_ephemeral_messages)<>'array' THEN RAISE EXCEPTION 'group_game_ephemeral_messages_invalid' USING errcode='22023'; END IF;
  SELECT gg.settings INTO v_settings FROM public.group_games gg WHERE gg.id=p_game_id AND gg.telegram_chat_id=p_chat_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'group_game_not_found' USING errcode='P0002'; END IF;
  v_settings:=COALESCE(v_settings,'{}'::jsonb);
  IF p_message_id IS NOT NULL THEN
    v_settings:=jsonb_set(v_settings,'{telegramMessageId}',to_jsonb(p_message_id),true);
    v_settings:=jsonb_set(v_settings,'{telegramMessageUpdatedAt}',to_jsonb(COALESCE(p_rendered_at,now())),true);
  END IF;
  IF p_ephemeral_messages IS NOT NULL THEN v_settings:=jsonb_set(v_settings,'{telegramEphemeralMessages}',p_ephemeral_messages,true); END IF;
  UPDATE public.group_games gg SET settings=v_settings,last_telegram_notice_at=CASE WHEN p_reset_notice THEN NULL ELSE gg.last_telegram_notice_at END
    WHERE gg.id=p_game_id AND gg.telegram_chat_id=p_chat_id;
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.update_group_game_telegram_delivery_state(uuid,bigint,bigint,timestamptz,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_group_game_telegram_delivery_state(uuid,bigint,bigint,timestamptz,jsonb,boolean) TO service_role;
