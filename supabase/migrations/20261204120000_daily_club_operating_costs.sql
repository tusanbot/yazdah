-- Apply daily player payroll, facility upkeep and training operating costs.
-- Unpaid operating costs accumulate as arrears; the club balance never goes negative.

ALTER TABLE public.club_daily_state
  ADD COLUMN IF NOT EXISTS expenses_applied boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.club_operating_arrears (
  club_id uuid PRIMARY KEY REFERENCES public.clubs(id) ON DELETE CASCADE,
  outstanding bigint NOT NULL DEFAULT 0 CHECK (outstanding >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.club_operating_arrears ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_operating_arrears FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.apply_daily_club_expenses(
  p_club_id uuid,
  p_state_date date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_applied boolean;
  v_weekly_wages numeric := 0;
  v_player_payroll bigint := 0;
  v_training_players integer := 0;
  v_training_cost bigint := 0;
  v_facility_upkeep bigint := 0;
  v_daily_due bigint := 0;
  v_balance bigint := 0;
  v_arrears bigint := 0;
  v_payment bigint := 0;
BEGIN
  IF p_club_id IS NULL OR p_state_date IS NULL OR p_state_date > current_date THEN
    RAISE EXCEPTION 'club_expenses_input_invalid' USING errcode='22023';
  END IF;

  INSERT INTO public.club_daily_state(club_id,state_date)
  VALUES(p_club_id,p_state_date)
  ON CONFLICT(club_id,state_date) DO NOTHING;

  SELECT expenses_applied INTO v_applied
  FROM public.club_daily_state
  WHERE club_id=p_club_id AND state_date=p_state_date
  FOR UPDATE;

  IF v_applied THEN
    SELECT outstanding INTO v_arrears
    FROM public.club_operating_arrears WHERE club_id=p_club_id;
    RETURN jsonb_build_object('applied',false,'alreadyApplied',true,'outstanding',coalesce(v_arrears,0));
  END IF;

  -- Appearance-contract market players are excluded from weekly payroll.
  SELECT coalesce(sum(weekly_wage),0),count(*)::integer
  INTO v_weekly_wages,v_training_players
  FROM public.players
  WHERE club_id=p_club_id
    AND contract_type='club'
    AND (contract_until IS NULL OR contract_until>=p_state_date);

  -- Candidate calibration: 45% of contracted weekly wages, spread daily.
  v_player_payroll := ceil(v_weekly_wages * 0.45 / 7.0)::bigint;
  v_training_cost := v_training_players * 4;

  -- 0.15% of each owned facility's original base price per level per day.
  SELECT ceil(coalesce(sum(c.base_price * f.level * 0.0015),0))::bigint
  INTO v_facility_upkeep
  FROM public.club_facilities f
  JOIN public.shop_catalog c ON c.item_key=f.facility_key
  WHERE f.club_id=p_club_id
    AND f.facility_key IN ('training_ground','medical_center','scouting_network','stadium');

  v_daily_due := v_player_payroll + v_training_cost + v_facility_upkeep;

  INSERT INTO public.club_operating_arrears(club_id,outstanding,updated_at)
  VALUES(p_club_id,v_daily_due,now())
  ON CONFLICT(club_id) DO UPDATE
  SET outstanding=public.club_operating_arrears.outstanding+excluded.outstanding,
      updated_at=now();

  SELECT outstanding INTO v_arrears
  FROM public.club_operating_arrears
  WHERE club_id=p_club_id
  FOR UPDATE;

  SELECT balance INTO v_balance
  FROM public.club_economy
  WHERE club_id=p_club_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'club_economy_missing' USING errcode='23503'; END IF;

  v_payment := least(v_balance,v_arrears);
  IF v_payment > 0 THEN
    PERFORM public.post_club_ledger(
      p_club_id,
      'club-expenses:'||p_state_date::text,
      'daily_club_operating_expenses',
      -v_payment,
      'Daily operating costs: player payroll, training and facility upkeep'
    );
  END IF;

  UPDATE public.club_operating_arrears
  SET outstanding=outstanding-v_payment,updated_at=now()
  WHERE club_id=p_club_id
  RETURNING outstanding INTO v_arrears;

  UPDATE public.club_daily_state
  SET expenses_applied=true
  WHERE club_id=p_club_id AND state_date=p_state_date;

  RETURN jsonb_build_object(
    'applied',true,'alreadyApplied',false,
    'playerPayroll',v_player_payroll,
    'trainingOperatingCost',v_training_cost,
    'facilityUpkeep',v_facility_upkeep,
    'dailyDue',v_daily_due,'paidNow',v_payment,'outstanding',v_arrears
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_daily_club_expenses(uuid,date) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_daily_club_expenses(uuid,date) TO service_role;

-- Charge the fixed competitive-match operating cost after prizes are credited.
CREATE OR REPLACE FUNCTION public.settle_match_prizes(p_match_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_match public.matches%rowtype;
  v_home_prize bigint;
  v_away_prize bigint;
  v_home_rate numeric := 0;
  v_away_rate numeric := 0;
  v_match_cost bigint := 400;
  v_home_balance bigint := 0;
  v_away_balance bigint := 0;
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

  SELECT balance INTO v_home_balance FROM public.club_economy WHERE club_id=v_match.home_club_id FOR UPDATE;
  SELECT balance INTO v_away_balance FROM public.club_economy WHERE club_id=v_match.away_club_id FOR UPDATE;

  IF v_home_balance>=v_match_cost THEN
    PERFORM public.post_club_ledger(v_match.home_club_id,'match-ops:'||v_match.id::text||':home','competition_match_operations',-v_match_cost,'Competitive match operating cost');
  ELSE
    INSERT INTO public.club_operating_arrears(club_id,outstanding,updated_at)
    VALUES(v_match.home_club_id,v_match_cost,now())
    ON CONFLICT(club_id) DO UPDATE SET outstanding=public.club_operating_arrears.outstanding+excluded.outstanding,updated_at=now();
  END IF;

  IF v_away_balance>=v_match_cost THEN
    PERFORM public.post_club_ledger(v_match.away_club_id,'match-ops:'||v_match.id::text||':away','competition_match_operations',-v_match_cost,'Competitive match operating cost');
  ELSE
    INSERT INTO public.club_operating_arrears(club_id,outstanding,updated_at)
    VALUES(v_match.away_club_id,v_match_cost,now())
    ON CONFLICT(club_id) DO UPDATE SET outstanding=public.club_operating_arrears.outstanding+excluded.outstanding,updated_at=now();
  END IF;

  RETURN jsonb_build_object(
    'match_id',v_match.id,'settled',true,
    'home_prize',v_home_prize,'away_prize',v_away_prize,
    'home_operating_cost',v_match_cost,'away_operating_cost',v_match_cost,
    'home_facility_bonus',round(v_home_rate,3),'away_facility_bonus',round(v_away_rate,3)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.settle_match_prizes(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_match_prizes(uuid) TO service_role;
