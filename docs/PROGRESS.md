# PROGRESS

Har stage ke aakhir mein yeh file update karna lazmi hai (status, faislay, masail, agla stage).

## Stages A1 se B10

| Stage | Kaam | Halat |
|---|---|---|
| A1 | Test hygiene | DONE (commit f54b2ad aur flaky-test fix 9bf94ba) |
| A1b | Context setup (CLAUDE.md, docs, test:pure) | DONE (6267b95) |
| A2 | P8c: staff accounts, manager role, lib/permissions.ts, password change | DONE (commit "P8c: staff management...") |
| A3a | Glass design system aur naya app shell | baqi |
| A3b | Naya Home dashboard (KPI, charts, animations) | baqi |
| B1 | Menu editor aur photos | baqi |
| B2 | Cost, expenses, profit (sirf owner ko) | DONE, commit ka intezar |
| B3 | Tables aur venue management | baqi |
| B4a | Hold/resume, table badalna, merge | DONE, commit ka intezar |
| B4a+ | Tables card: Items jodo / Payment lo / Bill print, payment ke baad Clear table, Clear anyway (owner/manager) | DONE, commit ka intezar |
| B4a2 | Chalte table bill mein items jodo (POS busy-table dialog, add-items, ADDITION KOT) + plain clear-table payment check | DONE, commit ka intezar |
| B4b | Cancel, void, refund (wajah + audit) | DONE, commit ka intezar |
| B4c | Bill split (barabar, items, raqam; har guest alag payment aur receipt) | DONE, commit ka intezar |
| B4d | WhatsApp shukriya + Google review ek-click button | DONE, commit ka intezar |
| B5 (P4) | Reports + owner-only profit | DONE, commit ka intezar |
| B6 | Shift aur cash drawer, Z-report | DONE, commit ka intezar |
| B7 | PRA/tax design note (sirf docs) | DONE, commit ka intezar |
| B8 (P10) | Offline POS (SW, IndexedDB queue, safe sync, needs review) | DONE, commit ka intezar |
| B8b (P10b) | Offline v2: dine-in/seat, shift open/close, expenses, device_id, takrao review | DONE, commit ka intezar |
| B8c (P10c) | Reports/Bookings/Menu offline (sirf parhna, cached copy) | DONE, commit ka intezar |
| B9 | Phase B review (security, paisa, cost leak) | DONE (fixes), commit ka intezar; baqi masail neeche |
| B9b | Review faislay: refund method, offline queue roles, drawer expense privacy, test isolation, Home business day | DONE, commit ka intezar |
| B10 | UI polish | DONE, commit ka intezar |

Phase C (baqi): WhatsApp agent, inbox, customer profiles, kitchen display, auto review, owner summary, Urdu UI.
Phase D (baqi): QR table ordering, rider management.

## H3 (Olive website: number, hours, delivery) ka khulasa
- Status: sirf website text/links (`data/sites/olive-n-spice/config.ts` ek jagah): number 0321 5566117 (call + WhatsApp), hours 12:00 PM - 12:00 AM, address "Lahore Road, beside Golden Palm", delivery jumla. Online ordering OFF par cart/checkout ab page mein hota hi nahi (`order-ui.tsx`). Koi migration nahi.
- Faislay: JSON-LD mein opens 12:00, closes 00:00; POS ka midnight-close logic sahi (test se dikhaya); naya `tests/olive-site-info.pure.test.ts`; `olive-onboarding.test.ts` ab dono hours (24h ya 12-00) mante hain taake DB badalne par na toote.
- Baqi (Samar POS mein): Olive Settings hours 12:00 se 00:00, delivery area Sargodha City (fee 0, minimum 0); DB ka purana phone/WhatsApp 0313 7179700 (receipt branding wala bhi) badalna; seed/olive-n-spice.sql aur migration 0016 ke comments mein purana number rehne diya.

## H2 (go-live readiness, test hygiene, handover notes) ka khulasa
- Status: koi migration nahi, Olive data sirf parha (10 Dec). Lint, type-check, build, poora suite (103 files, 1564 tests) pass.
- Faislay: bill-split ke 2000-order test par 120s timeout (checks wahi); HANDOVER-NOTES mein section 9 "Online ordering aur Events"; masail sirf report, theek nahi kiye.
- Theek: PKR, tax 0, max discount 10%, 78 items sab par qeemat, online + events switches sab OFF, test ka kachra 0.
- Baqi (owner Settings): service charge 7% hai magar "applies to: none" (bill par nahi lagta); business day 12:00 (ummeed 06:00); require_shift OFF; bill footer aur review link khali; sirf ek owner account; photo aur cost 78/78 nahi; delivery areas 0.
- Poochna: hours abhi 24 ghante likhe hain; tables 1 aur T1111-T1115 (section "Indor") asli hain?. HANDOVER ke section 7 aur 8 10 Dec ki halat par le aaye.

## H1d (Olive website favicon) ka khulasa
- Status: koi migration nahi. `app/olive-n-spice/_lib/seo.ts` (`siteIcons`) + `layout.tsx`; lint, type-check, build, poora suite (93 files, 1362 tests) pass; commit ka intezar.
- Faislay: header logo chaura hai, is liye POS wale `public/brand/pos/olive-{32,180,512}.png`; title nahi badla. `public/favicon.ico` (Create Next App default) ki jagah neutral POS icon.
- Check: dev server par website host ke `/` aur `/menu` ka head; POS hosts ke icons waise hi. Asli tab icon production par dekhna baqi (browser purana favicon cache rakhta hai).
- Baqi masail: website host ke 404 page aur seedhe `/favicon.ico` par neutral icon aata hai, Olive ka nahi.

## H1c (restaurant ke hisaab se tab icon aur naam) ka khulasa
- Status: koi migration nahi. `lib/pos-brand.ts` + `public/brand/pos/` (icons, manifests), dashboard layout `generateMetadata`; lint, type-check, build, poora suite (92 files, 1358 tests) pass; commit ka intezar.
- Faislay: login ho to session wala restaurant, warna host (POS_HOST = Olive, ai-voice-order-agent.vercel.app = Napoli, baqi neutral "Restaurant POS"). Logo chaura hai, is liye monogram O / N. `app/favicon.ico` -> `public/favicon.ico`; `sw.js` nahi badla.
- Check: teeno host ka login head (curl, dev server); localhost par Olive login ke saath Olive. Asli tab icon aur "Install app" production par dekhna baqi.
- Baqi masail: pehle se installed POS ka naam/icon Chrome der se badalta hai (zarurat ho to dobara install); offline "You are offline" page ka naam "Offline" hi hai.

