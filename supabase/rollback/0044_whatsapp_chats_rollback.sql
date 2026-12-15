-- ROLLBACK for 0044: removes the chat table and the two new message columns. Run once in the Supabase SQL Editor,
-- AFTER the W1b code is no longer deployed. Stored messages stay; chat states and who-sent-it are lost.
drop table if exists public.whatsapp_chats;
drop index if exists public.whatsapp_messages_thread_idx;
alter table public.whatsapp_messages
  drop column if exists staff_user_id,
  drop column if exists sender;
