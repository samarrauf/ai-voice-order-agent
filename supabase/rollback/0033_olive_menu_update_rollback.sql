-- ROLLBACK for 0033: restores the old prices, names, sizes and archive state
-- Olive 'n Spice only (restaurant 22222222-2222-2222-2222-222222222222), prices in PKR. Run once in the Supabase SQL Editor.

begin;
-- All statements are limited to Olive 'n Spice (22222222-2222-2222-2222-222222222222).

-- 1. Categories
create temp table _now(t timestamptz) on commit drop;
insert into _now values (now());

-- 2. Item renames, category move, availability, descriptions
update public.menu_items set name='Finger Fish with Fries', category_id='2222c000-0000-4000-8000-000000000001', is_available=false where id='2222a000-0000-4000-8000-000000000009' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set name='8 Pc Tender Chicken' where id='2222a000-0000-4000-8000-000000000018' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set name='Grill Burger' where id='2222a000-0000-4000-8000-000000000063' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set description='Tacos filled with Mexican-style chicken, fresh vegetables and spicy sauces. 10 pcs.', is_available=false where id='2222a000-0000-4000-8000-000000000013' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=false where id='2222a000-0000-4000-8000-000000000005' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=false where id='2222a000-0000-4000-8000-000000000006' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=false where id='2222a000-0000-4000-8000-000000000007' and restaurant_id='22222222-2222-2222-2222-222222222222';
update public.menu_items set is_available=false where id='2222a000-0000-4000-8000-000000000010' and restaurant_id='22222222-2222-2222-2222-222222222222';

-- 3. Base prices (audit rows go to menu_changes)
create temp table _ip(n int, newp numeric(10,2)) on commit drop;
insert into _ip values
  (1, 299),
  (2, 349),
  (3, 399),
  (4, 699),
  (5, 599),
  (6, 699),
  (7, 699),
  (8, 1199),
  (9, 1499),
  (10, 699),
  (11, 699),
  (12, 699),
  (13, 799),
  (14, 899),
  (15, 1099),
  (16, 1099),
  (17, 799),
  (18, 1199),
  (19, 899),
  (20, 899),
  (21, 749),
  (22, 749),
  (23, 749),
  (24, 1099),
  (25, 999),
  (26, 799),
  (27, 1649),
  (28, 1549),
  (29, 1549),
  (30, 1549),
  (31, 1549),
  (32, 1549),
  (33, 1799),
  (34, 1699),
  (35, 1649),
  (36, 1399),
  (37, 1399),
  (38, 1399),
  (39, 1399),
  (40, 1399),
  (41, 1399),
  (42, 1399),
  (43, 1399),
  (44, 1299),
  (45, 1199),
  (46, 1199),
  (47, 1199),
  (48, 1099),
  (49, 1099),
  (50, 1099),
  (51, 999),
  (52, 1499),
  (53, 1399),
  (54, 1299),
  (55, 1299),
  (56, 1199),
  (57, 1199),
  (58, 1299),
  (59, 1199),
  (60, 1049),
  (61, 699),
  (62, 599),
  (63, 749),
  (64, 899),
  (65, 799),
  (66, 749),
  (67, 699),
  (68, 1149),
  (69, 1099),
  (70, 949),
  (89, 749),
  (90, 249),
  (93, 199),
  (94, 149),
  (95, 89),
  (96, 119);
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
  (7, '2 Person', 899),
  (8, '4 Person', 1649),
  (9, '2 Person', 899),
  (10, '4 Person', 1499),
  (11, '2 Person', 749),
  (12, '4 Person', 1399),
  (13, '2 Person', 749),
  (14, '4 Person', 1399),
  (15, '2 Person', 749),
  (16, '4 Person', 1399),
  (17, '10 inch', 1399),
  (18, '14 inch', 1999),
  (19, '17 inch', 2699),
  (20, '10 inch', 1299),
  (21, '14 inch', 1899),
  (22, '17 inch', 2599),
  (23, '10 inch', 1299),
  (24, '14 inch', 1899),
  (25, '17 inch', 2599),
  (26, '10 inch', 1199),
  (27, '14 inch', 1799),
  (28, '17 inch', 2399),
  (29, '10 inch', 1199),
  (30, '14 inch', 1799),
  (31, '17 inch', 2399),
  (32, '10 inch', 1199),
  (33, '14 inch', 1799),
  (34, '17 inch', 2399),
  (35, 'Single Patty', 599),
  (36, 'Double Patty', 799);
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
insert into public.item_sizes (id, menu_item_id, name, price, is_default, sort_order) values
  ('2222b000-0000-4000-8000-000000000001', '2222a000-0000-4000-8000-000000000005', 'Size 1 (CONFIRM)', 599, false, 1),
  ('2222b000-0000-4000-8000-000000000002', '2222a000-0000-4000-8000-000000000005', 'Size 2 (CONFIRM)', 1099, false, 2),
  ('2222b000-0000-4000-8000-000000000003', '2222a000-0000-4000-8000-000000000006', 'Size 1 (CONFIRM)', 699, false, 1),
  ('2222b000-0000-4000-8000-000000000004', '2222a000-0000-4000-8000-000000000006', 'Size 2 (CONFIRM)', 1199, false, 2),
  ('2222b000-0000-4000-8000-000000000005', '2222a000-0000-4000-8000-000000000007', 'Size 1 (CONFIRM)', 699, false, 1),
  ('2222b000-0000-4000-8000-000000000006', '2222a000-0000-4000-8000-000000000007', 'Size 2 (CONFIRM)', 1199, false, 2)
