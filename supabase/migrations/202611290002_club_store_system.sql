create table if not exists public.shop_catalog (
 item_key text primary key,
 category text not null check(category in ('facility','equipment')),
 title text not null,
 description text not null,
 base_price bigint not null check(base_price>0),
 max_level integer not null default 5 check(max_level between 1 and 20),
 active boolean not null default true,
 effect_profile jsonb not null default '{}'::jsonb
);
create table if not exists public.club_facilities (
 club_id uuid not null references public.clubs(id) on delete cascade,
 facility_key text not null references public.shop_catalog(item_key),
 level integer not null default 0 check(level between 0 and 20),
 updated_at timestamptz not null default now(),
 primary key(club_id,facility_key)
);
create table if not exists public.club_inventory (
 club_id uuid not null references public.clubs(id) on delete cascade,
 item_key text not null references public.shop_catalog(item_key),
 quantity integer not null default 0 check(quantity>=0),
 updated_at timestamptz not null default now(),
 primary key(club_id,item_key)
);
alter table public.shop_catalog enable row level security;
alter table public.club_facilities enable row level security;
alter table public.club_inventory enable row level security;
revoke all on public.shop_catalog from public,anon,authenticated;
revoke all on public.club_facilities from public,anon,authenticated;
revoke all on public.club_inventory from public,anon,authenticated;
insert into public.shop_catalog(item_key,category,title,description,base_price,max_level,effect_profile) values
 ('training_ground','facility','زمین تمرین','افزایش بازده تمرین و رشد بازیکنان',18000,5,'{"training_growth":0.04}'),
 ('medical_center','facility','مرکز پزشکی','بهبود سرعت ریکاوری و کاهش مصدومیت',22000,5,'{"recovery":0.05}'),
 ('scouting_network','facility','شبکه استعدادیابی','بهبود کیفیت استعدادهای معرفی‌شده',26000,5,'{"academy_quality":0.04}'),
 ('stadium','facility','ورزشگاه','افزایش درآمد روز مسابقه و اعتبار',30000,5,'{"match_income":0.06}'),
 ('training_equipment','equipment','تجهیزات تمرین','یک بسته تجهیزات برای تقویت تمرین',7000,1,'{"training_sessions":1}'),
 ('recovery_kit','equipment','بسته ریکاوری','یک بسته مصرفی برای بازیابی آمادگی',5000,1,'{"fitness_restore":15}'),
 ('scouting_report','equipment','گزارش استعدادیابی','گزارش یک استعداد آزاد با اطلاعات پایه',9000,1,'{"scouting_report":1}')
on conflict(item_key) do update set title=excluded.title,description=excluded.description,base_price=excluded.base_price,max_level=excluded.max_level,effect_profile=excluded.effect_profile,active=true;

create or replace function public.purchase_club_shop_item(p_club_id uuid,p_item_key text,p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_item public.shop_catalog%rowtype; v_balance bigint; v_level integer; v_cost bigint; v_quantity integer;
begin
 if p_club_id is null or p_item_key is null or p_idempotency_key is null or char_length(trim(p_idempotency_key)) not between 1 and 160 then
  raise exception 'shop_input_invalid' using errcode='22023';
 end if;
 perform 1 from public.club_economy where club_id=p_club_id for update;
 if not found then raise exception 'club_economy_missing' using errcode='P0002'; end if;
 select * into v_item from public.shop_catalog where item_key=p_item_key and active=true for share;
 if not found then raise exception 'shop_item_unavailable' using errcode='P0002'; end if;
 select balance into v_balance from public.club_economy where club_id=p_club_id;
 if v_item.category='facility' then
  select level into v_level from public.club_facilities where club_id=p_club_id and facility_key=p_item_key;
  v_level:=coalesce(v_level,0);
  if v_level>=v_item.max_level then raise exception 'shop_facility_max_level' using errcode='22023'; end if;
  v_cost:=v_item.base_price*(v_level+1);
 else
  v_cost:=v_item.base_price;
 end if;
 if v_balance<v_cost then raise exception 'shop_insufficient_funds' using errcode='22023'; end if;
 perform public.post_club_ledger(p_club_id,'shop:'||trim(p_idempotency_key),'shop_purchase',-v_cost,'خرید از فروشگاه: '||v_item.title);
 if v_item.category='facility' then
  insert into public.club_facilities(club_id,facility_key,level) values(p_club_id,p_item_key,1)
  on conflict(club_id,facility_key) do update set level=club_facilities.level+1,updated_at=now()
  returning level into v_level;
  return jsonb_build_object('itemKey',p_item_key,'category',v_item.category,'level',v_level,'quantity',null,'charged',v_cost);
 end if;
 insert into public.club_inventory(club_id,item_key,quantity) values(p_club_id,p_item_key,1)
 on conflict(club_id,item_key) do update set quantity=club_inventory.quantity+1,updated_at=now()
 returning quantity into v_quantity;
 return jsonb_build_object('itemKey',p_item_key,'category',v_item.category,'level',null,'quantity',v_quantity,'charged',v_cost);
end; $$;
revoke all on function public.purchase_club_shop_item(uuid,text,text) from public,anon,authenticated;
grant execute on function public.purchase_club_shop_item(uuid,text,text) to service_role;