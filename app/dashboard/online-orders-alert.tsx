"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BellRing, Volume2, VolumeX, X } from "lucide-react";
import { can, type StaffRole } from "@/lib/permissions";
import { IDLE_POLL_MS, POLL_MS, titleWithCount } from "@/lib/online-inbox";
import { useOffline } from "./offline/offline-provider";
import { useEventEnquiriesAlert } from "./event-enquiries-alert";
import { useWhatsAppAlert } from "./whatsapp-alert";

// D2: "a new website order is waiting", on every dashboard page.
//   - asks /api/staff/online-orders?view=summary every 12 s (every 60 s when online ordering is off and
//     nothing waits); the Online Orders page polls the full list itself and reports the count here.
//   - the number shows on the nav item, in front of the tab title ("(2) Online Orders"), and a short
//     beep plays when it goes UP (mute button; browsers allow sound only after the first tap/click,
//     so the sound is switched on by the first pointer press on the page).
//   - offline: no polling (the inbox needs the internet; B8 offline rules unchanged).
// No new package: the beep is two Web Audio oscillator notes.

const PAGE = "/dashboard/online-orders";
const MUTE_KEY = "online-orders-muted";

type Ctx = {
  count: number;
  /** The inbox page reports the number it just loaded. */
  report: (count: number) => void;
  muted: boolean;
  toggleMute: () => void;
  /** False until the browser allowed sound (first tap/click). */
  soundReady: boolean;
};

const Context = createContext<Ctx | null>(null);
export const useOnlineOrdersAlert = () => useContext(Context);

function beep(ctx: AudioContext) {
  const now = ctx.currentTime;
  for (const [i, freq] of [880, 1320].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const t = now + i * 0.18;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.17);
  }
}

export function OnlineOrdersAlertProvider({ role, initialCount, children }: { role: StaffRole; initialCount: number; children: ReactNode }) {
  const allowed = can(role, "handle_online_orders");
  const allowedEvents = can(role, "handle_event_enquiries");
  const pathname = usePathname();
  const onPage = pathname.startsWith(PAGE);
  const online = useOffline()?.online ?? true;
  // D4b: waiting event enquiries are added to the ONE "(n)" in the tab title.
  const eventCount = useEventEnquiriesAlert()?.count ?? 0;
  // W1b: chats waiting for a person join the same "(n)".
  const chatCount = useWhatsAppAlert()?.count ?? 0;
  const [count, setCount] = useState(initialCount);
  const [enabled, setEnabled] = useState(true);
  const [muted, setMuted] = useState(false);
  const [soundReady, setSoundReady] = useState(false);
  const [toast, setToast] = useState<number | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const last = useRef(initialCount);
  const mutedRef = useRef(false);

  useEffect(() => {
    try {
      const m = window.localStorage.getItem(MUTE_KEY) === "1";
      mutedRef.current = m;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the browser after hydration
      setMuted(m);
    } catch {
      /* private mode: stays unmuted */
    }
  }, []);

  // Browsers block sound until the user touches the page: make the audio context on the first press.
  useEffect(() => {
    if (!allowed) return;
    const unlock = () => {
      try {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        audio.current ??= new AC();
        void audio.current.resume().then(() => setSoundReady(audio.current?.state === "running"));
      } catch {
        /* no sound on this device */
      }
    };
    window.addEventListener("pointerdown", unlock, { once: false, passive: true });
    window.addEventListener("keydown", unlock, { once: false });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [allowed]);

  const report = useCallback(
    (n: number) => {
      const up = n > last.current;
      last.current = n;
      setCount(n);
      if (!up) return;
      if (!onPage) setToast(n);
      if (!mutedRef.current && audio.current?.state === "running") {
        try {
          beep(audio.current);
        } catch {
          /* ignore */
        }
      }
    },
    [onPage],
  );

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      const next = !m;
      mutedRef.current = next;
      try {
        window.localStorage.setItem(MUTE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  // The badge poll (not on the inbox page itself: it polls the full list and reports).
  useEffect(() => {
    if (!allowed || onPage || !online) return;
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/staff/online-orders?view=summary`, { cache: "no-store" });
        if (!res.ok || stop) return;
        const json = (await res.json()) as { pending?: number; enabled?: boolean };
        if (stop) return;
        setEnabled(!!json.enabled);
        report(Number(json.pending ?? 0));
      } catch {
        /* network blip: try next time */
      }
    };
    void tick();
    const id = window.setInterval(tick, enabled || last.current > 0 ? POLL_MS : IDLE_POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [allowed, onPage, online, enabled, report]);

  // "(2) Online Orders": the number in front of whatever title the page has (Next may set it later too).
  useEffect(() => {
    if (!allowed && !allowedEvents) return;
    const apply = () => {
      const next = titleWithCount(document.title, count + chatCount + (allowedEvents ? eventCount : 0));
      if (document.title !== next) document.title = next;
    };
    apply();
    const titleEl = document.querySelector("title");
    const obs = new MutationObserver(apply);
    if (titleEl) obs.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return () => obs.disconnect();
  }, [allowed, allowedEvents, count, chatCount, eventCount, pathname]);

  const value = useMemo<Ctx>(() => ({ count, report, muted, toggleMute, soundReady }), [count, report, muted, toggleMute, soundReady]);
  return (
    <Context.Provider value={value}>
      {children}
      {toast !== null && count > 0 && !onPage && (
        <div role="status" className="glass fixed bottom-24 right-4 z-50 flex items-center gap-3 rounded-2xl border-2 border-highlight px-4 py-3 shadow-xl md:bottom-6">
          <BellRing size={20} aria-hidden className="dot-pulse text-highlight" />
          <Link href={PAGE} onClick={() => setToast(null)} className="text-sm font-semibold hover:underline">
            {count === 1 ? "1 online order waiting" : `${count} online orders waiting`}
          </Link>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss" className="rounded-full p-1 text-ink-faint hover:text-ink">
            <X size={16} />
          </button>
        </div>
      )}
    </Context.Provider>
  );
}

/** Mute / unmute the beep (shown on the inbox page). */
export function MuteButton() {
  const ctx = useOnlineOrdersAlert();
  if (!ctx) return null;
  return (
    <button
      type="button"
      onClick={ctx.toggleMute}
      aria-pressed={ctx.muted}
      className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-raised px-4 text-sm font-semibold hover:border-line-strong"
    >
      {ctx.muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
      {ctx.muted ? "Sound off" : ctx.soundReady ? "Sound on" : "Sound on (tap page once)"}
    </button>
  );
}
