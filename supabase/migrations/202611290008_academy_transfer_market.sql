-- Academy prospect market: secure sale and loan lifecycle with atomic ledger settlement.
create table if not exists public.academy_transfer_listings (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references public.academy_players(id) on delete cascade,
  seller_club_id uuid not null references public.clubs(id) on delete cascade,
  offer_type text not null check (offer_type in ('sale','loan')),
  asking_price bigint not null check (asking_price > 0),
  loan_days integer,
  status text not null default 'listed' check (status in ('listed','completed','withdrawn','expired')),
  buyer_club_id uuid references public.clubs(id) on delete set null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint academy_loan_days_check check (
    (offer_type='sale' and loan_days is null) or
    (offer_type='loan' and loan_days in (7,14,30))
  )
);
create unique index if not exists academy_one_active_offer_per_prospect
  on public.academy_transfer_listings(prospect_id) where status='listed';
create index if not exists academy_market_active_idx
  on public.academy_transfer_listings(offer_type,created_at desc) where status='listed';

create table if not exists public.academy_player_loans (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references public.academy_players(id) on delete cascade,
  listing_id uuid not null unique references public.academy_transfer_listings(id),
  lender_club_id uuid not null references public.clubs(id),
  borrower_club_id uuid not null references public.clubs(id),
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  returned_at timestamptz,
  status text not null default 'active' check (status in ('active','returned')),
  check (lender_club_id <> borrower_club_id)
);
create index if not exists academy_loans_due_idx
  on public.academy_player_loans(ends_at) where status='active';

alter table public.academy_transfer_listings enable row level security;
alter table public.academy_player_loans enable row level security;
revoke all on public.academy_transfer_listings, public.academy_player_loans from public, anon, authenticated;

create or replace function public.create_academy_offer(
  p_club_id uuid, p_prospect_id uuid, p_offer_type text, p_asking_price bigint, p_loan_days integer default null
) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_prospect public.academy_players%rowtype; v_id uuid;
begin
  if p_offer_type not in ('sale','loan') or p_asking_price is null or p_asking_price<1 or p_asking_price>1000000000000 then
    raise exception 'academy_offer_input_invalid' using errcode='22023';
  end if;
  if (p_offer_type='sale' and p_loan_days is not null) or (p_offer_type='loan' and p_loan_days not in (7,14,30)) then
    raise exception 'academy_loan_duration_invalid' using errcode='22023';
  end if;
  select * into v_prospect from public.academy_players where id=p_prospect_id and club_id=p_club_id for update;
  if not found or v_prospect.status<>'training' then raise exception 'academy_prospect_unavailable' using errcode='22023'; end if;
  if not exists(select 1 from public.club_academies where club_id=p_club_id and enabled) then
    raise exception 'academy_not_enabled' using errcode='22023';
  end if;
  insert into public.academy_transfer_listings(prospect_id,seller_club_id,offer_type,asking_price,loan_days)
  values(p_prospect_id,p_club_id,p_offer_type,p_asking_price,p_loan_days) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'academy_offer_already_listed' using errcode='23505';
end;
$$;

