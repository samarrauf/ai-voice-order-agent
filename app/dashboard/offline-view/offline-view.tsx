"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CloudOff, Lock } from "lucide-react";
import { Badge, Card, EmptyState, GlassCard, PageHeader } from "@/components/ui";
import type { StaffRole } from "@/lib/permissions";
import { formatMoney } from "@/lib/money";
import { idbAvailable, idbReadStore, loadSnapshot } from "@/lib/offline-idb";
import type { OfflineSnapshot } from "@/lib/offline-pricing";
import {
  NEEDS_INTERNET,
  canReadOffline,
  loadRead,
  offlineLabel,
  offlineTime,
  unsyncedTodayTotals,
  upcomingBookings,
  type BookingsCache,
  type ReadViewer,
  type ReportsCache,
} from "@/lib/offline-read-cache";
import { useOffline } from "../offline/offline-provider";
import { DailyCard, HourlyCard, KpiGrid, PaymentsCard, SourcesCard, TopItemsCard, TypesCard, UnpaidCard } from "../reports/reports-parts";

// P10c: READ-ONLY copies of Reports, Bookings and the Menu. Nothing here writes or creates data:
// every change button is replaced by "Internet chahiye".

type Kind = "reports" | "bookings" | "menu";
const LIVE: Record<Kind, string> = { reports: "/dashboard/reports", bookings: "/dashboard/bookings", menu: "/dashboard/menu" };
const TITLES: Record<Kind, string> = { reports: "Reports", bookings: "Bookings", menu: "Menu" };

function OfflineNote({ label }: { label: string }) {
  return (
    <div role="status" className="flex items-center gap-2.5 rounded-2xl bg-highlight/20 px-4 py-3 text-sm font-semibold text-ink">
      <CloudOff size={16} aria-hidden className="shrink-0" />
      <span>{label}</span>
    </div>
  );
}

function NeedsInternet({ what }: { what: string }) {
  return (
    <GlassCard variant="flat" className="flex items-center gap-2.5 p-4 text-sm text-ink-muted">
      <Lock size={16} aria-hidden className="shrink-0" />
      <span>
        {what}: <strong className="text-ink">{NEEDS_INTERNET}</strong>
      </span>
    </GlassCard>
  );
}

function NoCopy({ kind }: { kind: Kind }) {
  return (
    <Card>
      <EmptyState className="min-h-64" icon={<CloudOff size={20} />} title="No saved copy yet" message={`Open ${TITLES[kind]} once while online; the copy is kept for offline.`} />
    </Card>
  );
}

export function OfflineView({ restaurantId, userId, role }: { restaurantId: string; userId: string; role: StaffRole }) {
  const raw = useSearchParams().get("v");
  const kind: Kind = raw === "bookings" || raw === "menu" ? raw : "reports";
  const off = useOffline();
  const online = off?.online ?? false;

  return (
    <div className="grid gap-4">
      <PageHeader title={TITLES[kind]} subtitle="Read only copy" />
      {online && (
        <GlassCard variant="flat" className="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span>You are online again.</span>
          {/* A full page load: the live page, not this copy. */}
          <a href={LIVE[kind]} className="rounded-full bg-brand px-4 py-1.5 text-xs font-bold text-on-brand">
            Open the live {TITLES[kind]}
          </a>
        </GlassCard>
      )}
      {!canReadOffline(kind, role) ? (
        <NoCopy kind={kind} />
      ) : kind === "reports" ? (
        <ReportsView viewer={{ restaurantId, userId, role }} />
      ) : kind === "bookings" ? (
        <BookingsView viewer={{ restaurantId, userId, role }} />
      ) : (
        <MenuView restaurantId={restaurantId} />
      )}
    </div>
  );
}

