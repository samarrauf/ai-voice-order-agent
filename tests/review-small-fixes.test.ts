import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as ordersList } from "@/app/api/orders/route";
import { POST as searchMenu } from "@/app/api/tools/search-menu/route";
import { POST as heldCarts } from "@/app/api/staff/held-carts/route";
import { GET as snapshot } from "@/app/api/staff/offline-snapshot/route";
import { POST as recordPayment } from "@/app/api/staff/record-payment/route";
import { RUN_MARKER, callTool, db, staffCookie } from "./helpers/helpers";

// Phase B review, small fixes. Live database, throwaway "vitest-run-" restaurants only.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let B: string;
let ownerA: string;

beforeAll(async () => {
  for (const label of ["a", "b"]) {
    const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-small-${label}`, currency: "GBP" }).select("id").single();
    if (r.error) throw r.error;
    if (label === "a") A = r.data.id;
    else B = r.data.id;
  }
  ownerA = await staffCookie(A, "owner");
  const o = await db.from("orders").insert({ restaurant_id: A, fulfilment_type: "pickup", source: "phone", status: "new", customer_name: "Vitest", customer_phone: "07700900123", notes: RUN_MARKER, subtotal: 5, total: 5 });
  if (o.error) throw o.error;
});

afterAll(async () => {
  for (const rid of [A, B]) {
    if (!rid) continue;
    await db.from("orders").delete().eq("restaurant_id", rid);
    await db.from("restaurants").delete().eq("id", rid);
  }
});

describe("GET /api/orders (tool secret) does not hand out customer phone numbers", () => {
  it("lists the order without customer_phone", async () => {
    const res = await ordersList(new NextRequest(`http://localhost/api/orders?restaurant_id=${A}`, { headers: { "x-tool-secret": process.env.TOOL_API_SECRET! } }));
    const json = (await res.json()) as any;
    expect(res.status).toBe(200);
    const text = JSON.stringify(json);
    expect(text).toContain("Vitest");
    expect(text).not.toContain("customer_phone");
    expect(text).not.toContain("07700900123");
  });
});

describe("search-menu no-match speech is restaurant neutral", () => {
  it("names no dishes of any menu", async () => {
    const r = await callTool(searchMenu, { restaurant_id: A, query: "zzzqqqxxx" });
    expect(r.status).toBe(200);
    expect(r.json.matches).toEqual([]);
    expect(r.json.speech).not.toMatch(/pizza|kebab|sides|grill/i);
    expect(r.json.speech).toMatch(/what are you after/i);
  });
});

describe("a body or query restaurant_id of another restaurant is refused (403)", () => {
  it("held-carts", async () => {
    const res = await heldCarts(new Request("http://localhost/api/staff/held-carts", { method: "POST", headers: { "content-type": "application/json", cookie: ownerA }, body: JSON.stringify({ action: "list", restaurant_id: B }) }));
    expect(res.status).toBe(403);
    const same = await heldCarts(new Request("http://localhost/api/staff/held-carts", { method: "POST", headers: { "content-type": "application/json", cookie: ownerA }, body: JSON.stringify({ action: "list", restaurant_id: A }) }));
    expect(same.status).toBe(200);
  });
  it("offline-snapshot", async () => {
    const res = await snapshot(new Request(`http://localhost/api/staff/offline-snapshot?restaurant_id=${B}`, { headers: { cookie: ownerA } }));
    expect(res.status).toBe(403);
  });
});

describe("record-payment: another restaurant's order is 404 even when a shift is required", () => {
  it("checks the order's restaurant BEFORE the shift rule", async () => {
    const o = await db.from("orders").insert({ restaurant_id: B, fulfilment_type: "pickup", source: "phone", status: "new", notes: RUN_MARKER, subtotal: 5, total: 5 }).select("id").single();
    if (o.error) throw o.error;
    await db.from("restaurants").update({ require_shift: true }).eq("id", A);
    try {
      const res = await recordPayment(
        new Request("http://localhost/api/staff/record-payment", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerA },
          body: JSON.stringify({ order_id: o.data.id, method: "cash", amount: 5, idempotency_key: crypto.randomUUID() }),
        }),
      );
      expect(res.status).toBe(404);
      expect((await db.from("order_payments").select("id").eq("order_id", o.data.id)).data).toHaveLength(0);
    } finally {
      await db.from("restaurants").update({ require_shift: false }).eq("id", A);
    }
  });
});
