import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { checkEventDate, todayIn, type EnquiryAction, type EnquiryStatus } from "@/lib/event-enquiry";
import { normalizeOnlinePhone } from "@/lib/online-order";

// D4b server half. The restaurant is ALWAYS the login session's (staff side) or the host/slug's (website side).
// Status changes are one database function (migration 0041): row lock + transition check + audit row.

export type SiteRestaurant = { id: string; name: string; timezone: string; enabled: boolean };

/** The restaurant a public request means, with its event-enquiry switch. null = not found / lookup failed. */
export async function loadSiteRestaurant(slug: string): Promise<{ ok: true; restaurant: SiteRestaurant } | { ok: false; status: number; error: string }> {
  const { data, error } = await supabaseAdmin
    .from("restaurants")
    .select("id, name, timezone, online_event_enquiries_enabled")
    .eq("public_slug", slug)
    .maybeSingle();
  if (error) {
    console.error("event-enquiry: restaurant lookup failed", error);
    return { ok: false, status: 500, error: "something went wrong, please try again" };
  }
  if (!data) return { ok: false, status: 404, error: "restaurant not found" };
  return {
    ok: true,
    restaurant: {
      id: data.id as string,
      name: data.name as string,
      timezone: (data.timezone as string | null) || "Europe/London",
      enabled: data.online_event_enquiries_enabled === true,
    },
  };
}

export type EventEnquiry = {
  id: string;
  reference: string;
  name: string;
  phone: string;
  event_type: string;
  event_date: string;
  event_time: string | null;
  guests: number;
  message: string | null;
  status: EnquiryStatus;
  staff_note: string | null;
  decline_reason: string | null;
  handled_by_name: string | null;
  handled_at: string | null;
  created_at: string;
  /** Other confirmed events on the same date (soft warning). */
  same_date: string[];
};

export type EnquiryList = {
  restaurantName: string;
  timeZone: string;
  today: string;
  enabled: boolean;
  newCount: number;
  enquiries: EventEnquiry[];
};

const SELECT = `id, reference, name, phone, event_type, event_date, event_time, guests, message, status, staff_note,
  decline_reason, handled_by, handled_at, created_at`;
const LIMIT = 500;

type Row = Omit<EventEnquiry, "handled_by_name" | "same_date"> & { handled_by: string | null };

export async function loadEnquiries(rid: string): Promise<EnquiryList> {
  const [restaurant, rows] = await Promise.all([
    supabaseAdmin.from("restaurants").select("name, timezone, online_event_enquiries_enabled").eq("id", rid).maybeSingle(),
    supabaseAdmin.from("event_enquiries").select(SELECT).eq("restaurant_id", rid).order("created_at", { ascending: false }).limit(LIMIT),
  ]);
  if (restaurant.error) throw restaurant.error;
  if (rows.error) throw rows.error;
  const list = (rows.data ?? []) as unknown as Row[];

  const ids = [...new Set(list.map((r) => r.handled_by).filter((v): v is string => !!v))];
  const names = new Map<string, string>();
  if (ids.length) {
    const staff = await supabaseAdmin.from("staff_accounts").select("id, username").eq("restaurant_id", rid).in("id", ids);
    if (staff.error) throw staff.error;
    for (const s of staff.data ?? []) names.set(s.id as string, s.username as string);
  }

  const confirmedByDate = new Map<string, string[]>();
  for (const r of list) {
    if (r.status === "confirmed") confirmedByDate.set(r.event_date, [...(confirmedByDate.get(r.event_date) ?? []), r.reference]);
  }
  const timeZone = (restaurant.data?.timezone as string | null) || "Europe/London";
  const enquiries: EventEnquiry[] = list.map(({ handled_by, ...r }) => ({
    ...r,
    event_time: r.event_time ? String(r.event_time).slice(0, 5) : null,
    handled_by_name: handled_by ? (names.get(handled_by) ?? null) : null,
    same_date: (confirmedByDate.get(r.event_date) ?? []).filter((ref) => ref !== r.reference),
  }));
  return {
    restaurantName: (restaurant.data?.name as string | null) ?? "",
    timeZone,
    today: todayIn(timeZone),
    enabled: restaurant.data?.online_event_enquiries_enabled === true,
    newCount: enquiries.filter((e) => e.status === "new").length,
    enquiries,
  };
}

