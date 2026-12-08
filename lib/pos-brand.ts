import type { Metadata } from "next";
import { normalizeHost, POS_HOST } from "@/lib/hosts";

// The browser tab (title, favicon, apple-touch-icon) and the installable app
// (manifest) of the POS, per restaurant. Logged out, the host decides (like
// lib/login-theme.ts); logged in, the restaurant of the login session does.
// Only public things, no database read here. Files live in public/brand/pos/
// (the service worker already treats /brand/ as static, see public/sw.js).

/** The old project domain: the Napoli demo. */
export const NAPOLI_HOST = "ai-voice-order-agent.vercel.app";

export type PosBrandKey = "olive" | "napoli" | "neutral";

export type PosBrand = { title: string; svg: string; png32: string; apple: string; manifest: string };

export const POS_BRANDS: Record<PosBrandKey, PosBrand> = {
  olive: {
    title: "Olive 'n Spice POS",
    svg: "/brand/pos/olive.svg",
    png32: "/brand/pos/olive-32.png",
    apple: "/brand/pos/olive-180.png",
    manifest: "/brand/pos/olive.webmanifest",
  },
  napoli: {
    title: "Napoli POS",
    svg: "/brand/pos/napoli.svg",
    png32: "/brand/pos/napoli-32.png",
    apple: "/brand/pos/napoli-180.png",
    manifest: "/brand/pos/napoli.webmanifest",
  },
  neutral: {
    title: "Restaurant POS",
    svg: "/pos-icon.svg",
    png32: "/brand/pos/neutral-32.png",
    apple: "/brand/pos/neutral-180.png",
    manifest: "/manifest.webmanifest",
  },
};

/**
 * `restaurantName` is the logged-in restaurant's name, or null when logged out.
 * A login wins over the host, so the tab never names another restaurant than the one on screen.
 */
export function posBrandKey(host: string | null | undefined, restaurantName: string | null): PosBrandKey {
  if (restaurantName !== null) {
    if (/olive/i.test(restaurantName)) return "olive";
    return /napoli/i.test(restaurantName) ? "napoli" : "neutral";
  }
  const name = normalizeHost(host);
  if (name === POS_HOST) return "olive";
  return name === NAPOLI_HOST ? "napoli" : "neutral";
}

export function posMetadata(key: PosBrandKey): Metadata {
  const b = POS_BRANDS[key];
  return {
    title: b.title,
    manifest: b.manifest,
    icons: {
      icon: [
        { url: b.png32, sizes: "32x32", type: "image/png" },
        { url: b.svg, sizes: "any", type: "image/svg+xml" },
      ],
      apple: [{ url: b.apple, sizes: "180x180", type: "image/png" }],
    },
    // The name under the icon when added to an iPhone/iPad home screen.
    other: { "apple-mobile-web-app-title": b.title },
  };
}
