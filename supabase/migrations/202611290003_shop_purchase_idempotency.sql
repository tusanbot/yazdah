create table if not exists public.shop_purchases (
 id uuid primary key default gen_random_uuid(),
 club_id uuid not null references public.clubs(id) on delete cascade,
 idempotency_key text not null,
 item_key text not null references public.shop_catalog(item_key),
 category text not null check(category in ('facility','equipment')),
 result_level integer,
 result_quantity integer,
 charged_amount bigint not null check(charged_amount>0),
 purchased_at timestamptz not null default now(),
 unique(club_id,idempotency_key)
);
alter table public.shop_purchases enable row level security;
revoke all on public.shop_purchases from public,anon,authenticated;
create or replace function public.purchase_club_shop_item(p_club_id uuid,p_item_key text,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_item public.shop_catalog%rowtype; v_balance bigint; v_level integer; v_cost bigint; v_quantity integer;
 v_existing public.shop_purchases%rowtype;
begin
 if p_club_id is null or p_item_key is null or p_idempotency_key is null or char_length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'shop_input_invalid' using errcode='22023';
 end if;
 perform 1 from public.club_economy where club_id=p_club_id for update;
 if not found then raise exception 'club_economy_missing' using errcode='P0002'; end if;
 select * into v_existing from public.shop_purchases where club_id=p_club_id and idempotency_key=trim(p_idempotency_key);
 if found then
  if v_existing.item_key<>p_item_key then raise exception 'shop_idempotency_conflict' using errcode='23505'; end if;
  return jsonb_build_object('itemKey',v_existing.item_key,'category',v_existing.category,'level',v_existing.result_level,'quantity',v_existing.result_quantity,'charged',v_existing.charged_amount,'replayed',true);
 end if;
 select * into v_item from public.shop_catalog where item_key=p_item_key and active=true for share;
 if not found then raise exception 'shop_item_unavailable' using errcode='P0002'; end if;
 select balance into v_balance from public.club_economy where club_id=p_club_id;
 if v_item.category='facility' then
  select level into v_level from public.club_facilities where club_id=p_club_id and facility_key=p_item_key;
  v_level:=coalesce(v_level,0);
  if v_level>=v_item.max_level then raise exception 'shop_facility_max_level' using errcode='22023'; end if;
  v_cost:=v_item.base_price*(v_level+1);
 else v_cost:=v_item.base_price; end if;
 if v_balance<v_cost then raise exception 'shop_insufficient_funds' using errcode='22023'; end if;
 perform public.post_club_ledger(p_club_id,'shop:'||trim(p_idempotency_key),'shop_purchase',-v_cost,'خرید از فروشگاه: '||v_item.title);
 if v_item.category='facility' then
  insert into public.club_facilities(club_id,facility_key,level) values(p_club_id,p_item_key,1)
  on conflict(club_id,facility_key) do update set level=club_facilities.level+1,updated_at=now()
  returning level into v_level;
  insert into public.shop_purchases(club_id,idempotency_key,item_key,category,result_level,charged_amount)
   values(p_club_id,trim(p_idempotency_key),p_item_key,v_item.category,v_level,v_cost);
  return jsonb_build_object('itemKey',p_item_key,'category',v_item.category,'level',v_level,'quantity',null,'charged',v_cost,'replayed',false);
 end if;
 insert into public.club_inventory(club_id,item_key,quantity) values(p_club_id,p_item_key,1)
 on conflict(club_id,item_key) do update set quantity=club_inventory.quantity+1,updated_at=now()
 returning quantity into v_quantity;
 insert into public.shop_purchases(club_id,idempotency_key,item_key,category,result_quantity,charged_amount)
  values(p_club_id,trim(p_idempotency_key),p_item_key,v_item.category,v_quantity,v_cost);
 return jsonb_build_object('itemKey',p_item_key,'category',v_item.category,'level',null,'quantity',v_quantity,'charged',v_cost,'replayed',false);
end; $$;
revoke all on function public.purchase_club_shop_item(uuid,text,text) from public,anon,authenticated;
grant execute on function public.purchase_club_shop_item(uuid,text,text) to service_role;