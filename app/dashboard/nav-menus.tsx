"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Ellipsis, LogOut, X } from "lucide-react";
import { NAV_ICONS, cn } from "@/components/ui";
import { isNavActive, navFor, phoneBarItems, type NavItem } from "@/lib/nav";
import type { StaffRole } from "@/lib/permissions";
import { OFFLINE_READ_PAGES } from "@/lib/offline-read-cache";
import { clearSavedPages, useOffline } from "./offline/offline-provider";
import { useDialogs } from "./confirm-dialog";

// The dashboard navigation in its three shapes. The links come from lib/nav.ts only.
//   >= 1100px : (68.75rem; rem so Tailwind orders it after md)
//             rail with icon + name
//   768-1099px: icon rail, name in a tooltip on hover/focus
//   < 768px   : bottom bar + "More" drawer with every section
// Height rules for short laptop screens are in globals.css (.nav-rail).
// Print pages hide <nav> by CSS (print/print.css), so keep that tag.

/**
 * P10: before signing out with offline orders still on this device, say so. They are kept (IndexedDB)
 * and sent after the next login of this restaurant; only the saved POS page is forgotten.
 */
export function useLogoutGuard() {
  const off = useOffline();
  const { confirm } = useDialogs();
  const confirmed = useRef(false);
  return (e: React.FormEvent<HTMLFormElement>) => {
    const n = off?.unsentAll ?? 0;
    if (n > 0 && !confirmed.current) {
      // Hold the sign-out, ask, and send the same form again only on "yes".
      e.preventDefault();
      const form = e.currentTarget;
      void confirm({
        title: "Sign out anyway?",
        message: `${n} offline ${n === 1 ? "order or payment is" : "orders or payments are"} not sent yet. They stay saved on this device and are sent after the next login.`,
        confirmLabel: "Sign out",
        danger: true,
      }).then((ok) => {
        if (!ok) return;
        confirmed.current = true;
        form.requestSubmit();
      });
      return;
    }
    confirmed.current = false;
    clearSavedPages();
  };
}

/** P10c: Reports, Bookings and Menu open offline from a saved copy (read only); every other section needs the internet. */
const opensOffline = (item: NavItem) => item.href in OFFLINE_READ_PAGES;

/** P10: offline, a section page that needs the internet: the link is shown but switched off. */
function offlineLink(offline: boolean) {
  if (!offline) return {};
  return {
    "aria-disabled": true,
    tabIndex: -1,
    title: "Needs the internet",
    onClick: (e: React.MouseEvent) => e.preventDefault(),
  };
}

function NavDot({ show, className, danger }: { show: boolean | number | undefined; className?: string; danger?: boolean }) {
  if (!show) return null;
  // D2: a number (online orders waiting) shows as a small count; true shows the dot.
  if (typeof show === "number") {
    return (
      <span
        aria-label={`${show} waiting`}
        className={cn(
          "absolute right-0.5 top-0.5 grid min-w-5 place-items-center rounded-full border-2 border-canvas bg-highlight px-1 text-[0.65rem] font-bold leading-4 text-on-highlight tabular-nums",
          danger && "bg-danger text-black",
          className,
        )}
      >
        {show > 99 ? "99+" : show}
      </span>
    );
  }
  return <span aria-label="New" className={cn("dot-pulse absolute right-1.5 top-1.5 size-2.5 rounded-full border-2 border-canvas bg-highlight", className)} />;
}

type MenuProps = {
  role: StaffRole;
  pathname: string;
  badges: Record<string, boolean | number>;
  offline: boolean;
  logoutAction: () => Promise<void>;
};

const ROW_IDLE = "text-sage-ink hover:bg-sage/15 hover:text-ink";
const ROW_ACTIVE = "bg-brand text-on-brand shadow-[0_6px_18px_-6px_var(--color-brand)]";
const SIGN_OUT_IDLE = "text-ink-muted hover:bg-danger/15 hover:text-danger";

type Tip = { label: string; top: number; left: number };

