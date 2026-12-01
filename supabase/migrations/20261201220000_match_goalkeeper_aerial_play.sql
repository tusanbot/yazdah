-- Tag aerial finishes and defensive clearances so the replay renderer can animate both sides of the duel distinctly.
-- Generate deterministic flank crosses and aerial finishing attempts in match replays.
-- Scores remain authoritative; this only enriches the persisted event timeline.
-- Score-constrained event choreography v2: distribute goals across the match and assign distinct attacking roles.
create or replace function public.attach_match_simulation()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_home_name text; v_away_name text; v_events jsonb := '[]'::jsonb; v_sorted jsonb;
  v_minute integer; v_seed bigint; v_side integer; v_attempt integer; v_attempts integer;
  v_goals integer; v_club_id uuid; v_club_name text;
  v_attacker_id uuid; v_attacker_name text; v_keeper_id uuid; v_keeper_name text;
  v_passer_id uuid; v_passer_name text; v_receiver_id uuid; v_receiver_name text;
  v_shooter_id uuid; v_shooter_name text;
  v_home_lineup jsonb := '[]'::jsonb; v_away_lineup jsonb := '[]'::jsonb;
  v_home_formation text := '4-3-3'; v_away_formation text := '4-3-3';
  v_type text; v_title text; v_seq integer := 0; v_lane numeric;
  v_start_x numeric; v_pass_x numeric; v_carry_x numeric; v_shot_x numeric; v_goal_x numeric;
  v_start_y numeric; v_pass_y numeric; v_carry_y numeric; v_goal_y numeric; v_is_goal boolean;
  v_is_cross boolean; v_cross_x numeric; v_cross_y numeric; v_is_clearance boolean := false;
  v_is_keeper_claim boolean := false; v_is_keeper_punch boolean := false;
  v_second_ball_team_id uuid; v_second_ball_team_name text; v_second_ball_player_id uuid; v_second_ball_player_name text;
  v_aerial_keeper_id uuid; v_aerial_keeper_name text;
  v_defending_club_id uuid; v_defending_club_name text; v_defender_id uuid; v_defender_name text;
