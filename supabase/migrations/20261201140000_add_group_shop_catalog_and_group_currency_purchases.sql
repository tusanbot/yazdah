-- Group shop catalog, per-member group currency purchases and card inventory.
CREATE TABLE IF NOT EXISTS public.group_shop_catalog (
  item_key text PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('group','union')),
  category text NOT NULL CHECK (category IN ('cosmetic','upgrade','player_card')),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  price bigint NOT NULL CHECK (price > 0),
  item_type text NOT NULL CHECK (item_type IN ('cosmetic','upgrade','player_pack')),
  effect jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_level integer NOT NULL DEFAULT 1 CHECK (max_level >= 1),
  sort_order integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.group_shop_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_chat_id bigint NOT NULL REFERENCES public.telegram_game_groups(telegram_chat_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.game_users(id) ON DELETE CASCADE,
  item_key text NOT NULL REFERENCES public.group_shop_catalog(item_key),
  scope text NOT NULL CHECK (scope IN ('group','union')),
  charged_amount bigint NOT NULL CHECK (charged_amount > 0),
  idempotency_key text NOT NULL,
  awarded_card_id text REFERENCES public.group_legend_cards(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (telegram_chat_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS public.group_shop_inventory (
  telegram_chat_id bigint NOT NULL REFERENCES public.telegram_game_groups(telegram_chat_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.game_users(id) ON DELETE CASCADE,
  item_key text NOT NULL REFERENCES public.group_shop_catalog(item_key),
  level integer NOT NULL DEFAULT 0 CHECK (level >= 0),
  quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (telegram_chat_id,user_id,item_key)
);
CREATE TABLE IF NOT EXISTS public.group_card_inventory (
  telegram_chat_id bigint NOT NULL REFERENCES public.telegram_game_groups(telegram_chat_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.game_users(id) ON DELETE CASCADE,
  card_id text NOT NULL REFERENCES public.group_legend_cards(id),
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity > 0),
  source_item_key text NOT NULL REFERENCES public.group_shop_catalog(item_key),
  acquired_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (telegram_chat_id,user_id,card_id)
);
ALTER TABLE public.group_shop_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_shop_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_shop_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_card_inventory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.group_shop_catalog,public.group_shop_purchases,public.group_shop_inventory,public.group_card_inventory FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.group_shop_catalog,public.group_shop_inventory,public.group_card_inventory TO service_role;
INSERT INTO public.group_shop_catalog(item_key,scope,category,title,description,price,item_type,effect,max_level,sort_order,active)
VALUES
('group_badge_royal','group','cosmetic','نشان سلطنتی گروه','نشان اختصاصی برای پروفایل و پیام‌های گروه',350,'cosmetic','{"badge":"royal"}',1,10,true),
('group_banner_champions','group','cosmetic','بنر قهرمانان','بنر ویژه برای معرفی گروه',500,'cosmetic','{"banner":"champions"}',1,20,true),
('group_training_center','group','upgrade','مرکز تمرین گروه','ارتقای سطح امکانات تمرینی گروه؛ در مسابقات گروهی اثرگذار است',900,'upgrade','{"team_chemistry_bonus":1}',3,30,true),
('group_epic_player_pack','group','player_card','بسته بازیکن حماسی','دریافت یک کارت بازیکن از مجموعه حماسی گروه',800,'player_pack','{"rarity":"legend"}',1,40,true),
('group_legendary_player_pack','group','player_card','بسته بازیکن افسانه‌ای','دریافت یک کارت بازیکن از مجموعه افسانه‌ای گروه',1600,'player_pack','{"rarity":"mythic"}',1,50,true),
('union_badge','union','cosmetic','نشان اختصاصی اتحادیه','نشان ویژه اعضای اتحادیه',700,'cosmetic','{"badge":"union"}',1,60,true),
('union_banner','union','cosmetic','بنر اتحادیه','بنر اختصاصی برای معرفی اتحادیه',1000,'cosmetic','{"banner":"union"}',1,70,true),
('union_scouting_network','union','upgrade','شبکه استعدادیابی اتحادیه','ارتقای شبکه استعدادیابی برای رقابت‌های اتحادیه',2500,'upgrade','{"draft_pool_bonus":1}',3,80,true),
('union_legendary_player_pack','union','player_card','بسته افسانه‌ای اتحادیه','دریافت یک کارت افسانه‌ای از فروشگاه اتحادیه',2800,'player_pack','{"rarity":"mythic"}',1,90,true)
ON CONFLICT(item_key) DO UPDATE SET scope=EXCLUDED.scope,category=EXCLUDED.category,title=EXCLUDED.title,description=EXCLUDED.description,
price=EXCLUDED.price,item_type=EXCLUDED.item_type,effect=EXCLUDED.effect,max_level=EXCLUDED.max_level,sort_order=EXCLUDED.sort_order,active=EXCLUDED.active,updated_at=now();

CREATE OR REPLACE FUNCTION public.ensure_group_wallet(p_chat_id bigint,p_user_id uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE v_balance bigint;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.telegram_game_groups g WHERE g.telegram_chat_id=p_chat_id) THEN RAISE EXCEPTION 'telegram_group_not_linked' USING errcode='P0002'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.game_users u WHERE u.id=p_user_id) THEN RAISE EXCEPTION 'telegram_user_not_registered' USING errcode='P0002'; END IF;
  INSERT INTO public.group_wallets(telegram_chat_id,user_id) VALUES(p_chat_id,p_user_id) ON CONFLICT(telegram_chat_id,user_id) DO NOTHING;
  SELECT w.balance INTO v_balance FROM public.group_wallets w WHERE w.telegram_chat_id=p_chat_id AND w.user_id=p_user_id;
  RETURN COALESCE(v_balance,0);
END;
$function$;

CREATE OR REPLACE FUNCTION public.purchase_group_shop_item(p_chat_id bigint,p_user_id uuid,p_item_key text,p_idempotency_key text)
RETURNS TABLE(purchase_id uuid,item_key text,charged_amount bigint,balance bigint,inventory_level integer,inventory_quantity integer,awarded_card_id text,awarded_card_name text,awarded_card_rarity text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_group public.telegram_game_groups%rowtype;
  v_item public.group_shop_catalog%rowtype;
  v_wallet public.group_wallets%rowtype;
  v_inventory public.group_shop_inventory%rowtype;
  v_existing public.group_shop_purchases%rowtype;
  v_card public.group_legend_cards%rowtype;
  v_purchase_id uuid;
  v_balance bigint;
  v_level integer:=0;
  v_quantity integer:=0;
  v_key text;
  v_rarity text;
BEGIN
  IF p_chat_id IS NULL OR p_user_id IS NULL OR p_item_key IS NULL OR p_idempotency_key IS NULL OR char_length(trim(p_idempotency_key)) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'group_shop_input_invalid' USING errcode='22023'; END IF;
  SELECT * INTO v_group FROM public.telegram_game_groups g WHERE g.telegram_chat_id=p_chat_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'telegram_group_not_linked' USING errcode='P0002'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.game_users u WHERE u.id=p_user_id) THEN RAISE EXCEPTION 'telegram_user_not_registered' USING errcode='P0002'; END IF;
  v_key:=p_user_id::text||':'||trim(p_idempotency_key);
  SELECT * INTO v_existing FROM public.group_shop_purchases p WHERE p.telegram_chat_id=p_chat_id AND p.idempotency_key=v_key;
  IF FOUND THEN
    SELECT w.balance INTO v_balance FROM public.group_wallets w WHERE w.telegram_chat_id=p_chat_id AND w.user_id=p_user_id;
    SELECT i.level,i.quantity INTO v_level,v_quantity FROM public.group_shop_inventory i WHERE i.telegram_chat_id=p_chat_id AND i.user_id=p_user_id AND i.item_key=v_existing.item_key;
    IF v_existing.awarded_card_id IS NOT NULL THEN SELECT c.* INTO v_card FROM public.group_legend_cards c WHERE c.id=v_existing.awarded_card_id; END IF;
    RETURN QUERY SELECT v_existing.id,v_existing.item_key,v_existing.charged_amount,COALESCE(v_balance,0),COALESCE(v_level,0),COALESCE(v_quantity,0),v_existing.awarded_card_id,v_card.full_name,v_card.rarity;
    RETURN;
  END IF;
  SELECT * INTO v_item FROM public.group_shop_catalog c WHERE c.item_key=p_item_key AND c.active=true FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'group_shop_item_unavailable' USING errcode='P0002'; END IF;
  IF v_item.scope='union' AND NOT EXISTS(
    SELECT 1 FROM public.telegram_game_groups tg
    JOIN public.club_memberships cm ON cm.user_id=tg.linked_by_user_id AND cm.role='owner'
    JOIN public.club_union_members um ON um.club_id=cm.club_id
    WHERE tg.telegram_chat_id=p_chat_id
  ) THEN RAISE EXCEPTION 'group_shop_union_required' USING errcode='42501'; END IF;
  PERFORM public.ensure_group_wallet(p_chat_id,p_user_id);
  SELECT * INTO v_wallet FROM public.group_wallets w WHERE w.telegram_chat_id=p_chat_id AND w.user_id=p_user_id FOR UPDATE;
  SELECT * INTO v_inventory FROM public.group_shop_inventory i WHERE i.telegram_chat_id=p_chat_id AND i.user_id=p_user_id AND i.item_key=p_item_key FOR UPDATE;
  v_level:=COALESCE(v_inventory.level,0); v_quantity:=COALESCE(v_inventory.quantity,0);
  IF v_item.item_type='cosmetic' AND v_quantity>=1 THEN RAISE EXCEPTION 'group_shop_already_owned' USING errcode='22023'; END IF;
  IF v_item.item_type='upgrade' AND v_level>=v_item.max_level THEN RAISE EXCEPTION 'group_shop_max_level' USING errcode='22023'; END IF;
  IF v_wallet.balance<v_item.price THEN RAISE EXCEPTION 'group_shop_insufficient_funds' USING errcode='22023'; END IF;
  IF v_item.item_type='player_pack' THEN
    v_rarity:=v_item.effect->>'rarity';
    SELECT * INTO v_card FROM public.group_legend_cards c WHERE c.rarity=v_rarity ORDER BY random() LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'group_shop_card_pool_empty' USING errcode='P0002'; END IF;
  END IF;
  v_balance:=v_wallet.balance-v_item.price;
  UPDATE public.group_wallets SET balance=v_balance,updated_at=now() WHERE telegram_chat_id=p_chat_id AND user_id=p_user_id;
  INSERT INTO public.group_currency_transactions(telegram_chat_id,user_id,amount,balance_after,reason,idempotency_key)
    VALUES(p_chat_id,p_user_id,-v_item.price,v_balance,'group_shop_purchase','group-shop:'||v_key);
  INSERT INTO public.group_shop_purchases(telegram_chat_id,user_id,item_key,scope,charged_amount,idempotency_key,awarded_card_id)
    VALUES(p_chat_id,p_user_id,v_item.item_key,v_item.scope,v_item.price,v_key,CASE WHEN v_item.item_type='player_pack' THEN v_card.id ELSE NULL END) RETURNING id INTO v_purchase_id;
  IF v_item.item_type='player_pack' THEN
    INSERT INTO public.group_card_inventory(telegram_chat_id,user_id,card_id,quantity,source_item_key) VALUES(p_chat_id,p_user_id,v_card.id,1,v_item.item_key)
    ON CONFLICT(telegram_chat_id,user_id,card_id) DO UPDATE SET quantity=group_card_inventory.quantity+1,acquired_at=now(),source_item_key=EXCLUDED.source_item_key;
  ELSIF v_item.item_type='upgrade' THEN
    INSERT INTO public.group_shop_inventory(telegram_chat_id,user_id,item_key,level,quantity) VALUES(p_chat_id,p_user_id,v_item.item_key,1,1)
    ON CONFLICT(telegram_chat_id,user_id,item_key) DO UPDATE SET level=group_shop_inventory.level+1,quantity=1,updated_at=now();
  ELSE
    INSERT INTO public.group_shop_inventory(telegram_chat_id,user_id,item_key,level,quantity) VALUES(p_chat_id,p_user_id,v_item.item_key,0,1)
    ON CONFLICT(telegram_chat_id,user_id,item_key) DO UPDATE SET quantity=group_shop_inventory.quantity+1,updated_at=now();
  END IF;
  SELECT i.level,i.quantity INTO v_level,v_quantity FROM public.group_shop_inventory i WHERE i.telegram_chat_id=p_chat_id AND i.user_id=p_user_id AND i.item_key=p_item_key;
  RETURN QUERY SELECT v_purchase_id,v_item.item_key,v_item.price,v_balance,COALESCE(v_level,0),COALESCE(v_quantity,0),
    CASE WHEN v_item.item_type='player_pack' THEN v_card.id ELSE NULL END,CASE WHEN v_item.item_type='player_pack' THEN v_card.full_name ELSE NULL END,
    CASE WHEN v_item.item_type='player_pack' THEN v_card.rarity ELSE NULL END;
END;
$function$;
REVOKE ALL ON FUNCTION public.ensure_group_wallet(bigint,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_group_wallet(bigint,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.purchase_group_shop_item(bigint,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purchase_group_shop_item(bigint,uuid,text,text) TO service_role;
