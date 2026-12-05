-- 0034_shifts_cash_drawer.sql
-- B6: shifts and cash drawer. Paste into the Supabase SQL Editor and run once. Safe to run again. Needs 0033.
--
-- 1. shifts: one row per cash-drawer shift (opening float, counted cash, expected cash, difference).
--    A restaurant can have only ONE open shift (partial unique index), so two people opening a shift
--    at the same moment cannot both win. A closed shift can never be changed again.
-- 2. order_payments.shift_id (null): a trigger fills it from the restaurant's open shift on every
--    insert (payments AND refunds, including the cancel/refund functions of 0029 unchanged).
--    With restaurants.require_shift = true a payment (not a refund) with no open shift is refused
--    ('shift_required'). A payment can never be put on a closed shift or another restaurant's shift.
-- 3. restaurants.require_shift (boolean, default false), owner-editable: section 'shifts' added to
--    update_restaurant_settings_tx (everything else is unchanged from 0032).
-- 4. Functions (service_role only): shift_totals (the one place expected cash is worked out),
--    open_shift_tx, close_shift_tx.
--
-- Expected cash = opening float + cash payments - cash refunds - cash expenses (paid_from = drawer_cash,
-- not voided, created during the shift). Card/online/other are totalled apart: they are not in the drawer.
-- difference = counted - expected (minus = short, plus = over).
-- RLS ON, no policies (only the server's service key reads or writes). No GRANT on tables.

-- ---------- 1. shifts ----------
create table if not exists public.shifts (
  id             uuid primary key default gen_random_uuid(),
  restaurant_id  uuid not null references public.restaurants(id) on delete cascade,
  opened_by      uuid references public.staff_accounts(id) on delete set null,
  opened_at      timestamptz not null default now(),
  opening_float  numeric(10,2) not null default 0 check (opening_float >= 0),
  closed_by      uuid references public.staff_accounts(id) on delete set null,
  closed_at      timestamptz,
  counted_cash   numeric(10,2) check (counted_cash is null or counted_cash >= 0),
  expected_cash  numeric(10,2),
  difference     numeric(10,2),
  notes          text check (notes is null or char_length(notes) <= 500),
  status         text not null default 'open' check (status in ('open', 'closed')),
  -- Snapshot of the totals at the moment of closing (the Z-report prints from this).
  totals         jsonb,
  created_at     timestamptz not null default now(),
  constraint shifts_id_restaurant_key unique (id, restaurant_id),
  constraint shifts_closed_fields_check check (
    (status = 'open' and closed_at is null and counted_cash is null and expected_cash is null and difference is null)
    or
    (status = 'closed' and closed_at is not null and counted_cash is not null and expected_cash is not null and difference is not null)
  )
);

-- Only one open shift per restaurant.
create unique index if not exists shifts_one_open_per_restaurant
  on public.shifts (restaurant_id) where status = 'open';
create index if not exists shifts_restaurant_opened_idx on public.shifts (restaurant_id, opened_at desc);

alter table public.shifts enable row level security;
-- Deliberately no policies.

-- A closed shift is final (updates refused; deleting a whole restaurant still cascades).
create or replace function public.shifts_guard()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status = 'closed' then
    -- The one allowed change: a deleted staff account sets opened_by / closed_by to null.
    if (to_jsonb(new) - 'opened_by' - 'closed_by') = (to_jsonb(old) - 'opened_by' - 'closed_by')
       and (new.opened_by is null or new.opened_by = old.opened_by)
       and (new.closed_by is null or new.closed_by = old.closed_by) then
      return new;
    end if;
    raise exception 'shift_closed';
  end if;
  if new.restaurant_id <> old.restaurant_id then
    raise exception 'shift_restaurant_locked';
  end if;
  return new;
end;
$$;
revoke execute on function public.shifts_guard() from public, anon, authenticated;

drop trigger if exists shifts_guard_trg on public.shifts;
create trigger shifts_guard_trg before update on public.shifts
  for each row execute function public.shifts_guard();

-- ---------- 2. restaurants.require_shift, order_payments.shift_id ----------
alter table public.restaurants
  add column if not exists require_shift boolean not null default false;

alter table public.order_payments
  add column if not exists shift_id uuid references public.shifts(id);
create index if not exists order_payments_shift_idx on public.order_payments (shift_id) where shift_id is not null;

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
    -- An explicit shift must be this restaurant's own and still open.
    perform 1 from public.shifts
      where id = new.shift_id and restaurant_id = new.restaurant_id and status = 'open'
      for share;
    if not found then
      raise exception 'shift_closed';
    end if;
    return new;
  end if;

  -- FOR SHARE: closing a shift (FOR UPDATE) waits for payments already in flight, so a payment
  -- is either in the closed shift's totals or sees no open shift. Never lost in between.
  select id into v_shift_id from public.shifts
   where restaurant_id = new.restaurant_id and status = 'open'
   for share;
  if found then
    new.shift_id := v_shift_id;
    return new;
  end if;

  if new.kind = 'payment' then
    select require_shift into v_require from public.restaurants where id = new.restaurant_id;
    if coalesce(v_require, false) then
      raise exception 'shift_required';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.order_payments_set_shift() from public, anon, authenticated;

drop trigger if exists order_payments_set_shift_trg on public.order_payments;
create trigger order_payments_set_shift_trg before insert on public.order_payments
  for each row execute function public.order_payments_set_shift();

-- ---------- 3. shift_totals ----------
-- The ONE place expected cash is worked out (live view and closing both use it).
-- Expenses count from opened_at to closed_at (now() while the shift is open).
create or replace function public.shift_totals(p_restaurant_id uuid, p_shift_id uuid)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_shift   public.shifts;
  v_until   timestamptz;
  v_cash_in numeric(10,2);
  v_cash_rf numeric(10,2);
  v_exp     numeric(10,2);
  v_expected numeric(10,2);
  v_methods jsonb;
begin
  select * into v_shift from public.shifts where id = p_shift_id and restaurant_id = p_restaurant_id;
  if not found then
    return null;
  end if;
  v_until := coalesce(v_shift.closed_at, now());

  select coalesce(sum(amount) filter (where kind = 'payment' and method = 'cash'), 0),
         coalesce(sum(amount) filter (where kind = 'refund'  and method = 'cash'), 0)
    into v_cash_in, v_cash_rf
    from public.order_payments where shift_id = p_shift_id;

  select coalesce(sum(amount), 0) into v_exp
    from public.expenses
   where restaurant_id = p_restaurant_id and paid_from = 'drawer_cash' and voided_at is null
     and created_at >= v_shift.opened_at and created_at <= v_until;

  v_expected := v_shift.opening_float + v_cash_in - v_cash_rf - v_exp;

  select coalesce(jsonb_object_agg(m.method, jsonb_build_object('payments', m.paid, 'refunds', m.refunded, 'net', m.paid - m.refunded)), '{}'::jsonb)
    into v_methods
    from (
      select method,
             coalesce(sum(amount) filter (where kind = 'payment'), 0) as paid,
             coalesce(sum(amount) filter (where kind = 'refund'), 0)  as refunded
        from public.order_payments where shift_id = p_shift_id
       group by method
    ) m;

  return jsonb_build_object(
    'opening_float', v_shift.opening_float,
    'cash_payments', v_cash_in,
    'cash_refunds', v_cash_rf,
    'drawer_expenses', v_exp,
    'expected_cash', v_expected,
    'methods', v_methods,
    'payment_count', (select count(*) from public.order_payments where shift_id = p_shift_id and kind = 'payment'),
    'refund_count', (select count(*) from public.order_payments where shift_id = p_shift_id and kind = 'refund')
  );
end;
$$;
revoke execute on function public.shift_totals(uuid, uuid) from public, anon, authenticated;
grant  execute on function public.shift_totals(uuid, uuid) to service_role;

-- ---------- 4. open_shift_tx ----------
create or replace function public.open_shift_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_opening_float numeric,
  p_notes         text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_active boolean;
  v_id     uuid;
begin
  if p_opening_float is null or p_opening_float < 0 then
    return jsonb_build_object('ok', false, 'error', 'bad_float');
  end if;
  select is_active into v_active from public.staff_accounts
   where id = p_staff_id and restaurant_id = p_restaurant_id;
  if not found or not v_active then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;

  begin
    insert into public.shifts (restaurant_id, opened_by, opening_float, notes)
    values (p_restaurant_id, p_staff_id, p_opening_float, nullif(btrim(coalesce(p_notes, '')), ''))
    returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'already_open');
  end;

  return jsonb_build_object('ok', true, 'shift_id', v_id);
