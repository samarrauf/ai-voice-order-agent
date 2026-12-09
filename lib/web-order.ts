import { computeBill, pence, pounds, type BillSettingsRow, type OrderKind } from "@/lib/order-pricing";
import { normalizePkPhone } from "@/lib/whatsapp-link";

// D4: the pure rules of the website cart and checkout (no React, no network, no node-only imports, so the
// browser and the tests share them). The server (D1) re-prices everything; the numbers here are only what the
// customer sees before sending. The browser sends ids, sizes, extras and quantities, never prices.

export const MAX_ITEMS = 40;
export const MAX_QTY = 20;
export const MAX_ITEM_NOTE = 200;
export const MAX_NOTE = 300;

export type OrderType = "dine_in" | "pickup" | "delivery";
export const ORDER_TYPE_LABEL: Record<OrderType, string> = { dine_in: "Dine-in", delivery: "Delivery", pickup: "Pickup" };
const TYPE_ORDER: OrderType[] = ["dine_in", "delivery", "pickup"];

// ---------------------------------------------------------------------
// What /api/public/order-options returns (only the parts the checkout reads)
// ---------------------------------------------------------------------

export type OrderOptions =
  | { success: true; enabled: false }
  | {
      success: true;
      enabled: true;
      restaurant: { name: string; currency: string | null };
      open_now: boolean;
      order_types: string[];
      min_order: number;
      tables: { id: string; number: string; seats: number }[];
      delivery: { mode: "postcode" | "area_list" | "none"; fee: number | null; areas: { label: string; fee: number | null }[] } | null;
      bill?: BillSettingsRow;
    };

export type EnabledOptions = Extract<OrderOptions, { enabled: true }>;

/** The order types the customer may pick, in a fixed order. Delivery needs a delivery mode other than 'none'. */
export function availableTypes(o: EnabledOptions): OrderType[] {
  return TYPE_ORDER.filter((t) => o.order_types.includes(t) && (t !== "delivery" || (o.delivery !== null && o.delivery.mode !== "none")));
}

/** null = the customer may order now; otherwise the plain reason shown on the disabled buttons. */
export function orderingBlock(o: OrderOptions | null): string | null {
  if (!o) return null;
  if (!o.enabled) return "Online ordering is not available right now.";
  if (!o.open_now) return "The restaurant is closed or not taking orders right now. Please try again later.";
  if (availableTypes(o).length === 0) return "Online ordering is not available right now.";
  return null;
}

// ---------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------

export type CartOption = { name: string; label: string; pence: number };

export type CartLine = {
  key: string;
  menuItemId: string;
  name: string;
  size: string | null;
  options: CartOption[];
  /** One unit, size and extras included, in minor units (paisa). Display only: the server prices the order. */
  unitPence: number;
  qty: number;
  note: string;
  /** Set when the server or the menu says this item can no longer be ordered. */
  unavailable?: boolean;
};

export type CartInput = Omit<CartLine, "key" | "note" | "unavailable"> & { note?: string };

export const lineKey = (i: { menuItemId: string; size: string | null; options: CartOption[]; note?: string }) =>
  [i.menuItemId, i.size ?? "", [...i.options.map((o) => o.name)].sort().join("+"), (i.note ?? "").trim()].join("|");

const clampQty = (n: number) => Math.max(1, Math.min(MAX_QTY, Math.floor(n)));

/** Adds a line; the same item + size + extras (+ note) is merged into one line. The cart never exceeds MAX_ITEMS lines or MAX_QTY of a line. */
export function addLine(lines: CartLine[], input: CartInput): CartLine[] {
  const note = (input.note ?? "").trim().slice(0, MAX_ITEM_NOTE);
  const key = lineKey({ ...input, note });
  const at = lines.findIndex((l) => l.key === key);
  if (at >= 0) return lines.map((l, i) => (i === at ? { ...l, qty: clampQty(l.qty + input.qty) } : l));
  if (lines.length >= MAX_ITEMS) return lines;
  return [...lines, { key, menuItemId: input.menuItemId, name: input.name, size: input.size, options: input.options, unitPence: input.unitPence, qty: clampQty(input.qty), note }];
}

