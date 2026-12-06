"use client";

import Link from "next/link";
import { CloudOff, RefreshCw, TriangleAlert } from "lucide-react";
import { cn } from "@/components/ui";
import { bannerFor } from "@/lib/offline-queue";
import { useOffline } from "./offline-provider";

/** The strip under the top bar: "Offline", "3 pending", "log in again", "needs review". Hidden when all is well. */
export function OfflineBanner() {
  const off = useOffline();
  if (!off) return null;
  const banner = bannerFor({
    online: off.online,
    pending: off.pending,
    review: off.reviews.length,
    rejected: off.entries.filter((e) => e.status === "rejected").length,
    needsLogin: off.needsLogin,
    syncing: off.syncing,
    blocked: off.blocked,
  });
  if (!banner) return null;
  const Icon = banner.tone === "offline" ? CloudOff : banner.tone === "warning" ? TriangleAlert : RefreshCw;
  return (
    <div
      role="status"
      aria-live="polite"
      data-offline-banner={banner.tone}
      className={cn(
        "flex items-center gap-2.5 px-4 py-2 text-sm font-semibold sm:px-6",
        banner.tone === "offline" && "bg-ink text-canvas",
        banner.tone === "warning" && "bg-highlight/20 text-ink",
        banner.tone === "info" && "bg-sage/15 text-ink",
      )}
    >
      <Icon size={16} aria-hidden className={cn("shrink-0", off.syncing && banner.tone === "info" && "animate-spin")} />
      <span className="min-w-0 flex-1">{banner.text}</span>
      {banner.action && (
        <Link href={banner.action.href} className="shrink-0 rounded-full border border-current px-3 py-1 text-xs font-bold">
          {banner.action.label}
        </Link>
      )}
    </div>
  );
}
