# PRA tax by payment method + E-IMS: design note (B7)

Halat: sirf design. Is stage mein koi code, migration ya database tabdeeli nahi hui.
Rates ke baare mein is note mein koi pakka number nahi: jahan number hai wo sirf misaal hai. Asal rates owner/accountant confirm karenge.

## 0. Masla ek jumle mein
Punjab (PRA) mein restaurant ke bill par sales tax payment ke tareeqe par depend karta hai (cash par ek rate, card/wallet/QR par kam rate). Hamara POS tax **order bante waqt** ek hi `tax_rate_percent` se laga deta hai, jabke payment ka tareeqa **baad mein** (payment lete waqt) pata chalta hai. Saath mein PRA ka E-IMS chahta hai ke har invoice PRA ko bheja jaye aur bill par PRA invoice number + QR chhape.

## 1. Mojooda flow (aaj kya hota hai)

| Jagah | Kya karta hai |
|---|---|
| `computeBill` (lib/order-pricing.ts:310) | subtotal → discount → delivery fee → service charge (discounted par) → **tax = tax_rate_percent × (discounted + delivery + service)** (line 372) → rounding_step (0.01 / 0.5 / 1) → total. Ek hi rate; order type ya payment method ka koi asar nahi. |
| `create_order_tx` (migration 0025) | total = parts + rounding ka check; `tax_amount`, `rounding_amount`, `total` order par save. Total 0 = paid. |
| `record_payment_tx` (migration 0030) | method `cash / card / online / other`. **Total kabhi nahi badalta.** Overpayment, idempotency, split ke liye `payer_label` + `payer_limit`. |
| `orders.payment_method` (0001) | sirf `cash / card_on_delivery` (phone orders, agent wala). POS payments ka method `order_payments.method` mein. |
| Split bill (lib/bill-split.ts) | order ka **saved** tax largest-remainder se guests mein baant'ta hai. Har guest ka tax alag rakha gaya taake yeh stage sirf guest ka tax badal sake (file ke upar comment). |
| add-items / void / merge | poore order par computeBill dobara (aaj ki settings ke sath); payment ke baad mana. |
| Receipt (lib/receipt.ts:237, lib/split-receipt.ts:45) | "Tax" ki ek line, rate ya method nahi. Order number global `A-1001` sequence (sab restaurants ka ek sequence). |
| Reports / Home / profit | sales = total − tax − refund ka ex-tax hissa (`refundSalesPence`, lib/order-adjust.ts:88); tax collected = tax − refund ka tax hissa (`orderTaxPence`, lib/reports.ts:257). Method ke hisab se tax ka breakdown nahi. |
| Agent (`/api/tools/create-order`) | wahi computeBill; caller ko total aur "X tax" bolta hai. `tests/agent-pos-parity.test.ts` agent aur POS ki barabari pakarta hai. |
| Z-report / shifts (0034) | cash/card/online alag ginti; tax ka hissa nahi. |

**Masla kahan hai:** tax ka faisla `computeBill` mein hota hai (order ke waqt), magar sahi rate ka pata `record_payment_tx` mein chalta hai (payment ke waqt). Beech mein bill print bhi ho chuka hota hai.

## 2. (a) Teen mumkin designs

Sab designs mein naya per-restaurant setting: `tax_mode = 'flat' | 'by_method'` aur do rates (misaal: `tax_rate_cash_percent`, `tax_rate_card_percent`; "card" mein card/wallet/QR, PRA ki list ke mutabiq). `flat` = aaj wala rawaiya, Napoli (UK) aur har purana restaurant isi par rahega, kuch nahi badlega.

### Design A: "Provisional total" → payment par "final total"
- Order zyada rate (cash) par banta hai = **provisional**. Payment par method ke rate se tax, rounding aur total dobara nikalte hain; card par total **ghat** jata hai.
- Faide: customer ko total kabhi barhta nahi dikhta (sirf kam hota hai); order banne ka flow nahi badalta.
- Nuqsaan: total payment ke beech badalta hai, is liye partial payment, overpayment check, split aur already-printed bill sab uljhte hain; har payment ke sath total badalne ka matlab `record_payment_tx` ka asal qaida (total fixed) toot'ta hai; reports mein "kis waqt ka total" ka sawal.

