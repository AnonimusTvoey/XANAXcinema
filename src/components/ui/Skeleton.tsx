import { cn } from "../../lib/utils";

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("shimmer-bg rounded-xl bg-white/[0.035]", className)} />;
}

export function PosterSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-3", className)}>
      <Skeleton className="aspect-[2/3] w-full rounded-2xl" />
      <Skeleton className="h-3 w-4/5" />
      <Skeleton className="h-2.5 w-2/5" />
    </div>
  );
}

export function RowSkeleton({ count = 7 }: { count?: number }) {
  return (
    <div className="space-y-4">
      <Skeleton className="h-5 w-52" />
      <div className="flex gap-4 overflow-hidden">
        {Array.from({ length: count }).map((_, index) => (
          <PosterSkeleton
            key={index}
            className="w-[176px] shrink-0"
          />
        ))}
      </div>
    </div>
  );
}

export function HeroSkeleton() {
  return (
    <div className="relative h-[560px] w-full overflow-hidden rounded-[32px] border border-white/[0.05]">
      <Skeleton className="absolute inset-0 rounded-[32px]" />
      <div className="absolute bottom-14 left-12 w-[540px] space-y-5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-14 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
        <div className="flex gap-3 pt-2">
          <Skeleton className="h-12 w-40 rounded-2xl" />
          <Skeleton className="h-12 w-36 rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
