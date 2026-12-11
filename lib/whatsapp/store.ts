import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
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
};
