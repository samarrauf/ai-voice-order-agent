import { z } from "zod";
import { buildWaLink } from "@/lib/whatsapp-link";
import { hasTwoLetters } from "@/lib/online-order";
import { restaurantNow } from "@/lib/tables";

// D4b: the pure rules of an event enquiry (no network, no database). The server half is
// lib/event-enquiry-server.ts; the routes are /api/public/event-enquiries (website) and
// /api/staff/event-enquiries (POS). The migration is 0041.

export const EVENT_TYPES = ["Corporate gathering", "Birthday", "Bridal shower", "Anniversary", "Other"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const MAX_GUESTS = 500;
export const MAX_MESSAGE = 1000;
export const NOTE_MAX = 300;
export const REASON_MIN = 3;
export const REASON_MAX = 200;
/** How often the Bookings tab and the nav badge ask the server for new enquiries (same as D2). */
export const EVENT_POLL_MS = 12_000;
export const EVENT_IDLE_POLL_MS = 60_000;

export const STATUSES = ["new", "contacted", "confirmed", "declined", "cancelled"] as const;
export type EnquiryStatus = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<EnquiryStatus, string> = {
  new: "New",
  contacted: "Contacted",
  confirmed: "Confirmed",
  declined: "Declined",
  cancelled: "Cancelled",
};

const isRealDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const eventEnquirySchema = z.object({
  // The restaurant is found from the host (or this slug on other hosts), never from an id.
  slug: z.string().trim().max(60).nullish(),
  name: z.string().trim().min(2).max(80).refine(hasTwoLetters, "must have at least 2 letters"),
  phone: z.string().trim().min(5).max(30),
  event_type: z.enum(EVENT_TYPES),
  event_date: z.string().trim().refine(isRealDate, "must be a real date like 2026-12-31"),
  event_time: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be a time like 19:30")
    .nullish()
    .transform((v) => v || null),
  guests: z.number().int().min(1).max(MAX_GUESTS),
  message: text(MAX_MESSAGE),
  idempotency_key: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{8,80}$/, "must be 8-80 letters, digits, - or _"),
});
export type EventEnquiryBody = z.infer<typeof eventEnquirySchema>;

