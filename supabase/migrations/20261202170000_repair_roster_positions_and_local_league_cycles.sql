-- Repair first-team position balance and make cancelled local leagues reusable.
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
    returning id,overall,position
  ), ranked as (
    select id,position,row_number() over(partition by position order by overall desc,id) as role_rank
    from generated
  ), primary_eleven as (
    select id,position,role_rank
    from ranked
    where (position='CB' and role_rank<=2) or (position<>'CB' and role_rank=1)
  ), ordered_eleven as (
    select id,row_number() over(order by
      case position when 'GK' then 1 when 'CB' then 2 when 'LB' then 3 when 'RB' then 4
        when 'DM' then 5 when 'CM' then 6 when 'AM' then 7 when 'LW' then 8
        when 'RW' then 9 when 'ST' then 10 else 11 end,
      role_rank,id
    )::smallint as slot_no
    from primary_eleven
  )
  insert into public.club_squad_slots(club_id,slot_no,player_id)
  select v_club_id,slot_no,id from ordered_eleven order by slot_no;

  perform public.generate_club_free_agents(v_club_id);
  perform public.generate_club_staff_market(v_club_id);
  return v_club_id;
end;
$$;
revoke all on function public.create_club_for_user(uuid,text,text,text,char(2),text) from public,anon,authenticated;
grant execute on function public.create_club_for_user(uuid,text,text,text,char(2),text) to service_role;

-- Repair untouched generated squads without changing clubs that have already
-- customized their starting eleven through transfers or manual lineup changes.
do $$
declare
  v_club_id uuid;
begin
  for v_club_id in
    select s.club_id
    from public.club_squad_slots s
    join public.players p on p.id=s.player_id
    group by s.club_id
    having count(*)=11
      and bool_and(p.acquisition_source='club_generation' and p.generated_for_club_id=s.club_id)
  loop
    delete from public.club_squad_slots where club_id=v_club_id;
    with ranked as (
      select p.id,p.position,p.overall,
        row_number() over(partition by p.position order by p.overall desc,p.id) as role_rank
      from public.players p
      where p.club_id=v_club_id and p.acquisition_source='club_generation'
        and p.generated_for_club_id=v_club_id
    ), primary_eleven as (
      select id,position,role_rank from ranked
      where (position='CB' and role_rank<=2) or (position<>'CB' and role_rank=1)
    ), ordered_eleven as (
      select id,row_number() over(order by
        case position when 'GK' then 1 when 'CB' then 2 when 'LB' then 3 when 'RB' then 4
          when 'DM' then 5 when 'CM' then 6 when 'AM' then 7 when 'LW' then 8
          when 'RW' then 9 when 'ST' then 10 else 11 end,
        role_rank,id
      )::smallint as slot_no
      from primary_eleven
    )
    insert into public.club_squad_slots(club_id,slot_no,player_id)
    select v_club_id,slot_no,id from ordered_eleven order by slot_no;
  end loop;
end;
$$;

create or replace function public.activate_group_local_league(
  p_chat_id bigint,p_actor_user_id uuid,p_format text default 'round_robin'
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_league public.group_local_leagues%rowtype;
begin
  if coalesce(p_format,'') not in ('round_robin','knockout') then
    raise exception 'local_league_format_invalid' using errcode='22023';
  end if;
  select * into v_league from public.group_local_leagues
    where telegram_chat_id=p_chat_id for update;
  if found and v_league.status='running' then
    raise exception 'local_league_already_started' using errcode='23505';
  end if;

  insert into public.group_local_leagues(
    telegram_chat_id,enabled,activated_by_user_id,activated_at,competition_id,format,status,
    registration_deadline_at,started_at,cancelled_at
  ) values (
    p_chat_id,true,p_actor_user_id,now(),null,p_format,'registration',now()+interval '24 hours',null,null
  )
  on conflict(telegram_chat_id) do update set
    enabled=true,
    activated_by_user_id=excluded.activated_by_user_id,
    activated_at=now(),
    competition_id=null,
    format=excluded.format,
    status='registration',
    registration_deadline_at=now()+interval '24 hours',
    started_at=null,
    cancelled_at=null;

  -- Keep historical competitions and matches intact; only clear current registrations.
  delete from public.group_local_league_entries where telegram_chat_id=p_chat_id;

  return jsonb_build_object(
    'enabled',true,'format',p_format,'status','registration',
    'registrationDeadlineAt',now()+interval '24 hours','minimumTeams',4
  );
end;
$$;
revoke all on function public.activate_group_local_league(bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.activate_group_local_league(bigint,uuid,text) to service_role;
