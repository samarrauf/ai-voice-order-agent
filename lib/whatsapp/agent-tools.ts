import "server-only";
import type { ZodType } from "zod";
import { checkOrderable, submitOnlineOrder, type AgentRestaurant } from "@/lib/online-order-server";
import { onlineOrderSchema } from "@/lib/online-order";
import { createEventEnquiry } from "@/lib/event-enquiry-server";
import { checkOpen } from "@/lib/opening-hours";
import { markHandoff, type HandoffStore } from "./handoff";
import { supabaseStore } from "./store";
import { supabaseAgentStore, type AgentStore } from "./agent-store";
import {
  AGENT_OFF_MESSAGE,
  EVENT_HANDOFF_GUESTS,
  MAX_ORDER_TOTAL_PENCE,
  MAX_QTY_PER_ITEM,
  MAX_TOTAL_ITEMS,
  MENU_ITEM_LIMIT,
  ORDER_REQUESTS_PER_HOUR,
  SYSTEM_ERROR_MESSAGE,
  TOOL_CALLS_PER_MINUTE,
  TOO_MANY_CALLS_MESSAGE,
  agentMenuItems,
  canonicalPhone,
  categoryMatches,
  closedMessage,
  createOrderSchema,
  createRateLimiter,
  eventEnquirySchema,
  getMenuSchema,
  handoffSchema,
  hoursText,
  idempotencyKey,
  itemProblemMessage,
  last4,
  moneyText,
  noArgsSchema,
  orderStatusSchema,
  refusalMessage,
  result,
  searchMenuItems,
  type CanonicalPhone,
  type ToolContext,
  type ToolResult,
} from "./agent-rules";

// W2: the tools Leo (W3) may call. No AI in this file. Rules that hold for EVERY tool:
//   * restaurant and customer phone come from `ctx` (the webhook), never from the arguments: extra arguments are dropped;
//   * the restaurant's whatsapp_agent_enabled switch must be ON, or nothing runs;
//   * 30 tool calls per minute per phone; every call leaves one short log line (tool, restaurant, last 4 digits, result);
//   * a failure never throws: it comes back as { ok: false, message } in Roman Urdu, and a system problem also asks for a person.
// The tools only READ, make an order REQUEST (online_orders, pending, same inbox as website orders: staff Accept makes
// the real order), save an event enquiry, or ask for a person. None of them cancels, changes, refunds, discounts or takes payment.

export const TOOL_NAMES = [
  "get_menu",
  "get_info",
  "get_customer_history",
  "create_order_request",
  "create_event_enquiry",
  "get_order_status",
  "request_handoff",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolDeps = {
  store: AgentStore;
  handoff: HandoffStore;
  callLimiter: ReturnType<typeof createRateLimiter>;
  now: () => Date;
  log: (line: Record<string, unknown>) => void;
};

const sharedCallLimiter = createRateLimiter(TOOL_CALLS_PER_MINUTE, 60_000);

export const defaultDeps = (): ToolDeps => ({
  store: supabaseAgentStore,
  handoff: supabaseStore,
  callLimiter: sharedCallLimiter,
  now: () => new Date(),
  // No phone, address, name or price ever goes in this line.
  log: (line) => console.info(`[wa-tool] ${JSON.stringify(line)}`),
});

/** Per tool: the argument schema and what it does. `r` is the restaurant row, loaded once per call. */
type Handler = (a: { args: never; ctx: ToolContext; phone: CanonicalPhone; r: AgentRestaurant; deps: ToolDeps }) => Promise<ToolResult>;

const dayOf = (iso: string, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));

