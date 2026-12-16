import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb, type Row } from "./helpers/fake-supabase";

// W2: the WhatsApp agent's tools. Network-free: supabaseAdmin is replaced by an in-memory fake that really applies
// the filters of each query (so a query that forgets the restaurant or the phone would show other rows).
// Throwaway ids only; nothing here is a real order, phone number or restaurant.

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock("@/lib/supabase/server", () => ({
  supabaseAdmin: {
    from: (t: string) => h.db.from(t),
    rpc: (n: string, a: Record<string, unknown>) => h.db.rpc(n, a),
  },
}));

import { runAgentTool, TOOL_NAMES, type ToolDeps } from "@/lib/whatsapp/agent-tools";
import { supabaseAgentStore } from "@/lib/whatsapp/agent-store";
import { submitOnlineOrder } from "@/lib/online-order-server";
import { onlineOrderSchema } from "@/lib/online-order";
import { AGENT_TOOL_DEFS } from "@/lib/whatsapp/tool-schema";
import {
  MAX_ORDER_TOTAL_PENCE,
  canonicalPhone,
  clock12,
  createRateLimiter,
  hoursText,
  idempotencyKey,
  type ToolContext,
} from "@/lib/whatsapp/agent-rules";

const R1 = "11111111-1111-4111-8111-111111111111";
const R2 = "22222222-2222-4222-8222-222222222222";
const I_PIZZA = "aaaaaaaa-0000-4000-8000-000000000001";
const I_BURGER = "aaaaaaaa-0000-4000-8000-000000000002";
const I_SOLD_OUT = "aaaaaaaa-0000-4000-8000-000000000003";
const I_LUXURY = "aaaaaaaa-0000-4000-8000-000000000004";
const I_OTHER = "bbbbbbbb-0000-4000-8000-000000000001"; // belongs to restaurant 2
const C_PIZZA = "cccccccc-0000-4000-8000-000000000001";
const C_BURGER = "cccccccc-0000-4000-8000-000000000002";
const PHONE_A = "923001234567";
const PHONE_B = "923009998877";
const NOW = new Date("2026-12-15T10:00:00Z"); // 15:00 in Karachi: open
const NOW_CLOSED = new Date("2026-12-15T02:00:00Z"); // 07:00 in Karachi: closed

const everyDay = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [{ open: "12:00", close: "00:00" }]]));

const restaurant = (id: string, over: Row = {}): Row => ({
  id,
  name: id === R1 ? "Test Kitchen One" : "Test Kitchen Two",
  timezone: "Asia/Karachi",
  currency: "PKR",
  is_accepting_orders: true,
  opening_hours: everyDay,
  delivery_mode: "area_list",
  delivery_fee: 100,
  public_slug: id === R1 ? "test-one" : "test-two",
  online_ordering_enabled: true,
  online_dine_in_enabled: false,
  online_pickup_enabled: true,
  online_delivery_enabled: true,
  online_min_order: 0,
  tax_rate_percent: 0,
  service_charge_percent: 0,
  service_charge_applies_to: "dine_in",
  max_discount_percent: 0,
  rounding_step: 0.01,
  whatsapp_agent_enabled: true,
  address_line: "1 Test Road",
  city: "Sargodha",
  ...over,
});

const item = (id: string, rid: string, cat: string, name: string, base: number, over: Row = {}): Row => ({
  id, restaurant_id: rid, category_id: cat, name, base_price: base, is_available: true, archived_at: null, item_sizes: [], ...over,
});

