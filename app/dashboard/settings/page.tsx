import { Card, CardHeader, PageHeader, ErrorState } from "@/components/ui";
import { MESSAGE_COLUMNS, SETTINGS_COLUMNS } from "@/lib/settings";
import { requireCapabilityPage } from "@/lib/staff-page";
import { supabaseAdmin } from "@/lib/supabase/server";
import { MessagesCard } from "./messages-card";
import { OnlineOrderingCard } from "./online-card";
import { EventEnquiriesCard } from "./events-card";
import type { OpeningHours } from "@/lib/opening-hours";
import { SettingsForm, type SettingsValues } from "./settings-form";

// Capability settings_edit (owner only, lib/permissions.ts). Anyone else is sent
// back to /dashboard, and /api/staff/settings refuses them too (403). The
// restaurant comes from the login.

export default async function SettingsPage() {
  const { restaurantId } = await requireCapabilityPage("settings_edit");

  const [restaurant, audit, messages, extra, areas] = await Promise.all([
    supabaseAdmin.from("restaurants").select(SETTINGS_COLUMNS.join(", ")).eq("id", restaurantId).maybeSingle(),
    supabaseAdmin
      .from("settings_audit")
      .select("id, username, section, changes, created_at")
      .eq("restaurant_id", restaurantId)
      .order("created_at", { ascending: false })
      .limit(10),
    // B4d: private table (RLS on, no policies); no row yet = nothing set.
    supabaseAdmin.from("restaurant_messages").select(MESSAGE_COLUMNS.join(", ")).eq("restaurant_id", restaurantId).maybeSingle(),
    // D2: only for the Online ordering warnings (read here, never saved from this page).
    supabaseAdmin.from("restaurants").select("opening_hours, delivery_mode").eq("id", restaurantId).maybeSingle(),
    supabaseAdmin.from("delivery_areas").select("id", { count: "exact", head: true }).eq("restaurant_id", restaurantId).eq("is_active", true),
  ]);

  if (restaurant.error || !restaurant.data) {
    return (
      <div className="anim-rise">
        <PageHeader title="Settings" />
        <ErrorState title="Could not load the settings" />
      </div>
    );
  }

  const values = restaurant.data as unknown as SettingsValues;
  const timeZone = typeof values.timezone === "string" ? values.timezone : "Europe/London";
  const msg = (messages.data ?? null) as { google_review_url: string | null; thankyou_template: string | null } | null;

  return (
    <div className="anim-rise">
      <PageHeader title="Settings" subtitle="Your restaurant's details, charges, orders switch and colours." />
      {!msg?.google_review_url && (
        <p role="note" className="mb-4 rounded-xl border border-line bg-raised px-4 py-3 text-sm text-ink-muted">
          Yaad dihani: Google review link abhi khali hai. Neeche &quot;WhatsApp shukriya&quot; card mein daal dein, taake customers rating de sakein.
        </p>
      )}
      <SettingsForm initial={values} />
      <OnlineOrderingCard
        initial={{
          online_ordering_enabled: Boolean(values.online_ordering_enabled),
          online_dine_in_enabled: Boolean(values.online_dine_in_enabled),
          online_pickup_enabled: Boolean(values.online_pickup_enabled),
          online_delivery_enabled: Boolean(values.online_delivery_enabled),
          online_min_order: Number(values.online_min_order ?? 0),
        }}
        ctx={{
          openingHours: (extra.data?.opening_hours ?? null) as OpeningHours | null,
          deliveryMode: (extra.data?.delivery_mode ?? null) as string | null,
          activeAreas: areas.count ?? 0,
          deliveryFee: values.delivery_fee === null || values.delivery_fee === undefined || values.delivery_fee === "" ? null : Number(values.delivery_fee),
          currency: String(values.currency ?? ""),
        }}
      />
      <EventEnquiriesCard initial={Boolean(values.online_event_enquiries_enabled)} />
      <MessagesCard
        restaurantName={String(values.name ?? "")}
        currency={String(values.currency ?? "")}
        initialReviewUrl={msg?.google_review_url ?? null}
        initialTemplate={msg?.thankyou_template ?? null}
      />

      <Card className="mt-4">
        <CardHeader title="Recent changes" hint="Last 10 saves" />
        {(audit.data ?? []).length === 0 ? (
          <p className="text-sm text-ink-faint">Nothing changed yet.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {(audit.data ?? []).map((row) => (
              <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                <span>
                  <span className="font-semibold">{row.username}</span> changed{" "}
                  <span className="text-ink-muted">{Object.keys(row.changes as object).join(", ")}</span>
                </span>
                <span className="text-xs text-ink-faint">{new Date(row.created_at).toLocaleString("en-GB", { timeZone })}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
