-- 0036_offline_v2.sql
-- P10b: Offline v2. Paste into the Supabase SQL Editor and run once. Safe to run again. Needs 0035.
--
-- The device queue now also holds: dine-in orders on a table seated OFFLINE, shift open/close and
-- new expenses. Every queued thing has its own key; offline_submissions (0035) is the one ledger:
-- (restaurant_id, client_key) unique = the same thing sent twice is done ONCE.
--
-- 1. offline_submissions: kind (order / shift_open / shift_close / expense), device_id (the random
--    id of the device that queued it), review_code (why staff must look: table_taken,
--    table_cleared, table_gone, price_changed, menu, discount, payment, shift_already_open,
--    shift_already_closed, category_gone), seat_key (one offline seating of a table),
--    table_session_id, shift_id, expense_id.
-- 2. offline_seat_session: the table session for an order whose table was seated offline. The
--    same seat_key reuses the session made by an earlier order of that seating. If the table
--    already has another open session (another device or the dashboard opened it) it is NOT
--    merged and NOT overwritten: 'table_taken' (needs review).
-- 3. create_offline_order_v2_tx: submission + (offline seating) + order in ONE transaction, and an
--    order_events row 'offline_synced' with the device id.
-- 4. resolve_offline_v2_tx: staff decide a needs_review order: create (today's prices, same or
--    re-seated table), other_table (a free table staff chose), add_to_table (add the items to the
--    running bill of the table that was taken, via add_items_to_order_tx). The row is locked, so two
--    clicks still make ONE order.
-- 5. offline_shift_tx: shift open/close queued offline (open_shift_tx / close_shift_tx inside).
--    A shift already open (another device) or already closed = needs review, never a second shift.
-- 6. offline_expense_tx: a new expense queued offline; the same key never makes a second expense.
--
-- RLS stays ON with no policies. New functions: EXECUTE revoked from public/anon/authenticated
-- (only the server's service role calls them). No GRANT statements. Never cost or profit here.

-- ---------- 1. offline_submissions columns ----------
alter table public.offline_submissions
  add column if not exists kind             text not null default 'order',
  add column if not exists device_id        text,
  add column if not exists review_code      text,
  add column if not exists seat_key         text,
  add column if not exists table_session_id uuid references public.table_sessions(id) on delete set null,
  add column if not exists shift_id         uuid references public.shifts(id) on delete set null,
  add column if not exists expense_id       uuid references public.expenses(id) on delete set null;

alter table public.offline_submissions drop constraint if exists offline_submissions_kind_check;
alter table public.offline_submissions add constraint offline_submissions_kind_check
  check (kind in ('order', 'shift_open', 'shift_close', 'expense'));
alter table public.offline_submissions drop constraint if exists offline_submissions_device_check;
alter table public.offline_submissions add constraint offline_submissions_device_check
  check (device_id is null or char_length(device_id) between 8 and 64);
alter table public.offline_submissions drop constraint if exists offline_submissions_review_code_check;
alter table public.offline_submissions add constraint offline_submissions_review_code_check
  check (review_code is null or char_length(review_code) between 1 and 40);
alter table public.offline_submissions drop constraint if exists offline_submissions_seat_key_check;
alter table public.offline_submissions add constraint offline_submissions_seat_key_check
  check (seat_key is null or char_length(seat_key) between 8 and 100);

create index if not exists offline_submissions_seat_idx
  on public.offline_submissions (restaurant_id, seat_key) where seat_key is not null;

-- ---------- 2. offline_seat_session ----------
-- p_seat = { table_id, party_size, seat_key, fresh? }. fresh = true (staff chose another table):
-- do not reuse an earlier session of this seat_key; seat this table now.
-- Returns { session_id } or { code: table_taken | table_cleared | table_gone }.
create or replace function public.offline_seat_session(
  p_restaurant_id uuid,
  p_seat          jsonb,
  p_exclude_id    uuid,
  p_at            timestamptz
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_table   uuid := nullif(p_seat->>'table_id', '')::uuid;
  v_key     text := nullif(p_seat->>'seat_key', '');
  v_party   int  := greatest(1, least(50, coalesce((p_seat->>'party_size')::int, 1)));
  v_fresh   boolean := coalesce((p_seat->>'fresh')::boolean, false);
  v_session uuid;
  v_active  boolean;
begin
  if v_table is null or v_key is null then
    return jsonb_build_object('code', 'table_gone');
  end if;

  -- An earlier order of this same offline seating already made the session: use it.
  if not v_fresh then
    select s.table_session_id into v_session
      from public.offline_submissions s
     where s.restaurant_id = p_restaurant_id and s.seat_key = v_key
       and s.table_session_id is not null and s.id is distinct from p_exclude_id
     order by s.created_at
     limit 1;
    if v_session is not null then
      perform 1 from public.table_sessions where id = v_session and cleared_at is null;
      if found then
        return jsonb_build_object('session_id', v_session);
      end if;
      return jsonb_build_object('code', 'table_cleared');
    end if;
  end if;

  select is_active into v_active from public.restaurant_tables
   where id = v_table and restaurant_id = p_restaurant_id;
  if not found or not v_active then
    return jsonb_build_object('code', 'table_gone');
  end if;

  -- Someone else (another device, the dashboard, a booking) has this table open: never merge.
  perform 1 from public.table_sessions
   where table_id = v_table and restaurant_id = p_restaurant_id and cleared_at is null;
  if found then
    return jsonb_build_object('code', 'table_taken');
  end if;

  begin
    insert into public.table_sessions (restaurant_id, table_id, party_size, source, seated_at)
    values (p_restaurant_id, v_table, v_party, 'walk_in', least(coalesce(p_at, now()), now()))
    returning id into v_session;
  exception when unique_violation then
    -- Seated by someone else this very moment (one open session per table, 0009).
    return jsonb_build_object('code', 'table_taken');
  end;
  return jsonb_build_object('session_id', v_session);
end;
$$;
revoke execute on function public.offline_seat_session(uuid, jsonb, uuid, timestamptz) from public, anon, authenticated;

-- ---------- 3. create_offline_order_v2_tx ----------
-- p_submission: { local_number, staff_id, device_id, client_total, server_total, created_offline_at, detail }
-- p_seat: null, or { table_id, party_size, seat_key } when the table was seated offline.
create or replace function public.create_offline_order_v2_tx(
  p_restaurant_id uuid,
  p_client_key    text,
  p_submission    jsonb,
  p_order         jsonb,
  p_items         jsonb,
  p_seat          jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sub_id  uuid;
  v_row     public.offline_submissions;
  v_number  text;
  v_seat    jsonb;
  v_session uuid;
  v_order   public.orders;
  v_at      timestamptz := (p_submission->>'created_offline_at')::timestamptz;
  v_seated  boolean := p_seat is not null and jsonb_typeof(p_seat) = 'object';
begin
  if (p_order->>'restaurant_id')::uuid is distinct from p_restaurant_id then
    return jsonb_build_object('ok', false, 'error', 'restaurant_mismatch');
  end if;

  insert into public.offline_submissions
    (restaurant_id, client_key, kind, local_number, staff_id, device_id, status, detail,
     client_total, server_total, created_offline_at, seat_key)
  values (
    p_restaurant_id, p_client_key, 'order',
    p_submission->>'local_number',
    nullif(p_submission->>'staff_id', '')::uuid,
    nullif(p_submission->>'device_id', ''),
    'synced',
    coalesce(p_submission->'detail', '{}'::jsonb),
    (p_submission->>'client_total')::numeric,
    (p_submission->>'server_total')::numeric,
    v_at,
    case when v_seated then nullif(p_seat->>'seat_key', '') end
  )
  on conflict (restaurant_id, client_key) do nothing
  returning id into v_sub_id;

  if v_sub_id is null then
    select * into v_row from public.offline_submissions
     where restaurant_id = p_restaurant_id and client_key = p_client_key;
    select order_number into v_number from public.orders where id = v_row.order_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', v_row.status, 'review_code', v_row.review_code,
      'order_id', v_row.order_id, 'order_number', v_number);
  end if;

  if v_seated then
    v_seat := public.offline_seat_session(p_restaurant_id, p_seat, v_sub_id, v_at);
    if v_seat ? 'code' then
      update public.offline_submissions
         set status = 'needs_review', review_code = v_seat->>'code',
             review_reason = case v_seat->>'code'
               when 'table_taken' then 'the table was already open on the server (another device or the dashboard)'
               when 'table_cleared' then 'the table was cleared before this order arrived'
               else 'the table no longer exists or is switched off' end
       where id = v_sub_id;
      return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'needs_review', 'review_code', v_seat->>'code');
    end if;
    v_session := (v_seat->>'session_id')::uuid;
    p_order := jsonb_set(p_order, '{table_session_id}', to_jsonb(v_session::text));
  else
    v_session := nullif(p_order->>'table_session_id', '')::uuid;
  end if;

  v_order := public.create_order_tx(p_order, p_items);
  update public.offline_submissions set order_id = v_order.id, table_session_id = v_session where id = v_sub_id;

  insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
  values (p_restaurant_id, v_order.id, nullif(p_submission->>'staff_id', '')::uuid, 'offline_synced',
    jsonb_build_object('device_id', p_submission->>'device_id', 'client_key', p_client_key,
      'local_number', p_submission->>'local_number', 'created_offline_at', v_at, 'seated_offline', v_seated));

  return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'synced',
    'order_id', v_order.id, 'order_number', v_order.order_number, 'total', v_order.total);
