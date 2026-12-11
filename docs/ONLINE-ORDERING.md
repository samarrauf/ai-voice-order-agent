# Online ordering (website orders aur event enquiries)

Chhota guide: yeh kaise kaam karta hai, owner ke switches, staff ka roz ka kaam, emergency, aur Olive ke liye on karne ki checklist.

## 1. Yeh kaise kaam karta hai
1. Customer website (Olive: `olive-n-spice`) par menu se items cart mein dalta hai, order type chunta hai (dine-in / pickup / delivery), naam + phone likhta hai, "Place order" dabata hai.
2. Order seedha kitchen mein NAHI jata. Woh POS ke **Online orders** inbox mein "Pending" hota hai, number `W-0042` jaisa. Reports, shift, tables aur kitchen board ko nazar nahi aata.
3. Staff **Accept** kare to asli POS order banta hai (number `A-...`), KOT print ho sakta hai. **Reject** kare to wajah chunni parti hai ("Doosri wajah" par note zaroori).
4. 60 minute tak koi jawab na de to order khud "Expired" ho jata hai (inbox ke "Rejected/Expired" tab mein), kuch nahi banta. Customer ko koi automatic paigham nahi jata: staff phone ya WhatsApp se khud batayen.
5. Payment hamesha counter par (cash). Accepted order ki payment normal tareeqe se li jati hai; shift aur Reports mein woh ek hi baar ginta hai.
6. Pending, Rejected aur Expired order Reports, shift ya cash drawer par koi asar nahi daalte.
7. KOT aur bill kaghaz par ek line `Online: W-0042` chhapti hai, taake customer number bole to counter/kitchen foran order dhoondh len.

## 2. Owner ke liye: Settings > Online ordering (sirf owner badal sakta hai)
- **Online ordering (master switch)**: band = website koi order nahi leti. Yeh emergency button hai.
- **Dine-in / Pickup / Delivery**: har type ka alag switch. Delivery on ho to delivery areas aur fee Settings mein sahi hon.
- **Minimum order**: is se kam ka order website refuse karti hai.
- Settings > **Event enquiries**: alag switch. Band karne par sirf Events page ka form band hota hai, orders chalte rahte hain (aur ulta).
- Restaurant ke opening hours aur "taking orders" switch bhi chalte hain: band ho to website par Checkout disabled hota hai.
- Har tabdeeli audit mein likhi jati hai.

## 3. Staff ke liye: roz ka kaam
- Menu mein **Online orders** kholo (naya order aaye to nav par ginti, tab title mein `(n)` aur beep). Beep band karne ka mute button hai. Inbox har ~12 second mein khud update hota hai.
- Pending order kholo: items, total, customer ka phone dekho. **10 minute se purana** order "late" dikhta hai: jaldi jawab do.
- **Accept**:
  - dine-in: customer ki chuni hui table par bill khulta hai. Table pehle se busy ho to inbox poochta hai: chalte bill mein jodo, ya doosri khali table do.
  - pickup/delivery: board par "new" order banta hai.
  - koi item khatam ho to warning aati hai; samajh kar hi Accept karo.
- **Reject**: wajah chuno (Item khatam, Restaurant band, Delivery area se bahar, Galat/nakli order, Doosri wajah), phir customer ko phone karke batao.
- KOT print karo (Accept ke baad link aata hai), pickup/delivery ka bill baad mein.
- Payment: Orders board ya Tables se normal "Take bill". Shift khuli honi chahiye (agar restaurant ne shift lazmi rakhi ho).
- Order dhoondna ho to inbox ki search mein `W-0042` likho (teeno tab mein dhoondta hai).
- Internet na ho to inbox ke Accept/Reject band hote hain (POS ka offline kaam alag hai, is switch se nahi rukta).

## 4. Event enquiries
- Website ke Events page ka form: customer ka naam, phone, event ki qism, tareekh, mehmaan, paigham. Yeh **Bookings > Event enquiries** mein "New" aata hai (reference `E-0001`).
- Staff **Contacted** kar sakte hain (call/WhatsApp ke baad). **Confirm / Decline / Cancel** sirf owner ya manager (Decline par wajah zaroori).
- Ek hi tareekh par pehle se confirmed event ho to sirf warning dikhti hai.
- **Mashwara**: roz subah aur shaam Bookings tab dekhne wala ek banda tay karo (naam likh do), aur har enquiry par **2 ghante ke andar** (opening hours mein) call/WhatsApp ka usool rakho. Isse zyada der se customer dusri jagah chala jata hai. (Owner apni marzi se ghante badal sakta hai.)
- Phone/WhatsApp par automatic notification abhi nahi: sirf POS ka badge, beep aur tab title.

## 5. Emergency mein kya karna hai
1. **Naye orders rokne ke liye**: Settings > Online ordering > master switch OFF (sirf owner). Foran website par Add/Checkout band, aur server naya order nahi leta.
2. Jo orders pehle se Pending hain woh inbox mein rehte hain: har ek ko Accept ya Reject karke customer ko batao.
3. POS ka baqi kaam (counter orders, payment, tables, offline) is switch se nahi rukta.
4. Sirf ek type band karna ho (jaise delivery) to uska alag switch band karo, master nahi.
5. Dobara shuru karne ke liye switch ON.
6. Spam/nakli orders ka shak ho: nakli order Reject karo ("Galat / nakli order"); ek IP se 10 minute mein 15 se zyada order aur ek phone ke 3 se zyada pending order server khud rokta hai.

## 6. Olive ke liye on karne ki checklist (abhi OFF hai, owner ke "haan" par hi on hoga)
- [ ] **Opening hours** sahi: Olive har din 12pm se 12am (raat 12 baje band) khula hai (tay ho chuka). Settings/DB mein wohi hours hon (12:00 se 00:00) (website band-time par Checkout disable karti hai).
- [ ] **Tables ki list** (Tables page) mukammal, aur har table par **number likha hua** (dine-in customer wohi number chunta hai).
- [ ] **Delivery** on karni ho to: delivery areas, fee aur minimum order Settings mein sahi (Olive ke 0 areas abhi; areas ka UI baqi hai, isliye pehle din delivery band rakho).
- [ ] **Printer / KOT test**: ek test order Accept karke KOT aur bill print karo; `Online: W-....` line nazar aaye.
- [ ] **Staff ki training**: inbox kholna, beep, Accept/Reject, busy table ka raasta, customer ko phone, payment lena. Pehle ek dummy order ke saath mashq.
- [ ] **Shift**: roz shift kholne ki aadat (payment shift par lagti hai).
- [ ] **Pehle din sirf ek type (dine-in)** on karo; do-teen din theek chalne par pickup, phir delivery.
- [ ] **Event enquiries**: Settings mein switch tabhi on karo jab tay ho kaun roz Bookings tab dekhega aur kitne ghante mein call karega (upar section 4).
- [ ] Asli phone par QR scan karke ek poora test order (website > Accept > KOT > payment); phir test order ka paisa shift/Reports se ghalat na jaye (test order cash mein na lo, ya shift band hone se pehle sahi note rakho).
- [ ] Master switch ka raasta sab ko pata ho (section 5).
