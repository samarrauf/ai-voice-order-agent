-- 0043_whatsapp_agent.sql — W1: WhatsApp Cloud API webhook storage (flag OFF by default).
-- Paste into the Supabase SQL Editor and run once. Safe to run again.
--
-- DESIGN: the existing Conversations tab is only a placeholder (no tables behind it), so there was nothing
-- to reuse: two new server-only tables are added.
--   * whatsapp_numbers  : which Meta phone_number_id belongs to which restaurant (W1: only Meta's free TEST number).
--   * whatsapp_messages : every inbound/outbound message. UNIQUE wa_message_id = idempotency (Meta retries).
--   * restaurants.whatsapp_agent_enabled : master switch, default OFF. No restaurant is turned on here.
-- W1b will build the Conversations tab by reading whatsapp_messages grouped by contact_phone (server-side, staff session).
-- RLS ON, NO policies: only the service role (server) can touch these tables. No GRANT statements.
-- Nothing existing changes except one new column with default false. No functions.

alter table public.restaurants
  add column if not exists whatsapp_agent_enabled boolean not null default false;

create table if not exists public.whatsapp_numbers (
  id               uuid primary key default gen_random_uuid(),
  restaurant_id    uuid not null references public.restaurants(id) on delete cascade,
  phone_number_id  text not null unique,           -- Meta's ID, NOT the phone number
  display_number   text,
  label            text,
  is_test          boolean not null default true,
  active           boolean not null default true,
  created_at       timestamptz not null default now()
);
create index if not exists whatsapp_numbers_restaurant_idx on public.whatsapp_numbers (restaurant_id);

create table if not exists public.whatsapp_messages (
  id               uuid primary key default gen_random_uuid(),
  restaurant_id    uuid not null references public.restaurants(id) on delete cascade,
  phone_number_id  text not null,
  wa_message_id    text unique,                    -- null only for an outbound send that failed before Meta gave an id
  direction        text not null check (direction in ('in', 'out')),
  contact_phone    text not null,
  type             text not null default 'text',
  body             text check (body is null or char_length(body) <= 4000),
  status           text not null default 'received',
  error            text check (error is null or char_length(error) <= 300),
  created_at       timestamptz not null default now()
);
create index if not exists whatsapp_messages_restaurant_created_idx on public.whatsapp_messages (restaurant_id, created_at);
create index if not exists whatsapp_messages_contact_idx on public.whatsapp_messages (contact_phone);

alter table public.whatsapp_numbers  enable row level security;
alter table public.whatsapp_messages enable row level security;
-- (intentionally no policies: anon and authenticated users get nothing)

-- AFTER running this file, register the Meta TEST number for Napoli by hand (replace the two placeholders; do not run as is):
-- insert into public.whatsapp_numbers (restaurant_id, phone_number_id, display_number, label, is_test)
-- select id, '<META_TEST_PHONE_NUMBER_ID>', '<test number shown in Meta>', 'Meta test number', true
--   from public.restaurants where name ilike 'Napoli%' limit 1;
-- Turning the agent on for Napoli later:  update public.restaurants set whatsapp_agent_enabled = true where name ilike 'Napoli%';
