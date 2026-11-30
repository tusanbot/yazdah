-- Seed a balanced free-agent market across all ten positions and all three ordinary tiers.
select public.generate_club_free_agents(id) from public.clubs;

do $$
declare
  v_first text[]:=array['آراد','آرمان','امیر','امیرعلی','پارسا','پویا','بردیا','بهنام','سامان','سینا','شایان','کیان','ماهان','مهراد','محمد','نوید','یاسین','یوسف','رادین','اشکان','دانیال','سامیار','عرفان','طاها','فرزاد','نیما','پرهام','مبین','متین','سروش'];
  v_last text[]:=array['نادری','رستمی','زمانی','شریفی','فرهمند','توکلی','کریمی','بهرامی','سلیمانی','اکبری','محمدی','حیدری','قاسمی','صادقی','جعفری','موسوی','نیک‌پی','رحیمی','کاظمی','مرادی','حسینی','عباسی','زارع','مقدم','یوسفی','حکیمی','جعفری‌نیا','پورمحمدی','صفری','اسدی'];
  v_position text;
  v_tier text;
  v_overall integer;
begin
  for v_position in select unnest(array['GK','CB','LB','RB','DM','CM','AM','LW','RW','ST']) loop
    for v_tier in select unnest(array['base','prospect','elite']) loop
      if exists(select 1 from public.players where generated_for_club_id is null and club_id is null
        and acquisition_source='free_pool' and position=v_position and ordinary_tier=v_tier) then
        continue;
      end if;
      v_overall:=case v_tier when 'elite' then 69+floor(random()*9)::int
        when 'prospect' then 57+floor(random()*11)::int else 44+floor(random()*12)::int end;
      insert into public.players(
        club_id,full_name,birth_date,nationality_code,position,overall,potential,fitness,morale,
        contract_until,weekly_wage,player_class,ordinary_tier,release_clause,acquisition_source,
        generated_for_club_id,contract_type,per_match_wage
      ) values(
        null,
        v_first[1+floor(random()*array_length(v_first,1))::int]||' '||v_last[1+floor(random()*array_length(v_last,1))::int],
        (current_date-make_interval(years=>18+floor(random()*16)::int))::date,'IR',v_position,v_overall,
        least(100,v_overall+8+floor(random()*15)::int),85+floor(random()*16)::int,60+floor(random()*36)::int,
        null,0,'ordinary',v_tier,0,'free_pool',null,'appearance',
        case v_tier when 'elite' then 1100+floor(random()*1400)::int
          when 'prospect' then 450+floor(random()*650)::int else 150+floor(random()*350)::int end
      );
    end loop;
  end loop;
end $$;
