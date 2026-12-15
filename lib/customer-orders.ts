import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";

// W1b: a customer's past orders by phone, for the link from a WhatsApp chat. Always one restaurant.
// Numbers are compared by their last 10 digits, so "923001234567", "+92 300 1234567" and
// "03001234567" are the same customer (same rule as lib/order-lookup.ts).

export const phoneKey = (raw: string | null | undefined) => (raw ?? "").replace(/\D/g, "").slice(-10);

export type CustomerOrder = { id: string; order_number: string; created_at: string; status: string; total: number; customer_name: string | null };

export async function ordersByPhone(restaurantId: string, phone: string): Promise<CustomerOrder[]> {
  const key = phoneKey(phone);
  if (key.length < 10) return [];
  const { data, error } = await supabaseAdmin
    .from("orders")
    .select("id, order_number, created_at, status, total, customer_name, customer_phone")
    .eq("restaurant_id", restaurantId)
    // Wildcards between the digits, because numbers are stored with spaces or dashes too.
    .ilike("customer_phone", `%${key.split("").join("%")}%`)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("customer orders load failed");
  return data.filter((o) => phoneKey(o.customer_phone) === key).slice(0, 50).map((o) => ({ ...o, total: Number(o.total) }));
}
