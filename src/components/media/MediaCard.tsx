import { useRef } from "react";
import { motion, useMotionValue, useSpring, useTransform } from "framer-motion";
import { useNavigate } from "react-router-dom";
import { Play, Star } from "lucide-react";
import type { MediaItem } from "../../lib/types";
import { cn, percent, spring } from "../../lib/utils";
import { PosterImage } from "../ui/PosterImage";

interface MediaCardProps {
  item: MediaItem;
  progress?: number;
  favorite?: boolean;
  index?: number;
  className?: string;
  onQuickFavorite?: (item: MediaItem) => void;
}

export function MediaCard({ item, progress, index = 0, className }: MediaCardProps) {
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const pointerX = useMotionValue(0);
  const pointerY = useMotionValue(0);
  const rotateX = useSpring(useTransform(pointerY, [-0.5, 0.5], [6, -6]), {
    stiffness: 260,
    damping: 28,
  });
  const rotateY = useSpring(useTransform(pointerX, [-0.5, 0.5], [-7, 7]), {
    stiffness: 260,
    damping: 28,
  });

  const handleMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    pointerX.set((event.clientX - rect.left) / rect.width - 0.5);
    pointerY.set((event.clientY - rect.top) / rect.height - 0.5);
  };

  const reset = () => {
    pointerX.set(0);
    pointerY.set(0);
  };

  const open = () => navigate(`/title/${item.mediaType}/${item.id}`);

  return (
    <motion.div
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: Math.min(index * 0.035, 0.35) }}
      className={cn("group relative w-[178px] shrink-0 select-none", className)}
      style={{ perspective: 900 }}
    >
      <motion.div
        ref={ref}
        onMouseMove={handleMove}
        onMouseLeave={reset}
        onClick={open}
        whileHover={{ scale: 1.025 }}
        transition={spring}
        style={{ rotateX, rotateY, transformStyle: "preserve-3d" }}
        className="relative cursor-pointer"
      >
        <div
          className="relative aspect-[2/3] w-full overflow-hidden rounded-[20px] bg-ink-850 shadow-card ring-1 ring-white/[0.08] transition-shadow duration-500 group-hover:shadow-[0_28px_70px_-22px_rgba(0,0,0,.95)]"
          style={{ boxShadow: "0 22px 50px -28px rgba(0,0,0,.9)" }}
        >
          <PosterImage
            src={item.poster}
            title={item.title}
            className="h-full w-full"
            rounded="rounded-[20px]"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-ink-950/85 via-ink-950/5 to-transparent opacity-80 transition-opacity duration-500 group-hover:opacity-95" />

          <div className="absolute left-2.5 right-2.5 top-2.5 flex items-start justify-between gap-2">
            <div className="flex flex-col gap-1.5">
              {item.isAnime && (
                <span className="rounded-full border border-aura-300/30 bg-aura-500/20 px-2 py-0.5 text-[9px] font-semibold tracking-[0.14em] text-aura-100 backdrop-blur-md">
                  ANIME
                </span>
              )}
              {item.rating > 0 && (
                <span className="inline-flex w-fit items-center gap-1 rounded-full border border-white/10 bg-ink-950/55 px-1.5 py-0.5 text-[10px] font-semibold text-white/85 backdrop-blur-md">
                  <Star size={9} className="fill-mint-300 text-mint-300" />
                  {item.rating.toFixed(1)}
                </span>
              )}
            </div>
          </div>

          <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-300 group-hover:opacity-100">
            <motion.div
              initial={{ scale: 0.8 }}
              whileHover={{ scale: 1.08 }}
              className="grid h-12 w-12 place-items-center rounded-full border border-white/30 bg-white/15 shadow-[0_10px_30px_rgba(0,0,0,.5)] backdrop-blur-xl"
            >
              <Play size={17} className="ml-0.5 fill-white text-white" />
            </motion.div>
          </div>

          <div className="absolute inset-x-0 bottom-0 p-3">
            <p className="line-clamp-2 text-[12.5px] font-medium leading-snug text-white drop-shadow">
              {item.title}
            </p>
            <div className="mt-1 flex items-center gap-2 text-[10px] text-white/45">
              {item.year && <span>{item.year}</span>}
              {item.originalTitle && item.originalTitle !== item.title && (
                <span className="truncate">{item.originalTitle}</span>
              )}
            </div>
          </div>

          {progress !== undefined && progress > 0 && (
            <div className="absolute bottom-0 left-0 right-0 h-[3px] bg-white/10">
              <div
                className="h-full rounded-r-full bg-gradient-to-r from-mint-300 to-sky2-300"
                style={{ width: `${percent(progress, 100)}%` }}
              />
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
