import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  getAllWindows,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
} from "@tauri-apps/api/window";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronLeft, Play } from "lucide-react";
import {
  PlayerHud,
  SkipPill,
  tapZoneFromClientX,
  useTapZones,
  type PlayerHudData,
} from "./PlayerHud";
import {
  EpisodePickerButton,
  PlayerControls,
  UpNextCard,
  type SubStyle,
  type TrackOption,
} from "./PlayerControls";
import { cn } from "../../lib/utils";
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
  hud?: PlayerHudData | null;
  subStyle?: SubStyle;
  buffered?: number;
  autoSkipEnabled?: boolean;
  autoplayNext?: boolean;
  skipAutoLeft?: number | null;
  skipAutoTotal?: number;
  nextMeta?: {
    season: number;
    episode: number;
    title?: string;
    still?: string;
  } | null;
  mediaBackdrop?: string | null;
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
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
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

  // YouTube-style surface taps (see PlayerHud.useTapZones): single =
  // play/pause, double-tap sides = ∓10s seek, double-tap center = fullscreen.
  const handleDockTap = useTapZones({
    onSingle: () => act({ type: "toggle" }),
    onDoubleSide: (side) =>
      act({ type: "skipdelta", value: side === "left" ? -10 : 10 }),
    onDoubleCenter: () => act({ type: "fullscreen" }),
  });

  const visible = hover || menuOpen || (dock?.paused ?? false) || dock?.bannerKind === "ended";

  // Keyboard shortcuts also live here: clicking dock controls can move
  // keyboard focus to this window, and the main window would then never
  // see Space/arrows. Mirrors the main player's bindings via actions.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // Physical codes: RU layout must not break K/M/F/N/P/S/J/L.
      // Char-only events (virtual keyboards/IMEs) map back by character.
      const CHAR_CODE: Record<string, string> = {
        " ": "Space",
        k: "KeyK",
        "л": "KeyK",
        m: "KeyM",
        "ь": "KeyM",
        f: "KeyF",
        "а": "KeyF",
        n: "KeyN",
        "т": "KeyN",
        p: "KeyP",
        "з": "KeyP",
        s: "KeyS",
        "ы": "KeyS",
        j: "KeyJ",
        "о": "KeyJ",
        l: "KeyL",
        "д": "KeyL",
      };
      const rawCode = event.code || event.key;
      const code = rawCode.length > 1 ? rawCode : (CHAR_CODE[event.key] ?? rawCode);
      const discrete = [
        "Space",
        "KeyK",
        "KeyM",
        "KeyF",
        "KeyN",
        "KeyP",
        "KeyS",
        "Enter",
        "NumpadEnter",
        "F11",
        "Escape",
      ].includes(code);
      if (event.repeat && discrete) {
        if (code === "Space" || code === "KeyK") event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        code === "Space" &&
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
      switch (code) {
        case "Space":
        case "KeyK":
          event.preventDefault();
          act({ type: "toggle" });
          break;
        case "ArrowLeft":
        case "KeyJ":
          event.preventDefault();
          act({ type: "skipdelta", value: -10 });
          break;
        case "ArrowRight":
        case "KeyL":
          event.preventDefault();
          act({ type: "skipdelta", value: 10 });
          break;
        case "ArrowUp":
          event.preventDefault();
          act({ type: "volume", value: Math.min(dock?.maxVolume ?? 130, (dock?.volume ?? 0) + 5), flash: true });
          break;
        case "ArrowDown":
          event.preventDefault();
          act({ type: "volume", value: Math.max(0, (dock?.volume ?? 0) - 5), flash: true });
          break;
        case "KeyM":
          act({ type: "mute" });
          break;
        case "KeyF":
        case "F11":
          act({ type: "fullscreen" });
          break;
        case "KeyN":
          act({ type: "next" });
          break;
        case "KeyP":
          act({ type: "prev" });
          break;
        case "KeyS":
          act({ type: "skip" });
          break;
        case "Escape":
          // Open dock menus own Esc and close themselves first.
          if (menuOpenRef.current) return;
          act({ type: "escape" });
          break;
        case "Enter":
        case "NumpadEnter":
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
        if (backgroundClick(event)) {
          handleDockTap(
            tapZoneFromClientX(
              event.clientX,
              event.currentTarget.getBoundingClientRect(),
            ),
          );
        }
      }}
    >
      {/* Dim the video while a dock menu is open. */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 bg-black/30 transition-opacity duration-300",
          menuOpen ? "opacity-100" : "opacity-0",
        )}
      />

      {/* No center loading pill (by design): buffering feedback is the
          spinner on the play button in the controls card only. */}

      {/* Persistent paused disc — hidden while any transient HUD is on
          screen (both centered at once overlapped into the garbled
          Pause+Play glyph from the bug report). */}
      <AnimatePresence>
        {dock.paused && dock.ready && !dock.pip && !dock.hud && (
          <motion.div
            key="paused-disc"
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.85 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-none absolute inset-0 z-10 grid place-items-center"
          >
            <span className="grid h-16 w-16 place-items-center rounded-full border border-white/25 bg-white/[0.12] text-white shadow-[0_20px_60px_-16px_rgba(0,0,0,0.9)] backdrop-blur-xl">
              <Play size={24} className="ml-1 fill-current" />
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Shared Netflix/YouTube-style HUD (structured state from main). */}
      <PlayerHud hud={dock.hud ?? null} />

      {/* Floating skip pill — independent of chrome auto-hide. Shared
          component renders the auto-skip countdown ring. */}
      <AnimatePresence>
        {dock.bannerKind === "skip" && (
          <SkipPill
            key="dock-skip"
            label={dock.bannerLabel || "Пропустить заставку"}
            seconds={dock.autoSkipEnabled ? dock.skipAutoLeft ?? null : null}
            progress={
              dock.skipAutoLeft != null && dock.skipAutoTotal
                ? 1 - dock.skipAutoLeft / dock.skipAutoTotal
                : 0
            }
            onClick={() => act({ type: "skip" })}
            className="absolute bottom-[136px] right-5 z-30"
          />
        )}
      </AnimatePresence>

      {/* Netflix-style up-next card at the end of an episode. The video
          stays visible behind a soft scrim; the card carries the countdown
          and one-tap actions. Replaces the old centered modal. */}
      <AnimatePresence>
        {dock.bannerKind === "ended" && (
          <div className="pointer-events-none absolute inset-0 z-40 flex items-end justify-end bg-gradient-to-t from-black/70 via-black/15 to-transparent p-4">
            <UpNextCard
              showTitle={dock.mediaTitle || ""}
              episodeLabel={
                dock.nextMeta
                  ? `S${String(dock.nextMeta.season).padStart(2, "0")} E${String(dock.nextMeta.episode).padStart(2, "0")}`
                  : dock.season && dock.episode
                    ? `S${String(dock.season).padStart(2, "0")} E${String(dock.episode).padStart(2, "0")}`
                    : undefined
              }
              next={dock.nextMeta ?? null}
              cover={dock.nextMeta?.still ?? dock.mediaBackdrop}
              countdown={dock.countdown ?? null}
              advancing={dock.advancing ?? false}
              canNext={dock.canNext}
              onNext={() => act({ type: "next" })}
              onRepeat={() => act({ type: "repeat" })}
              onClose={() => act({ type: "close" })}
            />
          </div>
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
          visible && dock.bannerKind !== "ended"
            ? "translate-y-0 opacity-100"
            : "pointer-events-none translate-y-3 opacity-0",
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
          autoSkipIntro={dock.autoSkipEnabled ?? true}
          autoplayNext={dock.autoplayNext ?? true}
          onAutoSkipChange={(value) =>
            act({ type: "setting", key: "auto_skip_intro", value })
          }
          onAutoplayChange={(value) =>
            act({ type: "setting", key: "autoplay_next", value })
          }
        />
      </div>
    </div>
  );
}
