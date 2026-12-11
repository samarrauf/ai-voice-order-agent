-- ROLLBACK for 0043: removes the WhatsApp tables and the switch. Run once in the Supabase SQL Editor.
-- Only data in these new tables is lost (stored WhatsApp test messages). Nothing else is touched.
drop table if exists public.whatsapp_messages;
drop table if exists public.whatsapp_numbers;
alter table public.restaurants drop column if exists whatsapp_agent_enabled;
