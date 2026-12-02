-- Add deterministic pass interceptions and shot blocks to the stored replay only.
-- Match resolution and score fields are deliberately untouched.
create or replace function public.append_match_ground_duels()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_simulation jsonb; v_events jsonb := '[]'::jsonb; v_sorted jsonb := '[]'::jsonb;
  v_event jsonb; v_opponent_lineup jsonb; v_defender jsonb; v_opponent_name text;
  v_x numeric; v_y numeric; v_kind text; v_title text; v_description text; v_event_id text;
begin
  if old.match_data->'simulation' is not null or new.match_data->'simulation' is null then return new; end if;
  v_simulation := new.match_data->'simulation';
  for v_event in select value from jsonb_array_elements(coalesce(v_simulation->'events', '[]'::jsonb))
  loop
    v_events := v_events || jsonb_build_array(v_event);
    v_kind := null; v_title := null; v_description := null;
    if v_event->>'teamName' = v_simulation->>'homeName' then
      v_opponent_lineup := v_simulation->'lineups'->'away'; v_opponent_name := v_simulation->>'awayName';
    elsif v_event->>'teamName' = v_simulation->>'awayName' then
      v_opponent_lineup := v_simulation->'lineups'->'home'; v_opponent_name := v_simulation->>'homeName';
    else v_opponent_lineup := '[]'::jsonb; v_opponent_name := null;
    end if;
    if v_opponent_name is not null and v_event->>'type' = 'carry'
       and mod(abs(hashtext(coalesce(v_event->>'id', ''))), 3) = 0 then
      v_kind := 'ground_duel'; v_title := 'نبرد زمینی برای تصاحب توپ';
      v_description := 'مدافع برای گرفتن توپ تکل زد، اما بازیکن صاحب توپ مقاومت کرد.';
    elsif v_opponent_name is not null and v_event->>'type' = 'pass'
       and mod(abs(hashtext(coalesce(v_event->>'id', ''))), 4) = 0 then
      v_kind := 'pass_interception'; v_title := 'قطع پاس و تغییر مالکیت';
      v_description := 'مدافع مسیر پاس را خواند، توپ را قطع کرد و مالکیت به تیم مقابل رسید.';
    elsif v_opponent_name is not null and v_event->>'type' = 'shot'
       and mod(abs(hashtext(coalesce(v_event->>'id', ''))), 5) = 0 then
      v_kind := 'shot_block'; v_title := 'بلاک شوت دروازه';
      v_description := 'مدافع با جای‌گیری مناسب مقابل توپ ایستاد و ضربه را بلوکه کرد.';
    end if;
    if v_kind is not null then
      select value into v_defender from jsonb_array_elements(coalesce(v_opponent_lineup, '[]'::jsonb))
      where value->>'position' in ('CB', 'LB', 'RB', 'DM')
      order by md5(coalesce(value->>'id', '') || ':' || coalesce(v_event->>'id', '')) limit 1;
      if v_defender is null then
        select value into v_defender from jsonb_array_elements(coalesce(v_opponent_lineup, '[]'::jsonb))
        where value->>'position' <> 'GK'
        order by md5(coalesce(value->>'id', '') || ':' || coalesce(v_event->>'id', '')) limit 1;
      end if;
      if v_defender is not null then
        v_x := greatest(0.04, least(0.96, coalesce((v_event->>'x')::numeric, 0.5)));
        v_y := greatest(0.04, least(0.96, coalesce((v_event->>'y')::numeric, 0.5)));
        v_event_id := coalesce(v_event->>'id', md5(v_event::text));
        v_events := v_events || jsonb_build_array(jsonb_build_object(
          'id', v_kind || '-' || v_event_id,
          'sequence', coalesce((v_event->>'sequence')::numeric, 0) + 0.5,
          'minute', coalesce((v_event->>'minute')::integer, 0), 'type', v_kind,
          'teamName', v_opponent_name, 'playerId', v_defender->>'id', 'playerName', v_defender->>'name',
          'opponentPlayerId', v_event->>'playerId', 'opponentPlayerName', v_event->>'playerName',
          'outcome', case when v_kind = 'pass_interception' then 'possession_won' when v_kind = 'shot_block' then 'blocked' else 'attacker_retains' end,
          'title', v_title, 'description', coalesce(v_defender->>'name', 'مدافع') || '؛ ' || v_description,
          'x', v_x, 'y', v_y,
          'ballPath', jsonb_build_array(jsonb_build_object('x', v_x, 'y', v_y), jsonb_build_object(
            'x', greatest(0.04, least(0.96, v_x + case when v_event->>'teamName' = v_simulation->>'homeName' then -0.035 else 0.035 end)),
            'y', greatest(0.04, least(0.96, v_y + case when v_kind = 'shot_block' then 0.045 else 0.018 end))
          ))
        ));
      end if;
    end if;

    -- A saved shot can spill back into play. Add a deterministic rebound and
    -- a defensive second-ball recovery without changing the authoritative score.
    if v_event->>'type' = 'save'
       and v_opponent_name is not null
       and mod(abs(hashtext(coalesce(v_event->>'id', ''))), 2) = 0 then
      v_defender := null;
      select value into v_defender
      from jsonb_array_elements(coalesce(v_opponent_lineup, '[]'::jsonb))
      where value->>'position' in ('CB', 'LB', 'RB', 'DM')
      order by md5(coalesce(value->>'id', '') || ':rebound:' || coalesce(v_event->>'id', ''))
      limit 1;
      if v_defender is null then
        select value into v_defender
        from jsonb_array_elements(coalesce(v_opponent_lineup, '[]'::jsonb))
        where value->>'position' <> 'GK'
        order by md5(coalesce(value->>'id', '') || ':rebound:' || coalesce(v_event->>'id', ''))
        limit 1;
      end if;
      if v_defender is not null then
        v_x := case when v_event->>'teamName' = v_simulation->>'homeName' then 0.91 else 0.09 end;
        v_y := greatest(0.08, least(0.92, coalesce((v_event->>'y')::numeric, 0.5)));
        v_events := v_events || jsonb_build_array(
          jsonb_build_object(
            'id', 'rebound-' || coalesce(v_event->>'id', md5(v_event::text)),
            'sequence', coalesce((v_event->>'sequence')::numeric, 0) + 0.25,
            'minute', coalesce((v_event->>'minute')::integer, 0),
            'type', 'rebound',
            'teamName', v_event->>'teamName',
            'playerId', v_event->>'playerId',
            'playerName', v_event->>'playerName',
            'keeperId', v_event->>'keeperId',
            'keeperName', v_event->>'keeperName',
            'outcome', 'spilled',
            'title', 'توپ برگشتی پس از مهار',
            'description', 'دروازه‌بان ضربه را کامل در اختیار نگرفت و توپ دوباره وارد محوطه بازی شد.',
            'x', v_x, 'y', v_y,
            'ballPath', jsonb_build_array(
              jsonb_build_object('x', coalesce((v_event->>'x')::numeric, v_x), 'y', coalesce((v_event->>'y')::numeric, v_y)),
              jsonb_build_object('x', v_x, 'y', v_y)
            )
          ),
          jsonb_build_object(
            'id', 'second-ball-' || coalesce(v_event->>'id', md5(v_event::text)),
            'sequence', coalesce((v_event->>'sequence')::numeric, 0) + 0.5,
            'minute', coalesce((v_event->>'minute')::integer, 0),
            'type', 'second_ball',
            'teamName', v_opponent_name,
            'playerId', v_defender->>'id',
            'playerName', v_defender->>'name',
            'opponentPlayerId', v_event->>'playerId',
            'opponentPlayerName', v_event->>'playerName',
            'outcome', 'possession_won',
            'title', 'تصاحب توپ دوم',
            'description', coalesce(v_defender->>'name', 'مدافع') || ' زودتر به توپ برگشتی رسید و مالکیت را برای ' || v_opponent_name || ' به دست آورد.',
            'x', v_x, 'y', v_y,
            'ballPath', jsonb_build_array(
              jsonb_build_object('x', v_x, 'y', v_y),
              jsonb_build_object(
                'x', greatest(0.04, least(0.96, v_x + case when v_event->>'teamName' = v_simulation->>'homeName' then -0.035 else 0.035 end)),
                'y', greatest(0.04, least(0.96, v_y + case when mod(abs(hashtext(coalesce(v_event->>'id', ''))), 3) = 0 then 0.025 else -0.025 end))
              )
            )
          )
        );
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