const ORDER_STATUS_TEXT: Record<string, string> = {
  pending_approval: "Staff ke jawab ka intezar hai (abhi confirm nahi hua).",
  accepted: "Staff ne qubool kar liya hai.",
  rejected: "Staff ne yeh order qubool nahi kiya.",
  expired: "Kisi ne jawab nahi diya aur request khatam ho gayi.",
};
const KITCHEN_TEXT: Record<string, string> = {
  new: "kitchen mein bheja ja raha hai",
  accepted: "kitchen mein bheja ja raha hai",
  preparing: "tayyar ho raha hai",
  ready: "tayyar hai",
  completed: "mukammal ho gaya",
  cancelled: "cancel ho gaya",
};

const getMenu: Handler = async ({ args, r, deps }) => {
  const { query, category } = args as { query?: string | null; category?: string | null };
  const menu = await deps.store.menu(r.id);
  const items = agentMenuItems(menu.categories, menu.options, r.currency);
  if (query?.trim()) {
    const hits = searchMenuItems(items, query).filter((i) => !category?.trim() || categoryMatches(i.category, category));
    if (!hits.length) return result(true, "no_match", `"${query}" naam ka koi available item nahi mila. Category se dekh sakte hain.`, { items: [] });
    return result(true, "ok", `${Math.min(hits.length, MENU_ITEM_LIMIT)} items mile.`, { items: hits.slice(0, MENU_ITEM_LIMIT), more: Math.max(0, hits.length - MENU_ITEM_LIMIT) });
  }
  if (category?.trim()) {
    const hits = items.filter((i) => categoryMatches(i.category, category));
    if (!hits.length) return result(true, "no_match", `"${category}" category nahi mili.`, { categories: [...new Set(items.map((i) => i.category))] });
    return result(true, "ok", `${hits.length} items.`, { items: hits.slice(0, MENU_ITEM_LIMIT * 2), more: Math.max(0, hits.length - MENU_ITEM_LIMIT * 2) });
  }
  // No filter: only the category names and counts, so Leo's context stays small.
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.category, (counts.get(i.category) ?? 0) + 1);
  return result(true, "ok", "Categories ye hain; kisi category ya item ke naam se items dekhein.", {
    categories: [...counts].map(([name, count]) => ({ name, items: count })),
  });
};

const getInfo: Handler = async ({ r, deps }) => {
  const areas = r.online_delivery_enabled ? await deps.store.deliveryAreas(r.id) : [];
  const hours = hoursText(r.opening_hours);
  const open = r.is_accepting_orders && checkOpen(r.opening_hours, r.timezone, deps.now()).open;
  const blocked = checkOrderable(r, null, deps.now());
  const anyType = r.online_pickup_enabled || r.online_delivery_enabled;
  const canOrder = !blocked && anyType;
  const fee = Number(r.delivery_fee ?? 0);
  const minOrder = Number(r.online_min_order ?? 0);
  const reasonCode = blocked?.code ?? (anyType ? null : "ordering_off");
  const address = [r.address_line, r.city].filter(Boolean).join(", ") || null;
  return result(true, "ok", canOrder ? "Abhi order le sakte hain." : (refusalMessage(reasonCode ?? undefined, { hours, currency: r.currency }) ?? "Abhi order nahi le sakte."), {
    name: r.name,
    address,
    hours,
    open_now: open,
    can_order_now: canOrder,
    pickup: r.online_pickup_enabled,
    delivery: {
      available: r.online_delivery_enabled,
      fee: fee > 0 ? moneyText(fee, r.currency) : "free",
      areas: areas.map((a) => a.label),
    },
    payment: "Sirf cash (pickup par ya delivery par)",
    min_order: minOrder > 0 ? moneyText(minOrder, r.currency) : null,
  });
};

const getCustomerHistory: Handler = async ({ phone, r, deps }) => {
  const { orders, lastAddress } = await deps.store.history(r.id, phone.key, 3);
  if (!orders.length) return result(true, "new_customer", "Koi purana order nahi (naya customer).", { is_new_customer: true, orders: [], last_delivery_address: lastAddress });
  return result(true, "ok", `Pichle ${orders.length} order mile.`, {
    is_new_customer: false,
    orders: orders.map((o) => ({
      order_number: o.order_number,
      date: dayOf(o.created_at, r.timezone),
      type: o.order_type,
      status: o.status,
      total: moneyText(o.total, r.currency),
      items: o.items.map((i) => `${i.quantity}x ${i.name}${i.size ? ` (${i.size})` : ""}`),
    })),
    last_delivery_address: lastAddress,
  });
};