end;
$$;
revoke execute on function public.create_offline_order_v2_tx(uuid, text, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- ---------- 4. resolve_offline_v2_tx ----------
-- p_mode: create | other_table | add_to_table.
--   create / other_table: p_order + p_items (priced again by the server), p_seat when the order
--     needs a table seated (other_table: { table_id, party_size, seat_key, fresh: true }).
--   add_to_table: p_add = { order_id, expected_subtotal, bill } for add_items_to_order_tx.
create or replace function public.resolve_offline_v2_tx(
  p_restaurant_id uuid,
  p_client_key    text,
  p_staff_id      uuid,
  p_mode          text,
  p_order         jsonb,
  p_items         jsonb,
  p_seat          jsonb,
  p_add           jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row     public.offline_submissions;
  v_seat    jsonb;
  v_session uuid;
  v_order   public.orders;
  v_added   jsonb;
  v_target  uuid;
begin
  if p_mode not in ('create', 'other_table', 'add_to_table') then
    return jsonb_build_object('ok', false, 'error', 'bad_mode');
  end if;
  if p_mode <> 'add_to_table' and (p_order->>'restaurant_id')::uuid is distinct from p_restaurant_id then
    return jsonb_build_object('ok', false, 'error', 'restaurant_mismatch');
  end if;

  select * into v_row from public.offline_submissions
   where restaurant_id = p_restaurant_id and client_key = p_client_key
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_row.kind <> 'order' or v_row.status <> 'needs_review' or v_row.order_id is not null then
    return jsonb_build_object('ok', false, 'error', 'already_done', 'status', v_row.status);
  end if;

  if p_mode = 'add_to_table' then
    v_target := (p_add->>'order_id')::uuid;
    v_added := public.add_items_to_order_tx(p_restaurant_id, p_staff_id, v_target, p_items,
      (p_add->>'expected_subtotal')::numeric, p_add->'bill');
    if not coalesce((v_added->>'ok')::boolean, false) then
      return jsonb_build_object('ok', false, 'error', coalesce(v_added->>'error', 'add_failed'));
    end if;
    select table_session_id into v_session from public.orders where id = v_target;
    update public.offline_submissions
       set status = 'resolved', order_id = v_target, table_session_id = v_session,
           resolved_at = now(), resolved_by = p_staff_id
     where id = v_row.id;
    insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
    values (p_restaurant_id, v_target, p_staff_id, 'offline_synced',
      jsonb_build_object('device_id', v_row.device_id, 'client_key', p_client_key, 'local_number', v_row.local_number,
        'created_offline_at', v_row.created_offline_at, 'resolved', 'add_to_table', 'event_id', v_added->>'event_id'));
    return jsonb_build_object('ok', true, 'order_id', v_target, 'order_number', v_added->>'order_number',
      'event_id', v_added->>'event_id', 'mode', p_mode);
  end if;

  if p_seat is not null and jsonb_typeof(p_seat) = 'object' then
    v_seat := public.offline_seat_session(p_restaurant_id, p_seat, v_row.id, v_row.created_offline_at);
    if v_seat ? 'code' then
      return jsonb_build_object('ok', false, 'error', v_seat->>'code');
    end if;
    v_session := (v_seat->>'session_id')::uuid;
    p_order := jsonb_set(p_order, '{table_session_id}', to_jsonb(v_session::text));
  else
    v_session := nullif(p_order->>'table_session_id', '')::uuid;
  end if;

  v_order := public.create_order_tx(p_order, p_items);
  update public.offline_submissions
     set status = 'resolved', order_id = v_order.id, server_total = v_order.total, table_session_id = v_session,
         -- Later orders of the same offline seating follow this table.
         seat_key = coalesce(nullif(p_seat->>'seat_key', ''), seat_key),
         resolved_at = now(), resolved_by = p_staff_id
   where id = v_row.id;
  insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
  values (p_restaurant_id, v_order.id, p_staff_id, 'offline_synced',
    jsonb_build_object('device_id', v_row.device_id, 'client_key', p_client_key, 'local_number', v_row.local_number,
      'created_offline_at', v_row.created_offline_at, 'resolved', p_mode));
  return jsonb_build_object('ok', true, 'order_id', v_order.id, 'order_number', v_order.order_number,
    'total', v_order.total, 'mode', p_mode);
end;
$$;
revoke execute on function public.resolve_offline_v2_tx(uuid, text, uuid, text, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- ---------- 5. offline_shift_tx ----------
-- p_action open: p_amount = opening float. close: p_amount = counted cash, p_shift_id = the shift
-- the device meant (the server works out expected cash at close time, after the queued payments
-- and expenses before it were sent).
create or replace function public.offline_shift_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_client_key    text,
  p_device_id     text,
  p_action        text,
  p_amount        numeric,
  p_notes         text,
  p_shift_id      uuid,
  p_offline_at    timestamptz,
  p_local_number  text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sub_id uuid;
  v_row    public.offline_submissions;
  v_res    jsonb;
  v_open   uuid;
  v_kind   text := case p_action when 'open' then 'shift_open' when 'close' then 'shift_close' end;
begin
  if v_kind is null then
    return jsonb_build_object('ok', false, 'error', 'bad_action');
  end if;

  insert into public.offline_submissions
    (restaurant_id, client_key, kind, local_number, staff_id, device_id, status, detail,
     client_total, created_offline_at, shift_id)
  values (p_restaurant_id, p_client_key, v_kind, p_local_number, p_staff_id, nullif(p_device_id, ''), 'synced',
    jsonb_build_object('amount', p_amount, 'notes', p_notes), p_amount, least(coalesce(p_offline_at, now()), now()), p_shift_id)
  on conflict (restaurant_id, client_key) do nothing
  returning id into v_sub_id;

  if v_sub_id is null then
    select * into v_row from public.offline_submissions where restaurant_id = p_restaurant_id and client_key = p_client_key;
    if v_row.kind <> v_kind then
      return jsonb_build_object('ok', false, 'error', 'key_used');
    end if;
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', v_row.status, 'review_code', v_row.review_code,
      'shift_id', v_row.shift_id);
  end if;

  if p_action = 'open' then
    v_res := public.open_shift_tx(p_restaurant_id, p_staff_id, p_amount, p_notes);
    if coalesce((v_res->>'ok')::boolean, false) then
      update public.offline_submissions set shift_id = (v_res->>'shift_id')::uuid where id = v_sub_id;
      return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'synced', 'shift_id', v_res->>'shift_id');
    end if;
    if v_res->>'error' = 'already_open' then
      -- Another device (or the dashboard) opened the shift first: ONE shift, this float is not used.
      select id into v_open from public.shifts where restaurant_id = p_restaurant_id and status = 'open';
      update public.offline_submissions
         set status = 'needs_review', review_code = 'shift_already_open', shift_id = v_open,
             review_reason = 'a shift was already open (another device or the dashboard); this opening float was not used'
       where id = v_sub_id;
      return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'needs_review',
        'review_code', 'shift_already_open', 'shift_id', v_open);
    end if;
  else
    v_res := public.close_shift_tx(p_restaurant_id, p_staff_id, p_shift_id, p_amount, p_notes);
    if coalesce((v_res->>'ok')::boolean, false) then
      update public.offline_submissions set server_total = (v_res->>'expected_cash')::numeric where id = v_sub_id;
      return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'synced', 'shift_id', p_shift_id,
        'expected_cash', v_res->'expected_cash', 'difference', v_res->'difference');
    end if;
    if v_res->>'error' in ('already_closed', 'shift_not_found') then
      update public.offline_submissions
         set status = 'needs_review', review_code = 'shift_already_closed',
             review_reason = 'this shift was already closed (another device or the dashboard); the count was not used'
       where id = v_sub_id;
      return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'needs_review', 'review_code', 'shift_already_closed');
    end if;
  end if;

  -- Refused (not allowed, bad amount): keep no row, so nothing half-done is left behind.
  delete from public.offline_submissions where id = v_sub_id;
  return jsonb_build_object('ok', false, 'error', coalesce(v_res->>'error', 'failed'));
