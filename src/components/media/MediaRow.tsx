import { type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "../../lib/utils";
import { useDragScroll } from "../../hooks/useDragScroll";
import type { MediaItem } from "../../lib/types";
import { MediaCard } from "./MediaCard";

interface MediaRowProps {
  title: string;
  eyebrow?: string;
  subtitle?: string;
  items?: MediaItem[];
  children?: ReactNode;
  actionLabel?: string;
  actionHref?: string;
  headerAction?: ReactNode;
  className?: string;
  cardProgress?: Record<string, number>;
}

export function MediaRow({
  title,
  eyebrow,
  subtitle,
  items,
  children,
  actionLabel = "Все",
  actionHref,
  headerAction,
  className,
  cardProgress,
}: MediaRowProps) {
  const { ref: scroller, dragging, handlers } = useDragScroll<HTMLDivElement>();
  const navigate = useNavigate();

  const scroll = (direction: 1 | -1) => {
    const element = scroller.current;
    if (!element) return;
    element.scrollBy({ left: direction * Math.max(560, element.clientWidth * 0.78), behavior: "smooth" });
  };

  return (
    <section className={cn("group/row relative", className)}>
      <div className="mb-4 flex items-end justify-between gap-4 px-1">
        <div>
          {eyebrow && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.22em] text-mint-300/70">
              {eyebrow}
            </p>
          )}
          <div className="flex items-center gap-3">
            <h2 className="text-[19px] font-semibold tracking-[-0.03em] text-white/95">
              {title}
            </h2>
            {items && (
              <span className="rounded-full border border-white/[0.06] bg-white/[0.035] px-2 py-0.5 text-[10px] text-white/30">
                {items.length}
              </span>
            )}
          </div>
          {subtitle && <p className="mt-1 text-[11.5px] text-white/35">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-1.5">
          {headerAction}
          <button
            type="button"
            onClick={() => scroll(-1)}
            className="grid h-7 w-7 place-items-center rounded-full border border-white/[0.07] bg-white/[0.03] text-white/45 opacity-0 transition hover:bg-white/[0.09] hover:text-white group-hover/row:opacity-100"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            onClick={() => scroll(1)}
            className="grid h-7 w-7 place-items-center rounded-full border border-white/[0.07] bg-white/[0.03] text-white/45 opacity-0 transition hover:bg-white/[0.09] hover:text-white group-hover/row:opacity-100"
          >
            <ChevronRight size={14} />
          </button>
          {actionHref && (
            <button
              type="button"
              onClick={() => navigate(actionHref)}
              className="ml-1 flex items-center gap-1 text-[11.5px] font-medium text-white/35 transition hover:text-mint-200"
            >
              {actionLabel}
              <ArrowRight size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="relative">
        <div
          ref={scroller}
          {...handlers}
          className={cn(
            "row-mask no-scrollbar flex select-none gap-4 overflow-x-auto px-1 pb-5 pt-1",
            dragging ? "cursor-grabbing" : "cursor-grab",
          )}
        >
          {items
            ? items.map((item, index) => (
                <MediaCard
                  key={`${item.mediaType}-${item.id}`}
                  item={item}
                  index={index}
                  progress={cardProgress?.[`${item.mediaType}-${item.id}`]}
                />
              ))
            : children}
        </div>
      </div>
    </section>
  );
}
