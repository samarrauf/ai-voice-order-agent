import { requireCapabilityPage } from "@/lib/staff-page";
import { supabaseAdmin } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui";
import { ConversationsView } from "./conversations-view";

// Conversations: WhatsApp chats (W1b). The chats themselves are loaded by the view from
// /api/staff/whatsapp, which takes the restaurant from the login session.

export default async function ConversationsPage() {
  const staff = await requireCapabilityPage("handle_conversations");
  const { data } = await supabaseAdmin.from("restaurants").select("timezone").eq("id", staff.restaurantId).maybeSingle();
  return (
    <div className="anim-rise">
      <PageHeader title="Conversations" subtitle="WhatsApp chats: jab customer ko insan chahiye, jawab yahin se dein." />
      <ConversationsView timeZone={data?.timezone || "Europe/London"} />
    </div>
  );
}