create or replace function public.buy_academy_prospect(p_buyer_club_id uuid,p_listing_id uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_offer public.academy_transfer_listings%rowtype; v_prospect public.academy_players%rowtype;
begin
  select * into v_offer from public.academy_transfer_listings where id=p_listing_id for update;
  if not found then raise exception 'academy_offer_not_found' using errcode='P0002'; end if;
  if v_offer.status='completed' and v_offer.buyer_club_id=p_buyer_club_id then return true; end if;
  if v_offer.status<>'listed' or v_offer.offer_type<>'sale' then raise exception 'academy_offer_unavailable' using errcode='22023'; end if;
  if v_offer.seller_club_id=p_buyer_club_id then raise exception 'academy_self_transfer' using errcode='22023'; end if;
  select * into v_prospect from public.academy_players where id=v_offer.prospect_id for update;
  if not found or v_prospect.club_id<>v_offer.seller_club_id or v_prospect.status<>'training' then
    raise exception 'academy_prospect_state_invalid' using errcode='22023';
  end if;
  perform public.post_club_ledger(p_buyer_club_id,'academy-sale-buy:'||v_offer.id::text,'academy_prospect_purchase',-v_offer.asking_price,'خرید استعداد از بازار آکادمی');
  perform public.post_club_ledger(v_offer.seller_club_id,'academy-sale-sell:'||v_offer.id::text,'academy_prospect_sale',v_offer.asking_price,'فروش استعداد آکادمی');
  update public.academy_players set club_id=p_buyer_club_id,status='training',target_club_id=null,loan_until=null where id=v_prospect.id;
  update public.academy_transfer_listings set status='completed',buyer_club_id=p_buyer_club_id,completed_at=now() where id=v_offer.id;
  return true;
end;
$$;

create or replace function public.accept_academy_loan(p_borrower_club_id uuid,p_listing_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_offer public.academy_transfer_listings%rowtype; v_prospect public.academy_players%rowtype; v_loan_id uuid;
begin
  select * into v_offer from public.academy_transfer_listings where id=p_listing_id for update;
  if not found then raise exception 'academy_offer_not_found' using errcode='P0002'; end if;
  if v_offer.status<>'listed' or v_offer.offer_type<>'loan' then raise exception 'academy_offer_unavailable' using errcode='22023'; end if;
  if v_offer.seller_club_id=p_borrower_club_id then raise exception 'academy_self_transfer' using errcode='22023'; end if;
  select * into v_prospect from public.academy_players where id=v_offer.prospect_id for update;
  if not found or v_prospect.club_id<>v_offer.seller_club_id or v_prospect.status<>'training' then
    raise exception 'academy_prospect_state_invalid' using errcode='22023';
  end if;
  perform public.post_club_ledger(p_borrower_club_id,'academy-loan-pay:'||v_offer.id::text,'academy_loan_fee',-v_offer.asking_price,'هزینه قرض‌گرفتن استعداد');
  perform public.post_club_ledger(v_offer.seller_club_id,'academy-loan-receive:'||v_offer.id::text,'academy_loan_income',v_offer.asking_price,'درآمد قرض‌دادن استعداد');
  insert into public.academy_player_loans(prospect_id,listing_id,lender_club_id,borrower_club_id,ends_at)
    values(v_prospect.id,v_offer.id,v_offer.seller_club_id,p_borrower_club_id,now()+make_interval(days=>v_offer.loan_days))
    returning id into v_loan_id;
  update public.academy_players set status='loaned',target_club_id=p_borrower_club_id,loan_until=(current_date+v_offer.loan_days) where id=v_prospect.id;
  update public.academy_transfer_listings set status='completed',buyer_club_id=p_borrower_club_id,completed_at=now() where id=v_offer.id;
  return v_loan_id;
end;
$$;

create or replace function public.return_academy_loan(p_loan_id uuid,p_requesting_club_id uuid default null)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_loan public.academy_player_loans%rowtype; v_prospect public.academy_players%rowtype;
begin
  select * into v_loan from public.academy_player_loans where id=p_loan_id for update;
  if not found then raise exception 'academy_loan_not_found' using errcode='P0002'; end if;
  if v_loan.status='returned' then return true; end if;
  if p_requesting_club_id is not null and p_requesting_club_id not in (v_loan.lender_club_id,v_loan.borrower_club_id) then
    raise exception 'academy_loan_not_owned' using errcode='22023';
  end if;
  if p_requesting_club_id=v_loan.lender_club_id and v_loan.ends_at>now() then
    raise exception 'academy_loan_not_due' using errcode='22023';
  end if;
  select * into v_prospect from public.academy_players where id=v_loan.prospect_id for update;
  if found and v_prospect.status='loaned' and v_prospect.target_club_id=v_loan.borrower_club_id then
    update public.academy_players set club_id=v_loan.lender_club_id,status='training',target_club_id=null,loan_until=null where id=v_loan.prospect_id;
  end if;
  update public.academy_player_loans set status='returned',returned_at=now() where id=p_loan_id;
  return true;
end;
$$;

create or replace function public.return_due_academy_loans()
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare v_loan record; v_count integer:=0;
begin
  for v_loan in select id from public.academy_player_loans where status='active' and ends_at<=now() order by ends_at for update skip locked loop
    perform public.return_academy_loan(v_loan.id,null);
    v_count:=v_count+1;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.create_academy_offer(uuid,uuid,text,bigint,integer) from public,anon,authenticated;
revoke all on function public.buy_academy_prospect(uuid,uuid) from public,anon,authenticated;
revoke all on function public.accept_academy_loan(uuid,uuid) from public,anon,authenticated;
revoke all on function public.return_academy_loan(uuid,uuid) from public,anon,authenticated;
revoke all on function public.return_due_academy_loans() from public,anon,authenticated;
grant execute on function public.create_academy_offer(uuid,uuid,text,bigint,integer) to service_role;
grant execute on function public.buy_academy_prospect(uuid,uuid) to service_role;
grant execute on function public.accept_academy_loan(uuid,uuid) to service_role;
grant execute on function public.return_academy_loan(uuid,uuid) to service_role;
grant execute on function public.return_due_academy_loans() to service_role;