/** Adds whole days to a YYYY-MM-DD string (UTC, so daylight saving cannot shift it). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The same calendar day one year later ("2026-12-09" -> "2027-12-09"; 29 Feb -> 1 Mar). */
export function oneYearAfter(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Today's date in the restaurant's own time zone. */
export const todayIn = (timeZone: string, now: Date = new Date()): string => restaurantNow(timeZone, now).date;

export const DATE_PAST_ERROR = "The date cannot be in the past.";
export const DATE_FAR_ERROR = "Please choose a date within the next year.";

/** Date rule: today or later (restaurant time zone) and not more than one year away. null = fine. */
export function checkEventDate(date: string, timeZone: string, now: Date = new Date()): string | null {
  const today = todayIn(timeZone, now);
  if (date < today) return DATE_PAST_ERROR;
  if (date > oneYearAfter(today)) return DATE_FAR_ERROR;
  return null;
}

/** What the customer is told by the API (the website builds its own sentence from the reference). */
export const publicEventMessage = (reference: string) =>
  `Thank you! We have received your event enquiry. Reference: ${reference}. We will call you shortly to confirm the details.`;

/** The sentence the form shows on success. */
export const successText = (reference: string, phone: string) =>
  `Thank you! We have received your event enquiry. Reference: ${reference}. We will call you on ${phone} to confirm the details.`;

// ---------- the website form (client side checks; the server checks everything again) ----------

export type EnquiryForm = {
  name: string;
  phone: string;
  eventType: string;
  date: string;
  time: string;
  guests: string;
  message: string;
};

export type FormErrors = Partial<Record<keyof EnquiryForm, string>>;

/** One clear message per wrong field. `today` is the restaurant's date (YYYY-MM-DD). */
export function validateEnquiryForm(f: EnquiryForm, normalizePhone: (raw: string) => string | null, today: string): FormErrors {
  const e: FormErrors = {};
  const name = f.name.trim();
  if (!name) e.name = "Please enter your name.";
  else if (!hasTwoLetters(name)) e.name = "Your name needs at least 2 letters.";
  if (!f.phone.trim()) e.phone = "Please enter your phone number.";
  else if (!normalizePhone(f.phone)) e.phone = "Please enter a mobile number like 0300 1234567.";
  if (!(EVENT_TYPES as readonly string[]).includes(f.eventType)) e.eventType = "Please choose the type of event.";
  if (!f.date) e.date = "Please choose the date of your event.";
  else if (!isRealDate(f.date)) e.date = "Please choose a valid date.";
  else if (f.date < today) e.date = DATE_PAST_ERROR;
  else if (f.date > oneYearAfter(today)) e.date = DATE_FAR_ERROR;
  const guests = f.guests.trim();
  if (!guests) e.guests = "Please enter the number of guests.";
  else if (!/^\d+$/.test(guests) || Number(guests) < 1) e.guests = "Please enter a number of guests, 1 or more.";
  else if (Number(guests) > MAX_GUESTS) e.guests = `For more than ${MAX_GUESTS} guests, please call us.`;
  if (f.message.length > MAX_MESSAGE) e.message = `Please keep the message under ${MAX_MESSAGE} characters.`;
  return e;
}

/** A clear sentence for a failed send. */
export function describeEventFailure(status: number, error: string | null): string {
  if (status === 0) return "We could not reach the server. Please check your internet and try again.";
  if (status === 403) return "Event enquiries are not open online right now. Please call us instead.";
  if (status === 429) return "You have sent several enquiries already. Please wait a little, or call us.";
  if (status === 413) return "That message is too long. Please shorten it.";
  if (status === 400 && error) return error.replace(/^invalid enquiry:\s*/i, "");
  return "Something went wrong. Please try again, or call us.";
}

// ---------- the POS ----------

/** Tabs of the POS list. "New" holds new + contacted (still open); "Confirmed" the upcoming ones. */
export const FILTERS = ["new", "confirmed", "past"] as const;
export type EnquiryFilter = (typeof FILTERS)[number];

export type EnquiryLite = { id: string; status: string; event_date: string; created_at: string; reference: string };

/** Which list an enquiry belongs to (today = the restaurant's date). */
export function filterOf(e: Pick<EnquiryLite, "status" | "event_date">, today: string): EnquiryFilter {
  if (e.status === "new" || e.status === "contacted") return e.event_date < today ? "past" : "new";
  if (e.status === "confirmed") return e.event_date >= today ? "confirmed" : "past";
  return "past";
}

/** Sort for each list: New = newest first; Confirmed = soonest date first; Past = latest date first. */
export function sortFor<T extends EnquiryLite>(filter: EnquiryFilter, rows: readonly T[]): T[] {
  const copy = [...rows];
  if (filter === "confirmed") return copy.sort((a, b) => a.event_date.localeCompare(b.event_date) || a.created_at.localeCompare(b.created_at));
  if (filter === "past") return copy.sort((a, b) => b.event_date.localeCompare(a.event_date));
  return copy.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** References of OTHER confirmed events on the same date as `e` (a soft warning, never a block). */
export function sameDateConfirmed(e: Pick<EnquiryLite, "id" | "event_date">, all: readonly EnquiryLite[]): string[] {
  return all.filter((o) => o.id !== e.id && o.status === "confirmed" && o.event_date === e.event_date).map((o) => o.reference);
}

/** "Fri, 12 Dec 2026" from YYYY-MM-DD (a calendar date, so UTC on purpose). */
export function formatEventDate(date: string): string {
  return new Date(`${date}T00:00:00Z`)
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .replace(/^(\w{3}) /, "$1, ");
}

/** "19:30" from Postgres "19:30:00" (null stays null). */
export const timeLabel = (t: string | null | undefined): string | null => (t ? t.slice(0, 5) : null);

/** Browser tab title with the number waiting in front. Shares the "(n) " form with the Online Orders alert. */
export const eventCountLabel = (n: number): string => (n === 1 ? "1 new event enquiry" : `${n} new event enquiries`);

export const waLinkFor = (phone: string, restaurantName: string, reference: string): string =>
  buildWaLink(phone, `Hello, this is ${restaurantName} about your event enquiry ${reference}.`);

export const ACTIONS = ["contacted", "confirm", "decline", "cancel"] as const;
export type EnquiryAction = (typeof ACTIONS)[number];

export const enquiryActionSchema = z
  .object({
    restaurant_id: z.guid().optional(),
    id: z.guid(),
    action: z.enum(ACTIONS),
    note: z
      .string()
      .trim()
      .max(NOTE_MAX)
      .nullish()
      .transform((v) => v || null),
    reason: z
      .string()
      .trim()
      .max(REASON_MAX)
      .nullish()
      .transform((v) => v || null),
  })
  .refine((b) => b.action !== "decline" || (b.reason !== null && b.reason.length >= REASON_MIN), {
    path: ["reason"],
    message: "a reason is required to decline",
  });
export type EnquiryActionBody = z.infer<typeof enquiryActionSchema>;
