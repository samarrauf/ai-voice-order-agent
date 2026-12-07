-- 0038_refund_method_shift.sql — B9b: a refund goes back the way the money came in.
-- Paste into the Supabase SQL Editor and run once. Safe to run again. Needs 0029 and 0034.
--
-- 1. record_refund_tx (same arguments as 0029): the refund method must be a method the order
--    was paid with, and at most what that method paid minus its own earlier refunds
--    ('method_mismatch' / 'method_overrefund'). So a card payment is never refunded from the
--    cash drawer. A CASH refund with restaurants.require_shift on and no open shift is refused
--    ('shift_required'). The 'refunded' event now carries no_shift (true = the refund is on no shift).
-- 2. cancel_order_tx (same arguments): p_refund_method is one method (it must be the ONLY way
--    the order was paid) or 'original' (each payment goes back its own way, one refund row per
--    method; needed for a split payment). Same shift rule for the cash part. Unknown method = error.
-- 3. order_payments_set_shift trigger: a cash refund with require_shift on and no open shift
--    is refused in the database too (a shift closed a moment before the check).
-- Everything else is unchanged from 0029/0034. Functions: service_role only. No GRANT on tables.

-- ---------- 1. record_refund_tx ----------
create or replace function public.record_refund_tx(
  p_restaurant_id   uuid,
  p_staff_id        uuid,
  p_order_id        uuid,
  p_method          text,
  p_amount          numeric,
  p_reason          text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_order    public.orders;
  v_prior    public.order_payments;
  v_net      numeric(10,2);
  v_status   text;
  v_by_meth  numeric(10,2);
  v_paid_by  text;
  v_require  boolean;
  v_shift_id uuid;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'record_refund_tx: amount must be more than 0';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) = 0 then
    raise exception 'record_refund_tx: reason is required';
  end if;
  if p_idempotency_key is null or char_length(p_idempotency_key) = 0 then
    raise exception 'record_refund_tx: idempotency key is required';
  end if;

  -- Lock the order: refunds at the same moment wait for each other.
  select * into v_order from public.orders
   where id = p_order_id and restaurant_id = p_restaurant_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  select * into v_prior from public.order_payments
   where order_id = p_order_id and idempotency_key = p_idempotency_key;
  if found then
    if v_prior.kind <> 'refund' then
      return jsonb_build_object('ok', false, 'error', 'key_used');
    end if;
    return jsonb_build_object(
      'ok', true, 'duplicate', true,
      'payment_status', v_order.payment_status, 'paid_amount', v_order.paid_amount,
      'refunded_amount', v_order.refunded_amount,
      'refund_amount', v_prior.amount, 'refund_method', v_prior.method
    );
  end if;

  if v_order.status = 'merged' then
    return jsonb_build_object('ok', false, 'error', 'order_merged');
  end if;
  if v_order.paid_amount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'nothing_to_refund');
  end if;
  if v_order.payment_status = 'partial' then
    return jsonb_build_object('ok', false, 'error', 'not_fully_paid');
  end if;
  if p_amount > v_order.paid_amount then
    return jsonb_build_object('ok', false, 'error', 'overrefund');
  end if;

  -- What this method paid, minus its own refunds.
  select coalesce(sum(case when kind = 'payment' then amount else -amount end), 0)
    into v_by_meth
    from public.order_payments
   where order_id = p_order_id and method = p_method;
  if v_by_meth <= 0 then
    select string_agg(m, ', ' order by m) into v_paid_by from (
      select method as m from public.order_payments where order_id = p_order_id
       group by method having sum(case when kind = 'payment' then amount else -amount end) > 0
    ) x;
    return jsonb_build_object('ok', false, 'error', 'method_mismatch', 'paid_by', coalesce(v_paid_by, ''));
  end if;
  if p_amount > v_by_meth then
    return jsonb_build_object('ok', false, 'error', 'method_overrefund', 'method_left', v_by_meth);
  end if;

  -- Cash comes out of the drawer: with require_shift on, an open shift is needed.
  if p_method = 'cash' then
    select require_shift into v_require from public.restaurants where id = p_restaurant_id;
    if coalesce(v_require, false) and not exists (
      select 1 from public.shifts where restaurant_id = p_restaurant_id and status = 'open'
    ) then
      return jsonb_build_object('ok', false, 'error', 'shift_required');
    end if;
  end if;

  insert into public.order_payments
    (restaurant_id, order_id, kind, method, amount, refund_reason, created_by, staff_id, idempotency_key)
  values
    (p_restaurant_id, p_order_id, 'refund', p_method, p_amount, btrim(p_reason), 'dashboard', p_staff_id, p_idempotency_key)
  returning shift_id into v_shift_id;

  v_net := v_order.paid_amount - p_amount;
  v_status := case when v_net = 0 then 'refunded' else 'partially_refunded' end;

  update public.orders
     set paid_amount = v_net,
         refunded_amount = v_order.refunded_amount + p_amount,
         payment_status = v_status
   where id = p_order_id;

  insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
  values (p_restaurant_id, p_order_id, p_staff_id, 'refunded',
    jsonb_build_object('amount', p_amount, 'method', p_method, 'reason', btrim(p_reason),
                       'paid_before', v_order.paid_amount, 'paid_after', v_net,
                       'payment_status_before', v_order.payment_status, 'payment_status_after', v_status,
                       'with_cancel', false, 'no_shift', v_shift_id is null));

  return jsonb_build_object(
    'ok', true, 'duplicate', false,
    'payment_status', v_status, 'paid_amount', v_net,
    'refunded_amount', v_order.refunded_amount + p_amount,
    'refund_amount', p_amount, 'refund_method', p_method
  );
