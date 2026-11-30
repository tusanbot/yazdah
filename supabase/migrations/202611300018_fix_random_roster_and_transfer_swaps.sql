-- Correct randomized roster insertion and make swaps/loan returns preserve squad slots and contracts.
alter table public.player_loans add column if not exists original_contract_until date;

create or replace function public.create_club_for_user(
  p_user_id uuid,p_name text,p_slug text,p_logo_url text default null,
  p_country_code char(2) default null,p_city text default null
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_club_id uuid;
  v_first text[]:=array['آرمان','سامان','پارسا','امیرحسین','کیان','مهران','بردیا','یاسین','نوید','ماهان','آریا','اشکان','شایان','دانیال','سامیار','پویان','رادین','امید','سینا','طاها','مبین','متین','سروش','نیما','فرزاد','عرفان','پرهام','مهدیار','آرش','محمد'];
  v_last text[]:=array['نادری','رستمی','زمانی','شریفی','فرهمند','توکلی','کریمی','بهرامی','سلیمانی','اکبری','محمدی','حیدری','قاسمی','صادقی','جعفری','موسوی','نیک‌پی','رحیمی','کاظمی','مرادی','حسینی','عباسی','زارع','مقدم','یوسفی','حکیمی','صفری','اسدی','مقصودی','میرزایی'];
begin
  if p_user_id is null or not exists(select 1 from public.game_users where id=p_user_id) then
    raise exception 'user_required' using errcode='22023';
  end if;
  if exists(select 1 from public.club_memberships where user_id=p_user_id and role='owner') then
    raise exception 'user_already_owns_club' using errcode='23505';
  end if;
  insert into public.clubs(name,slug,logo_url,country_code,city,created_by)
  values(trim(p_name),lower(trim(p_slug)),p_logo_url,p_country_code,p_city,p_user_id)
  returning id into v_club_id;
  insert into public.club_memberships(club_id,user_id,role) values(v_club_id,p_user_id,'owner');
  insert into public.club_economy(club_id,balance) values(v_club_id,100000);
  insert into public.club_tactics(club_id) values(v_club_id);

  with roster(slot_no,position,tier,age_years) as (
    values
      (1,'GK','prospect',25),(2,'CB','base',25),(3,'CB','prospect',22),(4,'LB','base',24),(5,'RB','prospect',23),
      (6,'DM','base',26),(7,'CM','prospect',21),(8,'AM','elite',22),(9,'LW','prospect',20),(10,'RW','base',21),
      (11,'ST','elite',24),(12,'GK','base',20),(13,'CB','base',19),(14,'LB','prospect',21),(15,'RB','base',20),
      (16,'CM','base',19),(17,'LW','prospect',18),(18,'ST','prospect',20)
  ), generated as (
    insert into public.players(
      club_id,full_name,birth_date,nationality_code,position,overall,potential,fitness,morale,
      contract_until,weekly_wage,player_class,ordinary_tier,release_clause,acquisition_source,
      generated_for_club_id,contract_type,per_match_wage
    )
    select v_club_id,
      v_first[1+floor(random()*array_length(v_first,1))::int]||' '||v_last[1+floor(random()*array_length(v_last,1))::int],
      (current_date-make_interval(years=>r.age_years))::date,coalesce(p_country_code,'IR'),r.position,
      stats.overall,least(100,stats.overall+8+floor(random()*14)::int),100,70+floor(random()*26)::int,
      (current_date+interval '3 years')::date,greatest(100,stats.overall*24),
      'ordinary',r.tier,0,'club_generation',v_club_id,'club',0
    from roster r
    cross join lateral (
      select case r.tier when 'elite' then 66+floor(random()*9)::int
        when 'prospect' then 55+floor(random()*11)::int else 45+floor(random()*12)::int end as overall
    ) stats
    order by r.slot_no
    returning id,overall
  )
  insert into public.club_squad_slots(club_id,slot_no,player_id)
  select v_club_id,row_number() over(order by overall desc,id)::smallint,id
  from generated order by overall desc,id limit 11;

  perform public.generate_club_free_agents(v_club_id);
  perform public.generate_club_staff_market(v_club_id);
  return v_club_id;
end;
$$;
revoke all on function public.create_club_for_user(uuid,text,text,text,char(2),text) from public,anon,authenticated;
grant execute on function public.create_club_for_user(uuid,text,text,text,char(2),text) to service_role;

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

create or replace function public.process_player_loan_expiry()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare v_loan record; v_slot smallint; v_count integer:=0;
begin
  for v_loan in select * from public.player_loans where status='active' and ends_at<=now() for update skip locked loop
    delete from public.club_squad_slots where club_id=v_loan.borrower_club_id and player_id=v_loan.player_id;
    update public.players set club_id=v_loan.lender_club_id,contract_until=v_loan.original_contract_until where id=v_loan.player_id;
    select x from generate_series(1,11) x where not exists(select 1 from public.club_squad_slots s where s.club_id=v_loan.lender_club_id and s.slot_no=x) order by x limit 1 into v_slot;
    if v_slot is not null then insert into public.club_squad_slots(club_id,slot_no,player_id) values(v_loan.lender_club_id,v_slot,v_loan.player_id) on conflict do nothing; end if;
    update public.player_loans set status='returned',returned_at=now() where id=v_loan.id;
    v_count:=v_count+1;
  end loop;
  return v_count;
end;
$$;
