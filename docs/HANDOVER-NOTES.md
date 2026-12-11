# HANDOVER NOTES (technical)

Olive 'n Spice POS hand over ke liye. Koi secret ya password is file mein nahi, aur kabhi na likhein.

## 1. Live URLs
| Kya | URL |
|---|---|
| Olive POS | https://olive-n-spice-pos.vercel.app |
| Olive website | https://olive-n-spice.vercel.app |
| Napoli POS (demo) | https://ai-voice-order-agent.vercel.app/dashboard |

- Teeno ek hi Vercel project aur ek hi database par hain. Host sirf raasta aur login ka look badalta hai (`lib/hosts.ts`).
- **Restaurant login se chunta hai, host se nahi.** Olive login ko sirf Olive ka data milta hai. Lekin Napoli ka account Olive POS URL par login kare to Napoli ka data dekhega. Napoli ke logins Olive walon ko mat dein.

## 2. Projects
- Vercel project: `ai-voice-order-agent` (domains: upar wale teen).
- GitHub: `samarrauf/ai-voice-order-agent`; `main` par push = production deploy.
- Supabase project ka naam: TODO (Samar).
- Support ki shartein (kaun kya bharta hai): TODO (Samar).
- Database tabdeeli sirf `supabase/migrations/` ki SQL se, SQL Editor mein haath se.