const createOrderRequest: Handler = async ({ args, ctx, phone, r, deps }) => {
  const a = args as ReturnType<typeof createOrderSchema.parse>;
  const hours = hoursText(r.opening_hours);
  const refusal = (code?: string) => refusalMessage(code, { hours, currency: r.currency, minOrder: Number(r.online_min_order ?? 0) });

  // Quantity limits: per item (all its lines together) and for the whole order.
  const perItem = new Map<string, number>();
  let totalQty = 0;
  for (const l of a.items) {
    perItem.set(l.menu_item_id, (perItem.get(l.menu_item_id) ?? 0) + l.quantity);
    totalQty += l.quantity;
  }
  if ([...perItem.values()].some((q) => q > MAX_QTY_PER_ITEM)) return result(false, "qty_limit", `Ek item ke ${MAX_QTY_PER_ITEM} se zyada nahi ho sakte.`);
  if (totalQty > MAX_TOTAL_ITEMS) return result(false, "qty_limit", `Ek order mein kul ${MAX_TOTAL_ITEMS} items se zyada nahi ho sakte.`);

  const name = (a.customer_name ?? ctx.customerName ?? "").trim();
  if (name.length < 2) return result(false, "needs_name", "Order ke liye customer ka naam chahiye, naam poochh lein.");
  if (a.order_type === "delivery" && !a.delivery_address?.trim()) return result(false, "needs_address", "Delivery ke liye poora address chahiye.");
  if (!ctx.waMessageId) throw new Error("missing wa_message_id");
  if (!phone.e164) return result(false, "invalid_phone", refusal("invalid_phone")!);

  // Cheap switch/hours check first, so a closed restaurant is answered without any further query.
  const blocked = checkOrderable(r, a.order_type, deps.now());
  if (blocked) return result(false, blocked.code ?? "blocked", refusal(blocked.code) ?? closedMessage(hours));

  // Order requests per hour (counted from the database, so it holds across server instances).
  const since = new Date(deps.now().getTime() - 3_600_000).toISOString();
  if ((await deps.store.recentOrderRequests(r.id, phone.e164, since)) >= ORDER_REQUESTS_PER_HOUR) {
    return result(false, "order_rate_limited", "Aap ne ek ghante mein bohat order requests bhej di hain, thori der baad ya staff se baat karein.");
  }

  const parsed = onlineOrderSchema.safeParse({
    items: a.items.map((l) => ({ menu_item_id: l.menu_item_id, size_name: l.size_name, quantity: l.quantity, options: l.options, notes: l.notes })),
    order_type: a.order_type,
    customer_name: name,
    customer_phone: phone.e164,
    delivery_address: a.delivery_address,
    delivery_area: a.delivery_area,
    delivery_postcode: a.delivery_postcode,
    notes: a.notes,
    idempotency_key: idempotencyKey("order", r.id, ctx.waMessageId),
  });
  if (!parsed.success) return result(false, "bad_args", `Order ki maloomat theek nahi: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}.`);

  // The shared order path (same as the website): prices, sizes, extras, delivery fee and area come from the menu tables.
  const placed = await submitOnlineOrder(r, parsed.data, {
    channel: "whatsapp",
    waMessageId: ctx.waMessageId,
    waContactPhone: phone.chat,
    maxTotalPence: MAX_ORDER_TOTAL_PENCE,
    now: deps.now(),
  });
  if (!placed.ok) {
    if (placed.code === "item_problem") return result(false, "item_problem", itemProblemMessage(placed.error));
    const known = refusal(placed.code);
    if (known) return result(false, placed.code ?? "refused", known);
    if (placed.status === 400) return result(false, "bad_order", "Order mein masla hai, items aur address dobara check karein.");
    throw new Error(`order request failed (${placed.status})`);
  }
  const total = moneyText(Number(placed.order.total), r.currency);
  return result(
    true,
    placed.duplicate ? "duplicate" : "ok",
    placed.duplicate
      ? `Yeh order request pehle hi bhej di gayi hai (${placed.order.order_number}, total ${total}).`
      : `Order request ${placed.order.order_number} staff ko bhej di hai, total ${total}. Abhi confirm nahi hua: staff qubool karenge tab confirm hoga. Payment cash.`,
    { order_number: placed.order.order_number, total, order_type: placed.order.order_type, status: "pending_staff_approval", duplicate: placed.duplicate },
  );
};

