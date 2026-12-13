import type { Episode, ProgressEntry } from "../../lib/types";
import {
  cn,
  formatRuntime,
  percent,
} from "../../lib/utils";
import { PosterImage } from "../ui/PosterImage";
import { Skeleton } from "../ui/Skeleton";
import { Check, Play, Star } from "lucide-react";

interface EpisodeGridProps {
  season: number;
  episodes: Episode[];
  loading: boolean;
  /** Fetch failure message — shown with a retry instead of the misleading
      "no episodes" empty text (previously errors were silent). */
  error?: string | null;
  onRetry?: () => void;
  selectedEpisode: number;
  progressMap: Map<string, ProgressEntry>;
  onSelect: (episode: number) => void;
  /** Play this episode right away (▶ button); when omitted cards only select. */
  onPlay?: (episode: number) => void;
}

export function EpisodeGrid({
  season,
  episodes,
  loading,
  error,
  onRetry,
  selectedEpisode,
  progressMap,
  onSelect,
  onPlay,
}: EpisodeGridProps) {
  if (loading && episodes.length === 0) {
    return (
      <div className="grid gap-2.5 xl:grid-cols-2">
        {Array.from({ length: 6 }).map((_, index) => (
          <div
            key={index}
            className="flex gap-3 rounded-2xl border border-white/[0.055] p-2.5"
          >
            <Skeleton className="aspect-video w-[132px] shrink-0 rounded-xl" />
            <div className="flex-1 space-y-2 py-1">
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="h-2.5 w-full" />
              <Skeleton className="h-2.5 w-4/5" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (!loading && episodes.length === 0) {
    if (error) {
      return (
        <div className="rounded-2xl border border-dashed border-white/[0.08] px-4 py-8 text-center">
          <p className="text-[11.5px] text-white/45">
            Не удалось загрузить серии: {error}
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 rounded-full border border-white/[0.12] bg-white/[0.06] px-4 py-1.5 text-[11px] font-medium text-white/75 transition hover:bg-white/[0.11] hover:text-white active:scale-[0.97]"
            >
              Повторить
            </button>
          )}
        </div>
      );
    }
    return (
      <p className="rounded-2xl border border-dashed border-white/[0.08] px-4 py-8 text-center text-[11.5px] text-white/30">
        В этом сезоне нет серий.
      </p>
    );
  }

  return (
    <div className="grid gap-2.5 xl:grid-cols-2">
      {episodes.map((item) => {
        const selected = item.episodeNumber === selectedEpisode;
        const progress = progressMap.get(`tv:${season}:${item.episodeNumber}`);
        const progressPercent = progress
          ? percent(progress.position, progress.duration)
          : 0;
        return (
          <button
            key={`${item.seasonNumber}-${item.episodeNumber}`}
            type="button"
            onClick={() => onSelect(item.episodeNumber)}
            className={cn(
              "group relative flex gap-3 overflow-hidden rounded-2xl border p-2.5 text-left transition-colors",
              selected
                ? "border-white/[0.20] bg-white/[0.05]"
                : "border-white/[0.055] bg-white/[0.018] hover:border-white/[0.12] hover:bg-white/[0.04]",
            )}
          >
            <div className="relative aspect-video w-[132px] shrink-0 overflow-hidden rounded-xl">
              <PosterImage
                src={item.still}
                title={item.name || `Серия ${item.episodeNumber}`}
                className="h-full w-full"
                rounded="rounded-xl"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-ink-950/70 to-transparent" />
              <span className="absolute left-1.5 top-1.5 grid h-5 min-w-5 place-items-center rounded-full border border-white/10 bg-ink-950/70 px-1 text-[9px] font-semibold tabular-nums text-white/75 backdrop-blur">
                {item.episodeNumber}
              </span>
              <span
                role="button"
                tabIndex={-1}
                title={onPlay ? "Смотреть серию" : undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  if (onPlay) onPlay(item.episodeNumber);
                  else onSelect(item.episodeNumber);
                }}
                className={cn(
                  "absolute bottom-1.5 right-1.5 grid h-6 w-6 cursor-pointer place-items-center rounded-full border border-white/20 bg-ink-950/55 text-white backdrop-blur transition-opacity hover:bg-white/25",
                  selected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                )}
              >
                {selected && !onPlay ? (
                  <Check size={11} />
                ) : (
                  <Play size={10} className="ml-0.5 fill-current" />
                )}
              </span>
              {progressPercent > 0 && (
                <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/10">
                  <div
                    className="h-full bg-white/40"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1 py-0.5">
              <div className="flex items-start justify-between gap-2">
                <p className="line-clamp-1 text-[12px] font-medium text-white/85">
                  {item.name || `Серия ${item.episodeNumber}`}
                </p>
                {item.rating > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[9.5px] font-medium text-white/50">
                    <Star size={8} className="fill-white/50 text-white/50" />
                    {item.rating.toFixed(1)}
                  </span>
                )}
              </div>
              <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-white/32">
                {item.overview || "Описание серии пока отсутствует."}
              </p>
              <div className="mt-1.5 flex items-center gap-2 text-[9px] text-white/25">
                {item.airDate && <span>{item.airDate}</span>}
                {item.runtime ? <span>{formatRuntime(item.runtime)}</span> : null}
                {progress && (
                  <span className="text-white/45">
                    {Math.round(progressPercent)}%
                  </span>
                )}
                {selected && (
                  <span className="ml-auto rounded-full bg-white/[0.09] px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-white/65">
                    выбрано
                  </span>
                )}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}
