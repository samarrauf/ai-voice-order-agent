"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { KeyRound, LogOut, Plus } from "lucide-react";
import { Avatar, cn } from "@/components/ui";
import type { TopBarLogo } from "@/lib/brand-logo";
import { pageTitleFor } from "@/lib/nav";
import { ROLE_LABELS, type StaffRole } from "@/lib/permissions";
import { LiteSwitch } from "./lite-switch";
import { RestaurantClock } from "./restaurant-clock";
import { OfflineProvider, useOffline } from "./offline/offline-provider";
import { OfflineBanner } from "./offline/offline-banner";
import { DialogProvider } from "./confirm-dialog";
import { NavRail, PhoneNav, useLogoutGuard } from "./nav-menus";
import { OnlineOrdersAlertProvider, useOnlineOrdersAlert } from "./online-orders-alert";
import { EventEnquiriesAlertProvider, useEventEnquiriesAlert } from "./event-enquiries-alert";
import { WhatsAppAlertProvider, WhatsAppBanner, useWhatsAppAlert } from "./whatsapp-alert";

// The frame around every dashboard page: side rail (tablet/desktop), bottom bar and
// drawer (phone) from nav-menus.tsx, and the top bar. What the links are comes from lib/nav.ts.
// Print pages hide <header> and <nav> by CSS (print/print.css), so keep those tags.

type ShellProps = {
  /** From the login session: the offline queue and menu copy belong to this restaurant (P10). */
  restaurantId: string;
  /** P10c: the login (staff id); saved reports and bookings belong to this restaurant + login. */
  userId: string;
  restaurantName: string;
  /** From lib/brand-logo.ts: the logo file, or null (then the first letter shows). */
  logo: TopBarLogo;
  role: StaffRole;
  username: string;
  timeZone: string;
  /** Orders still marked New: shown as a dot on the Orders icon. */
  pendingOrders: number;
  /** D2: website orders waiting for Accept/Reject (the alert keeps it fresh). */
  onlinePending: number;
  /** D4b: event enquiries still marked New (the alert keeps it fresh). */
  eventPending: number;
  logoutAction: () => Promise<void>;
  children: React.ReactNode;
};

export function AppShell(props: ShellProps) {
  return (
    <OfflineProvider restaurantId={props.restaurantId} userId={props.userId} role={props.role}>
      <DialogProvider>
        <EventEnquiriesAlertProvider role={props.role} initialCount={props.eventPending}>
          <WhatsAppAlertProvider role={props.role}>
            <OnlineOrdersAlertProvider role={props.role} initialCount={props.onlinePending}>
              <Shell {...props} />
            </OnlineOrdersAlertProvider>
          </WhatsAppAlertProvider>
        </EventEnquiriesAlertProvider>
      </DialogProvider>
    </OfflineProvider>
  );
}

function Shell({ restaurantName, logo, role, username, timeZone, pendingOrders, logoutAction, children }: ShellProps) {
  const offline = !(useOffline()?.online ?? true);
  const pathname = usePathname();
  const onPos = pathname.startsWith("/dashboard/pos");
  const onlineCount = useOnlineOrdersAlert()?.count ?? 0;
  const eventCount = useEventEnquiriesAlert()?.count ?? 0;
  const badges: Record<string, boolean | number> = { orders: pendingOrders > 0, online: onlineCount, bookings: eventCount, calls: useWhatsAppAlert()?.count ?? 0 };
  const menu = { role, pathname, badges, offline, logoutAction };

  return (
    <>
      <NavRail {...menu} />
      <div className="shell-pad flex min-h-screen flex-col md:pl-[5.25rem] min-[68.75rem]:pl-[15.25rem]">
        <header className="glass sticky top-0 z-30 rounded-none border-x-0 border-t-0 shadow-none">
          <div className="mx-auto flex h-16 max-w-[1400px] items-center gap-3 px-4 sm:px-6 md:pl-0 lg:h-20">
            <div className="glass flex min-w-0 items-center gap-3 rounded-full py-1.5 pl-1.5 pr-5">
              {logo.src ? (
                // Logo files have a white background: they sit on a white round badge.
                <span className="flex h-10 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-white px-2.5">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={logo.src} alt="" className="h-7 w-auto max-w-[8.5rem] object-contain" />
                </span>
              ) : (
                <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand text-lg font-bold text-on-brand">
                  {logo.initial}
                </span>
              )}
              <p className="min-w-0 truncate text-sm font-bold leading-tight">
                {restaurantName}
                <span className="block truncate text-xs font-medium text-ink-faint">{pageTitleFor(pathname)}</span>
              </p>
            </div>

            <div className="ml-auto flex items-center gap-2 sm:gap-3">
              <Link
                href="/dashboard/pos"
                aria-label="New order"
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-brand px-3 text-sm font-bold text-on-brand shadow-[0_8px_24px_-8px_var(--color-brand)] transition duration-200 hover:brightness-110 active:scale-95 sm:px-5"
              >
                <Plus size={18} aria-hidden />
                <span className="hidden sm:inline">New order</span>
              </Link>
              <RestaurantClock timeZone={timeZone} className="hidden min-w-12 text-sm font-semibold tabular-nums text-ink-muted sm:inline" />
              <AvatarMenu username={username} role={role} logoutAction={logoutAction} />
            </div>
          </div>
          <WhatsAppBanner />
        </header>
        <OfflineBanner />

        {/* POS keeps its own fast layout: no entrance animation on its big tree. */}
        <main className={cn("mx-auto w-full max-w-[1400px] flex-1 px-4 pb-28 pt-6 sm:px-6 sm:pt-8 md:pb-12 md:pl-0", !onPos && "stagger")}>
          {children}
        </main>
      </div>
      <PhoneNav {...menu} />
    </>
  );
}

function AvatarMenu({ username, role, logoutAction }: { username: string; role: StaffRole; logoutAction: () => Promise<void> }) {
  const guard = useLogoutGuard();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Close on outside click, Escape, or when a link inside is chosen.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      if (box.current && !box.current.contains(target) && !target.closest?.('[role="dialog"], [aria-label="Close"]')) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={`Account menu, ${username}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="rounded-full transition active:scale-95"
      >
        <Avatar name={username} online />
      </button>
      {open && (
        <div role="menu" className="glass absolute right-0 top-full z-50 mt-3 w-64 rounded-card bg-canvas p-2">
          <div className="flex items-center gap-3 px-3 py-3">
            <Avatar name={username} online />
            <p className="min-w-0 text-sm font-bold">
              <span className="block truncate">{username}</span>
              <span className="block text-xs font-medium text-ink-faint">{ROLE_LABELS[role]}</span>
            </p>
          </div>
          <div className="my-1 h-px bg-line" />
          <LiteSwitch />
          <Link
            href="/dashboard/password"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium hover:bg-ink/5"
          >
            <KeyRound size={16} aria-hidden className="text-ink-faint" />
            Change password
          </Link>
          <form action={logoutAction} onSubmit={guard}>
            <button type="submit" role="menuitem" className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-medium text-danger hover:bg-danger/10">
              <LogOut size={16} aria-hidden />
              Sign out
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
