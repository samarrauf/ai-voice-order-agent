-- 0033 Olive menu update (PDF "FINAL 30-11-2026"): new prices, archive of dishes not on the PDF, Sea Food + Hot Beverages
-- Olive 'n Spice only (restaurant 22222222-2222-2222-2222-222222222222), prices in PKR. Run once in the Supabase SQL Editor.

begin;
-- All statements are limited to Olive 'n Spice (22222222-2222-2222-2222-222222222222).

-- Safety: the 3 wings items lose their 2 placeholder sizes. Refuse if any cost row hangs on them (costs are never dropped silently).
do $$ begin
  if exists (select 1 from public.menu_costs where item_size_id in ('2222b000-0000-4000-8000-000000000001','2222b000-0000-4000-8000-000000000002','2222b000-0000-4000-8000-000000000003','2222b000-0000-4000-8000-000000000004','2222b000-0000-4000-8000-000000000005','2222b000-0000-4000-8000-000000000006')) then
    raise exception 'menu_costs exist for the wings placeholder sizes; stop and ask the owner';
  end if;
end $$;

-- 1. Categories
insert into public.menu_categories (id, restaurant_id, name, sort_order, is_active) values
  ('2222c000-0000-4000-8000-000000000022', '22222222-2222-2222-2222-222222222222', 'Sea Food', 15, true),
  ('2222c000-0000-4000-8000-000000000023', '22222222-2222-2222-2222-222222222222', 'Hot Beverages', 215, true)
on conflict (id) do update set archived_at = null, is_active = true;

create temp table _now(t timestamptz) on commit drop;
insert into _now values (now());

-- 2. Item renames, category move, availability, descriptions
update public.menu_items set name='Fish & Chips', category_id='2222c000-0000-4000-8000-000000000022', is_available=true where id='2222a000-0000-4000-8000-000000000009' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set name='6 Pc Tender Chicken' where id='2222a000-0000-4000-8000-000000000018' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set name='Grilled Burger' where id='2222a000-0000-4000-8000-000000000063' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set description='Tacos filled with Mexican-style chicken, fresh vegetables and spicy sauces.', is_available=true where id='2222a000-0000-4000-8000-000000000013' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=true where id='2222a000-0000-4000-8000-000000000005' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=true where id='2222a000-0000-4000-8000-000000000006' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=true where id='2222a000-0000-4000-8000-000000000007' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=true where id='2222a000-0000-4000-8000-000000000010' and restaurant_id='22222222-2222-2222-2222-222222222222';

-- 3. Base prices (audit rows go to menu_changes)
create temp table _ip(n int, newp numeric(10,2)) on commit drop;
insert into _ip values
  (1, 449),
  (2, 490),
  (3, 590),
  (4, 849),
  (5, 1090),
  (6, 1190),
  (7, 1190),
  (8, 1190),
  (9, 1890),
  (10, 890),
  (11, 890),
  (12, 890),
  (13, 790),
  (14, 990),
  (15, 1190),
  (16, 1190),
  (17, 990),
  (18, 1090),
  (19, 1090),
  (20, 990),
  (21, 949),
  (22, 949),
  (23, 949),
  (24, 1290),
  (25, 1149),
  (26, 1049),
  (27, 2090),
  (28, 1849),
  (29, 1849),
  (30, 1849),
  (31, 1849),
  (32, 1849),
  (33, 2049),
  (34, 1790),
  (35, 1790),
  (36, 1749),
  (37, 1590),
  (38, 1590),
  (39, 1590),
  (40, 1590),
  (41, 1590),
  (42, 1590),
  (43, 1590),
  (44, 1549),
  (45, 1390),
  (46, 1390),
  (47, 1390),
  (48, 1290),
  (49, 1349),
  (50, 1290),
  (51, 1190),
  (52, 1990),
  (53, 1690),
  (54, 1490),
  (55, 1490),
  (56, 1390),
  (57, 1390),
  (58, 1490),
  (59, 1390),
  (60, 1149),
  (61, 849),
  (62, 690),
  (63, 790),
  (64, 1090),
  (65, 890),
  (66, 790),
  (67, 790),
  (68, 1249),
  (69, 1090),
  (70, 990),
  (89, 849),
  (90, 549),
  (93, 200),
  (94, 180),
  (95, 90),
  (96, 130);
with c as (
  select m.id, m.base_price as oldp, p.newp
  from public.menu_items m join _ip p on m.id = ('2222a000-0000-4000-8000-' || lpad(p.n::text,12,'0'))::uuid
  where m.restaurant_id = '22222222-2222-2222-2222-222222222222' and m.base_price is distinct from p.newp
), log as (
  insert into public.menu_changes (restaurant_id, staff_id, entity, entity_id, field, old_value, new_value)
  select '22222222-2222-2222-2222-222222222222', null, 'menu_item', id, 'base_price', oldp::text, newp::text from c
)
update public.menu_items m set base_price = c.newp from c where m.id = c.id;