/** qty 0 (or less) removes the line. */
export const setQty = (lines: CartLine[], key: string, qty: number): CartLine[] =>
  qty < 1 ? removeLine(lines, key) : lines.map((l) => (l.key === key ? { ...l, qty: clampQty(qty) } : l));

export const removeLine = (lines: CartLine[], key: string): CartLine[] => lines.filter((l) => l.key !== key);

/** The note is kept in the line; the key stays the same so +/- keeps working. */
export const setNote = (lines: CartLine[], key: string, note: string): CartLine[] =>
  lines.map((l) => (l.key === key ? { ...l, note: note.slice(0, MAX_ITEM_NOTE) } : l));

export const lineTotalPence = (l: CartLine) => l.unitPence * l.qty;
export const subtotalPence = (lines: CartLine[]) => lines.reduce((s, l) => s + lineTotalPence(l), 0);
export const itemCount = (lines: CartLine[]) => lines.reduce((s, l) => s + l.qty, 0);
export const hasUnavailable = (lines: CartLine[]) => lines.some((l) => l.unavailable);

/** Marks lines whose item is no longer on the (available-only) website menu. Lines that are back are cleared. */
export function markMissing(lines: CartLine[], liveItemIds: Set<string>): CartLine[] {
  return lines.map((l) => (liveItemIds.has(l.menuItemId) ? (l.unavailable ? { ...l, unavailable: false } : l) : { ...l, unavailable: true }));
}

/** The `items` of the D1 request body. */
export const toRequestItems = (lines: CartLine[]) =>
  lines.map((l) => ({
    menu_item_id: l.menuItemId,
    size_name: l.size,
    quantity: l.qty,
    options: l.options.map((o) => o.name),
    notes: l.note.trim() || null,
  }));

// ---------------------------------------------------------------------
// Saving the cart in the browser (one cart per restaurant). Never throws: if storage fails, the cart simply lives in memory.
// ---------------------------------------------------------------------

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const cartStorageKey = (slug: string) => `web-cart:v1:${slug}`;

const isLine = (v: unknown): v is CartLine => {
  if (!v || typeof v !== "object") return false;
  const l = v as Record<string, unknown>;
  return (
    typeof l.key === "string" &&
    typeof l.menuItemId === "string" &&
    typeof l.name === "string" &&
    (l.size === null || typeof l.size === "string") &&
    Array.isArray(l.options) &&
    l.options.every((o) => !!o && typeof (o as CartOption).name === "string" && typeof (o as CartOption).label === "string" && Number.isInteger((o as CartOption).pence)) &&
    Number.isInteger(l.unitPence) &&
    (l.unitPence as number) >= 0 &&
    Number.isInteger(l.qty) &&
    (l.qty as number) >= 1 &&
    (l.qty as number) <= MAX_QTY &&
    typeof l.note === "string"
  );
};

export function loadCart(storage: StorageLike | null, slug: string): CartLine[] {
  try {
    const raw = storage?.getItem(cartStorageKey(slug));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isLine).slice(0, MAX_ITEMS) : [];
  } catch {
    return [];
  }
}

export function saveCart(storage: StorageLike | null, slug: string, lines: CartLine[]): boolean {
  try {
    if (!storage) return false;
    if (lines.length === 0) storage.removeItem(cartStorageKey(slug));
    else storage.setItem(cartStorageKey(slug), JSON.stringify(lines));
    return true;
  } catch {
    return false;
  }
}

/** window.localStorage, or null when the browser blocks it (private mode, disabled storage). */
export function browserStorage(): StorageLike | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const probe = "web-cart:probe";
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------
// The checkout form
// ---------------------------------------------------------------------

