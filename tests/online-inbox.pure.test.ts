import { describe, expect, it } from "vitest";
import {
  LATE_MINUTES,
  REJECT_REASONS,
  agoText,
  inboxActionSchema,
  isLate,
  minutesSince,
  onlineSettingsWarnings,
  rejectLabel,
  telHref,
  titleWithCount,
  unavailableItems,
  whatsappHref,
  type OnlineSettings,
  type SnapshotItem,
} from "@/lib/online-inbox";
import { NAV_ITEMS, navFor } from "@/lib/nav";
import { can } from "@/lib/permissions";
import { parseSettings } from "@/lib/settings";

// D2: the pure rules of the online-orders inbox (no network).

const ID = "11111111-2222-4333-8444-555555555555";

describe("inbox actions", () => {
  it("accept: just the id; table / add-to / acknowledge are optional", () => {
    expect(inboxActionSchema.safeParse({ action: "accept", id: ID }).success).toBe(true);
    expect(inboxActionSchema.safeParse({ action: "accept", id: ID, table_id: ID, add_to_order_id: null, acknowledge_unavailable: true }).success).toBe(true);
    expect(inboxActionSchema.safeParse({ action: "accept", id: "nope" }).success).toBe(false);
    expect(inboxActionSchema.safeParse({ action: "accept" }).success).toBe(false);
  });

  it("reject: a reason from the list is required; 'other' needs a note", () => {
    expect(inboxActionSchema.safeParse({ action: "reject", id: ID }).success).toBe(false);
    expect(inboxActionSchema.safeParse({ action: "reject", id: ID, reason: "because" }).success).toBe(false);
    expect(inboxActionSchema.safeParse({ action: "reject", id: ID, reason: "other" }).success).toBe(false);
    expect(inboxActionSchema.safeParse({ action: "reject", id: ID, reason: "other", note: "  " }).success).toBe(false);
    expect(inboxActionSchema.safeParse({ action: "reject", id: ID, reason: "other", note: "x".repeat(201) }).success).toBe(false);
    const ok = inboxActionSchema.safeParse({ action: "reject", id: ID, reason: "other", note: " called, cancelled " });
    expect(ok.success && ok.data.action === "reject" && ok.data.note).toBe("called, cancelled");
    for (const r of REJECT_REASONS.filter((x) => x.key !== "other")) {
      expect(inboxActionSchema.safeParse({ action: "reject", id: ID, reason: r.key }).success).toBe(true);
    }
    expect(inboxActionSchema.safeParse({ action: "cancel", id: ID }).success).toBe(false);
  });

  it("the five reasons the owner asked for, with labels", () => {
    expect(REJECT_REASONS.map((r) => r.key)).toEqual(["item_unavailable", "restaurant_closed", "outside_area", "fake_order", "other"]);
    expect(rejectLabel("outside_area")).toBe("Delivery area se bahar");
    expect(rejectLabel(null)).toBe("");
  });
});

describe("time and title", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();

  it("late after 10 minutes", () => {
    expect(LATE_MINUTES).toBe(10);
    expect(isLate(ago(10), now)).toBe(false);
    expect(isLate(ago(11), now)).toBe(true);
    expect(minutesSince(new Date(now.getTime() + 60_000).toISOString(), now)).toBe(0);
  });

  it("ago text", () => {
    expect(agoText(ago(0), now)).toBe("just now");
    expect(agoText(ago(7), now)).toBe("7 min ago");
    expect(agoText(ago(75), now)).toBe("1 h 15 min ago");
  });

  it("tab title gets the count in front, once", () => {
    expect(titleWithCount("Online Orders", 2)).toBe("(2) Online Orders");
    expect(titleWithCount("(2) Online Orders", 3)).toBe("(3) Online Orders");
    expect(titleWithCount("(3) Online Orders", 0)).toBe("Online Orders");
    expect(titleWithCount("Orders", 0)).toBe("Orders");
  });

  it("call and WhatsApp links", () => {
    expect(telHref("+92 300-1234567")).toBe("tel:+923001234567");
    expect(whatsappHref("+923001234567", "Olive", "W-0042")).toMatch(/^https:\/\/wa\.me\/923001234567\?text=.*W-0042/);
  });
});