function useSaved<T>(load: () => Promise<T | null>): { done: boolean; value: T | null } {
  const [state, setState] = useState<{ done: boolean; value: T | null }>({ done: false, value: null });
  useEffect(() => {
    let alive = true;
    (idbAvailable() ? load() : Promise.resolve(null))
      .catch(() => null)
      .then((v) => alive && setState({ done: true, value: v }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return state;
}

function ReportsView({ viewer }: { viewer: ReadViewer }) {
  const off = useOffline();
  const saved = useSaved(() => loadRead(idbReadStore, "reports", viewer));
  if (!saved.done) return null;
  const entry = saved.value;
  if (!entry) return <NoCopy kind="reports" />;
  const { report, currency, timeZone }: ReportsCache = entry.data;
  const local = unsyncedTodayTotals(off?.entries ?? [], viewer.restaurantId, timeZone);
  return (
    <>
      <OfflineNote label={offlineLabel(entry.savedAt, timeZone)} />
      <p className="text-sm text-ink-muted">
        Report of {report.period.fromDate === report.period.toDate ? report.period.fromDate : `${report.period.fromDate} to ${report.period.toDate}`} (today, as saved).
      </p>
      <GlassCard variant="flat" className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm">
        <span className="font-semibold">Offline orders on this device today, not synced yet</span>
        <span className="tabular-nums">
          {local.count} {local.count === 1 ? "order" : "orders"} · {formatMoney(local.totalPence / 100, currency)} <Badge>abhi sync hona baqi</Badge>
        </span>
      </GlassCard>
      <KpiGrid report={report} currency={currency} />
      <NeedsInternet what="Cost and profit" />
      <div className="grid gap-4 lg:grid-cols-2">
        <HourlyCard report={report} currency={currency} i={7} />
        <DailyCard report={report} currency={currency} i={8} />
      </div>
      <div className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <TopItemsCard report={report} currency={currency} i={9} />
        </div>
        <div className="lg:col-span-5">
          <PaymentsCard report={report} currency={currency} i={10} />
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <SourcesCard report={report} currency={currency} i={11} />
        <TypesCard report={report} currency={currency} i={12} />
      </div>
      <UnpaidCard report={report} currency={currency} timeZone={timeZone} i={13} />
    </>
  );
}

function BookingsView({ viewer }: { viewer: ReadViewer }) {
  const off = useOffline();
  const saved = useSaved(() => loadRead(idbReadStore, "bookings", viewer));
  if (!saved.done) return null;
  const entry = saved.value;
  if (!entry) return <NoCopy kind="bookings" />;
  const { today, bookings }: BookingsCache = entry.data;
  const zone = off?.snapshot?.timeZone ?? null;
  const rows = upcomingBookings(bookings, today);
  const dates = [...new Set(rows.map((b) => b.date))];
  return (
    <>
      <OfflineNote label={offlineLabel(entry.savedAt, zone)} />
      <NeedsInternet what="New booking, change, cancel, seat" />
      {rows.length === 0 ? (
        <Card>
          <EmptyState className="min-h-40" icon={<CloudOff size={20} />} title="No bookings today or later" message="This is the last saved list." />
        </Card>
      ) : (
        dates.map((d) => (
          <section key={d} className="grid gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">{d === today ? `Today · ${d}` : d}</h2>
            {rows
              .filter((b) => b.date === d)
              .map((b) => (
                <GlassCard key={b.id} variant="flat" className="flex flex-wrap items-center gap-x-4 gap-y-1 p-4 text-sm">
                  <span className="font-bold tabular-nums">{b.time}</span>
                  <span className="font-semibold">{b.name}</span>
                  <span className="text-ink-muted">party of {b.party_size}</span>
                  <span className="text-ink-muted">{b.table_number ? `table ${b.table_number}` : "no table yet"}</span>
                  {b.phone && <span className="text-ink-muted">{b.phone}</span>}
                  <Badge>{b.status}</Badge>
                  <span className="text-xs text-ink-faint">{b.reference}</span>
                  {b.menu_preferences && <span className="basis-full text-xs text-ink-muted">{b.menu_preferences}</span>}
                </GlassCard>
              ))}
          </section>
        ))
      )}
    </>
  );
}

function MenuView({ restaurantId }: { restaurantId: string }) {
  const off = useOffline();
  // The POS menu copy (B8): prices and names only, never a cost.
  const saved = useSaved<OfflineSnapshot>(() => loadSnapshot(restaurantId));
  const snap = off?.snapshot ?? saved.value;
  if (!snap) return saved.done ? <NoCopy kind="menu" /> : null;
  return (
    <>
      <OfflineNote label={offlineLabel(snap.fetchedAt, snap.timeZone)} />
      <NeedsInternet what="Changing prices, items, photos or availability" />
      {snap.categories.map((c) => (
        <section key={c.id} className="grid gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">{c.name}</h2>
          <GlassCard variant="flat" className="divide-y divide-line p-0 text-sm">
            {c.items.map((it) => (
              <div key={it.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                <span className="font-semibold">{it.name}</span>
                {!it.available && <Badge>unavailable</Badge>}
                <span className="ml-auto tabular-nums text-ink-muted">
                  {it.sizes.length > 1 ? it.sizes.map((s) => `${s.name} ${formatMoney(s.price, snap.currency)}`).join(" · ") : formatMoney(it.price, snap.currency)}
                </span>
              </div>
            ))}
          </GlassCard>
        </section>
      ))}
      <p className="text-xs text-ink-faint">Saved {offlineTime(snap.fetchedAt, snap.timeZone)}</p>
    </>
  );
}
