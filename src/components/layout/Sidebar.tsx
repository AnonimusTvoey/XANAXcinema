import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useLocation, useNavigate } from "react-router-dom";
import {
  Bookmark,
  Clapperboard,
  Download,
  Home,
  PlayCircle,
  Settings2,
  Sparkles,
  Tv,
} from "lucide-react";
import { api, isTauri } from "../../lib/api";
import type { LibraryStats, ProgressEntry } from "../../lib/types";
import { cn, paneTransition } from "../../lib/utils";
import { useUIStore } from "../../store/ui";
import { useLibraryStore } from "../../store/library";
import { Skeleton } from "../ui/Skeleton";

interface NavItem {
  label: string;
  path: string;
  type?: "movie" | "tv" | "anime";
  icon: typeof Home;
}

const primary: NavItem[] = [
  { label: "Главная", path: "/", icon: Home },
  { label: "Фильмы", path: "/catalog", type: "movie", icon: Clapperboard },
  { label: "Сериалы", path: "/catalog", type: "tv", icon: Tv },
  { label: "Аниме", path: "/catalog", type: "anime", icon: Sparkles },
  { label: "Библиотека", path: "/library", icon: Bookmark },
];

export function Sidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const collapsedManual = useUIStore((state) => state.sidebarCollapsed);
  const version = useLibraryStore((state) => state.version);
  const progressVersion = useLibraryStore((state) => state.progressVersion);
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const updateInfo = useUIStore((state) => state.updateInfo);
  const setUpdateModalOpen = useUIStore((state) => state.setUpdateModalOpen);
  const hovered = useUIStore((state) => state.sidebarHovered);
  const setHovered = useUIStore((state) => state.setSidebarHovered);
  const effectiveCollapsed = collapsedManual && !hovered;

  // Library counters + watch-progress titles (watching a title does not
  // always create a library entry, so stats would sit at zero forever).
  // Refetched on both library and progress changes (player close bumps
  // progressVersion), otherwise the card never updates after watching.
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void Promise.allSettled([
      api.libraryStats(),
      api.libraryList(),
      api.continueWatching(),
    ]).then(([statsResult, libraryResult, progressResult]) => {
      if (!active || statsResult.status !== "fulfilled") return;
      const base = statsResult.value;
      const library =
        libraryResult.status === "fulfilled" ? libraryResult.value : [];
      const progress: ProgressEntry[] =
        progressResult.status === "fulfilled" ? progressResult.value : [];
      const libraryKeys = new Set(
        library.map((entry) => `${entry.mediaType}-${entry.tmdbId}`),
      );
      const byTitle = new Map<string, ProgressEntry[]>();
      for (const row of progress) {
        const key = `${row.mediaType}-${row.tmdbId}`;
        const group = byTitle.get(key) ?? [];
        group.push(row);
        byTitle.set(key, group);
      }
      let watchingExtra = 0;
      let completedExtra = 0;
      let progressOnly = 0;
      for (const [key, rows] of byTitle) {
        if (libraryKeys.has(key)) continue;
        progressOnly += 1;
        const latest = [...rows].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt),
        )[0];
        if (!latest) continue;
        const ratio = latest.duration > 0 ? latest.position / latest.duration : 0;
        if (ratio >= 0.97) {
          // A finished movie counts as completed; a finished episode only
          // marks the series as still in progress.
          if (latest.mediaType === "movie") completedExtra += 1;
          else watchingExtra += 1;
        } else {
          watchingExtra += 1;
        }
      }
      setStats({
        ...base,
        watching: base.watching + watchingExtra,
        completed: base.completed + completedExtra,
        total: base.total + progressOnly,
      });
    });
    return () => {
      active = false;
    };
  }, [version, progressVersion]);

  const typeParam = new URLSearchParams(location.search).get("type") ?? "movie";

  const isActive = (item: NavItem) => {
    if (item.path === "/") return location.pathname === "/";
    if (item.path === "/catalog") {
      return location.pathname === "/catalog" && typeParam === (item.type ?? "movie");
    }
    return location.pathname.startsWith(item.path);
  };

  const go = (item: NavItem) => {
    navigate(item.type ? `${item.path}?type=${item.type}` : item.path);
  };

  return (
    <motion.aside
      data-tour="sidebar"
      animate={{ width: effectiveCollapsed ? 76 : 236 }}
      transition={paneTransition}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="relative z-20 flex shrink-0 flex-col border-r border-white/[0.07] bg-white/[0.035] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl backdrop-saturate-150"
    >
      <div className="flex flex-1 flex-col gap-1 overflow-hidden px-3 py-4">
        <p
          className={cn(
            "mb-2 px-2 text-[9px] font-semibold uppercase tracking-[0.24em] text-white/25 transition-opacity duration-300",
            effectiveCollapsed && "opacity-0",
          )}
        >
          Навигация
        </p>

        {primary.map((item) => {
          const active = isActive(item);
          const Icon = item.icon;
          return (
            <button
              key={`${item.label}-${item.type ?? ""}`}
              type="button"
              title={effectiveCollapsed ? item.label : undefined}
              onClick={() => go(item)}
              className={cn(
                "group relative flex h-[42px] items-center gap-3 rounded-2xl px-2.5 text-left transition-colors duration-200",
                active ? "text-white" : "text-white/48 hover:bg-white/[0.045] hover:text-white/85",
              )}
            >
              {active && (
                <span className="absolute inset-0 rounded-2xl border border-white/[0.09] bg-white/[0.065] shadow-[inset_0_1px_0_rgba(255,255,255,.08)]">
                  <span className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-full bg-white/40" />
                </span>
              )}
              <span
                className={cn(
                  "relative z-10 grid h-8 w-8 shrink-0 place-items-center rounded-xl transition-colors",
                  active ? "bg-white/[0.06] text-white/85" : "text-white/40 group-hover:text-white/70",
                )}
              >
                <Icon size={16} strokeWidth={active ? 2.2 : 1.8} />
              </span>
              <motion.span
                animate={{ opacity: effectiveCollapsed ? 0 : 1 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
                className="relative z-10 whitespace-nowrap text-[12.5px] font-medium"
              >
                {item.label}
              </motion.span>
              {item.path === "/library" && !effectiveCollapsed && stats && stats.total > 0 && (
                <span className="relative z-10 ml-auto rounded-full border border-white/[0.08] bg-white/[0.05] px-1.5 py-0.5 text-[9.5px] tabular-nums text-white/45">
                  {stats.total}
                </span>
              )}
            </button>
          );
        })}

        <div className="my-2 h-px bg-white/[0.055]" />

        <button
          type="button"
          title={effectiveCollapsed ? "Настройки" : undefined}
          onClick={() => navigate("/settings")}
          className={cn(
            "group relative flex h-[42px] items-center gap-3 rounded-2xl px-2.5 text-left transition-colors duration-200",
            location.pathname.startsWith("/settings")
              ? "text-white"
              : "text-white/48 hover:bg-white/[0.045] hover:text-white/85",
          )}
        >
          {location.pathname.startsWith("/settings") && (
            <span className="absolute inset-0 rounded-2xl border border-white/[0.09] bg-white/[0.065]">
              <span className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-full bg-white/40" />
            </span>
          )}
          <span className="relative z-10 grid h-8 w-8 shrink-0 place-items-center rounded-xl text-white/40 transition-colors group-hover:text-white/70">
            <Settings2 size={16} strokeWidth={1.8} />
          </span>
          <motion.span
            animate={{ opacity: effectiveCollapsed ? 0 : 1 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="relative z-10 whitespace-nowrap text-[12.5px] font-medium"
          >
            Настройки
          </motion.span>
        </button>
      </div>

      <div className="px-3 pb-3">
        <AnimatePresence>
          {updateInfo && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.97 }}
              transition={paneTransition}
              onClick={() => setUpdateModalOpen(true)}
              title={`Доступно обновление ${updateInfo.version}`}
              className={cn(
                "mb-2 flex h-9 w-full items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.08] text-[11.5px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14)] backdrop-blur-xl transition hover:bg-white/[0.13] active:scale-[0.98]",
                effectiveCollapsed ? "justify-center px-0" : "px-3",
              )}
            >
              <span className="relative shrink-0">
                <Download size={14} />
                <span className="absolute -right-1.5 -top-1.5 h-2 w-2 animate-pulse rounded-full bg-white ring-2 ring-ink-900" />
              </span>
              {!effectiveCollapsed && (
                <span className="truncate">Обновление {updateInfo.version}</span>
              )}
            </motion.button>
          )}
        </AnimatePresence>

        <motion.div
          animate={{ opacity: effectiveCollapsed ? 0 : 1 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          style={{ pointerEvents: effectiveCollapsed ? "none" : "auto" }}
          aria-hidden={effectiveCollapsed}
          className="glass-soft mb-2 rounded-2xl p-3"
        >
            <div className="flex items-center justify-between">
              <span className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/25">
                Библиотека
              </span>
              <PlayCircle size={12} className="text-white/35" />
            </div>
            {stats ? (
              <div className="mt-2 flex items-end justify-between">
                <div>
                  <p className="text-[19px] font-semibold leading-none tracking-tight text-white">
                    {stats.watching}
                  </p>
                  <p className="mt-1 text-[9.5px] text-white/32">смотрю сейчас</p>
                </div>
                <div className="text-right">
                  <p className="text-[12px] font-medium text-white/65">{stats.completed}</p>
                  <p className="text-[9px] text-white/30">завершено</p>
                </div>
              </div>
            ) : (
              <div className="mt-2 space-y-1.5">
                <Skeleton className="h-5 w-14" />
                <Skeleton className="h-2.5 w-20" />
              </div>
            )}
        </motion.div>
      </div>
    </motion.aside>
  );
}