function seed(over: { restaurants?: Row[]; extra?: Record<string, Row[]> } = {}): Record<string, Row[]> {
  const sizes = [
    { name: "M", price: 1000, is_default: true, sort_order: 1 },
    { name: "L", price: 1500, is_default: false, sort_order: 2 },
  ];
  return {
    restaurants: over.restaurants ?? [restaurant(R1), restaurant(R2)],
    menu_categories: [
      {
        id: C_PIZZA, restaurant_id: R1, name: "Pizza", is_active: true, archived_at: null,
        menu_items: [{ id: I_PIZZA, category_id: C_PIZZA, name: "Margherita Pizza", base_price: 1000, is_available: true, item_sizes: sizes }],
      },
      {
        id: C_BURGER, restaurant_id: R1, name: "Burgers", is_active: true, archived_at: null,
        menu_items: [
          { id: I_BURGER, category_id: C_BURGER, name: "Zinger Burger", base_price: 600, is_available: true, item_sizes: [] },
          { id: I_LUXURY, category_id: C_BURGER, name: "Party Platter", base_price: 3000, is_available: true, item_sizes: [] },
        ],
      },
    ],
    menu_items: [
      item(I_PIZZA, R1, C_PIZZA, "Margherita Pizza", 1000, { item_sizes: sizes }),
      item(I_BURGER, R1, C_BURGER, "Zinger Burger", 600),
      item(I_SOLD_OUT, R1, C_BURGER, "Sold Out Biryani", 900, { is_available: false }),
      item(I_LUXURY, R1, C_BURGER, "Party Platter", 3000),
      item(I_OTHER, R2, C_BURGER, "Other Place Special", 1),
    ],
    item_options: [
      { id: "dddddddd-0000-4000-8000-000000000001", restaurant_id: R1, menu_item_id: I_BURGER, category_id: null, group_name: "Extras", name: "Extra Cheese", price_delta: 100, max_select: 3, is_available: true },
    ],
    delivery_areas: [{ restaurant_id: R1, label: "Sargodha", fee_override: null, is_active: true }],
    online_orders: [],
    event_enquiries: [],
    orders: [],
    order_items: [],
    ...over.extra,
  };
}

let handoffs: { restaurantId: string; phone: string; reason: string }[];
let logs: Record<string, unknown>[];

function deps(over: Partial<ToolDeps> = {}): ToolDeps {
  return {
    store: supabaseAgentStore,
    handoff: {
      startHandoff: async (restaurantId, phone, reason) => {
        handoffs.push({ restaurantId, phone, reason });
        return true;
      },
    },
    callLimiter: createRateLimiter(1000, 60_000),
    now: () => NOW,
    log: (l) => logs.push(l),
    ...over,
  };
}

const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  restaurantId: R1, customerPhone: PHONE_A, waMessageId: "wamid.TEST1", customerName: "Test Customer", ...over,
});

const run = (name: string, args: unknown, c: ToolContext = ctx(), d: ToolDeps = deps()) => runAgentTool(name, args, c, d);
const orderRows = () => h.db.tables.online_orders;
const pizzaLine = { menu_item_id: I_PIZZA, size_name: "L", quantity: 2 };

beforeEach(() => {
  h.db = createFakeDb(seed());
  handoffs = [];
  logs = [];
});

describe("get_menu", () => {
  it("lists only category names with no filter (small answer)", async () => {
    const r = await run("get_menu", {});
    expect(r.ok).toBe(true);
    expect(r.data).toEqual({ categories: [{ name: "Pizza", items: 1 }, { name: "Burgers", items: 2 }] });
  });

  it("returns items of a category with price or sizes and extras, in the restaurant's currency", async () => {
    const r = await run("get_menu", { category: "burgers" });
    const items = (r.data as { items: { id: string; name: string; price?: string; extras?: string[] }[] }).items;
    expect(items.map((i) => i.name)).toEqual(["Zinger Burger", "Party Platter"]);
    expect(items[0]).toMatchObject({ id: I_BURGER, price: "Rs 600", extras: ["Extra Cheese (+Rs 100)"] });
    const pizza = await run("get_menu", { query: "margherita" });
    expect((pizza.data as { items: { sizes: unknown }[] }).items[0].sizes).toEqual([{ name: "M", price: "Rs 1,000" }, { name: "L", price: "Rs 1,500" }]);
  });

  it("finds an item by a part of its name, and never shows unavailable or another restaurant's items", async () => {
    expect(((await run("get_menu", { query: "zinger" })).data as { items: unknown[] }).items).toHaveLength(1);
    const all = JSON.stringify([(await run("get_menu", { category: "Burgers" })).data, (await run("get_menu", { query: "biryani" })).data, (await run("get_menu", { query: "special" })).data]);
    expect(all).not.toContain("Sold Out Biryani");
    expect(all).not.toContain("Other Place Special");
    expect((await run("get_menu", { query: "biryani" })).code).toBe("no_match");
  });
});

