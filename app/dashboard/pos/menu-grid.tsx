"use client";

import { memo, type CSSProperties } from "react";
import { Plus, SlidersHorizontal } from "lucide-react";
import { formatMoney } from "@/lib/money";
import type { PosCategory, PosItem } from "./pos-types";

// The menu tiles. Memoised on purpose: a tap changes only the cart, so a long menu is not
// drawn again. No blur and no animation on tiles (many of them, on slow tills).

export const MenuGrid = memo(function MenuGrid({
  categories,
  currency,
  onTap,
}: {
  categories: (PosCategory & { tint: string })[];
  currency: string;
  /** Must be stable (useCallback), or the memo is useless. */
  onTap: (item: PosItem) => void;
}) {
  return categories.map((c) => (
    <section key={c.id} className="pos-section mt-5" style={{ "--tile": c.tint } as CSSProperties}>
      <h2 className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">{c.name}</h2>
      <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {c.items.map((item) => {
          const hasChoices = item.sizes.length > 0 || item.optionGroups.length > 0;
          return (
            <li key={item.id} className="flex min-w-0">
              <button
                type="button"
                disabled={!item.available}
                onClick={() => onTap(item)}
                className="pos-tile flex min-h-28 w-full flex-col overflow-hidden rounded-2xl border text-left active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100"
              >
                {item.imageUrl && (
                  // A photo that cannot load (offline) just disappears; the name is always there.
                  // eslint-disable-next-line @next/next/no-img-element -- small public thumbnails from our own bucket
                  <img
                    src={item.imageUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={(e) => (e.currentTarget.style.display = "none")}
                    className="h-24 w-full object-cover"
                  />
                )}
                <span className="flex w-full flex-1 flex-col justify-between gap-3 p-3.5">
                  <span className="line-clamp-2 text-[15px] font-semibold leading-snug">{item.name}</span>
                  <span className="flex w-full items-end justify-between gap-2">
                    <span className="text-sm tabular-nums text-ink-muted">
                      {!item.available ? (
                        "Unavailable"
                      ) : (
                        <>
                          {item.sizes.length > 1 && <span className="mr-1 text-ink-faint">from</span>}
                          <span className="font-bold text-[color-mix(in_oklab,var(--color-highlight-ink),white_20%)]">
                            {formatMoney(item.sizes.length > 1 ? Math.min(...item.sizes.map((s) => s.price)) : item.price, currency)}
                          </span>
                        </>
                      )}
                    </span>
                    {item.available && (
                      <span className="pos-tile-icon flex size-8 shrink-0 items-center justify-center rounded-full">
                        {hasChoices ? <SlidersHorizontal size={15} aria-hidden /> : <Plus size={17} aria-hidden />}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  ));
});
