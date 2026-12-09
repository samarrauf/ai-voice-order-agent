# ARCHITECTURE

Next 16.4.6 / React 19.3 / Supabase / vitest 5 / zod 4. Koi secret ya key ki value is file mein nahi. Naye session ke liye: pehle yahan dekho, phir sirf mutaliqa file kholo.

## 1. Top-level folders
- `app/` App Router: `api/`, `dashboard/`, `olive-n-spice/` (public site), `test-chat/`, `page.tsx`, `layout.tsx`, `globals.css`
- `components/charts/` CapsuleBars, Donut, Gauge, Sparkline (inline SVG/CSS, --chart-1..8) | `components/ui/` shared UI (CountUp bhi), import from `@/components/ui`: GlassCard (default/accent/flat), Card, KpiCard (accent, icon, count-up), Button (primary/secondary/ghost), IconButton, Badge (=Pill), FilterChips (=FilterPills), SearchInput, Avatar, Tooltip (CSS), SectionHeader, EmptyState, Skeleton, PageHeader, PillTabs, StatusBadge, Notice, ErrorState, PageSkeleton, `.field` input class (globals.css), dashboard popups: `app/dashboard/confirm-dialog.tsx` useDialogs() confirm/prompt, NAV_ICONS (icons.tsx, lucide)
- `lib/` server logic (neeche section 2) | `data/sites/olive-n-spice/{config,hero,menu}.ts` typed site data
- `supabase/` `migrations/`, `seed.sql` (Napoli), `seed/olive-n-spice.sql`, `seed_tables.sql`
- `scripts/`, `tests/`, `test-results/`, `design-samples/` (gitignored), `public/`, `proxy.ts`, `.claude/launch.json`
- Config: `vitest.config.mts`, `vitest.pure.config.mts`, `eslint.config.mjs`, `tsconfig.json`, `next.config.ts`

