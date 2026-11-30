-- Restore server-side read access for the API's club, academy, group-wallet and transfer-market dashboards.
grant select on
  public.academy_player_loans,
  public.academy_transfer_listings,
  public.club_academies,
  public.club_training_preferences,
  public.group_challenges,
  public.group_currency_transactions,
  public.group_mission_claims,
  public.group_mission_definitions,
  public.group_mission_progress,
  public.group_wallets,
  public.transfer_listings
to service_role;
