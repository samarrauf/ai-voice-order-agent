import { describe, expect, it } from "vitest";
import {
  DATE_FAR_ERROR,
  DATE_PAST_ERROR,
  EVENT_TYPES,
  addDays,
  checkEventDate,
  describeEventFailure,
  enquiryActionSchema,
  eventEnquirySchema,
  filterOf,
  formatEventDate,
  oneYearAfter,
  publicEventMessage,
  sameDateConfirmed,
  sortFor,
  successText,
  timeLabel,
  todayIn,
  validateEnquiryForm,
  type EnquiryForm,
} from "@/lib/event-enquiry";
import { parseSettings } from "@/lib/settings";
import { normalizePkPhone } from "@/lib/whatsapp-link";

// D4b: the pure rules of event enquiries. Network-free.

const valid = {
  name: "Ayesha Khan",
  phone: "0300 1234567",
  event_type: "Birthday",
  event_date: "2026-12-20",
  guests: 40,
  idempotency_key: "key-12345678",
};

describe("eventEnquirySchema", () => {
  it("accepts a normal enquiry; message and time are optional", () => {
    const r = eventEnquirySchema.safeParse(valid);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.message).toBeNull();
      expect(r.data.event_time).toBeNull();
    }
  });
  it("accepts every event type from the list, and nothing else", () => {
    for (const t of EVENT_TYPES) expect(eventEnquirySchema.safeParse({ ...valid, event_type: t }).success).toBe(true);
    for (const t of ["Wedding", "", "birthday", "Other "]) {
      // "Other " is trimmed by nothing: the enum is exact.
      expect(eventEnquirySchema.safeParse({ ...valid, event_type: t }).success).toBe(false);
    }
  });
  it("name needs 2 letters", () => {
    expect(eventEnquirySchema.safeParse({ ...valid, name: "A" }).success).toBe(false);
    expect(eventEnquirySchema.safeParse({ ...valid, name: "12" }).success).toBe(false);
    expect(eventEnquirySchema.safeParse({ ...valid, name: "  " }).success).toBe(false);
    expect(eventEnquirySchema.safeParse({ ...valid, name: "Al" }).success).toBe(true);
  });
  it("guests are a whole number from 1 to 500", () => {
    for (const g of [0, 501, -3, 1.5, "10", null]) expect(eventEnquirySchema.safeParse({ ...valid, guests: g }).success).toBe(false);
    for (const g of [1, 500]) expect(eventEnquirySchema.safeParse({ ...valid, guests: g }).success).toBe(true);
  });
  it("message is limited to 1000 characters", () => {
    expect(eventEnquirySchema.safeParse({ ...valid, message: "x".repeat(1000) }).success).toBe(true);
    expect(eventEnquirySchema.safeParse({ ...valid, message: "x".repeat(1001) }).success).toBe(false);
  });
  it("date must be a real calendar date; time must be HH:MM", () => {
    for (const d of ["2026-02-30", "20-12-2026", "tomorrow", ""]) expect(eventEnquirySchema.safeParse({ ...valid, event_date: d }).success).toBe(false);
    expect(eventEnquirySchema.safeParse({ ...valid, event_time: "19:30" }).success).toBe(true);
    expect(eventEnquirySchema.safeParse({ ...valid, event_time: "25:00" }).success).toBe(false);
  });
  it("idempotency key shape", () => {
    expect(eventEnquirySchema.safeParse({ ...valid, idempotency_key: "short" }).success).toBe(false);
    expect(eventEnquirySchema.safeParse({ ...valid, idempotency_key: "has space 123" }).success).toBe(false);
  });
});

