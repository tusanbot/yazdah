-- Club level progression, level-gated assets, staff advancement, and equipment effects.
ALTER TABLE public.shop_catalog
  ADD COLUMN IF NOT EXISTS required_club_level integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS upgrade_level_step integer NOT NULL DEFAULT 1;

ALTER TABLE public.shop_catalog
  DROP CONSTRAINT IF EXISTS shop_catalog_required_club_level_check,
  ADD CONSTRAINT shop_catalog_required_club_level_check CHECK (required_club_level BETWEEN 1 AND 100),
  DROP CONSTRAINT IF EXISTS shop_catalog_upgrade_level_step_check,
  ADD CONSTRAINT shop_catalog_upgrade_level_step_check CHECK (upgrade_level_step BETWEEN 1 AND 10);

UPDATE public.shop_catalog
SET
  required_club_level = CASE item_key
    WHEN 'training_ground' THEN 1
    WHEN 'gym' THEN 1
    WHEN 'press_center' THEN 1
    WHEN 'club_store' THEN 1
    WHEN 'medical_center' THEN 2
    WHEN 'hotel' THEN 2
    WHEN 'stadium' THEN 2
    WHEN 'club_museum' THEN 2
    WHEN 'swimming_pool' THEN 3
    WHEN 'analysis_center' THEN 3
    WHEN 'scouting_network' THEN 3
    WHEN 'youth_academy' THEN 4
    WHEN 'training_equipment' THEN 1
    WHEN 'nutrition_pack' THEN 1
    WHEN 'recovery_kit' THEN 2
    WHEN 'medical_supplies' THEN 2
    WHEN 'travel_kit' THEN 2
    WHEN 'gps_tracker' THEN 2
    WHEN 'scouting_report' THEN 3
    WHEN 'video_analysis' THEN 3
    ELSE 1
  END,
  upgrade_level_step = CASE item_key
    WHEN 'stadium' THEN 2
    WHEN 'analysis_center' THEN 2
    WHEN 'scouting_network' THEN 2
    WHEN 'youth_academy' THEN 2
    ELSE 1
  END;

COMMENT ON COLUMN public.shop_catalog.required_club_level IS 'Minimum club level required to build or buy this item.';
COMMENT ON COLUMN public.shop_catalog.upgrade_level_step IS 'Additional club levels required for each facility level after level one.';

-- Reputation is the club XP. Every 100 reputation points unlock one club level.
CREATE TABLE IF NOT EXISTS public.club_match_reputation (
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  club_id uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  points integer NOT NULL CHECK (points > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, club_id)
);
ALTER TABLE public.club_match_reputation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_match_reputation FROM anon, authenticated, public;

CREATE OR REPLACE FUNCTION public.award_club_match_reputation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_award record;
  v_base_points integer;
  v_reputation_bonus numeric;
  v_points integer;
BEGIN
  IF NEW.status <> 'completed' OR (TG_OP = 'UPDATE' AND OLD.status = 'completed') THEN
    RETURN NEW;
  END IF;
  IF NEW.home_score IS NULL OR NEW.away_score IS NULL THEN
    RETURN NEW;
  END IF;

  FOR v_award IN
    SELECT NEW.home_club_id AS club_id,
      CASE WHEN NEW.home_score > NEW.away_score THEN 10
           WHEN NEW.home_score = NEW.away_score THEN 6 ELSE 3 END AS base_points
    UNION ALL
    SELECT NEW.away_club_id AS club_id,
      CASE WHEN NEW.away_score > NEW.home_score THEN 10
           WHEN NEW.away_score = NEW.home_score THEN 6 ELSE 3 END AS base_points
  LOOP
    SELECT coalesce(sum(greatest(0, coalesce((c.effect_profile->>'reputation')::numeric, 0)) * f.level), 0)
      INTO v_reputation_bonus
    FROM public.club_facilities f
    JOIN public.shop_catalog c ON c.item_key = f.facility_key
    WHERE f.club_id = v_award.club_id;

    v_base_points := v_award.base_points;
    v_points := greatest(1, round(v_base_points * (1 + least(0.5, v_reputation_bonus)))::integer);

    INSERT INTO public.club_match_reputation(match_id, club_id, points)
    VALUES (NEW.id, v_award.club_id, v_points)
    ON CONFLICT (match_id, club_id) DO NOTHING;

    IF FOUND THEN
      UPDATE public.clubs
      SET reputation = reputation + v_points,
          level = greatest(level, least(100, 1 + floor((reputation + v_points) / 100.0)::integer)),
          updated_at = now()
      WHERE id = v_award.club_id;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS matches_award_club_reputation ON public.matches;
CREATE TRIGGER matches_award_club_reputation
AFTER UPDATE OF status ON public.matches
FOR EACH ROW EXECUTE FUNCTION public.award_club_match_reputation();

UPDATE public.clubs
SET level = greatest(level, least(100, 1 + floor(reputation / 100.0)::integer))
WHERE reputation > 0;

COMMENT ON COLUMN public.clubs.level IS 'Club progression level; increases by one per 100 reputation points earned from completed matches.';

