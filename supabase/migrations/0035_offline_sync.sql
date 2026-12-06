-- 0035_offline_sync.sql
-- P10: offline-tolerant POS. Orders taken on the POS while the internet was down wait in the
-- device's queue and are sent later to /api/staff/offline-sync. One row here per offline order.
--
--   status 'synced'       : the server priced it again, the total matched, the order was created.
--   status 'needs_review' : the price or the menu changed (or a payment could not be recorded).
--                           No silent wrong total: staff decide on the POS (create at today's
--                           prices, or discard).
--   status 'resolved'     : staff created it at today's prices (order_id set) or checked it.
--   status 'discarded'    : owner/manager threw it away (re-entered by hand, or never happened).
--
-- (restaurant_id, client_key) is unique: the same offline order sent twice is ONE row and ONE order.
-- Written only by the server (service role). RLS on with no policies: anon/authenticated see nothing.

create table if not exists public.offline_submissions (
  id                 uuid primary key default gen_random_uuid(),
  restaurant_id      uuid not null references public.restaurants(id) on delete cascade,
  client_key         text not null check (char_length(client_key) between 8 and 100),
  local_number       text not null check (char_length(local_number) between 1 and 20),
  staff_id           uuid references public.staff_accounts(id) on delete set null,
  status             text not null check (status in ('synced', 'needs_review', 'resolved', 'discarded')),
  review_reason      text,
  -- What staff chose offline (items, order type, table, customer, discount, note, payments).
  -- Never cost or profit.
  detail             jsonb not null default '{}'::jsonb,
  client_total       numeric(10,2) not null,
  server_total       numeric(10,2),
  order_id           uuid references public.orders(id) on delete set null,
  created_offline_at timestamptz not null,
  created_at         timestamptz not null default now(),
  resolved_at        timestamptz,
  resolved_by        uuid references public.staff_accounts(id) on delete set null,
  unique (restaurant_id, client_key)
);

create index if not exists offline_submissions_review_idx
  on public.offline_submissions (restaurant_id, status, created_at desc);

alter table public.offline_submissions enable row level security;

-- Creates the submission row AND the order in one transaction. A second call with the same
-- key creates nothing and returns the first result (duplicate = true).
create or replace function public.create_offline_order_tx(
  p_restaurant_id uuid,
  p_client_key    text,
  p_submission    jsonb,
  p_order         jsonb,
  p_items         jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub_id uuid;
  v_status text;
  v_order_id uuid;
  v_number text;
  v_order public.orders;
begin
  if (p_order->>'restaurant_id')::uuid is distinct from p_restaurant_id then
    return jsonb_build_object('ok', false, 'error', 'restaurant_mismatch');
  end if;

  insert into public.offline_submissions
    (restaurant_id, client_key, local_number, staff_id, status, detail, client_total, server_total, created_offline_at)
  values (
    p_restaurant_id,
    p_client_key,
    p_submission->>'local_number',
    nullif(p_submission->>'staff_id', '')::uuid,
    'synced',
    coalesce(p_submission->'detail', '{}'::jsonb),
    (p_submission->>'client_total')::numeric,
    (p_submission->>'server_total')::numeric,
    (p_submission->>'created_offline_at')::timestamptz
  )
  on conflict (restaurant_id, client_key) do nothing
  returning id into v_sub_id;

  if v_sub_id is null then
    select s.status, s.order_id, o.order_number
      into v_status, v_order_id, v_number
      from public.offline_submissions s
      left join public.orders o on o.id = s.order_id
     where s.restaurant_id = p_restaurant_id and s.client_key = p_client_key;
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', v_status, 'order_id', v_order_id, 'order_number', v_number);
  end if;

  v_order := public.create_order_tx(p_order, p_items);
  update public.offline_submissions set order_id = v_order.id where id = v_sub_id;

  return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'synced',
    'order_id', v_order.id, 'order_number', v_order.order_number, 'total', v_order.total);
end;
$$;

revoke execute on function public.create_offline_order_tx(uuid, text, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- "Create at today's prices" for a needs_review row: locks the row so two staff clicking at
-- once still make ONE order. Returns already_done if someone else got there first.
create or replace function public.resolve_offline_order_tx(
  p_restaurant_id uuid,
  p_client_key    text,
  p_staff_id      uuid,
  p_order         jsonb,
  p_items         jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.offline_submissions;
  v_order public.orders;
begin
  if (p_order->>'restaurant_id')::uuid is distinct from p_restaurant_id then
    return jsonb_build_object('ok', false, 'error', 'restaurant_mismatch');
  end if;

  select * into v_row
    from public.offline_submissions
   where restaurant_id = p_restaurant_id and client_key = p_client_key
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_row.status <> 'needs_review' or v_row.order_id is not null then
    return jsonb_build_object('ok', false, 'error', 'already_done', 'status', v_row.status);
  end if;

  v_order := public.create_order_tx(p_order, p_items);
  update public.offline_submissions
     set status = 'resolved', order_id = v_order.id, server_total = v_order.total,
         resolved_at = now(), resolved_by = p_staff_id
   where id = v_row.id;

  return jsonb_build_object('ok', true, 'order_id', v_order.id, 'order_number', v_order.order_number, 'total', v_order.total);
end;
$$;

revoke execute on function public.resolve_offline_order_tx(uuid, text, uuid, jsonb, jsonb) from public, anon, authenticated;