export type CheckoutForm = {
  name: string;
  phone: string;
  /** A table id (dine-in). */
  table: string;
  address: string;
  area: string;
  postcode: string;
  note: string;
};
export const emptyForm: CheckoutForm = { name: "", phone: "", table: "", address: "", area: "", postcode: "", note: "" };

export type FormErrors = Partial<Record<keyof CheckoutForm, string>>;

/** At least 2 letters (any alphabet) in the name, the same rule as the server. */
export const hasTwoLetters = (name: string) => (name.match(/\p{L}/gu)?.length ?? 0) >= 2;

export const PHONE_ERROR = "Please enter a Pakistani mobile number, like 0300 1234567 or +92 300 1234567.";

/** Which fields each order type needs. Pickup needs only name and phone (the note is optional). */
export function validateForm(type: OrderType, f: CheckoutForm, delivery: EnabledOptions["delivery"] = null): FormErrors {
  const e: FormErrors = {};
  if (!hasTwoLetters(f.name.trim()) || f.name.trim().length > 80) e.name = "Please enter your name (at least 2 letters).";
  if (!normalizePkPhone(f.phone)) e.phone = PHONE_ERROR;
  if (f.note.length > MAX_NOTE) e.note = `Please keep the note under ${MAX_NOTE} characters.`;
  if (type === "dine_in" && !f.table) e.table = "Please choose your table.";
  if (type === "delivery") {
    if (!f.address.trim()) e.address = "Please enter your delivery address.";
    else if (f.address.trim().length > 200) e.address = "Please keep the address under 200 characters.";
    if (delivery?.mode === "area_list" && !f.area) e.area = "Please choose your area.";
    if (delivery?.mode === "postcode" && !f.postcode.trim()) e.postcode = "Please enter your postcode.";
  }
  return e;
}

export const hasErrors = (e: FormErrors) => Object.keys(e).length > 0;

// ---------------------------------------------------------------------
// The summary (an estimate; the server's total is the one that counts)
// ---------------------------------------------------------------------

export const kindFor = (t: OrderType): OrderKind => (t === "dine_in" ? "dine_in" : t === "pickup" ? "takeaway" : "delivery");

/** The delivery fee shown for the chosen area (or the restaurant's fee); null when it is not known yet. */
export function deliveryFeeFor(d: EnabledOptions["delivery"], area: string): number | null {
  if (!d) return null;
  if (d.mode === "area_list") return d.areas.find((a) => a.label === area)?.fee ?? null;
  return d.fee;
}

export type Summary = {
  subtotalPence: number;
  serviceChargePence: number;
  deliveryPence: number;
  taxPence: number;
  roundingPence: number;
  totalPence: number;
};

/** The same computeBill the server uses (service charge only on dine-in, delivery fee only on delivery). Null if it cannot be worked out. */
export function estimateSummary(lines: CartLine[], type: OrderType, o: EnabledOptions, area: string): Summary | null {
  if (!o.bill) return null;
  const fee = type === "delivery" ? deliveryFeeFor(o.delivery, area) : null;
  const settings: BillSettingsRow = { ...o.bill, delivery_fee: fee ?? 0 };
  const r = computeBill(subtotalPence(lines), kindFor(type), settings, null);
  if (!r.ok) return null;
  const b = r.bill;
  return {
    subtotalPence: b.subtotalPence,
    serviceChargePence: b.serviceChargePence,
    deliveryPence: b.deliveryPence,
    taxPence: b.taxPence,
    roundingPence: b.roundingPence,
    totalPence: b.totalPence,
  };
}

/** The minimum order check, in minor units. null = fine. */
export const belowMinimum = (lines: CartLine[], minOrder: number): boolean => minOrder > 0 && subtotalPence(lines) < pence(minOrder);

export const paymentText = (t: OrderType) => (t === "delivery" ? "cash on delivery" : "cash at the restaurant");

