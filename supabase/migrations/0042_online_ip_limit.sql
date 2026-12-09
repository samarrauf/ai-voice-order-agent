-- 0042_online_ip_limit.sql — D5: the per-IP limit of website orders goes from 5 to 15 per 10 minutes.
-- Paste into the Supabase SQL Editor and run once. Safe to run again.
--
-- WHY: one restaurant wifi (or one mobile carrier address) can carry many real customers at the same time.
-- 5 per 10 minutes would refuse the 6th real customer. 15 still stops a script: the other guards stay as they were
-- (3 pending orders per phone, honeypot, 16 KB body, idempotency key, restaurant switches).
-- Only the number changes; the rest of the function is the 0039 version, unchanged.
-- Function: service_role only (no GRANT for anon/authenticated).

create or replace function public.create_online_order_tx(p_order jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rid    uuid := (p_order->>'restaurant_id')::uuid;
  v_phone  text := p_order->>'customer_phone';
  v_ip     text := nullif(p_order->>'ip_hash', '');
  v_key    text := p_order->>'idempotency_key';
  v_parts  numeric;
  v_row    public.online_orders;
begin
  if p_order->'items' is null or jsonb_typeof(p_order->'items') <> 'array' or jsonb_array_length(p_order->'items') = 0 then
    raise exception 'create_online_order_tx: an order needs at least one item';
  end if;
  v_parts := coalesce((p_order->>'subtotal')::numeric, 0)
           + coalesce((p_order->>'delivery_fee')::numeric, 0)
           + coalesce((p_order->>'service_charge_amount')::numeric, 0)
           + coalesce((p_order->>'tax_amount')::numeric, 0)
           + coalesce((p_order->>'rounding_amount')::numeric, 0);
  if (p_order->>'total') is null or round(v_parts, 2) <> round((p_order->>'total')::numeric, 2) then
    raise exception 'create_online_order_tx: total does not equal the parts';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('online-phone:' || v_rid::text || ':' || v_phone, 0));
  if v_ip is not null then
    perform pg_advisory_xact_lock(hashtextextended('online-ip:' || v_ip, 0));
  end if;

  perform public.expire_online_orders(v_rid);

  select * into v_row from public.online_orders where restaurant_id = v_rid and idempotency_key = v_key;
  if found then
    return jsonb_build_object('ok', true, 'duplicate', true, 'order', to_jsonb(v_row));
  end if;

  if v_ip is not null and (
       select count(*) from public.online_orders
        where ip_hash = v_ip and created_at > now() - interval '10 minutes'
     ) >= 15 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  if (
       select count(*) from public.online_orders
        where restaurant_id = v_rid and customer_phone = v_phone and status = 'pending_approval'
     ) >= 3 then
    return jsonb_build_object('ok', false, 'error', 'too_many_pending');
  end if;

  insert into public.online_orders (
    restaurant_id, order_number, order_type, table_id, table_number,
    customer_name, customer_phone, delivery_address, delivery_area, notes, items,
    subtotal, delivery_fee, service_charge_amount, tax_amount, rounding_amount, total,
    idempotency_key, ip_hash
  )
  values (
    v_rid,
    'W-' || lpad(nextval('public.online_order_seq')::text, 4, '0'),
    p_order->>'order_type',
    (p_order->>'table_id')::uuid,
    p_order->>'table_number',
    p_order->>'customer_name',
    v_phone,
    p_order->>'delivery_address',
    p_order->>'delivery_area',
    p_order->>'notes',
    p_order->'items',
    (p_order->>'subtotal')::numeric,
    coalesce((p_order->>'delivery_fee')::numeric, 0),
    coalesce((p_order->>'service_charge_amount')::numeric, 0),
    coalesce((p_order->>'tax_amount')::numeric, 0),
    coalesce((p_order->>'rounding_amount')::numeric, 0),
    (p_order->>'total')::numeric,
    v_key,
    v_ip
  )
  returning * into v_row;

  return jsonb_build_object('ok', true, 'duplicate', false, 'order', to_jsonb(v_row));
end;
$$;

revoke execute on function public.create_online_order_tx(jsonb) from public, anon, authenticated;
revoke execute on function public.create_online_order_tx(jsonb) from public, anon, authenticated;
grant  execute on function public.create_online_order_tx(jsonb) to service_role;