describe("unavailable items", () => {
  const item = (id: string, name: string): SnapshotItem => ({
    menu_item_id: id, item_name: name, size_name: null, options: [], quantity: 1, unit_price: 1, line_total: 1, notes: null,
  });
  it("off, archived or missing items are named once", () => {
    const items = [item("a", "Karahi"), item("b", "Naan"), item("b", "Naan"), item("c", "Tea"), item("d", "Gone")];
    const menu = [
      { id: "a", is_available: true, archived_at: null },
      { id: "b", is_available: false, archived_at: null },
      { id: "c", is_available: true, archived_at: "2026-12-01T00:00:00Z" },
    ];
    expect(unavailableItems(items, menu)).toEqual(["Naan", "Tea", "Gone"]);
    expect(unavailableItems([item("a", "Karahi")], menu)).toEqual([]);
  });
});

describe("online settings warnings", () => {
  const on: OnlineSettings = { online_ordering_enabled: true, online_dine_in_enabled: true, online_pickup_enabled: true, online_delivery_enabled: true, online_min_order: 0 };
  const hours = { mon: [{ open: "12:00", close: "23:00" }] };
  const ctx = { openingHours: hours, deliveryMode: "area_list", activeAreas: 2, deliveryFee: 150 };

  it("nothing to warn when everything is set, or when the master switch is off", () => {
    expect(onlineSettingsWarnings(on, ctx)).toEqual([]);
    expect(onlineSettingsWarnings({ ...on, online_ordering_enabled: false }, { ...ctx, openingHours: null, activeAreas: 0 })).toEqual([]);
  });

  it("no opening hours", () => {
    expect(onlineSettingsWarnings(on, { ...ctx, openingHours: null })[0]).toMatch(/Opening hours/);
    expect(onlineSettingsWarnings(on, { ...ctx, openingHours: { mon: [] } })[0]).toMatch(/Opening hours/);
  });

  it("delivery on without areas, without a fee, or delivery mode none", () => {
    expect(onlineSettingsWarnings(on, { ...ctx, activeAreas: 0 }).join(" ")).toMatch(/delivery area/);
    expect(onlineSettingsWarnings(on, { ...ctx, deliveryMode: "postcode", deliveryFee: null }).join(" ")).toMatch(/fee/);
    expect(onlineSettingsWarnings(on, { ...ctx, deliveryMode: "none" }).join(" ")).toMatch(/Delivery band/);
    expect(onlineSettingsWarnings({ ...on, online_delivery_enabled: false }, { ...ctx, activeAreas: 0 })).toEqual([]);
  });

  it("all three types off", () => {
    const off = { ...on, online_dine_in_enabled: false, online_pickup_enabled: false, online_delivery_enabled: false };
    expect(onlineSettingsWarnings(off, ctx).join(" ")).toMatch(/teeno band/);
  });
});

describe("settings section 'online'", () => {
  const values = { online_ordering_enabled: true, online_dine_in_enabled: false, online_pickup_enabled: true, online_delivery_enabled: false, online_min_order: 1500 };
  it("accepts the five fields; the min order cap follows the currency", () => {
    expect(parseSettings({ section: "online", values }, "PKR").ok).toBe(true);
    expect(parseSettings({ section: "online", values }, "GBP").ok).toBe(false); // 1500 > the GBP cap
    expect(parseSettings({ section: "online", values: { ...values, online_min_order: 10 } }, "GBP").ok).toBe(true);
  });
  it("refuses unknown fields, missing fields and wrong types", () => {
    expect(parseSettings({ section: "online", values: { ...values, is_accepting_orders: true } }, "PKR").ok).toBe(false);
    const { online_min_order: _drop, ...missing } = values;
    void _drop;
    expect(parseSettings({ section: "online", values: missing }, "PKR").ok).toBe(false);
    expect(parseSettings({ section: "online", values: { ...values, online_ordering_enabled: "true" } }, "PKR").ok).toBe(false);
    expect(parseSettings({ section: "online", values: { ...values, online_min_order: -1 } }, "PKR").ok).toBe(false);
  });
});

describe("nav and permission", () => {
  it("every role sees Online Orders, through the permissions map", () => {
    const item = NAV_ITEMS.find((i) => i.id === "online");
    expect(item).toMatchObject({ href: "/dashboard/online-orders", capability: "handle_online_orders", label: "Online Orders" });
    for (const role of ["owner", "manager", "staff"] as const) {
      expect(can(role, "handle_online_orders")).toBe(true);
      expect(navFor(role).map((i) => i.id)).toContain("online");
    }
    expect(navFor(null).map((i) => i.id)).not.toContain("online");
  });
});