const createEventEnquiryTool: Handler = async ({ args, ctx, phone, r, deps }) => {
  const a = args as ReturnType<typeof eventEnquirySchema.parse>;
  const name = (a.name ?? ctx.customerName ?? "").trim();
  if (name.length < 2) return result(false, "needs_name", "Enquiry ke liye customer ka naam chahiye, naam poochh lein.");
  if (!ctx.waMessageId) throw new Error("missing wa_message_id");
  if (!phone.e164) return result(false, "invalid_phone", "Enquiry ke liye Pakistani mobile number chahiye, staff se rabta karein.");

  const saved = await createEventEnquiry(
    r,
    {
      name,
      phone: phone.e164,
      event_type: a.event_type,
      event_date: a.event_date,
      event_time: a.event_time ?? null,
      guests: a.guests,
      message: a.message?.trim() || null,
      idempotency_key: idempotencyKey("event", r.id, ctx.waMessageId),
    },
    { source: "whatsapp", now: deps.now() },
  );
  if (!saved.ok) {
    if (saved.code === "invalid_date") return result(false, "invalid_date", "Event ki tareekh aaj ya baad ki honi chahiye (aur ek saal ke andar).");
    if (saved.code === "too_many_for_phone") return result(false, "rate_limited", "Aap aaj kai enquiries bhej chuke hain, staff aap se rabta karenge.");
    if (saved.code === "rate_limited") return result(false, "rate_limited", TOO_MANY_CALLS_MESSAGE);
    if (saved.code === "invalid_phone") return result(false, "invalid_phone", "Enquiry ke liye Pakistani mobile number chahiye, staff se rabta karein.");
    throw new Error(`event enquiry failed (${saved.status})`);
  }
  // A big event is a person's job: the chat goes to staff as well.
  let handoff = false;
  if (a.guests >= EVENT_HANDOFF_GUESTS && !saved.duplicate) {
    await markHandoff(r.id, phone.chat, `Event enquiry ${saved.reference}: ${a.guests} mehmaan`, deps.handoff);
    handoff = true;
  }
  return result(
    true,
    saved.duplicate ? "duplicate" : "ok",
    saved.duplicate
      ? `Yeh event enquiry pehle hi darj ho chuki hai (${saved.reference}).`
      : `Event enquiry ${saved.reference} darj ho gayi. Staff aap se rabta karke tafseel confirm karenge.`,
    { reference: saved.reference, duplicate: saved.duplicate },
    handoff,
  );
};

const getOrderStatus: Handler = async ({ args, phone, r, deps }) => {
  const { order_number } = args as { order_number?: string | null };
  // Only this phone's own order requests: another customer's number simply finds nothing.
  const rows = phone.e164 ? await deps.store.orderStatuses(r.id, phone.e164, order_number?.trim() || null) : [];
  if (!rows.length) return result(true, "not_found", order_number ? `${order_number.toUpperCase()} aap ke number par nahi mila.` : "Aap ke number par koi order request nahi mili.", { orders: [] });
  return result(true, "ok", `${rows.length} order request mili.`, {
    orders: rows.map((o) => ({
      order_number: o.order_number,
      type: o.order_type,
      total: moneyText(o.total, r.currency),
      placed_on: dayOf(o.created_at, r.timezone),
      status: o.status === "pending_approval" ? "pending" : o.status,
      status_text:
        (ORDER_STATUS_TEXT[o.status] ?? "Halat maloom nahi.") +
        (o.status === "accepted" && o.kitchen_status ? ` Abhi ${KITCHEN_TEXT[o.kitchen_status] ?? o.kitchen_status}.` : ""),
    })),
  });
};

