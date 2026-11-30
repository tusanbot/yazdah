-- Ensure player and match rewards are credited before a final match closes the competition.
drop trigger if exists matches_advance_local_league on public.matches;
drop trigger if exists zz_matches_advance_local_league on public.matches;
create trigger zz_matches_advance_local_league
after update of status on public.matches
for each row execute function public.advance_local_league_match();
