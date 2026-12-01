-- Deterministic ground-duel replay events. These events are visual only and never affect match resolution or score.
create or replace function public.append_match_ground_duels()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_simulation jsonb;
  v_events jsonb := '[]'::jsonb;
  v_sorted jsonb := '[]'::jsonb;
  v_event jsonb;
  v_opponent_lineup jsonb;
  v_defender jsonb;
  v_opponent_name text;
  v_x numeric;
  v_y numeric;
begin
  if old.match_data->'simulation' is not null or new.match_data->'simulation' is null then
    return new;
  end if;
  v_simulation := new.match_data->'simulation';
  for v_event in select value from jsonb_array_elements(coalesce(v_simulation->'events', '[]'::jsonb))
  loop
    v_events := v_events || jsonb_build_array(v_event);
    if v_event->>'type' = 'carry'
       and mod(abs(hashtext(coalesce(v_event->>'id', ''))), 3) = 0
       and coalesce(v_event->>'teamName', '') <> '' then
      if v_event->>'teamName' = v_simulation->>'homeName' then
        v_opponent_lineup := v_simulation->'lineups'->'away';
        v_opponent_name := v_simulation->>'awayName';
      elsif v_event->>'teamName' = v_simulation->>'awayName' then
        v_opponent_lineup := v_simulation->'lineups'->'home';
        v_opponent_name := v_simulation->>'homeName';
      else
        v_opponent_lineup := '[]'::jsonb;
        v_opponent_name := null;
      end if;
      select value into v_defender
      from jsonb_array_elements(coalesce(v_opponent_lineup, '[]'::jsonb))
      where value->>'position' in ('CB', 'LB', 'RB', 'DM')
      order by md5(coalesce(value->>'id', '') || ':' || coalesce(v_event->>'id', '')) limit 1;
      if v_defender is null then
        select value into v_defender
        from jsonb_array_elements(coalesce(v_opponent_lineup, '[]'::jsonb))
        where value->>'position' <> 'GK'
        order by md5(coalesce(value->>'id', '') || ':' || coalesce(v_event->>'id', '')) limit 1;
      end if;
      if v_defender is not null and v_opponent_name is not null then
        v_x := greatest(0.04, least(0.96, coalesce((v_event->>'x')::numeric, 0.5)));
        v_y := greatest(0.04, least(0.96, coalesce((v_event->>'y')::numeric, 0.5)));
        v_events := v_events || jsonb_build_array(jsonb_build_object(
          'id', 'ground-duel-' || coalesce(v_event->>'id', md5(v_event::text)),
          'sequence', coalesce((v_event->>'sequence')::numeric, 0) + 0.5,
          'minute', coalesce((v_event->>'minute')::integer, 0),
          'type', 'ground_duel', 'teamName', v_opponent_name,
          'playerId', v_defender->>'id', 'playerName', v_defender->>'name',
          'opponentPlayerId', v_event->>'playerId', 'opponentPlayerName', v_event->>'playerName',
          'outcome', 'attacker_retains', 'title', 'نبرد زمینی برای تصاحب توپ',
          'description', coalesce(v_defender->>'name', 'مدافع') || ' برای گرفتن توپ تکل زد، اما ' ||
            coalesce(v_event->>'playerName', 'بازیکن حریف') || ' توپ را حفظ کرد.',
          'x', v_x, 'y', v_y,
          'ballPath', jsonb_build_array(
            jsonb_build_object('x', v_x, 'y', v_y),
            jsonb_build_object(
              'x', greatest(0.04, least(0.96, v_x + case when v_event->>'teamName' = v_simulation->>'homeName' then 0.012 else -0.012 end)),
              'y', greatest(0.04, least(0.96, v_y + 0.012))
            )
          )
        ));
      end if;
    end if;
  end loop;
  select coalesce(jsonb_agg(value order by (value->>'minute')::integer, (value->>'sequence')::numeric), '[]'::jsonb)
  into v_sorted from jsonb_array_elements(v_events);
  update public.matches set match_data = jsonb_set(new.match_data, '{simulation,events}', v_sorted, true) where id = new.id;
  return new;
end;
$$;
revoke all on function public.append_match_ground_duels() from public, anon, authenticated;
drop trigger if exists matches_append_ground_duels on public.matches;
create trigger matches_append_ground_duels after update of match_data on public.matches
for each row when (old.match_data->'simulation' is null and new.match_data->'simulation' is not null)
execute function public.append_match_ground_duels();
