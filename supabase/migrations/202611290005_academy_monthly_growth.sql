create or replace function public.refresh_academy_intake(p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 v_academy public.club_academies%rowtype; v_club public.clubs%rowtype; v_active integer; v_intake integer; v_i integer;
 v_potential integer; v_current integer; v_skill integer; v_training_level integer; v_scouting_level integer; v_growth integer;
 v_first text[]:=array['آراد','آریا','سام','پارسا','کیان','ماهان','رادین','طاها','یاسین','نوید','دانیال','رایان','باران','هانا','آوا','رها','سورنا','آبتین'];
 v_last text[]:=array['نوری','رستمی','نادری','فرهمند','شریفی','زمانی','بهرامی','توکلی','مهران‌پور','صالحی','حیدری','سلیمانی','قاسمی','یوسفی'];
 v_positions text[]:=array['GK','CB','LB','RB','DM','CM','AM','LW','RW','ST'];
 v_nations text[]:=array['IR','TR','BR','AR','ES','FR','DE','PT','NL','JP','KR','MA','NG','GH'];
 v_month date:=date_trunc('month',current_date)::date;
begin
 select * into v_academy from public.club_academies where club_id=p_club_id for update;
 if not found then return jsonb_build_object('enabled',false,'academyLevel',0,'capacity',0,'activeCount',0,'created',0,'growth',0); end if;
 if not v_academy.enabled then return jsonb_build_object('enabled',false,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',0,'created',0,'growth',0); end if;
 if v_academy.last_intake_month is not null and v_academy.last_intake_month>=v_month then
  select count(*) into v_active from public.academy_players where club_id=p_club_id and status='training';
  return jsonb_build_object('enabled',true,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',v_active,'created',0,'growth',0);
 end if;
 select * into v_club from public.clubs where id=p_club_id;
 select coalesce(round(avg(skill)),40)::integer into v_skill from public.club_staff
  where club_id=p_club_id and released_at is null and staff_role in ('head_coach','coach','technical');
 select coalesce(max(level),0) into v_training_level from public.club_facilities where club_id=p_club_id and facility_key='training_ground';
 select coalesce(max(level),0) into v_scouting_level from public.club_facilities where club_id=p_club_id and facility_key='scouting_network';
 v_growth:=greatest(1,v_academy.academy_level+(v_skill/50)+(v_club.level/6)+v_training_level);
 update public.academy_players set
   development=least(100,development+v_growth),
   current_rating=least(potential,current_rating+v_growth),
   transfer_value=greatest(transfer_value,(least(potential,current_rating+v_growth)^2)*30)
 where club_id=p_club_id and status='training';
 select count(*) into v_active from public.academy_players where club_id=p_club_id and status='training';
 v_intake:=1+floor(random()*3)::integer;
 v_intake:=least(v_intake,greatest(0,v_academy.capacity-v_active));
 for v_i in 1..v_intake loop
  v_potential:=least(97,greatest(42,45+v_club.level*2+v_academy.academy_level*3+(v_club.reputation/25)::integer+(v_skill/12)+(v_scouting_level*2)+floor(random()*12)::integer));
  v_current:=greatest(25,v_potential-(8+floor(random()*11)::integer));
  insert into public.academy_players(club_id,full_name,birth_date,nationality_code,position,potential,current_rating,development,status,transfer_value)
  values(p_club_id,v_first[1+floor(random()*array_length(v_first,1))::integer]||' '||v_last[1+floor(random()*array_length(v_last,1))::integer],
   current_date-make_interval(years=>15+floor(random()*3)::integer)::interval,v_nations[1+floor(random()*array_length(v_nations,1))::integer],
   v_positions[1+floor(random()*array_length(v_positions,1))::integer],v_potential,v_current,0,'training',v_potential*v_potential*30);
 end loop;
 update public.club_academies set last_intake_month=v_month,updated_at=now() where club_id=p_club_id;
 select count(*) into v_active from public.academy_players where club_id=p_club_id and status='training';
 return jsonb_build_object('enabled',true,'academyLevel',v_academy.academy_level,'capacity',v_academy.capacity,'activeCount',v_active,'created',v_intake,'growth',v_growth);
end; $$;
revoke all on function public.refresh_academy_intake(uuid) from public,anon,authenticated;
grant execute on function public.refresh_academy_intake(uuid) to service_role;