describe("get_info", () => {
  it("answers hours, delivery, cash only and that orders can be taken now", async () => {
    const r = await run("get_info", {});
    expect(r.data).toMatchObject({
      name: "Test Kitchen One",
      address: "1 Test Road, Sargodha",
      hours: "Har din 12pm se 12am",
      open_now: true,
      can_order_now: true,
      pickup: true,
      delivery: { available: true, fee: "Rs 100", areas: ["Sargodha"] },
    });
    expect(String((r.data as { payment: string }).payment)).toMatch(/cash/i);
  });

  it("says orders cannot be taken when closed, with the hours", async () => {
    const r = await run("get_info", {}, ctx(), deps({ now: () => NOW_CLOSED }));
    expect(r.data).toMatchObject({ open_now: false, can_order_now: false });
    expect(r.message).toBe("Abhi order nahi le sakte, hours Har din 12pm se 12am hain.");
  });

  it("follows the online ordering switch", async () => {
    h.db = createFakeDb(seed({ restaurants: [restaurant(R1, { online_ordering_enabled: false })] }));
    expect(((await run("get_info", {})).data as { can_order_now: boolean }).can_order_now).toBe(false);
  });
});

describe("get_customer_history", () => {
  const order = (n: string, rid: string, phone: string, at: string, over: Row = {}): Row => ({
    id: `o-${n}`, restaurant_id: rid, order_number: n, customer_phone: phone, status: "completed", total: 1200,
    fulfilment_type: "pickup", created_at: at, delivery_address: null, ...over,
  });

  it("says clearly that a new customer has no orders", async () => {
    const r = await run("get_customer_history", {});
    expect(r.code).toBe("new_customer");
    expect(r.message).toBe("Koi purana order nahi (naya customer).");
    expect(r.data).toMatchObject({ is_new_customer: true, orders: [] });
  });

  it("one order: items, date, price, address", async () => {
    h.db = createFakeDb(seed({ extra: {
      orders: [order("A-1", R1, "0300 1234567", "2026-12-01T10:00:00Z", { fulfilment_type: "delivery", delivery_address: "House 5, Street 2" })],
      order_items: [{ order_id: "o-A-1", item_name: "Zinger Burger", size_name: null, quantity: 2 }, { order_id: "o-A-1", item_name: "Margherita Pizza", size_name: "L", quantity: 1 }],
    } }));
    const r = await run("get_customer_history", {});
    expect(r.data).toMatchObject({
      is_new_customer: false,
      last_delivery_address: "House 5, Street 2",
      orders: [{ order_number: "A-1", date: "2026-12-01", total: "Rs 1,200", items: ["2x Zinger Burger", "1x Margherita Pizza (L)"] }],
    });
  });

  it("more than 3 orders: only the newest 3, cancelled ones left out; other phones and restaurants never shown", async () => {
    h.db = createFakeDb(seed({ extra: { orders: [
      order("A-1", R1, "+923001234567", "2026-11-01T10:00:00Z"),
      order("A-2", R1, "03001234567", "2026-11-02T10:00:00Z"),
      order("A-3", R1, "923001234567", "2026-11-03T10:00:00Z"),
      order("A-4", R1, "0300-123-4567", "2026-11-04T10:00:00Z"),
      order("A-5", R1, "0300 1234567", "2026-11-05T10:00:00Z", { status: "cancelled" }),
      order("B-1", R1, "03009998877", "2026-11-06T10:00:00Z"),
      order("X-1", R2, "03001234567", "2026-11-07T10:00:00Z"),
    ] } }));
    const r = await run("get_customer_history", { phone: PHONE_B, restaurant_id: R2 });
    const nums = (r.data as { orders: { order_number: string }[] }).orders.map((o) => o.order_number);
    expect(nums).toEqual(["A-4", "A-3", "A-2"]);
    expect(JSON.stringify(r)).not.toMatch(/B-1|X-1|A-5/);
  });

  it("03xx, +92 and 92 are the same customer", async () => {
    h.db = createFakeDb(seed({ extra: { orders: [order("A-1", R1, "0300 1234567", "2026-12-01T10:00:00Z")] } }));
    for (const p of ["03001234567", "+923001234567", "923001234567", "0092 300 1234567"]) {
      const r = await run("get_customer_history", {}, ctx({ customerPhone: p }));
      expect((r.data as { orders: unknown[] }).orders, p).toHaveLength(1);
    }
    expect(canonicalPhone("03001234567")).toEqual(canonicalPhone("+92 300 1234567"));
    expect(canonicalPhone("923001234567").e164).toBe("+923001234567");
  });
});

