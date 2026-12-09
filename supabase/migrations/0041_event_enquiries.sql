-- 0041_event_enquiries.sql — D4b: event enquiries from the website's Events page.
-- Paste into the Supabase SQL Editor and run once. Safe to run again.
--
-- DESIGN: an event enquiry is NOT a table booking. It has its own table, `event_enquiries`, because the
-- fields differ (type of event, up to 500 guests, a date but often no time) and because `bookings` is tied to
-- tables, find_free_table and create_booking_tx. Nothing in the booking logic is touched.
--   * restaurants.online_event_enquiries_enabled (default OFF) + a Settings section 'events' (owner only, audited),
--   * event_enquiries (reference E-0001..., one per website enquiry) and event_enquiry_events (who did what, when),
--   * create_event_enquiry_tx (idempotency + limits under advisory locks) and update_event_enquiry_tx (status changes).
-- No GRANT statements (tables are auto-exposed; RLS controls them). Functions: service_role only.

-- ---------- 1. the switch (default OFF) ----------
alter table public.restaurants
  add column if not exists online_event_enquiries_enabled boolean not null default false;

-- ---------- 2. event_enquiries ----------
create sequence if not exists public.event_enquiry_seq start with 1 increment by 1;

create table if not exists public.event_enquiries (
  id              uuid primary key default gen_random_uuid(),
  restaurant_id   uuid not null references public.restaurants(id) on delete cascade,
  reference       text not null unique,
  name            text not null check (char_length(name) between 2 and 80),
  phone           text not null,
  event_type      text not null check (event_type in ('Corporate gathering', 'Birthday', 'Bridal shower', 'Anniversary', 'Other')),
  event_date      date not null,
  event_time      time,
  guests          integer not null check (guests between 1 and 500),
  message         text check (message is null or char_length(message) <= 1000),
  status          text not null default 'new'
                    check (status in ('new', 'contacted', 'confirmed', 'declined', 'cancelled')),
  staff_note      text check (staff_note is null or char_length(staff_note) <= 300),
  decline_reason  text check (decline_reason is null or char_length(decline_reason) <= 200),
  handled_by      uuid references public.staff_accounts(id) on delete set null,
  handled_at      timestamptz,
  source          text not null default 'website' check (source in ('website')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  ip_hash         text,
  created_at      timestamptz not null default now(),
  unique (restaurant_id, idempotency_key)
);

create index if not exists event_enquiries_inbox_idx on public.event_enquiries (restaurant_id, status, event_date);
create index if not exists event_enquiries_phone_idx on public.event_enquiries (restaurant_id, phone, created_at desc);
create index if not exists event_enquiries_ip_idx    on public.event_enquiries (ip_hash, created_at desc);

-- Every status change: who, when, from what to what.
create table if not exists public.event_enquiry_events (
  id            uuid primary key default gen_random_uuid(),
  enquiry_id    uuid not null references public.event_enquiries(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  staff_id      uuid references public.staff_accounts(id) on delete set null,
  username      text,
  action        text not null check (action in ('contacted', 'confirm', 'decline', 'cancel')),
  from_status   text not null,
  to_status     text not null,
  note          text,
  created_at    timestamptz not null default now()
);
create index if not exists event_enquiry_events_idx on public.event_enquiry_events (enquiry_id, created_at);

-- RLS on, no policies: like online_orders, only the server (service role) reads or writes them.
alter table public.event_enquiries       enable row level security;
alter table public.event_enquiry_events  enable row level security;

-- ---------- 3. create_event_enquiry_tx ----------
-- p_enquiry: restaurant_id, name, phone (normalized), event_type, event_date, event_time?, guests, message?,
-- idempotency_key, ip_hash?. The route has already checked every field; the table checks are the last line.
-- Limits (under advisory locks so two parallel taps cannot both slip through):
--   5 enquiries per IP in 10 minutes, 3 per phone (same restaurant) in 24 hours.
create or replace function public.create_event_enquiry_tx(p_enquiry jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rid   uuid := (p_enquiry->>'restaurant_id')::uuid;
  v_phone text := p_enquiry->>'phone';
  v_ip    text := nullif(p_enquiry->>'ip_hash', '');
  v_key   text := p_enquiry->>'idempotency_key';
  v_row   public.event_enquiries;
begin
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
    restaurant_id, reference, name, phone, event_type, event_date, event_time, guests, message, idempotency_key, ip_hash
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
    v_ip
  )
  returning * into v_row;

  return jsonb_build_object('ok', true, 'duplicate', false, 'enquiry', to_jsonb(v_row));
end;
$$;

revoke execute on function public.create_event_enquiry_tx(jsonb) from public, anon, authenticated;
grant  execute on function public.create_event_enquiry_tx(jsonb) to service_role;

-- ---------- 4. update_event_enquiry_tx ----------
-- ONE transaction: lock the row, check the staff member is an active account of THIS restaurant and the
-- move is allowed, save it and write the audit row. Which ROLE may confirm / decline / cancel is decided in
-- code (lib/permissions.ts), not here.
--   contacted : new -> contacted
--   confirm   : new | contacted -> confirmed   (note optional)
--   decline   : new | contacted -> declined    (reason required)
--   cancel    : new | contacted | confirmed -> cancelled (note optional)
create or replace function public.update_event_enquiry_tx(
  p_restaurant_id uuid,
  p_staff_id      uuid,
  p_id            uuid,
  p_action        text,
  p_note          text,
  p_reason        text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_username text;
  v_active   boolean;
  v_row      public.event_enquiries;
  v_to       text;
  v_from     text;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_reason   text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select username, is_active into v_username, v_active
    from public.staff_accounts
   where id = p_staff_id and restaurant_id = p_restaurant_id;
  if not found or not v_active then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;
  if p_action not in ('contacted', 'confirm', 'decline', 'cancel') then
    return jsonb_build_object('ok', false, 'error', 'bad_action');
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    return jsonb_build_object('ok', false, 'error', 'note_too_long');
  end if;
  if p_action = 'decline' and (v_reason is null or char_length(v_reason) < 3 or char_length(v_reason) > 200) then
    return jsonb_build_object('ok', false, 'error', 'reason_required');
  end if;

  select * into v_row from public.event_enquiries
   where id = p_id and restaurant_id = p_restaurant_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  v_to := case p_action
    when 'contacted' then case when v_row.status = 'new' then 'contacted' end
    when 'confirm'   then case when v_row.status in ('new', 'contacted') then 'confirmed' end
    when 'decline'   then case when v_row.status in ('new', 'contacted') then 'declined' end
    when 'cancel'    then case when v_row.status in ('new', 'contacted', 'confirmed') then 'cancelled' end
  end;
  if v_to is null then
    return jsonb_build_object('ok', false, 'error', 'bad_transition', 'status', v_row.status);
  end if;

  v_from := v_row.status;
  update public.event_enquiries set
    status         = v_to,
    staff_note     = coalesce(v_note, staff_note),
    decline_reason = case when p_action = 'decline' then v_reason else decline_reason end,
    handled_by     = p_staff_id,
    handled_at     = now()
  where id = v_row.id
  returning * into v_row;

  insert into public.event_enquiry_events (enquiry_id, restaurant_id, staff_id, username, action, from_status, to_status, note)
  values (v_row.id, p_restaurant_id, p_staff_id, v_username, p_action,
          v_from, v_to,
          coalesce(v_reason, v_note));

  return jsonb_build_object('ok', true, 'status', v_to, 'reference', v_row.reference);
end;
$$;

revoke execute on function public.update_event_enquiry_tx(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant  execute on function public.update_event_enquiry_tx(uuid, uuid, uuid, text, text, text) to service_role;

-- ---------- 5. update_restaurant_settings_tx: new section 'events' ----------
-- Same as 0040 plus the 'events' section (the one switch above). Everything else unchanged.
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
    when 'events'   then array['online_event_enquiries_enabled']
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
      online_event_enquiries_enabled = case when v_changes ? 'online_event_enquiries_enabled' then (p_values ->> 'online_event_enquiries_enabled')::boolean else online_event_enquiries_enabled end,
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
