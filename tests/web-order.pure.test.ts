import { describe, expect, it } from "vitest";
import {
  addLine, availableTypes, belowMinimum, buildBody, buildLineInput, cartStorageKey, choiceFor, confirmationFor, createSubmitter, describeFailure,
  emptyForm, estimateSummary, extrasForSize, flagLines, hasUnavailable, IDEMPOTENCY_PATTERN, itemCount, loadCart, markMissing, needsDialog,
  newIdempotencyKey, orderingBlock, parseItemProblem, paymentText, removeLine, saveCart, setNote, setQty, subtotalPence, toRequestItems, validateForm,
  type CartInput, type EnabledOptions, type FetchLike, type OrderRequest, type StorageLike,
} from "@/lib/web-order";

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const base = (over: Partial<CartInput> = {}): CartInput => ({ menuItemId: ID1, name: "Margherita", size: null, options: [], unitPence: 120000, qty: 1, ...over });

const OPTIONS: EnabledOptions = {
  success: true,
  enabled: true,
  restaurant: { name: "Napoli", currency: "PKR" },
  open_now: true,
  order_types: ["dine_in", "pickup", "delivery"],
  min_order: 500,
  tables: [{ id: "t1", number: "5", seats: 4 }],
  delivery: { mode: "area_list", fee: 100, areas: [{ label: "Satellite Town", fee: 150 }] },
  bill: { delivery_fee: 0, tax_rate_percent: 0, service_charge_percent: 10, service_charge_applies_to: "dine_in", max_discount_percent: 100, rounding_step: null, currency: "PKR" },
};

const goodForm = { ...emptyForm, name: "Ali Khan", phone: "0300 1234567" };

describe("cart maths", () => {
  it("merges the same item, sums lines and counts items", () => {
    let c = addLine([], base());
    c = addLine(c, base({ qty: 2 }));
    c = addLine(c, base({ menuItemId: ID2, name: "Naan", unitPence: 5000 }));
    expect(c).toHaveLength(2);
    expect(c[0].qty).toBe(3);
    expect(itemCount(c)).toBe(4);
    expect(subtotalPence(c)).toBe(3 * 120000 + 5000);
  });
  it("keeps different sizes / extras as separate lines", () => {
    const x = { name: "Cheese", label: "Cheese", pence: 10000 };
    let c = addLine([], base({ size: "M" }));
    c = addLine(c, base({ size: "L" }));
    c = addLine(c, base({ size: "M", options: [x], unitPence: 130000 }));
    expect(c).toHaveLength(3);
  });
  it("changes quantity, removes at zero, caps at 20, and edits the note", () => {
    let c = addLine([], base());
    const key = c[0].key;
    c = setQty(c, key, 5);
    expect(c[0].qty).toBe(5);
    expect(setQty(c, key, 99)[0].qty).toBe(20);
    expect(setQty(c, key, 0)).toHaveLength(0);
    expect(setNote(c, key, "no onion")[0].note).toBe("no onion");
    expect(removeLine(c, key)).toHaveLength(0);
  });
  it("sends only ids, sizes, extras, quantities and notes (never a price)", () => {
    const c = addLine([], base({ size: "M", qty: 2, options: [{ name: "Extra cheese", label: "Extra cheese", pence: 5000 }] }));
    const [item] = toRequestItems(setNote(c, c[0].key, "  well done "));
    expect(item).toEqual({ menu_item_id: ID1, size_name: "M", quantity: 2, options: ["Extra cheese"], notes: "well done" });
    expect(JSON.stringify(item)).not.toMatch(/price|pence|amount/i);
  });
  it("estimates the minimum order check", () => {
    expect(belowMinimum(addLine([], base({ unitPence: 20000 })), 500)).toBe(true);
    expect(belowMinimum(addLine([], base({ unitPence: 50000 })), 500)).toBe(false);
    expect(belowMinimum([], 0)).toBe(false);
  });
});

describe("saved cart", () => {
  const mem = (): StorageLike & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
  };
  it("saves per restaurant and loads it back", () => {
    const s = mem();
    const c = addLine([], base());
    expect(saveCart(s, "olive", c)).toBe(true);
    expect(loadCart(s, "olive")).toEqual(c);
    expect(loadCart(s, "napoli")).toEqual([]);
    expect(cartStorageKey("olive")).not.toBe(cartStorageKey("napoli"));
    saveCart(s, "olive", []);
    expect(s.data.size).toBe(0);
  });
  it("survives broken storage and junk content", () => {
    const boom: StorageLike = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("x"); } };
    expect(loadCart(boom, "olive")).toEqual([]);
    expect(saveCart(boom, "olive", addLine([], base()))).toBe(false);
    expect(saveCart(null, "olive", [])).toBe(false);
    const s = mem();
    s.setItem(cartStorageKey("olive"), "{not json");
    expect(loadCart(s, "olive")).toEqual([]);
    s.setItem(cartStorageKey("olive"), JSON.stringify([{ key: "a", qty: 999 }, { nope: true }]));
    expect(loadCart(s, "olive")).toEqual([]);
  });
});

