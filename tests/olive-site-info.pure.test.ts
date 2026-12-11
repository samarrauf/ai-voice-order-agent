import { describe, expect, it } from "vitest";
import { phoneHref, site, whatsappHref, hoursSummary } from "@/data/sites/olive-n-spice/config";
import { restaurantJsonLd } from "@/app/olive-n-spice/_lib/seo";
import { checkOpen, type OpeningHours } from "@/lib/opening-hours";

// H3: Olive website phone, hours and delivery text come from one file (data/sites/olive-n-spice/config.ts).

describe("Olive site info", () => {
  it("shows 0321 5566117 for calls and WhatsApp, in the right formats", () => {
    expect(site.contact.phone).toEqual({ display: "0321 5566117", international: "+923215566117" });
    expect(site.contact.whatsapp).toEqual({ display: "0321 5566117", international: "+923215566117" });
    expect(phoneHref()).toBe("tel:+923215566117");
    expect(whatsappHref()).toBe("https://wa.me/923215566117");
  });

  it("keeps the prefilled WhatsApp message and only changes the number", () => {
    const link = whatsappHref("Hello Olive 'n Spice, I would like to reserve a table.");
    expect(link).toBe(`https://wa.me/923215566117?text=${encodeURIComponent("Hello Olive 'n Spice, I would like to reserve a table.")}`);
  });

  it("never mentions the old number or 24 hours anywhere in the config", () => {
    const text = JSON.stringify(site) + (hoursSummary ?? "");
    expect(text).not.toMatch(/0313|3137179700/);
    expect(text).not.toMatch(/24 hours/i);
    expect(text).not.toMatch(/Open 24/i);
  });

  it("opens every day 12:00 PM - 12:00 AM", () => {
    expect(site.openingHours).toHaveLength(1);
    const row = site.openingHours![0];
    expect(row.days).toBe("Every day");
    expect(row.hours).toBe("12:00 PM - 12:00 AM");
    expect(row.schema.dayOfWeek).toHaveLength(7);
    expect(row.schema).toMatchObject({ opens: "12:00", closes: "00:00" });
    expect(hoursSummary).toBe("12:00 PM - 12:00 AM");
  });

  it("puts the same phone, hours and delivery sentence in the search-engine data", () => {
    const ld = restaurantJsonLd() as Record<string, unknown>;
    expect(ld.telephone).toBe("+923215566117");
    const spec = ld.openingHoursSpecification as { opens: string; closes: string }[];
    expect(spec).toEqual([expect.objectContaining({ opens: "12:00", closes: "00:00" })]);
    expect(site.deliveryNote).toBe("Free delivery across Sargodha city");
  });
});

describe("restaurant open/closed with hours 12:00 to 00:00 (midnight close)", () => {
  const range = [{ open: "12:00", close: "00:00" }];
  const hours: OpeningHours = { mon: range, tue: range, wed: range, thu: range, fri: range, sat: range, sun: range };
  const tz = "Asia/Karachi"; // UTC+5, no DST
  // Monday 2031-03-03, Karachi local time -> UTC (minus 5 hours).
  const at = (localIso: string) => new Date(Date.parse(`${localIso}:00Z`) - 5 * 3600_000);

  it("is open from 12:00 up to 23:59", () => {
    for (const t of ["2031-03-03T12:00", "2031-03-03T15:30", "2031-03-03T23:59"]) {
      expect(checkOpen(hours, tz, at(t)), t).toEqual({ open: true });
    }
  });

  it("is closed at 11:59 and from midnight until noon (the next day does not stay open)", () => {
    for (const t of ["2031-03-03T11:59", "2031-03-03T08:00", "2031-03-04T00:00", "2031-03-04T00:30", "2031-03-04T05:00", "2031-03-04T11:59"]) {
      expect(checkOpen(hours, tz, at(t)).open, t).toBe(false);
    }
  });

  it("is open again at noon the next day, for every day of the week", () => {
    for (let d = 3; d <= 9; d++) {
      expect(checkOpen(hours, tz, at(`2031-03-0${d}T12:00`))).toEqual({ open: true });
      expect(checkOpen(hours, tz, at(`2031-03-0${d}T23:59`))).toEqual({ open: true });
      expect(checkOpen(hours, tz, at(`2031-03-0${d}T00:00`)).open).toBe(false);
    }
  });
});
