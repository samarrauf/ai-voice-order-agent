-- 0044_whatsapp_chats.sql — W1b: one row per WhatsApp chat (state, handoff, 24h window) + who sent each message.
-- Paste into the Supabase SQL Editor and run once, BEFORE deploying W1b. Safe to run again.
--
-- DESIGN: there is no existing conversations table (the tab was a placeholder), so a new table is added.
--   * whatsapp_chats              : one row per restaurant + contact phone.
--   * whatsapp_messages.sender    : 'customer' | 'leo' | 'staff'. NULL on old rows (the app reads in = customer, out = leo).
--   * whatsapp_messages.staff_user_id : which staff login sent a reply.
-- RLS ON, NO policies (same as 0043): staff log in with the app's own cookie, not Supabase Auth, so the
-- database cannot know which restaurant a browser belongs to. Only the server (service role) reads and writes,
-- and it always takes the restaurant from the login session. anon/authenticated get nothing. No GRANT, no functions.

create table if not exists public.whatsapp_chats (
  id                   uuid primary key default gen_random_uuid(),
  restaurant_id        uuid not null references public.restaurants(id) on delete cascade,
  contact_phone        text not null,
  contact_name         text check (contact_name is null or char_length(contact_name) <= 120),
  phone_number_id      text not null,               -- the business number the customer wrote to (replies go from it)
  state                text not null default 'leo' check (state in ('leo', 'human_needed', 'human_active', 'closed')),
  handoff_reason       text check (handoff_reason is null or char_length(handoff_reason) <= 200),
  handoff_at           timestamptz,
  last_inbound_at      timestamptz,
  last_message_at      timestamptz not null default now(),
  last_message_preview text check (last_message_preview is null or char_length(last_message_preview) <= 160),
  last_message_sender  text check (last_message_sender is null or last_message_sender in ('customer', 'leo', 'staff')),
  last_staff_reply_at  timestamptz,
  staff_seen_at        timestamptz,                 -- when staff last had this chat open (unread + alert sound)
  lead_type            text check (lead_type is null or lead_type in ('hot', 'warm', 'followup', 'converted')),
  created_at           timestamptz not null default now(),
  unique (restaurant_id, contact_phone)
);
create index if not exists whatsapp_chats_state_idx on public.whatsapp_chats (restaurant_id, state, last_message_at);
alter table public.whatsapp_chats enable row level security;
-- (intentionally no policies)

alter table public.whatsapp_messages
  add column if not exists sender text check (sender is null or sender in ('customer', 'leo', 'staff')),
  add column if not exists staff_user_id uuid references public.staff_accounts(id) on delete set null;
create index if not exists whatsapp_messages_thread_idx on public.whatsapp_messages (restaurant_id, contact_phone, created_at);

-- Chats for messages already stored by W1 (only inserts into the new table; old message rows are not changed).
insert into public.whatsapp_chats
  (restaurant_id, contact_phone, phone_number_id, last_inbound_at, last_message_at, last_message_preview,
   last_message_sender, staff_seen_at, created_at)
select m.restaurant_id,
       m.contact_phone,
       (array_agg(m.phone_number_id order by m.created_at desc))[1],
       max(m.created_at) filter (where m.direction = 'in'),
       max(m.created_at),
       left((array_agg(m.body order by m.created_at desc))[1], 160),
       (array_agg(case when m.direction = 'in' then 'customer' else 'leo' end order by m.created_at desc))[1],
       now(),
       min(m.created_at)
  from public.whatsapp_messages m
 group by m.restaurant_id, m.contact_phone
on conflict (restaurant_id, contact_phone) do nothing;
