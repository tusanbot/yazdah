-- Allow the internal Telegram group registrar to maintain and read group records.
grant select,insert,update on public.telegram_game_groups to service_role;