const requestHandoff: Handler = async ({ args, phone, r, deps }) => {
  const { reason } = args as { reason: string };
  const moved = await markHandoff(r.id, phone.chat, reason, deps.handoff);
  return result(true, moved ? "ok" : "already", moved ? "Staff ko bata diya hai, kuch der mein aap ko jawab milega." : "Staff ko pehle hi bata diya gaya hai, woh jald jawab denge.", undefined, true);
};

const TOOLS: Record<ToolName, { schema: ZodType; run: Handler }> = {
  get_menu: { schema: getMenuSchema, run: getMenu },
  get_info: { schema: noArgsSchema, run: getInfo },
  get_customer_history: { schema: noArgsSchema, run: getCustomerHistory },
  create_order_request: { schema: createOrderSchema, run: createOrderRequest },
  create_event_enquiry: { schema: eventEnquirySchema, run: createEventEnquiryTool },
  get_order_status: { schema: orderStatusSchema, run: getOrderStatus },
  request_handoff: { schema: handoffSchema, run: requestHandoff },
};

export const isToolName = (name: string): name is ToolName => (TOOL_NAMES as readonly string[]).includes(name);

/**
 * Runs one tool call. Never throws. `ctx` is the only source of the restaurant and the customer's phone.
 */
export async function runAgentTool(name: string, rawArgs: unknown, ctx: ToolContext, deps: ToolDeps = defaultDeps()): Promise<ToolResult> {
  const finish = (res: ToolResult): ToolResult => {
    deps.log({ tool: name, restaurant: ctx.restaurantId, phone_last4: last4(ctx.customerPhone), ok: res.ok, result: res.code });
    return res;
  };
  if (!isToolName(name)) return finish(result(false, "unknown_tool", "Yeh kaam mere bas mein nahi."));
  const phone = canonicalPhone(ctx.customerPhone);
  if (phone.key.length < 7 || !ctx.restaurantId) return finish(result(false, "bad_context", SYSTEM_ERROR_MESSAGE));

  try {
    if (!deps.callLimiter.hit(`${ctx.restaurantId}:${phone.key}`)) return finish(result(false, "rate_limited", TOO_MANY_CALLS_MESSAGE));

    const parsed = TOOLS[name].schema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      return finish(result(false, "bad_args", `Maloomat theek nahi (${parsed.error.issues.map((i) => i.path.join(".") || "args").join(", ")}), dobara bhejein.`));
    }

    const r = await deps.store.restaurant(ctx.restaurantId);
    if (!r) return finish(result(false, "agent_off", AGENT_OFF_MESSAGE));
    // Master switch: OFF = no tool does anything for this restaurant.
    if (r.whatsapp_agent_enabled !== true) return finish(result(false, "agent_off", AGENT_OFF_MESSAGE));

    return finish(await TOOLS[name].run({ args: parsed.data as never, ctx, phone, r, deps }));
  } catch (e) {
    // The error text may hold row data: log only its name.
    deps.log({ tool: name, restaurant: ctx.restaurantId, phone_last4: last4(ctx.customerPhone), ok: false, result: "system", error: e instanceof Error ? e.name : "error" });
    try {
      await markHandoff(ctx.restaurantId, phone.chat, `System masla: ${name}`, deps.handoff);
    } catch {
      /* the answer below still goes out */
    }
    return result(false, "system", SYSTEM_ERROR_MESSAGE, undefined, true);
  }
}
