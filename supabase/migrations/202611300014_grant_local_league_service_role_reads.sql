-- The API uses the service-role client for read-only local league dashboards and admin cancellation.
grant select on public.group_local_leagues,
  public.group_local_league_entries,
  public.group_local_league_rewards,
  public.group_local_league_treasuries,
  public.group_local_league_player_stats,
  public.group_local_league_bracket_slots,
  public.competition_entries
to service_role;
grant update on public.group_local_leagues to service_role;