-- 4. Existing sizes: price (and label), same rows so costs stay attached
create temp table _sz(n int, nm text, newp numeric(10,2)) on commit drop;
insert into _sz values
  (7, 'Double', 1090),
  (8, 'Family', 1890),
  (9, 'Double', 990),
  (10, 'Family', 1790),
  (11, 'Double', 949),
  (12, 'Family', 1690),
  (13, 'Double', 949),
  (14, 'Family', 1690),
  (15, 'Double', 949),
  (16, 'Family', 1690),
  (17, 'M', 1690),
  (18, 'L', 2290),
  (19, 'XL', 2990),
  (20, 'M', 1490),
  (21, 'L', 2090),
  (22, 'XL', 2790),
  (23, 'M', 1490),
  (24, 'L', 2090),
  (25, 'XL', 2790),
  (26, 'M', 1390),
  (27, 'L', 1990),
  (28, 'XL', 2590),
  (29, 'M', 1390),
  (30, 'L', 1990),
  (31, 'XL', 2590),
  (32, 'M', 1390),
  (33, 'L', 1990),
  (34, 'XL', 2590),
  (35, 'Single Patty', 690),
  (36, 'Double Patty', 890);
with c as (
  select s.id, s.price as oldp, z.newp, z.nm
  from public.item_sizes s join _sz z on s.id = ('2222b000-0000-4000-8000-' || lpad(z.n::text,12,'0'))::uuid
  join public.menu_items m on m.id = s.menu_item_id and m.restaurant_id = '22222222-2222-2222-2222-222222222222'
), log as (
  insert into public.menu_changes (restaurant_id, staff_id, entity, entity_id, field, old_value, new_value)
  select '22222222-2222-2222-2222-222222222222', null, 'item_size', id, 'price', oldp::text, newp::text from c where oldp is distinct from newp
)
update public.item_sizes s set price = c.newp, name = c.nm from c where s.id = c.id;

-- 5. Wings placeholder sizes
delete from public.item_sizes where id in ('2222b000-0000-4000-8000-000000000001', '2222b000-0000-4000-8000-000000000002', '2222b000-0000-4000-8000-000000000003', '2222b000-0000-4000-8000-000000000004', '2222b000-0000-4000-8000-000000000005', '2222b000-0000-4000-8000-000000000006')
  and menu_item_id in ('2222a000-0000-4000-8000-000000000005', '2222a000-0000-4000-8000-000000000006', '2222a000-0000-4000-8000-000000000007');

-- 6. Options (extras): topping labels follow the pizza sizes, Fish Crackers price
update public.item_options set name = replace(replace(replace(name, ' - 10 inch', ' - M'), ' - 14 inch', ' - L'), ' - 17 inch', ' - XL')
  where restaurant_id='22222222-2222-2222-2222-222222222222' and group_name='Extra topping';
update public.item_options set price_delta=390 where id='2222d000-0000-4000-8000-000000000001' and restaurant_id='22222222-2222-2222-2222-222222222222';

-- 7. New items (Hot Beverages)
insert into public.menu_items (id, restaurant_id, category_id, name, base_price, is_available, aliases, sort_order) values
  ('2222a000-0000-4000-8000-000000000097', '22222222-2222-2222-2222-222222222222', '2222c000-0000-4000-8000-000000000023', 'Matka Chai', 200, true, '{}', 97),
  ('2222a000-0000-4000-8000-000000000098', '22222222-2222-2222-2222-222222222222', '2222c000-0000-4000-8000-000000000023', 'Qehwa', 200, true, '{}', 98)
on conflict (id) do update set archived_at = null, is_available = true, base_price = excluded.base_price;

-- 8. Archive / restore (never delete: old orders keep their names and prices)
update public.menu_categories set archived_at = (select t from _now) where restaurant_id='22222222-2222-2222-2222-222222222222' and id in ('2222c000-0000-4000-8000-000000000015', '2222c000-0000-4000-8000-000000000016', '2222c000-0000-4000-8000-000000000017', '2222c000-0000-4000-8000-000000000018', '2222c000-0000-4000-8000-000000000019');
update public.menu_items set archived_at = (select t from _now) where restaurant_id='22222222-2222-2222-2222-222222222222' and id in ('2222a000-0000-4000-8000-000000000071', '2222a000-0000-4000-8000-000000000072', '2222a000-0000-4000-8000-000000000073', '2222a000-0000-4000-8000-000000000074', '2222a000-0000-4000-8000-000000000075', '2222a000-0000-4000-8000-000000000076', '2222a000-0000-4000-8000-000000000077', '2222a000-0000-4000-8000-000000000078', '2222a000-0000-4000-8000-000000000079', '2222a000-0000-4000-8000-000000000080', '2222a000-0000-4000-8000-000000000081', '2222a000-0000-4000-8000-000000000082', '2222a000-0000-4000-8000-000000000083', '2222a000-0000-4000-8000-000000000084', '2222a000-0000-4000-8000-000000000085', '2222a000-0000-4000-8000-000000000086', '2222a000-0000-4000-8000-000000000087', '2222a000-0000-4000-8000-000000000088', '2222a000-0000-4000-8000-000000000091', '2222a000-0000-4000-8000-000000000092') and archived_at is null;

-- 9. Self-check: roll everything back if the counts are not what we expect
do $$ declare a int; c int; begin
  select count(*) into a from public.menu_items where restaurant_id='22222222-2222-2222-2222-222222222222' and archived_at is null;
  select count(*) into c from public.menu_categories where restaurant_id='22222222-2222-2222-2222-222222222222' and archived_at is null;
  if a <> 78 or c <> 18 then raise exception 'unexpected counts: items %, categories %', a, c; end if;
end $$;

commit;
