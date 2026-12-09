import { describe, expect, it } from "vitest";
import { buildKot, buildReceipt, orderKind, optionNames, type PrintInput } from "@/lib/receipt";

// Pure tests: no database. Figures on the receipt must be the SAVED ones.

const base = (): PrintInput => ({
  restaurant: {
    name: "Napoli Pizza & Grill",
    tagline: "Authentic Italian",
    address_line: "12 High St",
    city: "Manchester",
    postcode: "M1 1AA",
    phone: "0161 000 0000",
    currency: "GBP",
    timezone: "Europe/London",
  },
  order: {
    order_number: "A-1042",
    created_at: "2026-11-03T14:05:00Z",
    fulfilment_type: "pickup",
    source: "walk_in",
    table_session_id: "sess-1",
    table_number: "7",
    customer_name: "Sam",
    customer_phone: "07000000000",
    delivery_address: null,
    delivery_postcode: null,
    notes: "Allergy: nuts",
    subtotal: "20.00",
    discount_type: "percent",
    discount_value: 10,
    discount_amount: "2.00",
    delivery_fee: 0,
    service_charge_amount: "1.80",
    tax_amount: "0.00",
    total: "19.80",
    payment_status: "partial",
    paid_amount: "10.00",
  },
  items: [
    {
      item_name: "Margherita",
      size_name: "12 inch",
      options: [{ id: "x", group: "Extras", name: "Extra cheese", price_delta: 1 }],
      quantity: 2,
      line_total: "20.00",
      notes: "well done",
    },
  ],
  payments: [{ method: "cash", amount: "10.00" }],
});

describe("buildReceipt", () => {
  it("uses the saved figures and shows only the optional rows that apply", () => {
    const r = buildReceipt(base());
    expect(r.rows.map((x) => [x.label, x.value])).toEqual([
      ["Subtotal", "£20.00"],
      ["Discount (10%)", "-£2.00"],
      ["Service charge", "£1.80"],
      ["TOTAL", "£19.80"],
    ]);
    expect(r.lines[0]).toMatchObject({ quantity: 2, name: "Margherita", detail: ["12 inch", "Extra cheese"], lineTotal: "£20.00" });
  });

  it("shows paid, balance due, payments and status", () => {
    const r = buildReceipt(base());
    expect(r.paid).toBe("£10.00");
    expect(r.balanceDue).toBe("£9.80");
    expect(r.payments).toEqual([{ label: "Cash", amount: "£10.00" }]);
    expect(r.paymentStatusLabel).toBe("Partial");
  });

  it("is dine-in with a table; no delivery block", () => {
    const r = buildReceipt(base());
    expect(r.kindLabel).toBe("Dine-in");
    expect(r.table).toBe("7");
    expect(r.delivery).toBeNull();
  });

  it("delivery: shows customer name, phone and address, and the delivery fee", () => {
    const p = base();
    Object.assign(p.order, {
      fulfilment_type: "delivery", source: "staff_phone", table_session_id: null, table_number: null,
      delivery_address: "5 Oak Rd", delivery_postcode: "M2 2BB", delivery_fee: "2.50",
    });
    const r = buildReceipt(p);
    expect(r.kindLabel).toBe("Delivery");
    expect(r.table).toBeNull();
    expect(r.delivery).toEqual({ name: "Sam", phone: "07000000000", address: "5 Oak Rd, M2 2BB" });
    expect(r.rows.some((x) => x.label === "Delivery" && x.value === "£2.50")).toBe(true);
  });

  it("skips empty restaurant lines instead of printing placeholders", () => {
    const p = base();
    Object.assign(p.restaurant, { tagline: "  ", address_line: null, city: "", postcode: null, phone: null });
    const r = buildReceipt(p);
    expect(r.tagline).toBeNull();
    expect(r.address).toBeNull();
    expect(r.phone).toBeNull();
  });

  it("branding: no logo or contact columns means safe defaults (Napoli shows the name)", () => {
    const b = buildReceipt(base()).brand;
    expect(b.logoUrl).toBeNull();
    expect(b.website).toBeNull();
    expect(b.footerNote).toBeNull();
    expect(b.primary).toBe("#1E293B");
  });

  it("branding: logo, theme and contact lines are cleaned for display", () => {
    const p = base();
    Object.assign(p.restaurant, {
      logo_url: "/brand/olive-n-spice-logo.png",
      theme_primary: "#112233",
      theme_accent: "red",
      website_url: "https://www.example.com/",
      instagram_handle: "olivenspice",
      facebook_url: "https://facebook.com/olive",
      whatsapp_number: " +44 7000 000000 ",
      receipt_footer_note: "See you soon",
    });
    const b = buildReceipt(p).brand;
    expect(b.logoUrl).toBe("/brand/olive-n-spice-logo.png");
    expect(b.primary).toBe("#112233");
    expect(b.accent).toBe("#3B82F6");
    expect(b.website).toBe("example.com");
    expect(b.instagram).toBe("@olivenspice");
    expect(b.facebook).toBe("facebook.com/olive");
    expect(b.whatsapp).toBe("+44 7000 000000");
    expect(b.footerNote).toBe("See you soon");
  });

  it("branding: unsafe logo urls are dropped", () => {
    for (const bad of ["javascript:alert(1)", "//evil.com/x.png", "http://insecure.com/x.png", "data:image/png;base64,AAA"]) {
      const p = base();
      Object.assign(p.restaurant, { logo_url: bad });
      expect(buildReceipt(p).brand.logoUrl).toBeNull();
    }
  });

  it("KOT carries no branding", () => {
    expect(JSON.stringify(buildKot(base()))).not.toContain("brand");
  });

  it("paid in full: balance is zero, status Paid", () => {
    const p = base();
    Object.assign(p.order, { paid_amount: "19.80", payment_status: "paid" });
    const r = buildReceipt(p);
    expect(r.balanceDue).toBe("£0.00");
    expect(r.paymentStatusLabel).toBe("Paid");
  });

  it("uses the restaurant currency", () => {
    const p = base();
    p.restaurant.currency = "EUR";
    expect(buildReceipt(p).rows[0].value).toBe("€20.00");
  });
});

