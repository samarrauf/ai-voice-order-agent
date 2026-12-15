"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BellRing, Volume2 } from "lucide-react";
import { cn } from "@/components/ui";
import { can, type StaffRole } from "@/lib/permissions";
import { displayName, needsRing, waitMinutes, waitTone } from "@/lib/whatsapp/chat-state";
import type { ChatRow } from "@/lib/whatsapp/staff-actions";
import { useOffline } from "./offline/offline-provider";

// W1b: "a WhatsApp customer needs a person", on every dashboard page.
//   - polls /api/staff/whatsapp?view=summary every 5 s (15 s while the tab is hidden, 60 s while WhatsApp is off).
//   - red count on the Conversations nav item, a banner with the names under the top bar, and a sound
//     that repeats until somebody opens the chat. Browsers allow sound only after a tap, so there is an
//     "Awaaz chalu karo" button (any first tap on the page also switches it on).

const POLL_MS = 5_000;
const HIDDEN_POLL_MS = 15_000;
const IDLE_POLL_MS = 60_000;
const RING_MS = 6_000;

type Ctx = { needed: ChatRow[]; count: number; /** Time of the last poll. */ now: number; soundReady: boolean; enableSound: () => void; refresh: () => void };

const Context = createContext<Ctx | null>(null);
export const useWhatsAppAlert = () => useContext(Context);

/** Three short high notes: different from the online-order beep. */
function ring(ctx: AudioContext) {
  const now = ctx.currentTime;
  for (const [i, freq] of [1046, 1046, 1568].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = freq;
    const t = now + i * 0.22;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.2);
  }
}

export function WhatsAppAlertProvider({ role, children }: { role: StaffRole; children: ReactNode }) {
  const allowed = can(role, "handle_conversations");
  const online = useOffline()?.online ?? true;
  const [needed, setNeeded] = useState<ChatRow[]>([]);
  const [now, setNow] = useState(0);
  const [soundReady, setSoundReady] = useState(false);
  const [nonce, setNonce] = useState(0);
  const audio = useRef<AudioContext | null>(null);

  const enableSound = useCallback(() => {
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      audio.current ??= new AC();
      void audio.current.resume().then(() => setSoundReady(audio.current?.state === "running"));
    } catch {
      /* no sound on this device */
    }
  }, []);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!allowed) return;
    window.addEventListener("pointerdown", enableSound, { passive: true });
    window.addEventListener("keydown", enableSound);
    return () => {
      window.removeEventListener("pointerdown", enableSound);
      window.removeEventListener("keydown", enableSound);
    };
  }, [allowed, enableSound]);

  useEffect(() => {
    if (!allowed || !online) return;
    let stop = false;
    let timer = 0;
    let idle = false;
    const tick = async () => {
      window.clearTimeout(timer);
      try {
        const res = await fetch("/api/staff/whatsapp?view=summary", { cache: "no-store" });
        if (res.ok && !stop) {
          const json = (await res.json()) as { enabled?: boolean; needed?: ChatRow[] };
          if (!stop) {
            setNeeded(json.needed ?? []);
            setNow(Date.now());
            idle = !json.enabled && !json.needed?.length;
          }
        }
      } catch {
        /* network blip: try next time */
      }
      if (!stop) timer = window.setTimeout(tick, idle ? IDLE_POLL_MS : document.visibilityState === "visible" ? POLL_MS : HIDDEN_POLL_MS);
    };
    const onVisible = () => document.visibilityState === "visible" && void tick();
    document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [allowed, online, nonce]);

  const ringing = needed.some(needsRing);
  useEffect(() => {
    if (!ringing || !soundReady) return;
    const play = () => {
      if (audio.current?.state !== "running") return;
      try {
        ring(audio.current);
      } catch {
        /* ignore */
      }
    };
    play();
    const id = window.setInterval(play, RING_MS);
    return () => window.clearInterval(id);
  }, [ringing, soundReady]);

  const value = useMemo<Ctx>(() => ({ needed, count: needed.length, now, soundReady, enableSound, refresh }), [needed, now, soundReady, enableSound, refresh]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function EnableSoundButton({ className }: { className?: string }) {
  const ctx = useWhatsAppAlert();
  if (!ctx) return null;
  return (
    <button
      type="button"
      onClick={ctx.enableSound}
      disabled={ctx.soundReady}
      className={cn(
        "inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-raised px-4 text-sm font-semibold hover:border-line-strong disabled:opacity-60",
        className,
      )}
    >
      <Volume2 size={16} aria-hidden />
      {ctx.soundReady ? "Awaaz chalu hai" : "Awaaz chalu karo"}
    </button>
  );
}

/** Inside the sticky top bar, so it stays on screen on every page. */
export function WhatsAppBanner() {
  const ctx = useWhatsAppAlert();
  if (!ctx || ctx.count === 0) return null;
  const first = ctx.needed[0];
  const minutes = waitMinutes(first.handoff_at, ctx.now);
  const red = waitTone(minutes) === "red";
  return (
    <div role="alert" className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-2 sm:px-6", red ? "border-danger bg-danger/20" : "border-warning bg-warning/15")}>
      <BellRing size={18} aria-hidden className={cn("dot-pulse", red ? "text-danger" : "text-warning")} />
      <Link href={`/dashboard/conversations?chat=${first.id}`} className="min-w-0 text-sm font-bold hover:underline">
        {displayName(first)} ko insan chahiye
        <span className="font-medium text-ink-muted"> · {minutes} min se intezar</span>
        {ctx.count > 1 && <span className="font-medium text-ink-muted"> · aur {ctx.count - 1}</span>}
      </Link>
      {!ctx.soundReady && <EnableSoundButton className="ml-auto" />}
    </div>
  );
}
