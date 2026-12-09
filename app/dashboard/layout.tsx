import { cache, Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import type { CSSProperties } from "react";
import { Plus_Jakarta_Sans } from "next/font/google";
import { LockKeyhole } from "lucide-react";
import { DEFAULT_BRANDING, getBranding, readableOn } from "@/lib/branding";
import { topBarLogo } from "@/lib/brand-logo";
import { chartCssVars, chartPalette } from "@/lib/chart-palette";
import { resolveTheme } from "@/lib/color";
import { LITE_INIT_SCRIPT } from "@/lib/lite-mode";
import { loginThemeForHost, type LoginTheme } from "@/lib/login-theme";
import { posBrandKey, posMetadata } from "@/lib/pos-brand";
import { getStaffSession } from "@/lib/staff-page";
import { supabaseAdmin } from "@/lib/supabase/server";
import { cn } from "@/components/ui";
import { logout } from "./actions";
import { AppShell } from "./app-shell";
import { PasswordForm } from "./password/password-form";
import { Splash } from "./splash";

// One geometric, rounded sans for the whole dashboard (headings and text).
// next/font downloads it at build time and serves it from our own site.
// Print pages keep their own fonts: they are styled by print/print.css.
const uiFont = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-ui-face" });

// Shared frame for every /dashboard page: floating sidebar, top bar and, on
// phones, a bottom bar (app-shell.tsx; the links live in lib/nav.ts).
// The dashboard is always dark; only the accent comes from the restaurant's
// theme in the database (lib/branding.ts). lib/color.ts makes it safe: text on
// the accent always has AA contrast and a too-dark accent is lightened.
// Every full page load also plays the splash screen (./splash.tsx).
// The login page lives under /dashboard too, so when nobody is logged in we
// skip the shell and show a neutral login frame instead: before login we do
// not know the restaurant, so no restaurant name, theme or splash is shown.
// After login the restaurant (and so its theme) comes from the login session.

// One branding read per page render: the tab metadata and the shell both need it.
const loadBranding = cache(getBranding);

/** Name, time zone and "new orders waiting" for the shell, read in parallel. All of them fail soft. */
async function shellInfo(staff: { staffId: string; restaurantId: string }) {
  const [restaurant, account, pending, online, events] = await Promise.all([
    supabaseAdmin.from("restaurants").select("timezone").eq("id", staff.restaurantId).maybeSingle(),
    supabaseAdmin.from("staff_accounts").select("username").eq("id", staff.staffId).eq("restaurant_id", staff.restaurantId).maybeSingle(),
    supabaseAdmin
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", staff.restaurantId)
      .in("status", ["new", "accepted"]),
    // D2: website orders waiting for staff (the shell keeps this fresh by polling).
    supabaseAdmin
      .from("online_orders")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", staff.restaurantId)
      .eq("status", "pending_approval"),
    // D4b: event enquiries still New.
    supabaseAdmin
      .from("event_enquiries")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", staff.restaurantId)
      .eq("status", "new"),
  ]);
  return {
    timeZone: restaurant.data?.timezone || "Europe/London",
    username: account.data?.username || "Staff",
    pendingOrders: pending.count ?? 0,
    onlinePending: online.count ?? 0,
    eventPending: events.count ?? 0,
  };
}

async function Shell({ children }: { children: React.ReactNode }) {
  const staff = await getStaffSession();
  const [branding, info] = staff
    ? await Promise.all([loadBranding(staff.restaurantId), shellInfo(staff)])
    : [DEFAULT_BRANDING, null];

  // Logged out: only the public look for this host (lib/login-theme.ts); unknown host = neutral.
  const loginTheme = staff ? null : loginThemeForHost((await headers()).get("host"));
  // The three theme colours (primary, secondary, accent) become the dashboard's tokens (lib/color.ts resolveTheme).
  const colours = loginTheme ?? branding;
  const t = resolveTheme(colours.primary, colours.secondary, colours.accent);
  const themeVars = {
    "--color-primary": branding.primary,
    "--color-accent": branding.accent,
    "--color-secondary": branding.secondary,
    "--splash-text": readableOn(branding.primary),
    "--color-canvas": t.canvas,
    "--color-brand": t.brand,
    "--color-on-brand": t.onBrand,
    "--color-brand-ink": t.brandInk,
    "--color-brand-tint": t.brandTint,
    "--color-brand-line": `color-mix(in oklab, ${t.brand} 55%, transparent)`,
    "--color-sage": t.sage,
    "--color-sage-ink": t.sageInk,
    "--color-highlight": t.highlight,
    "--color-highlight-ink": t.highlightInk,
    "--color-on-highlight": t.onHighlight,
    // Solid stand-ins for the glass layers; only Lite mode uses them (globals.css).
    "--lite-surface": t.surface,
    "--lite-raised": t.raised,
    "--lite-line": t.line,
    "--lite-line-strong": t.lineStrong,
    ...chartCssVars(chartPalette(colours.primary, colours.secondary, colours.accent)),
  } as CSSProperties;

  return (
    <div style={themeVars} className={cn("dash", uiFont.variable)}>
      {staff?.mustChangePassword ? (
        // A new or reset account: only the password form (and log out) until a new password is chosen.
        // Every page shows it, whatever its URL; pages that load data also redirect here (requireStaffPage).
        <LoginFrame theme={null}>
          <PasswordForm forced />
          <form action={logout} className="mt-4 text-center">
            <button type="submit" className="text-sm font-semibold text-ink-faint hover:text-ink">
              Log out
            </button>
          </form>
        </LoginFrame>
      ) : staff && info ? (
        <>
          <Splash branding={branding} />
          <AppShell
            restaurantId={staff.restaurantId}
            userId={staff.staffId}
            restaurantName={branding.name}
            logo={topBarLogo(branding.name, branding.logoUrl)}
            role={staff.role}
            username={info.username}
            timeZone={info.timeZone}
            pendingOrders={info.pendingOrders}
            onlinePending={info.onlinePending}
            eventPending={info.eventPending}
            logoutAction={logout}
          >
            {children}
          </AppShell>
        </>
      ) : (
        <LoginFrame theme={loginTheme}>{children}</LoginFrame>
      )}
    </div>
  );
}

/** What a logged-out visitor sees: the restaurant's public name and logo (if the host is known), then the glass login card. */
function LoginFrame({ children, theme }: { children: React.ReactNode; theme: LoginTheme | null }) {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-4 py-10">
      <div aria-hidden className="login-glow" />
      <div className="anim-rise relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          {theme?.logoSrc ? (
            // The logo file has a white background, so it sits on a white badge.
            <span className="flex items-center justify-center rounded-2xl bg-white px-5 py-3 shadow-lg">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={theme.logoSrc} alt={theme.name ?? ""} width={250} height={57} className="h-auto w-56 max-w-full" />
            </span>
          ) : (
            <span aria-hidden className="glass flex size-16 items-center justify-center rounded-full text-ink">
              <LockKeyhole size={26} />
            </span>
          )}
          <p className="mt-5 font-display text-3xl font-bold tracking-tight sm:text-4xl">{theme?.logoSrc ? "Staff dashboard" : (theme?.name ?? "Staff dashboard")}</p>
          <p className="mt-2 text-xs font-medium uppercase tracking-[0.18em] text-ink-faint">{theme?.name ? theme.name : "Orders · Bookings · POS"}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

// Tab title, icons and the manifest of the installable POS (P10), per restaurant (lib/pos-brand.ts).
export async function generateMetadata(): Promise<Metadata> {
  const staff = await getStaffSession();
  const restaurantName = staff ? (await loadBranding(staff.restaurantId)).name : null;
  return posMetadata(posBrandKey((await headers()).get("host"), restaurantName));
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* Runs before the first paint so Lite mode never flashes (lib/lite-mode.ts). */}
      <script dangerouslySetInnerHTML={{ __html: LITE_INIT_SCRIPT }} />
      <Suspense fallback={null}>
        <Shell>{children}</Shell>
      </Suspense>
    </>
  );
}
