-- Align equipment descriptions with the exact effects applied by use_club_shop_item.
UPDATE public.shop_catalog
SET effect_profile='{"training_growth":0.20}'::jsonb
WHERE item_key='gps_tracker';

UPDATE public.shop_catalog
SET effect_profile='{"fitness_restore":10}'::jsonb
WHERE item_key='medical_supplies';

COMMENT ON COLUMN public.shop_catalog.effect_profile IS 'Numeric effect profile used by facility simulation or by the equipment use action.';