### Design B: Pehle method chuno → bill "finalize" → phir payment (sifarish)
- Order banne se payment tak sab jagah bill **provisional** (cash rate, yani zyada wala; receipt par "Provisional / Pro-forma" likha).
- Payment dialog mein pehle method chuna jata hai. Ek naya DB function (misaal naam `finalize_and_pay_tx`) usi transaction mein: order lock → us method ke rate par tax + rounding + total dobara (computeBill ka wahi hisab) → `tax_rate_applied`, `tax_method`, `tax_finalized_at` save → payment record. Finalize ke baad total fixed, aage purane qaide (overpayment, idempotency) waise hi.
- Ek bill (ya split mein ek guest) = ek method, jab tak accountant mixed ka qaida na bataye (section 3).
- Faide: PRA invoice ek saaf rate aur ek method ke sath banta hai; invoice/E-IMS ka sahi waqt (finalize) wazeh; `record_payment_tx` ka "total fixed" qaida bacha rehta hai; split ka dhancha pehle se tayyar.
- Nuqsaan: naya step (method pehle); finalize ke baad method badalna = invoice void/credit note + dobara finalize; provisional bill aur final bill ka total alag (customer ko samjhana).

### Design C: Dono totals saath ("Cash total X, Card total Y")
- Order par dono hisab save; bill par dono total chhapte hain; payment ek chun leti hai.
- Faide: customer pehle se jaanta hai card par kitna bachega (card use karne ki targheeb).
- Nuqsaan: har jagah do numbers (receipt, agent, board, reports); rounding dono ka alag; PRA invoice phir bhi payment par hi banega, to asal mein Design B jaisa hi kaam + extra uljhan.

**Mukabla:** A sab se kam UI badalta hai magar paisa ke qaide todta hai; C dikhawe mein achha magar kaam B se zyada; B sab se saaf aur PRA ke mutabiq. C ka "card par itna" wala hissa B mein provisional bill par ek chhoti line ke taur par baad mein jod sakte hain.

## 3. (b) Mixed payment aur split bill

### Mixed (aadha cash, aadha card, ek hi bill)
Teen mumkin qaide, **accountant hi bataye ga kaun sa jaiz hai**:
1. **Poore bill par zyada (cash) rate** jab bhi koi hissa cash ho. Saada, kabhi kam tax nahi, magar customer ko card ka faida nahi milta.
2. **Har payment ka apna rate ("tender-weighted")**: har payment P_i ka ex-tax hissa base_i = P_i / (1 + r_i); sab base ka jod = bill ka taxable base. Tax = Σ (P_i − base_i). Sab se "insaaf wala" magar ek invoice par do rates; aakhri payment ki raqam pehle se pata nahi hoti jab tak uska method na pata ho, aur rounding ka masla.
3. **Jis method se zyada raqam ho**, poora bill us rate par. Saada magar ghalat istemal ho sakta hai.

Hamari taraf se aasaan aur mehfooz: (1) ya "mixed mana; bill split karo". Code ke liye (2) sab se mehnat wala.

### Split bill
- Har guest ka hissa pehle se alag hai (lib/bill-split.ts). Design B mein har guest alag finalize hoga: guest ka taxable base (subtotal − discount + delivery + service ka hissa) × us guest ke method ka rate, phir guest total ko rounding step par.
- Order ka total = guests ke final totals ka jod (finalize hote hote ghat sakta hai). `payer_limit` har guest ke final total se aayega.
- Accountant se sawal: split mein **har guest alag PRA invoice** (alag invoice number/QR) ya **ek invoice** jis mein do methods? Hamara pehla andaza: har guest alag invoice (ek invoice = ek method).