describe("create_order_request", () => {
  it("makes a pending request on the whatsapp channel with the server's prices", async () => {
    const r = await run("create_order_request", { items: [pizzaLine, { menu_item_id: I_BURGER, quantity: 1, options: ["Extra Cheese"] }], order_type: "pickup" });
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ order_number: "W-0001", total: "Rs 3,700", status: "pending_staff_approval", duplicate: false });
    expect(r.message).toMatch(/Abhi confirm nahi hua/);
    expect(orderRows()).toHaveLength(1);
    expect(orderRows()[0]).toMatchObject({
      restaurant_id: R1, channel: "whatsapp", wa_message_id: "wamid.TEST1", wa_contact_phone: PHONE_A, customer_phone: "+923001234567",
      order_type: "pickup", subtotal: 3700, total: 3700, delivery_fee: 0,
    });
    // payment is cash and the row is a request: no real order, bill or payment was made
    expect(h.db.rpcCalls.map((c) => c.name)).toEqual(["create_online_order_tx"]);
    expect(h.db.tables.orders).toHaveLength(0);
  });

  it("ignores any price, total, phone or restaurant the model sends", async () => {
    const r = await run("create_order_request", {
      items: [{ ...pizzaLine, price: 1, unit_price: 1, line_total: 1 }],
      order_type: "pickup", total: 1, subtotal: 1, price: 1, discount: 99,
      customer_phone: "03111111111", phone: "03111111111", restaurant_id: R2, customer_name: "Real Name",
    });
    expect(r.ok).toBe(true);
    expect(orderRows()[0]).toMatchObject({ restaurant_id: R1, customer_phone: "+923001234567", total: 3000, subtotal: 3000, customer_name: "Real Name" });
    const items = orderRows()[0].items as { unit_price?: number; line_total?: number }[];
    expect(JSON.stringify(items)).not.toContain('"unit_price":1,');
    expect(Number(items[0].unit_price)).toBe(1500);
  });

  it("one WhatsApp message makes one request (same wa_message_id twice = one order)", async () => {
    const a = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" });
    const b = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" });
    expect(a.code).toBe("ok");
    expect(b.code).toBe("duplicate");
    expect(orderRows()).toHaveLength(1);
    expect((b.data as { order_number: string }).order_number).toBe((a.data as { order_number: string }).order_number);
    // a new message is a new request
    await run("create_order_request", { items: [pizzaLine], order_type: "pickup" }, ctx({ waMessageId: "wamid.TEST2" }));
    expect(orderRows()).toHaveLength(2);
  });

  it("refuses outside opening hours, with the hours, and saves nothing", async () => {
    const r = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" }, ctx(), deps({ now: () => NOW_CLOSED }));
    expect(r).toMatchObject({ ok: false, code: "closed", message: "Abhi order nahi le sakte, hours Har din 12pm se 12am hain." });
    expect(h.db.rpcCalls).toHaveLength(0);
  });

  it("follows the online-ordering switches (master, per type, restaurant not accepting)", async () => {
    for (const [over, code] of [
      [{ online_ordering_enabled: false }, "ordering_off"],
      [{ online_pickup_enabled: false }, "type_off"],
      [{ is_accepting_orders: false }, "not_accepting"],
    ] as [Row, string][]) {
      h.db = createFakeDb(seed({ restaurants: [restaurant(R1, over)] }));
      const r = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" });
      expect(r, code).toMatchObject({ ok: false, code });
      expect(h.db.rpcCalls).toHaveLength(0);
    }
  });

  it("delivery: inside the area works with the fee from the database; outside, missing address or off is refused", async () => {
    const ok = await run("create_order_request", { items: [pizzaLine], order_type: "delivery", delivery_address: "House 5, Street 2", delivery_area: "Sargodha" });
    expect(ok.ok).toBe(true);
    expect(orderRows()[0]).toMatchObject({ order_type: "delivery", delivery_fee: 100, total: 3100 });
    const outside = await run("create_order_request", { items: [pizzaLine], order_type: "delivery", delivery_address: "Elsewhere", delivery_area: "Lahore" }, ctx({ waMessageId: "wamid.T9" }));
    expect(outside).toMatchObject({ ok: false, code: "delivery_area_not_listed", message: "Is area mein delivery nahi hoti. Pickup le sakte hain." });
    const noAddress = await run("create_order_request", { items: [pizzaLine], order_type: "delivery", delivery_area: "Sargodha" }, ctx({ waMessageId: "wamid.T8" }));
    expect(noAddress.code).toBe("needs_address");
    expect(orderRows()).toHaveLength(1);
    h.db = createFakeDb(seed({ restaurants: [restaurant(R1, { online_delivery_enabled: false })] }));
    expect((await run("create_order_request", { items: [pizzaLine], order_type: "delivery", delivery_address: "x y", delivery_area: "Sargodha" })).code).toBe("type_off");
  });

  it("refuses an unavailable item and an item of another restaurant", async () => {
    const soldOut = await run("create_order_request", { items: [{ menu_item_id: I_SOLD_OUT, quantity: 1 }], order_type: "pickup" });
    expect(soldOut).toMatchObject({ ok: false, code: "item_problem", message: "Sold Out Biryani abhi available nahi hai." });
    const other = await run("create_order_request", { items: [{ menu_item_id: I_OTHER, quantity: 1 }], order_type: "pickup" });
    expect(other).toMatchObject({ ok: false, code: "item_problem" });
    expect(orderRows()).toHaveLength(0);
  });

  it("refuses a wrong size or extra", async () => {
    expect((await run("create_order_request", { items: [{ menu_item_id: I_PIZZA, size_name: "XXL", quantity: 1 }], order_type: "pickup" })).code).toBe("item_problem");
    expect((await run("create_order_request", { items: [{ menu_item_id: I_BURGER, quantity: 1, options: ["Gold Leaf"] }], order_type: "pickup" })).code).toBe("item_problem");
  });

  it("quantity limits: 20 per item, 40 items in all", async () => {
    expect((await run("create_order_request", { items: [{ menu_item_id: I_BURGER, quantity: 21 }], order_type: "pickup" })).code).toBe("bad_args");
    const split = await run("create_order_request", { items: [{ menu_item_id: I_BURGER, quantity: 12 }, { menu_item_id: I_BURGER, quantity: 12 }], order_type: "pickup" });
    expect(split).toMatchObject({ ok: false, code: "qty_limit" });
    const many = await run("create_order_request", { items: [{ menu_item_id: I_BURGER, quantity: 14 }, { menu_item_id: I_PIZZA, quantity: 14 }, { menu_item_id: I_LUXURY, quantity: 13 }], order_type: "pickup" });
    expect(many).toMatchObject({ ok: false, code: "qty_limit" });
    expect(orderRows()).toHaveLength(0);
  });

  it("refuses a total above the limit and saves nothing", async () => {
    // 20 x 3000 = 60,000 > 50,000
    const r = await run("create_order_request", { items: [{ menu_item_id: I_LUXURY, quantity: 20 }], order_type: "pickup" });
    expect(r).toMatchObject({ ok: false, code: "total_too_large" });
    expect(r.message).toContain("Rs 50,000");
    expect(MAX_ORDER_TOTAL_PENCE).toBe(5_000_000);
    expect(orderRows()).toHaveLength(0);
    // right at the limit-ish (15 x 3000 = 45,000) is fine
    expect((await run("create_order_request", { items: [{ menu_item_id: I_LUXURY, quantity: 15 }], order_type: "pickup" })).ok).toBe(true);
  });

  it("needs a name (the WhatsApp profile name is the fallback)", async () => {
    const noName = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" }, ctx({ customerName: null }));
    expect(noName.code).toBe("needs_name");
    expect((await run("create_order_request", { items: [pizzaLine], order_type: "pickup" })).ok).toBe(true);
    expect(orderRows()[0].customer_name).toBe("Test Customer");
  });

  it("limits order requests per phone per hour (10), counted from the database", async () => {
    const recent = Array.from({ length: 10 }, (_, i) => ({
      id: `p-${i}`, restaurant_id: R1, channel: "whatsapp", customer_phone: "+923001234567", created_at: "2026-12-15T09:30:00.000Z",
    }));
    h.db = createFakeDb(seed({ extra: { online_orders: recent } }));
    const r = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" });
    expect(r).toMatchObject({ ok: false, code: "order_rate_limited" });
    expect(h.db.rpcCalls).toHaveLength(0);
    // another phone, and old requests (over an hour ago), do not count
    expect((await run("create_order_request", { items: [pizzaLine], order_type: "pickup" }, ctx({ customerPhone: PHONE_B, waMessageId: "wamid.B1" }))).ok).toBe(true);
    h.db = createFakeDb(seed({ extra: { online_orders: recent.map((x) => ({ ...x, created_at: "2026-12-15T07:00:00.000Z" })) } }));
    expect((await run("create_order_request", { items: [pizzaLine], order_type: "pickup" })).ok).toBe(true);
  });

  it("a number that is not a Pakistani mobile cannot make an order request", async () => {
    const r = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" }, ctx({ customerPhone: "447911123456" }));
    expect(r).toMatchObject({ ok: false, code: "invalid_phone" });
  });
});