describe("form needs per order type", () => {
  it("dine-in cannot go without a table", () => {
    expect(validateForm("dine_in", goodForm).table).toBeTruthy();
    expect(validateForm("dine_in", { ...goodForm, table: "t1" })).toEqual({});
  });
  it("pickup needs only name and phone", () => {
    expect(validateForm("pickup", goodForm)).toEqual({});
    expect(Object.keys(validateForm("pickup", emptyForm)).sort()).toEqual(["name", "phone"]);
  });
  it("delivery needs an address, and an area or postcode by the restaurant's mode", () => {
    const e = validateForm("delivery", goodForm, OPTIONS.delivery);
    expect(Object.keys(e).sort()).toEqual(["address", "area"]);
    expect(validateForm("delivery", { ...goodForm, address: "12 Main Rd", area: "Satellite Town" }, OPTIONS.delivery)).toEqual({});
    const pc = { mode: "postcode" as const, fee: 100, areas: [] };
    expect(Object.keys(validateForm("delivery", { ...goodForm, address: "12 Main Rd" }, pc))).toEqual(["postcode"]);
  });
  it("checks the name and the Pakistani phone format", () => {
    expect(validateForm("pickup", { ...goodForm, name: "A" }).name).toBeTruthy();
    expect(validateForm("pickup", { ...goodForm, name: "12" }).name).toBeTruthy();
    for (const ok of ["0300 1234567", "+92 300 1234567", "03001234567", "923001234567"]) expect(validateForm("pickup", { ...goodForm, phone: ok }).phone).toBeUndefined();
    for (const bad of ["", "12345", "0200 1234567", "+44 7700 900123", "abc", "0300 12345"]) expect(validateForm("pickup", { ...goodForm, phone: bad }).phone).toMatch(/Pakistani mobile number/);
  });
  it("offers only the types the restaurant enabled (and delivery only if it delivers)", () => {
    expect(availableTypes(OPTIONS)).toEqual(["dine_in", "delivery", "pickup"]);
    expect(availableTypes({ ...OPTIONS, order_types: ["pickup"] })).toEqual(["pickup"]);
    expect(availableTypes({ ...OPTIONS, delivery: { mode: "none", fee: null, areas: [] } })).toEqual(["dine_in", "pickup"]);
  });
});

describe("summary", () => {
  const cart = addLine([], base({ unitPence: 100000 }));
  it("adds service charge only on dine-in and a delivery fee only on delivery", () => {
    const dine = estimateSummary(cart, "dine_in", OPTIONS, "")!;
    expect(dine.serviceChargePence).toBe(10000);
    expect(dine.deliveryPence).toBe(0);
    expect(dine.totalPence).toBe(110000);
    const del = estimateSummary(cart, "delivery", OPTIONS, "Satellite Town")!;
    expect(del.serviceChargePence).toBe(0);
    expect(del.deliveryPence).toBe(15000);
    expect(del.totalPence).toBe(115000);
    const pick = estimateSummary(cart, "pickup", OPTIONS, "")!;
    expect(pick.totalPence).toBe(100000);
  });
  it("says what payment is, and has no summary without the bill rules", () => {
    expect(paymentText("dine_in")).toBe("cash at the restaurant");
    expect(paymentText("pickup")).toBe("cash at the restaurant");
    expect(paymentText("delivery")).toBe("cash on delivery");
    expect(estimateSummary(cart, "pickup", { ...OPTIONS, bill: undefined }, "")).toBeNull();
  });
});

