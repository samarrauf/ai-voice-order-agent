"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, CircleCheck, Minus, Plus, Users, X } from "lucide-react";
import { Badge, Button, Notice, cn } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { addableOrders, busyLabel } from "@/lib/tables";
import { PrintButtons } from "../print-buttons";
import { MAX_LINE_QTY, type CartTable, type NewLine } from "./cart-store";
import { localTableLabel } from "@/lib/offline-local";
import type { PosItem, PosOrder, PosTable } from "./pos-types";

// The POS popups: choose size + extras, choose (and seat) a table, and the
// "order sent" message. All three share the Modal frame below. On a phone a
// popup slides up from the bottom; on bigger screens it sits in the middle.

// Where popups are drawn. NOT inside the page card: glass cards use backdrop-filter, which makes
// `position: fixed` children position against the card instead of the screen. The `.dash` wrapper is
// the highest element that still carries the theme colours (the layout sets them on it), has no
// filter or transform, and covers the whole page. Server render and hydration see `null`.
const subscribeNone = () => () => {};
const popupHost = () => document.querySelector<HTMLElement>(".dash") ?? document.body;

/** The one popup frame (payment, table, held orders, ...). Fixed to the screen, above the top bar and the bottom nav; the page behind does not scroll. */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const host = useSyncExternalStore(subscribeNone, popupHost, () => null);

  // Escape closes the popup.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // The page behind stays still while a popup is open (put back exactly as it was).
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // Keyboard: focus moves into the popup, Tab stays inside it, and focus goes back afterwards.
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host) return;
    const before = document.activeElement as HTMLElement | null;
    if (!frame.current?.contains(document.activeElement)) frame.current?.focus();
    return () => before?.focus?.();
  }, [host]);
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !frame.current) return;
    const items = [...frame.current.querySelectorAll<HTMLElement>("a[href], button:enabled, input:enabled, select:enabled, textarea:enabled")];
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === frame.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  if (!host) return null;
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-6">
      <button type="button" aria-label="Close" onClick={onClose} className="absolute inset-0 cursor-default bg-canvas/80 backdrop-blur-sm" />
      <div
        ref={frame}
        tabIndex={-1}
        onKeyDown={trapTab}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="popup anim-rise relative flex max-h-[92dvh] w-full flex-col rounded-t-card border border-line-strong shadow-2xl shadow-canvas outline-none! sm:max-w-md sm:rounded-card"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3">
          <h2 className="min-w-0 truncate font-display text-xl font-bold tracking-tight">{title}</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="-mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-ink-muted transition-colors duration-200 hover:bg-ink/5 hover:text-ink"
          >
            <X size={20} aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </div>,
    host,
  );
}

/** A red one-line problem message. */
export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <Notice tone="error">
      <div className="flex items-start gap-2">{children}</div>
    </Notice>
  );
}

/** Round − / + buttons with the number between them. */
export function Stepper({
  value,
  min = 1,
  max,
  onChange,
  label,
}: {
  value: number;
  min?: number;
  max: number;
  onChange: (v: number) => void;
  label: string;
}) {
  const btn =
    "inline-flex size-11 items-center justify-center rounded-full border border-line bg-raised transition-colors duration-200 enabled:hover:border-line-strong disabled:opacity-40";
  return (
    <div role="group" aria-label={label} className="inline-flex items-center gap-2">
      <button type="button" aria-label={`Fewer: ${label}`} className={btn} disabled={value <= min} onClick={() => onChange(value - 1)}>
        <Minus size={16} aria-hidden />
      </button>
      <span className="w-8 text-center text-lg font-bold tabular-nums">{value}</span>
      <button type="button" aria-label={`More: ${label}`} className={btn} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <Plus size={16} aria-hidden />
      </button>
    </div>
  );
}

const choice = (active: boolean) =>
  cn(
    "flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border px-3.5 text-left text-sm font-medium transition-colors duration-200 disabled:opacity-40",
    active ? "border-brand-line bg-brand-tint text-brand-ink" : "border-line bg-raised text-ink enabled:hover:border-line-strong",
  );

const groupLabel = "mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint";

