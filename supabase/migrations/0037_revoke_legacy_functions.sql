-- Phase B review: three early functions never had their EXECUTE rights taken away (0002, 0006/0012/0026, 0024).
-- Functions in public are callable with the public (anon) key by default. Every call in this app goes
-- through the server (service role), so only service_role keeps EXECUTE (same pattern as 0020).
-- Idempotent: revoke and grant can be run again safely. No table or data is touched.

revoke execute on function public.search_menu(uuid, text) from public, anon, authenticated;
grant  execute on function public.search_menu(uuid, text) to service_role;

revoke execute on function public.find_free_table(uuid, date, time, int) from public, anon, authenticated;
grant  execute on function public.find_free_table(uuid, date, time, int) to service_role;

revoke execute on function public.create_booking_tx(uuid, date, time, int, text, text, text) from public, anon, authenticated;
grant  execute on function public.create_booking_tx(uuid, date, time, int, text, text, text) to service_role;
