import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Bookmark,
  CheckCircle2,
  Heart,
  LayoutGrid,
  PlayCircle,
  XCircle,
} from "lucide-react";
import { api, isTauri } from "../lib/api";
import type { LibraryEntry, LibraryStatus, ProgressEntry } from "../lib/types";
import { useAsync } from "../hooks/useAsync";
import { useLibraryStore } from "../store/library";
import { toast } from "../store/toast";
import { LibraryCard } from "../components/library/LibraryCard";
import { Button } from "../components/ui/Button";
import { PosterSkeleton } from "../components/ui/Skeleton";
import { EmptyState, ErrorState } from "../components/ui/StateView";
import { cn } from "../lib/utils";

type Tab = "all" | "favorites" | LibraryStatus;

const tabs: { value: Tab; label: string; icon: typeof LayoutGrid }[] = [
  { value: "all", label: "Всё", icon: LayoutGrid },
  { value: "watching", label: "Смотрю", icon: PlayCircle },
  { value: "planned", label: "В планах", icon: Bookmark },
  { value: "completed", label: "Просмотрено", icon: CheckCircle2 },
  { value: "dropped", label: "Брошено", icon: XCircle },
  { value: "favorites", label: "Избранное", icon: Heart },
];

export function Library() {
  const version = useLibraryStore((state) => state.version);
  const progressVersion = useLibraryStore((state) => state.progressVersion);
  const bump = useLibraryStore((state) => state.bump);
  // Tab lives in the URL (?tab=) so opening a title and pressing Back
  // returns to the same tab instead of resetting to "Всё".
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: Tab = tabs.some((item) => item.value === tabParam)
    ? (tabParam as Tab)
    : "all";
  const setTab = (next: Tab) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === "all") nextParams.delete("tab");
    else nextParams.set("tab", next);
    setSearchParams(nextParams, { replace: true });
  };

  const libraryAll = useAsync(() => api.libraryList(), [version, progressVersion]);
  const progressAll = useAsync(
    () => api.continueWatching(),
    [version, progressVersion],
    { keepPrevious: true },
  );

  // Titles watched without an explicit library status live only in
  // progress — surface them here as watching/completed entries so the
  // page matches the sidebar counters instead of showing an empty list.
  const merged = useMemo<LibraryEntry[]>(() => {
    const library = libraryAll.data ?? [];
    const libraryKeys = new Set(
      library.map((entry) => `${entry.mediaType}-${entry.tmdbId}`),
    );
    const byTitle = new Map<string, ProgressEntry[]>();
    for (const row of progressAll.data ?? []) {
      const key = `${row.mediaType}-${row.tmdbId}`;
      const group = byTitle.get(key) ?? [];
      group.push(row);
      byTitle.set(key, group);
    }
    const synthesized: LibraryEntry[] = [];
    for (const [key, rows] of byTitle) {
      if (libraryKeys.has(key)) continue;
      const latest = [...rows].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      )[0];
      if (!latest) continue;
      const ratio = latest.duration > 0 ? latest.position / latest.duration : 0;
      synthesized.push({
        id: 0,
        tmdbId: latest.tmdbId,
        mediaType: latest.mediaType,
        title: latest.title,
        poster: latest.poster ?? null,
        backdrop: latest.backdrop ?? null,
        year: null,
        rating: null,
        status:
          latest.mediaType === "movie" && ratio >= 0.97 ? "completed" : "watching",
        favorite: false,
        createdAt: latest.updatedAt,
        updatedAt: latest.updatedAt,
      });
    }
    return [...library, ...synthesized].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }, [libraryAll.data, progressAll.data]);

  const visible =
    tab === "all"
      ? merged
      : tab === "favorites"
        ? merged.filter((entry) => entry.favorite)
        : merged.filter((entry) => entry.status === tab);

  const counters = useMemo(() => {
    return {
      all: merged.length,
      watching: merged.filter((entry) => entry.status === "watching").length,
      planned: merged.filter((entry) => entry.status === "planned").length,
      completed: merged.filter((entry) => entry.status === "completed").length,
      dropped: merged.filter((entry) => entry.status === "dropped").length,
      favorites: merged.filter((entry) => entry.favorite).length,
    } as Record<Tab, number>;
  }, [merged]);

  const favorite = async (entry: LibraryEntry) => {
    if (!isTauri()) return;
    try {
      await api.libraryUpsert({
        tmdbId: entry.tmdbId,
        mediaType: entry.mediaType,
        title: entry.title,
        poster: entry.poster,
        backdrop: entry.backdrop,
        year: entry.year,
        rating: entry.rating,
        status: entry.status,
        favorite: !entry.favorite,
      });
      bump();
      toast(
        entry.favorite ? "Убрано из избранного" : "Добавлено в избранное",
        "success",
        entry.title,
      );
    } catch (error) {
      toast("Не удалось обновить избранное", "error", String(error));
    }
  };

  const remove = async (entry: LibraryEntry) => {
    if (!isTauri()) return;
    try {
      // Remove BOTH the library row and the watch progress. Removing
      // only the library row left progress behind, and the merged list
      // immediately re-synthesized the "deleted" title as watching —
      // the entry appeared to resurrect after its removal toast.
      const results = await Promise.allSettled([
        api.libraryRemove(entry.tmdbId, entry.mediaType),
        api.progressRemove(entry.tmdbId, entry.mediaType),
      ]);
      if (results.every((result) => result.status === "rejected")) {
        throw new Error("Не удалось удалить запись");
      }
      bump();
      toast("Удалено из библиотеки", "info", entry.title);
    } catch (error) {
      toast("Не удалось удалить", "error", String(error));
    }
  };

  return (
    <div className="mx-auto w-full max-w-[1640px] px-7 pb-20 pt-6">
      <div className="flex flex-wrap items-end justify-between gap-4 px-1">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-white/35">
            Локальная коллекция
          </p>
          <h1 className="mt-2 font-display text-[30px] font-semibold leading-none tracking-[-0.04em] text-white">
            Библиотека
          </h1>
          <p className="mt-2 text-[12px] text-white/38">
            Прогресс, статусы и избранное хранятся в SQLite на этом компьютере.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="glass flex items-center gap-3 rounded-2xl px-4 py-2.5">
            <div>
              <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/28">
                Всего
              </p>
              <p className="mt-0.5 text-[17px] font-semibold leading-none text-white">
                {counters.all}
              </p>
            </div>
            <span className="h-7 w-px bg-white/10" />
            <div>
              <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/28">
                Избранное
              </p>
              <p className="mt-0.5 text-[17px] font-semibold leading-none text-white">
                {counters.favorites}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Смотрю" value={counters.watching} tone="mint" />
        <StatCard label="В планах" value={counters.planned} tone="sky" />
        <StatCard label="Просмотрено" value={counters.completed} tone="aura" />
        <StatCard label="Брошено" value={counters.dropped} tone="rose" />
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-1.5 border-b border-white/[0.055] pb-3">
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.value;
          return (
            <button
              key={item.value}
              type="button"
              onClick={() => setTab(item.value)}
              className={cn(
                "flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-medium transition-colors",
                active
                  ? "border-white/20 bg-white/[0.09] text-white"
                  : "border-white/[0.06] bg-white/[0.02] text-white/40 hover:border-white/[0.12] hover:text-white/75",
              )}
            >
              <Icon size={12} />
              {item.label}
              {counters[item.value] > 0 && (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[9px] tabular-nums",
                    active ? "bg-white text-ink-950" : "bg-white/[0.05] text-white/35",
                  )}
                >
                  {counters[item.value]}
                </span>
              )}
            </button>
          );
        })}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => {
            libraryAll.reload();
            progressAll.reload();
          }}
        >
          Обновить
        </Button>
      </div>

      <div className="mt-6">
        {libraryAll.error && !libraryAll.loading && (
          <ErrorState
            className="mx-auto max-w-2xl"
            title="Не удалось открыть библиотеку"
            message={libraryAll.error}
            onRetry={libraryAll.reload}
          />
        )}

        {!libraryAll.error && (libraryAll.loading || progressAll.loading) && merged.length === 0 && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {Array.from({ length: 12 }).map((_, index) => (
              <PosterSkeleton key={index} />
            ))}
          </div>
        )}

        {!libraryAll.error && visible.length > 0 && (
          <div
            className={cn(
              "grid grid-cols-2 gap-x-4 gap-y-8 transition-opacity duration-300 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6",
              libraryAll.loading && "opacity-60",
            )}
          >
            {visible.map((entry, index) => (
              <LibraryCard
                key={`${entry.mediaType}-${entry.tmdbId}`}
                entry={entry}
                index={index}
                onFavorite={(item) => void favorite(item)}
                onRemove={(item) => void remove(item)}
              />
            ))}
          </div>
        )}

        {!libraryAll.error && !libraryAll.loading && !progressAll.loading && visible.length === 0 && (
          <EmptyState
            className="mx-auto max-w-xl"
            icon={tab === "favorites" ? Heart : Bookmark}
            title={
              tab === "favorites"
                ? "В избранном пока пусто"
                : tab === "all"
                  ? "Библиотека пуста"
                  : "В этой категории пусто"
            }
            description="Добавляйте фильмы, сериалы и аниме со страницы тайтла — статус, избранное и прогресс сохранятся автоматически."
          />
        )}
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "mint" | "sky" | "aura" | "rose";
}) {
  const tones = {
    mint: "text-white/65 border-white/[0.09] bg-white/[0.03]",
    sky: "text-white/65 border-white/[0.09] bg-white/[0.03]",
    aura: "text-white/65 border-white/[0.09] bg-white/[0.03]",
    rose: "text-white/65 border-white/[0.09] bg-white/[0.03]",
  };
  return (
    <div className={cn("rounded-2xl border px-4 py-3", tones[tone])}>
      <p className="text-[9px] font-semibold uppercase tracking-[0.18em] opacity-55">
        {label}
      </p>
      <p className="mt-1 text-[22px] font-semibold leading-none tracking-tight text-white">
        {value}
      </p>
    </div>
  );
}
