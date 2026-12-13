import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  getAllWindows,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
} from "@tauri-apps/api/window";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronLeft,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  EndedBanner,
  EpisodePickerButton,
  PlayerControls,
  type SubStyle,
  type TrackOption,
} from "./PlayerControls";
import { cn } from "../../lib/utils";
import { Spinner } from "../ui/Spinner";
import { api } from "../../lib/api";
import type { Episode, SeasonSummary } from "../../lib/types";

interface DockState {
  time: number;
  duration: number;
  paused: boolean;
  buffering: boolean;
  ready: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  maxVolume: number;
  qualityOptions: TrackOption[];
  qualityValue: string;
  audioOptions: TrackOption[];
  audioValue: string;
  subOptions: TrackOption[];
  subValue: string;
  voiceOptions: TrackOption[];
  voiceValue: string;
  canNext: boolean;
  fullscreen: boolean;
  upscaleValue: string;
  nightOn: boolean;
  bannerKind: "skip" | "ended" | null;
  bannerLabel?: string;
  endedTitle?: string;
  countdown?: number | null;
  advancing?: boolean;
  mediaTitle?: string;
  subtitle?: string;
  seasons?: SeasonSummary[];
  canJump?: boolean;
  season?: number;
  episode?: number;
  tmdbId?: number;
  mediaType?: string;
  canPrev?: boolean;
  episodePercents?: Record<string, number>;
  pip?: boolean;
  seekToast?: string | null;
  subStyle?: SubStyle;
  buffered?: number;
}

function act(payload: Record<string, unknown>) {
  void emitTo("main", "dock://action", payload).catch(() => undefined);
}

/**
 * Dock rendered in a separate transparent always-on-top window that sits
 * above the native mpv surface. The main window streams playback state via
 * `dock://state`; user actions go back via `dock://action`.
 */