/** Only what the nav badge needs: how many enquiries are still 'new', and whether the switch is on. */
export async function loadEnquirySummary(rid: string): Promise<{ pending: number; enabled: boolean }> {
  const [count, restaurant] = await Promise.all([
    supabaseAdmin.from("event_enquiries").select("id", { count: "exact", head: true }).eq("restaurant_id", rid).eq("status", "new"),
    supabaseAdmin.from("restaurants").select("online_event_enquiries_enabled").eq("id", rid).maybeSingle(),
  ]);
  if (count.error) throw count.error;
  return { pending: count.count ?? 0, enabled: restaurant.data?.online_event_enquiries_enabled === true };
}

const ERRORS: Record<string, { status: number; error: string }> = {
  not_allowed: { status: 403, error: "this login cannot change this enquiry" },
  not_found: { status: 404, error: "enquiry not found" },
  bad_transition: { status: 409, error: "this enquiry was already updated, please refresh" },
  reason_required: { status: 400, error: "a reason is required to decline" },
  note_too_long: { status: 400, error: "the note is too long" },
  bad_action: { status: 400, error: "unknown action" },
};

export async function changeEnquiry(
  rid: string,
  staffId: string,
  id: string,
  action: EnquiryAction,
  note: string | null,
  reason: string | null,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data, error } = await supabaseAdmin.rpc("update_event_enquiry_tx", {
    p_restaurant_id: rid,
    p_staff_id: staffId,
    p_id: id,
    p_action: action,
    p_note: note,
    p_reason: reason,
  });
  if (error || !data) {
    console.error("event-enquiry: update failed", error);
    return { status: 500, body: { success: false, error: "could not save, please try again" } };
  }
  const result = data as { ok: boolean; error?: string; status?: string; reference?: string };
  if (!result.ok) {
    const known = ERRORS[result.error ?? ""] ?? { status: 500, error: "could not save, please try again" };
    return { status: known.status, body: { success: false, error: known.error } };
  }
  return { status: 200, body: { success: true, status: result.status, reference: result.reference } };
}

export type NewEnquiry = {
  name: string;
  phone: string;
  event_type: string;
  event_date: string;
  event_time: string | null;
  guests: number;
  message: string | null;
  idempotency_key: string;
};
export type EnquiryResult =
  | { ok: true; duplicate: boolean; reference: string }
  | { ok: false; status: number; error: string; code?: string };

/**
 * The ONE way an event enquiry is saved, for the website form (D4b) and for WhatsApp (W2): phone rule, date rule
 * (restaurant time zone), then the database function (idempotency + limits). The "enabled" switch is the job of the caller.
 */
export async function createEventEnquiry(
  restaurant: { id: string; timezone: string },
  body: NewEnquiry,
  opts: { ipHash?: string | null; source?: "website" | "whatsapp"; now?: Date } = {},
): Promise<EnquiryResult> {
  const phone = normalizeOnlinePhone(body.phone);
  if (!phone) return { ok: false, status: 400, error: "invalid enquiry: phone must be a Pakistani mobile number (03xx... or +92...)", code: "invalid_phone" };
  const dateError = checkEventDate(body.event_date, restaurant.timezone, opts.now);
  if (dateError) return { ok: false, status: 400, error: `invalid enquiry: event_date ${dateError}`, code: "invalid_date" };

  const { data, error } = await supabaseAdmin.rpc("create_event_enquiry_tx", {
    p_enquiry: {
      restaurant_id: restaurant.id,
      name: body.name,
      phone,
      event_type: body.event_type,
      event_date: body.event_date,
      event_time: body.event_time,
      guests: body.guests,
      message: body.message,
      idempotency_key: body.idempotency_key,
      ip_hash: opts.ipHash ?? null,
      source: opts.source ?? "website",
    },
  });
  if (error || !data) {
    console.error("event-enquiry: create_event_enquiry_tx failed", error);
    return { ok: false, status: 500, error: "something went wrong, please try again", code: "system" };
  }
  const result = data as { ok: boolean; error?: string; duplicate?: boolean; enquiry?: { reference: string } };
  if (!result.ok || !result.enquiry) {
    if (result.error === "rate_limited") return { ok: false, status: 429, error: "too many enquiries, please wait a few minutes", code: "rate_limited" };
    if (result.error === "too_many_for_phone") return { ok: false, status: 429, error: "you have already sent several enquiries today", code: "too_many_for_phone" };
    return { ok: false, status: 500, error: "something went wrong, please try again", code: "system" };
  }
  return { ok: true, duplicate: result.duplicate === true, reference: result.enquiry.reference };
}
