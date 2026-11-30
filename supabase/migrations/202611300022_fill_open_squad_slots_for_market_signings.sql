-- Fill the first open lineup slot when a free agent or transferred player joins a club.
create or replace function public.sign_free_agent(p_club_id uuid,p_player_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_player public.players%rowtype; v_slot smallint;
begin
  if not exists(select 1 from public.clubs where id=p_club_id) then raise exception 'club_not_found' using errcode='P0002'; end if;
  select * into v_player from public.players where id=p_player_id and club_id is null and contract_type='appearance' for update;
  if not found then raise exception 'free_agent_unavailable' using errcode='P0002'; end if;
  update public.players set club_id=p_club_id,contract_until=null,weekly_wage=0 where id=p_player_id;
  select x from generate_series(1,11) x
    where not exists(select 1 from public.club_squad_slots s where s.club_id=p_club_id and s.slot_no=x)
    order by x limit 1 into v_slot;
  if v_slot is not null then
    insert into public.club_squad_slots(club_id,slot_no,player_id) values(p_club_id,v_slot,p_player_id);
  end if;
  return jsonb_build_object('playerId',p_player_id,'perMatchWage',v_player.per_match_wage,'contractType','appearance','squadSlot',v_slot);
end;
$$;

create or replace function public.settle_transfer_offer(p_offer_id uuid,p_final_amount bigint default null)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_offer public.transfer_offers%rowtype;
  v_listing public.transfer_listings%rowtype;
  v_player public.players%rowtype;
  v_swap public.players%rowtype;
  v_amount bigint;
  v_slot smallint;
begin
  select * into v_offer from public.transfer_offers where id=p_offer_id for update;
  if not found or v_offer.status not in ('pending','countered') then raise exception 'transfer_offer_unavailable' using errcode='P0002'; end if;
  select * into v_listing from public.transfer_listings where id=v_offer.listing_id for update;
  if not found or v_listing.status<>'listed' then raise exception 'transfer_listing_unavailable' using errcode='P0002'; end if;
  select * into v_player from public.players where id=v_offer.player_id for update;
  if not found or v_player.club_id is distinct from v_offer.seller_club_id then raise exception 'transfer_player_state_invalid' using errcode='22023'; end if;
  v_amount:=coalesce(p_final_amount,v_offer.counter_amount,v_offer.offer_amount);
  if v_offer.offer_type='transfer' then
    perform public.post_club_ledger(v_offer.buyer_club_id,'transfer-offer:'||v_offer.id::text||':buyer','transfer_purchase',-v_amount,'خرید بازیکن با پیشنهاد توافقی');
    perform public.post_club_ledger(v_offer.seller_club_id,'transfer-offer:'||v_offer.id::text||':seller','transfer_sale',v_amount,'فروش بازیکن با پیشنهاد توافقی');
    delete from public.club_squad_slots where player_id=v_offer.player_id;
    update public.players set club_id=v_offer.buyer_club_id,acquisition_source='transfer' where id=v_offer.player_id;
    select x from generate_series(1,11) x where not exists(select 1 from public.club_squad_slots s where s.club_id=v_offer.buyer_club_id and s.slot_no=x) order by x limit 1 into v_slot;
    if v_slot is not null then insert into public.club_squad_slots(club_id,slot_no,player_id) values(v_offer.buyer_club_id,v_slot,v_offer.player_id); end if;
  elsif v_offer.offer_type='swap' then
    select * into v_swap from public.players where id=v_offer.swap_player_id for update;
    if not found or v_swap.club_id is distinct from v_offer.buyer_club_id then raise exception 'transfer_swap_player_invalid' using errcode='22023'; end if;
    delete from public.club_squad_slots where player_id in (v_offer.player_id,v_offer.swap_player_id);
    update public.players set club_id=v_offer.buyer_club_id,acquisition_source='transfer' where id=v_offer.player_id;
    update public.players set club_id=v_offer.seller_club_id,acquisition_source='transfer' where id=v_offer.swap_player_id;
    if v_amount>0 then
      perform public.post_club_ledger(v_offer.buyer_club_id,'transfer-offer:'||v_offer.id::text||':buyer','transfer_purchase',-v_amount,'مابه‌التفاوت معاوضه');
      perform public.post_club_ledger(v_offer.seller_club_id,'transfer-offer:'||v_offer.id::text||':seller','transfer_sale',v_amount,'مابه‌التفاوت معاوضه');
    end if;
    select x from generate_series(1,11) x where not exists(select 1 from public.club_squad_slots s where s.club_id=v_offer.buyer_club_id and s.slot_no=x) order by x limit 1 into v_slot;
    if v_slot is not null then insert into public.club_squad_slots(club_id,slot_no,player_id) values(v_offer.buyer_club_id,v_slot,v_offer.player_id); end if;
    select x from generate_series(1,11) x where not exists(select 1 from public.club_squad_slots s where s.club_id=v_offer.seller_club_id and s.slot_no=x) order by x limit 1 into v_slot;
    if v_slot is not null then insert into public.club_squad_slots(club_id,slot_no,player_id) values(v_offer.seller_club_id,v_slot,v_offer.swap_player_id); end if;
  else
    if exists(select 1 from public.player_loans where player_id=v_offer.player_id and status='active') then raise exception 'transfer_player_on_loan' using errcode='22023'; end if;
    if v_amount>0 then
      perform public.post_club_ledger(v_offer.buyer_club_id,'transfer-offer:'||v_offer.id::text||':buyer','loan_fee',-v_amount,'هزینه قرض بازیکن');
      perform public.post_club_ledger(v_offer.seller_club_id,'transfer-offer:'||v_offer.id::text||':seller','loan_income',v_amount,'درآمد قرض بازیکن');
    end if;
    delete from public.club_squad_slots where player_id=v_offer.player_id;
    update public.players set club_id=v_offer.buyer_club_id,acquisition_source='transfer',
      contract_until=(current_date+v_offer.loan_days) where id=v_offer.player_id;
    insert into public.player_loans(player_id,lender_club_id,borrower_club_id,transfer_offer_id,loan_fee,ends_at,original_contract_until)
    values(v_offer.player_id,v_offer.seller_club_id,v_offer.buyer_club_id,v_offer.id,v_amount,
      now()+make_interval(days=>v_offer.loan_days),v_player.contract_until);
    select x from generate_series(1,11) x where not exists(select 1 from public.club_squad_slots s where s.club_id=v_offer.buyer_club_id and s.slot_no=x) order by x limit 1 into v_slot;
    if v_slot is not null then insert into public.club_squad_slots(club_id,slot_no,player_id) values(v_offer.buyer_club_id,v_slot,v_offer.player_id); end if;
  end if;
  if v_offer.offer_type<>'loan' then update public.transfer_listings set status='sold',buyer_club_id=v_offer.buyer_club_id,sold_at=now() where id=v_offer.listing_id; end if;
  update public.transfer_offers set status='completed',updated_at=now(),responded_at=now(),counter_amount=null where id=v_offer.id;
  return true;
end;
$$;
revoke all on function public.sign_free_agent(uuid,uuid) from public,anon,authenticated;
revoke all on function public.settle_transfer_offer(uuid,bigint) from public,anon,authenticated;
grant execute on function public.sign_free_agent(uuid,uuid) to service_role;