## H1b (navigation labels aur har screen par fit) ka khulasa
- Status: koi migration nahi. Naya `app/dashboard/nav-menus.tsx`; 1100px+ par naam wali patti, 768-1099 icon + tooltip, phone par 4 buttons + "More" drawer; lint, type-check, build, poora suite (91 files, 1349 tests) pass; commit ka intezar.
- Faislay: Staff/Settings/Sign out alag group mein hamesha nazar aate hain, upar wali list zarurat par scroll; breakpoint rem mein (68.75rem), px wala md se haar jata tha.
- Check: Chrome screenshots design-samples/h1b/ (owner, staff, Napoli aur Olive theme); temporary restaurant delete ho gaya.
- Baqi masail: 560px se kam height par kuch items scroll se; dev console mein purani `Date.now()` prerender warnings (login page par bhi).

## H1 (Olive handover audit) ka khulasa
- Status: sirf docs (`docs/HANDOVER-NOTES.md`); koi code/migration nahi, Olive data sirf parha. Tenant tests (tenancy, olive-onboarding, settings, host-routing, login-theme) 99 pass; lint, type-check pass; commit ka intezar.
- Baqi masail: delivery areas ka UI nahi (Olive 0 areas); login host se restaurant mehdood nahi; password reset script nahi; owner ke menu badalne par olive-onboarding menu test fail hoga.

## B10 (UI polish) ka khulasa
- Status: koi migration nahi. Sab dashboard pages naye glass look mein, ek confirm/prompt popup (app/dashboard/confirm-dialog.tsx), Notice/ErrorState/PageSkeleton, loading.tsx + error.tsx, phone par tables card view; "/" ab /dashboard par redirect.
- Faislay: POS tiles memoised (pos/menu-grid.tsx), tiles par blur/animation nahi; CPU 4x par tap se cart ~80ms median (45 tiles). PosItem mein sirf dikhane ko imageUrl. Orders page ka apna New Order button hata.
- Faislay: screenshots installed Chrome + CDP se (Playwright install nahi), throwaway "vitest-run-ui" restaurant; design-samples/b10/ (gitignored). Reference ke table search/progress bar naye feature hote, nahi banaye.
- Baqi masail: print pages ka design nahi chheda; offline pages/popups (SW) browser mein poore nahi dekhe.
- Tests: koi test badla ya kam nahi. Lint, type-check, build pass; poora suite 1343 mein 1323 pass, 20 (add-items) internet tootne se fail, woh file akeli 27/27 pass.
- Baad ka fix: Tables "Clear anyway" popup ab restaurant ki currency mein (pehle hamesha £); guard test tests/currency-ui.pure.test.ts. Pure suite 613 pass.

## B9b (review faislay) ka khulasa
- Status: migration 0038 owner ne run ki (record_refund_tx, cancel_order_tx, shift trigger: method_mismatch/method_overrefund/shift_required, event par no_shift). Lint, type-check, pure + live tests pass.
- Faislay: refund usi method se jis se payment hui, har method apni had tak (split par bhi), card refund drawer cash nahi ghatata; cancel "original" = har method ka hissa wapas. require_shift on = cash refund ke liye khuli shift; off = order_events mein no_shift. Offline queue mein queuer ka user/role (sirf dikhane ko); server mojooda login ki capability dekhta hai, kami ho to item "Manager login chahiye" ke saath queue mein rehta hai (POS par card). Payment-review "checked" sirf owner/manager.
- Faislay: drawer expense lines sirf owner/manager ko (staff endpoints mein lines nahi, leak test). Home Today/7d/month ab business_day_start se (Reports jaisa). Menu par owner shared extras (category/sab dishes) ki cost set karta hai; Expenses par category rename/band. 5 booking/staff live tests ab throwaway restaurant par (tests/helpers/booking-restaurant.ts).
- Baqi masail: order par tax snapshot (docs/pra-tax-design.md section 10, abhi kuch nahi); band shift close ke baad wali offline cheezein intezar karti hain (jaan boojh kar); POS "needs role" card browser mein dekha nahi gaya.
- Tests: refund-method (pure+live), offline-roles (pure+live), drawer-expenses, home-business-day.pure, shared-extras-cost; offline-sync/offline-v2 mein checked actor manager; cancel-void-refund aur shifts mein manzoor shuda setup tabdeeli.

## B9 (Phase B review) ka khulasa
- Status: 5 hisson ka review (permissions/tenant, cost leak, paisa, offline sync, DB). Cost/profit leak: koi nahi; cross-tenant: koi nahi. Migration 0037 (search_menu, find_free_table, create_booking_tx par anon/authenticated EXECUTE revoke) owner ke run karne par.
- Theek hua (har ek ka test): offline resolve ke baad payment record na ho (require_shift/refusal) to row wapas needs_review (code payment), discard par offline payment gum nahi hoti (409), add-items route aur offline ab ek hi priceAddition (lib/order-addition.ts) + purana discount cap par clamp; record-payment mein doosre restaurant ka order shift se pehle 404; /api/orders se customer_phone hata; search-menu no-match jumla neutral; verifySession canonical signature; held-carts/offline-snapshot par doosri restaurant_id = 403; conversations/customers par requireStaffPage.
- Baqi masail (faisla chahiye): offline payment-review ko koi bhi staff "checked" kar sakta hai (owner/manager tak mehdood karna ho to batayein); refund/cancel per-method nahi (card order cash refund ho sakta hai, drawer ghalat); cash refund bina shift (0034); void/add/merge aaj ki tax/service settings se (order par snapshot nahi); offline sync queuer ki jagah sync karne wale ke role se capability check; Home 'Today' business_day_start nahi; shift ke drawer_expenses manager ko dikhte hain; 5 Napoli-par-chalne-wale live tests (0d) abhi throwaway par nahi.
- Tests: offline-review-fixes, review-small-fixes, add-items-pricing (live), session-canonical (pure).

## B8c / P10c (offline read-only pages) ka khulasa
- Status: koi migration nahi. Reports (aaj), Bookings (aaj se 60 din) ki aakhri copy IndexedDB mein (lib/offline-read-cache.ts, key mein restaurant + user, role dobara check), Menu = B8 ka POS snapshot; SW offline mein /dashboard/offline-view?v=... kholta hai (page mein data nahi, copy browser se).
- Faislay: cost/profit har role ke liye (owner bhi) save hone se pehle hata diye jate hain; offline wahan "Internet chahiye". Logout par saari copies saaf, naye login par doosre user/restaurant ki copies hat jati hain. Label "Offline. Aakhri update: <waqt>. Shayad adhoori." + is device ke aaj ke unsynced orders ka alag total.
- Faislay: copy online hone par provider 5 min mein banata hai (/api/staff/reports?range=today, naya /api/staff/bookings-cache); Reports ki dusri ranges aur shift summary cache nahi (Reports page mein shift summary hai hi nahi).
- Baqi masail: pehli dafa online khole bina copy nahi ("No saved copy yet"); browser mein manual check baqi (SW sirf production); Supabase tak VPN chahiye (nahi to ECONNRESET).
- Tests: tests/offline-read-cache.pure.test.ts (17), tests/bookings-cache.test.ts (live).