## 4. (c) Agent aur POS ke totals ki barabari
- Rate chunne ka **ek hi** function computeBill ke andar (misaal: `taxRateFor(settings, method | null)`; `null` = provisional = cash rate). Agent, POS preview, manual order, add-items, merge sab isi se.
- Phone order par agent **provisional (cash) total** bolega. `by_method` mode mein agent saath mein keh sakta hai "card par kam hoga" (system prompt ki ek line; optional, owner ka faisla).
- Delivery par rider cash/card leta hai: finalize payment record karte waqt hoga (Orders board se), na ke order par. `orders.payment_method = card_on_delivery` sirf andaza hai, tax final nahi karta.
- `tests/agent-pos-parity.test.ts` dono modes mein chalega: provisional total agent = POS; aur finalize ke baad wala total ek pure test se.
- `flat` mode mein agent aur POS ka har number aaj jaisa (regression test).

## 5. (d) Bill par invoice number aur QR
Bill/receipt par (E-IMS spec se confirm karna) zaroori cheezein ka andaza:
- Restaurant ka NTN / PNTN aur PRA registration number; PRA POS ID.
- **PRA ka diya invoice number** (E-IMS response se); saath mein hamara apna invoice number.
- Tareekh-waqt, tax rate, tax raqam, payment method, final total.
- **QR code** (PRA verification data/URL; customer app se check kar sake) aur "verify" ki line.
- Provisional bill par saaf "Provisional bill, final invoice payment ke baad".

Hamari taraf se kaam:
- Apna invoice number **per-restaurant aur lagatar** chahiye; aaj ka `A-1001` sab restaurants ka ek global sequence hai (0001_init.sql:26), is liye invoice number ke liye kaafi nahi. Naya counter (restaurant ke hisab se, finalize par).
- QR: naya npm package mana hai. Do raaste: (i) QR encoder khud likhna (mumkin, ~1 session, tests ke sath), (ii) agar PRA response mein QR image/URL aata hai to wohi dikhana. Spec dekh kar faisla.
- 80mm print layout mein jagah (receipt-paper).

## 6. (e) E-IMS integration ke liye bahar se kya chahiye
Client (restaurant owner) se maangna:
1. PRA registration ka saboot: NTN/PNTN, PRA registration certificate, business ka registered naam/address (bill par wahi likhna hai).
2. E-IMS mein enrollment ki halat, aur har POS/branch ka **POS ID** (PRA portal se).
3. E-IMS ki **API documentation** (wahi version jo PRA unhein de) aur **sandbox (test) + production credentials** (token/key). Credentials hum env variable ya private table mein rakhenge, kabhi plain-text file/chat/commit mein nahi; client kisi mehfooz tareeqe se (Vercel env mein khud daal kar) de.
4. IP whitelisting zaroori hai? (Vercel ke IP badalte hain; agar fixed IP chahiye to proxy ka kharcha/khatra.)
5. Test invoices ki PRA approval ka tareeqa (kya PRA live karne se pehle check karta hai?).
6. Agar pehle se koi PRA-integrated POS chal raha hai: uska naam/vendor, kab band karna hai, double invoice na ho.
7. Accountant ka naam/raabta, taake rates aur qaide unse seedhe confirm hon.

Design ke faislay (spec milne par pakke):
- Invoice PRA ko **finalize par** server se jaye; payment ka response PRA ke intezar mein na ruke: pehle local invoice, phir background mein PRA ko bhejna + retry queue; PRA number milne par receipt dobara print ho sake.
- PRA API band ho ya internet na ho (B8 offline POS): queue, aur PRA ka qaida poochna ke kitni der mein report karna lazmi hai.
- Refund / cancel / void finalize ke baad: credit note ya invoice cancel ka E-IMS tareeqa (spec + accountant).
- Har bheja gaya invoice aur PRA ka jawab ek private table mein (audit), RLS on, koi public policy nahi.

