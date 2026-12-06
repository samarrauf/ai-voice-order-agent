import { Suspense } from "react";
import { CircleAlert } from "lucide-react";
import { requireStaffPage } from "@/lib/staff-page";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { deliveryModeOf } from "@/lib/delivery";
import { activeDeliveryAreas } from "@/lib/staff-delivery";
import { supabaseAdmin } from "@/lib/supabase/server";
import { Card, EmptyState, Skeleton } from "@/components/ui";
import { tableForPos } from "@/lib/tables";
import { loadFloor, type Floor } from "@/lib/tables-data";
import { PosTerminal } from "./pos-terminal";
import type { PosCategory, PosTable } from "./pos-types";
import { loadPosMenu } from "@/lib/pos-menu-data";

// POS terminal: one screen where staff build a walk-in (dine-in) or takeaway
// order. This server part loads the menu (lib/pos-menu-data.ts) and the tables in parallel
// queries and hands them to the interactive screen (./pos-terminal.tsx).

async function Pos({ tableParam }: { tableParam?: string }) {
  // The restaurant always comes from the login session.
  const rid = (await requireStaffPage()).restaurantId;
  const [restaurantRes, menu, floor, areasRes] = await Promise.all([
    supabaseAdmin.from("restaurants").select("currency, delivery_mode").eq("id", rid).maybeSingle(),
    loadPosMenu(rid),
    // Live state of every table (seated, running bill, minutes, orders): the same loader as the Tables page.
    loadFloor(rid).catch((e) => ({ error: e as unknown })),
    activeDeliveryAreas(rid).order("label"),
  ]);

  const error =
    restaurantRes.error ?? (menu.ok ? null : menu.error) ?? ("error" in floor ? floor.error : null) ?? areasRes.error;
  if (error) {
    console.error("pos: failed to load", error);
    return (
      <Card>
        <EmptyState
          className="min-h-64"
          icon={<CircleAlert size={20} />}
          title="Could not load the menu"
          message="Please refresh the page. If it keeps happening, check the internet connection."
        />
      </Card>
    );
  }

  const categories: PosCategory[] = menu.ok ? menu.categories : [];

  // loadFloor already sorts naturally (T2 before T10); a table that is switched off is not offered.
  const tables: PosTable[] = (floor as Floor).tables
    .filter((t) => t.isActive)
    .map((t) => ({
      id: t.id,
      number: t.number,
      seats: t.seats,
      sessionId: t.session?.id ?? null,
      partySize: t.session?.partySize ?? null,
      busy: t.session
        ? {
            bill: t.session.bill,
            minutes: t.session.minutes,
            orders: t.session.orders.map((o) => ({ id: o.id, number: o.number, total: o.total, status: o.status, paidAmount: o.paidAmount })),
          }
        : null,
    }));

  return (
    <PosTerminal
      restaurantId={rid}
      currency={restaurantRes.data?.currency ?? DEFAULT_CURRENCY}
      deliveryMode={deliveryModeOf(restaurantRes.data?.delivery_mode)}
      deliveryAreas={(areasRes.data ?? []).map((a) => a.label)}
      categories={categories}
      tables={tables}
      initialTable={tableForPos(tables, tableParam)}
    />
  );
}

/** Shown while the menu loads: the same two-part shape as the real screen. */
function PosSkeleton() {
  return (
    <div role="status" aria-label="Loading the order screen" className="md:grid md:grid-cols-[minmax(0,1fr)_340px] md:gap-5 lg:grid-cols-[minmax(0,1fr)_400px]">
      <div>
        <Skeleton className="h-12 w-full rounded-xl" />
        <div className="mt-4 flex gap-2 overflow-hidden">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-11 w-24 shrink-0 rounded-full" />
          ))}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 9 }, (_, i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      </div>
      <Skeleton className="hidden h-96 rounded-2xl md:block" />
    </div>
  );
}

export default async function PosPage({ searchParams }: { searchParams: Promise<{ table?: string | string[] }> }) {
  const { table } = await searchParams;
  return (
    <Suspense fallback={<PosSkeleton />}>
      <Pos tableParam={typeof table === "string" ? table : undefined} />
    </Suspense>
  );
}