describe("the three confirmation messages", () => {
  it("dine-in", () => {
    expect(confirmationFor("dine_in", "W-0007", "+923001234567")).toEqual({
      title: "Order placed",
      message: "Your order has been placed. Order number: #W-0007. It is now in our system and will be ready soon.",
      note: null,
    });
  });
  it("delivery", () => {
    const c = confirmationFor("delivery", "W-0008", "0300 1234567");
    expect(c.message).toBe("Thank you! Your order has been placed. Order number: #W-0008. It will be prepared soon and delivered to you.");
    expect(c.note).toBe("We may call you on 0300 1234567 to confirm.");
  });
  it("pickup", () => {
    const c = confirmationFor("pickup", "W-0009", "0300 1234567");
    expect(c.message).toBe("Thank you! Your order has been placed. Order number: #W-0009. It will be prepared soon and ready for pickup.");
    expect(c.note).toBe("We may call you on 0300 1234567 to confirm.");
  });
});

describe("closed restaurant / ordering off", () => {
  it("blocks checkout with a plain reason", () => {
    expect(orderingBlock(null)).toBeNull();
    expect(orderingBlock({ success: true, enabled: false })).toMatch(/not available/);
    expect(orderingBlock({ ...OPTIONS, open_now: false })).toMatch(/closed/);
    expect(orderingBlock({ ...OPTIONS, order_types: [] })).toMatch(/not available/);
    expect(orderingBlock(OPTIONS)).toBeNull();
  });
  it("a closed answer from the server is shown as closed and is not retried", () => {
    const f = describeFailure(409, "the restaurant is closed right now");
    expect(f.kind).toBe("closed");
    expect(f.retry).toBe(false);
    expect(describeFailure(403, "online ordering is not available").message).toMatch(/not available/);
  });
});

describe("unavailable items", () => {
  const cart = addLine(addLine([], base()), base({ menuItemId: ID2, name: "Naan" }));
  it("reads the server's wording and marks that line", () => {
    expect(parseItemProblem("item unavailable: Naan")).toEqual({ itemName: "Naan" });
    expect(parseItemProblem(`menu_item_id ${ID2} not found for this restaurant`)).toEqual({ itemId: ID2 });
    expect(parseItemProblem('option "Extra cheese" not valid for Margherita')).toEqual({ optionName: "Extra cheese", itemName: "Margherita" });
    const f = describeFailure(400, "item unavailable: Naan");
    expect(f.kind).toBe("unavailable");
    const flagged = flagLines(cart, f);
    expect(flagged.map((l) => !!l.unavailable)).toEqual([false, true]);
    expect(hasUnavailable(flagged)).toBe(true);
    expect(hasUnavailable(removeLine(flagged, flagged[1].key))).toBe(false);
  });
  it("marks saved lines that are no longer on the menu, and clears them when they return", () => {
    const m = markMissing(cart, new Set([ID1]));
    expect(m.map((l) => !!l.unavailable)).toEqual([false, true]);
    expect(markMissing(m, new Set([ID1, ID2])).some((l) => l.unavailable)).toBe(false);
  });
});

describe("item dialog choices", () => {
  const pizza = choiceFor(
    { id: ID1, name: "Pizza", prices: [{ label: "S", amount: 800 }, { label: "M", amount: 1200 }] },
    [{ name: "Extra topping", prices: [{ label: "S", amount: 100 }, { label: "M", amount: 150 }] }, { label: "Sauce", name: "Garlic mayo", prices: [{ amount: 50 }] }],
  );
  it("needs a dialog only when there is a size or an extra to choose", () => {
    expect(needsDialog(pizza)).toBe(true);
    expect(needsDialog(choiceFor({ id: ID2, name: "Tea", prices: [{ amount: 100 }] }))).toBe(false);
  });
  it("ties a per-size extra to its size and prices the line", () => {
    expect(extrasForSize(pizza, "M").map((x) => x.name)).toEqual(["Extra topping - M", "Garlic mayo"]);
    const line = buildLineInput(pizza, "M", ["Extra topping - M", "Extra topping - S"], 2, "")!;
    expect(line.options.map((o) => o.name)).toEqual(["Extra topping - M"]);
    expect(line.unitPence).toBe(120000 + 15000);
    expect(buildLineInput(pizza, "XL", [], 1, "")).toBeNull();
    expect(buildLineInput(choiceFor({ id: ID2, name: "Tea", prices: [{ amount: 100 }] }), null, [], 1, "")!.unitPence).toBe(10000);
  });
});

// ---- sending ----
const req = (over: Partial<OrderRequest> = {}): OrderRequest => ({
  slug: "olive-n-spice",
  type: "pickup",
  lines: addLine([], base()),
  form: goodForm,
  honeypot: "",
  ...over,
});
type Call = { body: Record<string, unknown> };
function fakeFetch(answers: (n: number) => { status: number; body?: unknown } | "network"): { fetcher: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: FetchLike = async (_url, init) => {
    calls.push({ body: JSON.parse(init.body) });
    const a = answers(calls.length);
    if (a === "network") throw new TypeError("Failed to fetch");
    return { status: a.status, json: async () => a.body };
  };
  return { fetcher, calls };
}
const created = { status: 201, body: { success: true, order_number: "W-0042", duplicate: false } };

