import { Skeleton, SkeletonCard } from "./skeleton";

/** Loading placeholder for a normal dashboard page: heading, then a few cards. */
export function PageSkeleton({ label = "Loading the page", cards = 6 }: { label?: string; cards?: number }) {
  return (
    <div role="status" aria-label={label}>
      <Skeleton className="h-10 w-48" />
      <Skeleton className="mt-3 h-4 w-64 max-w-full" />
      <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: cards }, (_, i) => (
          <SkeletonCard key={i} />
        ))}
      </div>
    </div>
  );
}
