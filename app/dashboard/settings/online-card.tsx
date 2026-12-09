"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, CardHeader, Notice } from "@/components/ui";
import { onlineSettingsWarnings, type OnlineSettings } from "@/lib/online-inbox";
import type { OpeningHours } from "@/lib/opening-hours";
import { useDialogs } from "../confirm-dialog";

// D2: the owner's "Online ordering" switches (section 'online' of /api/staff/settings; owner only).
// Everything starts OFF. Switching on with something missing (no opening hours, delivery on without
// delivery areas or fee) shows a clear warning and asks once more before saving.

export type OnlineCardContext = {
  openingHours: OpeningHours | null;
  deliveryMode: string | null;
  activeAreas: number;
  deliveryFee: number | null;
  currency: string;
};

const SWITCHES = [
  { key: "online_ordering_enabled", label: "Online ordering (master switch)", hint: "Off = the website takes no orders at all" },
  { key: "online_dine_in_enabled", label: "Dine-in (order from the table)", hint: "" },
  { key: "online_pickup_enabled", label: "Pickup", hint: "" },
  { key: "online_delivery_enabled", label: "Delivery", hint: "Uses your delivery areas and fee" },
] as const;

type BoolKey = (typeof SWITCHES)[number]["key"];

export function OnlineOrderingCard({ initial, ctx }: { initial: OnlineSettings; ctx: OnlineCardContext }) {
  const router = useRouter();
  const dialogs = useDialogs();
  const [values, setValues] = useState<OnlineSettings>(initial);
  const [minText, setMinText] = useState(String(initial.online_min_order ?? 0));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const warnings = onlineSettingsWarnings({ ...values, online_min_order: Number(minText) || 0 }, ctx);
  const set = (key: BoolKey, on: boolean) => setValues((v) => ({ ...v, [key]: on }));

  async function save() {
    const min = Number(minText);
    if (!Number.isFinite(min) || min < 0) {
      setMessage({ ok: false, text: "Minimum order must be 0 or more." });
      return;
    }
    if (warnings.length) {
      const ok = await dialogs.confirm({
        title: "Online ordering: kuch cheezein missing hain",
        message: `${warnings.join("\n")}\n\nPhir bhi save karein?`,
        confirmLabel: "Save anyway",
      });
      if (!ok) return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/staff/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ section: "online", values: { ...values, online_min_order: min } }),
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
      <CardHeader title="Online ordering" hint="Website orders wait in Online Orders until staff accept them" />
      <div className="space-y-3">
        {SWITCHES.map((s) => {
          const disabled = s.key !== "online_ordering_enabled" && !values.online_ordering_enabled;
          return (
            <label key={s.key} className={`flex items-start gap-3 text-sm ${disabled ? "opacity-60" : ""}`}>
              <input
                type="checkbox"
                className="mt-0.5 size-5 accent-[var(--color-brand)]"
                checked={values[s.key]}
                onChange={(e) => set(s.key, e.target.checked)}
              />
              <span>
                <span className="font-semibold">{s.label}</span>
                {s.hint && <span className="block text-xs text-ink-faint">{s.hint}</span>}
              </span>
            </label>
          );
        })}
        <label className="block max-w-xs text-sm">
          <span className="text-xs font-medium text-ink-muted">Minimum order ({ctx.currency}), food only</span>
          <input className="field mt-1" inputMode="decimal" value={minText} onChange={(e) => setMinText(e.target.value)} />
        </label>
        {warnings.length > 0 && (
          <Notice tone="error">
            <ul className="list-disc space-y-1 pl-4">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Notice>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving ? "Saving..." : "Save online ordering"}
          </Button>
          {message && <Notice tone={message.ok ? "ok" : "error"}>{message.text}</Notice>}
        </div>
      </div>
    </Card>
  );
}
