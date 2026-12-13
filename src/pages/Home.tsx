import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Flame, RefreshCw, Settings2, Sparkles, Trash2 } from "lucide-react";
import { api, isTauri } from "../lib/api";
import type { MediaItem } from "../lib/types";
import { useAsync } from "../hooks/useAsync";
import { useLibraryIndex } from "../hooks/useLibrary";
import { useLibraryStore } from "../store/library";
import { useSettings } from "../store/settings";
import { toast } from "../store/toast";
import { Hero } from "../components/media/Hero";
import { MediaRow } from "../components/media/MediaRow";
import { ContinueCard } from "../components/media/ContinueCard";
import { Button } from "../components/ui/Button";
import { Skeleton, HeroSkeleton, RowSkeleton } from "../components/ui/Skeleton";
import { ErrorState } from "../components/ui/StateView";

export function Home() {
  const navigate = useNavigate();
  const { get, update } = useSettings();
  const progressVersion = useLibraryStore((state) => state.progressVersion);
  const libraryVersion = useLibraryStore((state) => state.version);
  const bumpProgress = useLibraryStore((state) => state.bumpProgress);
  const { entries, isSaved, quickToggle } = useLibraryIndex();
  const [clearing, setClearing] = useState(false);

  // Refetch when the metadata language pill changes (previously the
  // feed only loaded on mount, so titles stayed in the old language).
  const metadataLanguage = get("metadata_language", "uk-UA");
  const feed = useAsync(() => api.home(), [metadataLanguage]);
  const resume = useAsync(() => api.continueWatching(), [progressVersion]);

  const openSettings = () => navigate("/settings");

  const clearHistory = useCallback(async () => {
    if (!isTauri()) return;
    setClearing(true);
    try {
      await api.historyClear();
      bumpProgress();
      toast("История очищена", "success", "Продолжить просмотр больше не будет предлагаться.");
    } catch (error) {
      toast("Не удалось очистить историю", "error", String(error));
    } finally {
      setClearing(false);
    }
  }, [bumpProgress]);

  const rows = feed.data;
  const heroItems = rows?.trending?.slice(0, 6) ?? [];

  /* ------------------------------------------- personalized recommendations
     Seeds come from watch progress + library (watching/completed/favorites).
     Candidates are TMDB recommendations/similar for every seed, scored by
     weighted overlap, with a boost for titles trending with other viewers. */
  const [recSalt, setRecSalt] = useState(0);
  const [recItems, setRecItems] = useState<MediaItem[]>([]);
  const [recLoading, setRecLoading] = useState(true);

  const seeds = useMemo(() => {
    const map = new Map<
      string,
      { id: number; mediaType: string; title: string; weight: number }
    >();
    const add = (id: number, mediaType: string, title: string, weight: number) => {
      const key = `${mediaType}:${id}`;
      const current = map.get(key);
      map.set(key, {
        id,
        mediaType,
        title,
        weight: Math.min(6, (current?.weight ?? 0) + weight),
      });
    };
    const progressRows = [...(resume.data ?? [])].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    progressRows.slice(0, 8).forEach((entry, index) => {
      const watchedRatio =
        entry.duration > 0 ? entry.position / entry.duration : 0;
      add(
        entry.tmdbId,
        entry.mediaType,
        entry.title,
        Math.max(1, 3 - index * 0.25) + (watchedRatio >= 0.9 ? 1 : 0),
      );
    });
    for (const entry of entries) {
      if (entry.status === "dropped") continue;
      const weight =
        entry.status === "watching"
          ? 2.5
          : entry.status === "completed"
            ? 2
            : entry.favorite
              ? 3
              : 0.5;
      add(entry.tmdbId, entry.mediaType, entry.title, weight);
    }
    return [...map.values()].sort((a, b) => b.weight - a.weight).slice(0, 8);
  }, [resume.data, entries]);

  const seedsKey = seeds
    .map((seed) => `${seed.mediaType}:${seed.id}:${Math.round(seed.weight * 10)}`)
    .join("|");

  const excludeKeys = useMemo(() => {
    const set = new Set<string>();
    for (const entry of entries) set.add(`${entry.mediaType}-${entry.tmdbId}`);
    for (const entry of resume.data ?? []) {
      set.add(`${entry.mediaType}-${entry.tmdbId}`);
    }
    return set;
  }, [entries, resume.data]);

  useEffect(() => {
    let active = true;
    if (!isTauri() || seeds.length === 0) {
      setRecItems([]);
      setRecLoading(false);
      return;
    }
    setRecLoading(true);
    const trendingKeys = new Set<string>();
    for (const item of [...(rows?.trending ?? []), ...(rows?.popularUa ?? [])]) {
      trendingKeys.add(`${item.mediaType}-${item.id}`);
    }
    void (async () => {
      const settled = await Promise.allSettled(
        seeds.map((seed) => api.details(seed.mediaType, seed.id)),
      );
      if (!active) return;
      const scored = new Map<string, { item: MediaItem; score: number }>();
      seeds.forEach((seed, seedIndex) => {
        const result = settled[seedIndex];
        if (result.status !== "fulfilled") return;
        const lists: { list: MediaItem[]; weight: number }[] = [
          { list: result.value.recommendations ?? [], weight: 1 },
          { list: result.value.similar ?? [], weight: 0.7 },
        ];
        for (const { list, weight } of lists) {
          list.forEach((item, position) => {
            const key = `${item.mediaType}-${item.id}`;
            if (excludeKeys.has(key)) return;
            const positionBoost = Math.max(0, 1 - position / 20) * 0.3;
            const gain =
              seed.weight *
                weight *
                (1 + positionBoost) +
              (item.rating ?? 0) * 0.05 +
              Math.min((item.popularity ?? 0) / 100, 3) * 0.1 +
              (trendingKeys.has(key) ? 1.5 : 0);
            const current = scored.get(key);
            scored.set(key, {
              item,
              score: (current?.score ?? 0) + gain,
            });
          });
        }
      });
      const hash01 = (value: string) => {
        let hash = 0;
        for (let i = 0; i < value.length; i += 1) {
          hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
        }
        return (hash % 1000) / 1000;
      };
      const ranked = [...scored.values()]
        .sort((a, b) => {
          const factor = (entryKey: string) =>
            recSalt === 0 ? 1 : 0.85 + hash01(`${entryKey}#${recSalt}`) * 0.3;
          return (
            b.score * factor(`${b.item.mediaType}-${b.item.id}`) -
            a.score * factor(`${a.item.mediaType}-${a.item.id}`)
          );
        })
        .slice(0, 20)
        .map((entry) => entry.item);
      if (active) {
        setRecItems(ranked);
        setRecLoading(false);
      }
    })();
    return () => {
      active = false;
    };
    // rows only contribute the trending boost set; refetch when it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedsKey, recSalt, progressVersion, libraryVersion, rows]);

  const personalized = recItems.length > 0 && seeds.length > 0;
  const fallbackItems = useMemo(() => {
    const seen = new Set<string>();
    const pool = [...(rows?.popularUa ?? []), ...(rows?.trending ?? [])];
    return pool
      .filter((item) => {
        const key = `${item.mediaType}-${item.id}`;
        if (excludeKeys.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 18);
  }, [rows, excludeKeys]);
  const displayedRecItems = personalized ? recItems : fallbackItems;

  // "Продолжить просмотр" is purely local (SQLite) — it must stay visible
  // even when the TMDB feed is down, instead of vanishing behind the
  // feed error state.
  const resumeSection =
    resume.loading && !(resume.data?.length ?? 0) ? (
      <section className="space-y-4">
        <div className="flex gap-4 overflow-hidden px-1">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="aspect-[16/9] w-[330px] shrink-0 rounded-[22px]" />
          ))}
        </div>
      </section>
    ) : (resume.data?.length ?? 0) > 0 ? (
      <section>
        <div className="mb-4 flex items-end justify-between gap-4 px-1">
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.22em] text-sky2-300/70">
              Продолжить
            </p>
            <div className="flex items-center gap-3">
              <h2 className="text-[19px] font-semibold tracking-[-0.03em] text-white/95">
                Продолжить просмотр
              </h2>
              <span className="rounded-full border border-white/[0.06] bg-white/[0.035] px-2 py-0.5 text-[10px] text-white/30">
                {resume.data?.length}
              </span>
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void clearHistory()}
            disabled={clearing}
          >
            <Trash2 size={12} />
            Очистить
          </Button>
        </div>
        <div className="row-mask no-scrollbar flex gap-4 overflow-x-auto px-1 pb-4 pt-1">
          {resume.data?.map((entry, index) => (
            <ContinueCard key={`${entry.mediaType}-${entry.tmdbId}`} entry={entry} index={index} />
          ))}
        </div>
      </section>
    ) : null;

  return (
    <div className="mx-auto w-full max-w-[1640px] px-7 pb-20 pt-6">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 px-1">
        <div>
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.26em] text-mint-300/70">
            <Sparkles size={11} />
            XANAX Cinema
          </div>
          <h1 className="mt-2 font-display text-[30px] font-semibold leading-none tracking-[-0.04em] text-white">
            Ваш вечер в кино
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="glass flex items-center gap-1 rounded-full p-1"
            title="Язык интерфейса и озвучки по умолчанию"
          >
            {[
              { value: "uk-UA", label: "UA" },
              { value: "ru-RU", label: "RU" },
              { value: "en-US", label: "EN" },
            ].map((option) => {
              const active = get("metadata_language", "uk-UA") === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => {
                    // Only the metadata language changes here. Writing
                    // audio_language="auto" on every pill click silently
                    // wiped the user's explicit dub preference in Settings.
                    void update("metadata_language", option.value).catch(() => undefined);
                  }}
                  className={`rounded-full px-2.5 py-1 text-[10px] font-semibold transition-all duration-300 ${
                    active
                      ? "bg-white text-ink-950 shadow-[0_2px_10px_-4px_rgba(0,0,0,0.6)]"
                      : "text-white/50 hover:text-white"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <span className="chip">
            <Flame size={11} className="text-white/50" />
            Тренды недели
          </span>
        </div>
      </div>

      {feed.loading && (
        <div className="space-y-9">
          <HeroSkeleton />
          <RowSkeleton />
          <RowSkeleton />
        </div>
      )}

      {!feed.loading && feed.error && (
        <div className="space-y-9">
          <ErrorState
            title="TMDB недоступен"
            message={feed.error}
            onRetry={feed.reload}
            action={
              <Button size="sm" variant="soft" onClick={openSettings}>
                <Settings2 size={12} />
                Настройки
              </Button>
            }
          />
          {resumeSection}
        </div>
      )}

      {!feed.loading && !feed.error && rows && (
        <div className="space-y-9">
          {heroItems.length > 0 ? (
            <Hero
              items={heroItems}
              isSaved={(item) => isSaved(item)}
              onQuickAdd={(item) => void quickToggle(item)}
            />
          ) : (
            <div className="glass rounded-[30px] p-10 text-center text-[13px] text-white/45">
              TMDB вернул пустую подборку. Проверьте ключ и язык метаданных.
            </div>
          )}

          {resumeSection}

          {recLoading && !personalized ? (
            <RowSkeleton />
          ) : displayedRecItems.length > 0 ? (
            <MediaRow
              title="Подобрано для вас"
              eyebrow={personalized ? "По вашим просмотрам" : "Сейчас смотрят другие"}
              subtitle={
                personalized
                  ? `По похожести на то, что вы смотрели: ${seeds
                      .slice(0, 3)
                      .map((seed) => seed.title)
                      .join(", ")}`
                  : "Начните смотреть что-нибудь — и подборка станет персональной"
              }
              items={displayedRecItems}
              headerAction={
                personalized ? (
                  <button
                    type="button"
                    onClick={() => setRecSalt((value) => value + 1)}
                    disabled={recLoading}
                    className="mr-1 flex items-center gap-1.5 text-[11.5px] font-medium text-white/40 transition hover:text-white disabled:opacity-50"
                    title="Перемешать подборку"
                  >
                    <RefreshCw
                      size={12}
                      className={recLoading ? "animate-spin" : undefined}
                    />
                    Обновить
                  </button>
                ) : undefined
              }
            />
          ) : null}

          <MediaRow
            title="Популярное в Украине"
            eyebrow="Сейчас смотрят"
            items={rows.popularUa}
            actionHref="/catalog?type=movie"
          />

          {/* "Новинки" is mixed trending (movie+tv) — no honest single
              catalog target, so no "Все" arrow (was movies-only). */}
          <MediaRow
            title="Новинки"
            eyebrow="Свежее"
            items={rows.fresh}
          />

          <MediaRow
            title="Топ рейтинга"
            eyebrow="Классика и шедевры"
            items={rows.topRated}
            actionHref="/catalog?type=movie"
          />

          <MediaRow
            title="Аниме"
            eyebrow="Японская анимация"
            items={rows.anime}
            actionHref="/catalog?type=anime"
          />
        </div>
      )}
    </div>
  );
}
