"use client";

import { useEffect, useId, useRef, useState } from "react";
import { site } from "@/data/sites/olive-n-spice/config";
import { SITE_SLUG } from "@/lib/hosts";
import { normalizePkPhone } from "@/lib/whatsapp-link";
import { newIdempotencyKey } from "@/lib/web-order";
import {
  EVENT_TYPES,
  MAX_GUESTS,
  MAX_MESSAGE,
  describeEventFailure,
  oneYearAfter,
  successText,
  todayIn,
  validateEnquiryForm,
  type EnquiryForm,
  type FormErrors,
} from "@/lib/event-enquiry";
import { ContactActions } from "./contact-actions";

// D4b: the live event enquiry form. Required: name, phone, type of event, date, number of guests.
// Optional: time, message. Every mistake gets its own clear sentence under the field; the server checks
// everything again. The button is locked while sending and the same idempotency key is reused for a retry of the
// same enquiry, so a double tap (or a lost answer) can never create two enquiries.

const EMPTY: EnquiryForm = { name: "", phone: "", eventType: "", date: "", time: "", guests: "", message: "" };

export function OpenEnquiryForm({ timeZone }: { timeZone: string }) {
  const id = useId();
  const [values, setValues] = useState<EnquiryForm>(EMPTY);
  const [errors, setErrors] = useState<FormErrors>({});
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference: string; phone: string } | null>(null);
  const busy = useRef(false);
  const attempt = useRef<{ key: string; fp: string } | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  // "today" is the restaurant's day. Set after hydration so server and browser always render the same markup.
  const [today, setToday] = useState("");
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the date comes from the browser clock, after hydration
  useEffect(() => setToday(todayIn(timeZone)), [timeZone]);

  useEffect(() => {
    if (done) noticeRef.current?.focus();
  }, [done]);

  const set = (key: keyof EnquiryForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    setErrors((er) => (er[key] ? { ...er, [key]: undefined } : er));
  };

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return; // double tap: one enquiry
    const found = validateEnquiryForm(values, normalizePkPhone, todayIn(timeZone));
    setErrors(found);
    setFailure(null);
    if (Object.values(found).some(Boolean)) return;

    busy.current = true;
    setSending(true);
    try {
      const fp = JSON.stringify(values);
      if (!attempt.current || attempt.current.fp !== fp) attempt.current = { key: newIdempotencyKey(), fp };
      const honeypot = (event.currentTarget.elements.namedItem("website") as HTMLInputElement | null)?.value ?? "";
      let res: Response;
      try {
        res = await fetch("/api/public/event-enquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: SITE_SLUG,
            name: values.name,
            phone: values.phone,
            event_type: values.eventType,
            event_date: values.date,
            event_time: values.time || null,
            guests: Number(values.guests),
            message: values.message || null,
            idempotency_key: attempt.current.key,
            website: honeypot,
          }),
        });
      } catch {
        setFailure(describeEventFailure(0, null));
        return;
      }
      const data = (await res.json().catch(() => null)) as { success?: boolean; reference?: string; error?: string } | null;
      if (res.ok && data?.success && typeof data.reference === "string") {
        attempt.current = null;
        setDone({ reference: data.reference, phone: values.phone.trim() });
      } else {
        setFailure(describeEventFailure(res.ok ? 500 : res.status, data?.error ?? null));
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  if (done) {
    return (
      <div ref={noticeRef} tabIndex={-1} role="status" className="ons-notice">
        <p className="ons-notice-title">Enquiry received</p>
        <p>{successText(done.reference, done.phone)}</p>
        <ContactActions whatsappMessage={`Hello ${site.name}, my event enquiry reference is ${done.reference}.`} className="ons-notice-actions" />
      </div>
    );
  }

  const field = (key: keyof EnquiryForm) => ({
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `${id}-${key}-err` : undefined,
  });
  const err = (key: keyof EnquiryForm) =>
    errors[key] ? (
      <p id={`${id}-${key}-err`} className="ons-field-error" role="alert">
        {errors[key]}
      </p>
    ) : null;

  return (
    <form className="ons-form" onSubmit={handleSubmit} noValidate>
      <div className="ons-form-row">
        <div className="ons-field">
          <label htmlFor={`${id}-name`}>Your name *</label>
          <input id={`${id}-name`} name="name" type="text" autoComplete="name" maxLength={80} className="ons-input" value={values.name} onChange={set("name")} {...field("name")} />
          {err("name")}
        </div>
        <div className="ons-field">
          <label htmlFor={`${id}-phone`}>Phone number *</label>
          <input id={`${id}-phone`} name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="0300 1234567" maxLength={30} className="ons-input" value={values.phone} onChange={set("phone")} {...field("phone")} />
          {err("phone")}
        </div>
      </div>

      <div className="ons-field">
        <label htmlFor={`${id}-type`}>Type of event *</label>
        <select id={`${id}-type`} name="eventType" className="ons-input" value={values.eventType} onChange={set("eventType")} {...field("eventType")}>
          <option value="" disabled>
            Choose one
          </option>
          {EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        {err("eventType")}
      </div>

      <div className="ons-form-row">
        <div className="ons-field">
          <label htmlFor={`${id}-date`}>Date *</label>
          <input
            id={`${id}-date`}
            name="date"
            type="date"
            className="ons-input"
            min={today || undefined}
            max={today ? oneYearAfter(today) : undefined}
            value={values.date}
            onChange={set("date")}
            {...field("date")}
          />
          {err("date")}
        </div>
        <div className="ons-field">
          <label htmlFor={`${id}-guests`}>Number of guests *</label>
          <input id={`${id}-guests`} name="guests" type="number" inputMode="numeric" min={1} max={MAX_GUESTS} className="ons-input" value={values.guests} onChange={set("guests")} {...field("guests")} />
          {err("guests")}
        </div>
      </div>

      <div className="ons-field">
        <label htmlFor={`${id}-time`}>Time (optional)</label>
        <input id={`${id}-time`} name="time" type="time" className="ons-input" value={values.time} onChange={set("time")} />
      </div>

      <div className="ons-field">
        <label htmlFor={`${id}-message`}>Message (optional)</label>
        <textarea id={`${id}-message`} name="message" rows={4} maxLength={MAX_MESSAGE} className="ons-input" value={values.message} onChange={set("message")} {...field("message")} />
        {err("message")}
      </div>

      {/* Bot trap: hidden from people, so only a bot fills it. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
      </div>

      {failure && (
        <p role="alert" className="ons-form-error">
          {failure}
        </p>
      )}

      <button type="submit" disabled={sending} aria-busy={sending} className="ons-btn ons-btn-olive w-full sm:w-auto sm:justify-self-start">
        {sending ? "Sending..." : "Submit enquiry"}
      </button>
    </form>
  );
}