describe("create_event_enquiry", () => {
  const args = (over: Row = {}) => ({ event_type: "Birthday", event_date: "2026-12-30", guests: 10, ...over });

  it("saves the enquiry with the whatsapp source and no handoff under 15 guests", async () => {
    const r = await run("create_event_enquiry", args({ guests: 14, phone: "03111111111" }));
    expect(r).toMatchObject({ ok: true, code: "ok", data: { reference: "E-0001" } });
    expect(r.handoff).toBeUndefined();
    expect(handoffs).toHaveLength(0);
    expect(h.db.tables.event_enquiries[0]).toMatchObject({ restaurant_id: R1, phone: "+923001234567", name: "Test Customer", guests: 14 });
    const call = h.db.rpcCalls[0].args.p_enquiry as Row;
    expect(call.source).toBe("whatsapp");
  });

  it("15 or more guests also hands the chat to a person (once)", async () => {
    const r = await run("create_event_enquiry", args({ guests: 15 }));
    expect(r.handoff).toBe(true);
    expect(handoffs).toEqual([{ restaurantId: R1, phone: PHONE_A, reason: "Event enquiry E-0001: 15 mehmaan" }]);
    const again = await run("create_event_enquiry", args({ guests: 15 }));
    expect(again.code).toBe("duplicate");
    expect(h.db.tables.event_enquiries).toHaveLength(1);
    expect(handoffs).toHaveLength(1);
  });

  it("refuses a past date and a wrong event type", async () => {
    expect((await run("create_event_enquiry", args({ event_date: "2026-12-01" }))).code).toBe("invalid_date");
    expect((await run("create_event_enquiry", args({ event_type: "Wedding" }))).code).toBe("bad_args");
    expect(h.db.tables.event_enquiries).toHaveLength(0);
  });
});

