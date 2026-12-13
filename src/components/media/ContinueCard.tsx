import { motion } from "framer-motion";
import { useNavigate } from "react-router-dom";
import { Play, RotateCcw } from "lucide-react";
import type { ProgressEntry } from "../../lib/types";
import { cn, formatTime, percent, spring } from "../../lib/utils";
import { PosterImage } from "../ui/PosterImage";

export function ContinueCard({ entry, index = 0 }: { entry: ProgressEntry; index?: number }) {
  const navigate = useNavigate();
  const progress = percent(entry.position, entry.duration);
  const isSeries = entry.mediaType === "tv";
  // Card click: just open the title page (at the watched episode, paused).
  const open = () => {
    const query = new URLSearchParams();
    if (isSeries) {
      query.set("season", String(entry.season));
      query.set("episode", String(entry.episode));
    }
    navigate(`/title/${entry.mediaType}/${entry.tmdbId}?${query.toString()}`);
  };

  // Play button: resume playback from exactly where the user stopped.
  const resumeOpen = () => {
    const query = new URLSearchParams();
    if (isSeries) {
      query.set("season", String(entry.season));
      query.set("episode", String(entry.episode));
    }
    query.set("resume", "1");
    navigate(`/title/${entry.mediaType}/${entry.tmdbId}?${query.toString()}`);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...spring, delay: Math.min(index * 0.04, 0.32) }}
      whileHover={{ y: -4 }}
      onClick={open}
      className="group relative w-[330px] shrink-0 cursor-pointer overflow-hidden rounded-[22px] border border-white/[0.07] bg-ink-850"
    >
      <div className="relative aspect-[16/9] w-full overflow-hidden">
        <PosterImage
          src={entry.backdrop || entry.poster}
          title={entry.title}
          className="h-full w-full"
          rounded="rounded-none"
          imageClassName="scale-[1.02] transition-transform duration-700 group-hover:scale-[1.06]"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/25 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-ink-950/70 via-transparent to-transparent" />

        <div className="absolute left-3.5 top-3.5 flex items-center gap-1.5">
          <span className="flex items-center gap-1 rounded-full border border-white/10 bg-ink-950/60 px-2 py-0.5 text-[9.5px] text-white/60 backdrop-blur">
            <RotateCcw size={9} />
            {formatTime(entry.position)} / {formatTime(entry.duration)}
          </span>
        </div>

        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-3.5">
          <div className="min-w-0">
            <p className="truncate text-[13px] font-semibold text-white">{entry.title}</p>
            <p className="mt-0.5 truncate text-[10.5px] text-white/45">
              {entry.episodeTitle || (isSeries ? "Продолжить серию" : "Продолжить фильм")}
            </p>
          </div>
          <motion.button
            type="button"
            title="Продолжить с того же места"
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.96 }}
            onClick={(event) => {
              event.stopPropagation();
              resumeOpen();
            }}
            className="flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/25 bg-white/15 px-3 text-[10.5px] font-semibold text-white backdrop-blur-lg transition group-hover:bg-white group-hover:text-ink-950"
          >
            <Play size={12} className="fill-current" />
            Продолжить с того же места
          </motion.button>
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/[0.08]">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${progress}%` }}
          transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          className="h-full rounded-r-full bg-white/45"
        />
      </div>
      <div className={cn("pointer-events-none absolute inset-0 rounded-[22px] ring-1 ring-inset ring-white/[0.06]")} />
    </motion.div>
  );
}
