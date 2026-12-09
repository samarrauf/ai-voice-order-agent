import { cacheLife } from "next/cache";
import { SITE_SLUG } from "@/lib/hosts";
import { loadSiteRestaurant } from "@/lib/event-enquiry-server";

// D4b: is the event enquiry form switched on? Next caches the database read for 30 seconds, so the Events
// page stays fast and a Settings change shows within about half a minute. Any problem answers "off"
// (the form stays closed), never an error page. The API checks the switch again on every send.

export async function getEventFormState(): Promise<{ enabled: boolean; timeZone: string }> {
  "use cache";
  cacheLife({ revalidate: 30 });
  const found = await loadSiteRestaurant(SITE_SLUG);
  return found.ok ? { enabled: found.restaurant.enabled, timeZone: found.restaurant.timezone } : { enabled: false, timeZone: "Asia/Karachi" };
}