## 6b. Switch ka asar (Olive ka purana POS PRA se juda ho to)
Agar Olive ka maujooda POS pehle se PRA E-IMS se juda hai, to galat switch ka matlab hai: kuch din invoices PRA ko na jayein (jurmana) ya ek hi bill do POS se do dafa report ho. Purana band karne se pehle:
1. **Pata karo kya juda hai:** purane POS ka vendor, us ka POS ID, aur kya PRA ka POS ID kisi khaas software/vendor se bandha hai ya restaurant ka apna hai (doosre software par chal sakta hai?).
2. **Hamara PRA approval pehle:** agar PRA approved/licensed integrator ya certified software maangta hai (sawal 16), to woh approval ya kisi approved integrator ke zariye raasta **pehle** tay ho. Is ke baghair purana band nahi hoga.
3. **Naya POS ID ya wahi?** PRA se poochna: naye software ke liye naya POS ID register karna hai, ya purana transfer hota hai. Purane ko de-register/band karne ka tareeqa.
4. **Invoice number ka silsila:** purane POS ka aakhri invoice number note karo; hamara number kahan se shuru ho (PRA ka qaida). Ek din ke beech switch na karo.
5. **Purana data:** purane POS ke invoices/reports ka export (accountant ke liye) switch se pehle le lo; hum purana data import nahi kar rahe (alag faisla).
6. **Sandbox mein poora test:** finalize, split, refund/credit note, offline queue, PRA number + QR receipt par, sab sandbox mein pass.

Launch ki tarteeb:
1. Accountant ke jawab (section 9) + PRA registration/integrator ka faisla.
2. T1 + T2 live, `tax_mode = flat` rakh kar (koi asar nahi); phir sandbox credentials ke sath T3 + T4.
3. Sandbox test invoices; PRA ki approval (agar zaroori).
4. **Parallel run (1–2 din, misaal):** dono POS saath, magar PRA ko **sirf purana** bhejta hai; hamara `by_method` sirf andar hisab (E-IMS sending band) taake totals purane se mila sakein.
5. **Cut-over:** ek din band hone ke baad (business day ke aakhir, Z-report ke sath): purane POS ki PRA reporting band → hamare production credentials on → pehla asli invoice check (PRA portal/app par verify).
6. Pehla hafta: rozana PRA portal par invoices ginti hamari reports se milao. Wapsi ka plan: masla ho to hamara E-IMS sending band kar ke purana POS dobara (jab tak PRA usay allow kare).

## 7. (f) Kaam ka andaza aur khatre

| Stage | Kaam | Andaza |
|---|---|---|
| T1 | `tax_mode` + do rates (migration, settings), computeBill mein rate function, `finalize_and_pay_tx`, payment dialog mein method pehle, split per-guest finalize, receipt par rate/method, reports mein tax by method + provisional/final | ~3 sessions |
| T2 | Per-restaurant invoice number, bill par NTN/POS ID/fields, provisional vs final bill | ~1 session |
| T3 | QR (khud encoder ya PRA ka QR) | ~1 session |
| T4 | E-IMS client: sandbox, queue + retry, audit table, credit note, production switch | ~3–4 sessions (docs aur sandbox milne ke baad) |

Khatre:
- **Ghalat rate ya ghalat qaida = PRA jurmana**: is liye rates settings mein (code mein nahi) aur accountant ki tasdeeq ke baghair `by_method` on nahi.
- PRA API ki raftaar / down time: payment ko block nahi karna (queue).
- Final ke baad method badalna, refund, void: har ek ka invoice/credit note ka asar.
- Rounding: cash par poore rupay ki rounding, card par shayad exact; total ghatne par rounding dobara.
- Purane orders: `flat` ke waqt bane orders ko kabhi re-tax nahi karna; reports mein purane orders "flat" hi ginay jayen.
- Split ke baad items jodna/void: finalize ke baad mana (aaj payment ke baad mana hai, wahi qaida).
- Tax base: aaj tax delivery aur service charge par bhi lagta hai; agar PRA ka qaida alag hai to computeBill ka ek step badlega (accountant se poochna).
- Credentials ka leak: sirf server, kabhi client component mein nahi.
- **Approved integrator ki shart:** agar PRA sirf certified software/integrator maanta hai to T4 hamare haath mein nahi; approval ka waqt aur kharcha poore plan ko late kar sakta hai (sawal 16).
- **Switch ke din ka khatra:** purane aur naye POS ke beech invoices chhoot jana ya do dafa report hona (section 6b ki tarteeb).

