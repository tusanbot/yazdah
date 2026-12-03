-- Replace one-point-per-day growth with fractional, plan-aware progression.
-- The Worker invokes this function once per club/day through the existing
-- club_daily_state idempotency lock.

ALTER TABLE public.players
  ADD COLUMN IF NOT EXISTS training_progress numeric(6,4) NOT NULL DEFAULT 0;

ALTER TABLE public.players
  DROP CONSTRAINT IF EXISTS players_training_progress_range_check;

ALTER TABLE public.players
  ADD CONSTRAINT players_training_progress_range_check
  CHECK (training_progress >= 0 AND training_progress < 1);

CREATE OR REPLACE FUNCTION public.apply_daily_training(
  p_club_id uuid,
  p_state_date date
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_applied boolean;
  v_count integer := 0;
  v_growth_factor numeric := 0;
  v_recovery_factor numeric := 0;
  v_morale_factor numeric := 0;
  v_base_growth numeric := 0.12;
  v_daily_growth numeric := 0.12;
  v_recovery_bonus integer := 0;
  v_morale_bonus integer := 0;
  v_plan text := 'balanced';
  v_player record;
  v_progress numeric;
  v_points integer;
  v_new_overall integer;
  v_fitness_delta integer;
BEGIN
  IF p_club_id IS NULL OR p_state_date IS NULL OR p_state_date > current_date THEN
    RAISE EXCEPTION 'training_input_invalid' USING errcode='22023';
  END IF;

  INSERT INTO public.club_daily_state(club_id,state_date)
  VALUES(p_club_id,p_state_date)
  ON CONFLICT(club_id,state_date) DO NOTHING;

  SELECT training_applied INTO v_applied
  FROM public.club_daily_state
  WHERE club_id=p_club_id AND state_date=p_state_date
  FOR UPDATE;

  IF v_applied THEN RETURN 0; END IF;

  SELECT coalesce(plan,'balanced') INTO v_plan
  FROM public.club_training_preferences
  WHERE club_id=p_club_id;
  v_plan := coalesce(v_plan,'balanced');

  v_base_growth := CASE v_plan
    WHEN 'development' THEN 0.18
    WHEN 'recovery' THEN 0.08
    ELSE 0.12
  END;

  SELECT
    coalesce(sum(greatest(0,coalesce((effect_profile->>'player_growth')::numeric,0))),0),
    coalesce(sum(greatest(0,coalesce((effect_profile->>'fitness_recovery')::numeric,0))),0),
    coalesce(sum(greatest(0,coalesce((effect_profile->>'morale')::numeric,0))),0)
  INTO v_growth_factor,v_recovery_factor,v_morale_factor
  FROM public.club_staff
  WHERE club_id=p_club_id AND released_at IS NULL
    AND (contract_until IS NULL OR contract_until>=p_state_date);

  SELECT
    v_growth_factor + coalesce(sum(greatest(0,coalesce((c.effect_profile->>'training_growth')::numeric,0))*f.level),0),
    v_recovery_factor + coalesce(sum(
      greatest(0,coalesce((c.effect_profile->>'fitness_recovery')::numeric,0)) +
      greatest(0,coalesce((c.effect_profile->>'recovery')::numeric,0)) +
      greatest(0,coalesce((c.effect_profile->>'injury_recovery')::numeric,0))
    * f.level),0),
    v_morale_factor + coalesce(sum(greatest(0,coalesce((c.effect_profile->>'morale')::numeric,0))*f.level),0)
  INTO v_growth_factor,v_recovery_factor,v_morale_factor
  FROM public.club_facilities f
  JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=p_club_id;

  SELECT v_growth_factor + coalesce(sum(effect_value),0)
  INTO v_growth_factor
  FROM public.club_item_effects
  WHERE club_id=p_club_id AND effect_key='training_growth' AND uses_remaining>0;

  -- Existing staff/facility bonuses remain useful but cannot make progression
  -- exceed one overall point every four days.
  v_daily_growth := least(0.25,v_base_growth + least(0.07,greatest(0,v_growth_factor)));
  v_recovery_bonus := least(1,floor(least(0.2,v_recovery_factor)*5)::integer);
  v_morale_bonus := least(2,floor(least(0.2,v_morale_factor)*10)::integer);

  FOR v_player IN
    SELECT id,overall,potential,training_progress,fitness,morale
    FROM public.players
    WHERE club_id=p_club_id
    ORDER BY id
    FOR UPDATE
  LOOP
    v_progress := coalesce(v_player.training_progress,0);
    v_points := 0;
    v_new_overall := v_player.overall;

    IF v_player.overall < v_player.potential THEN
      v_progress := v_progress + v_daily_growth;
      v_points := least(
        v_player.potential-v_player.overall,
        floor(v_progress)::integer
      );
      v_new_overall := v_player.overall + v_points;
      v_progress := v_progress - v_points;

      IF v_new_overall >= v_player.potential THEN
        v_progress := 0;
      END IF;
      v_count := v_count + v_points;
    ELSE
      v_progress := 0;
    END IF;

    IF v_plan='recovery' THEN
      v_fitness_delta := 5 + v_recovery_bonus;
      UPDATE public.players
      SET overall=v_new_overall,
          training_progress=v_progress,
          fitness=least(100,fitness+v_fitness_delta),
          morale=least(100,morale+v_morale_bonus)
      WHERE id=v_player.id;
    ELSE
      v_fitness_delta := greatest(
        1,
        CASE WHEN v_plan='development' THEN 4 ELSE 2 END-v_recovery_bonus
      );
      UPDATE public.players
      SET overall=v_new_overall,
          training_progress=v_progress,
          fitness=greatest(0,fitness-v_fitness_delta),
          morale=least(100,morale+v_morale_bonus)
      WHERE id=v_player.id;
    END IF;
  END LOOP;

  UPDATE public.club_daily_state
  SET training_applied=true
  WHERE club_id=p_club_id AND state_date=p_state_date;

  UPDATE public.club_item_effects
  SET uses_remaining=uses_remaining-1
  WHERE club_id=p_club_id AND effect_key='training_growth' AND uses_remaining>0;

  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_daily_training(uuid,date) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_daily_training(uuid,date) TO service_role;
