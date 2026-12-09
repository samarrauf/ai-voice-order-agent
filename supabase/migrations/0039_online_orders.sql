-- 0039_online_orders.sql — D1: website orders waiting for staff approval.
-- Paste into the Supabase SQL Editor and run once. Safe to run again.
--
-- DESIGN: a website order is NOT a row in `orders`. It waits in its own table, `online_orders`, as
-- 'pending_approval'. Only when staff accept it (D2) is a real POS order made with create_order_tx.
-- So pending / rejected / expired requests can never reach the kitchen, KOT, shift totals, reports,
-- profit or table state: none of those read this table. Nothing existing is changed except:
--   * 6 new restaurant columns (public_slug + the online_* switches, ALL OFF by default),
--   * 'website' is allowed as an orders.source (used by D2 on accept).
-- No GRANT statements (tables are auto-exposed; RLS controls them). Functions: service_role only.

-- ---------- 1. restaurants: slug + switches (default OFF) ----------
alter table public.restaurants
  add column if not exists public_slug              text,
  add column if not exists online_ordering_enabled  boolean       not null default false,
  add column if not exists online_dine_in_enabled   boolean       not null default false,
  add column if not exists online_pickup_enabled    boolean       not null default false,
  add column if not exists online_delivery_enabled  boolean       not null default false,
  add column if not exists online_min_order         numeric(10,2) not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'restaurants_public_slug_format') then
    alter table public.restaurants
      add constraint restaurants_public_slug_format
      check (public_slug is null or public_slug ~ '^[a-z0-9][a-z0-9-]{1,59}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'restaurants_online_min_order_check') then
    alter table public.restaurants
      add constraint restaurants_online_min_order_check check (online_min_order >= 0);
  end if;
end $$;

create unique index if not exists restaurants_public_slug_key on public.restaurants (public_slug) where public_slug is not null;

-- The website's host (olive-n-spice.vercel.app) is mapped to this slug in code (lib/hosts.ts).
-- A name only: it switches nothing on.
update public.restaurants set public_slug = 'olive-n-spice'
 where id = '22222222-2222-2222-2222-222222222222' and public_slug is null;

-- ---------- 2. orders.source accepts 'website' ----------
alter table public.orders drop constraint if exists orders_source_allowed;
alter table public.orders
  add constraint orders_source_allowed
  check (source in ('phone', 'table_booking', 'walk_in', 'staff_phone', 'website'));

-- ---------- 3. online_orders ----------
-- Own number series (W-0001...) so a rejected or expired request never leaves a gap in the POS series (A-1001...).
create sequence if not exists public.online_order_seq start with 1 increment by 1;

create table if not exists public.online_orders (
  id                    uuid primary key default gen_random_uuid(),
  restaurant_id         uuid not null references public.restaurants(id) on delete cascade,
  order_number          text not null unique,
  status                text not null default 'pending_approval'
                          check (status in ('pending_approval', 'accepted', 'rejected', 'expired')),
  order_type            text not null check (order_type in ('dine_in', 'pickup', 'delivery')),
  table_id              uuid references public.restaurant_tables(id) on delete set null,
  table_number          text,
  customer_name         text not null,
  customer_phone        text not null,
  delivery_address      text,
  delivery_area         text,
  notes                 text,
  -- The priced lines exactly as create_order_tx takes them (worked out on the server, never from the browser).
  items                 jsonb not null,
  subtotal              numeric(10,2) not null,
  delivery_fee          numeric(10,2) not null default 0,
  service_charge_amount numeric(10,2) not null default 0,
  tax_amount            numeric(10,2) not null default 0,
  rounding_amount       numeric(10,2) not null default 0,
  total                 numeric(10,2) not null,
  idempotency_key       text not null check (char_length(idempotency_key) between 8 and 80),
  ip_hash               text,
  created_at            timestamptz not null default now(),
  expires_at            timestamptz not null default (now() + interval '60 minutes'),
  approved_at           timestamptz,
  approved_by           uuid references public.staff_accounts(id) on delete set null,
  rejected_at           timestamptz,
  rejected_reason       text,
  order_id              uuid references public.orders(id) on delete set null,
  unique (restaurant_id, idempotency_key)
);

create index if not exists online_orders_inbox_idx on public.online_orders (restaurant_id, status, created_at desc);
create index if not exists online_orders_ip_idx    on public.online_orders (ip_hash, created_at desc);
create index if not exists online_orders_phone_idx on public.online_orders (restaurant_id, customer_phone) where status = 'pending_approval';

-- RLS on, no policies: like orders, only the server (service role) reads or writes it.
alter table public.online_orders enable row level security;

-- ---------- 4. expire_online_orders: pending for more than 60 minutes -> 'expired' ----------
create or replace function public.expire_online_orders(p_restaurant_id uuid)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_n integer;
begin
  update public.online_orders
     set status = 'expired'
   where restaurant_id = p_restaurant_id
     and status = 'pending_approval'
     and expires_at <= now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.expire_online_orders(uuid) from public, anon, authenticated;
grant  execute on function public.expire_online_orders(uuid) to service_role;

-- ---------- 5. create_online_order_tx ----------
-- One transaction: expire old requests, answer a repeated idempotency key with the same order,
-- apply the two limits (5 orders per IP in 10 minutes, 3 pending per phone), then insert.
-- The limits are checked under advisory locks so two parallel taps cannot both slip through.
-- p_order carries the already-priced order (the server worked the prices out; the total is re-checked here).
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
     ) >= 5 then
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
grant  execute on function public.create_online_order_tx(jsonb) to service_role;
