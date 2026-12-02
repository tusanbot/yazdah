-- Make match-result delivery acknowledgement explicit and grant the scheduler the
-- table permissions it needs. A Telegram send is not considered complete until
-- this RPC atomically records its outcome.
grant select, insert, update, delete on public.telegram_notification_outbox to service_role;

create or replace function public.finish_telegram_notification(
  p_id uuid,
  p_sent boolean,
  p_error text default null
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_id is null or p_sent is null then
    raise exception 'telegram_notification_ack_invalid' using errcode = '22023';
  end if;

  update public.telegram_notification_outbox
  set status = case when p_sent then 'sent' else 'failed' end,
      sent_at = case when p_sent then now() else null end,
      locked_at = null,
      last_error = case when p_sent then null else left(coalesce(p_error, 'telegram_send_failed'), 1000) end,
      available_at = case when p_sent then available_at else now() end
  where id = p_id and status = 'processing'
  returning id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.finish_telegram_notification(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.finish_telegram_notification(uuid, boolean, text) to service_role;
