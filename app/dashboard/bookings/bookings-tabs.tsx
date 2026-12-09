"use client";

import Link from "next/link";
import { cn } from "@/components/ui";
import { useEventEnquiriesAlert } from "../event-enquiries-alert";

// D4b: the two tabs of the Bookings page. "Table bookings" is the page exactly as it was.
export function BookingsTabs({ active }: { active: "tables" | "events" }) {
  const count = useEventEnquiriesAlert()?.count ?? 0;
  const tab = (isActive: boolean) =>
    cn(
      "inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors",
      isActive ? "bg-brand text-on-brand" : "text-ink-muted hover:bg-ink/5 hover:text-ink",
    );
  return (
    <nav aria-label="Bookings sections" className="mb-5 flex w-fit max-w-full gap-1 overflow-x-auto rounded-full border border-line-strong bg-raised/60 p-1.5">
      <Link href="/dashboard/bookings" aria-current={active === "tables" ? "page" : undefined} className={tab(active === "tables")}>
        Table bookings
      </Link>
      <Link href="/dashboard/bookings?tab=events" aria-current={active === "events" ? "page" : undefined} className={tab(active === "events")}>
        Event enquiries
        {count > 0 && (
          <span aria-label={`${count} new`} className="grid min-w-5 place-items-center rounded-full bg-highlight px-1 text-[0.65rem] font-bold leading-4 text-on-highlight tabular-nums">
            {count}
          </span>
        )}
      </Link>
    </nav>
  );
}
