import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { HANDOFF_FROM, type ChatState } from "./chat-state";
import type { WhatsAppStore } from "./handler";

/** Supabase-backed store (service role: these tables have RLS on and no policies). */
export const supabaseStore: WhatsAppStore = {
  async findNumber(phoneNumberId) {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_numbers").select("restaurant_id, active").eq("phone_number_id", phoneNumberId).maybeSingle();
    if (error) throw new Error("whatsapp_numbers lookup failed");
    return data ?? null;
  },
  async agentEnabled(restaurantId) {
    const { data, error } = await supabaseAdmin
      .from("restaurants").select("whatsapp_agent_enabled").eq("id", restaurantId).maybeSingle();
    if (error) throw new Error("restaurant flag lookup failed");
    return data?.whatsapp_agent_enabled === true;
  },
  async insertMessage(row) {
    const { error } = await supabaseAdmin.from("whatsapp_messages").insert(row);
    if (!error) return "inserted";
    if (error.code === "23505") return "duplicate";
    throw new Error("whatsapp_messages insert failed");
  },
  async updateStatus({ restaurantId, phoneNumberId, waMessageId, status, error }) {
    const { error: e } = await supabaseAdmin
      .from("whatsapp_messages").update({ status, error })
      .eq("wa_message_id", waMessageId).eq("restaurant_id", restaurantId)
      .eq("phone_number_id", phoneNumberId).eq("direction", "out");
    if (e) throw new Error("whatsapp status update failed");
  },
  async touchInbound(c) {
    const key = { restaurant_id: c.restaurant_id, contact_phone: c.contact_phone };
    const created = await supabaseAdmin
      .from("whatsapp_chats")
      .upsert({ ...key, phone_number_id: c.phone_number_id }, { onConflict: "restaurant_id,contact_phone", ignoreDuplicates: true });
    if (created.error) throw new Error("whatsapp chat create failed");
    // A closed chat reopens with Leo.
    const reopened = await supabaseAdmin
      .from("whatsapp_chats").update({ state: "leo", handoff_reason: null, handoff_at: null }).match(key).eq("state", "closed");
    if (reopened.error) throw new Error("whatsapp chat reopen failed");
    const { data, error } = await supabaseAdmin
      .from("whatsapp_chats")
      .update({
        phone_number_id: c.phone_number_id,
        ...(c.contact_name ? { contact_name: c.contact_name } : {}),
        last_inbound_at: c.at,
        last_message_at: new Date().toISOString(),
        last_message_preview: c.preview,
        last_message_sender: "customer",
      })
      .match(key).select("state").single();
    if (error) throw new Error("whatsapp chat update failed");
    return data.state as ChatState;
  },
  async startHandoff(restaurantId, phone, reason, at) {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_chats")
      .update({ state: "human_needed", handoff_reason: reason, handoff_at: at, lead_type: "followup" })
      .eq("restaurant_id", restaurantId).eq("contact_phone", phone).in("state", [...HANDOFF_FROM])
      .select("id");
    if (error) throw new Error("whatsapp handoff failed");
    return (data?.length ?? 0) > 0;
  },
  async noteOutbound(restaurantId, phone, preview, sender, at) {
    const { error } = await supabaseAdmin
      .from("whatsapp_chats")
      .update({ last_message_at: at, last_message_preview: preview.slice(0, 160), last_message_sender: sender })
      .eq("restaurant_id", restaurantId).eq("contact_phone", phone);
    if (error) throw new Error("whatsapp chat note failed");
  },
};
