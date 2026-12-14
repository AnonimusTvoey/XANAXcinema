import { useEffect, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ChevronLeft,
  ChevronRight,
  SearchX,
  SlidersHorizontal,
} from "lucide-react";
import { api } from "../lib/api";
import type { MediaItem } from "../lib/types";
import { useAsync } from "../hooks/useAsync";
import { MediaCard } from "../components/media/MediaCard";
import { Button } from "../components/ui/Button";
import { GlassSelect } from "../components/ui/GlassSelect";
import { PosterSkeleton } from "../components/ui/Skeleton";
import { EmptyState, ErrorState } from "../components/ui/StateView";
import { cn, pluralRu } from "../lib/utils";

const sortOptionsByType: Record<string, { value: string; label: string }[]> = {
  movie: [
    { value: "popularity.desc", label: "По популярности" },
    { value: "vote_average.desc", label: "По рейтингу" },
    { value: "primary_release_date.desc", label: "Новые релизы" },
    { value: "revenue.desc", label: "По сборам" },
  ],
  tv: [
    { value: "popularity.desc", label: "По популярности" },
    { value: "vote_average.desc", label: "По рейтингу" },
    { value: "first_air_date.desc", label: "Новые сериалы" },
  ],
};

const ratings = [
  { value: "", label: "Любой рейтинг" },
  { value: "7", label: "7+ рейтинг" },
  { value: "8", label: "8+ рейтинг" },
  { value: "9", label: "9+ рейтинг" },
];

const currentYear = new Date().getFullYear();
const years = [
  { value: "", label: "Все годы" },
  ...Array.from({ length: currentYear - 1949 }, (_, index) => {
    const year = String(currentYear - index);
    return { value: year, label: year };
  }),
];