// ---------------------------------------------------------------------
// The messages after a successful order (the exact English text the owner asked for)
// ---------------------------------------------------------------------

export type Confirmation = { title: string; message: string; note: string | null };

export function confirmationFor(type: OrderType, orderNumber: string, phone: string): Confirmation {
  const num = `#${orderNumber}`;
  if (type === "dine_in") {
    return { title: "Order placed", message: `Your order has been placed. Order number: ${num}. It is now in our system and will be ready soon.`, note: null };
  }
  const tail = type === "delivery" ? "It will be prepared soon and delivered to you." : "It will be prepared soon and ready for pickup.";
  return {
    title: "Order placed",
    message: `Thank you! Your order has been placed. Order number: ${num}. ${tail}`,
    note: `We may call you on ${phone} to confirm.`,
  };
}

// ---------------------------------------------------------------------
// Failures: what the server (or the network) said, in plain words
// ---------------------------------------------------------------------

export type FailureKind = "closed" | "unavailable" | "rate" | "network" | "invalid" | "other";
export type Failure = {
  kind: FailureKind;
  message: string;
  /** The same idempotency key may be sent again (nothing was confirmed). */
  retry: boolean;
  /** Cart lines this failure points at. */
  itemId?: string;
  itemName?: string;
  optionName?: string;
};

const bad = (s: string) => s.replace(/\s+/g, " ").trim();

/** Reads the server's error text for the cart line it names (D1 / priceLines wording). */
export function parseItemProblem(error: string): { itemId?: string; itemName?: string; optionName?: string } | null {
  let m = /^item unavailable: (.+)$/.exec(error);
  if (m) return { itemName: bad(m[1]) };
  m = /^option unavailable: (.+)$/.exec(error);
  if (m) return { optionName: bad(m[1]) };
  m = /^menu_item_id ([0-9a-f-]{36}) not found/i.exec(error);
  if (m) return { itemId: m[1].toLowerCase() };
  m = /^size ".*" not found for (.+)$/.exec(error);
  if (m) return { itemName: bad(m[1]) };
  m = /^option "(.*)" not valid for (.+)$/.exec(error);
  if (m) return { optionName: bad(m[1]), itemName: bad(m[2]) };
  m = /^too many options in group .+ for (.+)$/.exec(error);
  if (m) return { itemName: bad(m[1]) };
  return null;
}

/** Turns one failed attempt into a customer message. `status` 0 = the request never got an answer (network). */
export function describeFailure(status: number, error: string | null): Failure {
  if (status === 0) {
    return { kind: "network", retry: true, message: "We could not reach the restaurant. Please check your internet and try again. Your order has not been lost." };
  }
  const text = error ?? "";
  if (status === 429) {
    return { kind: "rate", retry: false, message: "You have sent several orders in a short time. Please wait a few minutes and try again." };
  }
  if (status === 403 || status === 409) {
    const closed = /closed|not taking orders/.test(text);
    return {
      kind: "closed",
      retry: false,
      message: closed ? "The restaurant is closed or not taking orders right now. Please try again later." : "Online ordering is not available right now.",
    };
  }
  if (status === 400) {
    const p = parseItemProblem(text);
    if (p) {
      const what = p.itemName ?? p.optionName ?? "One of your items";
      return { kind: "unavailable", retry: false, message: `${what} is no longer available. Please remove it from your cart (marked below) and try again.`, ...p };
    }
    if (/minimum order/.test(text)) return { kind: "invalid", retry: false, message: "Your order is below the restaurant's minimum order amount." };
    if (/table/.test(text)) return { kind: "invalid", retry: false, message: "That table is not available. Please choose another table." };
    if (/postcode|area|deliver/.test(text)) return { kind: "invalid", retry: false, message: "Sorry, we do not deliver to that area or postcode." };
    if (/customer_phone/.test(text)) return { kind: "invalid", retry: false, message: PHONE_ERROR };
    return { kind: "invalid", retry: false, message: "We could not accept this order. Please check your details and try again." };
  }
  // 5xx: the server may or may not have saved it, so the same key is sent again (it can never create a second order).
  return { kind: "other", retry: true, message: "Something went wrong on our side. Please try again in a moment." };
}