describe("date rule (restaurant time zone)", () => {
  // 2026-12-09 20:30 UTC is already 10 Dec 01:30 in Karachi (UTC+5), still 9 Dec in London.
  const now = new Date("2026-12-09T20:30:00Z");
  it("today is worked out in the restaurant's own time zone", () => {
    expect(todayIn("Asia/Karachi", now)).toBe("2026-12-10");
    expect(todayIn("Europe/London", now)).toBe("2026-12-09");
  });
  it("yesterday is refused, today and later are fine", () => {
    expect(checkEventDate("2026-12-09", "Asia/Karachi", now)).toBe(DATE_PAST_ERROR);
    expect(checkEventDate("2026-12-10", "Asia/Karachi", now)).toBeNull();
    expect(checkEventDate("2026-12-09", "Europe/London", now)).toBeNull();
  });
  it("exactly one year ahead is fine, one day more is not", () => {
    expect(oneYearAfter("2026-12-10")).toBe("2027-12-10");
    expect(checkEventDate("2027-12-10", "Asia/Karachi", now)).toBeNull();
    expect(checkEventDate("2027-12-11", "Asia/Karachi", now)).toBe(DATE_FAR_ERROR);
  });
  it("29 February does not break the year rule", () => {
    expect(oneYearAfter("2028-02-29")).toBe("2029-03-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("validateEnquiryForm (the website form)", () => {
  const good: EnquiryForm = { name: "Ayesha Khan", phone: "03001234567", eventType: "Birthday", date: "2026-12-20", time: "", guests: "40", message: "" };
  const today = "2026-12-09";
  const check = (over: Partial<EnquiryForm>) => validateEnquiryForm({ ...good, ...over }, normalizePkPhone, today);

  it("a good form has no errors; time and message stay optional", () => {
    expect(check({})).toEqual({});
  });
  it("each required field gets its own clear message", () => {
    const e = check({ name: "", phone: "", eventType: "", date: "", guests: "" });
    expect(Object.keys(e).sort()).toEqual(["date", "eventType", "guests", "name", "phone"]);
    expect(e.name).toMatch(/name/i);
    expect(e.eventType).toMatch(/type of event/i);
  });
  it("wrong phone, past date, far date, bad guests", () => {
    expect(check({ phone: "021 1234567" }).phone).toMatch(/mobile/i);
    expect(check({ phone: "abc" }).phone).toMatch(/mobile/i);
    expect(check({ date: "2026-12-08" }).date).toBe(DATE_PAST_ERROR);
    expect(check({ date: "2026-12-09" }).date).toBeUndefined();
    expect(check({ date: "2028-01-01" }).date).toBe(DATE_FAR_ERROR);
    expect(check({ guests: "0" }).guests).toBeDefined();
    expect(check({ guests: "501" }).guests).toBeDefined();
    expect(check({ guests: "2.5" }).guests).toBeDefined();
    expect(check({ guests: "500" }).guests).toBeUndefined();
    expect(check({ message: "x".repeat(1001) }).message).toBeDefined();
  });
});

describe("messages", () => {
  it("success sentence is exactly the agreed English text", () => {
    expect(successText("E-0012", "0300 1234567")).toBe(
      "Thank you! We have received your event enquiry. Reference: E-0012. We will call you on 0300 1234567 to confirm the details.",
    );
    expect(publicEventMessage("E-0012")).toContain("E-0012");
  });
  it("failures are readable", () => {
    expect(describeEventFailure(0, null)).toMatch(/internet/i);
    expect(describeEventFailure(403, "x")).toMatch(/call us/i);
    expect(describeEventFailure(429, "x")).toMatch(/wait/i);
    expect(describeEventFailure(500, null)).toMatch(/try again/i);
    expect(describeEventFailure(400, "invalid enquiry: event_date The date cannot be in the past.")).not.toMatch(/^invalid enquiry/);
  });
});

describe("POS lists", () => {
  const today = "2026-12-09";
  const row = (id: string, status: string, event_date: string, created_at = "2026-12-01T10:00:00Z") => ({ id, status, event_date, created_at, reference: `E-${id}` });
  it("filterOf: open ones are New, upcoming confirmed are Confirmed, the rest are Past", () => {
    expect(filterOf(row("1", "new", "2026-12-20"), today)).toBe("new");
    expect(filterOf(row("2", "contacted", "2026-12-20"), today)).toBe("new");
    expect(filterOf(row("3", "confirmed", "2026-12-09"), today)).toBe("confirmed");
    expect(filterOf(row("4", "confirmed", "2026-12-08"), today)).toBe("past");
    expect(filterOf(row("5", "declined", "2027-01-01"), today)).toBe("past");
    expect(filterOf(row("6", "cancelled", "2027-01-01"), today)).toBe("past");
    expect(filterOf(row("7", "new", "2026-12-01"), today)).toBe("past"); // nobody answered and the date went by
  });
  it("sortFor: New = newest first, Confirmed = soonest date first", () => {
    const a = row("a", "new", "2026-12-20", "2026-12-01T10:00:00Z");
    const b = row("b", "new", "2026-12-21", "2026-12-02T10:00:00Z");
    expect(sortFor("new", [a, b]).map((r) => r.id)).toEqual(["b", "a"]);
    const c = row("c", "confirmed", "2026-12-25");
    const d = row("d", "confirmed", "2026-12-12");
    expect(sortFor("confirmed", [c, d]).map((r) => r.id)).toEqual(["d", "c"]);
  });
  it("sameDateConfirmed lists OTHER confirmed events on that date only", () => {
    const all = [row("1", "new", "2026-12-20"), row("2", "confirmed", "2026-12-20"), row("3", "confirmed", "2026-12-21"), row("4", "declined", "2026-12-20")];
    expect(sameDateConfirmed(all[0], all)).toEqual(["E-2"]);
    expect(sameDateConfirmed(all[1], all)).toEqual([]);
  });
  it("exact date with the day name; time label", () => {
    expect(formatEventDate("2026-12-12")).toBe("Sat, 12 Dec 2026");
    expect(formatEventDate("2026-12-11")).toBe("Fri, 11 Dec 2026");
    expect(timeLabel("19:30:00")).toBe("19:30");
    expect(timeLabel(null)).toBeNull();
  });
});

describe("staff action body", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("decline needs a reason of 3+ letters; other actions do not", () => {
    expect(enquiryActionSchema.safeParse({ id, action: "decline" }).success).toBe(false);
    expect(enquiryActionSchema.safeParse({ id, action: "decline", reason: "ab" }).success).toBe(false);
    expect(enquiryActionSchema.safeParse({ id, action: "decline", reason: "Fully booked" }).success).toBe(true);
    expect(enquiryActionSchema.safeParse({ id, action: "confirm" }).success).toBe(true);
    expect(enquiryActionSchema.safeParse({ id, action: "contacted" }).success).toBe(true);
    expect(enquiryActionSchema.safeParse({ id, action: "cancel" }).success).toBe(true);
    expect(enquiryActionSchema.safeParse({ id, action: "delete" }).success).toBe(false);
    expect(enquiryActionSchema.safeParse({ id: "x", action: "confirm" }).success).toBe(false);
  });
});

describe("settings section 'events'", () => {
  it("takes only the one boolean switch", () => {
    expect(parseSettings({ section: "events", values: { online_event_enquiries_enabled: true } }).ok).toBe(true);
    expect(parseSettings({ section: "events", values: { online_event_enquiries_enabled: "yes" } }).ok).toBe(false);
    expect(parseSettings({ section: "events", values: { online_event_enquiries_enabled: true, id: "x" } }).ok).toBe(false);
    expect(parseSettings({ section: "events", values: {} }).ok).toBe(false);
  });
});
