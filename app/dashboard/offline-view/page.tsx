import { Suspense } from "react";
import { requireStaffPage } from "@/lib/staff-page";
import { OfflineView } from "./offline-view";

// P10c: the page the service worker opens when Reports, Bookings or the Menu are asked for offline.
// It carries NO data: the client shows the last copy kept in this browser (IndexedDB), for this
// restaurant and this login only. Online it just points back to the live page.

export default async function OfflineViewPage() {
  const staff = await requireStaffPage();
  return (
    <Suspense fallback={null}>
      <OfflineView restaurantId={staff.restaurantId} userId={staff.staffId} role={staff.role} />
    </Suspense>
  );
}
