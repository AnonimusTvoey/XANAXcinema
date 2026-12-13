import { motion } from "framer-motion";
import { useNavigate } from "react-router-dom";
import { Heart, Play, Star, Trash2 } from "lucide-react";
import type { LibraryEntry } from "../../lib/types";
import { cn, spring, statusMeta } from "../../lib/utils";
import { PosterImage } from "../ui/PosterImage";

interface LibraryCardProps {
  entry: LibraryEntry;
  index?: number;
  onFavorite: (entry: LibraryEntry) => void;
  onRemove: (entry: LibraryEntry) => void;
}

export function LibraryCard({ entry, index = 0, onFavorite, onRemove }: LibraryCardProps) {
  const navigate = useNavigate();
  const meta = statusMeta[entry.status] ?? statusMeta.planned;

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ ...spring, delay: Math.min(index * 0.03, 0.3) }}
      className="group relative"
    >
      <div className="relative aspect-[2/3] overflow-hidden rounded-[20px] border border-white/[0.07] bg-ink-850 shadow-card">
        <PosterImage
          src={entry.poster}
          title={entry.title}
          className="h-full w-full"
          rounded="rounded-[20px]"
          imageClassName="transition-transform duration-700 group-hover:scale-[1.04]"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/10 to-transparent opacity-90" />

        <div className="absolute left-2.5 right-2.5 top-2.5 flex items-start justify-between gap-2">
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border border-white/10 bg-ink-950/65 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider backdrop-blur-md",
              meta.color,
            )}
          >
            <span className={cn("h-1 w-1 rounded-full", meta.dot)} />
            {meta.short}
          </span>
          <button
            type="button"
            onClick={() => onFavorite(entry)}
            className={cn(
              "grid h-7 w-7 place-items-center rounded-full border border-white/15 bg-ink-950/55 backdrop-blur-md transition hover:scale-110",
              entry.favorite ? "text-rose-300" : "text-white/50 hover:text-rose-200",
            )}
            title={entry.favorite ? "Убрать из избранного" : "В избранное"}
          >
            <Heart size={12} className={cn(entry.favorite && "fill-rose-300")} />
          </button>
        </div>

        <div className="absolute inset-0 flex items-center justify-center">
          <button
            type="button"
            onClick={() => navigate(`/title/${entry.mediaType}/${entry.tmdbId}?play=1`)}
            className="grid h-12 w-12 translate-y-2 place-items-center rounded-full border border-white/30 bg-white/15 text-white opacity-0 shadow-[0_10px_30px_rgba(0,0,0,.5)] backdrop-blur-xl transition-all duration-300 hover:scale-105 hover:bg-mint-300 hover:text-ink-950 group-hover:translate-y-0 group-hover:opacity-100"
          >
            <Play size={17} className="ml-0.5 fill-current" />
          </button>
        </div>

        <div className="absolute inset-x-0 bottom-0 p-3">
          <div className="flex items-center gap-1.5">
            {entry.year && <span className="text-[9.5px] text-white/40">{entry.year}</span>}
            {entry.rating ? (
              <span className="inline-flex items-center gap-0.5 text-[9.5px] font-medium text-mint-200/90">
                <Star size={8} className="fill-mint-300/80 text-mint-300/80" />
                {entry.rating.toFixed(1)}
              </span>
            ) : null}
          </div>
          <p
            onClick={() => navigate(`/title/${entry.mediaType}/${entry.tmdbId}`)}
            className="mt-0.5 line-clamp-2 cursor-pointer text-[12.5px] font-medium leading-snug text-white drop-shadow"
          >
            {entry.title}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onRemove(entry)}
          className="absolute right-2.5 top-11 grid h-7 w-7 place-items-center rounded-full border border-rose-300/25 bg-rose-500/15 text-rose-200 opacity-0 backdrop-blur-md transition hover:bg-rose-500/30 group-hover:opacity-100"
          title="Удалить из библиотеки"
        >
          <Trash2 size={11} />
        </button>
      </div>
    </motion.div>
  );
}
