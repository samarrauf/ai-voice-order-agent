"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarHeart, Volume2, VolumeX, X } from "lucide-react";
import { can, type StaffRole } from "@/lib/permissions";
import { EVENT_IDLE_POLL_MS, EVENT_POLL_MS, eventCountLabel } from "@/lib/event-enquiry";
import { useOffline } from "./offline/offline-provider";

// D4b: "a new event enquiry is waiting", on every dashboard page (same pattern as the D2 online orders alert).
//   - asks /api/staff/event-enquiries?view=summary every 12 s (every 60 s when the switch is off and nothing waits);
//   - the number shows on the Bookings nav item and in front of the tab title (the Online Orders alert adds it
//     to its own count, so there is ONE "(n)" in the title); a short beep plays when the number goes UP
//     (mute button on the Event enquiries tab; the sound switches on at the first tap/click on the page);
//   - offline: no polling (event enquiries need the internet).
// No new package: the beep is two Web Audio oscillator notes.

const PAGE = "/dashboard/bookings?tab=events";
const MUTE_KEY = "event-enquiries-muted";

type Ctx = {
  count: number;
  /** The Event enquiries tab reports the number it just loaded. */
  report: (count: number) => void;
  muted: boolean;
  toggleMute: () => void;
  soundReady: boolean;
};

const Context = createContext<Ctx | null>(null);
export const useEventEnquiriesAlert = () => useContext(Context);

function beep(ctx: AudioContext) {
  const now = ctx.currentTime;
  for (const [i, freq] of [660, 990, 1320].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const t = now + i * 0.16;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.15);
  }
}

export function EventEnquiriesAlertProvider({ role, initialCount, children }: { role: StaffRole; initialCount: number; children: ReactNode }) {
  const allowed = can(role, "handle_event_enquiries");
  const online = useOffline()?.online ?? true;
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
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [allowed]);

  const report = useCallback((n: number) => {
    const up = n > last.current;
    last.current = n;
    setCount(n);
    if (!up) return;
    setToast(n);
    if (!mutedRef.current && audio.current?.state === "running") {
      try {
        beep(audio.current);
      } catch {
        /* ignore */
      }
    }
  }, []);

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

  // The badge poll runs on every page, including the tab itself, so the beep never depends on which page is open.
  useEffect(() => {
    if (!allowed || !online) return;
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/staff/event-enquiries?view=summary`, { cache: "no-store" });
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
    const id = window.setInterval(tick, enabled || last.current > 0 ? EVENT_POLL_MS : EVENT_IDLE_POLL_MS);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [allowed, online, enabled, report]);

  const value = useMemo<Ctx>(() => ({ count, report, muted, toggleMute, soundReady }), [count, report, muted, toggleMute, soundReady]);
  return (
    <Context.Provider value={value}>
      {children}
      {toast !== null && count > 0 && (
        <div role="status" className="glass fixed bottom-24 left-4 z-50 flex items-center gap-3 rounded-2xl border-2 border-highlight px-4 py-3 shadow-xl md:bottom-6">
          <CalendarHeart size={20} aria-hidden className="dot-pulse text-highlight" />
          <Link href={PAGE} onClick={() => setToast(null)} className="text-sm font-semibold hover:underline">
            {eventCountLabel(count)}
          </Link>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss" className="rounded-full p-1 text-ink-faint hover:text-ink">
            <X size={16} />
          </button>
        </div>
      )}
    </Context.Provider>
  );
}

/** Mute / unmute the beep (shown on the Event enquiries tab). */
export function EventMuteButton() {
  const ctx = useEventEnquiriesAlert();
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
