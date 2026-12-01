-- Persist a deterministic, reusable event timeline for every completed league fixture.
-- The score remains owned by resolve_match; this trigger only builds the presentation timeline.
create or replace function public.attach_match_simulation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_home_name text;
  v_away_name text;
  v_events jsonb := '[]'::jsonb;
  v_sorted jsonb;
  v_minute integer;
  v_seed bigint;
  v_side integer;
  v_goal integer;
  v_goals integer;
  v_club_id uuid;
  v_club_name text;
  v_player_id uuid;
  v_player_name text;
  v_event_type text;
  v_event_title text;
begin
  if new.status <> 'completed' or coalesce(new.match_data, '{}'::jsonb) ? 'simulation' then
    return new;
  end if;

  select name into v_home_name from public.clubs where id = new.home_club_id;
  select name into v_away_name from public.clubs where id = new.away_club_id;

  v_events := v_events || jsonb_build_array(jsonb_build_object(
    'id','kickoff','minute',1,'type','kickoff','title','سوت آغاز',
    'description','مسابقه آغاز شد. دو تیم برای کسب نتیجه وارد زمین شدند.'
  ));

  -- Generated match phases are deterministic from the immutable match id.
  -- They form a reproducible simulation, not a claim of live event tracking.
  foreach v_minute in array array[11,23,36,54,66,78,85] loop
    v_seed := (('x'||substr(md5(new.id::text||':phase:'||v_minute),1,7))::bit(32)::bigint);
    v_side := case when v_seed % 2 = 0 then 1 else 2 end;
    v_club_id := case when v_side=1 then new.home_club_id else new.away_club_id end;
    v_club_name := case when v_side=1 then coalesce(v_home_name,'میزبان') else coalesce(v_away_name,'میهمان') end;
    v_event_type := case when v_seed % 5 = 0 then 'shot' when v_seed % 3 = 0 then 'save' else 'attack' end;
    v_event_title := case v_event_type when 'shot' then 'شوت به سمت دروازه' when 'save' then 'موقعیت و واکنش دروازه‌بان' else 'حمله خطرناک' end;
    v_events := v_events || jsonb_build_array(jsonb_build_object(
      'id','phase-'||v_minute,'minute',v_minute,'type',v_event_type,
      'teamId',v_club_id,'teamName',v_club_name,'title',v_event_title,
      'description',case v_event_type
        when 'shot' then 'بازیکنان '||v_club_name||' با یک شوت دروازه حریف را تهدید کردند.'
        when 'save' then 'دروازه‌بان در برابر حمله '||v_club_name||' واکنش نشان داد.'
        else 'تیم '||v_club_name||' با حرکت ترکیبی به یک‌سوم دفاعی حریف رسید.'
      end
    ));
  end loop;

  -- Goal events exactly match the authoritative score. Scorers are selected
  -- deterministically from each club's eligible squad, so replay is stable.
  for v_side in 1..2 loop
    v_club_id := case when v_side=1 then new.home_club_id else new.away_club_id end;
    v_club_name := case when v_side=1 then coalesce(v_home_name,'میزبان') else coalesce(v_away_name,'میهمان') end;
    v_goals := case when v_side=1 then coalesce(new.home_score,0) else coalesce(new.away_score,0) end;
    for v_goal in 1..v_goals loop
      v_seed := (('x'||substr(md5(new.id::text||':goal:'||v_side||':'||v_goal),1,7))::bit(32)::bigint);
      v_minute := 7 + (v_seed % 82)::integer;
      select p.id,p.full_name into v_player_id,v_player_name
      from public.players p
      where p.club_id=v_club_id
        and (not exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id)
          or exists(select 1 from public.club_squad_slots s where s.club_id=v_club_id and s.player_id=p.id))
      order by md5(p.id::text||new.id::text||v_goal::text),p.overall desc
      limit 1;
      v_events := v_events || jsonb_build_array(jsonb_build_object(
        'id','goal-'||v_side||'-'||v_goal,'minute',v_minute,'type','goal',
        'teamId',v_club_id,'teamName',v_club_name,'playerId',v_player_id,
        'playerName',v_player_name,'title','گــــــــل!',
        'description',case when v_player_name is null
          then 'توپ وارد دروازه شد؛ گل برای '||v_club_name
          else v_player_name||' برای '||v_club_name||' گلزنی کرد.''
        end
      ));
    end loop;
  end loop;

  v_events := v_events || jsonb_build_array(
    jsonb_build_object('id','halftime','minute',45,'type','halftime','title','پایان نیمه اول','description','بازیکنان برای استراحت و دریافت دستورات فنی به رختکن رفتند.'),
    jsonb_build_object('id','fulltime','minute',90,'type','fulltime','title','سوت پایان','description','مسابقه به پایان رسید؛ نتیجه ثبت‌شده در جدول رقابت اعمال شده است.')
  );

  select coalesce(jsonb_agg(value order by (value->>'minute')::integer,
    case value->>'type' when 'kickoff' then 0 when 'halftime' then 1 when 'goal' then 2 when 'fulltime' then 9 else 3 end,
    value->>'id'),'[]'::jsonb)
  into v_sorted
  from jsonb_array_elements(v_events) as events(value);

  update public.matches
  set match_data=coalesce(match_data,'{}'::jsonb)||jsonb_build_object(
    'simulation',jsonb_build_object(
      'engine','yazdah-match-sim-v1',
      'mode','deterministic-replay',
      'generatedAt',now(),
      'homeName',coalesce(v_home_name,'میزبان'),
      'awayName',coalesce(v_away_name,'میهمان'),
      'homeScore',coalesce(new.home_score,0),
      'awayScore',coalesce(new.away_score,0),
      'events',v_sorted
    )
  )
  where id=new.id;

  return new;
end;
$$;

drop trigger if exists matches_attach_match_simulation on public.matches;
drop trigger if exists zz_matches_attach_match_simulation on public.matches;
create trigger zz_matches_attach_match_simulation
after update of status on public.matches
for each row execute function public.attach_match_simulation();

revoke all on function public.attach_match_simulation() from public,anon,authenticated;

-- Backfill completed fixtures that were resolved before this engine was installed.
update public.matches
set status='completed'
where status='completed'
  and not (coalesce(match_data,'{}'::jsonb) ? 'simulation');