on conflict (id) do nothing;

-- 6. Options (extras): topping labels follow the pizza sizes, Fish Crackers price
update public.item_options set name = replace(replace(replace(name, ' - XL', ' - 17 inch'), ' - L', ' - 14 inch'), ' - M', ' - 10 inch')
  where restaurant_id='22222222-2222-2222-2222-222222222222' and group_name='Extra topping';
update public.item_options set price_delta=350 where id='2222d000-0000-4000-8000-000000000001' and restaurant_id='22222222-2222-2222-2222-222222222222';

-- 7. New items (Hot Beverages)
update public.menu_items set archived_at = (select t from _now) where id in ('2222a000-0000-4000-8000-000000000097', '2222a000-0000-4000-8000-000000000098') and restaurant_id='22222222-2222-2222-2222-222222222222';

-- 8. Archive / restore (never delete: old orders keep their names and prices)
update public.menu_categories set archived_at = null where restaurant_id='22222222-2222-2222-2222-222222222222' and id in ('2222c000-0000-4000-8000-000000000015', '2222c000-0000-4000-8000-000000000016', '2222c000-0000-4000-8000-000000000017', '2222c000-0000-4000-8000-000000000018', '2222c000-0000-4000-8000-000000000019');
update public.menu_items set archived_at = null where restaurant_id='22222222-2222-2222-2222-222222222222' and id in ('2222a000-0000-4000-8000-000000000071', '2222a000-0000-4000-8000-000000000072', '2222a000-0000-4000-8000-000000000073', '2222a000-0000-4000-8000-000000000074', '2222a000-0000-4000-8000-000000000075', '2222a000-0000-4000-8000-000000000076', '2222a000-0000-4000-8000-000000000077', '2222a000-0000-4000-8000-000000000078', '2222a000-0000-4000-8000-000000000079', '2222a000-0000-4000-8000-000000000080', '2222a000-0000-4000-8000-000000000081', '2222a000-0000-4000-8000-000000000082', '2222a000-0000-4000-8000-000000000083', '2222a000-0000-4000-8000-000000000084', '2222a000-0000-4000-8000-000000000085', '2222a000-0000-4000-8000-000000000086', '2222a000-0000-4000-8000-000000000087', '2222a000-0000-4000-8000-000000000088', '2222a000-0000-4000-8000-000000000091', '2222a000-0000-4000-8000-000000000092');
update public.menu_categories set archived_at = (select t from _now) where restaurant_id='22222222-2222-2222-2222-222222222222' and id in ('2222c000-0000-4000-8000-000000000022', '2222c000-0000-4000-8000-000000000023');

-- 9. Self-check: roll everything back if the counts are not what we expect
do $$ declare a int; c int; begin
  select count(*) into a from public.menu_items where restaurant_id='22222222-2222-2222-2222-222222222222' and archived_at is null;
  select count(*) into c from public.menu_categories where restaurant_id='22222222-2222-2222-2222-222222222222' and archived_at is null;
  if a <> 96 or c <> 21 then raise exception 'unexpected counts after rollback: items %, categories %', a, c; end if;
end $$;

commit;