end;
$$;
revoke execute on function public.offline_shift_tx(uuid, uuid, text, text, text, numeric, text, uuid, timestamptz, text) from public, anon, authenticated;

-- ---------- 6. offline_expense_tx ----------
-- p_expense: { expense_date, category_id, description, amount, paid_from } (checked by the route).
create or replace function public.offline_expense_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_client_key    text,
  p_device_id     text,
  p_expense       jsonb,
  p_offline_at    timestamptz,
  p_local_number  text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_sub_id uuid;
  v_row    public.offline_submissions;
  v_cat    uuid := nullif(p_expense->>'category_id', '')::uuid;
  v_id     uuid;
begin
  insert into public.offline_submissions
    (restaurant_id, client_key, kind, local_number, staff_id, device_id, status, detail,
     client_total, created_offline_at)
  values (p_restaurant_id, p_client_key, 'expense', p_local_number, p_staff_id, nullif(p_device_id, ''), 'synced',
    p_expense, (p_expense->>'amount')::numeric, least(coalesce(p_offline_at, now()), now()))
  on conflict (restaurant_id, client_key) do nothing
  returning id into v_sub_id;

  if v_sub_id is null then
    select * into v_row from public.offline_submissions where restaurant_id = p_restaurant_id and client_key = p_client_key;
    if v_row.kind <> 'expense' then
      return jsonb_build_object('ok', false, 'error', 'key_used');
    end if;
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', v_row.status, 'review_code', v_row.review_code,
      'expense_id', v_row.expense_id);
  end if;

  perform 1 from public.expense_categories where id = v_cat and restaurant_id = p_restaurant_id and is_active;
  if not found then
    update public.offline_submissions
       set status = 'needs_review', review_code = 'category_gone',
           review_reason = 'the expense category was removed; add this expense again by hand'
     where id = v_sub_id;
    return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'needs_review', 'review_code', 'category_gone');
  end if;

  insert into public.expenses (restaurant_id, expense_date, category_id, description, amount, paid_from, created_by)
  values (p_restaurant_id, (p_expense->>'expense_date')::date, v_cat, coalesce(p_expense->>'description', ''),
    (p_expense->>'amount')::numeric, p_expense->>'paid_from', p_staff_id)
  returning id into v_id;
  update public.offline_submissions set expense_id = v_id where id = v_sub_id;
  return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'synced', 'expense_id', v_id);
end;
$$;
revoke execute on function public.offline_expense_tx(uuid, uuid, text, text, jsonb, timestamptz, text) from public, anon, authenticated;