describe("buildKot", () => {
  it("has no prices, payments or customer details", () => {
    const p = base();
    Object.assign(p.order, { fulfilment_type: "delivery", delivery_address: "5 Oak Rd", table_session_id: null });
    const k = buildKot(p);
    const text = JSON.stringify(k);
    expect(text).not.toMatch(/£|20\.00|19\.80|Oak|Sam|0700/);
    expect(k.lines[0]).toEqual({ quantity: 2, name: "Margherita", options: ["12 inch", "Extra cheese"], notes: "well done" });
    expect(k.notes).toBe("Allergy: nuts");
  });

  it("shows order kind and table", () => {
    const k = buildKot(base());
    expect(k).toMatchObject({ orderNumber: "A-1042", kindLabel: "Dine-in", table: "7" });
  });
});

describe("helpers", () => {
  it("orderKind", () => {
    expect(orderKind({ fulfilment_type: "delivery", source: "phone" })).toBe("delivery");
    expect(orderKind({ fulfilment_type: "pickup", source: "walk_in", table_session_id: "s" })).toBe("dine_in");
    expect(orderKind({ fulfilment_type: "pickup", source: "walk_in" })).toBe("takeaway");
    expect(orderKind({ fulfilment_type: "pickup", source: "phone" })).toBe("pickup");
  });

  it("optionNames accepts objects, strings and junk", () => {
    expect(optionNames([{ name: "A" }, "B", null, { name: " " }, 3])).toEqual(["A", "B"]);
    expect(optionNames(null)).toEqual([]);
  });
});

describe("online (website) order number on paper", () => {
  it("is carried on the bill and the KOT when the order came from the website", () => {
    const input = base();
    input.order.online_order_number = "W-0042";
    expect(buildReceipt(input).onlineNumber).toBe("W-0042");
    expect(buildKot(input).onlineNumber).toBe("W-0042");
  });

  it("is null for orders that are not website orders", () => {
    const input = base();
    expect(buildReceipt(input).onlineNumber).toBeNull();
    expect(buildKot(input).onlineNumber).toBeNull();
    input.order.online_order_number = "  ";
    expect(buildReceipt(input).onlineNumber).toBeNull();
  });

  it("the print pages render it as one line each", async () => {
    const fs = await import("node:fs");
    const kot = fs.readFileSync("app/dashboard/print/kot/[orderId]/page.tsx", "utf8");
    const bill = fs.readFileSync("app/dashboard/print/receipt-paper.tsx", "utf8");
    expect(kot).toContain("Online: {k.onlineNumber}");
    expect(bill).toContain("{r.onlineNumber}");
  });
});
