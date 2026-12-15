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