-- Apply club-level requirements inside the purchase RPC, not only in the Mini App.
CREATE OR REPLACE FUNCTION public.purchase_club_shop_item(
  p_club_id uuid,
  p_item_key text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_item public.shop_catalog%rowtype;
  v_balance bigint;
  v_club_level integer;
  v_level integer;
  v_target_level integer;
  v_required_level integer;
  v_cost bigint;
  v_quantity integer;
  v_existing public.shop_purchases%rowtype;
BEGIN
  IF p_club_id IS NULL OR p_item_key IS NULL OR p_idempotency_key IS NULL
     OR char_length(trim(p_idempotency_key)) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'shop_input_invalid' USING errcode='22023';
  END IF;

  SELECT level INTO v_club_level
  FROM public.clubs WHERE id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_not_found' USING errcode='P0002'; END IF;

  PERFORM 1 FROM public.club_economy WHERE club_id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_economy_missing' USING errcode='P0002'; END IF;

  SELECT * INTO v_existing FROM public.shop_purchases
  WHERE club_id=p_club_id AND idempotency_key=trim(p_idempotency_key);
  IF FOUND THEN
    IF v_existing.item_key<>p_item_key THEN RAISE EXCEPTION 'shop_idempotency_conflict' USING errcode='23505'; END IF;
    RETURN jsonb_build_object(
      'itemKey',v_existing.item_key,'category',v_existing.category,
      'level',v_existing.result_level,'quantity',v_existing.result_quantity,
      'charged',v_existing.charged_amount,'replayed',true
    );
  END IF;

  SELECT * INTO v_item FROM public.shop_catalog
  WHERE item_key=p_item_key AND active=true FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop_item_unavailable' USING errcode='P0002'; END IF;

  SELECT balance INTO v_balance FROM public.club_economy WHERE club_id=p_club_id;

  IF v_item.category='facility' THEN
    SELECT level INTO v_level FROM public.club_facilities
    WHERE club_id=p_club_id AND facility_key=p_item_key;
    v_level := coalesce(v_level,0);
    IF v_level>=v_item.max_level THEN RAISE EXCEPTION 'shop_facility_max_level' USING errcode='22023'; END IF;
    v_target_level := v_level + 1;
    v_required_level := v_item.required_club_level + ((v_target_level-1) * v_item.upgrade_level_step);
    v_cost := v_item.base_price * v_target_level;
  ELSE
    v_level := 0;
    v_target_level := 1;
    v_required_level := v_item.required_club_level;
    v_cost := v_item.base_price;
  END IF;

  IF v_club_level < v_required_level THEN
    RAISE EXCEPTION 'shop_club_level_required:%', v_required_level USING errcode='22023';
  END IF;
  IF v_balance < v_cost THEN RAISE EXCEPTION 'shop_insufficient_funds' USING errcode='22023'; END IF;

  PERFORM public.post_club_ledger(
    p_club_id,'shop:'||trim(p_idempotency_key),'shop_purchase',-v_cost,
    'خرید از فروشگاه: '||v_item.title
  );

  IF v_item.category='facility' THEN
    INSERT INTO public.club_facilities(club_id,facility_key,level)
    VALUES(p_club_id,p_item_key,1)
    ON CONFLICT(club_id,facility_key) DO UPDATE
      SET level=club_facilities.level+1,updated_at=now()
    RETURNING level INTO v_level;

    INSERT INTO public.shop_purchases(club_id,idempotency_key,item_key,category,result_level,charged_amount)
    VALUES(p_club_id,trim(p_idempotency_key),p_item_key,v_item.category,v_level,v_cost);

    RETURN jsonb_build_object(
      'itemKey',p_item_key,'category',v_item.category,'level',v_level,
      'quantity',null,'charged',v_cost,'requiredClubLevel',v_required_level,'replayed',false
    );
  END IF;

  INSERT INTO public.club_inventory(club_id,item_key,quantity)
  VALUES(p_club_id,p_item_key,1)
  ON CONFLICT(club_id,item_key) DO UPDATE
    SET quantity=club_inventory.quantity+1,updated_at=now()
  RETURNING quantity INTO v_quantity;

  INSERT INTO public.shop_purchases(club_id,idempotency_key,item_key,category,result_quantity,charged_amount)
  VALUES(p_club_id,trim(p_idempotency_key),p_item_key,v_item.category,v_quantity,v_cost);

  RETURN jsonb_build_object(
    'itemKey',p_item_key,'category',v_item.category,'level',null,
    'quantity',v_quantity,'charged',v_cost,'requiredClubLevel',v_required_level,'replayed',false
  );
END;
$function$;

-- Staff market tiers are locked by club level, and existing staff can be promoted.
CREATE OR REPLACE FUNCTION public.staff_tier_required_club_level(p_staff_tier text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE p_staff_tier
    WHEN 'ordinary' THEN 1
    WHEN 'professional' THEN 3
    WHEN 'legendary' THEN 5
    ELSE 100
  END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_club_staff_tier_level()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_level integer;
  v_required_level integer;
BEGIN
  SELECT level INTO v_club_level FROM public.clubs WHERE id=NEW.club_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_not_found' USING errcode='P0002'; END IF;
  v_required_level := public.staff_tier_required_club_level(coalesce(NEW.staff_tier,'ordinary'));
  IF v_club_level < v_required_level THEN
    RAISE EXCEPTION 'staff_club_level_required:%', v_required_level USING errcode='22023';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS club_staff_tier_level_insert ON public.club_staff;
CREATE TRIGGER club_staff_tier_level_insert
BEFORE INSERT ON public.club_staff
FOR EACH ROW EXECUTE FUNCTION public.enforce_club_staff_tier_level();

DROP TRIGGER IF EXISTS club_staff_tier_level_update ON public.club_staff;
CREATE TRIGGER club_staff_tier_level_update
BEFORE UPDATE OF staff_tier ON public.club_staff
FOR EACH ROW
WHEN (NEW.staff_tier IS DISTINCT FROM OLD.staff_tier)
EXECUTE FUNCTION public.enforce_club_staff_tier_level();

CREATE TABLE IF NOT EXISTS public.club_staff_upgrade_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.club_staff(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  old_tier text NOT NULL,
  new_tier text NOT NULL,
  charged bigint NOT NULL CHECK (charged >= 0),
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (club_id,idempotency_key)
);
ALTER TABLE public.club_staff_upgrade_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_staff_upgrade_history FROM anon, authenticated, public;

CREATE OR REPLACE FUNCTION public.upgrade_club_staff(
  p_club_id uuid,
  p_staff_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_staff public.club_staff%rowtype;
  v_club_level integer;
  v_required_level integer;
  v_old_multiplier integer;
  v_new_multiplier integer;
  v_increment integer;
  v_new_tier text;
  v_new_skill integer;
  v_cost bigint;
  v_balance bigint;
  v_effects jsonb;
  v_result jsonb;
BEGIN
  IF p_club_id IS NULL OR p_staff_id IS NULL OR p_idempotency_key IS NULL
     OR char_length(trim(p_idempotency_key)) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'staff_upgrade_input_invalid' USING errcode='22023';
  END IF;

  SELECT result INTO v_result FROM public.club_staff_upgrade_history
  WHERE club_id=p_club_id AND idempotency_key=trim(p_idempotency_key);
  IF FOUND THEN RETURN v_result; END IF;

  SELECT * INTO v_staff FROM public.club_staff
  WHERE id=p_staff_id AND club_id=p_club_id AND released_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'staff_not_active' USING errcode='P0002'; END IF;

  SELECT result INTO v_result FROM public.club_staff_upgrade_history
  WHERE club_id=p_club_id AND idempotency_key=trim(p_idempotency_key);
  IF FOUND THEN RETURN v_result; END IF;

  IF v_staff.staff_tier='legendary' THEN RAISE EXCEPTION 'staff_max_tier' USING errcode='22023'; END IF;

  v_new_tier := CASE v_staff.staff_tier WHEN 'ordinary' THEN 'professional' ELSE 'legendary' END;
  v_required_level := public.staff_tier_required_club_level(v_new_tier);
  SELECT level INTO v_club_level FROM public.clubs WHERE id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_not_found' USING errcode='P0002'; END IF;
  IF v_club_level < v_required_level THEN
    RAISE EXCEPTION 'staff_club_level_required:%', v_required_level USING errcode='22023';
  END IF;

  v_old_multiplier := CASE v_staff.staff_tier WHEN 'ordinary' THEN 2 WHEN 'professional' THEN 8 ELSE 30 END;
  v_new_multiplier := CASE v_new_tier WHEN 'professional' THEN 8 ELSE 30 END;
  v_increment := CASE v_new_tier WHEN 'professional' THEN 10 ELSE 15 END;
  v_new_skill := least(100,v_staff.skill+v_increment);
  v_cost := v_staff.weekly_wage * (v_new_multiplier-v_old_multiplier);

  SELECT balance INTO v_balance FROM public.club_economy WHERE club_id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_economy_missing' USING errcode='P0002'; END IF;
  IF v_balance < v_cost THEN RAISE EXCEPTION 'staff_insufficient_funds' USING errcode='22023'; END IF;

  v_effects := CASE v_staff.staff_role
    WHEN 'head_coach' THEN jsonb_build_object('match_tactics',v_new_skill/1000.0,'player_growth',v_new_skill/2000.0,'morale',v_new_skill/2500.0)
    WHEN 'coach' THEN jsonb_build_object('player_growth',v_new_skill/1000.0)
    WHEN 'technical' THEN jsonb_build_object('player_growth',v_new_skill/1500.0,'match_tactics',v_new_skill/3000.0)
    WHEN 'medical' THEN jsonb_build_object('injury_recovery',v_new_skill/1000.0,'injury_risk_reduction',v_new_skill/1500.0)
    WHEN 'fitness' THEN jsonb_build_object('fitness_recovery',v_new_skill/1000.0,'stamina',v_new_skill/2000.0)
    ELSE jsonb_build_object('transfer_fee_discount',v_new_skill/2000.0,'scouting_quality',v_new_skill/1000.0)
  END;

  IF v_cost > 0 THEN
    PERFORM public.post_club_ledger(
      p_club_id,'staff-upgrade:'||trim(p_idempotency_key),'staff_upgrade',-v_cost,
      'ارتقای '||v_staff.full_name||' به سطح '||v_new_tier
    );
  END IF;

  UPDATE public.club_staff
  SET staff_tier=v_new_tier,skill=v_new_skill,signing_fee=weekly_wage*v_new_multiplier,effect_profile=v_effects
  WHERE id=p_staff_id AND club_id=p_club_id;

  v_result := jsonb_build_object(
    'staffId',p_staff_id,'oldTier',v_staff.staff_tier,'newTier',v_new_tier,
    'skill',v_new_skill,'charged',v_cost,'requiredClubLevel',v_required_level,
    'effectProfile',v_effects
  );

  INSERT INTO public.club_staff_upgrade_history(club_id,staff_id,idempotency_key,old_tier,new_tier,charged,result)
  VALUES(p_club_id,p_staff_id,trim(p_idempotency_key),v_staff.staff_tier,v_new_tier,v_cost,v_result);

  RETURN v_result;
END;
$function$;

-- Equipment inventory is consumable; temporary boosts are consumed by the next relevant operation.
CREATE TABLE IF NOT EXISTS public.club_item_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  item_key text NOT NULL REFERENCES public.shop_catalog(item_key),
  effect_key text NOT NULL CHECK (effect_key IN ('training_growth','match_tactics')),
  effect_value numeric NOT NULL CHECK (effect_value > 0),
  uses_remaining integer NOT NULL DEFAULT 1 CHECK (uses_remaining >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS club_item_effects_active_idx
  ON public.club_item_effects(club_id,effect_key,uses_remaining)
  WHERE uses_remaining > 0;
ALTER TABLE public.club_item_effects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_item_effects FROM anon, authenticated, public;

CREATE TABLE IF NOT EXISTS public.shop_item_uses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs(id) ON DELETE CASCADE,
  item_key text NOT NULL REFERENCES public.shop_catalog(item_key),
  idempotency_key text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (club_id,idempotency_key)
);
ALTER TABLE public.shop_item_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_item_uses FROM anon, authenticated, public;

CREATE OR REPLACE FUNCTION public.use_club_shop_item(
  p_club_id uuid,
  p_item_key text,
  p_player_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_item public.shop_catalog%rowtype;
  v_quantity integer;
  v_player record;
  v_report jsonb;
  v_result jsonb;
  v_restore integer;
BEGIN
  IF p_club_id IS NULL OR p_item_key IS NULL OR p_idempotency_key IS NULL
     OR char_length(trim(p_idempotency_key)) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'shop_use_input_invalid' USING errcode='22023';
  END IF;

  SELECT result INTO v_result FROM public.shop_item_uses
  WHERE club_id=p_club_id AND idempotency_key=trim(p_idempotency_key);
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM public.shop_item_uses WHERE club_id=p_club_id AND idempotency_key=trim(p_idempotency_key) AND item_key<>p_item_key) THEN
      RAISE EXCEPTION 'shop_use_idempotency_conflict' USING errcode='23505';
    END IF;
    RETURN v_result;
  END IF;

  SELECT * INTO v_item FROM public.shop_catalog
  WHERE item_key=p_item_key AND category='equipment' AND active=true;
  IF NOT FOUND THEN RAISE EXCEPTION 'shop_item_not_usable' USING errcode='22023'; END IF;

  SELECT quantity INTO v_quantity FROM public.club_inventory
  WHERE club_id=p_club_id AND item_key=p_item_key FOR UPDATE;
  IF NOT FOUND OR v_quantity < 1 THEN RAISE EXCEPTION 'shop_item_empty' USING errcode='P0002'; END IF;

  CASE p_item_key
    WHEN 'gps_tracker' THEN
      INSERT INTO public.club_item_effects(club_id,item_key,effect_key,effect_value,uses_remaining)
      VALUES(p_club_id,p_item_key,'training_growth',0.20,1);
      v_result := jsonb_build_object('itemKey',p_item_key,'effectKey','training_growth','effectValue',0.03,'uses',1);

    WHEN 'video_analysis' THEN
      INSERT INTO public.club_item_effects(club_id,item_key,effect_key,effect_value,uses_remaining)
      VALUES(p_club_id,p_item_key,'match_tactics',0.03,1);
      v_result := jsonb_build_object('itemKey',p_item_key,'effectKey','match_tactics','effectValue',0.03,'uses',1);

    WHEN 'training_equipment' THEN
      IF p_player_id IS NULL THEN RAISE EXCEPTION 'shop_player_required' USING errcode='22023'; END IF;
      UPDATE public.players
      SET overall=least(potential,overall+1),fitness=greatest(0,fitness-2)
      WHERE id=p_player_id AND club_id=p_club_id AND overall < potential
      RETURNING id,full_name,overall,potential,fitness INTO v_player;
      IF NOT FOUND THEN RAISE EXCEPTION 'shop_training_player_maxed_or_missing' USING errcode='22023'; END IF;
      v_result := jsonb_build_object('itemKey',p_item_key,'player',to_jsonb(v_player),'effect','training_point');

    WHEN 'medical_supplies' THEN
      v_restore := 10;
      IF p_player_id IS NULL THEN RAISE EXCEPTION 'shop_player_required' USING errcode='22023'; END IF;
      UPDATE public.players SET fitness=least(100,fitness+v_restore)
      WHERE id=p_player_id AND club_id=p_club_id AND fitness<100
      RETURNING id,full_name,fitness INTO v_player;
      IF NOT FOUND THEN RAISE EXCEPTION 'shop_player_not_recoverable' USING errcode='22023'; END IF;
      v_result := jsonb_build_object('itemKey',p_item_key,'player',to_jsonb(v_player),'restored',v_restore);

    WHEN 'nutrition_pack' THEN
      v_restore := 10;
      IF p_player_id IS NULL THEN RAISE EXCEPTION 'shop_player_required' USING errcode='22023'; END IF;
      UPDATE public.players SET fitness=least(100,fitness+v_restore)
      WHERE id=p_player_id AND club_id=p_club_id AND fitness<100
      RETURNING id,full_name,fitness INTO v_player;
      IF NOT FOUND THEN RAISE EXCEPTION 'shop_player_not_recoverable' USING errcode='22023'; END IF;
      v_result := jsonb_build_object('itemKey',p_item_key,'player',to_jsonb(v_player),'restored',v_restore);

    WHEN 'recovery_kit' THEN
      v_restore := 15;
      IF p_player_id IS NULL THEN RAISE EXCEPTION 'shop_player_required' USING errcode='22023'; END IF;
      UPDATE public.players SET fitness=least(100,fitness+v_restore)
      WHERE id=p_player_id AND club_id=p_club_id AND fitness<100
      RETURNING id,full_name,fitness INTO v_player;
      IF NOT FOUND THEN RAISE EXCEPTION 'shop_player_not_recoverable' USING errcode='22023'; END IF;
      v_result := jsonb_build_object('itemKey',p_item_key,'player',to_jsonb(v_player),'restored',v_restore);

    WHEN 'travel_kit' THEN
      IF p_player_id IS NULL THEN RAISE EXCEPTION 'shop_player_required' USING errcode='22023'; END IF;
      UPDATE public.players SET morale=least(100,morale+3)
      WHERE id=p_player_id AND club_id=p_club_id AND morale<100
      RETURNING id,full_name,morale INTO v_player;
      IF NOT FOUND THEN RAISE EXCEPTION 'shop_player_morale_max' USING errcode='22023'; END IF;
      v_result := jsonb_build_object('itemKey',p_item_key,'player',to_jsonb(v_player),'moraleAdded',3);

    WHEN 'scouting_report' THEN
      SELECT jsonb_build_object(
        'id',id,'full_name',full_name,'position',position,'overall',overall,
        'potential',potential,'nationality_code',nationality_code,'per_match_wage',per_match_wage
      ) INTO v_report
      FROM public.players
      WHERE club_id IS NULL AND contract_type='appearance'
      ORDER BY random() LIMIT 1;
      IF v_report IS NULL THEN RAISE EXCEPTION 'shop_scouting_pool_empty' USING errcode='P0002'; END IF;
      v_result := jsonb_build_object('itemKey',p_item_key,'report',v_report);

    ELSE
      RAISE EXCEPTION 'shop_item_not_usable' USING errcode='22023';
  END CASE;

  UPDATE public.club_inventory
  SET quantity=quantity-1,updated_at=now()
  WHERE club_id=p_club_id AND item_key=p_item_key;

  INSERT INTO public.shop_item_uses(club_id,item_key,idempotency_key,result)
  VALUES(p_club_id,p_item_key,trim(p_idempotency_key),v_result);

  RETURN v_result;
END;
$function$;

-- Facilities now affect the actual training, academy, sponsorship, and match systems.
CREATE OR REPLACE FUNCTION public.apply_daily_training(p_club_id uuid, p_state_date date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_applied boolean;
  v_count integer := 0;
  v_growth_bonus integer := 0;
  v_recovery_bonus integer := 0;
  v_morale_bonus integer := 0;
  v_growth_factor numeric := 0;
  v_recovery_factor numeric := 0;
  v_morale_factor numeric := 0;
BEGIN
  IF p_club_id IS NULL OR p_state_date IS NULL THEN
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

  v_growth_bonus := least(1,floor(least(0.2,v_growth_factor)*5)::integer);
  v_recovery_bonus := least(1,floor(least(0.2,v_recovery_factor)*5)::integer);
  v_morale_bonus := least(2,floor(least(0.2,v_morale_factor)*10)::integer);

  SELECT count(*) INTO v_count
  FROM public.players
  WHERE club_id=p_club_id AND overall<potential;

  UPDATE public.players
  SET overall=least(potential,overall+1+v_growth_bonus),
      fitness=greatest(0,fitness-greatest(1,2-v_recovery_bonus)),
      morale=least(100,morale+v_morale_bonus)
  WHERE club_id=p_club_id;

  UPDATE public.club_daily_state
  SET training_applied=true
  WHERE club_id=p_club_id AND state_date=p_state_date;

  UPDATE public.club_item_effects
  SET uses_remaining=uses_remaining-1
  WHERE club_id=p_club_id AND effect_key='training_growth' AND uses_remaining>0;

  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.apply_daily_sponsorship(p_club_id uuid, p_state_date date)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_level integer;
  v_reputation integer;
  v_commercial_rate numeric := 0;
  v_income bigint;
BEGIN
  IF p_club_id IS NULL OR p_state_date IS NULL OR p_state_date>current_date THEN
    RAISE EXCEPTION 'sponsorship_input_invalid' USING errcode='22023';
  END IF;
  SELECT level,reputation INTO v_level,v_reputation
  FROM public.clubs WHERE id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_not_found' USING errcode='P0002'; END IF;

  SELECT coalesce(sum(greatest(0,coalesce((c.effect_profile->>'commercial_income')::numeric,0))*f.level),0)
  INTO v_commercial_rate
  FROM public.club_facilities f
  JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=p_club_id;

  v_income := least(100000,1500+(v_level*250)::bigint+(v_reputation*2)::bigint);
  v_income := least(150000,round(v_income*(1+least(0.75,v_commercial_rate)))::bigint);

  PERFORM public.post_club_ledger(
    p_club_id,'sponsorship:'||p_state_date::text,'daily_sponsorship',v_income,'Daily sponsor revenue'
  );
  INSERT INTO public.club_daily_state(club_id,state_date,income_applied)
  VALUES(p_club_id,p_state_date,true)
  ON CONFLICT(club_id,state_date) DO UPDATE SET income_applied=true;
  RETURN v_income;
END;
$function$;

CREATE OR REPLACE FUNCTION public.settle_match_prizes(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_match public.matches%rowtype;
  v_home_prize bigint;
  v_away_prize bigint;
  v_home_rate numeric := 0;
  v_away_rate numeric := 0;
BEGIN
  SELECT * INTO v_match FROM public.matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'match_not_found' USING errcode='P0002'; END IF;
  IF v_match.status<>'completed' THEN RAISE EXCEPTION 'match_not_completed' USING errcode='22023'; END IF;
  IF v_match.competition_id IS NULL THEN
    RETURN jsonb_build_object('match_id',p_match_id,'settled',false,'reason','friendly');
  END IF;

  IF v_match.home_score>v_match.away_score THEN
    v_home_prize:=2500; v_away_prize:=500;
  ELSIF v_match.home_score<v_match.away_score THEN
    v_home_prize:=500; v_away_prize:=2500;
  ELSE
    v_home_prize:=1250; v_away_prize:=1250;
  END IF;

  SELECT coalesce(sum(greatest(0,coalesce((c.effect_profile->>'match_income')::numeric,0))*f.level),0)
  INTO v_home_rate
  FROM public.club_facilities f JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=v_match.home_club_id;
  SELECT coalesce(sum(greatest(0,coalesce((c.effect_profile->>'match_income')::numeric,0))*f.level),0)
  INTO v_away_rate
  FROM public.club_facilities f JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=v_match.away_club_id;

  v_home_prize:=v_home_prize+floor(v_home_prize*least(0.5,v_home_rate))::bigint;
  v_away_prize:=v_away_prize+floor(v_away_prize*least(0.5,v_away_rate))::bigint;

  PERFORM public.post_club_ledger(v_match.home_club_id,'match-prize:'||v_match.id::text||':home','competition_match_prize',v_home_prize,'Competition match prize');
  PERFORM public.post_club_ledger(v_match.away_club_id,'match-prize:'||v_match.id::text||':away','competition_match_prize',v_away_prize,'Competition match prize');

  RETURN jsonb_build_object(
    'match_id',v_match.id,'settled',true,
    'home_prize',v_home_prize,'away_prize',v_away_prize,
    'home_facility_bonus',round(v_home_rate,3),'away_facility_bonus',round(v_away_rate,3)
  );
END;
$function$;

-- The scouting and youth facilities affect both academy intake quality and capacity.
CREATE OR REPLACE FUNCTION public.sync_youth_academy_capacity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_youth_level integer;
BEGIN
  SELECT coalesce(level,0) INTO v_youth_level
  FROM public.club_facilities
  WHERE club_id=NEW.club_id AND facility_key='youth_academy';
  NEW.capacity := 5+((NEW.academy_level-1)*3)+coalesce(v_youth_level,0);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS club_academies_sync_youth_capacity ON public.club_academies;
CREATE TRIGGER club_academies_sync_youth_capacity
BEFORE INSERT OR UPDATE OF academy_level,capacity ON public.club_academies
FOR EACH ROW EXECUTE FUNCTION public.sync_youth_academy_capacity();

CREATE OR REPLACE FUNCTION public.sync_youth_academy_capacity_from_facility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.facility_key='youth_academy' THEN
    UPDATE public.club_academies
    SET capacity=5+((academy_level-1)*3)+NEW.level,updated_at=now()
    WHERE club_id=NEW.club_id;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS club_facilities_sync_youth_academy_insert ON public.club_facilities;
CREATE TRIGGER club_facilities_sync_youth_academy_insert
AFTER INSERT ON public.club_facilities
FOR EACH ROW EXECUTE FUNCTION public.sync_youth_academy_capacity_from_facility();

DROP TRIGGER IF EXISTS club_facilities_sync_youth_academy_update ON public.club_facilities;
CREATE TRIGGER club_facilities_sync_youth_academy_update
AFTER UPDATE OF level ON public.club_facilities
FOR EACH ROW EXECUTE FUNCTION public.sync_youth_academy_capacity_from_facility();

UPDATE public.club_academies a
SET capacity=5+((a.academy_level-1)*3)+coalesce((
  SELECT f.level FROM public.club_facilities f
  WHERE f.club_id=a.club_id AND f.facility_key='youth_academy'
),0);

CREATE OR REPLACE FUNCTION public.refresh_academy_intake(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_academy public.club_academies%rowtype;
  v_club public.clubs%rowtype;
  v_active integer;
  v_intake integer;
  v_i integer;
  v_potential integer;
  v_current integer;
  v_skill integer;
  v_training_level integer;
  v_scouting_level integer;
  v_youth_level integer;
  v_facility_quality numeric := 0;
  v_growth integer;
  v_first text[]:=array['آراد','آریا','سام','پارسا','کیان','ماهان','رادین','طاها','یاسین','نوید','دانیال','رایان','باران','هانا','آوا','رها','سورنا','آبتین'];
  v_last text[]:=array['نوری','رستمی','نادری','فرهمند','شریفی','زمانی','بهرامی','توکلی','مهران‌پور','صالحی','حیدری','سلیمانی','قاسمی','یوسفی'];
  v_positions text[]:=array['GK','CB','LB','RB','DM','CM','AM','LW','RW','ST'];
  v_nations text[]:=array['IR','TR','BR','AR','ES','FR','DE','PT','NL','JP','KR','MA','NG','GH'];
  v_month date:=date_trunc('month',current_date)::date;
BEGIN
  SELECT * INTO v_academy FROM public.club_academies WHERE club_id=p_club_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('enabled',false,'academyLevel',0,'capacity',0,'activeCount',0,'created',0,'growth',0); END IF;
  IF NOT v_academy.enabled THEN RETURN jsonb_build_object('enabled',false,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',0,'created',0,'growth',0); END IF;
  IF v_academy.last_intake_month IS NOT NULL AND v_academy.last_intake_month>=v_month THEN
    SELECT count(*) INTO v_active FROM public.academy_players WHERE club_id=p_club_id AND status='training';
    RETURN jsonb_build_object('enabled',true,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',v_active,'created',0,'growth',0);
  END IF;

  SELECT * INTO v_club FROM public.clubs WHERE id=p_club_id;
  SELECT coalesce(round(avg(skill)),40)::integer INTO v_skill
  FROM public.club_staff
  WHERE club_id=p_club_id AND released_at IS NULL AND staff_role IN ('head_coach','coach','technical');
  SELECT coalesce(max(level),0) INTO v_training_level FROM public.club_facilities WHERE club_id=p_club_id AND facility_key='training_ground';
  SELECT coalesce(max(level),0) INTO v_scouting_level FROM public.club_facilities WHERE club_id=p_club_id AND facility_key='scouting_network';
  SELECT coalesce(max(level),0) INTO v_youth_level FROM public.club_facilities WHERE club_id=p_club_id AND facility_key='youth_academy';
  SELECT coalesce(sum(greatest(0,coalesce((c.effect_profile->>'academy_quality')::numeric,0))*f.level),0)
    INTO v_facility_quality
  FROM public.club_facilities f JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=p_club_id;

  v_growth:=greatest(1,v_academy.academy_level+(v_skill/50)+(v_club.level/6)+v_training_level+floor(v_facility_quality*5)::integer);
  UPDATE public.academy_players SET
    development=least(100,development+v_growth),
    current_rating=least(potential,current_rating+v_growth),
    transfer_value=greatest(transfer_value,(least(potential,current_rating+v_growth)^2)*30)
  WHERE club_id=p_club_id AND status='training';

  SELECT count(*) INTO v_active FROM public.academy_players WHERE club_id=p_club_id AND status='training';
  v_intake:=1+floor(random()*3)::integer;
  v_intake:=least(v_intake,greatest(0,v_academy.capacity-v_active));
  FOR v_i IN 1..v_intake LOOP
    v_potential:=least(97,greatest(42,
      45+v_club.level*2+v_academy.academy_level*3+(v_club.reputation/25)::integer
      +(v_skill/12)+(v_scouting_level*2)+floor(v_facility_quality*20)::integer
      +floor(random()*12)::integer
    ));
    v_current:=greatest(25,v_potential-(8+floor(random()*11)::integer));
    INSERT INTO public.academy_players(club_id,full_name,birth_date,nationality_code,position,potential,current_rating,development,status,transfer_value)
    VALUES(
      p_club_id,
      v_first[1+floor(random()*array_length(v_first,1))::integer]||' '||v_last[1+floor(random()*array_length(v_last,1))::integer],
      current_date-make_interval(years=>15+floor(random()*3)::integer)::interval,
      v_nations[1+floor(random()*array_length(v_nations,1))::integer],
      v_positions[1+floor(random()*array_length(v_positions,1))::integer],
      v_potential,v_current,0,'training',v_potential*v_potential*30
    );
  END LOOP;

  UPDATE public.club_academies SET last_intake_month=v_month,updated_at=now() WHERE club_id=p_club_id;
  SELECT count(*) INTO v_active FROM public.academy_players WHERE club_id=p_club_id AND status='training';
  RETURN jsonb_build_object('enabled',true,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',v_active,'created',v_intake,'growth',v_growth);
END;
$function$;

-- Analysis facilities and video analysis improve the tactical modifier in match resolution.
CREATE OR REPLACE FUNCTION public.resolve_match(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_match public.matches%rowtype;
  v_home_rating numeric;
  v_away_rating numeric;
  v_home_tactics public.club_tactics%rowtype;
  v_away_tactics public.club_tactics%rowtype;
  v_home_seed integer;
  v_away_seed integer;
  v_home_score smallint;
  v_away_score smallint;
  v_home_attack numeric := 0;
  v_away_attack numeric := 0;
  v_home_defense numeric := 0;
  v_away_defense numeric := 0;
  v_home_modifier numeric := 0;
  v_away_modifier numeric := 0;
  v_home_staff_effect numeric := 0;
  v_away_staff_effect numeric := 0;
  v_home_facility_effect numeric := 0;
  v_away_facility_effect numeric := 0;
  v_home_stamina numeric := 0;
  v_away_stamina numeric := 0;
  v_home_item_effect numeric := 0;
  v_away_item_effect numeric := 0;
  v_result jsonb;
BEGIN
  IF p_match_id IS NULL THEN RAISE EXCEPTION 'match_id_required' USING errcode='22023'; END IF;
  SELECT * INTO v_match FROM public.matches WHERE id=p_match_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'match_not_found' USING errcode='P0002'; END IF;
  IF v_match.status='completed' THEN
    RETURN jsonb_build_object('match_id',v_match.id,'status',v_match.status,'home_score',v_match.home_score,'away_score',v_match.away_score,'match_data',v_match.match_data);
  END IF;
  IF v_match.status<>'scheduled' THEN RAISE EXCEPTION 'match_not_resolvable' USING errcode='22023'; END IF;
  IF v_match.kickoff_at>now() THEN RAISE EXCEPTION 'match_not_started' USING errcode='22023'; END IF;

  SELECT coalesce(avg(p.overall*(0.75+p.fitness/400.0)),40) INTO v_home_rating
  FROM public.players p
  WHERE p.club_id=v_match.home_club_id
    AND (NOT EXISTS(SELECT 1 FROM public.club_squad_slots s WHERE s.club_id=v_match.home_club_id)
      OR EXISTS(SELECT 1 FROM public.club_squad_slots s WHERE s.club_id=v_match.home_club_id AND s.player_id=p.id));
  SELECT coalesce(avg(p.overall*(0.75+p.fitness/400.0)),40) INTO v_away_rating
  FROM public.players p
  WHERE p.club_id=v_match.away_club_id
    AND (NOT EXISTS(SELECT 1 FROM public.club_squad_slots s WHERE s.club_id=v_match.away_club_id)
      OR EXISTS(SELECT 1 FROM public.club_squad_slots s WHERE s.club_id=v_match.away_club_id AND s.player_id=p.id));

  SELECT * INTO v_home_tactics FROM public.club_tactics WHERE club_id=v_match.home_club_id;
  SELECT * INTO v_away_tactics FROM public.club_tactics WHERE club_id=v_match.away_club_id;

  SELECT least(1.5,coalesce(sum(greatest(0,coalesce((effect_profile->>'match_tactics')::numeric,0))),0)*10)
  INTO v_home_staff_effect FROM public.club_staff
  WHERE club_id=v_match.home_club_id AND released_at IS NULL
    AND (contract_until IS NULL OR contract_until>=current_date);
  SELECT least(1.5,coalesce(sum(greatest(0,coalesce((effect_profile->>'match_tactics')::numeric,0))),0)*10)
  INTO v_away_staff_effect FROM public.club_staff
  WHERE club_id=v_match.away_club_id AND released_at IS NULL
    AND (contract_until IS NULL OR contract_until>=current_date);

  SELECT least(1.5,coalesce(sum(greatest(0,coalesce((c.effect_profile->>'match_tactics')::numeric,0))*f.level),0)*10),
         least(0.05,coalesce(sum(greatest(0,coalesce((c.effect_profile->>'stamina')::numeric,0))*f.level),0))
  INTO v_home_facility_effect,v_home_stamina
  FROM public.club_facilities f JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=v_match.home_club_id;
  SELECT least(1.5,coalesce(sum(greatest(0,coalesce((c.effect_profile->>'match_tactics')::numeric,0))*f.level),0)*10),
         least(0.05,coalesce(sum(greatest(0,coalesce((c.effect_profile->>'stamina')::numeric,0))*f.level),0))
  INTO v_away_facility_effect,v_away_stamina
  FROM public.club_facilities f JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=v_match.away_club_id;

  SELECT least(0.05,v_home_stamina+coalesce(sum(greatest(0,coalesce((effect_profile->>'stamina')::numeric,0))),0))
  INTO v_home_stamina FROM public.club_staff
  WHERE club_id=v_match.home_club_id AND released_at IS NULL
    AND (contract_until IS NULL OR contract_until>=current_date);
  SELECT least(0.05,v_away_stamina+coalesce(sum(greatest(0,coalesce((effect_profile->>'stamina')::numeric,0))),0))
  INTO v_away_stamina FROM public.club_staff
  WHERE club_id=v_match.away_club_id AND released_at IS NULL
    AND (contract_until IS NULL OR contract_until>=current_date);

  SELECT coalesce(sum(effect_value),0) INTO v_home_item_effect
  FROM public.club_item_effects WHERE club_id=v_match.home_club_id AND effect_key='match_tactics' AND uses_remaining>0;
  SELECT coalesce(sum(effect_value),0) INTO v_away_item_effect
  FROM public.club_item_effects WHERE club_id=v_match.away_club_id AND effect_key='match_tactics' AND uses_remaining>0;

  v_home_staff_effect:=least(1.5,v_home_staff_effect+v_home_facility_effect+(v_home_item_effect*10));
  v_away_staff_effect:=least(1.5,v_away_staff_effect+v_away_facility_effect+(v_away_item_effect*10));
  v_home_rating:=v_home_rating*(1+least(0.05,v_home_stamina));
  v_away_rating:=v_away_rating*(1+least(0.05,v_away_stamina));

  v_home_attack:=case coalesce(v_home_tactics.mentality,'balanced')
    when 'very_attacking' then 0.65 when 'attacking' then 0.35 when 'defensive' then -0.25 when 'very_defensive' then -0.5 else 0 end;
  v_away_attack:=case coalesce(v_away_tactics.mentality,'balanced')
    when 'very_attacking' then 0.65 when 'attacking' then 0.35 when 'defensive' then -0.25 when 'very_defensive' then -0.5 else 0 end;
  v_home_defense:=case coalesce(v_home_tactics.mentality,'balanced')
    when 'very_attacking' then -0.45 when 'attacking' then -0.2 when 'defensive' then 0.3 when 'very_defensive' then 0.55 else 0 end;
  v_away_defense:=case coalesce(v_away_tactics.mentality,'balanced')
    when 'very_attacking' then -0.45 when 'attacking' then -0.2 when 'defensive' then 0.3 when 'very_defensive' then 0.55 else 0 end;

  v_home_modifier:=v_home_attack
    +case coalesce(v_home_tactics.tempo,'normal') when 'fast' then 0.2 when 'slow' then -0.1 else 0 end
    +case coalesce(v_home_tactics.pressing,'standard') when 'high' then 0.2 when 'low' then -0.1 else 0 end
    +case coalesce(v_home_tactics.formation,'4-3-3') when '3-5-2' then 0.12 when '4-2-3-1' then 0.08 when '5-3-2' then -0.08 else 0 end
    +v_home_staff_effect;
  v_away_modifier:=v_away_attack
    +case coalesce(v_away_tactics.tempo,'normal') when 'fast' then 0.2 when 'slow' then -0.1 else 0 end
    +case coalesce(v_away_tactics.pressing,'standard') when 'high' then 0.2 when 'low' then -0.1 else 0 end
    +case coalesce(v_away_tactics.formation,'4-3-3') when '3-5-2' then 0.12 when '4-2-3-1' then 0.08 when '5-3-2' then -0.08 else 0 end
    +v_away_staff_effect;

  v_home_seed:=(('x'||substr(md5(v_match.id::text||':home'),1,7))::bit(32)::bigint%100)::integer;
  v_away_seed:=(('x'||substr(md5(v_match.id::text||':away'),1,7))::bit(32)::bigint%100)::integer;
  v_home_score:=greatest(0,least(5,floor((v_home_rating-v_away_rating+6+v_home_modifier-v_away_defense)/12)::integer+(v_home_seed%3)-1));
  v_away_score:=greatest(0,least(5,floor((v_away_rating-v_home_rating+v_away_modifier-v_home_defense)/12)::integer+(v_away_seed%3)-1));

  v_result:=jsonb_build_object(
    'engine','yazdah-tactical-v3',
    'home_rating',round(v_home_rating,2),'away_rating',round(v_away_rating,2),
    'home_staff_tactical_effect',round(v_home_staff_effect,3),
    'away_staff_tactical_effect',round(v_away_staff_effect,3),
    'home_facility_tactical_effect',round(v_home_facility_effect,3),
    'away_facility_tactical_effect',round(v_away_facility_effect,3),
    'home_item_tactical_effect',round(v_home_item_effect,3),
    'away_item_tactical_effect',round(v_away_item_effect,3),
    'home_tactics',jsonb_build_object('formation',coalesce(v_home_tactics.formation,'4-3-3'),'mentality',coalesce(v_home_tactics.mentality,'balanced'),'tempo',coalesce(v_home_tactics.tempo,'normal'),'pressing',coalesce(v_home_tactics.pressing,'standard')),
    'away_tactics',jsonb_build_object('formation',coalesce(v_away_tactics.formation,'4-3-3'),'mentality',coalesce(v_away_tactics.mentality,'balanced'),'tempo',coalesce(v_away_tactics.tempo,'normal'),'pressing',coalesce(v_away_tactics.pressing,'standard')),
    'home_seed',v_home_seed,'away_seed',v_away_seed,'resolved_at',now()
  );

  UPDATE public.matches SET status='completed',home_score=v_home_score,away_score=v_away_score,
    match_data=coalesce(match_data,'{}'::jsonb)||v_result WHERE id=v_match.id;

  UPDATE public.club_item_effects SET uses_remaining=uses_remaining-1
  WHERE effect_key='match_tactics' AND uses_remaining>0
    AND club_id IN (v_match.home_club_id,v_match.away_club_id);

  IF v_match.competition_id IS NOT NULL THEN
    UPDATE public.competition_entries SET played=played+1,
      wins=wins+CASE WHEN v_home_score>v_away_score THEN 1 ELSE 0 END,
      draws=draws+CASE WHEN v_home_score=v_away_score THEN 1 ELSE 0 END,
      losses=losses+CASE WHEN v_home_score<v_away_score THEN 1 ELSE 0 END,
      points=points+CASE WHEN v_home_score>v_away_score THEN 3 WHEN v_home_score=v_away_score THEN 1 ELSE 0 END,
      goals_for=goals_for+v_home_score,goals_against=goals_against+v_away_score
    WHERE competition_id=v_match.competition_id AND club_id=v_match.home_club_id;
    UPDATE public.competition_entries SET played=played+1,
      wins=wins+CASE WHEN v_away_score>v_home_score THEN 1 ELSE 0 END,
      draws=draws+CASE WHEN v_away_score=v_home_score THEN 1 ELSE 0 END,
      losses=losses+CASE WHEN v_away_score<v_home_score THEN 1 ELSE 0 END,
      points=points+CASE WHEN v_away_score>v_home_score THEN 3 WHEN v_away_score=v_home_score THEN 1 ELSE 0 END,
      goals_for=goals_for+v_away_score,goals_against=goals_against+v_home_score
    WHERE competition_id=v_match.competition_id AND club_id=v_match.away_club_id;
  END IF;

  RETURN jsonb_build_object('match_id',v_match.id,'status','completed','home_score',v_home_score,'away_score',v_away_score,'match_data',v_result);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.purchase_club_shop_item(uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.use_club_shop_item(uuid,text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.upgrade_club_staff(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.staff_tier_required_club_level(text) TO service_role;
