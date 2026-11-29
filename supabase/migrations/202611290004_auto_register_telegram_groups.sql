alter table public.telegram_game_groups alter column linked_by_user_id drop not null;
create index if not exists telegram_game_groups_created_idx on public.telegram_game_groups(created_at desc);