export function PlayerOverlayDock() {
  // The global stylesheet paints <body> opaque — in this transparent
  // overlay window that would blank out the video underneath. Clear it.
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtml = html.style.background;
    const prevBody = body.style.background;
    html.style.background = "transparent";
    body.style.background = "transparent";
    return () => {
      html.style.background = prevHtml;
      body.style.background = prevBody;
    };
  }, []);

  const [dock, setDock] = useState<DockState | null>(null);
  const [hover, setHover] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [fetchedSeasons, setFetchedSeasons] = useState<SeasonSummary[]>([]);
  const [pickerSeason, setPickerSeason] = useState<number | undefined>(undefined);
  const [pickerEpisodes, setPickerEpisodes] = useState<Episode[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const pickerCache = useRef(new Map<string, Episode[]>());
  const pickerRequest = useRef(0);
  const lastEpisodeKey = useRef<string>("");
  const idleTimer = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  const loadPicker = useCallback(async (season: number, tmdbId?: number) => {
    if (!tmdbId) return;
    setPickerSeason(season);
    const cacheKey = `${tmdbId}:${season}`;
    const cached = pickerCache.current.get(cacheKey);
    if (cached) {
      setPickerEpisodes(cached);
      return;
    }
    const request = ++pickerRequest.current;
    setPickerLoading(true);
    try {
      const list = await api.season(tmdbId, season);
      pickerCache.current.set(cacheKey, list);
      if (pickerRequest.current === request) setPickerEpisodes(list);
    } catch {
      if (pickerRequest.current === request) setPickerEpisodes([]);
    } finally {
      if (pickerRequest.current === request) setPickerLoading(false);
    }
  }, []);

  const poke = (showWindow = false) => {
    setHover(true);
    // Re-show only on a main-window wake poke (throttled 300ms there) or
    // when the watchdog hid us. Local mousemove pokes never call show():
    // that was an IPC per pointer event — visible lag while dragging.
    if (showWindow || watchdogHidden.current) {
      watchdogHidden.current = false;
      void getCurrentWindow()
        .show()
        .catch(() => undefined);
    }
    if (idleTimer.current) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setHover(false), 2000);
  };

  // Self-sync to the main window's client area. Redundant with the main
  // window's own sync, but guarantees the dock lands exactly over the
  // video even if the main-side listener registration ever fails.
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const timers: number[] = [];
    void (async () => {
      try {
        const windows = await getAllWindows();
        const main = windows.find((w) => w.label === "main");
        if (!main || disposed) return;
        const self = getCurrentWindow();
        const syncSelf = async () => {
          try {
            // Rust glues this window on every main move/resize; this is a
            // resize-only safety net in screen coordinates.
            const [pos, size] = await Promise.all([
              main.innerPosition(),
              main.innerSize(),
            ]);
            await self.setPosition(new PhysicalPosition(pos.x, pos.y));
            await self.setSize(new PhysicalSize(size.width, size.height));
          } catch {
            /* best-effort */
          }
        };
        void syncSelf();
        timers.push(
          window.setTimeout(() => void syncSelf(), 300),
          window.setTimeout(() => void syncSelf(), 900),
          window.setTimeout(() => void syncSelf(), 1800),
        );
        if (disposed) return;
        // Moves are glued by Rust synchronously; only resizes need this
        // safety-net re-sync.
        unlisteners.push(await main.onResized(() => void syncSelf()));
      } catch {
        /* best-effort */
      }
    })();
    return () => {
      disposed = true;
      timers.forEach((timer) => window.clearTimeout(timer));
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  const lastStateAt = useRef(0);
  const watchdogHidden = useRef(false);

  useEffect(() => {
    let unlistenState: (() => void) | undefined;
    let unlistenPoke: (() => void) | undefined;
    let unlistenClosed: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const [a, b, c] = await Promise.all([
        listen<DockState>("dock://state", (event) => {
          lastStateAt.current = Date.now();
          setDock(event.payload);
          if (watchdogHidden.current) {
            watchdogHidden.current = false;
            void getCurrentWindow()
              .show()
              .catch(() => undefined);
          }
        }),
        listen("dock://poke", () => poke(true)),
        listen("dock://closed", () => {
          // Player session ended: close this window definitively instead
          // of lingering over the title page with stale controls.
          void getCurrentWindow()
            .close()
            .catch(() => {
              void getCurrentWindow()
                .hide()
                .catch(() => undefined);
            });
        }),
      ]);
      if (cancelled) {
        a();
        b();
        c();
      } else {
        unlistenState = a;
        unlistenPoke = b;
        unlistenClosed = c;
      }
    })();
    return () => {
      cancelled = true;
      unlistenState?.();
      unlistenPoke?.();
      unlistenClosed?.();
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
    };
  }, []);

  // Watchdog: if the main session stops streaming state (player closed
  // without a clean event), hide so stale controls never float forever.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (
        lastStateAt.current > 0 &&
        Date.now() - lastStateAt.current > 2500 &&
        !watchdogHidden.current
      ) {
        watchdogHidden.current = true;
        setHover(false);
        void getCurrentWindow()
          .hide()
          .catch(() => undefined);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Fallback season list straight from TMDB if the main window did not
  // stream one — the top-right picker must always have data for series.
  useEffect(() => {
    if (!dock?.tmdbId || dock.mediaType !== "tv" || dock.seasons?.length) return;
    let active = true;
    api
      .details("tv", dock.tmdbId)
      .then((details) => {
        if (active) {
          setFetchedSeasons(
            details.seasons.filter((item) => item.seasonNumber > 0),
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [dock?.tmdbId, dock?.mediaType, dock?.seasons?.length]);

  const effectiveSeasons = dock?.seasons?.length ? dock.seasons : fetchedSeasons;

  // Keep the picker on the season that is actually playing; reload its
  // episode list whenever the playing episode changes (e.g. after a jump).
  useEffect(() => {
    if (!dock?.season || !dock.tmdbId) return;
    const key = `${dock.tmdbId}:${dock.season}:${dock.episode}`;
    if (lastEpisodeKey.current === key) return;
    lastEpisodeKey.current = key;
    void loadPicker(dock.season, dock.tmdbId);
  }, [dock?.tmdbId, dock?.season, dock?.episode, dock, loadPicker]);

  const visible = hover || menuOpen || (dock?.paused ?? false) || dock?.bannerKind === "ended";

  // Keyboard shortcuts also live here: clicking dock controls can move
  // keyboard focus to this window, and the main window would then never
  // see Space/arrows. Mirrors the main player's bindings via actions.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        event.key === " " &&
        target &&
        (target.tagName === "BUTTON" ||
          (target.tagName === "INPUT" &&
            (target as HTMLInputElement).type === "range"))
      ) {
        event.preventDefault();
        target.blur();
        act({ type: "toggle" });
        return;
      }
      switch (event.key) {
        case " ":
        case "k":
          event.preventDefault();
          act({ type: "toggle" });
          break;
        case "ArrowLeft":
        case "j":
          event.preventDefault();
          act({ type: "skipdelta", value: -10 });
          break;
        case "ArrowRight":
        case "l":
          event.preventDefault();
          act({ type: "skipdelta", value: 10 });
          break;
        case "ArrowUp":
          event.preventDefault();
          act({ type: "volume", value: Math.min(dock?.maxVolume ?? 130, (dock?.volume ?? 0) + 5) });
          break;
        case "ArrowDown":
          event.preventDefault();
          act({ type: "volume", value: Math.max(0, (dock?.volume ?? 0) - 5) });
          break;
        case "m":
          act({ type: "mute" });
          break;
        case "f":
          act({ type: "fullscreen" });
          break;
        case "n":
          act({ type: "next" });
          break;
        case "s":
          act({ type: "skip" });
          break;
        case "Escape":
          act({ type: "escape" });
          break;
        case "Enter":
          if (!target?.closest("button, a, select")) {
            event.preventDefault();
            act({ type: "toggle" });
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dock?.volume, dock?.maxVolume]);

  if (!dock) return <div className="h-full w-full bg-transparent" />;

  const banner =
    dock.bannerKind === "ended" ? (
      <EndedBanner
        title={dock.endedTitle || ""}
        countdown={dock.countdown ?? null}
        advancing={dock.advancing ?? false}
        canNext={dock.canNext}
        onNext={() => act({ type: "next" })}
        onRepeat={() => act({ type: "repeat" })}
        onClose={() => act({ type: "close" })}
      />
    ) : dock.bannerKind === "skip" ? (
      <div className="flex justify-end pb-1">
        <button
          type="button"
          onClick={() => act({ type: "skip" })}
          className="flex items-center gap-2 rounded-full border border-white/25 bg-white/[0.12] px-5 py-2.5 text-[13px] font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_16px_40px_-12px_rgba(0,0,0,0.8)] backdrop-blur-xl backdrop-saturate-150 transition hover:bg-white/[0.20] active:scale-[0.97]"
        >
          <SkipForward size={15} />
          Пропустить {(dock.bannerLabel || "интро").toLowerCase()}
        </button>
      </div>
    ) : undefined;

  const backgroundClick = (event: React.MouseEvent) =>
    !(event.target as HTMLElement).closest(
      "button, input, a, select, [data-no-toggle]",
    );

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-col justify-between bg-transparent",
        !visible && "cursor-none",
      )}
      onMouseMove={() => poke()}
      onMouseLeave={() => setHover(false)}
      onClickCapture={(event) => {
        const el = (event.target as HTMLElement).closest(
          "button, input, select, a, [tabindex]",
        );
        // Keep focus in text inputs (subtitle URL field) so they stay
        // typable; buttons/range sliders blur so Space keeps working.
        const isTextInput =
          el instanceof HTMLInputElement &&
          !["range", "checkbox", "radio"].includes(el.type);
        if (el instanceof HTMLElement && !isTextInput) el.blur();
      }}
      onClick={(event) => {
        if (backgroundClick(event)) act({ type: "toggle" });
      }}
      onDoubleClick={(event) => {
        if (backgroundClick(event)) act({ type: "fullscreen" });
      }}
    >
      {/* Dim the video while a dock menu is open. */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 bg-black/30 transition-opacity duration-300",
          menuOpen ? "opacity-100" : "opacity-0",
        )}
      />

      {/* Loading indicator: the mpv surface covers the main webview, so
          first-frame/buffering feedback must live here in the dock. */}
      {(!dock.ready || dock.buffering) && dock.bannerKind !== "ended" && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
          <div className="flex flex-col items-center gap-2.5 rounded-full border border-white/[0.16] bg-[rgba(22,22,28,0.62)] px-5 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_18px_50px_-16px_rgba(0,0,0,0.85)] backdrop-blur-2xl backdrop-saturate-150">
            <span className="flex items-center gap-2.5 text-[12px] font-medium text-white/85">
              <Spinner size={14} className="border-white/30 border-t-white" />
              {dock.ready ? "Буферизация…" : "Загрузка потока…"}
            </span>
            {dock.subtitle && (
              <span className="max-w-[420px] truncate text-[10px] text-white/40">
                {dock.subtitle}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Native pause indicator (web has its own big play overlay). */}
      {dock.paused && dock.ready && !dock.buffering && !dock.pip && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
          <span className="grid h-16 w-16 place-items-center rounded-full border border-white/25 bg-white/[0.12] text-white shadow-[0_20px_60px_-16px_rgba(0,0,0,0.9)] backdrop-blur-xl">
            <Play size={24} className="ml-1 fill-current" />
          </span>
        </div>
      )}

      {/* Big center HUD mirror (web engine renders the same card). */}
      <AnimatePresence>
        {dock.seekToast && (
          <motion.div
            key={dock.seekToast}
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.06 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="pointer-events-none absolute inset-0 z-20 grid place-items-center"
          >
            <div className="flex flex-col items-center gap-3 rounded-[28px] border border-white/[0.20] bg-[rgba(22,22,28,0.55)] max-w-[88vw] px-6 py-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_24px_60px_-16px_rgba(0,0,0,0.8)] backdrop-blur-2xl backdrop-saturate-150 sm:px-9 sm:py-6">
              {dock.seekToast.startsWith("Громкость") ? (
                <>
                  <Volume2 size={36} className="text-white/90" />
                  <p className="text-[16px] font-semibold tabular-nums text-white sm:text-[19px]">
                    {dock.seekToast}
                  </p>
                </>
              ) : dock.seekToast === "Без звука" ? (
                <>
                  <VolumeX size={36} className="text-white/90" />
                  <p className="text-[19px] font-semibold text-white">Без звука</p>
                </>
              ) : dock.seekToast === "Играет" ? (
                <Play size={40} className="fill-current text-white/95" />
              ) : dock.seekToast === "Пауза" ? (
                <>
                  <Pause size={36} className="fill-current text-white/90" />
                  <p className="text-[13px] font-medium text-white/70">Пауза</p>
                </>
              ) : dock.seekToast.startsWith("−") ? (
                <>
                  <RotateCcw size={36} className="text-white/90" />
                  <p className="text-[16px] font-semibold tabular-nums text-white sm:text-[19px]">
                    {dock.seekToast}
                  </p>
                </>
              ) : (
                <>
                  <RotateCw size={36} className="text-white/90" />
                  <p className="text-[16px] font-semibold tabular-nums text-white sm:text-[19px]">
                    {dock.seekToast}
                  </p>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div
        className={cn(
          "transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-2 opacity-0",
        )}
      >
        <div
          data-no-toggle
          className="flex h-12 items-center gap-2 bg-gradient-to-b from-ink-950/70 via-ink-950/30 to-transparent px-3"
          onMouseDown={(event) => {
            // Drag the MAIN window by its header background (used in PiP
            // where there is no titlebar). Buttons keep their own clicks.
            if ((event.target as HTMLElement).closest("button, input, a")) return;
            act({ type: "drag" });
          }}
        >
          <button
            type="button"
            onClick={() => act({ type: "close" })}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/[0.07] bg-white/[0.03] text-white/55 transition hover:bg-white/[0.08] hover:text-white"
            title={
              dock.pip
                ? "Вернуться к полному просмотру (Esc)"
                : "Закрыть плеер (Esc)"
            }
          >
            <ChevronLeft size={16} />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold tracking-[-0.01em] text-white/90">
              {dock.mediaTitle}
            </p>
            <p className="truncate text-[10px] text-white/40">{dock.subtitle}</p>
          </div>
          {!dock.pip && effectiveSeasons.length ? (
            <EpisodePickerButton
              seasons={effectiveSeasons}
              currentSeason={dock.season || undefined}
              currentEpisode={dock.episode || undefined}
              pickerSeason={pickerSeason}
              pickerEpisodes={pickerEpisodes}
              pickerLoading={pickerLoading}
              episodePercents={dock.episodePercents}
              onPickerSeasonChange={(seasonValue) =>
                void loadPicker(seasonValue, dock.tmdbId)
              }
              onJumpEpisode={(seasonValue, episodeValue) =>
                act({ type: "jump", season: seasonValue, episode: episodeValue })
              }
              onMenuOpenChange={setMenuOpen}
            />
          ) : null}
        </div>
      </div>

      <div
        ref={cardRef}
        className={cn(
          "transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0",
        )}
      >
        <PlayerControls
          time={dock.time}
          duration={dock.duration}
          buffered={dock.buffered}
          paused={dock.paused}
          buffering={dock.buffering}
          ready={dock.ready}
          volume={dock.volume}
          muted={dock.muted}
          speed={dock.speed}
          maxVolume={dock.maxVolume}
          engine="native"
          qualityOptions={dock.qualityOptions}
          qualityValue={dock.qualityValue}
          audioOptions={dock.audioOptions}
          audioValue={dock.audioValue}
          subOptions={dock.subOptions}
          subValue={dock.subValue}
          canNext={dock.canNext}
          canPrev={dock.canPrev}
          onPrev={() => act({ type: "prev" })}
          compact={dock.pip}
          pipOn={dock.pip}
          onPip={() => act({ type: "pip" })}
          onClose={dock.pip ? () => act({ type: "closefull" }) : undefined}
          onSubLoadFile={() => act({ type: "subloadfile" })}
          onSubLoadUrl={(url) => act({ type: "subloadurl", value: url })}
          subStyle={dock.subStyle}
          onSubStyle={(patch) => act({ type: "substyle", patch })}
          fullscreen={dock.fullscreen}
          banner={banner}
          upscaleValue={dock.upscaleValue}
          nightOn={dock.nightOn}
          voiceOptions={dock.voiceOptions}
          voiceValue={dock.voiceValue}
          onVoice={(value) => act({ type: "voice", value })}
          onMenuOpenChange={setMenuOpen}
          onToggle={() => act({ type: "toggle" })}
          onSeek={(value) => act({ type: "seek", value })}
          onSkip={(value) => act({ type: "skipdelta", value })}
          onVolume={(value) => act({ type: "volume", value })}
          onMute={() => act({ type: "mute" })}
          onSpeed={(value) => act({ type: "speed", value })}
          onAudio={(value) => act({ type: "audio", value })}
          onSub={(value) => act({ type: "sub", value })}
          onQuality={(value) => act({ type: "quality", value })}
          onNext={() => act({ type: "next" })}
          onFullscreen={() => act({ type: "fullscreen" })}
          onUpscale={(value) => act({ type: "upscale", value })}
          onNight={() => act({ type: "night" })}
        />
      </div>
    </div>
  );
}
