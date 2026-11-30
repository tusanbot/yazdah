-- Keep Telegram group messages synchronized with Mini App changes to group games.
ALTER TABLE public.group_games
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_telegram_notice_at timestamptz;

-- Existing games should not emit a burst of historical notices after this migration.
UPDATE public.group_games
SET last_telegram_notice_at=updated_at
WHERE last_telegram_notice_at IS NULL;

CREATE OR REPLACE FUNCTION public.touch_group_game_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS group_games_touch_updated_at ON public.group_games;
CREATE TRIGGER group_games_touch_updated_at
BEFORE UPDATE OF title,status,state,current_round,deadline_at,winner_user_id,prize_pool,max_participants,entry_fee
ON public.group_games
FOR EACH ROW EXECUTE FUNCTION public.touch_group_game_updated_at();

CREATE OR REPLACE FUNCTION public.touch_group_game_from_participant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_game_id uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    v_game_id:=OLD.game_id;
  ELSE
    v_game_id:=NEW.game_id;
  END IF;
  UPDATE public.group_games SET updated_at=now() WHERE id=v_game_id;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS group_game_participants_touch_parent ON public.group_game_participants;
CREATE TRIGGER group_game_participants_touch_parent
AFTER INSERT OR UPDATE OR DELETE ON public.group_game_participants
FOR EACH ROW EXECUTE FUNCTION public.touch_group_game_from_participant();

CREATE OR REPLACE FUNCTION public.claim_group_game_notices(p_limit integer DEFAULT 20)
RETURNS TABLE(
  game_id uuid,
  telegram_chat_id bigint,
  game_type text,
  title text,
  status text,
  current_round integer,
  prize_pool bigint,
  max_participants integer,
  entry_fee bigint,
  winner_user_id uuid,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH pending AS (
    SELECT g.id
    FROM public.group_games g
    WHERE g.updated_at > coalesce(g.last_telegram_notice_at,'epoch'::timestamptz)
      AND g.status IN ('open','active','completed','cancelled')
    ORDER BY g.updated_at
    FOR UPDATE SKIP LOCKED
    LIMIT greatest(1,least(coalesce(p_limit,20),100))
  )
  UPDATE public.group_games g
  SET last_telegram_notice_at=g.updated_at
  FROM pending p
  WHERE g.id=p.id
  RETURNING g.id,g.telegram_chat_id,g.game_type,g.title,g.status,g.current_round,
    g.prize_pool,g.max_participants,g.entry_fee,g.winner_user_id,g.updated_at;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_group_game_notices(integer) FROM public,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_group_game_notices(integer) TO service_role;