## B8b / P10b (Offline v2) ka khulasa
- Status: migration 0036 owner ne run ki (offline_submissions: kind/device_id/review_code/seat_key/table_session_id/shift_id/expense_id; offline_seat_session, create_offline_order_v2_tx, resolve_offline_v2_tx, offline_shift_tx, offline_expense_tx); SW scope "/" (F5, naya tab, "/" aur "/dashboard" offline = saved POS); lint, type-check, build, pure + live tests pass.
- Faislay: sab offline cheezein /api/staff/offline-sync se (payment bhi), har ek ki key + device_id (order_events offline_synced/offline_payment); tarteeb har shift mein: open -> orders/payments -> expenses -> close; close tab tak nahi jata jab tak pichli cheezein pending hon; require_shift on aur shift band = offline order/payment rukta hai.
- Faislay (takrao): offline seat wali table server par pehle se khuli = needs_review table_taken, kabhi merge/overwrite nahi; staff: "Add to table's bill" (add_items_to_order_tx lock ke saath) ya "Choose another table"; same seat_key = usi session par; doosre device ka shift open = review, us ka close doosre ke shift par lagu nahi.
- Baqi masail: add-items ki pricing do jagah (route + lib/order-addition.ts); offline expense ki tareekh device ki aaj ki; shift/expense UI sirf POS par offline mein; browser mein manual check baqi (SW sirf production).
- Tests: service-worker.pure (vm mein asli sw.js), offline-v2.pure, offline-v2.test (live, throwaway restaurant, raqam settings se).
- Poora suite: network (Supabase ECONNRESET) ki wajah se 80 fail; 27 failing files akele dobara = sab pass. Napoli par 7% dine-in service charge owner ka faisla (5 Dec): pos-terminal + staff-endpoints ab total Napoli ki settings + computeBill se nikalte hain.