begin
  if new.status <> 'completed' or coalesce(new.match_data,'{}'::jsonb) ? 'simulation' then return new; end if;
  select name into v_home_name from public.clubs where id=new.home_club_id;
  select name into v_away_name from public.clubs where id=new.away_club_id;

  select coalesce(formation,'4-3-3') into v_home_formation from public.club_tactics where club_id=new.home_club_id;
  select coalesce(formation,'4-3-3') into v_away_formation from public.club_tactics where club_id=new.away_club_id;

  with selected as (
    select distinct on (p.id) p.id,p.full_name,p.position,p.overall,s.slot_no
    from public.club_squad_slots s join public.players p on p.id=s.player_id
    where s.club_id=new.home_club_id and s.slot_no between 1 and 11
    order by p.id,s.slot_no
  ), reserve as (
    select p.id,p.full_name,p.position,p.overall,
      11+row_number() over(order by case p.position when 'GK' then 0 when 'CB' then 1 when 'LB' then 2 when 'RB' then 3 when 'DM' then 4 when 'CM' then 5 when 'AM' then 6 when 'LW' then 7 when 'ST' then 8 when 'RW' then 9 else 10 end,p.overall desc,p.id) as slot_no
    from public.players p where p.club_id=new.home_club_id
      and not exists(select 1 from selected s where s.id=p.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',full_name,'position',position,'overall',overall,'slotNo',slot_no) order by slot_no),'[]'::jsonb)
  into v_home_lineup
  from (select * from selected union all select * from reserve where (select count(*) from selected)<11 order by slot_no limit 11) lineup;

  with selected as (
    select distinct on (p.id) p.id,p.full_name,p.position,p.overall,s.slot_no
    from public.club_squad_slots s join public.players p on p.id=s.player_id
    where s.club_id=new.away_club_id and s.slot_no between 1 and 11
    order by p.id,s.slot_no
  ), reserve as (
    select p.id,p.full_name,p.position,p.overall,
      11+row_number() over(order by case p.position when 'GK' then 0 when 'CB' then 1 when 'LB' then 2 when 'RB' then 3 when 'DM' then 4 when 'CM' then 5 when 'AM' then 6 when 'LW' then 7 when 'ST' then 8 when 'RW' then 9 else 10 end,p.overall desc,p.id) as slot_no
    from public.players p where p.club_id=new.away_club_id
      and not exists(select 1 from selected s where s.id=p.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',full_name,'position',position,'overall',overall,'slotNo',slot_no) order by slot_no),'[]'::jsonb)
  into v_away_lineup
  from (select * from selected union all select * from reserve where (select count(*) from selected)<11 order by slot_no limit 11) lineup;

  v_seq:=v_seq+1;
  v_events:=v_events||jsonb_build_array(jsonb_build_object(
    'id','kickoff','sequence',v_seq,'minute',1,'type','kickoff','title','سوت آغاز',
    'description','مسابقه آغاز شد.','x',0.5,'y',0.5
  ));

  for v_side in 1..2 loop
    v_club_id:=case when v_side=1 then new.home_club_id else new.away_club_id end;
    v_club_name:=case when v_side=1 then coalesce(v_home_name,'میزبان') else coalesce(v_away_name,'میهمان') end;
    v_defending_club_id:=case when v_side=1 then new.away_club_id else new.home_club_id end;
    v_defending_club_name:=case when v_side=1 then coalesce(v_away_name,'میهمان') else coalesce(v_home_name,'میزبان') end;
    v_goals:=case when v_side=1 then coalesce(new.home_score,0) else coalesce(new.away_score,0) end;
    v_attempts:=greatest(3,v_goals+2);
    if v_side=1 then
      v_start_x:=0.16; v_pass_x:=0.43; v_carry_x:=0.68; v_shot_x:=0.88; v_goal_x:=0.985;
    else
      v_start_x:=0.84; v_pass_x:=0.57; v_carry_x:=0.32; v_shot_x:=0.12; v_goal_x:=0.015;
    end if;

    for v_attempt in 1..v_attempts loop
      v_attacker_id:=null; v_attacker_name:=null; v_keeper_id:=null; v_keeper_name:=null;
      v_passer_id:=null; v_passer_name:=null; v_receiver_id:=null; v_receiver_name:=null;
      v_shooter_id:=null; v_shooter_name:=null;
      v_seed:=(('x'||substr(md5(new.id::text||':attack:'||v_side||':'||v_attempt),1,7))::bit(32)::bigint);
      v_lane:=0.28+((v_seed%45)::numeric/100.0);
      v_start_y:=v_lane;
      v_pass_y:=greatest(0.12,least(0.88,v_lane+(((v_seed/7)%17)::numeric-8)/100.0));
      v_carry_y:=greatest(0.12,least(0.88,v_lane+(((v_seed/13)%13)::numeric-6)/100.0));
      v_goal_y:=0.42+((v_seed%17)::numeric/100.0);
      v_is_cross:=mod(v_seed,4)=0;
      v_cross_x:=case when v_side=1 then 0.76 else 0.24 end;
      v_cross_y:=case when mod(v_seed/4,2)=0 then 0.16 else 0.84 end;
      v_minute:=3+floor(((v_attempt-1)*78.0)/greatest(1,v_attempts-1))::integer+(v_side-1);

      select p.id,p.full_name into v_attacker_id,v_attacker_name
      from public.players p
      where p.club_id=v_club_id and p.position<>'GK'
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||v_side::text||v_attempt::text) limit 1;
      if v_attacker_id is null then
        select p.id,p.full_name into v_attacker_id,v_attacker_name from public.players p
        where p.club_id=v_club_id order by md5(p.id::text||new.id::text||v_side::text||v_attempt::text) limit 1;
      end if;
      select p.id,p.full_name into v_passer_id,v_passer_name from public.players p
      where p.club_id=v_club_id and p.position<>'GK'
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||'passer:'||v_side::text||':'||v_attempt::text) limit 1;
      select p.id,p.full_name into v_receiver_id,v_receiver_name from public.players p
      where p.club_id=v_club_id and p.position<>'GK' and p.id is distinct from v_passer_id
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||'receiver:'||v_side::text||':'||v_attempt::text) limit 1;
      select p.id,p.full_name into v_shooter_id,v_shooter_name from public.players p
      where p.club_id=v_club_id and p.position<>'GK' and p.id is distinct from v_passer_id and p.id is distinct from v_receiver_id
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||'shooter:'||v_side::text||':'||v_attempt::text) limit 1;
      v_passer_id:=coalesce(v_passer_id,v_attacker_id); v_passer_name:=coalesce(v_passer_name,v_attacker_name);
      v_receiver_id:=coalesce(v_receiver_id,v_attacker_id); v_receiver_name:=coalesce(v_receiver_name,v_attacker_name);
      v_shooter_id:=coalesce(v_shooter_id,v_attacker_id); v_shooter_name:=coalesce(v_shooter_name,v_attacker_name);

      select p.id,p.full_name into v_keeper_id,v_keeper_name from public.players p
      where p.club_id=v_club_id and p.position='GK'
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||'keeper:'||v_side::text) limit 1;
      select p.id,p.full_name into v_aerial_keeper_id,v_aerial_keeper_name from public.players p
      where p.club_id=v_defending_club_id and p.position='GK'
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_defending_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_defending_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||'aerial-keeper:'||v_side::text) limit 1;
      select p.id,p.full_name into v_defender_id,v_defender_name from public.players p
      where p.club_id=v_defending_club_id and p.position in ('CB','LB','RB','DM')
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_defending_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_defending_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||'aerial-defender:'||v_side::text||':'||v_attempt::text) limit 1;
      if v_defender_id is null then
        select p.id,p.full_name into v_defender_id,v_defender_name from public.players p
        where p.club_id=v_defending_club_id and p.position<>'GK'
        order by md5(p.id::text||new.id::text||'aerial-fallback:'||v_side::text||':'||v_attempt::text) limit 1;
      end if;

      v_seq:=v_seq+1;
      v_events:=v_events||jsonb_build_array(jsonb_build_object(
        'id','a'||v_side||'-'||v_attempt||'-recover','sequence',v_seq,'minute',v_minute,'type','recover',
        'teamId',v_club_id,'teamName',v_club_name,'playerId',v_passer_id,'playerName',v_passer_name,
        'title','بازپس‌گیری توپ','description',coalesce(v_passer_name,'بازیکن')||' توپ را برای '||v_club_name||' به دست آورد.',
        'x',v_start_x,'y',v_start_y
      ));
      v_seq:=v_seq+1;
      v_events:=v_events||jsonb_build_array(jsonb_build_object(
        'id','a'||v_side||'-'||v_attempt||'-pass','sequence',v_seq,'minute',v_minute+1,'type','pass',
        'teamId',v_club_id,'teamName',v_club_name,'playerId',v_passer_id,'playerName',v_passer_name,
        'title','پاس رو به جلو','description',coalesce(v_passer_name,'بازیکن')||' پاس رو به جلو ارسال کرد.',
        'x',v_pass_x,'y',v_pass_y,
        'ballPath',jsonb_build_array(jsonb_build_object('x',v_start_x,'y',v_start_y),jsonb_build_object('x',v_pass_x,'y',v_pass_y))
      ));
      v_seq:=v_seq+1;
      if v_is_cross then
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-cross','sequence',v_seq,'minute',v_minute+2,'type','cross',
          'teamId',v_club_id,'teamName',v_club_name,'playerId',v_passer_id,'playerName',v_passer_name,
          'receiverId',v_shooter_id,'receiverName',v_shooter_name,
          'title','ارسال سانتر به محوطه','description',coalesce(v_passer_name,'بازیکن')||' از جناحین توپ را به محوطه جریمه فرستاد.',
          'x',v_cross_x,'y',v_cross_y,
          'ballPath',jsonb_build_array(jsonb_build_object('x',v_pass_x,'y',v_pass_y),jsonb_build_object('x',v_cross_x,'y',v_cross_y))
        ));
      else
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-carry','sequence',v_seq,'minute',v_minute+2,'type','carry',
          'teamId',v_club_id,'teamName',v_club_name,'playerId',v_receiver_id,'playerName',v_receiver_name,
          'title','پیشروی با توپ','description',coalesce(v_receiver_name,'بازیکن')||' با توپ به محوطه نزدیک شد.',
          'x',v_carry_x,'y',v_carry_y,
          'ballPath',jsonb_build_array(jsonb_build_object('x',v_pass_x,'y',v_pass_y),jsonb_build_object('x',v_carry_x,'y',v_carry_y))
        ));
      end if;
      v_is_goal:=floor((v_attempt::numeric*v_goals)/v_attempts)
        > floor(((v_attempt-1)::numeric*v_goals)/v_attempts);
      v_is_keeper_claim:=v_is_cross and not v_is_goal and mod(v_seed,5)=0;
      v_is_keeper_punch:=v_is_cross and not v_is_goal and mod(v_seed,5)=1;
      v_is_clearance:=v_is_cross and not v_is_goal and mod(v_seed,5)=2;
      if v_is_keeper_claim then
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-keeper-claim','sequence',v_seq,'minute',v_minute+3,'type','keeper_claim',
          'teamId',v_defending_club_id,'teamName',v_defending_club_name,'playerId',v_aerial_keeper_id,'playerName',v_aerial_keeper_name,
          'keeperId',v_aerial_keeper_id,'keeperName',v_aerial_keeper_name,'title','توپ‌گیری هوایی دروازه‌بان',
          'description','دروازه‌بان '||coalesce(v_aerial_keeper_name,'حریف')||' با خروج به‌موقع سانتر را در هوا جمع کرد.',
          'x',case when v_side=1 then 0.90 else 0.10 end,'y',v_cross_y,
          'ballPath',jsonb_build_array(jsonb_build_object('x',v_cross_x,'y',v_cross_y),
            jsonb_build_object('x',case when v_side=1 then 0.90 else 0.10 end,'y',v_cross_y))
        ));
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-keeper-claim-recovery','sequence',v_seq,'minute',v_minute+4,'type','recover',
          'teamId',v_defending_club_id,'teamName',v_defending_club_name,'playerId',v_aerial_keeper_id,'playerName',v_aerial_keeper_name,
          'keeperId',v_aerial_keeper_id,'title','حفظ مالکیت دروازه‌بان',
          'description','دروازه‌بان '||coalesce(v_aerial_keeper_name,'حریف')||' پس از توپ‌گیری مالکیت توپ را حفظ کرد.',
          'x',case when v_side=1 then 0.90 else 0.10 end,'y',v_cross_y
        ));
      elsif v_is_keeper_punch then
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-keeper-punch','sequence',v_seq,'minute',v_minute+3,'type','keeper_punch',
          'teamId',v_defending_club_id,'teamName',v_defending_club_name,'playerId',v_aerial_keeper_id,'playerName',v_aerial_keeper_name,
          'keeperId',v_aerial_keeper_id,'keeperName',v_aerial_keeper_name,'title','دفع توپ با مشت',
          'description','دروازه‌بان '||coalesce(v_aerial_keeper_name,'حریف')||' برای دور کردن خطر توپ را با مشت به بیرون محوطه فرستاد.',
          'x',case when v_side=1 then 0.90 else 0.10 end,'y',v_cross_y,
          'ballPath',jsonb_build_array(jsonb_build_object('x',v_cross_x,'y',v_cross_y),
            jsonb_build_object('x',case when v_side=1 then 0.66 else 0.34 end,'y',case when v_cross_y<0.5 then 0.08 else 0.92 end))
        ));
        if mod(v_seed,2)=0 then
          v_second_ball_team_id:=v_defending_club_id; v_second_ball_team_name:=v_defending_club_name;
          v_second_ball_player_id:=v_defender_id; v_second_ball_player_name:=v_defender_name;
        else
          v_second_ball_team_id:=v_club_id; v_second_ball_team_name:=v_club_name;
          v_second_ball_player_id:=v_shooter_id; v_second_ball_player_name:=v_shooter_name;
        end if;
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-second-ball','sequence',v_seq,'minute',v_minute+4,'type','second_ball',
          'teamId',v_club_id,'teamName',v_club_name,'playerId',v_shooter_id,'playerName',v_shooter_name,
          'title','نبرد بر سر توپ دوم','description','پس از دفع دروازه‌بان، بازیکنان دو تیم برای تصاحب توپ دوم وارد نبرد شدند.',
          'x',case when v_side=1 then 0.66 else 0.34 end,'y',case when v_cross_y<0.5 then 0.08 else 0.92 end
        ));
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-second-ball-recovery','sequence',v_seq,'minute',v_minute+5,'type','recover',
          'teamId',v_second_ball_team_id,'teamName',v_second_ball_team_name,'playerId',v_second_ball_player_id,'playerName',v_second_ball_player_name,
          'title','تصاحب توپ دوم','description',coalesce(v_second_ball_player_name,'بازیکن')||' توپ دوم را برای '||v_second_ball_team_name||' تصاحب کرد.',
          'x',case when v_side=1 then 0.66 else 0.34 end,'y',case when v_cross_y<0.5 then 0.08 else 0.92 end
        ));
      elsif v_is_clearance then
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-header-clearance','sequence',v_seq,'minute',v_minute+3,'type','header_clearance',
          'teamId',v_defending_club_id,'teamName',v_defending_club_name,'playerId',v_defender_id,'playerName',v_defender_name,
          'title','دفع توپ با ضربه سر','description',coalesce(v_defender_name,'مدافع حریف')||' سانتر را با ضربه سر از محوطه دور کرد.',
          'x',v_cross_x,'y',v_cross_y,
          'ballPath',jsonb_build_array(
            jsonb_build_object('x',v_cross_x,'y',v_cross_y),
            jsonb_build_object('x',case when v_side=1 then 0.58 else 0.42 end,'y',case when v_cross_y<0.5 then 0.06 else 0.94 end))
        ));
        v_seq:=v_seq+1;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-clearance-recovery','sequence',v_seq,'minute',v_minute+4,'type','recover',
          'teamId',v_defending_club_id,'teamName',v_defending_club_name,'playerId',v_defender_id,'playerName',v_defender_name,
          'title','جمع‌آوری توپ دوم','description',coalesce(v_defender_name,'بازیکن')||' توپ دفع‌شده را برای '||v_defending_club_name||' جمع کرد.',
          'x',case when v_side=1 then 0.58 else 0.42 end,'y',case when v_cross_y<0.5 then 0.06 else 0.94 end
        ));
      else
      v_seq:=v_seq+1;
      v_events:=v_events||jsonb_build_array(jsonb_build_object(
        'id','a'||v_side||'-'||v_attempt||'-shot','sequence',v_seq,'minute',v_minute+3,'type','shot',
        'teamId',v_club_id,'teamName',v_club_name,'playerId',v_shooter_id,'playerName',v_shooter_name,
        'outcome',case when v_is_goal then 'goal' when v_attempt%2=0 then 'saved' else 'wide' end,
        'shotType',case when v_is_cross then 'header' else 'foot' end,
        'title',case when v_is_cross then 'ضربه سر پس از سانتر' else 'شوت به سمت دروازه' end,
        'description',case when v_is_cross
          then coalesce(v_shooter_name,'بازیکن')||' سانتر را با ضربه سر به سمت دروازه زد.'
          else coalesce(v_shooter_name,'بازیکن')||' اقدام به شوت کرد.' end,
        'x',v_shot_x,'y',v_goal_y,
        'ballPath',jsonb_build_array(
          jsonb_build_object('x',case when v_is_cross then v_cross_x else v_carry_x end,
            'y',case when v_is_cross then v_cross_y else v_carry_y end),
          jsonb_build_object('x',v_shot_x,'y',v_goal_y))
      ));
      v_seq:=v_seq+1;
      if v_is_goal then
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-goal','sequence',v_seq,'minute',v_minute+4,'type','goal',
          'teamId',v_club_id,'teamName',v_club_name,'playerId',v_shooter_id,'playerName',v_shooter_name,
          'keeperId',v_keeper_id,'keeperName',v_keeper_name,'shotType',case when v_is_cross then 'header' else 'foot' end,'title','گل!',
          'description',case when v_is_cross then coalesce(v_shooter_name,'بازیکن')||' با ضربه سر پس از سانتر برای '||v_club_name||' گلزنی کرد.' else coalesce(v_shooter_name,'بازیکن')||' برای '||v_club_name||' گلزنی کرد.' end,
          'x',v_goal_x,'y',v_goal_y,
          'ballPath',jsonb_build_array(jsonb_build_object('x',v_shot_x,'y',v_goal_y),jsonb_build_object('x',v_goal_x,'y',v_goal_y))
        ));
      else
        v_type:=case when v_attempt%2=0 then 'save' else 'wide' end;
        v_title:=case when v_type='save' then 'مهار دروازه‌بان' else 'شوت خارج از چارچوب' end;
        v_events:=v_events||jsonb_build_array(jsonb_build_object(
          'id','a'||v_side||'-'||v_attempt||'-'||v_type,'sequence',v_seq,'minute',v_minute+4,'type',v_type,
          'teamId',v_club_id,'teamName',v_club_name,'playerId',v_shooter_id,'playerName',v_shooter_name,
          'keeperId',v_keeper_id,'keeperName',v_keeper_name,'shotType',case when v_is_cross then 'header' else 'foot' end,'title',v_title,
          'description',case when v_type='save'
            then 'دروازه‌بان '||coalesce(v_keeper_name,'حریف')||' ضربه '||case when v_is_cross then 'سر ' else '' end||coalesce(v_shooter_name,'بازیکن')||' را مهار کرد.'
            else 'ضربه '||case when v_is_cross then 'سر ' else '' end||coalesce(v_shooter_name,'بازیکن')||' از کنار دروازه بیرون رفت.' end,
          'x',case when v_type='save' then v_goal_x else v_shot_x end,
          'y',case when v_type='save' then v_goal_y else greatest(0.04,least(0.96,v_goal_y+0.12)) end,
          'ballPath',jsonb_build_array(jsonb_build_object('x',v_shot_x,'y',v_goal_y),
            jsonb_build_object('x',case when v_type='save' then v_goal_x else v_shot_x end,
              'y',case when v_type='save' then v_goal_y else greatest(0.04,least(0.96,v_goal_y+0.12)) end))
        ));
        if v_type='save' and mod(v_seed,3)=0 then
          v_seq:=v_seq+1;
          v_events:=v_events||jsonb_build_array(jsonb_build_object(
            'id','a'||v_side||'-'||v_attempt||'-rebound','sequence',v_seq,'minute',v_minute+5,'type','rebound',
            'teamId',v_club_id,'teamName',v_club_name,'playerId',v_shooter_id,'playerName',v_shooter_name,
            'keeperId',v_aerial_keeper_id,'keeperName',v_aerial_keeper_name,'title','توپ برگشتی پس از مهار',
            'description','توپ پس از مهار دروازه‌بان برگشت و بازیکنان برای توپ سرگردان رقابت کردند.',
            'x',case when v_side=1 then 0.90 else 0.10 end,'y',v_goal_y,
            'ballPath',jsonb_build_array(jsonb_build_object('x',v_goal_x,'y',v_goal_y),
              jsonb_build_object('x',case when v_side=1 then 0.72 else 0.28 end,'y',v_goal_y))
          ));
          v_seq:=v_seq+1;
          v_events:=v_events||jsonb_build_array(jsonb_build_object(
            'id','a'||v_side||'-'||v_attempt||'-rebound-recovery','sequence',v_seq,'minute',v_minute+6,'type','recover',
            'teamId',case when mod(v_seed/3,2)=0 then v_club_id else v_defending_club_id end,
            'teamName',case when mod(v_seed/3,2)=0 then v_club_name else v_defending_club_name end,
            'playerId',case when mod(v_seed/3,2)=0 then v_shooter_id else v_defender_id end,
            'playerName',case when mod(v_seed/3,2)=0 then v_shooter_name else v_defender_name end,
            'title','جمع‌آوری توپ برگشتی',
            'description',case when mod(v_seed/3,2)=0
              then coalesce(v_shooter_name,'مهاجم')||' توپ برگشتی را برای '||v_club_name||' جمع کرد.'
              else coalesce(v_defender_name,'مدافع')||' توپ برگشتی را برای '||v_defending_club_name||' جمع کرد.' end,
            'x',case when v_side=1 then 0.72 else 0.28 end,'y',v_goal_y
          ));
        end if;
      end if;
      end if;
    end loop;
  end loop;

  v_seq:=v_seq+1;
  v_events:=v_events||jsonb_build_array(jsonb_build_object('id','halftime','sequence',v_seq,'minute',45,'type','halftime','title','پایان نیمه اول','description','پایان نیمه اول.','x',0.5,'y',0.5));
  v_seq:=v_seq+1;
  v_events:=v_events||jsonb_build_array(jsonb_build_object('id','fulltime','sequence',v_seq,'minute',90,'type','fulltime','title','سوت پایان','description','مسابقه به پایان رسید.','x',0.5,'y',0.5));

  select coalesce(jsonb_agg(value order by (value->>'minute')::integer,(value->>'sequence')::integer),'[]'::jsonb)
  into v_sorted from jsonb_array_elements(v_events) as events(value);

  update public.matches set match_data=coalesce(match_data,'{}'::jsonb)||jsonb_build_object(
    'simulation',jsonb_build_object(
      'engine','yazdah-match-sim-v2','mode','score-constrained-event-replay','generatedAt',now(),
      'homeName',coalesce(v_home_name,'میزبان'),'awayName',coalesce(v_away_name,'میهمان'),
      'homeScore',coalesce(new.home_score,0),'awayScore',coalesce(new.away_score,0),
      'lineups',jsonb_build_object('home',v_home_lineup,'away',v_away_lineup,'homeFormation',v_home_formation,'awayFormation',v_away_formation),
      'events',v_sorted
    )
  ) where id=new.id;
  return new;
end;
$$;

revoke all on function public.attach_match_simulation() from public,anon,authenticated;
