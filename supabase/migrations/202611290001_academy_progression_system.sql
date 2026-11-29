-- Club academy progression: paid activation, level-gated capacity and monthly youth intake.
create table if not exists public.club_academies (
  club_id uuid primary key references public.clubs(id) on delete cascade,
  enabled boolean not null default false,
  academy_level integer not null default 1 check (academy_level between 1 and 5),
  capacity integer not null default 5 check (capacity between 5 and 17),
  last_intake_month date,
  activated_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.academy_players
  add column if not exists nationality_code char(2),
  add column if not exists current_rating integer not null default 35 check (current_rating between 1 and 100),
  add column if not exists target_club_id uuid references public.clubs(id) on delete set null,
  add column if not exists loan_until date,
  add column if not exists transfer_value bigint not null default 0 check (transfer_value >= 0);

alter table public.academy_players drop constraint if exists academy_players_status_check;
alter table public.academy_players add constraint academy_players_status_check
  check (status in ('training','promoted','released','sold','loaned'));

alter table public.club_academies enable row level security;
revoke all on public.club_academies from public, anon, authenticated;

create or replace function public.activate_club_academy(p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_level integer;
  v_balance bigint;
  v_academy public.club_academies%rowtype;
  v_cost bigint := 50000;
begin
  select level into v_level from public.clubs where id=p_club_id for update;
  if not found then raise exception 'club_not_found' using errcode='P0002'; end if;
  if v_level < 3 then raise exception 'academy_club_level_required' using errcode='22023'; end if;
  select * into v_academy from public.club_academies where club_id=p_club_id for update;
  if found and v_academy.enabled then return to_jsonb(v_academy) || jsonb_build_object('alreadyEnabled',true); end if;
  select balance into v_balance from public.club_economy where club_id=p_club_id for update;
  if v_balance < v_cost then raise exception 'academy_insufficient_funds' using errcode='22023'; end if;
  update public.club_economy set balance=balance-v_cost,updated_at=now() where club_id=p_club_id;
  insert into public.ledger_transactions(club_id,idempotency_key,reason,reference_type)
    values(p_club_id,'academy:activation','academy_activation','academy')
    on conflict(club_id,idempotency_key) do nothing;
  insert into public.ledger_entries(transaction_id,amount,memo)
    select id,-v_cost,'فعال‌سازی آکادمی' from public.ledger_transactions
    where club_id=p_club_id and idempotency_key='academy:activation'
    on conflict do nothing;
  insert into public.club_academies(club_id,enabled,academy_level,capacity,activated_at)
    values(p_club_id,true,1,5,now())
    on conflict(club_id) do update set enabled=true,activated_at=coalesce(club_academies.activated_at,now()),updated_at=now();
  select * into v_academy from public.club_academies where club_id=p_club_id;
  return to_jsonb(v_academy) || jsonb_build_object('cost',v_cost,'alreadyEnabled',false);
end;
$$;

create or replace function public.upgrade_club_academy(p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_academy public.club_academies%rowtype;
  v_balance bigint;
  v_cost bigint;
  v_new_level integer;
begin
  select * into v_academy from public.club_academies where club_id=p_club_id for update;
  if not found or not v_academy.enabled then raise exception 'academy_not_enabled' using errcode='P0002'; end if;
  if v_academy.academy_level>=5 then raise exception 'academy_max_level' using errcode='22023'; end if;
  v_cost:=40000*v_academy.academy_level;
  select balance into v_balance from public.club_economy where club_id=p_club_id for update;
  if v_balance<v_cost then raise exception 'academy_insufficient_funds' using errcode='22023'; end if;
  update public.club_economy set balance=balance-v_cost,updated_at=now() where club_id=p_club_id;
  v_new_level:=v_academy.academy_level+1;
  update public.club_academies set academy_level=v_new_level,capacity=5+((v_new_level-1)*3),updated_at=now()
    where club_id=p_club_id returning * into v_academy;
  insert into public.ledger_transactions(club_id,idempotency_key,reason,reference_type)
    values(p_club_id,'academy:upgrade:'||v_new_level,'academy_upgrade','academy')
    on conflict(club_id,idempotency_key) do nothing;
  insert into public.ledger_entries(transaction_id,amount,memo)
    select id,-v_cost,'ارتقای آکادمی به سطح '||v_new_level from public.ledger_transactions
    where club_id=p_club_id and idempotency_key='academy:upgrade:'||v_new_level
    on conflict do nothing;
  return to_jsonb(v_academy)||jsonb_build_object('cost',v_cost);
end;
$$;

create or replace function public.refresh_academy_intake(p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_academy public.club_academies%rowtype;
  v_club public.clubs%rowtype;
  v_active integer;
  v_intake integer;
  v_i integer;
  v_potential integer;
  v_current integer;
  v_skill integer;
  v_first text[]:=array['آراد','آریا','سام','پارسا','کیان','ماهان','رادین','طاها','یاسین','نوید','دانیال','رایان','باران','هانا','آوا','رها','سورنا','آبتین'];
  v_last text[]:=array['نوری','رستمی','نادری','فرهمند','شریفی','زمانی','بهرامی','توکلی','مهران‌پور','صالحی','حیدری','سلیمانی','قاسمی','یوسفی'];
  v_positions text[]:=array['GK','CB','LB','RB','DM','CM','AM','LW','RW','ST'];
  v_nations text[]:=array['IR','TR','BR','AR','ES','FR','DE','PT','NL','JP','KR','MA','NG','GH'];
  v_month date:=date_trunc('month',current_date)::date;
begin
  select * into v_academy from public.club_academies where club_id=p_club_id for update;
  if not found then return jsonb_build_object('enabled',false,'academyLevel',0,'capacity',0,'activeCount',0,'created',0); end if;
  if not v_academy.enabled then return jsonb_build_object('enabled',false,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',0,'created',0); end if;
  if v_academy.last_intake_month is not null and v_academy.last_intake_month>=v_month then
    select count(*) into v_active from public.academy_players where club_id=p_club_id and status='training';
    return jsonb_build_object('enabled',true,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',v_active,'created',0);
  end if;
  select * into v_club from public.clubs where id=p_club_id;
  select count(*) into v_active from public.academy_players where club_id=p_club_id and status='training';
  select coalesce(round(avg(skill)),40)::integer into v_skill from public.club_staff
    where club_id=p_club_id and released_at is null and staff_role in ('head_coach','coach','technical');
  v_intake:=1+floor(random()*3)::integer;
  v_intake:=least(v_intake,greatest(0,v_academy.capacity-v_active));
  for v_i in 1..v_intake loop
    v_potential:=least(97,greatest(42,45+v_club.level*2+v_academy.academy_level*3+(v_club.reputation/25)::integer+(v_skill/12)+floor(random()*12)::integer));
    v_current:=greatest(25,v_potential-(8+floor(random()*11)::integer));
    insert into public.academy_players(club_id,full_name,birth_date,nationality_code,position,potential,current_rating,development,status,transfer_value)
      values(p_club_id,
        v_first[1+floor(random()*array_length(v_first,1))::integer]||' '||v_last[1+floor(random()*array_length(v_last,1))::integer],
        current_date-make_interval(years=>15+floor(random()*3)::integer)::interval,
        v_nations[1+floor(random()*array_length(v_nations,1))::integer],
        v_positions[1+floor(random()*array_length(v_positions,1))::integer],
        v_potential,v_current,0,'training',v_potential*v_potential*30);
  end loop;
  update public.club_academies set last_intake_month=v_month,updated_at=now() where club_id=p_club_id;
  select count(*) into v_active from public.academy_players where club_id=p_club_id and status='training';
  return jsonb_build_object('enabled',true,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',v_active,'created',v_intake);
end;
$$;

create or replace function public.promote_academy_player(p_club_id uuid,p_academy_player_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_prospect public.academy_players%rowtype; v_player_id uuid;
begin
  select * into v_prospect from public.academy_players
    where id=p_academy_player_id and club_id=p_club_id for update;
  if not found or v_prospect.status<>'training' then raise exception 'academy_prospect_unavailable' using errcode='22023'; end if;
  insert into public.players(club_id,full_name,birth_date,nationality_code,position,overall,potential,fitness,morale,player_class,ordinary_tier,release_clause,acquisition_source)
    values(p_club_id,v_prospect.full_name,v_prospect.birth_date,v_prospect.nationality_code,v_prospect.position,
      greatest(v_prospect.current_rating,1),greatest(v_prospect.potential,v_prospect.current_rating),100,75,'ordinary','prospect',
      greatest(v_prospect.transfer_value,1000),'club_generation')
    returning id into v_player_id;
  update public.academy_players set status='promoted' where id=p_academy_player_id;
  return v_player_id;
end;
$$;

revoke all on function public.activate_club_academy(uuid) from public,anon,authenticated;
revoke all on function public.upgrade_club_academy(uuid) from public,anon,authenticated;
revoke all on function public.refresh_academy_intake(uuid) from public,anon,authenticated;
revoke all on function public.promote_academy_player(uuid,uuid) from public,anon,authenticated;
grant execute on function public.activate_club_academy(uuid) to service_role;
grant execute on function public.upgrade_club_academy(uuid) to service_role;
grant execute on function public.refresh_academy_intake(uuid) to service_role;
grant execute on function public.promote_academy_player(uuid,uuid) to service_role;
