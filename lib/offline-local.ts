// P10b: what THIS device believes while offline, worked out from the server copy (snapshot,
// refreshed while online) plus the entries still waiting in this device's queue. Pure: no React,
// no IndexedDB. Other devices never see these local changes until they are sent; the UI says so.

import type { OfflineOrderEntry, OfflineSeat, QueueEntry } from "@/lib/offline-queue";

/** The open shift as the server last told this device (null = none open then). */
export type SnapshotShift = { id: string; openedAt: string } | null;

export type LocalShift = {
  /** Is a shift open, as far as this device knows? */
  open: boolean;
  /** The server id of that shift (null when it was opened offline and not sent yet). */
  shiftId: string | null;
  /** The key of the offline shift open that is still waiting (a close refers to it). */
  openKey: string | null;
  /** A shift open/close taken on this device is still waiting to be sent. */
  unsentChange: boolean;
};

const byTime = (a: QueueEntry, b: QueueEntry) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key);

/** The server's shift, then this device's unsent opens/closes on top, oldest first. */
export function localShiftState(server: SnapshotShift, entries: readonly QueueEntry[]): LocalShift {
  const state: LocalShift = { open: !!server, shiftId: server?.id ?? null, openKey: null, unsentChange: false };
  for (const e of [...entries].sort(byTime)) {
    if (e.kind !== "shift" || e.status !== "pending") continue;
    state.unsentChange = true;
    if (e.action === "open") {
      state.open = true;
      state.shiftId = null;
      state.openKey = e.key;
    } else {
      state.open = false;
      state.shiftId = null;
      state.openKey = null;
    }
  }
  return state;
}

/** Offline, a new order is blocked when the restaurant requires a shift and none is open here. */
export function shiftBlocksOrders(requireShift: boolean, shift: LocalShift): boolean {
  return requireShift && !shift.open;
}

/** Orders still waiting on this device for a table seated offline. */
const unsentSeated = (entries: readonly QueueEntry[]) =>
  entries.filter((e): e is OfflineOrderEntry => e.kind === "order" && e.status === "pending" && !!e.order.seat);

export type LocalTableState = {
  seat: OfflineSeat;
  /** Unsent bills on this table from this device. */
  orders: number;
  total: number;
};

/** Tables this device opened offline (not on the server yet), by table id. */
export function localTableStates(entries: readonly QueueEntry[]): Map<string, LocalTableState> {
  const map = new Map<string, LocalTableState>();
  for (const e of [...unsentSeated(entries)].sort(byTime)) {
    const seat = e.order.seat!;
    const cur = map.get(seat.table_id);
    if (cur) {
      cur.orders += 1;
      cur.total = Math.round((cur.total + e.bill.total) * 100) / 100;
    } else {
      map.set(seat.table_id, { seat, orders: 1, total: e.bill.total });
    }
  }
  return map;
}

/**
 * Where new items for a table opened on this device go: the unsent bill of that seating that has
 * no payment yet (items are added to it), or null (a new bill on the same seating).
 */
export function appendTarget(entries: readonly QueueEntry[], seatKey: string): OfflineOrderEntry | null {
  const open = unsentSeated(entries)
    .filter((e) => e.order.seat!.seat_key === seatKey && e.payments.length === 0)
    .sort(byTime);
  return open.at(-1) ?? null;
}

/** The label on a table card / banner for a table opened on this device only. */
export function localTableLabel(state: LocalTableState): string {
  return `Open on this device · not synced${state.orders > 1 ? ` · ${state.orders} bills` : ""}`;
}
