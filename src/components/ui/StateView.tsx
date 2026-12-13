import type { ReactNode } from "react";
import { AlertTriangle, RotateCw, type LucideIcon } from "lucide-react";
import { Button } from "./Button";
import { cn } from "../../lib/utils";

export function ErrorState({
  title = "Не удалось загрузить данные",
  message,
  onRetry,
  action,
  className,
}: {
  title?: string;
  message?: string | null;
  onRetry?: () => void;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "glass flex flex-col items-center justify-center gap-3 rounded-3xl px-8 py-14 text-center",
        className,
      )}
    >
      <div className="grid h-12 w-12 place-items-center rounded-2xl border border-rose-300/20 bg-rose-400/10 text-rose-300">
        <AlertTriangle size={20} />
      </div>
      <div className="max-w-md">
        <p className="text-[15px] font-semibold text-white/90">{title}</p>
        {message && (
          <p className="mt-1.5 text-[12px] leading-relaxed text-white/45">{message}</p>
        )}
      </div>
      <div className="mt-1 flex items-center gap-2">
        {onRetry && (
          <Button size="sm" variant="soft" onClick={onRetry}>
            <RotateCw size={12} />
            Повторить
          </Button>
        )}
        {action}
      </div>
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-3xl border border-dashed border-white/[0.09] bg-white/[0.015] px-8 py-16 text-center",
        className,
      )}
    >
      <div className="grid h-12 w-12 place-items-center rounded-2xl border border-white/[0.08] bg-white/[0.04] text-white/35">
        <Icon size={20} />
      </div>
      <div className="max-w-sm">
        <p className="text-[14px] font-semibold text-white/80">{title}</p>
        {description && (
          <p className="mt-1.5 text-[12px] leading-relaxed text-white/35">{description}</p>
        )}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}
