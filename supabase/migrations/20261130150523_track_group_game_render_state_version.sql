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
      SET settings=jsonb_set(
        jsonb_set(coalesce(settings,'{}'::jsonb),'{telegramMessageId}',to_jsonb(p_message_id),true),
        '{telegramMessageUpdatedAt}',to_jsonb(now()),true
      )
      WHERE id=p_game_id AND telegram_chat_id=p_chat_id;
  ELSIF p_kind='ephemeral' THEN
    UPDATE public.group_games
      SET settings=jsonb_set(
        jsonb_set(
          coalesce(settings,'{}'::jsonb), '{telegramEphemeralMessages}',
          coalesce(settings->'telegramEphemeralMessages','[]'::jsonb) ||
            jsonb_build_array(jsonb_build_object('messageId',p_message_id,'deleteAfter',now()+interval '60 seconds')),
          true
        ),
        '{telegramMessageUpdatedAt}',to_jsonb(now()),true
      )
      WHERE id=p_game_id AND telegram_chat_id=p_chat_id;
  ELSE
    UPDATE public.group_games
      SET settings=jsonb_set(
        jsonb_set(coalesce(settings,'{}'::jsonb),'{telegramEphemeralMessages}','[]'::jsonb,true),
        '{telegramMessageUpdatedAt}',to_jsonb(now()),true
      )
      WHERE id=p_game_id AND telegram_chat_id=p_chat_id;
  END IF;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.track_group_game_telegram_message(uuid,bigint,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.track_group_game_telegram_message(uuid,bigint,bigint,text) TO service_role;