## 2. lib/ modules
- `auth.ts` requireToolSecret (x-tool-secret, hashed constant-time compare; null = ok)
- `permissions.ts` STAFF_ROLES (owner/manager/staff), CAPABILITIES map, `can(role, capability)` (pure; nav bhi use karta hai). Naye checks hamesha isi se.
- `session.ts` signed staff cookie {sid, rid, role, ver, exp}, SESSION_COOKIE="staff_session", 12h, hasRole (owner > manager > staff); `ver` na ho = 1
- `staff-auth.ts` requireStaff({role?, allowPasswordChange?}) / requireCapability / getStaffFromRequest / restaurantMismatch (API)
- `staff-page.ts` requireStaffPage({role?, allowPasswordChange?}) / requireCapabilityPage / getStaffSession / PASSWORD_PAGE (pages)
- `staff-active.ts` confirmStaffActive (DB recheck: active, restaurant, session_version, role, must_change_password; fails closed)
- `staff-login.ts` authenticateStaff (lockout 5 tries / 15 min), loadLoginState | `passwords.ts` scrypt hash, generatePassword (16 chars)
- `staff-accounts.ts` Staff API zod schemas, NEW_USERNAME, STAFF_ERRORS
- `hosts.ts` routeForHost, SITE_HOST, POS_HOST
- `money.ts` CurrencyCode (GBP/EUR/USD/PKR), CURRENCY_CONFIG, formatMoney, max*For, speechWordFor
- `order-pricing.ts` zod itemSchema, priceLines, toOrderItemsPayload, discountSchema, computeBill, billForResponse, deliveryFeePence, ROUNDING_STEPS, BILL_SETTINGS_SELECT
- `delivery.ts` delivery rules (postcode/areas/none) | `staff-delivery.ts` POS side
- `booking.ts` shared availability/create-booking | `opening-hours.ts` checkOpen | `restaurant-status.ts` open/closed + next open
- `order-lookup.ts` past order by number+phone | `caller-details.ts` junk guard
- `dashboard-stats.ts` Home/Reports ka pure hisaab (Sales = total - tax, cancelled bahar, restaurant timezone, periods, buckets, shares) | `dashboard-home.ts` Home loader (role gate: view_reports ke bina sales query hi nahi) | `count-up.ts` CountUp ka hisaab | `color.ts` contrast, resolveTheme (primary/secondary/accent -> brand/sage/highlight tokens, AA safe; print uses branding.readableOn) | `chart-palette.ts` 8 chart colours (--chart-1..8) | `brand-logo.ts` top-bar logo or first letter | `nav.ts` NAV_ITEMS + navFor(role) + pageTitleFor (nayi page = ek line) | `lite-mode.ts` decideLite + LITE_INIT_SCRIPT
- `reports.ts` (pure, P4) Reports ka saara hisaab: reportPeriod (today/yesterday/7d/30d/month/custom, restaurant timezone + business_day_start), businessDateOf, kpisFor (sales ex tax, tax net of refunds, discounts), hourly/daily series, topItemsFor, paymentsByMethod, sourceShares, typeSharesFor, unpaidOrders, buildReport (profit sirf withProfit) | `reports-data.ts` (server) loadReport(rid, role): cost columns/expenses sirf view_profit ke liye query
- `order-adjust.ts` (pure, B4b) reasons presets, reasonSchema, owedPence (total - net - refunded), cancelNeeds, clampDiscount, kindOfOrder, refundSalesPence (reports)
- `tables.ts` (pure) tables zod (tableActionSchema), bulk limits (200), restaurantNow, liveState, isUpcomingBooking | `tables-data.ts` (server) loadFloor (live state + running bill), tableBlockers
- `profit.ts` (pure) munafa ka rule (item_profit, orderProfit), unitCostFor (= DB order_line_unit_cost), summarizeProfit | `profit-data.ts` (server, owner-only callers) loadCostMaps, loadCostsById, loadProfitSummary | `orders-board.ts` loadBoardOrders(rid, role): cost columns sirf view_profit ke liye select | `expenses.ts` (pure) expense zod, PAID_FROM, date ranges (rangeForDates, expenseFilter, rangeForHome)
- `whatsapp-link.ts` (pure, B4d) normalizePkPhone (+92...), buildThankYouMessage (placeholders, khali review = line hatao), buildWaLink, isAllowedReviewUrl, DEFAULT_THANKYOU_TEMPLATE | `thankyou.ts` (server, B4d) loadThankYouSettings (restaurant_messages), thankYouFor (text + wa.me url)
- `shifts.ts` (pure, B6) shiftActionSchema, parseShiftTotals, methodRows, nonCashNet, differenceKind, SHIFT_ERRORS | `shifts-data.ts` (server) loadOpenShift, loadShift, loadShiftTotals (DB shift_totals), listShifts, staffNames, shiftRequirement
- `bill-split.ts` (pure, B4c) splitSpecSchema, allocate (largest remainder), computeSplit, encode/decodeSplit (?split= link) | `split-receipt.ts` buildSplitReceipts (one receipt per guest)
- `branding.ts` name/colours | `receipt.ts` receipt model | `receipt-data.ts` loadPrintData(orderId, restaurantId) | `print-links.ts` printBillHref/printKotHref
- `settings.ts` owner settings validation | `speech.ts` speech helpers | `timing.ts` timed/startTimer
- `agent/` system-prompt, prompt-variants, status-context, tools (voice agent prompt aur tools, per restaurant)
- `staff-order.ts` (server, P10) staffOrderSchema + buildStaffOrder: POS order ki pricing + create_order_tx args (manual-order aur offline-sync dono) | `pos-menu.ts` (pure) buildPosCategories/buildPricingRows + `pos-menu-data.ts` loadPosMenu (POS page aur offline snapshot)
- Offline POS (P10): `offline-queue.ts` (pure: queue entries, syncQueue ek-ek karke, outcomeFor, bannerFor, offlineReceiptText 80mm, staleKeys) | `offline-pricing.ts` (pure: OfflineSnapshot, priceOffline = priceLines+computeBill cached menu par, sirf andaza) | `offline-idb.ts` (browser IndexedDB "pos-offline": queue, snapshot, OFF-#### counter, device_id) | P10b: `offline-local.ts` (pure: localShiftState, localTableStates, appendTarget) | `offline-review.ts` (pure: review codes, reviewOptions, pickAddTarget) | `order-addition.ts` (server: add_items_to_order_tx args)
- D2: `online-inbox.ts` (pure: inboxActionSchema accept|reject, REJECT_REASONS, isLate 10 min, titleWithCount, unavailableItems, onlineSettingsWarnings, POLL_MS) | `online-inbox-server.ts` (loadInbox, loadInboxSummary, acceptOnlineOrder, rejectOnlineOrder) | `order-addition.ts` billForPricedAddition (snapshot items ke liye running bill)
- `supabase/server.ts` supabaseAdmin (service role, server-only) | `supabase/client.ts` anon, browser-safe

## 3. API routes (`app/api/**/route.ts`)
- Tools (requireToolSecret): `tools/` check-availability, check-delivery, create-booking, create-order, create-order-query, lookup-order, request-callback, restaurant-status, search-menu
- Staff (requireStaff): `staff/` cancel-order (B4b, cancel_order_tx), refund (refund_payment, record_refund_tx), void-item (void_item, void_order_item_tx), clear-table, manual-order, shifts (B6: GET open shift; POST open = take_payment, close = close_shift), split-bill (B4c, take_payment, read-only shares), thankyou (B4d, send_thankyou: message|set_phone|clicked), price-preview, record-payment, offline-snapshot (P10, GET menu copy, bina cost), offline-sync (P10: POST order|resolve, GET review list), seat-table, settings (settings_edit), update-booking-status, update-order-status, reports (P4, GET, view_reports; profit sirf owner), accounts (staff_manage: create/set_role/deactivate/activate/reset_password), expenses (manage_expenses: add/void/category_add), tables (tables_edit: sections + tables add/bulk/update/switch off), password (apna password, must-change mein bhi khula), online-orders (D2, handle_online_orders: GET inbox / ?view=summary, POST accept|reject)
- Public: `menu` (anon client, RLS, cached); `orders` (GET list, x-tool-secret chahiye); `chat` (test-chat backend, Anthropic, tool endpoints ko TOOL_API_SECRET se bulata hai)
- Webhooks: koi nahi (Vapi seedha /api/tools/* bulata hai)

## 4. Pages aur host routing
- Pages: `/`, `/test-chat`, `/olive-n-spice` (+ menu, events, reserve), `/dashboard` (Home: KPIs, charts; `home-parts.tsx`, `auto-refresh.tsx`) + `orders` (live orders board) + `online-orders` (D2 website orders inbox; `online-orders-alert.tsx` shell mein badge/beep/title) + `reports` (P4, owner/manager; overview aur stats ab yahan redirect) + `bookings, conversations, customers, menu, pos, settings, staff, password, stats, tables, login, expenses` (owner: kharche + profit summary), `/dashboard/print/{bill,kot}/[orderId]`
- `proxy.ts` (Next 16 "proxy" = middleware) -> `lib/hosts.ts` routeForHost(host, path). SITE_HOST olive-n-spice.vercel.app: /olive-n-spice/* par rewrite, /dashboard aur /api/staff = 404. POS_HOST olive-n-spice-pos.vercel.app: "/" -> /dashboard, /olive-n-spice = 404, noindex. Baqi hosts (localhost, previews, purana domain) unchanged.
- Host se restaurant NAHI chunta; restaurant session se aata hai. Proxy /dashboard aur /api/staff par cookie check karta hai (API: 401 JSON, pages: redirect /dashboard/login). Matcher: _next, dotted files, api/ (sirf api/staff chhor kar) bahar.

## 5. Migrations (`supabase/migrations`, 0015 maujood nahi)
0001 init schema (set_updated_at, generate_order_number) | 0002 search_menu fuzzy | 0003 create_order_tx | 0004 callback_requests | 0005 pre-orders (requested_time) | 0006 bookings (generate_booking_reference, find_free_table, create_booking_tx) | 0007 order_queries | 0008 POS foundations (source, table sessions) | 0009 table session safety | 0010 branding | 0011 booking statuses | 0012 booking busy statuses | 0013 POS payments (record_payment_tx) | 0014 source/payment guards | 0016 receipt branding | 0017 staff_accounts | 0018 settings audit | 0019 update_restaurant_settings_tx | 0020 revoke settings fn | 0021 currency rounding | 0022 delivery areas | 0023 staff management (manager role, session_version, must_change_password, staff_account_events, manage_staff_account_tx, change_own_password_tx) | 0024 menu editor (save_menu_item_tx, menu_changes, photos) | 0025 cost + expenses (menu_costs private table, order_items.unit_cost/line_cost, orders.cost_total/cost_complete, expense_categories, expenses, order_line_unit_cost, create_order_tx + save_menu_item_tx naye versions, ensure_default_expense_categories) | 0026 tables venue (table_sections, restaurant_tables.section_id/is_active/notes, find_free_table + create_booking_tx sirf active) | 0027 hold/move/merge (held_carts, order_events, status 'merged', move_table_tx, merge_orders_tx, record_payment_tx + merged) | 0028 add_items_to_order_tx | 0029 cancel/void/refund (paid_amount = net, refunded_amount, payment_status refunded/partially_refunded, order_payments.kind, order_items.voided_at, cancel_order_tx, record_refund_tx, void_order_item_tx; add_items/merge/record_payment naye versions) | 0030 bill split (order_payments.payer_label, record_payment_tx + p_payer_label/p_payer_limit) | 0031 thank-you (restaurant_messages private table, update_restaurant_settings_tx + 'messages' section) | 0032 restaurants.business_day_start + settings 'reports' section | 0033 Olive menu update | 0034 shifts (shift_id trigger on order_payments, require_shift, shift_totals, open_shift_tx, close_shift_tx, settings 'shifts') | 0035 offline sync (offline_submissions unique restaurant+client_key, create_offline_order_tx, resolve_offline_order_tx) | 0036 offline v2 (offline_submissions kind/device_id/review_code/seat_key; offline_seat_session, create_offline_order_v2_tx, resolve_offline_v2_tx, offline_shift_tx, offline_expense_tx) | 0037 revoke anon EXECUTE (search_menu, find_free_table, create_booking_tx) | 0038 refund method + shift (record_refund_tx per-method limit, cancel_order_tx "original", cash refund shift_required, no_shift event) | 0039 online_orders (D1) | 0040 D2 inbox (accept_online_order_tx, reject_online_order_tx, orders.online_order_number, online_orders.rejected_by/reject_note, settings section online)
- RPCs code se: create_order_tx, create_booking_tx, find_free_table, record_payment_tx, search_menu, update_restaurant_settings_tx, manage_staff_account_tx, change_own_password_tx. create_order_tx kai migrations mein redefine hui (0005, 0008, 0013, 0021, 0025): hamesha sab se naya version dekho.

## 6. Auth
- Staff: `authenticateStaff` + `loadLoginState` -> `app/dashboard/login/actions.ts` signSession (ver = session_version) -> cookie; must_change_password ho to /dashboard/password. API: `requireStaff(request, {role?})` / `requireCapability(request, cap)` -> {ok, staff} ya {ok:false, response}; `restaurantMismatch()` = 403. Pages: `requireStaffPage()` / `requireCapabilityPage(cap)`. Dono `confirmStaffActive` chalate. Logout: `app/dashboard/actions.ts`.
- session_version +1: password change/reset, deactivate, role change (DB functions mein) -> purani cookies 401. must_change_password: layout har page par sirf password form dikhata hai, API 403 "password_change_required" (sirf /api/staff/password khula).
- Staff page `app/dashboard/staff` (staff-manager.tsx): naya password sirf create/reset ke response mein ek dafa; aakhri active owner ko demote/deactivate nahi; owner apne aap ko role/deactivate/reset nahi kar sakta.
- Tools: `requireToolSecret(request)` pehli line.

## 7. Order aur bill
- `priceLines` (DB se prices) -> `computeBill` (tax, service charge, discount, delivery fee, rounding step, pence integer math) -> `billForResponse`. Text mein paisa sirf `formatMoney`.
- Order banana: `/api/tools/create-order` (voice) aur `/api/staff/manual-order` (POS), dono RPC `create_order_tx` + shared computeBill. Preview: `/api/staff/price-preview`. Payment: `/api/staff/record-payment` -> `record_payment_tx`.
- Hold/move/merge (B4a): `/api/staff/held-carts` (hold|list|resume|delete, hold_order), `move-table` (move_table_tx, move_table), `merge-orders` (merge_orders_tx, merge_tables = owner/manager). `lib/held-carts.ts` (pure: schema, compareQuotes). Source order of a merge = status 'merged' (`isExcludedStatus` in dashboard-stats: sales/profit/board/tables bill leave it out). `order_events` (server-written audit rows, later stages use it too). UI: `app/dashboard/pos/held-dialogs.tsx`, Move/Merge in `app/dashboard/tables/tables-floor.tsx`.
- Status: `/api/staff/update-order-status` (new|preparing|ready|completed; cancelled/completed final). Bookings: update-booking-status, seat-table, clear-table.

## 7b. Dashboard shell
`app/dashboard/layout.tsx` (session, branding, accent vars, pending-orders count, lite script) -> `app-shell.tsx` (client: top bar, avatar menu with `lite-switch.tsx`, `restaurant-clock.tsx`) + `nav-menus.tsx` (side rail: icon + name at 68.75rem+, icon + tooltip from md; phone bottom bar + "More" drawer; links only from `lib/nav.ts`; height rules `.nav-rail` in globals.css). Glass tokens/classes (.glass, .glass-accent, .stagger, html[data-lite]) `app/globals.css`.

Tab ka naam, favicon, apple-touch-icon aur manifest: `lib/pos-brand.ts` (login = session wala restaurant, warna host) -> dashboard layout `generateMetadata`; files `public/brand/pos/`. `app/favicon.ico` mat rakho (Next har page par laga deta hai); default icon `public/favicon.ico`.

## 7c. Cost aur profit (B2, sirf owner)
Cost `menu_costs` mein (menu tables par anon read policies hain, is liye wahan column nahi). Order bikne par `create_order_tx` cost khud nikalta hai (browser ki cost ignore). view_cost/view_profit/manage_expenses = owner. Cost sirf: price-preview (`lines[].cost`), orders board loader, menu page, Home `profit`, Expenses page. Bill/KOT/agent/website/manager/staff mein kabhi nahi (`tests/cost-profit.test.ts` har response ke keys dhoondta hai).

## 7d. Offline POS (P10)
`public/sw.js` (khud likha SW, scope /dashboard/, `/sw.js?v=<commit>` har deploy naya; POS page network-first + cache, _next/static cache-first, /api kabhi cache nahi, baqi dashboard pages offline = "needs internet" page; logout par CLEAR_PAGES) + `public/manifest.webmanifest`, `public/pos-icon.svg`. `app/dashboard/offline/` offline-provider.tsx (useOffline: online = navigator.onLine + server tak pohanch; probe 10s; sync 30s; snapshot 5 min; reviews 2 min; SW sirf production mein register) + offline-banner.tsx. App shell: banner, offline mein nav band, logout se pehle pending chetawani. POS: `pos/offline-pos.tsx` (OfflineSentDialog, offline payment, 80mm text receipt iframe se, OfflineQueuePanel + review). Offline: takeaway + baithi table par alag bill, discount, cash/card/other payment; band: delivery, hold, chalte bill mein jodna, table seat, split, KOT. Server farq par order nahi banata: offline_submissions 'needs_review'.

P10b: SW scope "/" ("/" aur "/dashboard" offline = saved POS redirect). Queue kinds: order (offline seat), payment, shift, expense; sab `/api/staff/offline-sync` (actions order|payment|shift|expense|resolve) device_id ke saath; tarteeb `orderForSync`. POS: `pos/offline-tools.tsx` (shift open/close, expense, "Needs internet"), TableDialog offline seat ("Open on this device · not synced"), review panel: add_to_table / other_table.

P10c (sirf parhna): `lib/offline-read-cache.ts` (pure: key = restaurant+user, strip cost/profit, label, unsynced-today total, clearAllReads) | `offline-idb.ts` idbReadStore | provider refreshReads (reports today + `/api/staff/bookings-cache`) | `app/dashboard/offline-view/` (SW offline mein Reports/Bookings/Menu yahan bhejta hai; Menu = POS snapshot) | logout `clearSavedPages` copies saaf karta hai.

## 8. Print
`app/dashboard/print/{bill,kot}/[orderId]/page.tsx`, `load.ts` (requireStaffPage + loadPrintData), `layout.tsx`, `print-controls.tsx` (400ms baad window.print()), `receipt-paper.tsx` (bill markup; split bills ?split= har guest ka ek paper), `print.css`. Buttons: `app/dashboard/print-buttons.tsx` (orders board, POS). B4d: `app/dashboard/thankyou-button.tsx` (ThankYouButton, ThankYouPanel) board, payment panel aur bill toolbar (`PrintControls extra`, kabhi paper par nahi). Links: `lib/print-links.ts`.

## 9. Tests
- `vitest.config.mts`: tests/**/*.test.ts, node, alias `@` aur `server-only` stub, setup `tests/helpers/setup.ts` (loads .env.local), globalSetup `tests/helpers/global-setup.ts`, fileParallelism false, 90s timeouts. Route handlers seedha call hote hain, asli Supabase par.
- `vitest.pure.config.mts`: sirf `tests/**/*.pure.test.ts`, na setup na globalSetup (network/secrets nahi).
- Naming: `*.pure.test.ts` = network-free (money, rounding, speech, print-links, host-routing, staff-session, permissions, system-prompt, system-prompt-variants); baqi live DB. branding aur receipt .env keys maangte hain isliye live mein hain.
- Helpers (`tests/helpers/helpers.ts`): RID (Napoli id), ITEMS, RUN_MARKER `vitest-run-<ts>-<rand>`, db, callTool, useOpenClock/useRealClock, cleanupTestOrders, orderBody, sessionToken, staffCookie. Fixtures: `tests/fixtures/`.
- Self-heal: `global-setup.ts` run se pehle/baad "vitest-run-%" rows hata deta hai aur live Napoli columns (is_accepting_orders, opening_hours, delivery_fee, tax/service/discount percent) snapshot kar ke wapas theek karta hai.

## 10. scripts/
`conversation-tests.ts` (text conversation tests; Napoli hours temporarily all-day, backup `test-results/opening-hours-backup.json`, output `test-results/phase2-conversations.md`) | `create-staff-account.mjs` (CLAUDE.md mein usage).

## 11. Scripts aur tooling
`dev, build, start, lint (eslint 9 flat, next core-web-vitals + typescript), type-check (tsc --noEmit, strict), test, test:pure, test:file`.

## 12. Env variable naam
NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, TOOL_API_SECRET, ANTHROPIC_API_KEY, SESSION_SECRET (VERCEL_OIDC_TOKEN bhi .env.example mein). `.env.example` committed, `.env.local` kabhi nahi.
