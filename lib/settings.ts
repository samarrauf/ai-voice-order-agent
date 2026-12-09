import { z } from "zod";
import { DEFAULT_CURRENCY, maxDeliveryFeeFor, maxMinOrderFor } from "@/lib/money";
import { THANKYOU_TEMPLATE_MAX, isAllowedReviewUrl } from "@/lib/whatsapp-link";

// The rules for every field on the owner's Settings page. Pure checks, no
// database here, so the page, the API route and the tests all share them.
//
// Four sections, each saved on its own:
//   profile  - name, contact details, address, receipt footer
//   money    - delivery fee, minimum order, tax, service charge, max discount
//   orders   - the "taking orders" switch
//   theme    - the five dashboard colours
//   reports  - P4: business_day_start, when the restaurant's "day" starts in Reports
//   shifts   - B6: require_shift, payments only while a cash-drawer shift is open
//   online   - D2: website ordering master switch, dine-in/pickup/delivery switches, minimum order
//   messages - B4d: Google review link + WhatsApp thank-you template (stored in the
//              private restaurant_messages table, NOT restaurants: see MESSAGE_COLUMNS)
// Unknown fields are refused (strict), so nobody can slip in `id` or `restaurant_id`.
// currency, timezone and rounding_step are READ-ONLY: the page shows them, nothing
// here (or in the database function update_restaurant_settings_tx) can ever change them.
// The biggest delivery fee and minimum order come from the restaurant's currency
// (lib/money.ts), so a rupee restaurant can save 150 / 1500; GBP is still 100 / 1000.

export const SECTIONS = ["profile", "money", "orders", "theme", "messages", "reports", "shifts", "online", "events"] as const;
export type SettingsSection = (typeof SECTIONS)[number];

/** Shown on the Settings page but never changeable from it. */
export const READ_ONLY_COLUMNS = ["currency", "timezone", "rounding_step"] as const;

/** Every restaurants column the Settings page may read (the changeable ones plus the read-only ones). */
export const SETTINGS_COLUMNS = [
  "name", "tagline", "parent_group_name", "phone", "whatsapp_number", "address_line", "city", "postcode",
  "website_url", "instagram_handle", "facebook_url", "receipt_footer_note",
  ...READ_ONLY_COLUMNS,
  "delivery_fee", "min_order_value", "tax_rate_percent", "service_charge_percent",
  "service_charge_applies_to", "max_discount_percent",
  "is_accepting_orders",
  "business_day_start",
  "require_shift",
  "online_ordering_enabled", "online_dine_in_enabled", "online_pickup_enabled", "online_delivery_enabled", "online_min_order",
  "online_event_enquiries_enabled",
  "theme_primary", "theme_accent", "theme_secondary", "theme_background", "theme_text",
] as const;
export type SettingsColumn = (typeof SETTINGS_COLUMNS)[number];

/** B4d: read from restaurant_messages (RLS on, no policies), never from the public restaurants table. */
export const MESSAGE_COLUMNS = ["google_review_url", "thankyou_template"] as const;

export const SERVICE_CHARGE_APPLIES_TO = ["none", "dine_in", "all"] as const;

// ---- field helpers ----

/** Optional text: blank becomes null. */
const optionalText = (max: number) =>
  z
    .string()
    .nullable()
    .transform((v) => (v && v.trim() ? v.trim() : null))
    .refine((v) => v === null || v.length <= max, { message: `at most ${max} characters` });

const requiredText = (max: number) => z.string().trim().min(1, "required").max(max, `at most ${max} characters`);

const webUrl = optionalText(200).refine(
  (v) => {
    if (v === null) return true;
    try {
      const u = new URL(v);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch {
      return false;
    }
  },
  { message: "must be a full web address starting with https://" },
);

const phone = optionalText(20).refine((v) => v === null || /^[0-9+()\-\s]{6,20}$/.test(v), {
  message: "digits, spaces, + ( ) and - only",
});

const instagram = optionalText(31)
  .refine((v) => v === null || /^@?[A-Za-z0-9._]{1,30}$/.test(v), { message: "letters, numbers, . and _ only" })
  .transform((v) => (v === null ? null : v.startsWith("@") ? v : `@${v}`));

const postcode = optionalText(10).refine((v) => v === null || /^[A-Za-z0-9 ]{3,10}$/.test(v), { message: "not a valid postcode" });

/** A number from 0 to `max`, rounded to 2 decimals. */
const amount = (max: number) =>
  z
    .number({ error: "must be a number" })
    .finite()
    .min(0, "cannot be negative")
    .max(max, `at most ${max}`)
    .transform((v) => Math.round(v * 100) / 100);

/** Google review link: https only, on an allowed Google host (lib/whatsapp-link.ts). */
const reviewUrl = optionalText(300).refine((v) => v === null || isAllowedReviewUrl(v), {
  message: "must be an https Google review link (g.page, google.com, maps.app.goo.gl, goo.gl, share.google or search.google.com)",
});

/** Thank-you template: plain text with new lines; no other control characters. Blank = the default message. */
const template = z
  .string()
  .nullable()
  .transform((v) => (v && v.trim() ? v.replace(/\r\n?/g, "\n").trim() : null))
  .refine((v) => v === null || v.length <= THANKYOU_TEMPLATE_MAX, { message: `at most ${THANKYOU_TEMPLATE_MAX} characters` })
  .refine((v) => v === null || !/[\u0000-\u0009\u000B-\u001F\u007F]/.test(v), { message: "has characters that cannot be sent" });

const hex = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, "must look like #1E293B")
  .transform((v) => v.toUpperCase());