end;
$$;

revoke execute on function public.record_refund_tx(uuid, uuid, uuid, text, numeric, text, text) from public, anon, authenticated;
grant  execute on function public.record_refund_tx(uuid, uuid, uuid, text, numeric, text, text) to service_role;

-- ---------- 2. cancel_order_tx ----------
create or replace function public.cancel_order_tx(
  p_restaurant_id   uuid,
  p_staff_id        uuid,
  p_order_id        uuid,
  p_reason          text,
  p_can_cancel_any  boolean,
  p_refund_method   text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_order    public.orders;
  v_paid     boolean;
  v_refund   numeric(10,2) := 0;
  v_left     numeric(10,2);
  v_part     numeric(10,2);
  v_key      text;
  v_first    boolean := true;
  v_require  boolean;
  v_shift_id uuid;
  v_methods  text[];
  m          record;
begin
  if p_reason is null or char_length(btrim(p_reason)) = 0 then
    raise exception 'cancel_order_tx: reason is required';
  end if;
  if p_refund_method is not null and p_refund_method not in ('cash', 'card', 'online', 'other', 'original') then
    raise exception 'cancel_order_tx: unknown refund method %', p_refund_method;
  end if;

  select * into v_order from public.orders
   where id = p_order_id and restaurant_id = p_restaurant_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'order_not_found');
  end if;

  if v_order.status = 'cancelled' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', 'cancelled',
                              'payment_status', v_order.payment_status, 'refunded', 0);
  end if;
  if v_order.status in ('completed', 'merged') then
    return jsonb_build_object('ok', false, 'error', 'order_closed');
  end if;

  v_paid := v_order.paid_amount > 0 or v_order.refunded_amount > 0
            or exists (select 1 from public.order_payments p where p.order_id = v_order.id);
  if not coalesce(p_can_cancel_any, false) and (v_order.status <> 'new' or v_paid) then
    return jsonb_build_object('ok', false, 'error', 'needs_manager');
  end if;

  if v_order.paid_amount > 0 then
    if p_refund_method is null then
      return jsonb_build_object('ok', false, 'error', 'refund_required', 'paid_amount', v_order.paid_amount);
    end if;
    if p_idempotency_key is not null and exists (
      select 1 from public.order_payments where order_id = v_order.id
         and (idempotency_key = p_idempotency_key or idempotency_key like p_idempotency_key || ':%')
    ) then
      return jsonb_build_object('ok', false, 'error', 'key_used');
    end if;

    -- The methods that still hold money on this order (a-z).
    select coalesce(array_agg(method order by method), '{}') into v_methods from (
      select method from public.order_payments where order_id = v_order.id
       group by method having sum(case when kind = 'payment' then amount else -amount end) > 0
    ) x;
    if p_refund_method <> 'original' and (array_length(v_methods, 1) is distinct from 1 or v_methods[1] <> p_refund_method) then
      return jsonb_build_object('ok', false, 'error', 'method_mismatch', 'paid_by', array_to_string(v_methods, ', '));
    end if;

    if 'cash' = any(v_methods) then
      select require_shift into v_require from public.restaurants where id = p_restaurant_id;
      if coalesce(v_require, false) and not exists (
        select 1 from public.shifts where restaurant_id = p_restaurant_id and status = 'open'
      ) then
        return jsonb_build_object('ok', false, 'error', 'shift_required');
      end if;
    end if;
  end if;

  -- The order row first: a failing refund row rolls the cancel back too.
  update public.orders
     set status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = p_staff_id,
         cancelled_at = now(), updated_at = now()
   where id = v_order.id;

  if v_order.paid_amount > 0 then
    v_left := v_order.paid_amount;
    for m in
      select method, sum(case when kind = 'payment' then amount else -amount end) as net
        from public.order_payments where order_id = v_order.id
       group by method having sum(case when kind = 'payment' then amount else -amount end) > 0
       order by method
    loop
      exit when v_left <= 0;
      v_part := least(m.net, v_left);
      v_key := case when v_first then p_idempotency_key
                    when p_idempotency_key is null then null
                    else p_idempotency_key || ':' || m.method end;
      insert into public.order_payments
        (restaurant_id, order_id, kind, method, amount, refund_reason, created_by, staff_id, idempotency_key)
      values
        (p_restaurant_id, v_order.id, 'refund', m.method, v_part, btrim(p_reason), 'dashboard', p_staff_id, v_key)
      returning shift_id into v_shift_id;
      insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
      values (p_restaurant_id, v_order.id, p_staff_id, 'refunded',
        jsonb_build_object('amount', v_part, 'method', m.method, 'reason', btrim(p_reason),
                           'paid_before', v_order.paid_amount - v_refund, 'paid_after', v_order.paid_amount - v_refund - v_part,
                           'payment_status_before', v_order.payment_status, 'payment_status_after', 'refunded',
                           'with_cancel', true, 'no_shift', v_shift_id is null));
      v_refund := v_refund + v_part;
      v_left := v_left - v_part;
      v_first := false;
    end loop;
    if v_refund <> v_order.paid_amount then
      raise exception 'cancel_order_tx: payments do not add up to the paid amount';
    end if;
    update public.orders
       set paid_amount = 0, refunded_amount = v_order.refunded_amount + v_refund, payment_status = 'refunded'
     where id = v_order.id;
  end if;

  insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
  values (p_restaurant_id, v_order.id, p_staff_id, 'cancelled',
    jsonb_build_object('reason', btrim(p_reason), 'status_before', v_order.status,
                       'payment_status_before', v_order.payment_status,
                       'total', v_order.total, 'refunded', v_refund));

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'status', 'cancelled',
    'payment_status', case when v_refund > 0 then 'refunded' else v_order.payment_status end,
    'refunded', v_refund
  );
