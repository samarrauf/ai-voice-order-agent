import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_BODY_BYTES,
  checkOrigin,
  clientIp,
  hashIp,
  normalizeOnlinePhone,
  onlineOrderSchema,
  slugForRequest,
} from "@/lib/online-order";
import { SITE_HOST, SITE_SLUG } from "@/lib/hosts";

// D1: the network-free rules of a website order.

const ITEM = "33333333-0000-0000-0000-000000000001";
const base = {
  items: [{ menu_item_id: ITEM, quantity: 1 }],
  order_type: "pickup",
  customer_name: "Ali Khan",
  customer_phone: "0300 1234567",
  idempotency_key: "key-12345678",
};
const ok = (over: Record<string, unknown> = {}) => onlineOrderSchema.safeParse({ ...base, ...over });

describe("order body", () => {
  it("accepts a plain pickup order", () => expect(ok().success).toBe(true));
  it("quantity 1..20 and items 1..40", () => {
    expect(ok({ items: [{ menu_item_id: ITEM, quantity: 0 }] }).success).toBe(false);
    expect(ok({ items: [{ menu_item_id: ITEM, quantity: 21 }] }).success).toBe(false);
    expect(ok({ items: [{ menu_item_id: ITEM, quantity: 20 }] }).success).toBe(true);
    expect(ok({ items: [] }).success).toBe(false);
    expect(ok({ items: Array.from({ length: 41 }, () => ({ menu_item_id: ITEM, quantity: 1 })) }).success).toBe(false);
    expect(ok({ items: Array.from({ length: 40 }, () => ({ menu_item_id: ITEM, quantity: 1 })) }).success).toBe(true);
  });
  it("name needs 2 letters; notes are capped", () => {
    expect(ok({ customer_name: "A" }).success).toBe(false);
    expect(ok({ customer_name: "1 2" }).success).toBe(false);
    expect(ok({ customer_name: "Al" }).success).toBe(true);
    expect(ok({ notes: "x".repeat(301) }).success).toBe(false);
    expect(ok({ items: [{ menu_item_id: ITEM, quantity: 1, notes: "x".repeat(201) }] }).success).toBe(false);
  });
  it("dine-in needs a table, delivery needs an address, an unknown type is refused", () => {
    expect(ok({ order_type: "dine_in" }).success).toBe(false);
    expect(ok({ order_type: "dine_in", table: "5" }).success).toBe(true);
    expect(ok({ order_type: "delivery" }).success).toBe(false);
    expect(ok({ order_type: "delivery", delivery_address: "12 Main Road" }).success).toBe(true);
    expect(ok({ order_type: "takeaway" }).success).toBe(false);
  });
  it("idempotency key is required and shaped", () => {
    expect(ok({ idempotency_key: undefined }).success).toBe(false);
    expect(ok({ idempotency_key: "short" }).success).toBe(false);
    expect(ok({ idempotency_key: "has space in it!" }).success).toBe(false);
  });
  it("price, total and restaurant_id in the body are dropped, never read", () => {
    const r = ok({ total: 1, price: 1, restaurant_id: "22222222-2222-2222-2222-222222222222" });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data).not.toHaveProperty("total");
      expect(r.data).not.toHaveProperty("price");
      expect(r.data).not.toHaveProperty("restaurant_id");
    }
  });
});

describe("phone", () => {
  it("normalises Pakistani mobiles", () => {
    for (const p of ["0300 1234567", "03001234567", "+92 300 1234567", "+923001234567", "0092-300-1234567", "300 1234567"]) {
      expect(normalizeOnlinePhone(p), p).toBe("+923001234567");
    }
  });
  it("refuses the rest", () => {
    for (const p of ["0200 1234567", "12345", "abcdefghijk", "+44 7700 900123", "0300123456", "030012345678"]) {
      expect(normalizeOnlinePhone(p), p).toBeNull();
    }
  });
});

describe("host, ip, origin", () => {
  it("SITE_HOST is always the Olive slug, whatever the body says", () => {
    expect(slugForRequest(SITE_HOST, "someone-else")).toBe(SITE_SLUG);
    expect(slugForRequest(`${SITE_HOST}:443`, null)).toBe(SITE_SLUG);
  });
  it("other hosts need a well-formed slug", () => {
    expect(slugForRequest("localhost:3000", "Napoli-Pizza")).toBe("napoli-pizza");
    expect(slugForRequest("localhost:3000", null)).toBeNull();
    expect(slugForRequest("localhost:3000", "bad slug!")).toBeNull();
  });
  it("ip comes from x-forwarded-for and is only kept as a salted hash", () => {
    const h = new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" });
    expect(clientIp(h)).toBe("1.2.3.4");
    const hash = hashIp("1.2.3.4", "salt");
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(hash).not.toContain("1.2.3.4");
    expect(hashIp("1.2.3.4", "other")).not.toBe(hash);
    expect(hashIp(null, "salt")).toBeNull();
  });
  it("CORS: own website host and same origin only", () => {
    expect(checkOrigin(`https://${SITE_HOST}`, "x.vercel.app", true)).toEqual({ ok: true, allowOrigin: `https://${SITE_HOST}` });
    expect(checkOrigin("https://evil.example", "x.vercel.app", true)).toEqual({ ok: false });
    expect(checkOrigin("https://x.vercel.app", "x.vercel.app", true)).toMatchObject({ ok: true });
    expect(checkOrigin("http://localhost:3000", "app.vercel.app", true)).toEqual({ ok: false });
    expect(checkOrigin("http://localhost:3000", "app.vercel.app", false)).toMatchObject({ ok: true });
    expect(checkOrigin("not a url", "x", true)).toEqual({ ok: false });
    expect(checkOrigin(null, "x", true)).toEqual({ ok: true, allowOrigin: null });
  });
  it("body cap is 16 KB", () => expect(MAX_BODY_BYTES).toBe(16384));
});

describe("migration 0039", () => {
  const sql = readFileSync("supabase/migrations/0039_online_orders.sql", "utf8");
  it("switches default OFF and min order 0", () => {
    for (const c of ["online_ordering_enabled", "online_dine_in_enabled", "online_pickup_enabled", "online_delivery_enabled"]) {
      expect(sql).toMatch(new RegExp(String.raw`${c}\s+boolean\s+not null default false`));
    }
    expect(sql).toMatch(/online_min_order\s+numeric\(10,2\) not null default 0/);
  });
  it("RLS on and both functions are service_role only", () => {
    expect(sql).toMatch(/online_orders enable row level security/);
    for (const f of ["expire_online_orders(uuid)", "create_online_order_tx(jsonb)"]) {
      expect(sql).toContain(`revoke execute on function public.${f} from public, anon, authenticated`);
      expect(sql).toContain(`grant  execute on function public.${f} to service_role`);
    }
  });
});