describe("get_order_status", () => {
  const rows = (): Record<string, Row[]> => ({
    online_orders: [
      { id: "w1", restaurant_id: R1, order_number: "W-0001", customer_phone: "+923001234567", status: "pending_approval", order_type: "pickup", total: 1500, created_at: "2026-12-15T09:00:00Z", order_id: null },
      { id: "w2", restaurant_id: R1, order_number: "W-0002", customer_phone: "+923009998877", status: "accepted", order_type: "pickup", total: 700, created_at: "2026-12-15T09:10:00Z", order_id: "ord-2" },
      { id: "w3", restaurant_id: R1, order_number: "W-0003", customer_phone: "+923001234567", status: "accepted", order_type: "delivery", total: 900, created_at: "2026-12-14T09:10:00Z", order_id: "ord-3" },
      { id: "w4", restaurant_id: R2, order_number: "W-0004", customer_phone: "+923001234567", status: "rejected", order_type: "pickup", total: 100, created_at: "2026-12-15T09:10:00Z", order_id: null },
    ],
    orders: [{ id: "ord-3", restaurant_id: R1, status: "preparing" }, { id: "ord-2", restaurant_id: R1, status: "ready" }],
  });

  it("shows this phone's own requests (read only), with the kitchen status once accepted", async () => {
    h.db = createFakeDb(seed({ extra: rows() }));
    const r = await run("get_order_status", {});
    const list = (r.data as { orders: { order_number: string; status: string; status_text: string }[] }).orders;
    expect(list.map((o) => o.order_number)).toEqual(["W-0001", "W-0003"]);
    expect(list[0]).toMatchObject({ status: "pending" });
    expect(list[1].status_text).toContain("tayyar ho raha hai");
  });

  it("never shows another phone's or another restaurant's order, even by number", async () => {
    h.db = createFakeDb(seed({ extra: rows() }));
    for (const n of ["W-0002", "W-0004", "w-0002"]) {
      const r = await run("get_order_status", { order_number: n, phone: PHONE_B });
      expect(r.code, n).toBe("not_found");
      expect(JSON.stringify(r)).not.toMatch(/700|accepted/);
    }
    expect((await run("get_order_status", { order_number: "W-0001" })).code).toBe("ok");
  });
});

