"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, CardHeader, Notice } from "@/components/ui";

// D4b: the owner's switch for the website's event enquiry form (section 'events' of /api/staff/settings; owner only).
// OFF = the form on the Events page stays disabled ("Call us" text) and the API refuses enquiries.

export function EventEnquiriesCard({ initial }: { initial: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/staff/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ section: "events", values: { online_event_enquiries_enabled: on } }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setMessage({ ok: true, text: (json.changed ?? []).length ? "Saved." : "Nothing changed." });
        router.refresh();
      } else {
        setMessage({ ok: false, text: (json.details ?? [json.error ?? "Could not save."]).join("; ") });
      }
    } catch {
      setMessage({ ok: false, text: "No connection. Try again." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mt-4">
      <CardHeader title="Event enquiries" hint="Enquiries from the website's Events page appear in Bookings > Event enquiries" />
      <div className="space-y-3">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 accent-[var(--color-brand)]" checked={on} onChange={(e) => setOn(e.target.checked)} />
          <span>
            <span className="font-semibold">Accept event enquiries on the website</span>
            <span className="block text-xs text-ink-faint">Off = the form stays closed and visitors are asked to call</span>
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving ? "Saving..." : "Save event enquiries"}
          </Button>
          {message && <Notice tone={message.ok ? "ok" : "error"}>{message.text}</Notice>}
        </div>
      </div>
    </Card>
  );
}
