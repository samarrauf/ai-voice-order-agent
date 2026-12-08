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
- Supabase project ka naam: repo mein darj nahi. Supabase dashboard se dekh kar yahan likhein: `__________`.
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
- Olive website ka menu `data/sites/olive-n-spice/menu.ts` se aata hai. POS Menu page ki tabdeeli website par nahi aati; developer ko file badalni hoti hai. `tests/olive-onboarding.test.ts` dono ko milata hai, is liye owner ke menu badalne par woh fail hoga.
- WhatsApp button sirf Pakistani mobile number pehchanta hai; message staff khud bhejta hai.
- Tax by payment method (`tax_mode`) abhi nahi bana (`docs/pra-tax-design.md`). Sirf ek flat tax %.
- Order par tax/service ka snapshot nahi: void, add items aur merge aaj ki settings se hisab karte hain.
- Table delete nahi hoti, sirf band. Archive item restore ho sakta hai.
- Kuch networks par Supabase sirf VPN se khulta hai (developer machine par dekha gaya).

## 8. Olive ki halat (sirf parh kar, 8 Dec 2026)
- Menu: 18 active categories (5 archived), 78 active items (20 archived), 30 sizes, 28 extras. Bina qeemat: 0. Bina photo: 78. Cost: koi nahi.
- Tables: 0, sections: 0. Delivery areas: 0.
- Staff: `olive-owner` (owner) akela.
- PKR; tax 0%; service charge 0% (applies to: none); max discount 10%; delivery fee 0; min order 0; rounding 1.
- business_day_start 00:00; require_shift off; `is_accepting_orders` **false**; review link aur bill footer khali.
- Orders, sessions, shifts, expenses, payments, bookings, calls: sab 0. Expense categories: 10. Test ka kachra: nahi mila.