describe("request_handoff", () => {
  it("asks for a person for THIS chat (the phone argument is ignored)", async () => {
    const r = await run("request_handoff", { reason: "customer wants to cancel", phone: PHONE_B, restaurant_id: R2 });
    expect(r).toMatchObject({ ok: true, handoff: true });
    expect(handoffs).toEqual([{ restaurantId: R1, phone: PHONE_A, reason: "customer wants to cancel" }]);
  });
});

describe("safety on every tool", () => {
  const CALLS: [string, unknown][] = [
    ["get_menu", {}], ["get_info", {}], ["get_customer_history", {}],
    ["create_order_request", { items: [pizzaLine], order_type: "pickup" }],
    ["create_event_enquiry", { event_type: "Birthday", event_date: "2026-12-30", guests: 20 }],
    ["get_order_status", {}], ["request_handoff", { reason: "test reason" }],
  ];

  it("flag OFF: no tool does anything", async () => {
    h.db = createFakeDb(seed({ restaurants: [restaurant(R1, { whatsapp_agent_enabled: false })] }));
    for (const [name, a] of CALLS) {
      const r = await run(name, a);
      expect(r, name).toMatchObject({ ok: false, code: "agent_off" });
    }
    expect(h.db.rpcCalls).toHaveLength(0);
    expect(handoffs).toHaveLength(0);
    expect(h.db.queries.every((q) => q.table === "restaurants")).toBe(true);
  });

  it("every tool is listed and the argument names carry no restaurant, phone, price or total", () => {
    expect(AGENT_TOOL_DEFS.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    const names = new Set<string>();
    const walk = (o: unknown) => {
      if (Array.isArray(o)) return o.forEach(walk);
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { if (k === "properties") for (const p of Object.keys(v as object)) names.add(p); walk(v); }
    };
    for (const t of AGENT_TOOL_DEFS) {
      expect(t.input_schema.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(20);
      walk(t.input_schema);
    }
    for (const bad of ["phone", "customer_phone", "restaurant_id", "restaurant", "price", "unit_price", "total", "subtotal", "discount", "payment"]) expect(names.has(bad), bad).toBe(false);
    const order = AGENT_TOOL_DEFS.find((t) => t.name === "create_order_request")!;
    expect(order.input_schema.required).toEqual(expect.arrayContaining(["items", "order_type"]));
    // there is no tool that cancels, changes, refunds or takes payment
    expect(TOOL_NAMES.join(" ")).not.toMatch(/cancel|refund|discount|payment|update|change/);
  });

  it("limits 30 tool calls per minute per phone", async () => {
    const d = deps({ callLimiter: createRateLimiter(30, 60_000, () => 1000) });
    for (let i = 0; i < 30; i++) expect((await run("get_info", {}, ctx(), d)).code).not.toBe("rate_limited");
    const r = await run("get_info", {}, ctx(), d);
    expect(r).toMatchObject({ ok: false, code: "rate_limited" });
    expect((await run("get_info", {}, ctx({ customerPhone: PHONE_B }), d)).code).not.toBe("rate_limited");
    expect(createRateLimiter(1, 1000, (() => { let t = 0; return () => (t += 600); })()).hit("x")).toBe(true);
  });

  it("logs one short line per call without the full phone, address, name or price", async () => {
    await run("create_order_request", { items: [pizzaLine], order_type: "delivery", delivery_address: "House 5 Secret Street", delivery_area: "Sargodha", customer_name: "Secret Name" });
    await run("get_info", {});
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ tool: "create_order_request", restaurant: R1, phone_last4: "4567", ok: true, result: "ok" });
    const text = JSON.stringify(logs);
    for (const secret of [PHONE_A, "Secret", "House 5", "3100", "Rs "]) expect(text).not.toContain(secret);
  });

  it("system problem: clear Roman Urdu message, a person is asked, nothing is thrown", async () => {
    h.db.failures.add("menu_items");
    const r = await run("create_order_request", { items: [pizzaLine], order_type: "pickup" });
    expect(r).toMatchObject({ ok: false, code: "system", message: "System mein masla hai, staff ko bata deta hun.", handoff: true });
    expect(handoffs).toEqual([{ restaurantId: R1, phone: PHONE_A, reason: "System masla: create_order_request" }]);
    h.db.failures.clear();
    h.db.failures.add("restaurants");
    expect((await run("get_menu", {})).code).toBe("system");
    h.db.failures.clear();
    h.db.failures.add("rpc:create_online_order_tx");
    expect((await run("create_order_request", { items: [pizzaLine], order_type: "pickup" })).code).toBe("system");
  });

  it("wrong or missing arguments come back as a short Roman Urdu answer", async () => {
    expect((await run("create_order_request", { items: [{ menu_item_id: "nope", quantity: 1 }], order_type: "pickup" })).code).toBe("bad_args");
    expect((await run("create_order_request", { order_type: "pickup" })).code).toBe("bad_args");
    expect((await run("create_order_request", { items: [pizzaLine], order_type: "dine_in" })).code).toBe("bad_args");
    expect((await run("get_order_status", { order_number: "hello" })).code).toBe("bad_args");
    expect((await run("request_handoff", {})).code).toBe("bad_args");
    expect((await run("cancel_order", { order_number: "W-0001" })).code).toBe("unknown_tool");
  });

  it("a call that names no restaurant is refused; a restaurant that does not exist answers 'off'", async () => {
    expect((await run("get_info", {}, ctx({ restaurantId: "" }))).ok).toBe(false);
    expect((await run("get_info", {}, ctx({ restaurantId: "33333333-3333-4333-8333-333333333333" }))).code).toBe("agent_off");
  });
});

