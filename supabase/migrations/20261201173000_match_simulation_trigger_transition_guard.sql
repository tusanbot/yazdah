-- Only build replay data on a real transition into completed; avoid duplicate side effects on no-op updates.
drop trigger if exists zz_matches_attach_match_simulation on public.matches;
create trigger zz_matches_attach_match_simulation
after update of status on public.matches
for each row
when (old.status is distinct from new.status)
execute function public.attach_match_simulation();
