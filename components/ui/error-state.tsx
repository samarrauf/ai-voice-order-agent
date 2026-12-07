import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { Card } from "./card";
import { EmptyState } from "./empty-state";

/** A page or section that could not load: friendly words, no technical detail, and (optionally) a button. */
export function ErrorState({
  title,
  message = "Please refresh the page. If it keeps happening, check the internet connection.",
  action,
}: {
  title: string;
  message?: string;
  action?: ReactNode;
}) {
  return (
    <Card>
      <div role="alert" className="flex min-h-64 flex-col items-center justify-center">
        <EmptyState className="pb-4" icon={<CircleAlert size={20} />} title={title} message={message} />
        {action}
      </div>
    </Card>
  );
}
