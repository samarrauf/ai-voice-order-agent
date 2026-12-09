import { requireCapabilityPage } from "@/lib/staff-page";
import { ErrorState, PageHeader } from "@/components/ui";
import { loadInbox, type Inbox } from "@/lib/online-inbox-server";
import { OnlineInbox } from "./online-inbox";

// D2: website orders waiting for staff (capability handle_online_orders: owner, manager, staff).
// The restaurant comes from the login session. The page polls /api/staff/online-orders for updates.
export default async function OnlineOrdersPage() {
  const { restaurantId, role } = await requireCapabilityPage("handle_online_orders");
  let inbox: Inbox;
  try {
    inbox = await loadInbox(restaurantId);
  } catch (error) {
    console.error("dashboard: failed to load online orders", error);
    return (
      <div className="anim-rise">
        <PageHeader title="Online Orders" />
        <ErrorState title="Could not load online orders" />
      </div>
    );
  }
  return (
    <OnlineInbox
      initial={inbox}
      restaurantId={restaurantId}
      role={role}
      serverNow={new Date().toISOString()}
    />
  );
}
