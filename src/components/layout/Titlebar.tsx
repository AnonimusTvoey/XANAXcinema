import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  CornerDownLeft,
  Copy,
  Minus,
  Search,
  Square,
  Star,
  X,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauri } from "../../lib/api";
import type { MediaItem } from "../../lib/types";
import { cn, paneTransition, spring } from "../../lib/utils";
import { usePlayerStore } from "../../store/player";
import { useUIStore } from "../../store/ui";
import logoUrl from "../../assets/logo.png";
import { PosterImage } from "../ui/PosterImage";
import { Spinner } from "../ui/Spinner";

export function Titlebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const focusSignal = useUIStore((state) => state.searchFocusSignal);
  const collapsed = useUIStore((state) => state.sidebarCollapsed);
  const sidebarHovered = useUIStore((state) => state.sidebarHovered);
  const effectiveCollapsed = collapsed && !sidebarHovered;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The player owns the keyboard while open: focusing the search
      // input hidden behind it would silently kill every player hotkey.
      if (usePlayerStore.getState().playback) return;
      // Physical codes so Ctrl+K/Ctrl+F work in the Russian layout too
      // (event.key would be "л"/"а" there).
      if (
        (event.ctrlKey || event.metaKey) &&
        (event.code === "KeyK" || event.code === "KeyF")
      ) {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
        return;
      }
      // "/" quick-focus (YouTube-style), only when not already typing.
      if (!event.ctrlKey && !event.metaKey && !event.altKey && event.code === "Slash") {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (focusSignal > 0) input.current?.focus();
  }, [focusSignal]);

  useEffect(() => {
    let active = true;
    void api
      .winIsMaximized()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => undefined);
    // Keep the restore/maximize icon in sync with OS-level changes
    // (Win+Up, Aero snap, double-click drag) — mount-only state went stale.
    if (!isTauri()) return () => { active = false; };
    let unlisten: (() => void) | undefined;
    let syncTimer: number | null = null;
    void getCurrentWindow()
      .onResized(() => {
        if (syncTimer !== null) window.clearTimeout(syncTimer);
        syncTimer = window.setTimeout(() => {
          void api
            .winIsMaximized()
            .then((value) => {
              if (active) setMaximized(value);
            })
            .catch(() => undefined);
        }, 120);
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (syncTimer !== null) window.clearTimeout(syncTimer);
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setQuery(params.get("q") ?? "");
  }, [location.pathname, location.search]);

  /* ------------------------------------------------- live search preview */
  const [previewItems, setPreviewItems] = useState<MediaItem[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(-1);
  const [previewDismissed, setPreviewDismissed] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 260);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (debouncedQuery.length < 2 || !isTauri()) {
      setPreviewItems([]);
      setPreviewLoading(false);
      return;
    }
    let active = true;
    setPreviewLoading(true);
    api
      .discover({ mediaType: "all", query: debouncedQuery })
      .then((result) => {
        if (!active) return;
        setPreviewItems(result.items.slice(0, 6));
        setPreviewIndex(-1);
      })
      .catch(() => {
        if (active) setPreviewItems([]);
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [debouncedQuery]);

  const showPreview =
    focused && !previewDismissed && query.trim().length > 0;

  const openPreviewItem = (item: MediaItem) => {
    navigate(`/title/${item.isAnime ? "tv" : item.mediaType}/${item.id}`);
    input.current?.blur();
    setPreviewDismissed(true);
    setPreviewIndex(-1);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    // Global search spans movies AND series/anime (type=all). The old
    // bare ?q= defaulted Catalog to type=movie, dropping every series
    // that the live preview had just shown.
    navigate(`/catalog?type=all&q=${encodeURIComponent(trimmed)}`);
    input.current?.blur();
  };

  const toggleMaximize = () => {
    void api
      .winToggleMaximize()
      .then(setMaximized)
      .catch(() => undefined);
  };

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest("button, input")) toggleMaximize();
      }}
      className="relative z-40 flex h-[46px] shrink-0 items-center gap-4 border-b border-white/[0.07] bg-white/[0.035] px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl backdrop-saturate-150"
    >
      <motion.div
        data-tauri-drag-region
        animate={{ width: effectiveCollapsed ? 76 : 236 }}
        transition={paneTransition}
        className="flex h-full shrink-0 items-center gap-2.5 overflow-hidden"
      >
        <motion.img
          src={logoUrl}
          alt="XANAX Cinema"
          draggable={false}
          animate={{ opacity: [0.92, 1, 0.92] }}
          transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
          className="ml-[10px] h-8 w-8 shrink-0 rounded-[10px] shadow-[0_4px_14px_-4px_rgba(0,0,0,0.7)] ring-1 ring-white/10"
        />
        <AnimatePresenceText collapsed={effectiveCollapsed} />
      </motion.div>

      <div className="flex min-w-0 flex-1 items-center justify-center">
        <motion.form
          data-tour="search"
          onSubmit={submit}
          animate={{ width: focused ? 460 : 380 }}
          transition={spring}
          className={cn(
            "group relative flex h-8 items-center gap-2 rounded-full border px-3 transition-colors",
            focused
              ? "border-white/25 bg-ink-950/70"
              : "border-white/[0.07] bg-white/[0.035] hover:border-white/[0.12] hover:bg-white/[0.055]",
          )}
        >
          <Search
            size={13}
            className={cn("shrink-0 transition-colors", focused ? "text-white/70" : "text-white/30")}
          />
          <input
            ref={input}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPreviewDismissed(false);
            }}
            onFocus={() => {
              setFocused(true);
              setPreviewDismissed(false);
            }}
            onBlur={() => setFocused(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setPreviewDismissed(true);
                setPreviewIndex(-1);
                return;
              }
              if (!showPreview || !previewItems.length) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const dir = event.key === "ArrowDown" ? 1 : -1;
                setPreviewIndex((current) => {
                  const next = current + dir;
                  if (next < 0) return -1;
                  if (next >= previewItems.length) return previewItems.length - 1;
                  return next;
                });
              } else if (event.key === "Enter" && previewIndex >= 0) {
                event.preventDefault();
                const item = previewItems[previewIndex];
                if (item) openPreviewItem(item);
              }
            }}
            placeholder="Поиск фильмов, сериалов и аниме"
            className="h-full min-w-0 flex-1 appearance-none bg-transparent text-[11.5px] text-white/85 outline-none [box-shadow:none] placeholder:text-white/25 focus:outline-none"
          />
          {!query && (
            <span className="rounded-md border border-white/[0.07] bg-white/[0.04] px-1.5 py-0.5 text-[9px] font-medium tracking-wide text-white/25">
              Ctrl K
            </span>
          )}
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="text-white/25 transition hover:text-white/70"
            >
              <X size={12} />
            </button>
          )}

          <AnimatePresence>
            {showPreview && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                onMouseDown={(event) => event.preventDefault()}
                className="absolute inset-x-0 top-full z-50 mt-2 max-h-[min(420px,70vh)] overflow-y-auto rounded-[22px] border border-white/[0.12] bg-[rgba(18,18,24,0.82)] p-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_24px_60px_-16px_rgba(0,0,0,0.85)] backdrop-blur-2xl backdrop-saturate-150"
              >
                {previewLoading && previewItems.length === 0 ? (
                  <div className="flex items-center gap-2 px-3 py-4 text-[11.5px] text-white/45">
                    <Spinner size={13} />
                    Ищем «{debouncedQuery || query.trim()}»…
                  </div>
                ) : previewItems.length === 0 ? (
                  <p className="px-3 py-4 text-[11.5px] text-white/40">
                    {debouncedQuery.length < 2
                      ? "Введите минимум 2 символа"
                      : `Ничего не нашлось по запросу «${query.trim()}»`}
                  </p>
                ) : (
                  <>
                    {previewItems.map((item, index) => {
                      const active = index === previewIndex;
                      return (
                        <button
                          key={`${item.mediaType}-${item.id}`}
                          type="button"
                          onMouseEnter={() => setPreviewIndex(index)}
                          onClick={() => openPreviewItem(item)}
                          className={cn(
                            "flex w-full items-center gap-2.5 rounded-2xl px-2 py-1.5 text-left transition-colors",
                            active
                              ? "bg-white/[0.09] text-white"
                              : "text-white/70 hover:bg-white/[0.06] hover:text-white",
                          )}
                        >
                          <PosterImage
                            src={item.poster}
                            title={item.title}
                            className="h-[52px] w-[36px] shrink-0"
                            rounded="rounded-lg"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12px] font-medium leading-tight">
                              {item.title}
                            </span>
                            <span className="mt-1 flex items-center gap-1.5 text-[9.5px] text-white/35">
                              {item.year && <span>{item.year}</span>}
                              <span>
                                {item.isAnime
                                  ? "Аниме"
                                  : item.mediaType === "tv"
                                    ? "Сериал"
                                    : "Фильм"}
                              </span>
                              {item.rating > 0 && (
                                <span className="inline-flex items-center gap-0.5 text-white/50">
                                  <Star
                                    size={8}
                                    className="fill-white/60 text-white/60"
                                  />
                                  {item.rating.toFixed(1)}
                                </span>
                              )}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        const trimmed = query.trim();
                        if (!trimmed) return;
                        navigate(`/catalog?type=all&q=${encodeURIComponent(trimmed)}`);
                        input.current?.blur();
                        setPreviewDismissed(true);
                      }}
                      className="mt-1 flex w-full items-center justify-between rounded-2xl px-3 py-2.5 text-[11.5px] font-medium text-white/55 transition hover:bg-white/[0.06] hover:text-white"
                    >
                      <span className="truncate">
                        Все результаты по запросу «{query.trim()}»
                      </span>
                      <CornerDownLeft size={12} className="shrink-0 text-white/35" />
                    </button>
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.form>
      </div>

      <div className="flex shrink-0 items-center gap-4">
        <div className="flex items-center gap-1.5">
          <WindowButton title="Свернуть" onClick={() => void api.winMinimize()}>
            <Minus size={15} />
          </WindowButton>
          <WindowButton title={maximized ? "Восстановить" : "Развернуть"} onClick={toggleMaximize}>
            {maximized ? <Copy size={13} /> : <Square size={12} />}
          </WindowButton>
          <WindowButton close title="Закрыть" onClick={() => void api.winClose()}>
            <X size={16} />
          </WindowButton>
        </div>
      </div>
    </header>
  );
}

function AnimatePresenceText({ collapsed }: { collapsed: boolean }) {
  return (
    <motion.div
      animate={{ opacity: collapsed ? 0 : 1 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      className="flex items-baseline gap-1.5 overflow-hidden whitespace-nowrap"
      data-tauri-drag-region
    >
      <span className="text-[12.5px] font-semibold tracking-[0.18em] text-white/90">
        XANAX
      </span>
      <span className="text-[8.5px] font-medium uppercase tracking-[0.28em] text-white/35">
        Cinema
      </span>
    </motion.div>
  );
}

function WindowButton({
  children,
  title,
  onClick,
  close,
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
  close?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn(
        "grid h-8 w-9 place-items-center rounded-lg text-white/55 transition-all duration-200 hover:scale-[1.05] active:scale-95",
        close
          ? "hover:bg-white/[0.13] hover:text-white"
          : "hover:bg-white/[0.08] hover:text-white",
      )}
    >
      {children}
    </button>
  );
}