end;
$$;

revoke execute on function public.cancel_order_tx(uuid, uuid, uuid, text, boolean, text, text) from public, anon, authenticated;
grant  execute on function public.cancel_order_tx(uuid, uuid, uuid, text, boolean, text, text) to service_role;

-- ---------- 3. trigger backstop: cash refund needs a shift when require_shift is on ----------
create or replace function public.order_payments_set_shift()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_shift_id uuid;
  v_require  boolean;
begin
  if new.shift_id is not null then
    perform 1 from public.shifts
      where id = new.shift_id and restaurant_id = new.restaurant_id and status = 'open'
      for share;
    if not found then
      raise exception 'shift_closed';
    end if;
    return new;
  end if;

  select id into v_shift_id from public.shifts
   where restaurant_id = new.restaurant_id and status = 'open'
   for share;
  if found then
    new.shift_id := v_shift_id;
    return new;
  end if;

  -- No open shift: a payment, or cash going OUT of the drawer, needs one when require_shift is on.
  if new.kind = 'payment' or (new.kind = 'refund' and new.method = 'cash') then
    select require_shift into v_require from public.restaurants where id = new.restaurant_id;
    if coalesce(v_require, false) then
      raise exception 'shift_required';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.order_payments_set_shift() from public, anon, authenticated;
