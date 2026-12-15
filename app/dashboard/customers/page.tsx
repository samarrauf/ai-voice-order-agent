import Link from "next/link";
import { ordersByPhone } from "@/lib/customer-orders";
import { formatMoney, DEFAULT_CURRENCY, type CurrencyCode } from "@/lib/money";
import { requireStaffPage } from "@/lib/staff-page";
import { supabaseAdmin } from "@/lib/supabase/server";
import { Users } from "lucide-react";
import { Badge, Card, CardHeader, EmptyState, KpiCard, PageHeader } from "@/components/ui";

// Customers: everyone who has ordered, and how often.
// Layout only for now; the customer list is wired in during a later phase.

const KPIS = ["Customers", "New this month", "Repeat customers", "Average spend"];
const COLUMNS = ["Customer", "Phone", "Orders", "Total spent", "Last order"];

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ phone?: string }> }) {
  // Placeholder page today (except the one-customer view); the guard is here so data is never served to a logged-out visitor.
  const staff = await requireStaffPage();
  const phone = (await searchParams).phone?.replace(/\D/g, "");
  if (phone) return <CustomerProfile restaurantId={staff.restaurantId} phone={phone} />;
  return (
    <div className="anim-rise">
      <PageHeader
        title="Customers"
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            Who orders, how often and how much. <Badge>Coming soon</Badge>
          </span>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {KPIS.map((label) => (
          <KpiCard key={label} label={label} value="–" />
        ))}
      </div>

      <Card className="mt-4">
        <CardHeader title="All customers" />
        <div className="hidden grid-cols-5 gap-4 border-b border-line pb-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint md:grid">
          {COLUMNS.map((c) => (
            <span key={c}>{c}</span>
          ))}
        </div>
        <EmptyState
          className="min-h-64"
          icon={<Users size={20} />}
          title="No data yet"
          message="Customers appear here after their first order, newest first."
        />
      </Card>
    </div>
  );
}

/** W1b: one customer, found by phone (opened from a WhatsApp chat). */
async function CustomerProfile({ restaurantId, phone }: { restaurantId: string; phone: string }) {
  const [orders, restaurant] = await Promise.all([
    ordersByPhone(restaurantId, phone),
    supabaseAdmin.from("restaurants").select("currency, timezone").eq("id", restaurantId).maybeSingle(),
  ]);
  const currency = (restaurant.data?.currency ?? DEFAULT_CURRENCY) as CurrencyCode;
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: restaurant.data?.timezone || "Europe/London", day: "2-digit", month: "short", year: "numeric" });
  const name = orders.find((o) => o.customer_name)?.customer_name;
  return (
    <div className="anim-rise">
      <PageHeader title={name ?? "Customer"} subtitle={`+${phone}`} />
      <Card>
        <div id="orders">
          <CardHeader title="Pichle orders" hint={`${orders.length} order${orders.length === 1 ? "" : "s"}`} />
        </div>
        {orders.length === 0 ? (
          <EmptyState className="min-h-48" icon={<Users size={20} />} title="Koi order nahi mila" message="Is number se abhi tak koi order nahi." />
        ) : (
          <ul className="flex flex-col gap-2">
            {orders.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-raised px-4 py-3 text-sm">
                <span className="font-semibold">{o.order_number}</span>
                <span className="text-ink-muted">{date.format(new Date(o.created_at))}</span>
                <span className="text-ink-muted">{o.status}</span>
                <span className="font-semibold tabular-nums">{formatMoney(o.total, currency)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Link href="/dashboard/conversations" className="mt-4 inline-flex min-h-11 items-center text-sm font-semibold text-brand-ink hover:underline">
        Conversations par wapas
      </Link>
    </div>
  );
}