end;
$$;
revoke execute on function public.open_shift_tx(uuid, uuid, numeric, text) from public, anon, authenticated;
grant  execute on function public.open_shift_tx(uuid, uuid, numeric, text) to service_role;

-- ---------- 5. close_shift_tx ----------
-- Only an active owner/manager of this restaurant. Locks the shift (waits for payments in flight),
-- works out expected cash and the difference, and saves them with a snapshot of the totals.
create or replace function public.close_shift_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_shift_id      uuid,
  p_counted_cash  numeric,
  p_notes         text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_role     text;
  v_active   boolean;
  v_shift    public.shifts;
  v_totals   jsonb;
  v_expected numeric(10,2);
  v_diff     numeric(10,2);
begin
  if p_counted_cash is null or p_counted_cash < 0 then
    return jsonb_build_object('ok', false, 'error', 'bad_counted');
  end if;
  select role, is_active into v_role, v_active from public.staff_accounts
   where id = p_staff_id and restaurant_id = p_restaurant_id;
  if not found or not v_active or v_role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;

  select * into v_shift from public.shifts
   where id = p_shift_id and restaurant_id = p_restaurant_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'shift_not_found');
  end if;
  if v_shift.status = 'closed' then
    return jsonb_build_object('ok', false, 'error', 'already_closed');
  end if;

  v_totals   := public.shift_totals(p_restaurant_id, p_shift_id);
  v_expected := (v_totals ->> 'expected_cash')::numeric;
  v_diff     := p_counted_cash - v_expected;

  update public.shifts
     set status = 'closed', closed_by = p_staff_id, closed_at = now(),
         counted_cash = p_counted_cash, expected_cash = v_expected, difference = v_diff,
         notes = case when nullif(btrim(coalesce(p_notes, '')), '') is null then notes
                      else nullif(btrim(p_notes), '') end,
         totals = v_totals
   where id = p_shift_id;

  return jsonb_build_object('ok', true, 'shift_id', p_shift_id, 'expected_cash', v_expected,
                            'counted_cash', p_counted_cash, 'difference', v_diff);