describe("the shared order path keeps the website as it was", () => {
  const websiteBody = () =>
    onlineOrderSchema.parse({
      items: [{ menu_item_id: I_PIZZA, size_name: "M", quantity: 1 }],
      order_type: "pickup", customer_name: "Web Customer", customer_phone: "03001234567", idempotency_key: "web-key-12345678",
    });

  it("a website order is saved with channel 'website' and no WhatsApp fields", async () => {
    const r = await submitOnlineOrder(restaurant(R1) as never, websiteBody(), { ipHash: "iphash", channel: "website", now: NOW });
    expect(r).toMatchObject({ ok: true, duplicate: false });
    const p = h.db.rpcCalls[0].args.p_order as Row;
    expect(p).toMatchObject({ channel: "website", wa_message_id: null, wa_contact_phone: null, ip_hash: "iphash", total: 1000, customer_phone: "+923001234567" });
  });

  it("keeps the website's refusals and their words", async () => {
    const closed = await submitOnlineOrder(restaurant(R1) as never, websiteBody(), { now: NOW_CLOSED });
    expect(closed).toEqual({ ok: false, status: 409, error: "the restaurant is closed right now", code: "closed" });
    const off = await submitOnlineOrder(restaurant(R1, { online_ordering_enabled: false }) as never, websiteBody(), { now: NOW });
    expect(off).toMatchObject({ ok: false, status: 403, error: "online ordering is not available" });
    const badPhone = await submitOnlineOrder(restaurant(R1) as never, { ...websiteBody(), customer_phone: "12345" }, { now: NOW });
    expect(badPhone).toMatchObject({ ok: false, status: 400 });
    expect(h.db.rpcCalls).toHaveLength(0);
  });
});

describe("pure helpers", () => {
  it("hoursText reads the restaurant's own hours", () => {
    expect(hoursText(everyDay as never)).toBe("Har din 12pm se 12am");
    expect(hoursText({ mon: [{ open: "12:00", close: "00:00" }], tue: [{ open: "14:30", close: "23:00" }] })).toBe("Mon 12pm se 12am; Tue 2:30pm se 11pm");
    expect(hoursText(null)).toBe("hours abhi set nahi");
    expect([clock12("00:00"), clock12("12:00"), clock12("13:05"), clock12("09:00")]).toEqual(["12am", "12pm", "1:05pm", "9am"]);
  });

  it("an idempotency key is stable per restaurant + message and fits the database rule", () => {
    const k = idempotencyKey("order", R1, "wamid.ABC");
    expect(k).toBe(idempotencyKey("order", R1, "wamid.ABC"));
    expect(k).not.toBe(idempotencyKey("order", R2, "wamid.ABC"));
    expect(k).not.toBe(idempotencyKey("event", R1, "wamid.ABC"));
    expect(k).toMatch(/^[A-Za-z0-9_-]{8,80}$/);
  });
});
