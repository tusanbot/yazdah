create or replace function public.activate_club_academy(p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_level integer; v_academy public.club_academies%rowtype; v_cost bigint:=50000;
begin
 select level into v_level from public.clubs where id=p_club_id for update;
 if not found then raise exception 'club_not_found' using errcode='P0002'; end if;
 if v_level<3 then raise exception 'academy_club_level_required' using errcode='22023'; end if;
 select * into v_academy from public.club_academies where club_id=p_club_id for update;
 if found and v_academy.enabled then return to_jsonb(v_academy)||jsonb_build_object('alreadyEnabled',true); end if;
 perform public.post_club_ledger(p_club_id,'academy:activation','academy_activation',-v_cost,'فعال‌سازی آکادمی');
 insert into public.club_academies(club_id,enabled,academy_level,capacity,activated_at)
 values(p_club_id,true,1,5,now())
 on conflict(club_id) do update set enabled=true,activated_at=coalesce(club_academies.activated_at,now()),updated_at=now();
 select * into v_academy from public.club_academies where club_id=p_club_id;
 return to_jsonb(v_academy)||jsonb_build_object('cost',v_cost,'alreadyEnabled',false);
end; $$;

create or replace function public.upgrade_club_academy(p_club_id uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_academy public.club_academies%rowtype; v_cost bigint; v_new_level integer;
begin
 select * into v_academy from public.club_academies where club_id=p_club_id for update;
 if not found or not v_academy.enabled then raise exception 'academy_not_enabled' using errcode='P0002'; end if;
 if v_academy.academy_level>=5 then raise exception 'academy_max_level' using errcode='22023'; end if;
 v_cost:=40000*v_academy.academy_level;
 v_new_level:=v_academy.academy_level+1;
 perform public.post_club_ledger(p_club_id,'academy:upgrade:'||v_new_level,'academy_upgrade',-v_cost,'ارتقای آکادمی به سطح '||v_new_level);
 update public.club_academies set academy_level=v_new_level,capacity=5+((v_new_level-1)*3),updated_at=now()
 where club_id=p_club_id returning * into v_academy;
 return to_jsonb(v_academy)||jsonb_build_object('cost',v_cost);
end; $$;
revoke all on function public.activate_club_academy(uuid) from public,anon,authenticated;
revoke all on function public.upgrade_club_academy(uuid) from public,anon,authenticated;
grant execute on function public.activate_club_academy(uuid) to service_role;
grant execute on function public.upgrade_club_academy(uuid) to service_role;