/** Tablet and desktop: the rail on the left. The main list scrolls if the screen is very short; the foot group never does. */
export function NavRail({ role, pathname, badges, offline, logoutAction }: MenuProps) {
  const guard = useLogoutGuard();
  const list = useRef<HTMLUListElement>(null);
  // The tooltip lives outside the rail: inside it, the scrolling list would clip it.
  const [tip, setTip] = useState<Tip | null>(null);

  // On a short screen, keep the current section in view.
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [pathname]);

  const tipProps = (label: string) => {
    const show = (e: React.SyntheticEvent<HTMLElement>) => {
      const box = e.currentTarget.getBoundingClientRect();
      setTip({ label, top: box.top + box.height / 2, left: box.right + 14 });
    };
    const hide = () => setTip(null);
    return { onMouseEnter: show, onFocus: show, onMouseLeave: hide, onBlur: hide };
  };

  const row = "relative flex size-11 items-center justify-center gap-3 rounded-full text-sm font-semibold transition duration-200 active:scale-95 min-[68.75rem]:w-full min-[68.75rem]:justify-start min-[68.75rem]:px-3";

  const link = (item: NavItem) => {
    const active = isNavActive(pathname, item);
    const Icon = NAV_ICONS[item.icon];
    const off = offline && !opensOffline(item);
    return (
      <li key={item.id}>
        <Link
          href={item.href}
          {...offlineLink(off)}
          {...tipProps(off ? `${item.label} (needs the internet)` : item.label)}
          aria-label={item.label}
          aria-current={active ? "page" : undefined}
          className={cn(row, active ? ROW_ACTIVE : ROW_IDLE, off && "opacity-40")}
        >
          <Icon size={20} aria-hidden className="shrink-0" />
          <span className="hidden truncate min-[68.75rem]:inline">{item.label}</span>
          <NavDot show={active ? false : badges[item.id]} danger={item.id === "calls"} className="min-[68.75rem]:right-3 min-[68.75rem]:top-1/2 min-[68.75rem]:-translate-y-1/2" />
        </Link>
      </li>
    );
  };

  return (
    <>
      <nav aria-label="Sections" className="nav-rail glass fixed z-40 hidden flex-col md:flex">
        <ul ref={list} onScroll={() => setTip(null)} className="nav-rail-list nav-rail-main">
          {navFor(role, "main").map(link)}
        </ul>
        <ul className="nav-rail-list nav-rail-foot">
          {navFor(role, "foot").map(link)}
          <li>
            <form action={logoutAction} onSubmit={guard}>
              <button type="submit" aria-label="Sign out" {...tipProps("Sign out")} className={cn(row, SIGN_OUT_IDLE)}>
                <LogOut size={20} aria-hidden className="shrink-0" />
                <span className="hidden min-[68.75rem]:inline">Sign out</span>
              </button>
            </form>
          </li>
        </ul>
      </nav>
      {tip && (
        <span
          aria-hidden
          style={{ top: tip.top, left: tip.left }}
          className="pointer-events-none fixed z-50 -translate-y-1/2 whitespace-nowrap rounded-full border border-line-strong bg-canvas px-3 py-1.5 text-xs font-semibold text-ink shadow-lg shadow-black/40 max-md:hidden min-[68.75rem]:hidden"
        >
          {tip.label}
        </span>
      )}
    </>
  );
}

