-- Ensure the initial free-agent market is populated for every position and grant the API read access to market tables.
create or replace function public.generate_club_free_agents(p_club_id uuid)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_first text[]:=array['آراد','آرمان','امیر','امیرعلی','پارسا','پویا','بردیا','بهنام','سامان','سینا','شایان','کیان','ماهان','مهراد','محمد','نوید','یاسین','یوسف','رادین','اشکان','دانیال','سامیار','عرفان','طاها','فرزاد','نیما','پرهام','مبین','متین','سروش'];
  v_last text[]:=array['نادری','رستمی','زمانی','شریفی','فرهمند','توکلی','کریمی','بهرامی','سلیمانی','اکبری','محمدی','حیدری','قاسمی','صادقی','جعفری','موسوی','نیک‌پی','رحیمی','کاظمی','مرادی','حسینی','عباسی','زارع','مقدم','یوسفی','حکیمی','جعفری‌نیا','پورمحمدی','صفری','اسدی'];
  v_pos text[]:=array['GK','CB','LB','RB','DM','CM','AM','LW','RW','ST'];
  v_tier text;
  v_overall integer;
  v_name text;
  i integer;
  v_added integer:=0;
begin
  if p_club_id is null or not exists(select 1 from public.clubs where id=p_club_id) then return 0; end if;
  for i in 1..10 loop
    if exists(select 1 from public.players where generated_for_club_id=p_club_id and club_id is null and acquisition_source='free_pool' and position=v_pos[i]) then
      continue;
    end if;
    v_tier:=case when i in (1,10) then 'prospect' when i in (2,6,8) then 'elite' else 'base' end;
    v_overall:=case v_tier when 'elite' then 65+floor(random()*13)::int when 'prospect' then 55+floor(random()*12)::int else 43+floor(random()*13)::int end;
    v_name:=v_first[1+floor(random()*array_length(v_first,1))::int]||' '||v_last[1+floor(random()*array_length(v_last,1))::int];
    insert into public.players(
      club_id,full_name,birth_date,nationality_code,position,overall,potential,fitness,morale,
      contract_until,weekly_wage,player_class,ordinary_tier,release_clause,acquisition_source,
      generated_for_club_id,contract_type,per_match_wage
    ) values (
      null,v_name,(current_date-make_interval(years=>18+floor(random()*16)::int))::date,'IR',
      v_pos[i],v_overall,least(100,v_overall+8+floor(random()*15)::int),85+floor(random()*16)::int,
      60+floor(random()*36)::int,null,0,'ordinary',v_tier,0,'free_pool',p_club_id,'appearance',
      case v_tier when 'elite' then 900+floor(random()*1200)::int when 'prospect' then 400+floor(random()*550)::int else 120+floor(random()*300)::int end
    );
    v_added:=v_added+1;
  end loop;
  return v_added;
end;
$$;
grant select on public.staff_market_listings,public.transfer_offers,public.player_loans,public.player_match_wage_charges to service_role;