## B8 / P10 (offline POS) ka khulasa
- Status: migration 0035 owner ne run ki (offline_submissions, create_offline_order_tx, resolve_offline_order_tx); public/sw.js + manifest, IndexedDB queue (lib/offline-*.ts), banner, /api/staff/offline-snapshot + offline-sync, POS "Save offline" + review panel; lint, type-check, build, naye tests (24 pure + 15 live) pass.
- Faislay: offline total sirf andaza (wahi priceLines+computeBill cached menu par); server dobara hisab kare, farq/item band/table clear/discount = order NAHI banta, "needs review" (create at today's price = staff, discard = owner/manager); same client_key = ek order, payments apni keys se; shift band ho to kuch nahi banta, device dobara bhejta hai.
- Faislay: offline sirf takeaway + baithi table par alag bill, cash/card/other; delivery, hold, chalte bill mein jodna, seat, split, KOT, baqi pages band. 401 par queue rukti hai (data rehta hai), logout par chetawani, queue device par rehti hai, saved POS page saaf. manual-order ki pricing lib/staff-order.ts mein shared.
- Baqi masail: offline order ka created_at sync ka waqt hai (asli waqt offline_submissions.created_offline_at mein); online send ke dauran net toot jaye to request shayad pohanch gayi ho (manual-order par key nahi); POS ek dafa online khulna zaroori (scripts cache hon); SW sirf production; browser mein manual check baqi.
- Live Napoli: owner ne aaj 7% dine-in service charge aur require_shift on kiya; is se pos-terminal (2), staff-endpoints (2), pos-payments (1) tests fail (code ki wajah se nahi). dashboard-home timeout tha, akele pass.

## B6 (shifts aur cash drawer) ka khulasa
- Status: migration 0034 owner ne run ki (shifts, order_payments.shift_id + trigger, restaurants.require_shift, shift_totals/open_shift_tx/close_shift_tx, settings section shifts); /dashboard/shifts, /api/staff/shifts, Z-report /dashboard/print/shift/[id]; lint, type-check, build, poora suite (71 files) pass (2 files VPN ke ECONNRESET se fail, akele pass).
- Faislay: expected cash = float + cash payments - cash refunds - drawer_cash expenses (voided nahi, opened_at..closed_at), sirf DB function shift_totals mein; farq = ginti - expected (minus = kam); card/online/other alag. Payment aur refund dono trigger se open shift par lagte hain (0029/0030 functions bina badle).
- Faislay: ek restaurant = ek open shift (partial unique index, race safe); band shift final (sirf staff delete par opened_by/closed_by null ho sakta hai); require_shift on + shift nahi = payment 409 "shift_required" (API + DB dono), refund par rok nahi; staff ko expected cash nahi dikhta (blind count), kholna sab roles, band karna/list owner+manager.
- Baqi masail: kharche shift se waqt ke hisab se jurte hain (expenses mein shift_id nahi); Shifts page aur Z-report browser mein screenshot se nahi dekhe; is network par Supabase sirf VPN se chalta hai (ISP block).

## B7 (PRA tax design note) ka khulasa
- Status: sirf `docs/pra-tax-design.md`; koi code/migration nahi.
- Sifarish: Design B (method pehle → bill finalize → payment), per-restaurant `tax_mode = flat | by_method` (Napoli flat), provisional bill cash rate par, ek bill/guest = ek method; pehle T1+T2 (tax by method + invoice number), phir QR aur E-IMS.
- Baqi: rates aur mixed/split ke qaide accountant se (note ka section 9); E-IMS docs/credentials client se.

## Ab tak ke commits (purane phases P2..P9, naye A/B stages se pehle)
- P2a charges/discount/payments (c22906c, aa2b8f5, 2b21818), c88a2c6 agent order shared computeBill
- P2b Print Bill/KOT pages (27ad866), print buttons + test self-heal (2551803), receipt branding (7971ad7)
- P8a per-restaurant staff login, session tenancy (1e9c382); P8b owner settings page, audit, instant deactivation (b1f3869)
- P9a-A currency-aware money + rounding (e326ff5); P9a-B delivery areas, currency-agnostic agent (3265ef1); P9b Olive 'n Spice onboarding seed (17f5dd0)
- Test hygiene: f54b2ad (Napoli rows protect, timeouts), 9bf94ba (flaky tampered-signature test)
- Pehle: host routing (76278a9), Olive site (de4adfc..26322fd), POS terminal (76c99bc), bookings, POS foundations (441a89e), voice agent order lookup/queries

## Faislay
- Cost simple tareeqe se; cost/profit sirf owner ko.
- Extras: QR ordering aur rider handover.
- Design: glass look Olive ke theme colour mein; koi naya package nahi.
- WhatsApp button: stage B4d.
- Tests: `*.pure.test.ts` = network-free (`npm run test:pure`); baqi live Supabase par. `npm test` poora aur waisa ka waisa.

## Maloom masail
- Flaky tests: network timeouts (live Supabase); tampered-signature test pehle flaky tha (9bf94ba mein theek). Network timeout aaye to sirf wohi file akeli dobara chalao; asli failure ho to owner ko batao.
- Test hygiene: tests sirf "vitest-run-" rows par; Napoli/Olive live rows nahi; global-setup self-heal karta hai.
- Migration 0015 maujood nahi (numbering mein gap).
- Full suite slow hai (live DB); development mein test:pure + mutaliqa file.
- `lint` script `eslint` hai; type-check ke liye ab `npm run type-check`.

## P7 (Menu editor) ka khulasa
- Status: migration 0024 owner ne run ki; /dashboard/menu (menu_edit: owner+manager), /api/staff/menu aur /menu/photo, lib/menu-admin.ts; lint, type-check, build aur poora suite (48 files, 763 tests) pass; commit ka intezar.
- Faislay: delete = archive (archived_at), order_items ka snapshot purane orders ko mehfooz rakhta hai; category archive us ke items bhi archive karta hai; item save ek DB function (save_menu_item_tx) mein, har field ki tabdeeli menu_changes mein; photo sirf server route se (bucket "menu-photos", public read, koi write policy nahi).
- Faislay: Menu nav ab sirf menu_edit walon ko; staff ko 403. Olive ki website menu.ts se chalti hai, untouched.
- Baqi masail: archive ka undo/restore nahi; naye item par photo save ke baad lagti hai; Olive ki menu.ts aur DB menu alag hain; menu_changes ka koi viewer page nahi; menu_items.image_url abhi POS/agent/website par dikhai nahi jati.
- Restore: Menu page par "Archived" hissa; item_restore/category_restore (/api/staff/menu, koi migration nahi). Category restore sirf wohi items wapas laata hai jin ka archived_at category ke barabar hai; duplicate naam 409; archived category ka item pehle category restore maangta hai. menu_changes mein likha jata hai.
- Test hygiene: orders restaurants se cascade nahi hote, isliye throwaway restaurant hatane se pehle orders hatao.

## P3a (Tables & venue) ka khulasa
- Status: migration 0026 owner ne run ki; /dashboard/tables (live floor sab roles ko, editor tables_edit: owner+manager), /api/staff/tables, lib/tables.ts (pure), lib/tables-data.ts; tests/tables.pure.test.ts + tables-venue.test.ts (25) pass; lint, type-check pass; poora suite (52 files, 855 tests) aur build pass; commit ka intezar.
- Faislay: table delete nahi, sirf switch off (is_active); off tab hi hota hai jab koi baitha na ho aur aane wali confirmed booking na ho (90 min ke andar ki bhi). Seats chhoti karna bhi booked/baithi party se neeche nahi. Section off sirf jab us mein active table na ho; section id ka restaurant DB ke composite FK se bhi check hota hai.
- Faislay: find_free_table, create_booking_tx (party_too_large sirf active tables par), seat-table, POS tables aur Home ka table count sirf is_active; 90 minute aur busy-status logic waisa hi. Floor se Clear table booking wale session par booking ko completed bhi karta hai (warna 90 min busy rehti).
- Baqi masail: deactivate ka check aur update alag steps hain (booking beech mein aa jaye to bahut kam imkaan, race); floor ka UI browser mein login ke sath dekha nahi gaya (staff cookie banane se pehle poochna hota hai); section reorder up/down buttons se, drag nahi; table delete ka koi raasta nahi.

## Agla stage
B5 (Reports: dashboard-stats aur lib/profit-data.ts ka wahi hisaab), B10 (har page ka andar ka look naye glass design mein). P3a (Tables) ho gaya. Navigation mein naya page lib/nav.ts mein ek line se judta hai. B2 commit/push ke baad.

## B2 (cost, expenses, profit) ka khulasa
- Status: migration 0025 owner ne run ki; menu editor mein Cost (owner), POS/Orders board par owner ki "Cost · Profit" line, Home par Net profit card, /dashboard/expenses (add, filter, void, summary); lint, type-check, build, poora suite pass.
- Faislay: cost alag private table menu_costs mein (menu tables public hain); snapshot create_order_tx DB mein nikalta hai; size chuna ho to sirf size ki cost (item ki cost par fallback nahi); extra ki cost khaali = "maloom nahi" (0 likhna hoga); cost_total = maloom lines ka jod, cost_complete batata hai.
- Faislay: munafa = subtotal - discount - cost_total (delivery, service, tax, rounding bahar; cancelled bahar); manager ki menu save cost ko naam se mila kar mehfooz rakhti hai; cost menu_changes mein nahi likhi jati; kharcha void hota hai, delete nahi.
- Baqi masail: purane orders ki cost null (backfill nahi); category/restaurant-level extras ki cost editor se set nahi hoti; kharchon ki category ko band/rename karne ka UI nahi; Expenses page pehli visit par default categories banata hai.
- Agla: B5 Reports (charts) loadProfitSummary aur dashboard-stats ka hisaab use kare.

## B4c (bill split) ka khulasa
- Status: migration 0030 owner ne run ki (order_payments.payer_label, record_payment_tx + p_payer_label/p_payer_limit, purana 7-arg drop); lib/bill-split.ts (pure), lib/split-receipt.ts, /api/staff/split-bill, record-payment mein split+guest, payment popup mein "Split bill" (pos/split-bill.tsx), print bill ?split= par har guest ki 80mm receipt (print/receipt-paper.tsx); lint, type-check, build, poora suite pass.
- Faislay: split save nahi hota (link/request mein aata hai), server har dafa saved order se dobara hisab karta hai; largest remainder se har hissa (subtotal, discount, delivery, service, tax, rounding) alag baanta jata hai, jama hamesha exact; guest total rounding step ke units mein (PKR poore rupay); equal = barabar weights (totals mein max 1 unit farq, 0.01 par guest ki Rounding line 0), items = guest ke items ka subtotal, shared item pence mein barabar; raqam mode mein raqam step ka multiple.
- Faislay: guest payment par label "Guest N" aur limit = us ka hissa, DB lock ke andar (payer_overpayment); order ke purane qaide (overpayment, idempotency, cancelled, refunded) wahi. Har guest ka hissa alag rakha hai taake "tax by payment method" stage sirf guest ka tax badal sake.
- Baqi masail: split badalne par purani payments label se hi ginti hoti hain (Guest 2 ka matlab naye split mein badal sakta hai; order total ki hadd phir bhi lagti hai); split ke baad items jode/void kiye to "by items" split dobara banana parta hai; Split bill UI browser mein login ke baghair nahi dekha.

## B4b (cancel, void item, refund) ka khulasa
- Status: migration 0029 owner ne run ki (orders cancel_*/refunded_amount, order_items voided_*, order_payments kind/refund_reason/staff_id, payment_status + refunded/partially_refunded, record_refund_tx, cancel_order_tx, void_order_item_tx; record_payment_tx/add_items/merge voided ko chhorte hain); /api/staff/{cancel-order,refund,void-item}, Orders board par Cancel/Refund/Void dialogs (lib/order-adjust.ts); lint, type-check, build, poora suite pass.
- Faislay: paid_amount = net (payments - refunds), refunded_amount alag; refund ke baad bill settled (owed 0, nayi payment 409); part-paid order ka refund mana (baqi lo ya cancel karo); staff sirf 'new' + bilkul unpaid cancel kare, baqi cancel_order; completed cancel nahi (refund karo); paisa ho to sirf "Cancel and refund" (poora net, ek transaction, order row pehle update to refund fail = cancel rollback).
- Faislay: void sirf payment se pehle, aakhri line nahi (cancel karo); fixed discount naye subtotal/cap ke andar clamp, percent cap tak; delivery fee order wali; voided line bill se bahar, KOT par VOID, agent lookup mein nahi. Reports: refund ka bina-tax hissa sales aur profit se ghata (refundSalesPence), cancelled bahar.
- Baqi masail: void par tax/service ki aaj ki settings lagti hain (add-items jaisa); refund/cancel ka UI sirf Orders board par (Tables/POS mein nahi); order_events dekhne ka alag page nahi; cash refund ka drawer hisaab B6 mein (kind='refund' + method='cash'). UI browser mein login ke baghair nahi dekha.

## B4d (WhatsApp shukriya + Google review button) ka khulasa
- Status: migration 0031 owner ne run ki (restaurant_messages private table, settings RPC mein 'messages' section + audit); lib/whatsapp-link.ts (pure), lib/thankyou.ts, /api/staff/thankyou (message/set_phone/clicked), button payment panel (paid ke baad + optional phone), Orders board aur bill print toolbar mein; Settings card (link, template, preview, Default par wapas, reminder).
- Faislay: review link/template restaurants mein nahi (anon read policy) balkay restaurant_messages (RLS on, koi policy nahi); phone orders.customer_phone mein (+92 format); wa.me ek asli link (target _blank, noopener), koi API ya auto-send nahi; review gating nahi; naya capability send_thankyou (sab roles), Settings sirf owner.
- Faislay: allowlist hosts exact ya "www." ke sath (maps.google.com nahi); khali review link = review wali line hatti hai; default template DB mein null; cancelled/merged par button nahi aur API 409; click = order_events 'thankyou_clicked'.
- Baqi masail: normalizePkPhone sirf Pakistani mobile maanta hai (UK numbers par link bina number ke khulta hai); purana /api/orders (x-tool-secret GET) pehle se customer_phone lautata hai, is stage mein nahi chheda; UI browser mein login ke baghair nahi dekha.

## B4a (hold/resume, table badalna, merge) ka khulasa
- Status: migration 0027 owner ne run ki (held_carts, order_events, orders.status 'merged', move_table_tx, merge_orders_tx, record_payment_tx + merged); POS mein Hold / Held orders, Tables page par Move table / Merge orders; lint, type-check, build, naye tests pass.
- Faislay: hold ka quote server rakhta hai (browser ki qeemat ignore), resume par dobara hisab aur farq dikhta hai; resume held cart ko usi statement mein hata deta hai (do staff ek cart resume nahi kar sakte). Move = session ki table badalti hai, order number wahi; seats kam hon to sirf warning; double-seating ka partial index barqarar.
- Faislay: merge target order ke discount ke sath sab items ka computeBill dobara; source 'merged' (paisa zero, items target mein), sales/profit/board/tables bill se bahar (isExcludedStatus); payment wale, cancelled/completed/merged ya takeaway order merge nahi hote; source table tabhi free jab us par aur live order na ho. order_events: table_moved, merged_in, merged_into.
- Baqi masail: source ka discount merge mein nahi jata (sirf target ka); held cart resume ke baad browser band ho jaye to cart chala jata hai; order_events ka dekhne wala UI nahi (aglay stages); move/merge ka UI Tables page par hai, POS table picker mein nahi.

## A3b (Home dashboard) ka khulasa
- Status: Home /dashboard par, orders board /dashboard/orders par (nav: Home, Orders); lib/dashboard-stats.ts (pure hisaab), lib/dashboard-home.ts (loader + role gate), components/charts (CapsuleBars, Donut, Gauge, Sparkline), CountUp; lint, type-check, build, naye tests pass.
- Faislay: Sales = total - tax_amount, cancelled bahar (Reports bhi yahi use kare); muddat restaurant ki timezone se (Aaj = raat 12 se, business_day_start B5 mein); staff ko sales/reports ka koi field nahi (loader query hi nahi karta); order type = table_session/table_booking dine-in, delivery, baqi takeaway.
- Baqi masail: mahine ka data 1000-row pages mein padha jata hai (SQL aggregate B5 mein); staff ka screenshot nahi bana (live staff account nahi); Overview placeholder page abhi nav mein hai (B5 mein Reports se badlega).

## A3a2 (theme ke teeno rang) ka khulasa
- Status: resolveTheme (lib/color.ts), lib/chart-palette.ts (--chart-1..8), lib/brand-logo.ts, top bar mein logo badge, globals.css naye tokens (brand/sage/highlight), lite mode theme se; lint, type-check, build, pure tests (+theme.pure.test.ts) pass. Poora suite: 681 pass + olive-onboarding.test.ts (live data ke mutabiq mazboot kiya, 12 pass); commit ka intezar.
- Faislay: brand=primary (buttons, active), sage=secondary (chips, inactive, borders), highlight=accent (qeematein, totals, notification dot); canvas primary ka bohat gehra tint; Napoli ke apne rang (slate/neela). Purani accent classes brand/highlight mein badli (bg-accent -> bg-brand waghera).
- Faislay: chart palette = brand + sage + highlight + unse bane rang, farthest-first (min deltaE 14), red-green paas paas nahi, 3:1; abhi koi chart nahi (A3b). KpiCard mein optional tone 1-8.
- Baqi masail: olive-onboarding.test.ts ab cookie DB ke session_version se banata hai aur owner-editable settings ka behaviour (max discount) check karta hai, fixed facts sakht. Dev warning (purana): verifySession mein Date.now() prerender.
- Screenshots design-samples/a3a2/ (gitignored). resolveAccent ab layout mein use nahi hota (tests ke liye rakha).

## A3a (glass design system) ka khulasa
- Status: tokens (globals.css), lib/color.ts, lib/nav.ts, lib/lite-mode.ts, naye components/ui, app-shell.tsx (sidebar, top bar, avatar menu) aur login ka naya look tayyar; lint, type-check, build, poora suite pass; commit ka intezar. Screenshots design-samples/a3a/ (gitignored).
- Faislay: purane tokens (surface/line/ink) hi glass values par le gaye, is liye saare purane pages khud naye look mein; accent resolveAccent() se (AA text, bohat gaharay accent halke kiye jate hain); print pages/readableOn/print.css untouched.
- Faislay: Lite mode = html[data-lite] (blur/animation band, splash hidden); default weak device (<=4 cores) ya reduced-motion; user ka choice localStorage "dash-lite" mein, page paint se pehle inline script lagu karti hai.
- Baqi masail: Orders page par apna "New Order" button top bar ke saath doharaya hai (B10 mein hataya jaye); search bar abhi nahi; Fraunces font hata diya (headings bhi Plus Jakarta Sans).

## A2 (P8c) ka khulasa
- Status: migration 0023 owner ne run ki; lint, type-check, poora suite (38 files, 611 tests) aur build pass; commit ka intezar.
- Faislay: capabilities sirf `lib/permissions.ts` mein; cookie mein `ver` (bina ver = 1, deploy par logout nahi); password change/reset, deactivate, role change = version +1; activate version nahi badhata.
- Faislay: owner apne aap ko role/deactivate/reset nahi kar sakta ('self'); aakhri active owner protected; reset login lock bhi hata deta hai; naya password 16 chars, sirf ek response mein.
- Must-change: layout har page par sirf password form, API 403 `password_change_required`; nav link `app/dashboard/nav-links.tsx` mein (lib/nav.ts A3a mein banega).
- Security fix: password page ka ghalat "current password" ab login wale lockout counter mein (checkOwnPassword, 5 ghalat = 15 min lock, 429 "locked"); sahi password counter saaf karta hai.
- Security fix: anon key se dono staff functions par 42501 permission denied ka test; authenticated role ka check owner ke SQL Editor wale read-only query se (test mein user JWT nahi). Baqi: `create-staff-account.mjs` sirf owner/staff.

## A1b ka khulasa
- Status: docs + scripts tayyar, commit ka intezar.
- Faislay: pure tests ka naam `*.pure.test.ts`; alag `vitest.pure.config.mts` (globalSetup nahi).
- Baqi masail: branding aur receipt tests env keys maangte hain, isliye pure nahi. Do vitest runs ek saath mat chalao: ek ka globalSetup doosre ke "vitest-run-" rows mita deta hai (full run mein staff-login 5 tests isi se fail hue, akele pass; 10 tests, 30s). Full suite ~600s.

## A3a Olive brand colours
- Olive logo ka asli rang gold #CFB12C (+ hara #009147); DB theme gold #C9A227 usi family ka hai, isliye DB nahi badli. `lib/color.ts` mein 3 darje (button, highlight, ink) aur `lib/login-theme.ts` (host se login: POS host = Olive logo+naam+gold, baqi neutral grey). Gradient `.glass-accent` halka kiya.
- Tests: color.pure + login-theme.pure naye (pure suite 13 files pass). Screenshots: design-samples/a3a-olive/.

## B4a2 (chalte bill mein items jodo) ka khulasa
- Status: migration 0028 owner ne run ki (orders.items_added_at, add_items_to_order_tx); /api/staff/add-items; POS busy table par dialog (bill mein jodo / alag bill / doosri table) aur label "Busy · amount · min"; lint, type-check, build, poora suite (60 files) pass.
- Faislay: qeemat/cost server se (priceLines + order_line_unit_cost), total computeBill se poore order par, order ka apna discount; payment/cancelled/merged/completed/cleared par 409; ready order wapas preparing (naya status nahi); KOT "?addition=<event id>" par sirf naye items; order_events: items_added, separate_bill. Alag naya bill par server koi rok nahi.
- Faislay: plain clear-table ab server par baaki raqam par 409 (BILL_UNPAID_ERROR); sirf clear_unpaid (owner/manager) se clear; bina order ya paid table waise hi clear. Bookings board aur Tables floor is 409 par ruk kar message dikhate hain.
- Baqi masail: add mode mein discount/note nahi badalte; held cart add-mode mein hold nahi hota; POS ka naya dialog browser mein dekha nahi; item hatana/void B4b mein.
- Test: staff-endpoints ka cleared-table test ab clear_unpaid use karta hai (session par pehle se unpaid orders).

## B4a+ Tables card shortcuts
- Busy table card: "Items jodo" (`/dashboard/pos?table=<id>`, POS usi table ki session par dine-in khulta hai), "Payment lo" (mojooda `PaymentDialog` + `/api/staff/record-payment`, `take_payment`), "Bill print" (`printBillHref`, `print_bill`). Har unpaid order ka apna Payment button.
- "Clear table" sirf jab saare orders poori tarah paid (ya table par koi order nahi). Table khud clear nahi hota. Helpers pure: `lib/tables.ts` (owedPence, unpaidOrders, readyToClear, busyTableActions, tableForPos). Tests: `tests/table-card-actions.pure.test.ts`.
- "Clear anyway" (bill baaki, customer chala gaya): sirf owner/manager (naya capability `clear_unpaid`), confirm dialog mein baaki raqam. Mojooda `/api/staff/clear-table` mein `clear_unpaid: true`; staff ko server par 403. Har baaki order par `order_events` mein `cleared_unpaid` (kaun, order, baaki, total); order Orders board par rehta hai.
- Fix (Take bill "stuck"): glass cards par `backdrop-filter` hai, is liye card ke andar `position: fixed` popup screen ke bajaye card ke hisaab se khulta tha. Shared `Modal` (`app/dashboard/pos/dialogs.tsx`) ab `createPortal` se `.dash` wrapper mein render hota hai (body mein nahi: theme colours `.dash` par hain), z-60 (topbar z-30, nav z-40 se upar), peeche ka page scroll lock, Escape/parda-click wahi. Sab popups (payment, held, POS) isi ek Modal se.
- Label "Payment lo" -> "Take bill" (kai orders par "Take bill · <number>"); Tables card se "Items jodo" hata (POS `?table=` code baqi, B4a2 ke liye). Test: `tests/modal-portal.pure.test.ts` (source-level; asli layout browser mein dekhna hoga).
- Tests: `tests/clear-anyway.test.ts` (live) + pure additions. Koi migration nahi. (Fixed in B4a2: plain clear ab server par payment check karta hai.)

## P4 (Reports) ka khulasa
- Status: migration 0032 owner ne run ki (restaurants.business_day_start + settings 'reports' section); /dashboard/reports (view_reports), /api/staff/reports, lib/reports.ts (pure) + lib/reports-data.ts; nav mein Overview ki jagah Reports, overview/stats redirect.
- Faislay: sales = total - tax - refund (ex tax), cancelled/merged bahar (Home wala rule); tax collected = tax - refund ka tax hissa; item "Amount" = line totals (order discount se pehle); payment methods = muddat mein li gayi payments minus refunds (payment ke waqt se).
- Faislay: profit (gross, item cost, expenses, net, item profit) sirf view_profit; manager ke liye cost columns aur expenses query hi nahi hote; cost_complete=false par saaf note.
- Baqi masail: Home ka "Today" abhi aadhi raat se (business_day_start sirf Reports mein); net profit ka % farq pichli muddat ghate mein ho to nahi dikhta; page browser mein screenshot se nahi dekha.
- Tests: tests/reports.pure.test.ts (23) + tests/reports.test.ts (live, 11); nav/dashboard-home tests Reports ke mutabiq badle. Poora suite 69 files; top-item naam row order par depend karta tha (fix: sab se zyada biki spelling).

## Olive menu update (PDF "FINAL 30-11-2026")
- Migration 0033 (owner ne run ki; rollback `supabase/rollback/0033_olive_menu_update_rollback.sql`): sirf Olive, 76 items ki PKR qeematein badli, soup sizes Double/Family, pizza sizes M/L/XL, Fish & Chips (Sea Food), Hot Beverages (Matka Chai, Qehwa); 20 items + 5 categories (Murgh Handi, Shahi Mutton, BBQ, Raita, Tandoor, 2 drinks) archive (delete nahi); wings ke 2 placeholder sizes hatay.
- Website `data/sites/olive-n-spice/menu.ts` naye menu ke mutabiq (Mughlai & BBQ group aur hero slide hata di); `tests/olive-onboarding.test.ts` ab sirf non-archived rows milata hai.
- Baqi: `menu_costs` purani qeematon ke hisab se hain (owner Menu page se naye cost daale); PDF mein "Service Charges 7%" hai, Settings owner khud check kare.

## D1 (website online order API) ka khulasa
- Status: migration 0039 owner ne run ki; `POST /api/public/orders` + `GET /api/public/order-options`, `lib/online-order.ts` (pure) + `lib/online-order-server.ts`; tests: online-order.pure (15) + online-orders live (27). Feature har restaurant ke liye default OFF.
- Faislay: order `orders` mein nahi, alag `online_orders` table mein 'pending_approval' (kitchen/shift/reports/tables ko kabhi nazar nahi aata); accept par D2 `create_order_tx` se asli order banayega (`orders.source='website'` allowed). Number `W-0001` alag series (A- series mein gap nahi); reject/expire par W mein gap theek hai.
- Faislay: restaurant sirf host (SITE_HOST = Olive) ya `slug` (`restaurants.public_slug`) se; IP sirf salted hash; limits 5/IP/10 min, 3 pending/phone, honeypot `website`, idempotency_key, 16 KB body, CORS sirf site host + same origin. Expiry 60 min: create par aur `expire_online_orders()` (D2 inbox khulte waqt bulao).
- Baqi masail: switches abhi sirf DB se badalte hain (settings page D2); phone sirf Pakistani format; D2 POS inbox (accept/reject, table session), D3 menu, D4 cart/checkout.

## D2 (POS online orders inbox) ka khulasa
- Status: migration 0040 owner ne run ki; `/dashboard/online-orders` (capability `handle_online_orders`: owner/manager/staff), `/api/staff/online-orders` (GET list / ?view=summary, POST accept|reject), `lib/online-inbox.ts` (pure) + `lib/online-inbox-server.ts`; Settings "Online ordering" card (owner, section 'online'); tests online-inbox.pure (15) + online-inbox live (18) pass.
- Faislay: Accept = ek DB function `accept_online_order_tx` (row lock, create_order_tx ya add_items_to_order_tx, row 'accepted' + order_id, order_events 'online_accepted'); double Accept par sirf ek order. Total = D1 snapshot (dobara pricing nahi); running bill mein jodne par B4a2 ke qaide se poora bill (discount/service charge) dobara. Source 'website', payment_method 'cash', `orders.online_order_number` = W- number (board par dikhta hai).
- Faislay: Reject = `reject_online_order_tx`, 5 wajahein ('other' par note zaroori), rejected_by audit; expired orders inbox khulte/poll par expire ho kar "Rejected/Expired" tab mein. Alert: har 12 s poll (feature off aur kuch pending na ho to 60 s), nav badge ginti, tab title "(n)", Web Audio beep + mute (pehli click par audio ijazat); offline mein poll aur Accept/Reject band.
- Baqi masail: customer ko automatic paigham nahi (v1, staff phone/WhatsApp link se); W- number KOT/bill kaghaz par nahi chhapta; inbox/settings UI browser mein login ke saath nahi dekha (staff cookie ke liye owner ki ijazat chahiye); realtime nahi, polling.
- Test note: DB ki ghari local se ~1 s aage ho sakti hai; reports test accept ke baad local ghari ke order created_at se aage nikalne ka intezar karta hai.

## D3 (website menu from POS database) ka khulasa
- Status: `/olive-n-spice/menu`, home hero aur Chef's Specials ab POS DB se (`lib/public-menu.ts` pure, `lib/public-menu-data.ts`, `app/olive-n-spice/_lib/site-menu.ts`, 60 s cache); koi migration nahi. Tests: public-menu.pure (12) + public-menu live (5) pass; lint, type-check, build pass. Poora suite (99 files) pass; ek file (check-availability) ek dafa `fetch failed` se girti thi, akele chalane par 13/13 pass. Pehle VPN ke saath network slow tha (suite 65 min, 29 fail); VPN band karke 39 min.
- Faislay: naam/qeemat/sizes/extras/photo/order POS se; group, Chef's Special, serving, note, khali description/spice static file se naam ke mel se. Sirf available aur non-archived items. DB error par aakhri theek menu, warna saaf message (home par static file).
- Muqabla (`node --env-file=.env.local scripts/menu-diff.mjs`): Olive 78/78 items, sirf Cheese Stick Pizza ka "M" label farq. Napoli ka website nahi.
- Baqi masail: photo abhi render nahi hoti (data mein `imageUrl`); last-good cache sirf ek server instance mein; item `id` ab POS ka UUID (D4 cart ke liye).
## D4 (website cart, checkout, confirmation) ka khulasa
- Status: menu par Add button (size/extras ho to dialog), floating cart bar + sheet (qty, hatana, note, localStorage per restaurant, memory fallback), order type -> details -> review -> Place order -> confirmation (3 matn). `lib/web-order.ts` (pure) + `app/olive-n-spice/_components/order/*`; order-options mein `bill` add. Migration nahi. Tests web-order.pure (30) pass; browser pane mein mock fetch se poora dine-in safar dekha.
- Faislay: online ordering OFF ho to Add buttons chhupe rahte hain (menu pehle jaisa); band/closed par cart khulta hai magar Checkout disabled + wajah. Summary wahi computeBill (server jaisa), server ka total hi asal. Retry wahi idempotency_key, cart badle to nayi key. Phone sirf Pakistani format.
- Baqi masail: item ke muft choices (jaise "Mild/Hot") dialog mein nahi; Napoli ka website nahi, is liye Napoli par test sirf API/slug se; asli phone par QR se manual checklist baqi; order ke baad customer ko status nahi milta (D2 jaisa).
## D4b (event enquiry form + POS Event enquiries) ka khulasa
- Status: Events page ka form live (switch ON par), `POST /api/public/event-enquiries`; POS Bookings > "Event enquiries" tab (`?tab=events`), nav badge, beep/mute, tab-title ginti (`event-enquiries-alert.tsx`), Settings card "Event enquiries" (section `events`). Migration 0041 (`event_enquiries`, `event_enquiry_events`, 2 functions, switch default OFF) chal chuki; 31 naye live tests + pure tests, poora suite 1546 pass, build OK.
- Faislay: table bookings se alag table (availability logic ko khatra nahi); reference `E-0001` global series; limits phone 3/din, IP 5/10 min; "New" filter = new + contacted, badge sirf `new`; Contacted sab roles, Confirm/Decline/Cancel owner+manager (`decide_event_enquiries`); same-date confirmed par sirf warning; website switch 30 s cache (`_lib/site-events.ts`), fail closed.
- Baqi masail: WhatsApp/phone push notification nahi (WhatsApp agent stage); event tab ko internet chahiye (offline cache sirf table bookings ka); Olive par switch OFF hai, asli phone par manual checklist baqi; spam/purani enquiries ka auto-expiry nahi.

## D5 (online ordering end-to-end, emergency off, docs) ka khulasa
- Status: migration 0042 owner ne run ki (per-IP limit 5 se 15 / 10 min); `tests/online-e2e.test.ts` (15 live, throwaway restaurants) + receipt tests; `docs/ONLINE-ORDERING.md`. Lint, type-check, build pass; poora suite 1564 mein 1558 pass, 6 event-enquiries tests DNS (ENOTFOUND) se gire, woh file akeli 31/31 pass.
- Faislay: W- number bill par `Online W-0042` aur KOT par `Online: W-0042` (ek line, layout waisa). Master switch OFF = naya order 403, pending inbox mein rahte aur Accept/Reject hote hain, POS/payment/shift nahi rukte; event enquiries ka alag switch. Reject/Expire ka reports/shift par asar nahi; do web orders ek table par = ek bill, reports mein ek baar.
- Taqat: 20 ek ke baad aur 5 ek saath = alag W/A- numbers, duplicate nahi; ek IP se 15 order theek, 16va 429; phone par 3 pending ki hadd waisi hi.
- Baqi masail: event enquiries ki IP hadd abhi 5/10 min; Olive par ordering aur events OFF hain (checklist ONLINE-ORDERING.md mein); asli phone par QR se manual test baqi; customer ko automatic status paigham nahi.

## W1 (WhatsApp webhook, message log, test reply) ka khulasa
- Status: DONE, commit ka intezar. `/api/whatsapp/webhook` (signature check, 200 hamesha), `lib/whatsapp/*`, migration 0043 (whatsapp_numbers, whatsapp_messages, restaurants.whatsapp_agent_enabled OFF), `docs/WHATSAPP-AGENT.md`.
- Faislay: maujooda Conversations tab placeholder tha (koi table nahi), is liye naye tables; allowlist ke baahar koi jawab nahi; tests `tests/whatsapp.pure.test.ts` (mock, network-free).
- Baqi: migration run, Meta console setup, Napoli par flag Samar khud ON karega. W1b: Conversations tab, W2/W3: agent ka dimaagh.

## W1b (WhatsApp chats in POS, handoff alert, staff reply) ka khulasa
- Status: code aur mock tests done, commit ka intezar. Migration 0044 owner ko deploy se PEHLE chalani hai. Detail: `docs/WHATSAPP-AGENT.md`.
- Faislay: alag `whatsapp_chats` table; RLS ON bina policy (staff login Supabase Auth nahi, is liye filter server par); routes `/api/staff/whatsapp*`; closed chat naye paigham par leo.
- Customers tab `?phone=` se ek customer ke orders dikhata hai (baqi tab abhi placeholder).
- Baqi: nayi Supabase queries asli DB par nahi chali (migration ke baad Napoli par haath se test); UI login ke saath asli data par nahi dekha.
- Agla: W2/W3 (Leo ka dimaagh).

## W2 (WhatsApp agent tools) ka khulasa
- Status: DONE, push ho gaya. Migration 0045 owner ko chalani hai (WhatsApp auzaar istemal hone se pehle). 7 auzaar (menu, info, history, order request, event enquiry, order status, handoff): `lib/whatsapp/agent-tools.ts`, `agent-rules.ts`, `agent-store.ts`, `tool-schema.ts`; detail `docs/WHATSAPP-AGENT.md`.
- Faislay: website aur WhatsApp ek shared `submitOnlineOrder` (+ `createEventEnquiry`); order sirf `online_orders` request (channel whatsapp), asli order staff ke Accept par. Restaurant/phone sirf webhook context se. Hadein: 20/item, 40 items, total 50,000, 10 request/ghanta, 30 call/minute.
- Tests: `tests/whatsapp-tools.pure.test.ts` (40, in-memory fake DB). Webhook abhi auzaar nahi bulata (W3).
- Baqi: 30 call/minute ki hadd server instance ki memory mein hai; asli DB par 0045 ke baad Napoli par haath se ek order request test; Olive par delivery areas 0 hain (delivery refuse hogi).
- Machine note: `npm run type-check` Node 26 ke V8 bug se crash hota hai; `node --no-turbofan node_modules/typescript/bin/tsc --noEmit` chalta hai.