## 8. (g) Sifarish
1. **Design B** ("method pehle → finalize → payment") + per-restaurant `tax_mode` flag. Napoli aur har non-Punjab restaurant `flat` par, kuch nahi badlega.
2. Provisional bill zyada (cash) rate par, taake customer ka total kabhi barhe nahi, sirf card par kam ho.
3. Ek bill (ya ek guest) = ek method; mixed payment ka qaida accountant ke jawab tak "split karo" ya cash rate.
4. Tarteeb: pehle T1 + T2 (E-IMS ke baghair, apne system mein sahi tax aur saaf invoice), phir client se credentials/docs milne par T3 + T4.
5. `by_method` kisi asli restaurant par tab hi on ho jab accountant rates aur section 9 ke jawab likh kar de de.

## 9. Owner / accountant se sawal
1. Abhi ke **sahi rates** kya hain: cash par kitna %, card par kitna %? Wallet (JazzCash/Easypaisa), Raast/QR aur bank transfer kis rate mein aate hain?
2. Kya yeh rate dine-in, takeaway aur delivery sab par ek jaisa hai?
3. Tax kis par lagta hai: sirf khane par, ya delivery fee aur service charge par bhi? Discount se pehle ya baad?
4. **Mixed payment** (aadha cash aadha card): poore bill par cash rate, har hissa apne rate par, ya kuch aur?
5. **Split bill**: har guest ki alag invoice (alag number/QR) ya ek invoice?
6. Bill par prices **tax shamil** (inclusive) likhni hain ya tax upar se (aaj upar se lagta hai)?
7. Cash par poore rupay ki rounding jaiz hai? Card par bhi rounding karni hai?
8. Payment se pehle diya gaya "provisional bill" (pro-forma) PRA ke qaide mein theek hai? Us par kya likhna lazmi hai?
9. Refund, cancel aur payment ke baad method badalne par PRA mein kya karna hai (credit note, invoice cancel)?
10. Restaurant PRA mein registered hai? NTN/PNTN, registration number, aur E-IMS enrollment ho chuka hai? Har counter/branch ka POS ID?
11. E-IMS API docs aur sandbox/production credentials kaun dega aur kab? IP whitelist chahiye?
12. Internet ya PRA band ho to invoice kitni der mein report karna lazmi hai?
13. Bill par lazmi fields kaun si hain (NTN, POS ID, PRA invoice no., QR, koi khaas jumla)?
14. Pehle se koi PRA-integrated POS chal raha hai? Uska kya karna hai?
15. Reports mein accountant ko kya chahiye: rozana/mahana tax, rate aur method ke hisab se, invoice list export (kis format mein)?
16. Kya PRA E-IMS se judne ke liye **approved/licensed integrator ya certified software** zaroori hai? Agar haan: hamara software kaise approve ho (fees, waqt, test), ya kisi approved integrator ke zariye judna parega?
17. Purane POS se switch: naya POS ID chahiye ya purana transfer hoga? Purane ko band/de-register kaise karna hai, aur invoice number ka silsila kahan se shuru ho? (section 6b)

## 10. Khula sawal: order par tax snapshot (B9b)
Aaj order par sirf `tax_amount` saved hota hai, tax ka **rate aur basis** (kis rate se, kis method par, inclusive ya upar se) nahi. Agar baad mein restaurant ki tax settings badlein to purane order ka hisab dobara dikhana mushkil hoga. Faisla B9b mein: abhi kuch nahi badla (koi migration ya code nahi). PRA ka design (Design B) final hone par order par ek tax snapshot (rate, method, basis) save karne ka faisla saath hi kiya jaye.
