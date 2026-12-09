"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { formatMoney } from "@/lib/money";
import {
  addLine,
  browserStorage,
  flagLines,
  itemCount,
  loadCart,
  markMissing,
  orderingBlock,
  pounds,
  removeLine,
  saveCart,
  setNote as setLineNote,
  setQty as setLineQty,
  subtotalPence,
  type CartInput,
  type CartLine,
  type Failure,
  type ItemChoice,
  type OrderOptions,
  type StorageLike,
} from "@/lib/web-order";
import "./order.css";

// The website cart (D4). One provider around the menu holds: the cart (saved in the browser per restaurant; if the
// browser blocks storage the cart simply stays in memory), the checkout options from /api/public/order-options, and
// which dialog is open. Prices shown here are only a preview: the server works out the real ones.

type OrderContext = {
  slug: string;
  options: OrderOptions | null;
  /** The options could not be loaded (network): the Add buttons stay hidden and the page works as a plain menu. */
  optionsFailed: boolean;
  /** Plain reason why ordering is off right now, or null. */
  block: string | null;
  lines: CartLine[];
  count: number;
  subtotal: number;
  fmt: (pence: number) => string;
  add: (input: CartInput) => void;
  setQty: (key: string, qty: number) => void;
  remove: (key: string) => void;
  setNote: (key: string, note: string) => void;
  clear: () => void;
  flag: (f: Failure) => void;
  refresh: () => Promise<void>;
  cartOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
  itemDialog: ItemChoice | null;
  openItem: (c: ItemChoice) => void;
  closeItem: () => void;
  /** A short sentence for screen readers ("Margherita added to cart"). */
  announcement: string;
};

async function fetchOptions(slug: string): Promise<OrderOptions | null> {
  try {
    const res = await fetch(`/api/public/order-options?slug=${encodeURIComponent(slug)}`, { cache: "no-store" });
    const json = (await res.json()) as OrderOptions;
    return res.ok && json.success ? json : null;
  } catch {
    return null;
  }
}

const Ctx = createContext<OrderContext | null>(null);

/** null when the page has no ordering (the menu then looks exactly as before). */
export const useOrder = () => useContext(Ctx);

export function OrderProvider({ slug, liveItemIds, children }: { slug: string; liveItemIds: string[]; children: React.ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>([]);
  const [options, setOptions] = useState<OrderOptions | null>(null);
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [itemDialog, setItemDialog] = useState<ItemChoice | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const storage = useRef<StorageLike | null>(null);
  // The saved cart is read once after the first render; nothing is written back before that (an empty first render must not wipe it).
  const [ready, setReady] = useState(false);
  const live = useMemo(() => new Set(liveItemIds), [liveItemIds]);

  // Read the saved cart once, after the page is in the browser (never during the server render).
  useEffect(() => {
    storage.current = browserStorage();
    setLines(markMissing(loadCart(storage.current, slug), live));
    setReady(true);
  }, [slug, live]);

  useEffect(() => {
    if (ready) saveCart(storage.current, slug, lines);
  }, [lines, slug, ready]);

  const refresh = useCallback(async () => {
    const result = await fetchOptions(slug);
    setOptions((cur) => result ?? cur);
    setOptionsFailed(!result);
  }, [slug]);

  useEffect(() => {
    let stop = false;
    void fetchOptions(slug).then((result) => {
      if (stop) return;
      setOptions((cur) => result ?? cur);
      setOptionsFailed(!result);
    });
    return () => {
      stop = true;
    };
  }, [slug]);

  const currency = options && options.enabled ? options.restaurant.currency : null;
  const fmt = useCallback((p: number) => formatMoney(pounds(p), currency ?? "PKR"), [currency]);

  const value = useMemo<OrderContext>(
    () => ({
      slug,
      options,
      optionsFailed,
      block: orderingBlock(options),
      lines,
      count: itemCount(lines),
      subtotal: subtotalPence(lines),
      fmt,
      add: (input) => {
        setLines((l) => addLine(l, input));
        setAnnouncement(`${input.name} added to your cart.`);
      },
      setQty: (key, qty) => setLines((l) => setLineQty(l, key, qty)),
      remove: (key) => setLines((l) => removeLine(l, key)),
      setNote: (key, note) => setLines((l) => setLineNote(l, key, note)),
      clear: () => setLines([]),
      flag: (f) => setLines((l) => flagLines(l, f)),
      refresh,
      cartOpen,
      openCart: () => setCartOpen(true),
      closeCart: () => setCartOpen(false),
      itemDialog,
      openItem: setItemDialog,
      closeItem: () => setItemDialog(null),
      announcement,
    }),
    [slug, options, optionsFailed, lines, fmt, refresh, cartOpen, itemDialog, announcement],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
