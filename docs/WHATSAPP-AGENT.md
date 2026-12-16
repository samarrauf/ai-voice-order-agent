# WhatsApp agent "Leo" (Meta Cloud API)

## W1 mein kya bana (sirf paipline, koi dimaagh nahi)
- Webhook `POST/GET /api/whatsapp/webhook` (`app/api/whatsapp/webhook/route.ts`), logic `lib/whatsapp/handler.ts`, bhejna `lib/whatsapp/send.ts`, signature `lib/whatsapp/signature.ts`, DB `lib/whatsapp/store.ts`.
- GET: Meta ka verification (verify token match, warna 403). POST: X-Hub-Signature-256 raw body par check (galat/missing = 401, kuch store nahi). Phir hamesha 200.
- Paigham `whatsapp_messages` mein (direction in/out, wa_message_id unique = duplicate dobara nahi). Status updates (sent/delivered/read/failed) purani "out" row badalte hain.
- Chain: phone_number_id -> `whatsapp_numbers` (active) -> restaurant ka `whatsapp_agent_enabled` (default OFF). Flag OFF = kuch store ya send nahi.
- Jawab: sirf `WHATSAPP_TEST_ALLOWLIST` ke numbers ko, ek fixed test text. Koi AI, order ya menu nahi (W2/W3).
- Migration `0043_whatsapp_agent.sql` (rollback `supabase/rollback/0043_whatsapp_agent_rollback.sql`). 

## W1b: POS mein chats, insan ka alert, staff ka jawab
- Migration `0044_whatsapp_chats.sql` (deploy se PEHLE chalao; rollback `supabase/rollback/0044_whatsapp_chats_rollback.sql`). Table `whatsapp_chats` = har number ki ek chat.
- States: `leo` (test jawab jata hai) -> `human_needed` (laal) -> `human_active` (staff ne jawab diya, peela) -> `closed`. "Leo ko wapas do" = `leo`. Band chat par customer dobara likhe to `leo`.
- Handoff: paigham mein insan/insaan/human/staff/manager/shikayat/complaint/refund. Customer ko EK dafa jata hai: "Staff ko bata diya hai, kuch der mein aap ko jawab milega." (flag ON aur allowlist wala number). `human_needed`/`human_active` mein test jawab band. W3 ke liye `markHandoff` (`lib/whatsapp/handoff.ts`).
- Alert: har dashboard page har 5s dekhta hai; Conversations par laal ginti, upar banner, aur awaaz jo chat khulne tak dohrati hai. 5 minute ke baad laal.
- Staff ko shift ke shuru mein POS khula rakhna aur ek dafa **"Awaaz chalu karo"** dabana zaroori hai (browser bina tap awaaz nahi bajata; page reload par dobara). POS band ho to koi alert nahi (SMS/call abhi nahi).
- 24 ghante ka qaida: customer ke aakhri paigham se 24 ghante tak hi staff free jawab bhej sakta hai; baad mein box band (templates abhi nahi). Staff jawab par allowlist lagu nahi, sirf flag + 24h; 1000 harf, 20 paigham/minute.
- Routes: `/api/staff/whatsapp` (GET), `/reply`, `/chat`; restaurant sirf login se (capability `handle_conversations`, sab roles).

## W2: Leo ke auzaar (tools). Abhi koi AI nahi, sirf auzaar
Server ke andar ke 7 chhote functions jo W3 ka Leo baad mein bulayega. Code: `lib/whatsapp/agent-tools.ts` (`runAgentTool`), qaide `agent-rules.ts` (pure), padhna `agent-store.ts`, Leo ko dikhne wali list + JSON schema `tool-schema.ts` (`AGENT_TOOL_DEFS`). Migration `0045_whatsapp_agent_tools.sql` (deploy se PEHLE chalao; rollback `supabase/rollback/0045_...`). Is stage mein webhook auzaar ko NAHI bulata: Leo ko kuch bheja ya parha nahi jata.

| Auzaar | Kya karta hai |
|---|---|
| get_menu | sirf available items; bina argument sirf category naam; `category` ya `query` se items (id, qeemat ya sizes, extras), 15 tak |
| get_info | hours (restaurant ke apne opening_hours se), address, pickup/delivery (fee, areas), payment (sirf cash), minimum order, abhi order le sakte hain ya nahi |
| get_customer_history | usi phone ke pichle 1-3 orders (items, tareekh, qeemat) + aakhri delivery address; naya customer ho to saaf "koi purana order nahi" |
| create_order_request | pickup/delivery order REQUEST (neeche dekho) |
| create_event_enquiry | maujooda E- raasta (`createEventEnquiry`), source `whatsapp`; 15+ mehmaan par saath mein handoff |
| get_order_status | sirf usi phone ke W- orders ka halat (pending/accepted/rejected/expired + kitchen ka halat); sirf padhna |
| request_handoff | `markHandoff` (wajah ke saath) |

