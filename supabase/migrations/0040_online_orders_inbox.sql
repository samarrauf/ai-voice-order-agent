-- 0040_online_orders_inbox.sql — D2: the POS inbox for website orders (accept / reject) and the
-- owner's "Online ordering" settings section.
-- Paste into the Supabase SQL Editor and run once. Requires 0001 to 0039. Safe to run again.
--
-- What changes:
--   1. online_orders: who rejected it, the reason code and an optional note.
--   2. orders.online_order_number: the W- number the customer was given, kept on the POS order.
--   3. accept_online_order_tx: ONE transaction that locks the website order, makes the POS order
--      (create_order_tx, or add_items_to_order_tx for "add to this table's running bill") and marks
--      the website order 'accepted' with a link to it. If any step fails, nothing is saved.
--      Two staff pressing Accept together: the second waits for the row lock, then sees 'accepted'.
--   4. reject_online_order_tx: same lock, reason required ('other' needs a note).
--   5. update_restaurant_settings_tx: new section 'online' (the five switches from 0039).
-- Nothing else is changed. The customer's total is the D1 snapshot: prices are never worked out again here.
-- No GRANT on tables (auto exposed; RLS controls them). Functions: service_role only.

-- ---------- 1. online_orders: reject details ----------
alter table public.online_orders
  add column if not exists rejected_by uuid references public.staff_accounts(id) on delete set null,
  add column if not exists reject_note text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'online_orders_reject_note_len') then
    alter table public.online_orders
      add constraint online_orders_reject_note_len check (reject_note is null or char_length(reject_note) <= 200);
  end if;
end $$;

-- The inbox's "today" tabs read by restaurant + created_at (online_orders_inbox_idx from 0039 covers it).

-- ---------- 2. orders.online_order_number ----------
alter table public.orders
  add column if not exists online_order_number text;

create index if not exists orders_online_number_idx
  on public.orders (restaurant_id, online_order_number) where online_order_number is not null;

-- ---------- 3. accept_online_order_tx ----------
-- p_table_id: dine-in only; null = the table the customer chose. Another table may be chosen by staff.
-- p_add: null = make a new POS order. Or { order_id, expected_subtotal, bill } = add the items to that
--        dine-in order's running bill (the B4a2 path, add_items_to_order_tx); the route works out `bill`.
create or replace function public.accept_online_order_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_online_id     uuid,
  p_table_id      uuid,
  p_add           jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row      public.online_orders;
  v_table    uuid;
  v_active   boolean;
  v_session  uuid;
  v_order    public.orders;
  v_added    jsonb;
  v_order_id uuid;
  v_number   text;
  v_event    uuid;
  v_mode     text;
begin
  perform 1 from public.staff_accounts
   where id = p_staff_id and restaurant_id = p_restaurant_id and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;

  -- The lock: a second Accept (or a Reject) on the same order waits here, then sees the new status.
  select * into v_row from public.online_orders
   where id = p_online_id and restaurant_id = p_restaurant_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_row.status <> 'pending_approval' then
    return jsonb_build_object('ok', false, 'error', 'already_handled', 'status', v_row.status, 'order_id', v_row.order_id);
  end if;
  if v_row.expires_at <= now() then
    update public.online_orders set status = 'expired' where id = v_row.id;
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;

  if p_add is not null then
    -- Add to a running dine-in bill. add_items_to_order_tx locks that order and refuses a paid,
    -- closed or changed bill; it changes nothing when it refuses.
    if v_row.order_type <> 'dine_in' then
      return jsonb_build_object('ok', false, 'error', 'not_dine_in');
    end if;
    v_added := public.add_items_to_order_tx(
      p_restaurant_id, p_staff_id, (p_add->>'order_id')::uuid, v_row.items,
      (p_add->>'expected_subtotal')::numeric, p_add->'bill');
    if not coalesce((v_added->>'ok')::boolean, false) then
      return v_added;
    end if;
    v_order_id := (v_added->>'order_id')::uuid;
    v_number   := v_added->>'order_number';
    v_event    := (v_added->>'event_id')::uuid;
    v_mode     := 'added_to_bill';
    update public.orders set online_order_number = coalesce(online_order_number, v_row.order_number)
     where id = v_order_id;
  else
    if v_row.order_type = 'dine_in' then
      v_table := coalesce(p_table_id, v_row.table_id);
      select is_active into v_active from public.restaurant_tables
       where id = v_table and restaurant_id = p_restaurant_id;
      if not found or not v_active then
        return jsonb_build_object('ok', false, 'error', 'table_gone');
      end if;
      -- Somebody is already at this table: staff choose (add to that bill, or another table).
      perform 1 from public.table_sessions where table_id = v_table and cleared_at is null;
      if found then
        return jsonb_build_object('ok', false, 'error', 'table_busy', 'table_id', v_table);
      end if;
      begin
        insert into public.table_sessions (restaurant_id, table_id, party_size, source)
        values (p_restaurant_id, v_table, 1, 'walk_in')
        returning id into v_session;
      exception when unique_violation then
        -- Seated by someone else this very moment (one open session per table, 0009).
        return jsonb_build_object('ok', false, 'error', 'table_busy', 'table_id', v_table);
      end;
    end if;

    -- The customer's total, exactly as shown on the website (D1 snapshot). Paid in cash at the restaurant
    -- or on delivery: payment is taken later on the POS as for any other order.
    v_order := public.create_order_tx(
      jsonb_build_object(
        'restaurant_id', p_restaurant_id,
        'call_id', null,
        'fulfilment_type', case when v_row.order_type = 'delivery' then 'delivery' else 'pickup' end,
        'customer_name', v_row.customer_name,
        'customer_phone', v_row.customer_phone,
        'delivery_address', v_row.delivery_address,
        'delivery_postcode', null,
        'subtotal', v_row.subtotal,
        'delivery_fee', v_row.delivery_fee,
        'discount_type', 'none',
        'discount_value', 0,
        'discount_amount', 0,
        'service_charge_amount', v_row.service_charge_amount,
        'tax_amount', v_row.tax_amount,
        'rounding_amount', v_row.rounding_amount,
        'total', v_row.total,
        'payment_method', 'cash',
        'notes', v_row.notes,
        'source', 'website',
        'table_session_id', v_session
      ),
      v_row.items
    );
    update public.orders set online_order_number = v_row.order_number where id = v_order.id;
    v_order_id := v_order.id;
    v_number   := v_order.order_number;
    v_mode     := 'new_order';
  end if;

  update public.online_orders
     set status      = 'accepted',
         approved_at = now(),
         approved_by = p_staff_id,
         order_id    = v_order_id
   where id = v_row.id;

  insert into public.order_events (restaurant_id, order_id, staff_id, event, detail)
  values (
    p_restaurant_id, v_order_id, p_staff_id, 'online_accepted',
    jsonb_build_object(
      'online_order_id', v_row.id,
      'online_order_number', v_row.order_number,
      'mode', v_mode,
      'table_id', coalesce(v_table, v_row.table_id),
      'total', v_row.total
    )
  );

  return jsonb_build_object(
    'ok', true, 'mode', v_mode, 'order_id', v_order_id, 'order_number', v_number,
    'online_order_number', v_row.order_number, 'addition_event_id', v_event, 'table_session_id', v_session
  );