## 3. Env variables (sirf naam)
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TOOL_API_SECRET`, `ANTHROPIC_API_KEY`, `SESSION_SECRET`.
Qeematein Vercel project settings aur local `.env.local` mein; commit kabhi nahi.

## 4. Logins aur password reset
- Roles: owner, manager, staff (`lib/permissions.ts`). Staff page aur Settings sirf owner.
- Naya account: Staff page se (owner). Random password sirf ek dafa dikhta hai.
- Doosre ka password bhool jaye: owner Staff page par "reset password" kare. Naya random password banta hai (owner khud nahi chunta), login lock hat jata hai, purane sessions band, aur agle login par password badalna lazmi.
- Apna password: `/dashboard/password`. Owner apne aap ko Staff page se reset nahi kar sakta.
- **Owner apna password bhool jaye:** reset script nahi hai. Developer doosra owner account banaye, phir us se pehle wale ka password reset kare:
  `node --env-file=.env.local scripts/create-staff-account.mjs --restaurant "Olive 'n Spice" --username <naam> --role owner`
  Behtar: hand over par hi ek backup owner account bana dein. Script manager role nahi banata.
- 5 ghalat passwords = 15 minute lock. Session 12 ghante.

## 5. Cost aur profit
Sirf **owner**: item/size/extra ki cost, order par "Cost · Profit", Home ka Net profit, Reports ka profit, Expenses page. Manager ko Reports (sales) milti hain, cost ya profit nahi. Bill, KOT, website aur voice agent mein cost kabhi nahi.
Cost order bikte waqt save hoti hai: baad mein cost daalne se purane orders ka profit nahi banta.

## 6. Offline mode
- Pehle har device par POS ek dafa internet ke saath login karke kholein (page aur menu ki copy save hoti hai). Sirf production par chalta hai.
- Net band ho to banner aata hai. Orders, payments, shift open/close aur kharche device par queue hote hain aur net aane par khud sync hote hain.
- Offline total andaza hai. Server dobara hisab karta hai; farq, band item ya table takrao ho to order nahi banta, POS par "needs review" mein aata hai. Kisi ko woh dekhna lazmi hai.
- Queue sirf usi device ke browser mein hai. Sync se pehle browser data saaf na karein. Logout se pehle chetawani aati hai.

## 7. Jaani pehchani hadein
**Offline nahi chalta:** delivery, hold, chalte bill mein items jodna, bill split, KOT print, Settings/Staff/Orders/Tables pages, refund/cancel/void. Reports (sirf aaj), Bookings aur Menu offline sirf parhne ke liye purani copy; cost/profit offline kabhi nahi.

**Aam hadein:**
- Delivery areas ka koi screen nahi: sirf SQL se jurte hain. Olive `area_list` mode par hai, is liye areas ke baghair delivery order nahi lagega.
- Olive website ka menu POS database se aata hai (naam, qeemat, sizes, extras; sirf available aur non-archived items; takreeban 1 minute mein update). Group, Chef's Special, serving aur note ab bhi `data/sites/olive-n-spice/menu.ts` se naam ke mel se aate hain, is liye item ka naam badle to yeh hat sakte hain. Photo website par abhi dikhai nahi deti.
- `tests/olive-onboarding.test.ts` database menu ko `menu.ts` se milata hai, is liye owner ke menu badalne par woh fail hoga jab tak file bhi update na ho.
- WhatsApp button sirf Pakistani mobile number pehchanta hai; message staff khud bhejta hai.
- Tax by payment method (`tax_mode`) abhi nahi bana (`docs/pra-tax-design.md`). Sirf ek flat tax %.
- Order par tax/service ka snapshot nahi: void, add items aur merge aaj ki settings se hisab karte hain.
- Table delete nahi hoti, sirf band. Archive item restore ho sakta hai.
- Kuch networks par Supabase sirf VPN se khulta hai (developer machine par dekha gaya).

## 8. Olive ki halat (sirf parh kar, 10 Dec 2026)
**Theek:**
- PKR; tax 0%; max discount 10%; rounding 1. Bill par naam, address (Lahore Road, beside Golden Palm, Sargodha) aur logo.
- Menu: 18 active categories, 78 active items (20 archived), 30 sizes. Bina qeemat: 0.
- Online ordering, teeno order types aur event enquiries: sab OFF. `is_accepting_orders` ON.
- Test ka kachra: nahi mila. Orders, online orders, event enquiries aur table sessions: 0.

**Baqi (go-live se pehle):**
- Service charge 7% likha hai magar "applies to: none", is liye bill par **lagta nahi** (ummeed: sirf dine-in).
- Business day start 12:00 (ummeed 06:00). Require shift OFF (ummeed ON).
- Bill footer aur Google review link khali.
- Staff: sirf `olive-owner` (owner). Ek backup owner ya manager chahiye.
- Bina photo: 78. Bina cost: 78. Delivery areas 0, fee 0, minimum 0.

**Owner se poochna:**
- Opening hours: tay ho gaya, har din 12pm se 12am. POS Settings mein abhi 00:00 se 00:00 likha hai; Samar ko 12:00 se 00:00 karna hai (website par pehle hi yahi hai).
- Tables 16: `1`, T1 se T10 (Main Hall), T1111 se T1115 (section "Indor"). Kaun si asli hain?
- WhatsApp shukriya: apna template nahi, default chalega.

## 9. Online ordering aur Events
Poori tafseel aur on karne ki checklist: `docs/ONLINE-ORDERING.md`.

**On/off (sirf owner, Settings mein):**
- "Online ordering" master switch: OFF = website koi naya order nahi leti.
- Neeche Dine-in, Pickup, Delivery ke alag switch.
- "Event enquiries" ka apna alag switch; orders se koi talluq nahi.
- Opening hours aur "taking orders" switch bhi lagu: restaurant band ho to Checkout band.

**Inbox mein roz ka kaam:**
- POS ka "Online orders" khula rakhein (badge, beep, tab title). Order 10 minute baad "late", 60 minute baad "Expired".
- Accept = asli POS order (dine-in table ka bill, pickup/delivery board par). Reject = wajah chunein aur customer ko phone/WhatsApp se batayein.
- Payment counter par normal tareeqe se.
- Events: Bookings > "Event enquiries". "Contacted" sab, Confirm/Decline/Cancel sirf owner ya manager.

**W- number:** website order ka number `W-0042`. KOT par `Online: W-0042`, bill par `Online W-0042`. Inbox ki search mein bhi chalta hai.

**Emergency:** master switch OFF. Jo orders pehle se Pending hain un ko Accept ya Reject karein. Counter, payment aur tables chalte rahte hain. Sirf ek type band karni ho to us ka switch.

**Rate limit:**
- Orders: ek IP se 10 minute mein 15; ek phone ke 3 pending orders.
- Event enquiries: ek phone se din mein 3; ek IP se 10 minute mein 5.

**Jo ABHI NAHI hai:**
- Customer ko khud-ba-khud koi paigham (accept, reject, expire).
- Online payment (sirf counter / cash).
- WhatsApp ya phone push notification (sirf POS band na ho tab alert).
- Item ke free choices, jaise Mild/Hot (website ke dialog mein nahi).