describe("placing the order", () => {
  it("a double tap sends one request and one order", async () => {
    const { fetcher, calls } = fakeFetch(() => created);
    const s = createSubmitter(fetcher);
    const [a, b] = await Promise.all([s.send(req()), s.send(req())]);
    expect(calls).toHaveLength(1);
    expect(a).toEqual({ ok: true, orderNumber: "W-0042", duplicate: false });
    expect(b).toBeNull();
    expect(s.busy).toBe(false);
  });
  it("on a network error it fails softly and the retry uses the SAME idempotency key", async () => {
    const { fetcher, calls } = fakeFetch((n) => (n === 1 ? "network" : created));
    const s = createSubmitter(fetcher);
    const first = await s.send(req());
    expect(first).toMatchObject({ ok: false, kind: "network", retry: true });
    const second = await s.send(req());
    expect(second).toMatchObject({ ok: true, orderNumber: "W-0042" });
    expect(calls).toHaveLength(2);
    expect(calls[0].body.idempotency_key).toBe(calls[1].body.idempotency_key);
  });
  it("a server error (5xx) is also retried with the same key; a changed cart gets a new key", async () => {
    const { fetcher, calls } = fakeFetch((n) => (n === 1 ? { status: 500, body: { success: false, error: "x" } } : created));
    const s = createSubmitter(fetcher);
    expect(await s.send(req())).toMatchObject({ ok: false, retry: true });
    await s.send(req());
    expect(calls[0].body.idempotency_key).toBe(calls[1].body.idempotency_key);
    // after success the key is dropped: the next order is a new order
    await s.send(req());
    expect(calls[2].body.idempotency_key).not.toBe(calls[1].body.idempotency_key);
    // a different cart is a different order
    const { fetcher: f2, calls: c2 } = fakeFetch(() => ({ status: 500, body: { success: false } }));
    const s2 = createSubmitter(f2);
    await s2.send(req());
    await s2.send(req({ lines: addLine(addLine([], base()), base({ qty: 1 })) }));
    expect(c2[0].body.idempotency_key).not.toBe(c2[1].body.idempotency_key);
  });
  it("a closed restaurant stops the order (409) and nothing is confirmed", async () => {
    const { fetcher } = fakeFetch(() => ({ status: 409, body: { success: false, error: "the restaurant is closed right now" } }));
    const r = await createSubmitter(fetcher).send(req());
    expect(r).toMatchObject({ ok: false, kind: "closed", retry: false });
  });
  it("rate limit gives a soft message; the duplicate flag is passed on", async () => {
    const limited = await createSubmitter(fakeFetch(() => ({ status: 429, body: { success: false, error: "too many orders" } })).fetcher).send(req());
    expect(limited).toMatchObject({ ok: false, kind: "rate" });
    const dup = await createSubmitter(fakeFetch(() => ({ status: 200, body: { success: true, order_number: "W-0001", duplicate: true } })).fetcher).send(req());
    expect(dup).toEqual({ ok: true, orderNumber: "W-0001", duplicate: true });
  });
  it("an answer without an order number is never shown as a confirmed order", async () => {
    const r = await createSubmitter(fakeFetch(() => ({ status: 200, body: { success: true, message: "sent" } })).fetcher).send(req());
    expect(r).toMatchObject({ ok: false });
  });
  it("the body carries the hidden field, a valid key and per-type fields only", () => {
    const key = newIdempotencyKey();
    expect(IDEMPOTENCY_PATTERN.test(key)).toBe(true);
    const pick = buildBody(req(), key);
    expect(pick).toMatchObject({ order_type: "pickup", table: null, delivery_address: null, website: "", idempotency_key: key });
    const dine = buildBody(req({ type: "dine_in", form: { ...goodForm, table: "t1" } }), key);
    expect(dine.table).toBe("t1");
    const del = buildBody(req({ type: "delivery", form: { ...goodForm, address: "12 Main Rd", area: "Satellite Town" } }), key);
    expect(del).toMatchObject({ delivery_address: "12 Main Rd", delivery_area: "Satellite Town" });
    expect(Object.keys(pick)).not.toContain("restaurant_id");
  });
});