### Kaun sa qaida kahan lagta hai
- **Restaurant aur customer ka phone** hamesha `ToolContext` se (webhook ka number mapping + bhejne wale ka number). Auzaar ke argument mein phone, restaurant, price, total hain hi nahi; model bheje bhi to schema unhe phenk deta hai. Har DB query mein restaurant_id aur (customer ke data par) phone ka filter hai.
- **Flag**: har call par restaurant ka `whatsapp_agent_enabled` ON hona zaroori, warna `agent_off` aur kuch nahi chalta. Order ke auzaar par ZAROORI ki website wali online ordering bhi chalu ho: `online_ordering_enabled` + us qism ka switch (pickup/delivery) + `is_accepting_orders` + opening hours (wahi `checkOrderable` jo website istemal karti hai). Event enquiry par website ka events switch NAHI lagta (sirf agent flag).
- **Order ka raasta**: website aur WhatsApp ek hi function `submitOnlineOrder` (`lib/online-order-server.ts`) istemal karte hain: switches+hours -> phone (Pakistani mobile) -> qeemat/size/extras/delivery fee/area DB se (`priceLines` + `computeBill`) -> ek DB transaction (`create_online_order_tx`). Result `online_orders` mein `pending_approval`, number `W-`, `channel=whatsapp`, payment cash. Asli order, bill ya payment tab banta hai jab staff D2 inbox mein Accept kare; auzaar kabhi seedha nahi banata.
- **Idempotency**: key = restaurant + `wa_message_id` ka hash. Ek paigham = ek request (dobara aaye to wahi W- number, `duplicate`). Event enquiry ka bhi yahi.
- **Hadein** (`agent-rules.ts`): har item 20, kul 40 items, kul total 50,000 (paisa mein 5,000,000; PKR par Rs 50,000), 10 order request/ghanta/phone (DB se gina jata hai), 30 auzaar call/minute/phone (server instance ki memory mein: ek flood ya loop rokne ke liye, bilkul sakht ginti nahi), 3 pending/phone (purana D1 qaida), event 3/phone/24h (purana).
- **Log**: har call ek chhoti line `[wa-tool] {tool, restaurant, phone_last4, ok, result}`. Poora phone, naam, address, qeemat kabhi nahi.
- **Ghalti par**: auzaar kabhi throw nahi karta; `{ok:false, code, message}` lautata hai, message Roman Urdu mein jo Leo customer ko bata sake ("Abhi order nahi le sakte, hours Har din 12pm se 12am hain."). System masla (DB band, bug) ho to "System mein masla hai, staff ko bata deta hun." aur khud-ba-khud handoff.
- **Delivery**: area/postcode/fee restaurant ki settings se (Olive par delivery areas abhi 0 hain, to jab tak Settings mein area list ya delivery mode theek nahi hota, delivery request refuse hogi aur get_info mein delivery "available" ke saath areas khali dikhengi).

### Agent kya KABHI nahi karta
Order ya booking cancel ya tabdeel, refund, discount, qeemat tabdeel, payment lena ya batana ke ho gayi, asli order/bill banana, kisi aur ka phone ya restaurant dekhna, apni taraf se qeemat ya total manna, flag OFF par kuch karna. Aisi har baat `request_handoff` se staff ko jati hai.

### Migration 0045 mein kya hai
`online_orders.channel` (`website` | `whatsapp`, purani sab rows `website`), `wa_message_id`, `wa_contact_phone` (chat se link); `event_enquiries.source` mein `whatsapp` ki ijazat; `create_online_order_tx` (0042 wala) aur `create_event_enquiry_tx` (0041 wala) wahi, bas nayi fields bhi likhte hain (website channel nahi bhejti, isliye `website` hi milta hai). Purana data nahi badalta.

## Env variables (sirf naam; values Vercel mein)
WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_ACCESS_TOKEN, WHATSAPP_GRAPH_VERSION (khali = code ka default v23.0; Meta ke console mein maujooda version dekh kar rakho), WHATSAPP_TEST_ALLOWLIST (comma se alag, digits, bina +).

## Samar ko Meta console mein kya karna hai
1. Meta for Developers > apni App > WhatsApp > API Setup: free TEST number aur uska **Phone number ID** dekho; apne phone ko "To" list mein add karo.
2. WhatsApp > Configuration: Callback URL = `https://<apna-vercel-domain>/api/whatsapp/webhook`, Verify token = wohi jo `WHATSAPP_VERIFY_TOKEN` mein rakha. Verify dabao.
3. Webhook fields mein **messages** subscribe karo.
4. App Settings > Basic se App Secret `WHATSAPP_APP_SECRET` mein; token `WHATSAPP_ACCESS_TOKEN` mein (test token 24 ghante ka hota hai).
5. Migration run karo, phir migration ke aakhir ka commented SQL (Napoli ke liye numbers row, phone_number_id bhar kar) aur flag ON wali line.

## Abhi jura nahi
Olive ka asli number (0321 5566117) is stage mein kahin nahi jura aur code mein hardcode nahi. Sirf Meta ka test number, Napoli par.
