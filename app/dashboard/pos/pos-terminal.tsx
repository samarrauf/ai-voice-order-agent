"use client";

import { useEffect, useMemo, useReducer, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { Armchair, ChevronUp, Plus, Search, SearchX, Send, ShoppingBag, SlidersHorizontal, Trash2, X } from "lucide-react";
import { Button, Card, EmptyState, FilterChips, Skeleton, cn } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import {
  MAX_LINE_QTY,
  cartReducer,
  emptyCart,
  itemCount,
  toDiscountPayload,
  toItemsPayload,
  toOrderPayload,
  toPreviewPayload,
  type CartAction,
  type CartState,
  type CartTable,
  type DiscountType,
  type OrderType,
} from "./cart-store";
import { BusyTableDialog, ErrorNote, ItemDialog, Modal, SentDialog, Stepper, TableDialog, type SentOrder } from "./dialogs";
import { PaymentDialog } from "./payment-dialog";
import { HeldListDialog, HoldDialog, countHeld } from "./held-dialogs";
import { CostLine } from "../cost-line";
import type { LineCost } from "@/lib/profit";
import type { HeldCart } from "@/lib/held-carts";
import { addableOrders } from "@/lib/tables";
import type { PosCategory, PosItem, PosOrder, PosTable } from "./pos-types";
import { useOffline } from "../offline/offline-provider";
import { priceOffline } from "@/lib/offline-pricing";
import type { OfflineOrderEntry } from "@/lib/offline-queue";
import { appendTarget } from "@/lib/offline-local";
import { OfflineTools } from "./offline-tools";
import { OfflineQueuePanel, OfflineSentDialog } from "./offline-pos";

// The POS screen. Left: search, category chips and the item tiles. Right: the
// cart (on a phone it is a sheet that slides up from the bottom).
//
// THE MONEY RULE: this file never adds up prices. Whenever the cart's items
// change it asks /api/staff/price-preview and shows that answer (`quote`).
// While the answer is on its way the prices show as grey placeholders and
// "Send to Kitchen" is switched off.
//
// OFFLINE (P10): with no internet the same shared pricing code (priceLines + computeBill) runs on
// the menu copy saved on this device (lib/offline-pricing.ts). That total is PROVISIONAL: "Save
// offline" puts the order in the device queue (OFF-0001) and the server prices it again on sync;
// if anything differs the server holds it for review. Offline there is no delivery, hold, adding
// to a running bill or seating a free table (they need the server).

const ORDER_TYPES: readonly { key: OrderType; label: string }[] = [
  { key: "dine_in", label: "Dine-in" },
  { key: "takeaway", label: "Takeaway" },
  { key: "delivery", label: "Delivery" },
];

const DISCOUNT_TYPES: readonly { key: DiscountType; label: string }[] = [
  { key: "none", label: "None" },
  { key: "percent", label: "Percent" },
  { key: "fixed", label: "Fixed" },
];

// Soft tile tints, one per category in turn: the restaurant's chart palette (lib/chart-palette.ts, set as --chart-N by the layout).
/** Items go to this running bill (B4a2) instead of a new order. `sessionId` ties it to the table it was chosen on. */
type AddTo = { orderId: string; number: string; sessionId: string };

const TINTS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--chart-${n})`);

// The server's whole bill for the cart. Every number here came from /api/staff/price-preview.
type Bill = { subtotal: number; discount: number; delivery_fee: number; service_charge: number; tax: number; rounding: number; total: number };
type Quote =
  | ({ sig: string; ok: true; lines: { unit_price: number; line_total: number; cost?: LineCost }[] } & Bill)
  | { sig: string; ok: false; error: string };

const input =
  "min-h-11 w-full rounded-xl border border-line bg-raised px-3 text-sm text-ink placeholder:text-ink-faint transition-colors duration-200 hover:border-line-strong";
const label = "text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint";

export function PosTerminal({
  restaurantId,
  currency,
  deliveryMode = "postcode",
  deliveryAreas = [],
  categories: pageCategories,
  tables: pageTables,
  initialTable = null,
}: {
  /** Set when the POS was opened from a busy table card (?table=): the cart starts as dine-in on that table. */
  initialTable?: CartTable | null;
  restaurantId: string;
  currency: string;
  /** restaurants.delivery_mode: 'postcode' (as before), 'area_list' (pick an area) or 'none' (no Delivery button). */
  deliveryMode?: "postcode" | "area_list" | "none";
  /** Active delivery area names, for 'area_list'. */
  deliveryAreas?: string[];
  categories: PosCategory[];
  tables: PosTable[];
}) {
  const router = useRouter();
  const off = useOffline();
  const offline = !!off && !off.online;
  const snap = off?.snapshot ?? null;
  const reportNetwork = off?.reportNetwork;
  // Offline: the menu copy saved on this device (refreshed every few minutes online) over the saved page.
  const categories = offline && snap ? snap.categories : pageCategories;
  // P10b: offline, the saved tables plus what THIS device opened (not on the server yet).
  const localTables = off?.localTables;
  const tables: PosTable[] = offline && snap ? snap.tables.map((t) => ({ ...t, busy: null, local: localTables?.get(t.id) ?? null })) : pageTables;
  // require_shift: offline, no order is taken until a shift is open on this device's view.
  const shiftBlocked = offline && !!snap?.requireShift && !off?.localShift.open;
  // A refresh needs the server; offline it would throw the cart away.
  const refresh = () => {
    if (!offline) router.refresh();
  };
  const [offlineSent, setOfflineSent] = useState<OfflineOrderEntry | null>(null);
  const entries = off?.entries;

  const [cart, dispatch] = useReducer(cartReducer, undefined, () => ({ ...emptyCart(), table: initialTable }));
  /** P10b: the unsent bill of a table opened on this device that new items join (no payment on it yet). */
  const appendTo = useMemo(
    () => (offline && entries && cart.orderType === "dine_in" && cart.table?.seat ? appendTarget(entries, cart.table.seat.seat_key) : null),
    [offline, entries, cart.orderType, cart.table],
  );

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [configuring, setConfiguring] = useState<PosItem | null>(null);
  const [choosingTable, setChoosingTable] = useState(false);
  // Busy table flow: the table whose "add to bill / separate / other" dialog is open, the bill we add to,
  // and the running bill a separate bill stays apart from (logged when the new order is saved).
  const [busyTable, setBusyTable] = useState<PosTable | null>(null);
  const [addToState, setAddTo] = useState<AddTo | null>(() => {
    // Opened from a busy table (?table=): add to that table's running bill by default.
    const t = initialTable ? tables.find((x) => x.id === initialTable.tableId) : null;
    const o = t?.busy ? addableOrders(t.busy.orders)[0] : null;
    return initialTable && o ? { orderId: o.id, number: o.number, sessionId: initialTable.sessionId } : null;
  });
  const [separateFrom, setSeparateFrom] = useState<{ orderId: string; sessionId: string } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentOrder | null>(null);
  const [paying, setPaying] = useState(false);
  const [holding, setHolding] = useState(false);
  const [showHeld, setShowHeld] = useState(false);
  const [heldCount, setHeldCount] = useState<number | null>(null);
  useEffect(() => {
    void countHeld().then(setHeldCount);
  }, []);

  // ---- Prices: always from the server ---------------------------------
  // The request body itself is the signature: items, order type and discount.
  // Adding to a running bill: only the NEW items are priced here (the order keeps its own discount).
  const addTo = addToState && cart.orderType === "dine_in" && cart.table?.sessionId === addToState.sessionId ? addToState : null;
  const sig = JSON.stringify(
    toPreviewPayload(restaurantId, addTo ? { ...cart, discountType: "none", discountValue: "", discountReason: "" } : cart),
  );
  const hasItems = cart.lines.length > 0;
  const [quote, setQuote] = useState<Quote | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!hasItems || offline) return;
    const ctrl = new AbortController();
    // A short pause so several quick taps become one request.
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/staff/price-preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: sig,
          signal: ctrl.signal,
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) setQuote({ sig, ok: true, ...json });
        else if (res.status === 400 && typeof json?.error === "string" && json.error.includes("discount"))
          setQuote({ sig, ok: false, error: `Discount not allowed: ${json.error}.` });
        else if (res.status === 401) setQuote({ sig, ok: false, error: "You were logged out. Please log in again." });
        else setQuote({ sig, ok: false, error: "Could not price this order. An item may have just changed on the menu." });
      } catch {
        if (!ctrl.signal.aborted) {
          reportNetwork?.(false);
          setQuote({ sig, ok: false, error: "Network problem. Could not get the prices." });
        }
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [sig, hasItems, restaurantId, retry, offline, reportNetwork]);
  // Offline: the provisional bill from the saved menu (same pricing code). Adding to a running SERVER bill is
  // online only; more items for a table opened on this device go into its unsent bill (priced together).
  const local = useMemo(() => {
    if (!offline || !hasItems) return null;
    if (addTo) return { ok: false as const, error: "Adding to a running bill needs the internet. Tap Change and choose a separate bill." };
    const items = appendTo ? [...appendTo.order.items, ...toItemsPayload(cart.lines)] : toItemsPayload(cart.lines);
    const discount = appendTo ? appendTo.order.discount : toDiscountPayload(cart);
    return priceOffline(snap, { order_type: cart.orderType, discount, items });
  }, [offline, hasItems, addTo, snap, cart, appendTo]);
  // Appending: the cart shows its own new lines; the total is the whole unsent bill of that table.
  const localPriced: Extract<Quote, { ok: true }> | null = local?.ok
    ? { sig, ok: true, lines: local.lines.slice(appendTo?.lines.length ?? 0).map((l) => ({ unit_price: l.lineTotal / l.quantity, line_total: l.lineTotal })), ...local.bill, delivery_fee: 0 }
    : null;
  // Only an answer for exactly the items now in the cart counts.
  const current = offline ? null : quote?.sig === sig ? quote : null;
  const priced = offline ? localPriced : current?.ok ? current : null;
  const priceError = offline ? (local && !local.ok ? local.error : null) : current && !current.ok ? current.error : null;

  // ---- Menu filtering ---------------------------------------------------
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return categories
      .map((c, index) => ({ ...c, tint: TINTS[index % TINTS.length] }))
      .filter((c) => category === "all" || c.id === category)
      .map((c) => ({ ...c, items: q ? c.items.filter((i) => i.search.includes(q)) : c.items }))
      .filter((c) => c.items.length > 0);
  }, [categories, category, query]);

  function tapItem(item: PosItem) {
    if (item.sizes.length > 0 || item.optionGroups.length > 0) setConfiguring(item);
    else dispatch({ type: "add", line: { menuItemId: item.id, name: item.name, sizeName: null, options: [], quantity: 1 } });
  }

  // ---- Sending the order ------------------------------------------------
  const needsTable = cart.orderType === "dine_in" && !cart.table;
  const needsDelivery =
    cart.orderType === "delivery" &&
    !(
      cart.customerName.trim() &&
      cart.customerPhone.trim() &&
      cart.deliveryAddress.trim() &&
      (deliveryMode !== "area_list" || cart.deliveryArea.trim())
    );
  const canSend = cart.lines.length > 0 && !!priced && !needsTable && !needsDelivery && !sending && !shiftBlocked;

  // Offline: keep the order on this device (IndexedDB) with its own key and an OFF-#### number.
  async function saveOffline() {
    if (!off || !local?.ok || cart.orderType === "delivery") return;
    if (shiftBlocked) {
      setSendError("This restaurant takes orders only in an open shift. Open a shift first (Offline tools).");
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      const body = toOrderPayload(restaurantId, cart);
      const seat = cart.orderType === "dine_in" && !body.table_session_id ? (cart.table?.seat ?? null) : null;
      const target = appendTo;
      const entry = await off.enqueueOrder({
        where: cart.orderType === "dine_in" ? `Table ${cart.table?.tableNumber}${seat ? " (opened offline)" : ""}` : "Takeaway",
        order: target
          ? { ...target.order, items: [...target.order.items, ...body.items] }
          : {
              order_type: cart.orderType,
              table_session_id: body.table_session_id,
              seat,
              customer_name: body.customer_name,
              customer_phone: body.customer_phone,
              discount: body.discount,
              notes: body.notes,
              items: body.items,
            },
        lines: local.lines,
        bill: local.bill,
        appendTo: target?.key ?? null,
      });
      setOfflineSent(entry);
      dispatch({ type: "reset" });
      setSeparateFrom(null);
      setSheetOpen(false);
    } catch {
      setSendError("Could not save the order on this device. Try again.");
    } finally {
      setSending(false);
    }
  }

  async function send() {
    if (offline) return saveOffline();
    if (cart.table?.seat && !cart.table.sessionId) {
      // Chosen while offline; the internet is back: seat it properly on the server.
      dispatch({ type: "setTable", table: null });
      setSendError("This table was chosen offline. Choose the table again now that the internet is back.");
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      // A separate bill on a busy table is told to the server so it can log it (order_events).
      const separate =
        separateFrom && cart.orderType === "dine_in" && cart.table?.sessionId === separateFrom.sessionId ? separateFrom : null;
      const res = addTo
        ? await fetch("/api/staff/add-items", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ restaurant_id: restaurantId, order_id: addTo.orderId, items: toOrderPayload(restaurantId, cart).items }),
          })
        : await fetch("/api/staff/manual-order", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...toOrderPayload(restaurantId, cart), ...(separate ? { separate_from_order_id: separate.orderId } : {}) }),
          });
      const json = await res.json().catch(() => null);
      if (addTo && res.status === 201 && json?.success) {
        setSent({
          orderId: json.order_id,
          orderNumber: json.order_number,
          total: json.total,
          where: `Table ${cart.table?.tableNumber} · items added`,
          additionEventId: json.event_id ?? null,
        });
        dispatch({ type: "reset" });
        setAddTo(null);
        setSheetOpen(false);
        refresh();
      } else if (addTo && (res.status === 409 || res.status === 404)) {
        // Closed, paid, cancelled or merged in the meantime: say why, and let staff choose again.
        setAddTo(null);
        refresh();
        setSendError(`${typeof json?.error === "string" ? json.error : "That bill can no longer be added to"}. Choose the table again.`);
      } else if (res.status === 201 && json?.success) {
        setSent({
          orderId: json.order_id,
          orderNumber: json.order_number,
          total: json.total,
          where: cart.orderType === "dine_in" ? `Table ${cart.table?.tableNumber}` : cart.orderType === "delivery" ? "Delivery" : "Takeaway",
        });
        dispatch({ type: "reset" });
        setSeparateFrom(null);
        setSheetOpen(false);
        refresh();
      } else if (res.status === 401) {
        setSendError("You were logged out. Please log in again.");
      } else if (res.status === 400 && typeof json?.error === "string" && json.error.includes("discount")) {
        setSendError(`Discount not allowed: ${json.error}.`);
      } else if (res.status === 400 && typeof json?.error === "string" && /deliver|delivery_area/.test(json.error)) {
        setSendError(`Delivery not possible: ${json.error}.`);
      } else if (res.status === 409 || res.status === 404) {
        // The table was cleared in the meantime.
        dispatch({ type: "setTable", table: null });
        refresh();
        setSendError("That table is no longer seated. Choose the table again.");
      } else {
        setSendError("Could not send the order. Try again.");
      }
    } catch {
      reportNetwork?.(false);
      setSendError("Network problem: the POS switched to offline. If the kitchen did not get this order, press Save offline to keep it on this device.");
    } finally {
      setSending(false);
    }
  }

  const count = itemCount(cart.lines);
  const cartPanel = (
    <CartPanel
      cart={cart}
      dispatch={dispatch}
      currency={currency}
      deliveryMode={deliveryMode}
      deliveryAreas={deliveryAreas}
      addTo={addTo}
      offline={offline}
      onChangeBill={() => {
        if (offline) return setAddTo(null); // offline: a separate bill (adding needs the server)
        const t = tables.find((x) => x.id === cart.table?.tableId);
        if (t) setBusyTable(t);
      }}
      priced={priced}
      priceError={priceError}
      onRetryPrice={() => setRetry((n) => n + 1)}
      onChooseTable={() => {
        refresh(); // show the latest free/busy state
        setChoosingTable(true);
      }}
      needsTable={needsTable}
      needsDelivery={needsDelivery}
      canSend={canSend}
      sending={sending}
      sendError={sendError}
      onSend={send}
      onHold={() => setHolding(true)}
      onShowHeld={() => setShowHeld(true)}
      heldCount={heldCount}
    />
  );

  return (
    // No entrance animation on this wrapper: an animated box would trap the
    // popups and the phone bar (position: fixed) inside itself.
    <div className="pb-20 md:grid md:grid-cols-[minmax(0,1fr)_340px] md:items-start md:gap-5 md:pb-0 lg:grid-cols-[minmax(0,1fr)_400px]">
      {/* ---------------- Left: the menu ---------------- */}
      <div className="anim-rise min-w-0">
        <h1 className="mb-4 font-display text-3xl font-semibold tracking-tight">New order</h1>
        <OfflineTools currency={currency} />
        <OfflineQueuePanel currency={currency} />

        <div className="relative">
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the menu"
            aria-label="Search the menu"
            className={cn(input, "min-h-12 pl-10 pr-11 text-base [&::-webkit-search-cancel-button]:hidden")}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="absolute right-0.5 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full text-ink-faint hover:text-ink"
            >
              <X size={18} aria-hidden />
            </button>
          )}
        </div>

        <FilterChips
          label="Menu category"
          chips={[{ key: "all", label: "All" }, ...categories.map((c) => ({ key: c.id, label: c.name }))]}
          value={category}
          onChange={setCategory}
          className="mt-3"
        />

        {visible.length === 0 ? (
          <Card className="mt-5">
            <EmptyState
              className="min-h-56"
              icon={<SearchX size={20} />}
              title={categories.length === 0 ? "The menu is empty" : "Nothing found"}
              message={categories.length === 0 ? "Add items on the Menu page first." : "Try a different word or another category."}
            />
          </Card>
        ) : (
          visible.map((c) => (
            <section key={c.id} className="mt-5" style={{ "--tile": c.tint } as CSSProperties}>
              <h2 className={cn(label, "mb-2.5")}>{c.name}</h2>
              <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {c.items.map((item) => {
                  const hasChoices = item.sizes.length > 0 || item.optionGroups.length > 0;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        disabled={!item.available}
                        onClick={() => tapItem(item)}
                        className="pos-tile flex min-h-24 w-full flex-col justify-between gap-3 rounded-2xl border p-3.5 text-left transition duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100"
                      >
                        <span className="line-clamp-2 text-[15px] font-semibold leading-snug">{item.name}</span>
                        <span className="flex w-full items-end justify-between gap-2">
                          <span className="text-sm tabular-nums text-ink-muted">
                            {!item.available ? (
                              "Unavailable"
                            ) : (
                              <>
                                {item.sizes.length > 1 && <span className="mr-1 text-ink-faint">from</span>}
                                <span className="font-bold text-highlight-ink">
                                  {formatMoney(item.sizes.length > 1 ? Math.min(...item.sizes.map((s) => s.price)) : item.price, currency)}
                                </span>
                              </>
                            )}
                          </span>
                          {item.available && (
                            <span className="pos-tile-icon flex size-7 shrink-0 items-center justify-center rounded-full">
                              {hasChoices ? <SlidersHorizontal size={14} aria-hidden /> : <Plus size={16} aria-hidden />}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>

      {/* ---------------- Right: the cart (tablet and desktop) ---------------- */}
      <aside
        aria-label="Current order"
        className="sticky top-20 hidden max-h-[calc(100dvh-10.5rem)] flex-col overflow-hidden rounded-2xl border border-line bg-surface md:flex lg:top-24 lg:max-h-[calc(100dvh-7.5rem)]"
      >
        {cartPanel}
      </aside>

      {/* ---------------- Phone: a bar that opens the cart sheet ---------------- */}
      <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 border-t border-line bg-canvas/90 px-4 py-2.5 backdrop-blur-md md:hidden">
        <Button variant="primary" size="lg" className="w-full justify-between!" onClick={() => setSheetOpen(true)}>
          <span className="flex items-center gap-2">
            <ShoppingBag size={18} aria-hidden />
            {count === 0 ? "Order is empty" : `${count} ${count === 1 ? "item" : "items"}`}
          </span>
          <span className="flex items-center gap-2 tabular-nums">
            {count > 0 && (priced ? formatMoney(priced.total, currency) : "...")}
            <ChevronUp size={18} aria-hidden />
          </span>
        </Button>
      </div>
      {sheetOpen && (
        <Modal title="Current order" onClose={() => setSheetOpen(false)}>
          {cartPanel}
        </Modal>
      )}

      {/* ---------------- Popups ---------------- */}
      {configuring && (
        <ItemDialog
          key={configuring.id}
          item={configuring}
          currency={currency}
          onClose={() => setConfiguring(null)}
          onAdd={(line) => {
            dispatch({ type: "add", line });
            setConfiguring(null);
          }}
        />
      )}
      {choosingTable && (
        <TableDialog
          restaurantId={restaurantId}
          currency={currency}
          tables={tables}
          offline={offline}
          selectedId={cart.table?.tableId ?? null}
          onChanged={() => refresh()}
          onClose={() => setChoosingTable(false)}
          onPick={(table) => {
            dispatch({ type: "setTable", table });
            setAddTo(null);
            setSeparateFrom(null);
            setSendError(null);
            setChoosingTable(false);
          }}
          onPickBusy={(table) => {
            setChoosingTable(false);
            if (offline && table.sessionId) {
              // Offline: a seated table takes a new, separate bill (adding to its running bill needs the server).
              dispatch({ type: "setTable", table: { tableId: table.id, tableNumber: table.number, sessionId: table.sessionId } });
              setAddTo(null);
              setSeparateFrom(null);
              setSendError(null);
              return;
            }
            setBusyTable(table);
          }}
        />
      )}
      {busyTable && busyTable.sessionId && (
        <BusyTableDialog
          table={busyTable}
          currency={currency}
          onClose={() => setBusyTable(null)}
          onChooseOther={() => {
            setBusyTable(null);
            setChoosingTable(true);
          }}
          onAddToBill={(o: PosOrder) => {
            dispatch({ type: "setTable", table: { tableId: busyTable.id, tableNumber: busyTable.number, sessionId: busyTable.sessionId! } });
            setAddTo({ orderId: o.id, number: o.number, sessionId: busyTable.sessionId! });
            setSeparateFrom(null);
            setSendError(null);
            setBusyTable(null);
          }}
          onSeparate={(existing) => {
            dispatch({ type: "setTable", table: { tableId: busyTable.id, tableNumber: busyTable.number, sessionId: busyTable.sessionId! } });
            setAddTo(null);
            setSeparateFrom(existing ? { orderId: existing.id, sessionId: busyTable.sessionId! } : null);
            setSendError(null);
            setBusyTable(null);
          }}
        />
      )}
      {holding && (
        <HoldDialog
          cart={cart as HeldCart}
          onClose={() => setHolding(false)}
          onHeld={() => {
            dispatch({ type: "reset" });
            setHolding(false);
            setSheetOpen(false);
            setSendError(null);
            void countHeld().then(setHeldCount);
          }}
        />
      )}
      {showHeld && (
        <HeldListDialog
          currency={currency}
          cartHasItems={cart.lines.length > 0}
          onClose={() => {
            setShowHeld(false);
            void countHeld().then(setHeldCount);
          }}
          onResume={(r) => {
            dispatch({ type: "load", cart: r.cart as CartState });
            setShowHeld(false);
            setSendError(null);
            void countHeld().then(setHeldCount);
          }}
        />
      )}
      {offlineSent && <OfflineSentDialog entry={offlineSent} currency={currency} onClose={() => setOfflineSent(null)} />}
      {sent && !paying && (
        <SentDialog order={sent} currency={currency} onClose={() => setSent(null)} onTakePayment={() => setPaying(true)} />
      )}
      {sent && paying && (
        <PaymentDialog
          order={sent}
          restaurantId={restaurantId}
          currency={currency}
          onBack={() => setPaying(false)}
          onClose={() => {
            setPaying(false);
            setSent(null);
            refresh(); // the Orders board shows the new payment status
          }}
        />
      )}
    </div>
  );
}

/** Everything in the cart. Used twice: the right-hand column and the phone sheet. */
function CartPanel({
  cart,
  dispatch,
  currency,
  deliveryMode,
  deliveryAreas,
  addTo,
  offline,
  onChangeBill,
  priced,
  priceError,
  onRetryPrice,
  onChooseTable,
  needsTable,
  needsDelivery,
  canSend,
  sending,
  sendError,
  onSend,
  onHold,
  onShowHeld,
  heldCount,
}: {
  cart: CartState;
  dispatch: (action: CartAction) => void;
  currency: string;
  deliveryMode: "postcode" | "area_list" | "none";
  deliveryAreas: string[];
  /** Set while items are being added to a running bill. */
  addTo: AddTo | null;
  /** P10: no internet: no delivery, no hold; Send saves on this device. */
  offline: boolean;
  onChangeBill: () => void;
  priced: Extract<Quote, { ok: true }> | null;
  priceError: string | null;
  onRetryPrice: () => void;
  onChooseTable: () => void;
  needsTable: boolean;
  needsDelivery: boolean;
  canSend: boolean;
  sending: boolean;
  sendError: string | null;
  onSend: () => void;
  onHold: () => void;
  onShowHeld: () => void;
  heldCount: number | null;
}) {
  const empty = cart.lines.length === 0;
  return (
    <>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <FilterChips
          label="Order type"
          chips={deliveryMode === "none" || offline ? ORDER_TYPES.filter((t) => t.key !== "delivery") : ORDER_TYPES}
          value={cart.orderType}
          onChange={(orderType) => dispatch({ type: "setOrderType", orderType })}
        />

        {cart.orderType === "dine_in" && addTo && (
          <div className="rounded-xl border border-brand-line bg-brand-tint px-3.5 py-2.5 text-sm text-brand-ink">
            <p className="font-semibold">Adding to bill {addTo.number}</p>
            <p className="mt-0.5 text-xs">These items join the running bill of Table {cart.table?.tableNumber}.</p>
            <button type="button" onClick={onChangeBill} className="mt-1 text-xs font-semibold underline underline-offset-2">
              Change
            </button>
          </div>
        )}

        {cart.orderType === "dine_in" && (
          <button
            type="button"
            onClick={onChooseTable}
            className={cn(
              "flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border px-3.5 text-sm font-semibold transition-colors duration-200",
              cart.table ? "border-brand-line bg-brand-tint text-brand-ink" : "border-dashed border-line-strong bg-raised text-ink hover:border-brand-line",
            )}
          >
            <span className="flex items-center gap-2">
              <Armchair size={17} aria-hidden />
              {cart.table ? `Table ${cart.table.tableNumber}` : "Choose table"}
            </span>
            <span className="text-xs font-medium text-ink-faint">{cart.table ? "Change" : "Required"}</span>
          </button>
        )}

        {!addTo && <div className="grid grid-cols-2 gap-2">
          <input
            value={cart.customerName}
            onChange={(e) => dispatch({ type: "setField", field: "customerName", value: e.target.value })}
            placeholder={cart.orderType === "delivery" ? "Name (required)" : "Name (optional)"}
            aria-label="Customer name"
            maxLength={80}
            autoComplete="off"
            className={input}
          />
          <input
            value={cart.customerPhone}
            onChange={(e) => dispatch({ type: "setField", field: "customerPhone", value: e.target.value })}
            placeholder={cart.orderType === "delivery" ? "Phone (required)" : "Phone (optional)"}
            aria-label="Customer phone"
            type="tel"
            maxLength={30}
            autoComplete="off"
            className={input}
          />
        </div>}

        {cart.orderType === "delivery" && (
          <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
            <input
              value={cart.deliveryAddress}
              onChange={(e) => dispatch({ type: "setField", field: "deliveryAddress", value: e.target.value })}
              placeholder="Delivery address (required)"
              aria-label="Delivery address"
              maxLength={200}
              autoComplete="off"
              className={input}
            />
            {deliveryMode === "area_list" ? (
              <select
                value={cart.deliveryArea}
                onChange={(e) => dispatch({ type: "setField", field: "deliveryArea", value: e.target.value })}
                aria-label="Delivery area"
                className={input}
              >
                <option value="">{deliveryAreas.length ? "Area" : "No areas"}</option>
                {deliveryAreas.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={cart.deliveryPostcode}
                onChange={(e) => dispatch({ type: "setField", field: "deliveryPostcode", value: e.target.value })}
                placeholder="Postcode"
                aria-label="Delivery postcode"
                maxLength={12}
                autoComplete="off"
                className={input}
              />
            )}
          </div>
        )}

        {empty ? (
          <EmptyState icon={<ShoppingBag size={20} />} title="No items yet" message="Tap an item on the menu to add it to this order." />
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {cart.lines.map((line, index) => (
              <li key={line.key} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold leading-snug">{line.name}</p>
                    {(line.sizeName || line.options.length > 0) && (
                      <p className="mt-0.5 text-xs leading-relaxed text-ink-faint">
                        {[line.sizeName, ...line.options].filter(Boolean).join(" · ")}
                      </p>
                    )}
                  </div>
                  {priced ? (
                    <span className="shrink-0 text-sm font-bold tabular-nums">{formatMoney(priced.lines[index].line_total, currency)}</span>
                  ) : (
                    <Skeleton className="h-5 w-12 shrink-0" />
                  )}
                </div>
                {/* Owner only: the server sends `cost` only to view_profit (lib/profit.ts). */}
                {priced?.lines[index].cost && <CostLine cost={priced.lines[index].cost} currency={currency} />}
                <div className="mt-2 flex items-center justify-between">
                  <Stepper
                    label={`Quantity of ${line.name}`}
                    value={line.quantity}
                    max={MAX_LINE_QTY}
                    onChange={(quantity) => dispatch({ type: "setQuantity", key: line.key, quantity })}
                  />
                  <button
                    type="button"
                    aria-label={`Remove ${line.name}`}
                    onClick={() => dispatch({ type: "remove", key: line.key })}
                    className="inline-flex size-11 items-center justify-center rounded-full text-ink-faint transition-colors duration-200 hover:bg-danger/12 hover:text-danger"
                  >
                    <Trash2 size={17} aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {!empty && !addTo && (
          <div className="space-y-2">
            <p className={label}>Discount</p>
            <FilterChips
              label="Discount type"
              chips={DISCOUNT_TYPES}
              value={cart.discountType}
              onChange={(discountType) => dispatch({ type: "setDiscountType", discountType })}
            />
            {cart.discountType !== "none" && (
              <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
                <input
                  value={cart.discountValue}
                  onChange={(e) => dispatch({ type: "setField", field: "discountValue", value: e.target.value })}
                  placeholder={cart.discountType === "percent" ? "Percent" : "Amount"}
                  aria-label={cart.discountType === "percent" ? "Discount percent" : "Discount amount"}
                  inputMode="decimal"
                  className={cn(input, "tabular-nums")}
                />
                <input
                  value={cart.discountReason}
                  onChange={(e) => dispatch({ type: "setField", field: "discountReason", value: e.target.value })}
                  placeholder="Reason (e.g. regular customer)"
                  aria-label="Discount reason"
                  maxLength={200}
                  className={input}
                />
              </div>
            )}
          </div>
        )}

        {!addTo && <textarea
          value={cart.note}
          onChange={(e) => dispatch({ type: "setField", field: "note", value: e.target.value })}
          placeholder="Note for the whole order (e.g. less spicy)"
          aria-label="Note for the whole order"
          maxLength={300}
          rows={2}
          className={cn(input, "resize-none py-2.5")}
        />}
      </div>

      <div className="shrink-0 space-y-3 border-t border-line p-4">
        {priceError && !empty && (
          <ErrorNote>
            <span className="flex-1">{priceError}</span>
            <button type="button" onClick={onRetryPrice} className="shrink-0 font-semibold underline underline-offset-2">
              Retry
            </button>
          </ErrorNote>
        )}
        {sendError && <ErrorNote>{sendError}</ErrorNote>}
        {!empty && priced && (
          <dl className="space-y-1 text-sm">
            <BreakdownRow name="Subtotal" amount={priced.subtotal} currency={currency} />
            {priced.discount > 0 && <BreakdownRow name="Discount" amount={-priced.discount} currency={currency} />}
            {(cart.orderType === "delivery" || priced.delivery_fee > 0) && (
              <BreakdownRow name="Delivery" amount={priced.delivery_fee} currency={currency} />
            )}
            {priced.service_charge > 0 && <BreakdownRow name="Service charge" amount={priced.service_charge} currency={currency} />}
            {priced.tax > 0 && <BreakdownRow name="Tax" amount={priced.tax} currency={currency} />}
            {priced.rounding !== 0 && <BreakdownRow name="Rounding" amount={priced.rounding} currency={currency} />}
          </dl>
        )}
        <div className="flex items-baseline justify-between">
          <span className={label}>{addTo ? "New items" : "Total"}</span>
          {empty ? (
            <span className="text-2xl font-bold tabular-nums text-ink-faint">–</span>
          ) : priced ? (
            <span className="text-3xl font-bold tabular-nums text-highlight-ink">{formatMoney(priced.total, currency)}</span>
          ) : (
            <Skeleton className="h-9 w-24" />
          )}
        </div>
        <Button variant="primary" size="lg" className="min-h-14 w-full text-lg" disabled={!canSend} onClick={onSend}>
          <Send size={19} aria-hidden />
          {sending ? (offline ? "Saving..." : "Sending...") : offline ? "Save offline" : addTo ? "Add to bill and send" : "Send to Kitchen"}
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" disabled={empty || !!addTo || offline} title={offline ? "Needs the internet" : undefined} onClick={onHold}>
            Hold
          </Button>
          <Button variant="secondary" disabled={offline} title={offline ? "Needs the internet" : undefined} onClick={onShowHeld}>
            Held orders{heldCount ? ` (${heldCount})` : ""}
          </Button>
        </div>
        {offline && !empty && (
          <p className="text-center text-xs text-ink-faint">Offline: this total is provisional. The server checks it when the internet is back.</p>
        )}
        {needsTable && !empty && <p className="text-center text-xs text-ink-faint">Choose a table first, or switch to Takeaway.</p>}
        {needsDelivery && !empty && (
          <p className="text-center text-xs text-ink-faint">A delivery order needs the customer name, phone and address.</p>
        )}
      </div>
    </>
  );
}

/** One line of the bill (label left, money right). The amount is whatever the server worked out. */
function BreakdownRow({ name, amount, currency }: { name: string; amount: number; currency: string }) {
  return (
    <div className="flex items-baseline justify-between text-ink-muted">
      <dt>{name}</dt>
      <dd className="tabular-nums">{formatMoney(amount, currency)}</dd>
    </div>
  );
}
