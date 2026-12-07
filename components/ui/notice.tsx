import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, Info } from "lucide-react";
import { cn } from "./cn";

const TONE = {
  ok: { box: "border-success/35 bg-success/12 text-ink", icon: CircleCheck, colour: "text-success" },
  error: { box: "border-danger/35 bg-danger/12 text-ink", icon: CircleAlert, colour: "text-danger" },
  info: { box: "border-line-strong bg-raised text-ink", icon: Info, colour: "text-ink-muted" },
} as const;

/** The one message style after an action (saved, refused, network problem). Errors are announced at once. */
export function Notice({ tone = "info", children, className }: { tone?: keyof typeof TONE; children: ReactNode; className?: string }) {
  const t = TONE[tone];
  const Icon = t.icon;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-sm", t.box, className)}>
      <Icon size={17} aria-hidden className={cn("mt-0.5 shrink-0", t.colour)} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