export function Catalog() {
  const [params, setParams] = useSearchParams();
  const rawType = params.get("type");
  // "all" = global search across movies, series and anime (Titlebar).
  const type: "movie" | "tv" | "anime" | "all" =
    rawType === "tv" || rawType === "anime" || rawType === "all" ? rawType : "movie";
  const query = params.get("q") ?? "";
  const genre = params.get("genre") ?? "";
  const year = params.get("year") ?? "";
  const minRating = params.get("rating") ?? "";
  const sort = params.get("sort") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

  const sortOptions = sortOptionsByType[type === "movie" ? "movie" : "tv"];
  const sortValue = sort || sortOptions[0].value;

  const scrollGridToTop = () => {
    const scroller = document.querySelector("main");
    scroller?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const setParam = (key: string, value: string, resetPage = true) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (resetPage) next.delete("page");
    setParams(next, { replace: true });
    // Changing a filter/sort must reveal the first row: keeping the old
    // scroll offset left users staring at mid-list results.
    if (resetPage) scrollGridToTop();
  };

  // For global search merge movie+TV genre lists (ids overlap except
  // e.g. Sci-Fi — 878 movie vs 10765 TV — so both scopes stay filterable).
  const genres = useAsync(
    () =>
      type === "all"
        ? Promise.all([api.genres("movie"), api.genres("tv")]).then(([movies, tvs]) => {
            const byId = new Map<number, { id: number; name: string }>();
            for (const genre of [...movies, ...tvs]) {
              if (!byId.has(genre.id)) byId.set(genre.id, genre);
            }
            return [...byId.values()].sort((a, b) => a.id - b.id);
          })
        : api.genres(type === "movie" ? "movie" : "tv"),
    [type],
  );

  const genreOptions = useMemo(
    () => [
      { value: "", label: "Все жанры" },
      ...(genres.data ?? []).map((item) => ({
        value: String(item.id),
        // TMDB genre names arrive lowercase ("боевик"); show them
        // sentence-cased like every other label in the UI.
        label: item.name ? item.name.charAt(0).toUpperCase() + item.name.slice(1) : item.name,
      })),
    ],
    [genres.data],
  );

  const results = useAsync(
    () =>
      api.discover({
        mediaType: type,
        query: query || undefined,
        genre: genre || undefined,
        year: year || undefined,
        minRating: minRating ? Number(minRating) : undefined,
        sort: sortValue,
        page,
      }),
    [type, query, genre, year, minRating, sortValue, page],
    { keepPrevious: true },
  );

  useEffect(() => {
    if (!results.data) return;
    if (results.data.totalPages > 0 && page > results.data.totalPages) {
      const next = new URLSearchParams(params);
      next.set("page", String(results.data.totalPages));
      setParams(next, { replace: true });
    }
  }, [params, page, results.data, setParams]);

  const changePage = (nextPage: number) => {
    if (nextPage < 1) return;
    const next = new URLSearchParams(params);
    if (nextPage <= 1) next.delete("page");
    else next.set("page", String(nextPage));
    setParams(next, { replace: true });
    scrollGridToTop();
  };

  const title = query
    ? `Поиск: «${query}»`
    : type === "movie"
      ? "Фильмы"
      : type === "tv"
        ? "Сериалы"
        : type === "anime"
          ? "Аниме"
          : "Все тайтлы";

  const visibleItems: MediaItem[] = results.data?.items ?? [];
  const totalPages = results.data?.totalPages ?? 0;

  return (
    <div className="relative">
      <div className="mx-auto w-full max-w-[1640px] px-7 pb-4 pt-6">
        <div className="flex flex-wrap items-end justify-between gap-4 px-1">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-mint-300/70">
              Каталог
            </p>
            <h1 className="mt-2 font-display text-[30px] font-semibold leading-none tracking-[-0.04em] text-white">
              {title}
            </h1>
            <p className="mt-2 text-[12px] text-white/38">
              {results.data
                ? `${results.data.totalResults.toLocaleString("ru-RU")} ${pluralRu(results.data.totalResults, "тайтл", "тайтла", "тайтлов")} • страница ${results.data.page} из ${Math.max(totalPages, 1)}`
                : "Подборка на основе метаданных TMDB"}
            </p>
          </div>

        </div>
      </div>

      <div className="sticky top-0 z-30 border-y border-white/[0.055] bg-ink-950/80 px-7 py-3 backdrop-blur-2xl">
        <div className="mx-auto flex max-w-[1640px] flex-wrap items-center gap-2">
          <div className="mr-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/25">
            <SlidersHorizontal size={12} />
            Фильтры
          </div>

          <GlassSelect
            className="w-[170px]"
            value={genre}
            options={genreOptions}
            onChange={(value) => setParam("genre", value)}
            placeholder="Жанр"
          />
          <GlassSelect
            className="w-[150px]"
            value={year}
            options={years}
            onChange={(value) => setParam("year", value)}
            placeholder="Год"
          />
          <GlassSelect
            className="w-[185px]"
            value={sortValue}
            options={sortOptions}
            onChange={(value) => setParam("sort", value)}
            placeholder="Сортировка"
          />
          <GlassSelect
            className="w-[165px]"
            value={minRating}
            options={ratings}
            onChange={(value) => setParam("rating", value)}
            placeholder="Рейтинг"
          />

          {query && (
            <button
              type="button"
              onClick={() => setParam("q", "")}
              className="chip border-mint-300/20 bg-mint-300/10 text-mint-200 transition hover:bg-mint-300/15"
            >
              «{query}»
              <span className="ml-1 text-mint-200/50">×</span>
            </button>
          )}

          {(genre || year || minRating || sort || query) && (
            <button
              type="button"
              onClick={() => {
                const next = new URLSearchParams();
                next.set("type", type);
                setParams(next, { replace: true });
                scrollGridToTop();
              }}
              className="ml-auto text-[11px] font-medium text-white/35 transition hover:text-white/70"
            >
              Сбросить
            </button>
          )}
        </div>
      </div>

      <div className="mx-auto w-full max-w-[1640px] px-7 pb-20 pt-7">
        {results.error && !results.loading && (
          <ErrorState
            className="mx-auto max-w-2xl"
            title="Не удалось получить каталог"
            message={results.error}
            onRetry={results.reload}
          />
        )}

        {!results.error && results.loading && visibleItems.length === 0 && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {Array.from({ length: 18 }).map((_, index) => (
              <PosterSkeleton key={index} />
            ))}
          </div>
        )}

        {!results.error && visibleItems.length > 0 && (
          <div
            className={cn(
              "grid grid-cols-2 gap-x-4 gap-y-8 transition-opacity duration-300 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6",
              results.loading && "opacity-55",
            )}
          >
            {visibleItems.map((item, index) => (
              <MediaCard
                key={`${item.mediaType}-${item.id}`}
                item={item}
                index={index}
                className="w-full"
              />
            ))}
          </div>
        )}

        {!results.error && !results.loading && visibleItems.length === 0 && (
          <EmptyState
            className="mx-auto max-w-xl"
            icon={SearchX}
            title="Ничего не найдено"
            description="Измените фильтры или запрос. TMDB иногда не находит тайтл по локализованному названию — попробуйте оригинальное."
          />
        )}

        {totalPages > 1 && (
          <div className="mt-10 flex items-center justify-center gap-2">
            <Button
              size="sm"
              variant="soft"
              disabled={page <= 1 || results.loading}
              onClick={() => changePage(page - 1)}
            >
              <ChevronLeft size={13} />
              Назад
            </Button>
            <div className="flex items-center gap-1.5 px-2 text-[11.5px] text-white/40">
              <span className="rounded-lg border border-white/[0.08] bg-white/[0.05] px-2 py-1 font-medium text-white/80">
                {page}
              </span>
              <span>/ {totalPages}</span>
            </div>
            <Button
              size="sm"
              variant="soft"
              disabled={page >= totalPages || results.loading}
              onClick={() => changePage(page + 1)}
            >
              Вперёд
              <ChevronRight size={13} />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