/** Marks the cart lines a failure points at. */
export function flagLines(lines: CartLine[], f: Failure): CartLine[] {
  if (f.kind !== "unavailable") return lines;
  const name = f.itemName?.toLowerCase();
  const opt = f.optionName?.toLowerCase();
  return lines.map((l) =>
    (f.itemId && l.menuItemId.toLowerCase() === f.itemId) ||
    (name && l.name.toLowerCase() === name) ||
    (!name && opt && l.options.some((o) => o.name.toLowerCase() === opt))
      ? { ...l, unavailable: true }
      : l,
  );
}

// ---------------------------------------------------------------------
// Sending the order: one idempotency key per attempt-set, a lock against double taps
// ---------------------------------------------------------------------

export const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;

export function newIdempotencyKey(): string {
  try {
    const c = globalThis.crypto;
    if (c?.randomUUID) return `w-${c.randomUUID()}`;
    if (c?.getRandomValues) {
      const b = c.getRandomValues(new Uint8Array(16));
      return `w-${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
    }
  } catch {
    /* fall through */
  }
  return `w-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export type OrderRequest = {
  slug: string;
  type: OrderType;
  lines: CartLine[];
  form: CheckoutForm;
  honeypot: string;
};

/** What the order says, without the key: when it changes, the next send gets a new key. */
export const fingerprint = (r: OrderRequest) => JSON.stringify([r.type, toRequestItems(r.lines), r.form.name.trim(), r.form.phone.trim(), r.form.table, r.form.address.trim(), r.form.area, r.form.postcode.trim(), r.form.note.trim()]);

export function buildBody(r: OrderRequest, key: string) {
  const f = r.form;
  return {
    slug: r.slug,
    order_type: r.type,
    items: toRequestItems(r.lines),
    customer_name: f.name.trim(),
    customer_phone: f.phone.trim(),
    table: r.type === "dine_in" ? f.table : null,
    delivery_address: r.type === "delivery" ? f.address.trim() : null,
    delivery_area: r.type === "delivery" && f.area ? f.area : null,
    delivery_postcode: r.type === "delivery" && f.postcode.trim() ? f.postcode.trim() : null,
    notes: f.note.trim() || null,
    idempotency_key: key,
    // The hidden field: a person leaves it empty, a bot fills it.
    website: r.honeypot,
  };
}

export type SendResult = { ok: true; orderNumber: string; duplicate: boolean } | ({ ok: false } & Failure);

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json: () => Promise<unknown> }>;

/**
 * One submitter per checkout. send() is ignored while a send is running (double tap = one request), and the same
 * idempotency key is reused for every retry of the same order, so even a lost answer cannot create two orders.
 */
export function createSubmitter(fetcher: FetchLike, makeKey: () => string = newIdempotencyKey) {
  let busy = false;
  let current: { key: string; fp: string } | null = null;
  return {
    get busy() {
      return busy;
    },
    get key() {
      return current?.key ?? null;
    },
    /** Returns null when a send is already running. */
    async send(req: OrderRequest): Promise<SendResult | null> {
      if (busy) return null;
      busy = true;
      try {
        const fp = fingerprint(req);
        if (!current || current.fp !== fp) current = { key: makeKey(), fp };
        let res: Awaited<ReturnType<FetchLike>>;
        try {
          res = await fetcher("/api/public/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildBody(req, current.key)) });
        } catch {
          return { ok: false, ...describeFailure(0, null) };
        }
        type Reply = { success?: boolean; order_number?: string; duplicate?: boolean; error?: string };
        let data = null as Reply | null;
        try {
          data = (await res.json()) as Reply;
        } catch {
          data = null;
        }
        if (res.status >= 200 && res.status < 300 && data?.success && typeof data.order_number === "string") {
          current = null;
          return { ok: true, orderNumber: data.order_number, duplicate: data.duplicate === true };
        }
        // 2xx without an order number (a bot-trap answer or an unreadable body) is not a confirmed order.
        if (res.status >= 200 && res.status < 300) return { ok: false, ...describeFailure(500, null) };
        return { ok: false, ...describeFailure(res.status, data?.error ?? null) };
      } finally {
        busy = false;
      }
    },
  };
}

// ---------------------------------------------------------------------
// The item dialog: size and extras -> a cart line
// ---------------------------------------------------------------------

export type ItemChoice = {
  id: string;
  name: string;
  /** The one price when the item has no sizes (whole currency units). */
  basePrice: number;
  /** Sizes with their price in whole currency units; empty = one price. */
  sizes: { label: string | null; amount: number }[];
  /** Paid extras: option name as the server knows it + the label shown + its price per size (or one price). */
  extras: { name: string; label: string; amount: number; size: string | null }[];
};

/** Extras that apply to a size: an extra priced per size ("Extra topping - M") only shows for that size. */
export function extrasForSize(item: ItemChoice, size: string | null) {
  const known = new Set(item.sizes.map((s) => (s.label ?? "").toLowerCase()));
  // If the extra's size label matches none of this item's sizes, it cannot be tied to a size, so it is offered for all.
  return item.extras.filter((x) => x.size === null || x.size.toLowerCase() === (size ?? "").toLowerCase() || !known.has(x.size.toLowerCase()));
}

export function buildLineInput(item: ItemChoice, size: string | null, extraNames: string[], qty: number, note: string): CartInput | null {
  const sizeRow = item.sizes.length > 0 ? item.sizes.find((s) => s.label === size) : null;
  if (item.sizes.length > 0 && !sizeRow) return null;
  const base = sizeRow ? sizeRow.amount : item.basePrice;
  const chosen = extrasForSize(item, size).filter((x) => extraNames.includes(x.name));
  return {
    menuItemId: item.id,
    name: item.name,
    size: sizeRow?.label ?? null,
    options: chosen.map((x) => ({ name: x.name, label: x.label, pence: pence(x.amount) })),
    unitPence: pence(base) + chosen.reduce((s, x) => s + pence(x.amount), 0),
    qty,
    note,
  };
}

export { pence, pounds };

/** The website menu item (from D3) as the item dialog needs it. Extras come from the category's paid add-ons. */
export function choiceFor(
  item: { id: string; name: string; prices: { label?: string; amount: number }[] },
  extras: { label?: string; name: string; prices: { label?: string; amount: number }[] }[] = [],
): ItemChoice {
  const sized = item.prices.some((p) => p.label);
  const out: ItemChoice["extras"] = [];
  for (const e of extras) {
    if (e.label) {
      // A single paid add-on ("Sauce: Garlic mayo"): the option name is just its name.
      if (e.prices[0]) out.push({ name: e.name, label: `${e.label}: ${e.name}`, amount: e.prices[0].amount, size: null });
    } else {
      // An add-on priced per size ("Extra topping - M"): the option name is "<group> - <size>".
      for (const p of e.prices) {
        out.push(p.label ? { name: `${e.name} - ${p.label}`, label: `${e.name} (${p.label})`, amount: p.amount, size: p.label } : { name: e.name, label: e.name, amount: p.amount, size: null });
      }
    }
  }
  return {
    id: item.id,
    name: item.name,
    basePrice: item.prices[0]?.amount ?? 0,
    sizes: sized ? item.prices.map((p) => ({ label: p.label ?? null, amount: p.amount })) : [],
    extras: out,
  };
}

/** True when the item needs the little dialog (a size or extras to choose); otherwise "Add" puts it straight in the cart. */
export const needsDialog = (c: ItemChoice) => c.sizes.length > 1 || c.extras.length > 0;
