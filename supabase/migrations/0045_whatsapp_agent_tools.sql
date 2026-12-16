-- 0045_whatsapp_agent_tools.sql — W2: the tools of the WhatsApp agent "Leo" (orders and event enquiries from WhatsApp).
-- Paste into the Supabase SQL Editor and run once, BEFORE deploying W2. Safe to run again.
--
-- DESIGN: a WhatsApp order is the same thing as a website order: a request in `online_orders` (W-0001...) that
-- staff Accept in the POS inbox (D2). Nothing about accepting changes. Only these additions:
--   * online_orders.channel          'website' (every existing row) | 'whatsapp'
--   * online_orders.wa_message_id    the WhatsApp message that asked for it (one message = one request)
--   * online_orders.wa_contact_phone the chat's phone as whatsapp_chats.contact_phone (digits), for the link to the chat
--   * event_enquiries.source         now also allows 'whatsapp'
--   * create_online_order_tx / create_event_enquiry_tx: same as 0042 / 0041, plus they save the new fields.
--     The website sends no channel, so it still gets 'website'. Limits and checks are unchanged.
-- Existing rows and settings are not changed. No GRANT statements. Functions: service_role only.

-- ---------- 1. online_orders ----------
alter table public.online_orders
  add column if not exists channel          text not null default 'website',
  add column if not exists wa_message_id    text,
  add column if not exists wa_contact_phone text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'online_orders_channel_check') then
    alter table public.online_orders
      add constraint online_orders_channel_check check (channel in ('website', 'whatsapp'));
  end if;
end $$;

create index if not exists online_orders_wa_phone_idx
  on public.online_orders (restaurant_id, customer_phone, created_at desc) where channel = 'whatsapp';

-- ---------- 2. event_enquiries.source accepts 'whatsapp' ----------
do $$
declare
  c record;
begin
  -- the old check was created inline (auto name), so find it by what it says
  for c in
    select conname from pg_constraint
     where conrelid = 'public.event_enquiries'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%source%'
  loop
    execute format('alter table public.event_enquiries drop constraint %I', c.conname);
  end loop;
  alter table public.event_enquiries
    add constraint event_enquiries_source_check check (source in ('website', 'whatsapp'));
end $$;

-- ---------- 3. create_online_order_tx (0042 version + channel fields) ----------
create or replace function public.create_online_order_tx(p_order jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rid     uuid := (p_order->>'restaurant_id')::uuid;
  v_phone   text := p_order->>'customer_phone';
  v_ip      text := nullif(p_order->>'ip_hash', '');
  v_key     text := p_order->>'idempotency_key';
  v_channel text := coalesce(nullif(p_order->>'channel', ''), 'website');
  v_parts   numeric;
  v_row     public.online_orders;
begin
  if p_order->'items' is null or jsonb_typeof(p_order->'items') <> 'array' or jsonb_array_length(p_order->'items') = 0 then
    raise exception 'create_online_order_tx: an order needs at least one item';
  end if;
  if v_channel not in ('website', 'whatsapp') then
    raise exception 'create_online_order_tx: unknown channel';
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
    idempotency_key, ip_hash, channel, wa_message_id, wa_contact_phone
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
    v_ip,
    v_channel,
    nullif(p_order->>'wa_message_id', ''),
    nullif(p_order->>'wa_contact_phone', '')
  )
  returning * into v_row;

  return jsonb_build_object('ok', true, 'duplicate', false, 'order', to_jsonb(v_row));
end;
$$;

revoke execute on function public.create_online_order_tx(jsonb) from public, anon, authenticated;
grant  execute on function public.create_online_order_tx(jsonb) to service_role;

-- ---------- 4. create_event_enquiry_tx (0041 version + source) ----------
create or replace function public.create_event_enquiry_tx(p_enquiry jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rid    uuid := (p_enquiry->>'restaurant_id')::uuid;
  v_phone  text := p_enquiry->>'phone';
  v_ip     text := nullif(p_enquiry->>'ip_hash', '');
  v_key    text := p_enquiry->>'idempotency_key';
  v_source text := coalesce(nullif(p_enquiry->>'source', ''), 'website');
  v_row    public.event_enquiries;
begin
  if v_source not in ('website', 'whatsapp') then
    raise exception 'create_event_enquiry_tx: unknown source';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('event-phone:' || v_rid::text || ':' || v_phone, 0));
  if v_ip is not null then
    perform pg_advisory_xact_lock(hashtextextended('event-ip:' || v_ip, 0));
  end if;

  select * into v_row from public.event_enquiries where restaurant_id = v_rid and idempotency_key = v_key;
  if found then
    return jsonb_build_object('ok', true, 'duplicate', true, 'enquiry', to_jsonb(v_row));
  end if;

  if v_ip is not null and (
       select count(*) from public.event_enquiries
        where ip_hash = v_ip and created_at > now() - interval '10 minutes'
     ) >= 5 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;
  if (
       select count(*) from public.event_enquiries
        where restaurant_id = v_rid and phone = v_phone and created_at > now() - interval '24 hours'
     ) >= 3 then
    return jsonb_build_object('ok', false, 'error', 'too_many_for_phone');
  end if;

  insert into public.event_enquiries (
    restaurant_id, reference, name, phone, event_type, event_date, event_time, guests, message, idempotency_key, ip_hash, source
  )
  values (
    v_rid,
    'E-' || lpad(nextval('public.event_enquiry_seq')::text, 4, '0'),
    p_enquiry->>'name',
    v_phone,
    p_enquiry->>'event_type',
    (p_enquiry->>'event_date')::date,
    nullif(p_enquiry->>'event_time', '')::time,
    (p_enquiry->>'guests')::integer,
    nullif(p_enquiry->>'message', ''),
    v_key,
    v_ip,
    v_source
  )
  returning * into v_row;

  return jsonb_build_object('ok', true, 'duplicate', false, 'enquiry', to_jsonb(v_row));
end;
$$;

revoke execute on function public.create_event_enquiry_tx(jsonb) from public, anon, authenticated;
grant  execute on function public.create_event_enquiry_tx(jsonb) to service_role;
