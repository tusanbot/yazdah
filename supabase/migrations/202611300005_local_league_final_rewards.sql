create or replace function public.finalize_group_local_league_rewards()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  l record;
  e record;
  rank_no integer:=0;
  group_reward bigint;
  coin_reward bigint;
  key text;
begin
  if new.status<>'completed' or old.status is not distinct from 'completed' then return new; end if;
  select telegram_chat_id into l from public.group_local_leagues
    where competition_id=new.id and status='running';
  if l.telegram_chat_id is null then return new; end if;

  for e in
    select ce.club_id,gle.user_id
    from public.competition_entries ce
    join public.group_local_league_entries gle
      on gle.telegram_chat_id=l.telegram_chat_id and gle.club_id=ce.club_id
    where ce.competition_id=new.id
    order by ce.points desc,(ce.goals_for-ce.goals_against) desc,ce.goals_for desc,ce.club_id
  loop
    rank_no:=rank_no+1;
    group_reward:=50+case when rank_no=1 then 300 when rank_no=2 then 150 when rank_no<=4 then 75 else 0 end;
    coin_reward:=25+case when rank_no=1 then 150 when rank_no=2 then 75 when rank_no<=4 then 40 else 0 end;
    key:='local-league-final:'||new.id||':'||e.club_id;
    insert into public.group_local_league_rewards(telegram_chat_id,competition_id,user_id,club_id,reward_type,group_currency,coins,idempotency_key)
    values(l.telegram_chat_id,new.id,e.user_id,e.club_id,
      case when rank_no=1 then 'champion' when rank_no=2 then 'runner_up' when rank_no<=4 then 'top_four' else 'participation' end,
      group_reward,coin_reward,key)
    on conflict(idempotency_key) do nothing;
    if found then
      perform public.group_wallet_change(l.telegram_chat_id,e.user_id,group_reward,'local_league_final_reward',key||':wallet');
      perform public.post_club_ledger(e.club_id,key||':coins','local_league_final_reward',coin_reward,
        case when rank_no=1 then 'جایزه قهرمانی لیگ محلی' when rank_no=2 then 'جایزه نایب‌قهرمانی لیگ محلی' else 'جایزه پایان لیگ محلی' end);
      update public.group_local_league_entries set final_rank=rank_no,
        reward_group_currency=reward_group,reward_coins=coin_reward
        where telegram_chat_id=l.telegram_chat_id and club_id=e.club_id;
    end if;
  end loop;
  update public.group_local_leagues set status='completed' where competition_id=new.id;
  return new;
end $$;
drop trigger if exists competitions_finalize_group_local_league_rewards on public.competitions;
create trigger competitions_finalize_group_local_league_rewards
after update of status on public.competitions
for each row execute function public.finalize_group_local_league_rewards();
revoke all on function public.finalize_group_local_league_rewards() from public,anon,authenticated;