/** Phone: a few sections along the bottom, and "More" for the drawer with every section. */
export function PhoneNav(props: MenuProps) {
  const { role, pathname, badges, offline } = props;
  const [open, setOpen] = useState(false);
  const items = phoneBarItems(role);
  const elsewhere = !items.some((item) => isNavActive(pathname, item));
  const cell = "flex min-h-16 w-full flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors duration-200";
  const pill = "relative flex h-7 w-11 items-center justify-center rounded-full transition-colors duration-200";

  // The drawer is for phones only: close it if the screen becomes wider.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const onChange = () => wide.matches && setOpen(false);
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  return (
    <>
      <nav aria-label="Sections" className="glass fixed inset-x-0 bottom-0 z-30 rounded-none border-x-0 border-b-0 pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="flex px-2">
          {items.map((item) => {
            const active = isNavActive(pathname, item);
            const Icon = NAV_ICONS[item.icon];
            const off = offline && !opensOffline(item);
            return (
              <li key={item.id} className="min-w-0 flex-1">
                <Link
                  href={item.href}
                  {...offlineLink(off)}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={cn(cell, off && "opacity-40", active ? "text-ink" : "text-sage-ink hover:text-ink")}
                >
                  <span className={cn(pill, active && "bg-brand text-on-brand")}>
                    <Icon size={18} aria-hidden />
                    <NavDot show={active ? false : badges[item.id]} danger={item.id === "calls"} />
                  </span>
                  {item.short ?? item.label}
                </Link>
              </li>
            );
          })}
          <li className="min-w-0 flex-1">
            <button
              type="button"
              aria-label="More: all sections"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen(true)}
              className={cn(cell, elsewhere ? "text-ink" : "text-sage-ink hover:text-ink")}
            >
              <span className={cn(pill, elsewhere && "bg-brand text-on-brand")}>
                <Ellipsis size={18} aria-hidden />
                {!items.some((item) => item.id === "calls") && <NavDot show={badges.calls} danger />}
              </span>
              More
            </button>
          </li>
        </ul>
      </nav>
      {open && <NavDrawer {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Every section with its name. Not a native <dialog>: the sign-out question must be able to open above it. */
function NavDrawer({ role, pathname, badges, offline, logoutAction, onClose }: MenuProps & { onClose: () => void }) {
  const guard = useLogoutGuard();
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);

  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return close.current();
      if (e.key !== "Tab" || !panel.current?.contains(document.activeElement)) return;
      // Keep Tab inside the drawer.
      const all = panel.current.querySelectorAll<HTMLElement>('a[href]:not([tabindex="-1"]), button');
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (document.activeElement === edge) {
        e.preventDefault();
        (e.shiftKey ? all[all.length - 1] : all[0]).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus();
    };
  }, []);

  const row = "relative flex min-h-11 w-full items-center gap-3 rounded-full px-4 text-sm font-semibold";

  const link = (item: NavItem) => {
    const active = isNavActive(pathname, item);
    const Icon = NAV_ICONS[item.icon];
    const off = offline && !opensOffline(item);
    return (
      <li key={item.id}>
        <Link
          href={item.href}
          {...(off ? offlineLink(true) : { onClick: onClose })}
          aria-label={item.label}
          aria-current={active ? "page" : undefined}
          className={cn(row, active ? ROW_ACTIVE : ROW_IDLE, off && "opacity-40")}
        >
          <Icon size={20} aria-hidden className="shrink-0" />
          <span className="truncate">{item.label}</span>
          <NavDot show={active ? false : badges[item.id]} danger={item.id === "calls"} className="right-4 top-1/2 -translate-y-1/2" />
        </Link>
      </li>
    );
  };

  return (
    <div className="fixed inset-0 z-50 md:hidden">
      <div aria-hidden onClick={onClose} className="absolute inset-0 bg-black/60" />
      <nav
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="All sections"
        className="absolute inset-y-0 left-0 flex w-[min(18rem,85vw)] flex-col border-r border-line-strong bg-canvas pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex shrink-0 items-center justify-between py-2 pl-6 pr-3">
          <p className="text-sm font-bold">Menu & sections</p>
          <button type="button" aria-label="Close" onClick={onClose} className="flex size-11 items-center justify-center rounded-full text-ink-muted hover:bg-ink/5 hover:text-ink">
            <X size={20} aria-hidden />
          </button>
        </div>
        <ul className="nav-rail-list min-h-0 flex-1 overflow-y-auto px-3">{navFor(role, "main").map(link)}</ul>
        <ul className="nav-rail-list shrink-0 border-t border-line px-3 py-2">
          {navFor(role, "foot").map(link)}
          <li>
            <form action={logoutAction} onSubmit={guard}>
              <button type="submit" className={cn(row, SIGN_OUT_IDLE)}>
                <LogOut size={20} aria-hidden className="shrink-0" />
                Sign out
              </button>
            </form>
          </li>
        </ul>
      </nav>
    </div>
  );
}
