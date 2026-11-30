-- Match prizes increase in both group-shop currency and regular club coins for draws and wins.
create or replace function public.reward_group_local_league_match()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  chat_id bigint;
  hu uuid;
  au uuid;
  hr bigint;
  ar bigint;
  hc bigint;
  ac bigint;
  host_reward bigint;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' then return new; end if;
  select telegram_chat_id into chat_id from public.group_local_leagues
    where competition_id=new.competition_id and status='running';
  if chat_id is null then return new; end if;
  select user_id into hu from public.group_local_league_entries where telegram_chat_id=chat_id and club_id=new.home_club_id;
  select user_id into au from public.group_local_league_entries where telegram_chat_id=chat_id and club_id=new.away_club_id;
  if hu is null or au is null then return new; end if;

  hr:=20+case when new.home_score>new.away_score then 20 when new.home_score=new.away_score then 10 else 0 end;
  ar:=20+case when new.away_score>new.home_score then 20 when new.home_score=new.away_score then 10 else 0 end;
  hc:=10+case when new.home_score>new.away_score then 10 when new.home_score=new.away_score then 5 else 0 end;
  ac:=10+case when new.away_score>new.home_score then 10 when new.home_score=new.away_score then 5 else 0 end;
  host_reward:=10+case when new.home_score=new.away_score then 5 else 10 end;

  perform public.group_wallet_change(chat_id,hu,hr,'local_league_match','local-league:'||new.id||':home');
  perform public.group_wallet_change(chat_id,au,ar,'local_league_match','local-league:'||new.id||':away');
  perform public.post_club_ledger(new.home_club_id,'local-league:'||new.id||':home-coins','local_league_reward',hc,'پاداش بازی لیگ محلی');
  perform public.post_club_ledger(new.away_club_id,'local-league:'||new.id||':away-coins','local_league_reward',ac,'پاداش بازی لیگ محلی');
  insert into public.group_local_league_treasuries(telegram_chat_id,balance,total_earned)
    values(chat_id,host_reward,host_reward)
  on conflict(telegram_chat_id) do update set
    balance=public.group_local_league_treasuries.balance+excluded.balance,
    total_earned=public.group_local_league_treasuries.total_earned+excluded.total_earned,
    updated_at=now();
  return new;
end;
$$;
revoke all on function public.reward_group_local_league_match() from public,anon,authenticated;