/** Popup for an item that has sizes or extras: pick them, then it goes into the cart. */
export function ItemDialog({
  item,
  currency,
  onAdd,
  onClose,
}: {
  item: PosItem;
  currency: string;
  onAdd: (line: NewLine) => void;
  onClose: () => void;
}) {
  const [size, setSize] = useState<string | null>((item.sizes.find((s) => s.isDefault) ?? item.sizes[0])?.name ?? null);
  const [picked, setPicked] = useState<Record<string, string[]>>({}); // group name -> chosen option names
  const [quantity, setQuantity] = useState(1);

  function toggle(group: string, maxSelect: number, name: string) {
    setPicked((prev) => {
      const current = prev[group] ?? [];
      if (current.includes(name)) return { ...prev, [group]: current.filter((n) => n !== name) };
      // "Pick one" groups swap the choice; bigger groups stop at their limit.
      if (maxSelect === 1) return { ...prev, [group]: [name] };
      if (current.length >= maxSelect) return prev;
      return { ...prev, [group]: [...current, name] };
    });
  }

  return (
    <Modal title={item.name} onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {item.sizes.length > 0 && (
          <div>
            <p className={groupLabel}>Size</p>
            <div className="grid grid-cols-2 gap-2">
              {item.sizes.map((s) => (
                <button key={s.name} type="button" aria-pressed={size === s.name} onClick={() => setSize(s.name)} className={choice(size === s.name)}>
                  <span>{s.name}</span>
                  <span className="tabular-nums text-ink-muted">{formatMoney(s.price, currency)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {item.optionGroups.map((g) => {
          const chosen = picked[g.name] ?? [];
          return (
            <div key={g.name}>
              <p className={groupLabel}>
                {g.name}
                <span className="ml-2 normal-case tracking-normal">{g.maxSelect === 1 ? "choose one" : `up to ${g.maxSelect}`}</span>
              </p>
              <div className="grid grid-cols-2 gap-2">
                {g.options.map((o) => {
                  const active = chosen.includes(o.name);
                  return (
                    <button
                      key={o.name}
                      type="button"
                      aria-pressed={active}
                      disabled={!active && g.maxSelect > 1 && chosen.length >= g.maxSelect}
                      onClick={() => toggle(g.name, g.maxSelect, o.name)}
                      className={choice(active)}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {active && <Check size={14} aria-hidden className="shrink-0" />}
                        <span className="truncate">{o.name}</span>
                      </span>
                      {o.priceDelta !== 0 && (
                        <span className="shrink-0 tabular-nums text-ink-muted">+{formatMoney(o.priceDelta, currency)}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex shrink-0 items-center gap-3 border-t border-line px-5 py-4">
        <Stepper label="Quantity" value={quantity} max={MAX_LINE_QTY} onChange={setQuantity} />
        <Button
          variant="primary"
          size="lg"
          className="flex-1"
          onClick={() =>
            onAdd({
              menuItemId: item.id,
              name: item.name,
              sizeName: size,
              options: item.optionGroups.flatMap((g) => picked[g.name] ?? []),
              quantity,
            })
          }
        >
          Add to order
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Popup listing every table. A busy table is picked as-is (the order joins the
 * party already sitting there). A free table first asks the party size and is
 * seated through /api/staff/seat-table, which owns the capacity and
 * double-seating rules.
 */
export function TableDialog({
  restaurantId,
  currency,
  tables,
  selectedId,
  onPick,
  onPickBusy,
  onChanged,
  onClose,
  offline = false,
}: {
  /**
   * P10/P10b: no internet. A free table is seated on THIS device only (sent later; other devices do
   * not see it until then); a server-seated table takes a new bill; a table opened on this device
   * takes more items on its unsent bill.
   */
  offline?: boolean;
  restaurantId: string;
  currency: string;
  tables: PosTable[];
  selectedId: string | null;
  /** A table that was just seated (free before). */
  onPick: (table: CartTable) => void;
  /** A busy table was chosen: the screen asks add-to-bill / separate bill / another table. */
  onPickBusy: (table: PosTable) => void;
  /** Called when the tables on screen may be out of date, so the page re-reads them. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const [seating, setSeating] = useState<PosTable | null>(null);
  const [party, setParty] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function seat(table: PosTable) {
    if (offline) {
      // Saved with the order on this device; the server seats it on sync (or holds it for review if taken).
      onPick({
        tableId: table.id,
        tableNumber: table.number,
        sessionId: "",
        seat: { table_id: table.id, table_number: table.number, party_size: party, seat_key: crypto.randomUUID() },
      });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/staff/seat-table", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ restaurant_id: restaurantId, table_id: table.id, party_size: party }),
      });
      const json = await res.json().catch(() => null);
      if (res.status === 201 && json?.session?.id) {
        onChanged();
        onPick({ tableId: table.id, tableNumber: table.number, sessionId: json.session.id });
        return;
      }
      if (res.status === 409) {
        onChanged();
        setSeating(null);
        setError(`Table ${table.number} was just taken. Pick it again to add to that party, or choose another.`);
      } else if (res.status === 401) {
        setError("You were logged out. Please log in again.");
      } else {
        setError("Could not seat the table. Try again.");
      }
    } catch {
      setError("Network problem. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (seating) {
    return (
      <Modal title={`Seat table ${seating.number}`} onClose={onClose}>
        <div className="space-y-5 px-5 py-5">
          {offline && (
            <p className="rounded-xl bg-highlight/10 px-3 py-2 text-xs">
              Offline: this table opens on this device only. Other devices see it after the internet is back.
            </p>
          )}
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold">How many people?</p>
              <p className="mt-0.5 text-xs text-ink-faint">This table seats {seating.seats}.</p>
            </div>
            <Stepper label="Party size" value={party} max={seating.seats} onChange={setParty} />
          </div>
          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
        <div className="flex shrink-0 gap-3 border-t border-line px-5 py-4">
          <Button size="lg" onClick={() => { setSeating(null); setError(null); }} disabled={busy}>
            Back
          </Button>
          <Button variant="primary" size="lg" className="flex-1" onClick={() => seat(seating)} disabled={busy}>
            {busy ? "Seating..." : offline ? "Seat on this device" : "Seat and choose"}
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Choose table" onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {error && <ErrorNote>{error}</ErrorNote>}
        {tables.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink-faint">This restaurant has no tables set up yet.</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {tables.map((t) => {
              const occupied = t.sessionId !== null;
              const local = offline ? (t.local ?? null) : null;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-pressed={selectedId === t.id}
                    onClick={() => {
                      setError(null);
                      if (local) onPick({ tableId: t.id, tableNumber: t.number, sessionId: "", seat: local.seat });
                      else if (occupied) onPickBusy(t);
                      else {
                        setParty(Math.min(2, t.seats));
                        setSeating(t);
                      }
                    }}
                    className={cn(
                      "flex min-h-24 w-full flex-col items-start justify-between gap-2 rounded-2xl border p-3 text-left transition-colors duration-200",
                      selectedId === t.id ? "border-brand-line bg-brand-tint" : "border-line bg-raised hover:border-line-strong",
                      local && "border-dashed border-highlight",
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="text-lg font-bold">{t.number}</span>
                      <span className="flex items-center gap-1 text-xs text-ink-faint">
                        <Users size={13} aria-hidden />
                        {occupied ? `${t.partySize}/${t.seats}` : local ? `${local.seat.party_size}/${t.seats}` : t.seats}
                      </span>
                    </span>
                    <Badge tone={occupied || local ? "preparing" : "ready"} dot>
                      {local
                        ? `${localTableLabel(local)} · ${formatMoney(local.total, currency)}`
                        : t.busy
                          ? busyLabel(t.busy.bill, t.busy.minutes, (n) => formatMoney(n, currency))
                          : occupied
                            ? "Busy"
                            : "Free"}
                    </Badge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs leading-relaxed text-ink-faint">
          {offline
            ? "Offline: a free table is seated on this device only (\"not synced\"). A table seated before the internet went down takes a separate bill. If someone else opened the same table meanwhile, staff choose later: add to that bill or another table."
            : "A free table asks for the party size and seats them. A busy table lets you add items to the running bill, or start a separate bill."}
        </p>
      </div>
    </Modal>
  );
}

export type SentOrder = {
  orderId: string;
  orderNumber: string;
  total: number;
  where: string;
  /** Items were added to a running bill: the id of that items_added event (for the ADDITION kitchen ticket). */
  additionEventId?: string | null;
};

/** The "order sent" message. The total shown is the one the server saved. */
export function SentDialog({
  order,
  currency,
  onClose,
  onTakePayment,
}: {
  order: SentOrder;
  currency: string;
  onClose: () => void;
  onTakePayment: () => void;
}) {
  return (
    <Modal title={order.additionEventId ? "Items added" : "Sent to kitchen"} onClose={onClose}>
      <div className="flex flex-col items-center px-5 py-8 text-center">
        <span className="flex size-16 items-center justify-center rounded-full border border-status-ready/30 bg-status-ready/12 text-status-ready">
          <CircleCheck size={32} aria-hidden />
        </span>
        <p className="mt-5 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">{order.additionEventId ? "Bill" : "Order number"}</p>
        <p className="mt-1 font-display text-5xl font-semibold tracking-tight tabular-nums">{order.orderNumber}</p>
        <p className="mt-3 text-sm text-ink-muted">
          {order.where} · <span className="font-semibold tabular-nums text-ink">{formatMoney(order.total, currency)}</span>
        </p>
      </div>
      <PrintButtons orderId={order.orderId} kotEventId={order.additionEventId} className="shrink-0 px-5 pb-3" />
      <div className="flex shrink-0 gap-3 border-t border-line px-5 py-4">
        <Link
          href="/dashboard/orders"
          className="inline-flex min-h-12 items-center justify-center rounded-xl border border-line bg-raised px-5 text-base font-semibold transition-colors duration-200 hover:border-line-strong"
        >
          View orders
        </Link>
        <Button size="lg" onClick={onClose}>
          New order
        </Button>
        <Button variant="primary" size="lg" className="flex-1" onClick={onTakePayment}>
          Take payment
        </Button>
      </div>
    </Modal>
  );
}

/** What to do when a BUSY table is chosen: add to its running bill (the default), a separate bill, or another table. */
export function BusyTableDialog({
  table,
  currency,
  onAddToBill,
  onSeparate,
  onChooseOther,
  onClose,
}: {
  table: PosTable;
  currency: string;
  /** Items will be added to this running order. */
  onAddToBill: (order: PosOrder) => void;
  /** A separate bill on the same table; `existing` = the running bill it stays apart from (logged in order_events). */
  onSeparate: (existing: PosOrder | null) => void;
  onChooseOther: () => void;
  onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const orders = table.busy?.orders ?? [];
  const addable = addableOrders(orders);
  const money = (n: number) => formatMoney(n, currency);

  if (confirming) {
    return (
      <Modal title="Separate bill?" onClose={onClose}>
        <div className="space-y-3 px-5 py-5 text-sm leading-relaxed">
          <p>
            Table {table.number} already has a running bill{addable.length === 1 ? ` (${addable[0].number})` : ""}. A separate bill means the guests will have{" "}
            <strong>two bills</strong>: this new order will not be added to the old one.
          </p>
          <p className="text-ink-muted">To keep one bill for the table, go back and add the items to the running bill.</p>
        </div>
        <div className="flex shrink-0 gap-3 border-t border-line px-5 py-4">
          <Button size="lg" onClick={() => setConfirming(false)}>
            Back
          </Button>
          <Button variant="primary" size="lg" className="flex-1" onClick={() => onSeparate(addable[0] ?? null)}>
            Yes, separate bill
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Table ${table.number} is busy`} onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-5">
        {table.busy && <p className="text-sm text-ink-muted">{busyLabel(table.busy.bill, table.busy.minutes, money)}</p>}
        {addable.length > 0 ? (
          addable.map((o, i) => (
            <Button key={o.id} variant={i === 0 ? "primary" : "secondary"} size="lg" className="w-full justify-between!" onClick={() => onAddToBill(o)}>
              <span>Add items to this bill{addable.length > 1 ? ` · ${o.number}` : ""}</span>
              <span className="tabular-nums">{money(o.total)}</span>
            </Button>
          ))
        ) : (
          <p className="rounded-xl border border-line bg-raised px-3.5 py-3 text-sm text-ink-muted">
            This table has no open bill to add to (it is paid, closed or empty). A new bill will be started.
          </p>
        )}
        {addable.length > 0 ? (
          <Button size="lg" className="w-full" onClick={() => setConfirming(true)}>
            Start a separate bill
          </Button>
        ) : (
          <Button variant="primary" size="lg" className="w-full" onClick={() => onSeparate(null)}>
            Start a new bill
          </Button>
        )}
        <Button size="lg" variant="ghost" className="w-full" onClick={onChooseOther}>
          Choose another table
        </Button>
      </div>
    </Modal>
  );
}