/** The money section for one currency: the biggest delivery fee and minimum order come from lib/money.ts. */
const moneySchema = (currency: string) =>
  z.strictObject({
    delivery_fee: amount(maxDeliveryFeeFor(currency)),
    min_order_value: amount(maxMinOrderFor(currency)),
    tax_rate_percent: amount(100),
    service_charge_percent: amount(100),
    service_charge_applies_to: z.enum(SERVICE_CHARGE_APPLIES_TO),
    max_discount_percent: amount(100),
  });

/**
 * P4: "HH:MM" (or Postgres "HH:MM:SS" with :00 seconds), saved as "HH:MM:00" so it compares
 * equal to what the database returns for a time column (no false "changed" audit rows).
 */
const businessDayStart = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, "must be a time like 04:00")
  .transform((v) => `${v.slice(0, 5)}:00`);

/** D2: website ordering switches; the minimum order has the same cap as the money section one. */
const onlineSchema = (currency: string) =>
  z.strictObject({
    online_ordering_enabled: z.boolean(),
    online_dine_in_enabled: z.boolean(),
    online_pickup_enabled: z.boolean(),
    online_delivery_enabled: z.boolean(),
    online_min_order: amount(maxMinOrderFor(currency)),
  });

export const sectionSchemas = {
  profile: z.strictObject({
    name: requiredText(80),
    tagline: optionalText(120),
    parent_group_name: optionalText(80),
    phone,
    whatsapp_number: phone,
    address_line: optionalText(120),
    city: optionalText(60),
    postcode,
    website_url: webUrl,
    instagram_handle: instagram,
    facebook_url: webUrl,
    receipt_footer_note: optionalText(200),
  }),
  money: moneySchema(DEFAULT_CURRENCY), // the default-currency version; parseSettings uses the restaurant's own
  orders: z.strictObject({
    is_accepting_orders: z.boolean(),
  }),
  theme: z.strictObject({
    theme_primary: hex,
    theme_accent: hex,
    theme_secondary: hex,
    theme_background: hex,
    theme_text: hex,
  }),
  messages: z.strictObject({
    google_review_url: reviewUrl,
    thankyou_template: template,
  }),
  reports: z.strictObject({
    business_day_start: businessDayStart,
  }),
  shifts: z.strictObject({
    require_shift: z.boolean(),
  }),
  events: z.strictObject({
    online_event_enquiries_enabled: z.boolean(),
  }),
  online: onlineSchema(DEFAULT_CURRENCY), // parseSettings uses the restaurant's own currency
} satisfies Record<SettingsSection, z.ZodType>;

export type ParsedSettings = { section: SettingsSection; values: Record<string, unknown> };

/**
 * Checks `{ section, values }` from a request. Returns the cleaned values or a list of "field: problem" messages.
 * `currency` is the restaurant's own currency code (it sets the money limits); missing means the default (GBP).
 */
export function parseSettings(input: unknown, currency: string = DEFAULT_CURRENCY): { ok: true; data: ParsedSettings } | { ok: false; errors: string[] } {
  const body = input as { section?: unknown; values?: unknown } | null;
  const section = body?.section;
  if (typeof section !== "string" || !(SECTIONS as readonly string[]).includes(section)) {
    return { ok: false, errors: ["section: must be one of " + SECTIONS.join(", ")] };
  }
  // Read-only fields get a clear message instead of the generic "unrecognised key".
  if (body?.values && typeof body.values === "object") {
    for (const field of READ_ONLY_COLUMNS) {
      if (field in body.values) return { ok: false, errors: [`${field}: read-only, it cannot be changed from Settings`] };
    }
  }
  const schema =
    section === "money" ? moneySchema(currency) : section === "online" ? onlineSchema(currency) : sectionSchemas[section as SettingsSection];
  const parsed = schema.safeParse(body?.values);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "values"}: ${i.message}`) };
  }
  return { ok: true, data: { section: section as SettingsSection, values: parsed.data as Record<string, unknown> } };
}

export type FieldChange = { from: unknown; to: unknown };

const same = (a: unknown, b: unknown) => {
  // Numbers come back from the database as numbers or numeric strings; compare as numbers.
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return (a ?? null) === (b ?? null);
};

/** Only the fields whose value really changed: { field: { from, to } }. Empty object = nothing to save. */
export function diffSettings(current: Record<string, unknown>, next: Record<string, unknown>): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {};
  for (const [key, to] of Object.entries(next)) {
    const from = current[key] ?? null;
    if (!same(from, to)) changes[key] = { from, to };
  }
  return changes;
}