end;
$$;

revoke execute on function public.accept_online_order_tx(uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant  execute on function public.accept_online_order_tx(uuid, uuid, uuid, uuid, jsonb) to service_role;

-- ---------- 4. reject_online_order_tx ----------
create or replace function public.reject_online_order_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_online_id     uuid,
  p_reason        text,
  p_note          text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row  public.online_orders;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_reason is null or p_reason not in ('item_unavailable', 'restaurant_closed', 'outside_area', 'fake_order', 'other') then
    return jsonb_build_object('ok', false, 'error', 'bad_reason');
  end if;
  if p_reason = 'other' and v_note is null then
    return jsonb_build_object('ok', false, 'error', 'note_required');
  end if;
  if v_note is not null and char_length(v_note) > 200 then
    return jsonb_build_object('ok', false, 'error', 'bad_reason');
  end if;

  perform 1 from public.staff_accounts
   where id = p_staff_id and restaurant_id = p_restaurant_id and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;

  select * into v_row from public.online_orders
   where id = p_online_id and restaurant_id = p_restaurant_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_row.status <> 'pending_approval' then
    return jsonb_build_object('ok', false, 'error', 'already_handled', 'status', v_row.status, 'order_id', v_row.order_id);
  end if;
  if v_row.expires_at <= now() then
    update public.online_orders set status = 'expired' where id = v_row.id;
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;

  update public.online_orders
     set status          = 'rejected',
         rejected_at     = now(),
         rejected_by     = p_staff_id,
         rejected_reason = p_reason,
         reject_note     = v_note
   where id = v_row.id;

  return jsonb_build_object('ok', true, 'online_order_number', v_row.order_number);
end;
$$;

revoke execute on function public.reject_online_order_tx(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant  execute on function public.reject_online_order_tx(uuid, uuid, uuid, text, text) to service_role;

-- ---------- 5. update_restaurant_settings_tx: new section 'online' ----------
-- Same as 0034 plus the 'online' section (the five D1 columns). Everything else unchanged.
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
    when 'online'   then array['online_ordering_enabled', 'online_dine_in_enabled', 'online_pickup_enabled',
                               'online_delivery_enabled', 'online_min_order']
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
      online_ordering_enabled   = case when v_changes ? 'online_ordering_enabled' then (p_values ->> 'online_ordering_enabled')::boolean else online_ordering_enabled end,
      online_dine_in_enabled    = case when v_changes ? 'online_dine_in_enabled' then (p_values ->> 'online_dine_in_enabled')::boolean else online_dine_in_enabled end,
      online_pickup_enabled     = case when v_changes ? 'online_pickup_enabled' then (p_values ->> 'online_pickup_enabled')::boolean else online_pickup_enabled end,
      online_delivery_enabled   = case when v_changes ? 'online_delivery_enabled' then (p_values ->> 'online_delivery_enabled')::boolean else online_delivery_enabled end,
      online_min_order          = case when v_changes ? 'online_min_order' then (p_values ->> 'online_min_order')::numeric else online_min_order end,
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

revoke execute on function public.update_restaurant_settings_tx(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant  execute on function public.update_restaurant_settings_tx(uuid, uuid, text, jsonb) to service_role;
