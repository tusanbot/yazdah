-- Keep a loaned player's transfer ad out of the market until the loan ends.
alter table public.transfer_listings drop constraint if exists transfer_listings_status_check;
alter table public.transfer_listings add constraint transfer_listings_status_check
  check(status in ('listed','loaned','sold','withdrawn','expired'));

create or replace function public.sync_transfer_listing_loan_status()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_op='INSERT' and new.status='active' then
    update public.transfer_listings l set status='loaned'
    from public.transfer_offers o
    where o.id=new.transfer_offer_id and l.id=o.listing_id and l.status='listed';
  elsif tg_op='UPDATE' and old.status='active' and new.status in ('returned','cancelled') then
    update public.transfer_listings l set status='listed'
    from public.transfer_offers o
    where o.id=new.transfer_offer_id and l.id=o.listing_id and l.status='loaned';
  end if;
  return new;
end;
$$;
drop trigger if exists player_loan_sync_listing_status on public.player_loans;
create trigger player_loan_sync_listing_status after insert or update of status on public.player_loans
for each row execute function public.sync_transfer_listing_loan_status();
revoke all on function public.sync_transfer_listing_loan_status() from public,anon,authenticated;