end;
$$;
revoke execute on function public.close_shift_tx(uuid, uuid, uuid, numeric, text) from public, anon, authenticated;
grant  execute on function public.close_shift_tx(uuid, uuid, uuid, numeric, text) to service_role;

-- ---------- 6. update_restaurant_settings_tx: new section 'shifts' ----------
create or replace function public.update_restaurant_settings_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_section       text,
  p_values        jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_username text;
  v_role     text;
  v_active   boolean;
  v_allowed  text[];
  v_key      text;
  v_current  jsonb;
  v_changes  jsonb := '{}'::jsonb;
begin
  -- 1. Who is saving: an active owner of THIS restaurant.
  select username, role, is_active into v_username, v_role, v_active
    from public.staff_accounts
   where id = p_staff_id and restaurant_id = p_restaurant_id;
  if not found or not v_active or v_role <> 'owner' then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;

  -- 2. Which fields this section may change (currency and timezone are in none of them).
  v_allowed := case p_section
    when 'profile'  then array['name', 'tagline', 'parent_group_name', 'phone', 'whatsapp_number', 'address_line',
                               'city', 'postcode', 'website_url', 'instagram_handle', 'facebook_url', 'receipt_footer_note']
    when 'money'    then array['delivery_fee', 'min_order_value', 'tax_rate_percent', 'service_charge_percent',
                               'service_charge_applies_to', 'max_discount_percent']
    when 'orders'   then array['is_accepting_orders']
    when 'theme'    then array['theme_primary', 'theme_accent', 'theme_secondary', 'theme_background', 'theme_text']
    when 'messages' then array['google_review_url', 'thankyou_template']
    when 'reports'  then array['business_day_start']
    when 'shifts'   then array['require_shift']
    else null
  end;
  if v_allowed is null then
    return jsonb_build_object('ok', false, 'error', 'bad_section');
  end if;
  if p_values is null or jsonb_typeof(p_values) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'bad_values');
  end if;
  for v_key in select jsonb_object_keys(p_values) loop
    if not (v_key = any (v_allowed)) then
      return jsonb_build_object('ok', false, 'error', 'bad_field', 'field', v_key);
    end if;
  end loop;

  -- 3. Lock the restaurant row (two owners saving together take turns) and see what really changes.
  select to_jsonb(r) into v_current from public.restaurants r where r.id = p_restaurant_id for update;
  if v_current is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if p_section = 'messages' then
    -- These two live in restaurant_messages (no row yet = both null).
    select jsonb_build_object('google_review_url', m.google_review_url, 'thankyou_template', m.thankyou_template)
      into v_current
      from public.restaurant_messages m where m.restaurant_id = p_restaurant_id;
    v_current := coalesce(v_current, jsonb_build_object('google_review_url', null, 'thankyou_template', null));
  end if;
  for v_key in select jsonb_object_keys(p_values) loop
    if coalesce(v_current -> v_key, 'null'::jsonb) is distinct from coalesce(p_values -> v_key, 'null'::jsonb) then
      v_changes := v_changes || jsonb_build_object(
        v_key, jsonb_build_object('from', v_current -> v_key, 'to', p_values -> v_key));
    end if;
  end loop;
  if v_changes = '{}'::jsonb then
    return jsonb_build_object('ok', true, 'changed', '[]'::jsonb);
  end if;

  -- 4. Save the changed fields (a field that did not change keeps its value).
  if p_section = 'messages' then
    insert into public.restaurant_messages as m (restaurant_id, google_review_url, thankyou_template, updated_at)
    values (
      p_restaurant_id,
      case when v_changes ? 'google_review_url' then p_values ->> 'google_review_url' else null end,
      case when v_changes ? 'thankyou_template' then p_values ->> 'thankyou_template' else null end,
      now())
    on conflict (restaurant_id) do update set
      google_review_url = case when v_changes ? 'google_review_url' then p_values ->> 'google_review_url' else m.google_review_url end,
      thankyou_template = case when v_changes ? 'thankyou_template' then p_values ->> 'thankyou_template' else m.thankyou_template end,
      updated_at        = now();
  else
    update public.restaurants set
      name                      = case when v_changes ? 'name' then p_values ->> 'name' else name end,
      tagline                   = case when v_changes ? 'tagline' then p_values ->> 'tagline' else tagline end,
      parent_group_name         = case when v_changes ? 'parent_group_name' then p_values ->> 'parent_group_name' else parent_group_name end,
      phone                     = case when v_changes ? 'phone' then p_values ->> 'phone' else phone end,
      whatsapp_number           = case when v_changes ? 'whatsapp_number' then p_values ->> 'whatsapp_number' else whatsapp_number end,
      address_line              = case when v_changes ? 'address_line' then p_values ->> 'address_line' else address_line end,
      city                      = case when v_changes ? 'city' then p_values ->> 'city' else city end,
      postcode                  = case when v_changes ? 'postcode' then p_values ->> 'postcode' else postcode end,
      website_url               = case when v_changes ? 'website_url' then p_values ->> 'website_url' else website_url end,
      instagram_handle          = case when v_changes ? 'instagram_handle' then p_values ->> 'instagram_handle' else instagram_handle end,
      facebook_url              = case when v_changes ? 'facebook_url' then p_values ->> 'facebook_url' else facebook_url end,
      receipt_footer_note       = case when v_changes ? 'receipt_footer_note' then p_values ->> 'receipt_footer_note' else receipt_footer_note end,
      delivery_fee              = case when v_changes ? 'delivery_fee' then (p_values ->> 'delivery_fee')::numeric else delivery_fee end,
      min_order_value           = case when v_changes ? 'min_order_value' then (p_values ->> 'min_order_value')::numeric else min_order_value end,
      tax_rate_percent          = case when v_changes ? 'tax_rate_percent' then (p_values ->> 'tax_rate_percent')::numeric else tax_rate_percent end,
      service_charge_percent    = case when v_changes ? 'service_charge_percent' then (p_values ->> 'service_charge_percent')::numeric else service_charge_percent end,
      service_charge_applies_to = case when v_changes ? 'service_charge_applies_to' then p_values ->> 'service_charge_applies_to' else service_charge_applies_to end,
      max_discount_percent      = case when v_changes ? 'max_discount_percent' then (p_values ->> 'max_discount_percent')::numeric else max_discount_percent end,
      business_day_start        = case when v_changes ? 'business_day_start' then (p_values ->> 'business_day_start')::time else business_day_start end,
      require_shift             = case when v_changes ? 'require_shift' then (p_values ->> 'require_shift')::boolean else require_shift end,
      is_accepting_orders       = case when v_changes ? 'is_accepting_orders' then (p_values ->> 'is_accepting_orders')::boolean else is_accepting_orders end,
      theme_primary             = case when v_changes ? 'theme_primary' then p_values ->> 'theme_primary' else theme_primary end,
      theme_accent              = case when v_changes ? 'theme_accent' then p_values ->> 'theme_accent' else theme_accent end,
      theme_secondary           = case when v_changes ? 'theme_secondary' then p_values ->> 'theme_secondary' else theme_secondary end,
      theme_background          = case when v_changes ? 'theme_background' then p_values ->> 'theme_background' else theme_background end,
      theme_text                = case when v_changes ? 'theme_text' then p_values ->> 'theme_text' else theme_text end
    where id = p_restaurant_id;
  end if;

  -- 5. The audit row, in the same transaction: if this insert fails, the save above is undone too.
  insert into public.settings_audit (restaurant_id, staff_id, username, section, changes)
  values (p_restaurant_id, p_staff_id, v_username, p_section, v_changes);

  return jsonb_build_object(
    'ok', true,
    'changed', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(v_changes) as k));
end;
$$;

-- Only the server (service key) calls this, as in 0020.
revoke execute on function public.update_restaurant_settings_tx(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant  execute on function public.update_restaurant_settings_tx(uuid, uuid, text, jsonb) to service_role;
