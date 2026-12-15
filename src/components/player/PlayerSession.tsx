import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import Hls from "hls.js";
import {
  AlertTriangle,
  ChevronLeft,
  Loader2,
  Play,
} from "lucide-react";
import type { Episode, Playback, PlayerTrack, SkipInterval } from "../../lib/types";
import {
  deriveChapterCandidates,
  resolveSkipIntervals,
  type SkipCandidate,
} from "../../lib/skipResolver";
import { emitTo, listen } from "@tauri-apps/api/event";
import {
  availableMonitors,
  currentMonitor,
  cursorPosition,
  getCurrentWindow,
  LogicalSize,
  PhysicalPosition,
  PhysicalSize,
} from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { api, isTauri } from "../../lib/api";
import { useSettings } from "../../store/settings";
import { usePlayerStore } from "../../store/player";
import { useLibraryStore } from "../../store/library";
import { useUIStore } from "../../store/ui";
import { toast } from "../../store/toast";
import {
  clamp,
  cn,
  episodeNeighbour,
  formatTime,
  percent,
  qualityRank,
  spring,
} from "../../lib/utils";
import {
  EpisodePickerButton,
  PlayerControls,
  SUB_CUE_SIZE,
  SUB_NATIVE_SIZE,
  UpNextCard,
  preferredStream,
  type SubStyle,
} from "./PlayerControls";
import {
  PlayerHud,
  SkipPill,
  skipPillLabel,
  tapZoneFromClientX,
  useTapZones,
  type PlayerHudData,
} from "./PlayerHud";
import { Button } from "../ui/Button";
import logoUrl from "../../assets/logo.png";

type Engine = "probing" | "native" | "web";

/** Same string union as the API's (unexported) `ResizeDirection`. */
type PipResizeDir =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

/** Transient Netflix/YouTube-style HUD (rendered by PlayerHud, shared
    with the native dock). Seek flashes accumulate rapid taps. */
type Hud = PlayerHudData;

type HudInput =
  | { kind: "seek"; delta: number }
  | { kind: "volume"; level: number; muted: boolean }
  | { kind: "play" | "pause" }
  | { kind: "speed"; speed: number };

/** Only steal window focus on the very first native load of the app
    lifetime — auto-advancing an episode while the user works on a
    second monitor must never yank focus back. */
let didAutoFocusWindow = false;

/** Last stream URL we already auto-fell-back from (survives remounts so
    a dead source is not retried in a loop on every episode change). */
let fallbackTriedKey = "";

/** Last URL that actually reached ready state — the preferred fallback
    target (e.g. back to the working dub after a dead-token switch). */
let lastWorkingStreamUrl = "";

/** Window bounds to restore after PiP. Module-level so it survives the
    PlayerSession remount that happens on episode change. */
let pipRestore: {
  size: { width: number; height: number };
  pos: { x: number; y: number };
  maximized: boolean;
} | null = null;

/** Last mini-player position in physical pixels, loaded from settings
    and saved on every exit from PiP. Module-level so it survives the
    episode remount — reopening PiP lands where the user left it
    instead of always snapping to the bottom-right corner. */
let lastPipPos: { x: number; y: number } | null = null;

/** Set synchronously by the real close paths (close/closePlayerFully)
    before the store drops playback. Episode switches REMOUNT the
    session instead — unmount cleanup must only restore PiP geometry /
    exit fullscreen when this is set, never on remount. */
let playerSessionClosing = false;

/** Runtime playback preferences that must survive episode remounts
    (the session component is recreated per episode). Seeded from
    settings/first session, then kept current by every control update
    (including the 250ms mpv poll), so a new episode starts with the
    volume/speed/mute/night state the user actually ended the last one
    with — not factory defaults. */
let lastRuntimeVolume: number | null = null;
let lastRuntimeSpeed = 1;
let lastRuntimeMuted = false;
let lastNightOn = false;

/** Restore the pre-PiP window geometry (idempotent, module-level so it
    works from close(), togglePip() and the unmount cleanup alike). */
async function restorePipWindow() {
  const previous = pipRestore;
  pipRestore = null;
  useUIStore.getState().setPipMode(false);
  if (!isTauri()) return;
  const win = getCurrentWindow();
  // Each step isolated: one failing call (e.g. oversized setSize at the
  // PiP corner position gets clamped/rejected by Windows) must not
  // abort the rest — that left the window stranded mini-sized over the
  // main UI after exiting the player.
  const step = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      /* keep restoring the remaining steps */
    }
  };
  await step(() => win.setAlwaysOnTop(false));
  const scale = await win.scaleFactor().catch(() => 1);
  // Sanity gate: a stale-closure re-entry used to overwrite pipRestore
  // with the MINI geometry, so "restore" faithfully restored a mini
  // window (user-visible: back from PiP lands in a tiny frame). The app
  // minimum window is 1120x720 logical — anything smaller is not a real
  // pre-PiP geometry; fall back to a sane default window instead.
  const sane =
    previous !== null &&
    previous.size.width / scale >= 1000 &&
    previous.size.height / scale >= 620;
  if (!sane) {
    await step(async () => {
      if (await win.isMaximized().catch(() => false)) await win.unmaximize();
    });
    await step(() => win.setSize(new LogicalSize(1440, 900)));
    await step(async () => {
      const monitor = await currentMonitor().catch(() => null);
      if (!monitor) return;
      const w = Math.round(1440 * scale);
      const h = Math.round(900 * scale);
      await win.setPosition(
        new PhysicalPosition(
          monitor.position.x + Math.max(0, Math.floor((monitor.size.width - w) / 2)),
          monitor.position.y + Math.max(0, Math.floor((monitor.size.height - h) / 2)),
        ),
      );
    });
    await step(() => win.setMinSize(new LogicalSize(1120, 720)));
    return;
  }
  // Position FIRST: sizing the full restored window while still parked
  // at the bottom-right PiP corner makes Windows clamp it to the screen
  // edge (592x333-style), stranding the mini geometry.
  await step(() =>
    win.setPosition(new PhysicalPosition(previous.pos.x, previous.pos.y)),
  );
  await step(() =>
    win.setSize(new PhysicalSize(previous.size.width, previous.size.height)),
  );
  if (previous.maximized) {
    await step(() => win.maximize());
  }
  await step(() => win.setMinSize(new LogicalSize(1120, 720)));
}

interface ControlState {
  time: number;
  duration: number;
  /** Absolute buffered-ahead position (seconds) for the buffer rail. */
  buffered: number;
  paused: boolean;
  buffering: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  audioTracks: PlayerTrack[];
  subTracks: PlayerTrack[];
  audioId: number | null;
  subId: number | null;
  hwdec: string | null;
  ready: boolean;
  /** Coded video size — drives the PiP aspect lock. */
  videoWidth: number;
  videoHeight: number;
}

/** Apple-style player loading splash (engine probing / first frame not
    ready yet) — replaces the bare spinner over black. */
function PlayerLoadingSplash({
  title,
  subtitle,
  backdrop,
}: {
  title: string;
  subtitle: string;
  backdrop?: string | null;
}) {
  return (
    <div className="absolute inset-0 grid place-items-center overflow-hidden bg-ink-950">
      {backdrop && (
        <img
          src={backdrop}
          alt=""
          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-2xl"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-ink-950/60 via-ink-950/85 to-ink-950" />
      <div className="absolute left-1/2 top-1/2 h-[360px] w-[360px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.05] blur-[100px]" />
      <div className="relative flex flex-col items-center px-6 text-center">
        <motion.img
          src={logoUrl}
          alt="XANAX Cinema"
          draggable={false}
          initial={{ opacity: 0, scale: 0.85, y: 12 }}
          animate={{ opacity: 1, scale: [1, 1.045, 1], y: 0 }}
          transition={{
            opacity: { duration: 0.3 },
            scale: { duration: 2.2, repeat: Infinity, ease: "easeInOut" },
            y: { type: "spring", stiffness: 260, damping: 22 },
          }}
          className="h-[84px] w-[84px] rounded-[22px] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] ring-1 ring-white/10"
        />
        <p className="mt-5 max-w-[480px] truncate text-[16px] font-semibold text-white/90">
          {title}
        </p>
        {subtitle && (
          <p className="mt-1 text-[11.5px] text-white/40">{subtitle}</p>
        )}
        <div className="mt-6 h-[3px] w-[180px] overflow-hidden rounded-full bg-white/[0.10]">
          <motion.div
            className="h-full w-[42%] rounded-full bg-white"
            animate={{ x: ["-110%", "260%"] }}
            transition={{ duration: 1.35, repeat: Infinity, ease: "easeInOut" }}
          />
        </div>
        <p className="mt-3.5 text-[10px] uppercase tracking-[0.24em] text-white/35">
          Загрузка потока…
        </p>
      </div>
    </div>
  );
}

function intervalsEqual(a: SkipInterval[], b: SkipInterval[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) =>
      item.kind === b[index].kind &&
      Math.abs(item.start - b[index].start) < 0.01 &&
      Math.abs(item.end - b[index].end) < 0.01,
  );
}

/** Map AniSkip's kind strings (op / ed / mixed-op …) to resolver kinds. */
function skipKind(kind: string): SkipCandidate["kind"] | null {
  if (kind.startsWith("op")) return "op";
  if (kind.startsWith("ed")) return "ed";
  if (kind === "recap") return "recap";
  return null;
}

function hostBounds(element: HTMLElement | null) {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return null;
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

export function PlayerSession({ playback }: { playback: Playback }) {
  const settings = useSettings();
  /** Latest settings snapshot for long-lived callbacks (the dock listener
      and togglePip capture their closure once; reading `settings.get`
      from that closure froze pre-load defaults). */
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const bumpProgress = useLibraryStore((state) => state.bumpProgress);
  const initialVolume = clamp(
    Number(settings.get("player_volume", "100")) || 100,
    0,
    130,
  );

  const [control, setControl] = useState<ControlState>({
    time: playback.startedAt && playback.startedAt > 0 ? playback.startedAt : 0,
    duration: 0,
    buffered: 0,
    paused: true,
    buffering: true,
    volume: lastRuntimeVolume ?? initialVolume,
    muted: lastRuntimeMuted,
    speed: lastRuntimeSpeed,
    audioTracks: [],
    subTracks: [],
    audioId: null,
    subId: null,
    hwdec: null,
    ready: false,
    videoWidth: 0,
    videoHeight: 0,
  });
  const controlRef = useRef(control);
  const update = useCallback((patch: Partial<ControlState>) => {
    // Track runtime prefs at module level so the NEXT episode's fresh
    // session (remount) inherits them instead of resetting to defaults.
    if (typeof patch.volume === "number") lastRuntimeVolume = patch.volume;
    if (typeof patch.speed === "number") lastRuntimeSpeed = patch.speed;
    if (typeof patch.muted === "boolean") lastRuntimeMuted = patch.muted;
    setControl((previous) => {
      const next = { ...previous, ...patch };
      controlRef.current = next;
      return next;
    });
  }, []);

  const [engine, setEngineState] = useState<Engine>("probing");
  const engineRef = useRef<Engine>("probing");
  const setEngine = useCallback((next: Engine) => {
    engineRef.current = next;
    setEngineState(next);
  }, []);
  const [engineNote, setEngineNote] = useState<string | null>(null);
  const [webError, setWebError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [advancing, setAdvancing] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [upscaleMode, setUpscaleMode] = useState(() =>
    settings.get("upscale_mode", "off"),
  );
  const upscaleModeRef = useRef(upscaleMode);
  upscaleModeRef.current = upscaleMode;
  const autoSubTried = useRef(false);
  /** Subtitle count before a custom load; the poll selects the appended
      track once mpv reports it, instead of whichever track was first. */
  const subLoadPending = useRef<{ before: number } | null>(null);
  const chaptersKeyRef = useRef<string | null>(null);
  const skipRetryKey = useRef<string | null>(null);
  const [nightOn, setNightOn] = useState(() => lastNightOn);
  const nightOnRef = useRef(lastNightOn);
  const [skipIntervals, setSkipIntervals] = useState<SkipInterval[]>([]);
  const [skipCandidates, setSkipCandidates] = useState<SkipCandidate[]>([]);
  const [chapterCandidates, setChapterCandidates] = useState<SkipCandidate[]>([]);
  const [skipNonce, setSkipNonce] = useState(0);
  const skipFetchedKey = useRef<string | null>(null);
  const skipFetchedDur = useRef(0);
  /** Monotonic fetch sequence: a completed fetch applies its result
      unless a NEWER fetch superseded it. Effect cleanup (duration
      estimate jitter during load) must NOT cancel application — that
      race permanently produced empty candidates (skip button never
      appeared) because the fetched-key guard then blocked refetch. */
  const skipFetchSeq = useRef(0);
  /** Auto-skip ("Netflix-style") countdown state. */
  const AUTO_SKIP_SECONDS = 6;
  const autoSkipEnabled = settings.getBool("auto_skip_intro", true);
  const autoplayNext = settings.getBool("autoplay_next", true);
  const [skipAutoLeft, setSkipAutoLeft] = useState<number | null>(null);
  const skipAutoRef = useRef({ key: "", left: 0, last: 0, fired: false });
  const skipIntroRef = useRef<() => void>(() => undefined);
  const [nextMeta, setNextMeta] = useState<{
    season: number;
    episode: number;
    title?: string;
    still?: string;
  } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hud, setHud] = useState<Hud | null>(null);
  const hudRef = useRef<Hud | null>(null);
  const hudTimer = useRef<number | null>(null);
  const hudNonce = useRef(0);
  const lastSeekAt = useRef(0);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuOpen;
  const [pipOn, setPipOn] = useState(() => useUIStore.getState().pipMode);
  const pipOnRef = useRef(pipOn);
  // Sync via EFFECT, not during render: togglePip flips the ref
  // synchronously to make rapid double-clicks race-free; a render-time
  // assignment would be clobbered back by unrelated poll re-renders
  // (control updates every 250ms) before the async toggle settles.
  useEffect(() => {
    pipOnRef.current = pipOn;
  }, [pipOn]);
  /** Current video aspect (w/h), 0 while unknown — PiP is locked to it. */
  const videoAspectRef = useRef(0);
  videoAspectRef.current =
    control.videoWidth > 0 && control.videoHeight > 0
      ? control.videoWidth / control.videoHeight
      : 0;
  const [subStyle, setSubStyle] = useState<SubStyle>(() => {
    const defaults: SubStyle = { size: "m", color: "#FFFFFF", bg: true, delay: 0 };
    try {
      return { ...defaults, ...JSON.parse(settings.get("sub_style", "{}")) };
    } catch {
      return defaults;
    }
  });
  const [pickerSeason, setPickerSeason] = useState(
    playback.season ?? playback.seasons?.[0]?.seasonNumber ?? 1,
  );
  const [fetchedSeasons, setFetchedSeasons] = useState<Playback["seasons"]>(undefined);
  const [pickerEpisodes, setPickerEpisodes] = useState<Episode[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [jumpLoading, setJumpLoading] = useState(false);
  const [episodePercents, setEpisodePercents] = useState<Record<string, number>>({});
  const pickerCache = useRef(new Map<number, Episode[]>());
  const pickerRequest = useRef(0);
  const [controlsHover, setControlsHover] = useState(true);
  const controlsIdleTimer = useRef<number | null>(null);
  const pushBoundsRef = useRef<(() => void) | null>(null);
  const windowRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(
    null,
  );
  /** Main window focus mirror: cursor-wake pokes to the dock are gated on
      it, so mouse movement over OTHER apps never summons the controls. */
  const mainFocusedRef = useRef(true);
  /** Dock-window focus mirror: clicking dock controls moves focus to the
      overlay window, which must count as "with the player" for wake
      pokes — gating on main alone deadlocked (dock hidden, poke gated
      off, controls never returned while the movie kept playing). */
  const overlayFocusedRef = useRef(false);
  const controlsVisibleRef = useRef(true);
  /** Mirrors the Rust hit-test: the cursor is over our visible player
      window. Unlike the focus flag, this is true while another app owns
      the keyboard — hovering the player must still reveal the controls. */
  const cursorOverPlayerRef = useRef(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef(true);
  const skipIntervalsRef = useRef<SkipInterval[]>([]);

  const controlsVisible = controlsHover || control.paused || menuOpen || ended;
  skipIntervalsRef.current = skipIntervals;

  const flashHud = useCallback((next: HudInput) => {
    hudNonce.current += 1;
    const nonce = hudNonce.current;
    let value: Hud;
    if (next.kind === "seek") {
      const side = next.delta < 0 ? "left" : "right";
      const now = Date.now();
      const current = hudRef.current;
      // Rapid repeated seeks (arrow spam, double/triple taps, control
      // buttons) merge into one accumulating side flash: −10 → −20 → −30.
      const total =
        current?.kind === "seek" &&
        current.side === side &&
        now - lastSeekAt.current < 900
          ? current.total + next.delta
          : next.delta;
      lastSeekAt.current = now;
      value = { kind: "seek", delta: next.delta, total, side, nonce };
    } else if (next.kind === "volume") {
      value = { kind: "volume", level: next.level, muted: next.muted, nonce };
    } else if (next.kind === "speed") {
      value = { kind: "speed", speed: next.speed, nonce };
    } else {
      value = { kind: next.kind, nonce };
    }
    hudRef.current = value;
    setHud(value);
    if (hudTimer.current) window.clearTimeout(hudTimer.current);
    hudTimer.current = window.setTimeout(
      () => {
        hudRef.current = null;
        setHud(null);
      },
      next.kind === "seek" ? 850 : next.kind === "play" || next.kind === "pause" ? 650 : 900,
    );
  }, []);

  // Persist + apply subtitle appearance (native mpv properties / web ::cue).
  useEffect(() => {
    void settings.update("sub_style", JSON.stringify(subStyle)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subStyle]);

  useEffect(() => {
    if (engine === "native" && isTauri()) {
      void api
        .playerSubStyle({
          size: SUB_NATIVE_SIZE[subStyle.size],
          color: subStyle.color,
          backface: subStyle.bg ? "#C0000000" : "#00000000",
          delay: subStyle.delay,
        })
        .catch(() => undefined);
    }
    let styleEl = document.getElementById("xanax-sub-style") as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "xanax-sub-style";
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `video::cue { font-size: ${SUB_CUE_SIZE[subStyle.size]} !important; color: ${subStyle.color} !important; background: ${subStyle.bg ? "rgba(0,0,0,0.75)" : "transparent"} !important; }`;
  }, [engine, subStyle]);

  const subStyleRef = useRef(subStyle);
  subStyleRef.current = subStyle;

  const patchSubStyle = useCallback((patch: Partial<SubStyle>) => {
    setSubStyle((current) => ({ ...current, ...patch }));
  }, []);

  const lastPokeEmit = useRef(0);
  const lastWindowClickAt = useRef(0);
  const pokeControls = useCallback(() => {
    hoverRef.current = true;
    setControlsHover(true);
    // Emit poke regularly (throttled), not only on hover transitions:
    // if the dock was hidden by a focus change while the mouse was
    // already moving, a transition-only poke would never re-fire and
    // the controls would stay gone until a taskbar click (focus gain).
    const now = Date.now();
    // Wake permission: OS-focused, OR a physical click landed in this
    // window recently. After alt-tabbing away, returning via a click on
    // the video area may never produce an OS focus event (the mpv
    // surface used to eat the click entirely — fixed by subclassing it
    // to HTTRANSPARENT in Rust); gating strictly on focus deadlocked
    // the wake path until a taskbar click forced activation. A real
    // click in our own window is unambiguous intent, unlike passive
    // mouse movement over other apps (still gated out by the
    // in-window-rect check in the cursor poll).
    const clickedRecently = now - lastWindowClickAt.current < 3000;
    if (
      (mainFocusedRef.current ||
        overlayFocusedRef.current ||
        clickedRecently ||
        // Real pointer hover over our own player (Rust z-order hit-test):
        // works after interacting with another app, without any click,
        // and while another window owns the keyboard focus.
        cursorOverPlayerRef.current) &&
      now - lastPokeEmit.current > 300
    ) {
      lastPokeEmit.current = now;
      void emitTo("player-overlay", "dock://poke", {}).catch(() => undefined);
    }
    if (controlsIdleTimer.current) window.clearTimeout(controlsIdleTimer.current);
    controlsIdleTimer.current = window.setTimeout(() => {
      hoverRef.current = false;
      setControlsHover(false);
    }, 2000);
  }, []);

  // Wake-up failsafe: poll the physical cursor position while in native
  // mode. Mouse events over the mpv surface may never reach either
  // webview, but cursor movement still means "user is here" — poke the
  // dock (which shows itself on poke) so controls always come back.
  useEffect(() => {
    if (engine !== "native") return;
    let disposed = false;
    let last: { x: number; y: number } | null = null;
    let wasOver = false;
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const [pos, over] = await Promise.all([
            cursorPosition(),
            // Rust z-order hit-test (main/dock HWND under the cursor,
            // skipping our own transparent dock). Focus-independent, so
            // hovering works right after using another app — and it
            // stays false when another window covers ours, so controls
            // never get summoned over a different application.
            api.cursorOverPlayer().catch(() => false),
          ]);
          if (disposed) return;
          cursorOverPlayerRef.current = over;
          const moved =
            last !== null &&
            (Math.abs(pos.x - last.x) > 2 || Math.abs(pos.y - last.y) > 2);
          last = { x: pos.x, y: pos.y };
          // Entering our window also wakes the controls, even without
          // movement (the player may have just appeared under the
          // pointer, e.g. when PiP opens or an episode advances).
          if (over && (moved || !wasOver)) pokeControls();
          wasOver = over;
        } catch {
          /* cursor polling is best-effort */
        }
      })();
    }, 350);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      cursorOverPlayerRef.current = false;
    };
  }, [engine, pokeControls]);

  useEffect(() => {
    controlsVisibleRef.current = controlsVisible;
  }, [controlsVisible]);

  useEffect(() => {
    // Arm auto-hide once on mount: previously the first idle timeout
    // only started after a mouse move, so the control bar stayed on
    // screen over the video until the pointer happened to move. A
    // paused player still pins the controls via `controlsVisible`.
    if (controlsIdleTimer.current) window.clearTimeout(controlsIdleTimer.current);
    controlsIdleTimer.current = window.setTimeout(() => {
      hoverRef.current = false;
      setControlsHover(false);
    }, 2200);
    return () => {
      if (controlsIdleTimer.current) window.clearTimeout(controlsIdleTimer.current);
    };
  }, []);

  const hostRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const playbackRef = useRef(playback);
  const fullscreenRef = useRef(false);
  /** Incremented on every manual fullscreen toggle; the mount-time OS
      sync only applies its result if nobody toggled meanwhile. */
  const fullscreenToggleSeq = useRef(0);
  const lastSaved = useRef(0);
  const suppressEndedUntil = useRef(0);
  /** Paused state captured when the same episode switches stream
      (voice/quality/fallback): the reload must stay paused instead of
      unexpectedly resuming. Consumed by the native/web load effects. */
  const pausedBeforeStreamSwitch = useRef(false);
  /** Set on unmount: async episode navigation (advance/jump/prev) must
      not `replace()` playback after the user already closed the player
      (that reopened it), nor run twice in parallel under key spam. */
  const disposedRef = useRef(false);
  const advancingRef = useRef(false);
  const jumpingRef = useRef(false);
  useEffect(
    () => () => {
      disposedRef.current = true;
    },
    [],
  );

  useEffect(() => {
    playbackRef.current = playback;
  }, [playback]);

  /* In-player episode picker data (web engine; the native dock loads its
     own copy in its window and only sends jump actions back). */
  const loadPickerSeason = useCallback(async (season: number) => {
    setPickerSeason(season);
    const cached = pickerCache.current.get(season);
    if (cached) {
      setPickerEpisodes(cached);
      return;
    }
    const request = ++pickerRequest.current;
    setPickerLoading(true);
    try {
      const list = await api.season(playbackRef.current.media.id, season);
      pickerCache.current.set(season, list);
      if (pickerRequest.current === request) setPickerEpisodes(list);
    } catch {
      if (pickerRequest.current === request) setPickerEpisodes([]);
    } finally {
      if (pickerRequest.current === request) setPickerLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isTauri() || playback.media.mediaType !== "tv") return;
    let active = true;
    api
      .progressForTitle(playback.media.id, playback.media.mediaType)
      .then((rows) => {
        if (!active) return;
        const map: Record<string, number> = {};
        for (const row of rows) {
          map[`${row.season}:${row.episode}`] = percent(row.position, row.duration);
        }
        setEpisodePercents(map);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [playback.media.id, playback.media.mediaType]);

  // Fallback: some play paths may not carry the season list — fetch it from
  // TMDB so the top-right season/episode picker always has data for series.
  useEffect(() => {
    if (playback.media.mediaType !== "tv" || playback.seasons?.length) return;
    let active = true;
    api
      .details(playback.media.mediaType, playback.media.id)
      .then((details) => {
        if (active) setFetchedSeasons(details.seasons);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [playback.media.id, playback.media.mediaType, playback.seasons]);

  const effectiveSeasons = useMemo(() => {
    const list = playback.seasons?.length ? playback.seasons : fetchedSeasons;
    return list?.filter((item) => item.seasonNumber > 0);
  }, [playback.seasons, fetchedSeasons]);

  const persistProgress = useCallback(async (force = false) => {
    const active = playbackRef.current;
    const snapshot = controlRef.current;
    if (!active || snapshot.duration <= 0 || !isTauri()) return;
    if (!force && Math.abs(snapshot.time - lastSaved.current) < 8) return;
    lastSaved.current = snapshot.time;
    try {
      await api.progressUpsert({
        tmdbId: active.media.id,
        mediaType: active.media.mediaType,
        season: active.season ?? 0,
        episode: active.episode ?? 0,
        position: snapshot.time,
        duration: snapshot.duration,
        title: active.media.title,
        poster: active.media.poster ?? null,
        backdrop: active.media.backdrop ?? null,
        episodeTitle: active.episodeTitle ?? null,
        voice: active.stream.voice ?? null,
      });
    } catch {
      /* progress persistence must never interrupt playback */
    }
  }, []);

  /** Persist the mini-player position (physical px). Called before every
      exit from PiP so the next PiP entry restores it; the restore path
      validates the point against the current monitor layout. */
  const rememberPipPos = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const pos = await getCurrentWindow().outerPosition();
      lastPipPos = { x: pos.x, y: pos.y };
      void settingsRef.current
        .update("pip_pos", JSON.stringify(lastPipPos))
        .catch(() => undefined);
    } catch {
      /* window may already be closing */
    }
  }, []);

  const close = useCallback(() => {
    // Back from PiP first expands back to the full player (YouTube-style);
    // only a second Back (in the restored window) leaves the player.
    if (pipOnRef.current && isTauri()) {
      setPipOn(false);
      void (async () => {
        await rememberPipPos();
        await restorePipWindow();
        pushBoundsRef.current?.();
        window.setTimeout(() => pushBoundsRef.current?.(), 250);
        window.setTimeout(() => pushBoundsRef.current?.(), 800);
      })();
      return;
    }
    playerSessionClosing = true;
    if (fullscreenRef.current) {
      fullscreenRef.current = false;
      setFullscreen(false);
      if (isTauri()) {
        void api.winSetFullscreen(false).catch(() => undefined);
      } else if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    }
    if (engineRef.current === "native") {
      void api.playerPause(true).catch(() => undefined);
    } else {
      videoRef.current?.pause();
    }
    usePlayerStore.getState().close();
  }, [rememberPipPos]);

  /** PiP X button: leave the player entirely in one step — window
      geometry restored first, then the session closes to the main app. */
  const closePlayerFully = useCallback(() => {
    if (pipOnRef.current && isTauri()) {
      setPipOn(false);
      // Save the pinned position before restore moves the window back.
      void (async () => {
        await rememberPipPos();
        await restorePipWindow();
      })();
    }
    playerSessionClosing = true;
    if (fullscreenRef.current) {
      fullscreenRef.current = false;
      setFullscreen(false);
      if (isTauri()) {
        void api.winSetFullscreen(false).catch(() => undefined);
      } else if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    }
    if (engineRef.current === "native") {
      void api.playerPause(true).catch(() => undefined);
    } else {
      videoRef.current?.pause();
    }
    usePlayerStore.getState().close();
  }, [rememberPipPos]);

  /* ------------------------------------------------------ custom subtitles */
  const syncWebSubs = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks: PlayerTrack[] = Array.from(video.textTracks).map(
      (track, index) => ({
        id: index + 1,
        kind: "sub",
        title: track.label || `Субтитры ${index + 1}`,
        lang: track.language || null,
        selected: track.mode === "showing",
        external: true,
      }),
    );
    update({
      subTracks: tracks,
      subId: tracks.find((track) => track.selected)?.id ?? null,
    });
  }, [update]);

  const loadSubSourceNative = useCallback(async (source: string) => {
    subLoadPending.current = { before: controlRef.current.subTracks.length };
    autoSubTried.current = false;
    try {
      await api.playerSubLoad(source);
    } catch (error) {
      subLoadPending.current = null;
      toast("Не удалось загрузить субтитры", "error", String(error));
    }
  }, []);

  const addWebSubTrack = useCallback(
    (src: string, label: string) => {
      const video = videoRef.current;
      if (!video) return;
      const trackEl = document.createElement("track");
      trackEl.kind = "subtitles";
      trackEl.src = src;
      trackEl.label = label;
      trackEl.srclang = "und";
      trackEl.addEventListener("load", () => {
        Array.from(video.textTracks).forEach((track) => {
          track.mode = track.label === label ? "showing" : "disabled";
        });
        syncWebSubs();
        toast("Субтитры загружены", "success");
      });
      video.appendChild(trackEl);
      // textTracks only lists the element once parsed; nudge a resync.
      window.setTimeout(syncWebSubs, 400);
    },
    [syncWebSubs],
  );

  const loadSubFile = useCallback(async () => {
    if (engineRef.current === "native" && isTauri()) {
      let selected: string | string[] | null = null;
      try {
        selected = await openFileDialog({
          multiple: false,
          title: "Выбрать файл субтитров",
          filters: [
            { name: "Субтитры", extensions: ["srt", "vtt", "ass", "ssa"] },
          ],
        });
      } catch (error) {
        toast("Не удалось открыть выбор файла", "error", String(error));
        return;
      }
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (path) void loadSubSourceNative(path);
      return;
    }
    // Web engine: a filesystem path cannot be a <track> src — go through
    // an object URL from a native file input instead.
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".srt,.vtt,.ass,.ssa";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      addWebSubTrack(URL.createObjectURL(file), file.name);
    };
    input.click();
  }, [addWebSubTrack, loadSubSourceNative]);

  const loadSubUrl = useCallback(
    async (url: string) => {
      const trimmed = url.trim();
      if (!trimmed) return;
      if (engineRef.current === "native" && isTauri()) {
        void loadSubSourceNative(trimmed);
        return;
      }
      addWebSubTrack(trimmed, "Свои субтитры");
    },
    [addWebSubTrack, loadSubSourceNative],
  );

  /* --------------------------------------------------------------- boot mpv */
  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
      // Iframe-only sources (Alloha/Vibix/VeoVeo/Kodik fallback) play
      // in the embedded web player — mpv never boots for them.
      if (playback.stream.kind === "iframe") {
        setEngine("web");
        return;
      }
      if (!isTauri()) {
        setEngineNote("Браузерный предпросмотр • MKV/HDR требуют приложения");
        setEngine("web");
        return;
      }
      if (!settings.getBool("prefer_native", true)) {
        setEngineNote("Веб-плеер выбран в настройках");
        setEngine("web");
        return;
      }
      try {
        const probe = await api.playerProbe();
        if (cancelled) return;
        if (!probe.available) {
          setEngineNote(probe.error ?? "libmpv-2.dll не найден");
          setEngine("web");
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 80));
        if (cancelled) return;
        let bounds = hostBounds(hostRef.current);
        if (!bounds) {
          await new Promise((resolve) => window.setTimeout(resolve, 180));
          bounds = hostBounds(hostRef.current);
        }
        if (!bounds) {
          setEngineNote("Область видео не готова — включён веб-плеер");
          setEngine("web");
          return;
        }
        const availability = await api.playerInit(bounds);
        if (cancelled) {
          void api.playerDestroy().catch(() => undefined);
          return;
        }
        if (!availability.available) {
          setEngineNote(availability.error ?? "mpv не инициализировался");
          setEngine("web");
          return;
        }
        setEngine("native");
      } catch (error) {
        if (cancelled) return;
        setEngineNote(String(error));
        setEngine("web");
        void api.playerDestroy().catch(() => undefined);
      }
    };

    void boot();
    return () => {
      cancelled = true;
    };
    // Settings are read once for this playback session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ------------------------------------------------------------ mpv loading */
  useEffect(() => {
    if (engine !== "native") return;
    let active = true;
    const load = async () => {
      try {
        await api.playerLoad({
          url: playback.stream.url,
          headers: playback.stream.headers,
          start:
            playback.startedAt && playback.startedAt > 0
              ? playback.startedAt
              : undefined,
          subtitles: playback.stream.subtitles.map((track) => ({
            url: track.url,
            label: track.label,
          })),
        });
        if (!active) return;
        await api.playerVolume(controlRef.current.volume).catch(() => undefined);
        // Preserve the user's speed across voice/quality switches.
        await api
          .playerSpeed(controlRef.current.speed || 1)
          .catch(() => undefined);
        // Re-apply persisted upscale + subtitle appearance to the new mpv
        // instance (properties do not survive destroy/init per episode).
        if (upscaleModeRef.current !== "off") {
          await api.playerUpscale(upscaleModeRef.current).catch(() => undefined);
        }
        // Night-mode loudness lives in the mpv `af` chain, which does
        // not survive destroy/init per episode — reapply it (absolute
        // set in Rust, idempotent).
        if (lastNightOn) {
          await api.playerNight(true).catch(() => undefined);
        }
        const ss = subStyleRef.current;
        await api
          .playerSubStyle({
            size: SUB_NATIVE_SIZE[ss.size],
            color: ss.color,
            backface: ss.bg ? "#C0000000" : "#00000000",
            delay: ss.delay,
          })
          .catch(() => undefined);
        // Keyboard shortcuts live on the main window: make sure the
        // webview (not the mpv surface / dock) holds focus after load —
        // but only the first time, never on episode auto-advance.
        if (!didAutoFocusWindow) {
          didAutoFocusWindow = true;
          void getCurrentWindow()
            .setFocus()
            .catch(() => undefined);
        }
        if (pausedBeforeStreamSwitch.current) {
          pausedBeforeStreamSwitch.current = false;
          await api.playerPause(true).catch(() => undefined);
          update({ paused: true, buffering: false });
        } else {
          update({ paused: false, buffering: true });
        }
      } catch (error) {
        if (!active) return;
        toast("libmpv не открыл поток", "error", String(error));
        setEngineNote(`libmpv: ${String(error)}`);
        setEngine("web");
        void api.playerDestroy().catch(() => undefined);
      }
    };
    void load();
    return () => {
      active = false;
    };
    // Keyed on the stream itself, not the whole Playback object:
    // background alternates enrichment patches playback.alternates and
    // must NOT restart the current stream.
  }, [engine, playback.stream, setEngine, update]);

  /* --------------------------------------------------------------- mpv poll */
  useEffect(() => {
    if (engine !== "native") return;
    let active = true;
    const tick = async () => {
      try {
        const snapshot = await api.playerState();
        if (!active) return;
        update({
          time: snapshot.time,
          duration: snapshot.duration,
          buffered: snapshot.time + (snapshot.cacheSecs ?? 0),
          paused: snapshot.paused,
          buffering: snapshot.buffering,
          volume: snapshot.volume,
          muted: snapshot.muted,
          speed: snapshot.speed,
          audioTracks: snapshot.audioTracks,
          subTracks: snapshot.subTracks,
          audioId: snapshot.audioId ?? null,
          subId: snapshot.subId ?? null,
          hwdec: snapshot.hwdec ?? null,
          ready: snapshot.ready,
          videoWidth: snapshot.videoWidth ?? 0,
          videoHeight: snapshot.videoHeight ?? 0,
        });
        // A freshly loaded custom subtitle track wins over auto-select:
        // pick the newly appended track, not whichever came first.
        if (
          subLoadPending.current &&
          snapshot.subTracks.length > subLoadPending.current.before
        ) {
          const added = snapshot.subTracks[snapshot.subTracks.length - 1];
          subLoadPending.current = null;
          autoSubTried.current = true;
          if (added) {
            void api.playerTrack("sub", added.id).catch(() => undefined);
            update({ subId: added.id });
            toast("Субтитры загружены", "success");
          }
        }
        // Auto-enable the first subtitle track when mpv has none selected
        // (external/embedded subs otherwise stay off despite existing).
        else if (!autoSubTried.current && snapshot.subTracks.length > 0) {
          autoSubTried.current = true;
          if (snapshot.subId == null) {
            const first = snapshot.subTracks[0];
            if (first) {
              void api.playerTrack("sub", first.id).catch(() => undefined);
              update({ subId: first.id });
            }
          }
        }
        // Chapter-derived skip candidates feed the shared resolver together
        // with AniSkip and IntroDB. Titled chapters ("Opening"/"Эндинг")
        // win; numbered fansub chapters fall back to a conservative
        // positional heuristic (produces only a clickable pill — never an
        // automatic cut unless the user enabled auto-skip).
        if (snapshot.chapters?.length && snapshot.duration > 0) {
          const chaptersKey = `${Math.round(snapshot.duration)}:${snapshot.chapters
            .map((chapter) => `${chapter.time}:${chapter.title}`)
            .join("|")}`;
          if (chaptersKeyRef.current !== chaptersKey) {
            chaptersKeyRef.current = chaptersKey;
            setChapterCandidates(
              deriveChapterCandidates(snapshot.chapters, snapshot.duration),
            );
          }
        }
        if (snapshot.eof && Date.now() > suppressEndedUntil.current) {
          setEnded(true);
        }
      } catch {
        /* player may be shutting down */
      }
    };
    const timer = window.setInterval(() => void tick(), 250);
    void tick();
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [engine, update]);

  /* ------------------------------------------------------------ mpv bounds */
  useEffect(() => {
    if (engine !== "native") return;
    const host = hostRef.current;
    if (!host) return;
    // Debounce resize pushes: during fullscreen/window transitions the
    // host rect changes every frame, and shoving each intermediate size
    // into the native mpv surface leaves tiled "frame" seams stuck in
    // the picture. Only push once the rect has been stable for ~90ms.
    let timer: number | null = null;
    const pushNow = () => {
      const bounds = hostBounds(host);
      if (!bounds) return;
      void api.playerSetBounds(bounds).catch(() => undefined);
    };
    const push = () => {
      // In PiP the user drags the window continuously — push bounds
      // immediately so the video never lags behind the frame edges.
      if (pipOnRef.current) {
        pushNow();
        return;
      }
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        pushNow();
      }, 90);
    };
    pushBoundsRef.current = push;
    push();
    const observer = new ResizeObserver(push);
    observer.observe(host);
    window.addEventListener("resize", push);
    // WebView2 re-raises itself on focus/activation and can cover the mpv
    // surface (black video). Re-pushing bounds re-raises it above the webview.
    // Focus is not a resize, so push immediately there.
    const onVisible = () => pushNow();
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", push);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      if (timer) window.clearTimeout(timer);
      if (pushBoundsRef.current === push) pushBoundsRef.current = null;
    };
  }, [engine]);

  /* Native mode: the dock lives in a separate transparent overlay window
     above the mpv surface. Stream state to it and accept its actions. */
  useEffect(() => {
    if (engine !== "native") return;
    const skipNow = skipIntervals.find(
      (interval) => control.time >= interval.start - 2 && control.time <= interval.end,
    );
    void emitTo("player-overlay", "dock://state", {
      time: control.time,
      duration: control.duration,
      paused: control.paused,
      buffering: control.buffering,
      ready: control.ready,
      volume: control.volume,
      muted: control.muted,
      speed: control.speed,
      maxVolume: 130,
      qualityOptions,
      qualityValue: playback.stream.url,
      audioOptions,
      audioValue: control.audioId !== null ? String(control.audioId) : "0",
      subOptions,
      subValue: control.subId !== null ? String(control.subId) : "0",
      voiceOptions,
      voiceValue: playback.stream.url,
      canNext,
      fullscreen,
      upscaleValue: upscaleMode,
      nightOn,
      bannerKind: ended ? "ended" : skipNow ? "skip" : null,
      bannerLabel: skipNow ? skipPillLabel(skipNow.kind) : undefined,
      endedTitle: playback.episodeTitle || playback.media.title,
      countdown,
      advancing,
      jumpLoading,
      autoSkipEnabled,
      autoplayNext,
      skipAutoLeft,
      skipAutoTotal: AUTO_SKIP_SECONDS,
      nextMeta,
      mediaBackdrop: playback.media.backdrop,
      mediaTitle: playback.media.title,
      subtitle: [
        playback.episodeTitle,
        playback.stream.voice,
        playback.stream.quality,
        playback.stream.hdr ? "HDR" : null,
      ]
        .filter(Boolean)
        .join(" • "),
      seasons: effectiveSeasons?.length ? effectiveSeasons : undefined,
      canJump: Boolean(playback.jumpTo),
      season: playback.season ?? 0,
      episode: playback.episode ?? 0,
      tmdbId: playback.media.id,
      mediaType: playback.media.mediaType,
      canPrev: Boolean(playback.prev),
      episodePercents,
      pip: pipOn,
      hud,
      subStyle,
      buffered: control.buffered,
    }).catch(() => undefined);
    // Option lists are read from the latest render closure; control polls
    // every 450ms re-run this effect and keep the overlay state fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, control, upscaleMode, nightOn, fullscreen, ended, skipIntervals, countdown, advancing, jumpLoading, episodePercents, pipOn, hud, skipAutoLeft, autoSkipEnabled, autoplayNext, nextMeta]);

  useEffect(() => {
    if (engine !== "native") return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const fn = await listen<Record<string, unknown>>("dock://action", (event) => {
        const action = event.payload;
        const type = typeof action.type === "string" ? action.type : "";
        const num = typeof action.value === "number" ? action.value : Number(action.value || 0);
        const str = typeof action.value === "string" ? action.value : String(action.value || "");
        const jumpSeason =
          typeof action.season === "number" ? action.season : Number(action.season || 0);
        const jumpEpisode =
          typeof action.episode === "number" ? action.episode : Number(action.episode || 0);
        switch (type) {
          case "toggle":
            toggle();
            break;
          case "seek":
            seek(num);
            break;
          case "skipdelta":
            skip(num);
            break;
          case "skip": {
            skipIntro();
            break;
          }
          case "volume":
            setVolume(num, action.flash === true);
            break;
          case "mute":
            toggleMute();
            break;
          case "speed":
            setSpeed(num);
            break;
          case "audio":
            selectAudio(str);
            break;
          case "sub":
            selectSub(str);
            break;
          case "quality":
            switchQuality(str);
            break;
          case "voice":
            switchVoice(str);
            break;
          case "upscale":
            applyUpscale(str);
            break;
          case "night":
            toggleNight();
            break;
          case "next":
            void advance();
            break;
          case "prev":
            void goPrev();
            break;
          case "pip":
            void togglePip();
            break;
          case "drag":
            void getCurrentWindow()
              .startDragging()
              .catch(() => undefined);
            break;
          case "focus":
            // The dock is a focusable(false) overlay: clicking it may
            // leave keyboard focus on another app (alt-tab) or on the
            // non-focusable overlay itself, after which Space/arrows did
            // nothing until the video was clicked. Claim main's focus
            // back; typing into a dock field never sends this action.
            if (isTauri()) {
              void getCurrentWindow().setFocus().catch(() => undefined);
            }
            break;
          case "resize": {
            // PiP edge strips live in the dock window (it covers the
            // client area), so the drag has to be started on the main
            // window from here. Only meaningful in the mini player.
            const dir = typeof action.dir === "string" ? action.dir : "";
            const allowed: PipResizeDir[] = [
              "East",
              "North",
              "NorthEast",
              "NorthWest",
              "South",
              "SouthEast",
              "SouthWest",
              "West",
            ];
            if (pipOnRef.current && allowed.includes(dir as PipResizeDir)) {
              void getCurrentWindow()
                .startResizeDragging(dir as PipResizeDir)
                .catch(() => undefined);
            }
            break;
          }
          case "substyle": {
            const patch = (action.patch ?? {}) as Partial<SubStyle>;
            patchSubStyle(patch);
            break;
          }
          case "jump":
            if (jumpSeason > 0 && jumpEpisode > 0) {
              void jumpToEpisode(jumpSeason, jumpEpisode);
            }
            break;
          case "repeat":
            repeat();
            break;
          case "setting": {
            const settingKey =
              typeof action.key === "string" ? action.key : "";
            if (
              settingKey === "auto_skip_intro" ||
              settingKey === "autoplay_next"
            ) {
              void settings
                .update(settingKey, action.value === true ? "true" : "false")
                .catch(() => undefined);
            }
            break;
          }
          case "subloadfile":
            void loadSubFile();
            break;
          case "subloadurl":
            void loadSubUrl(str);
            break;
          case "closefull":
            closePlayerFully();
            break;
          case "close":
            close();
            break;
          case "escape":
            if (pipOnRef.current) void togglePip();
            else if (fullscreenRef.current) void toggleFullscreen();
            else close();
            break;
          case "fullscreen":
            void toggleFullscreen();
            break;
          default:
            break;
        }
      });
      if (cancelled) fn();
      else unlisten = fn;
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
    // Handlers are captured from the latest render closure; re-register
    // whenever the playback identity changes (new episode/stream).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, playback]);

  /* Keep the overlay window glued to the main window's bottom edge. */
  useEffect(() => {
    if (engine !== "native") return;
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const timers: number[] = [];
    (async () => {
      try {
        const overlay = await WebviewWindow.getByLabel("player-overlay");
        if (!overlay || disposed) return;
        const win = getCurrentWindow();
        // The dock is a top-level transparent window (WS_CHILD WebView2
        // painted opaque black — tried and reverted). Rust glues it over
        // the client rect synchronously on every Moved/Resized event;
        // this JS sync is only a resize safety net for fullscreen
        // settle, and moves only refresh the cursor-wake rect. No IPC
        // storm on either path.
        const updateRect = async () => {
          const [pos, size] = await Promise.all([win.innerPosition(), win.innerSize()]);
          windowRectRef.current = {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
          };
          return { pos, size };
        };
        const sync = async () => {
          try {
            const { pos, size } = await updateRect();
            if (disposed) return;
            await overlay.setPosition(new PhysicalPosition(pos.x, pos.y));
            await overlay.setSize(new PhysicalSize(size.width, size.height));
          } catch {
            /* best-effort */
          }
        };
        const queueSync = () => {
          void sync();
          timers.push(
            window.setTimeout(() => void sync(), 250),
            window.setTimeout(() => void sync(), 800),
          );
        };
        queueSync();
        if (disposed) return;
        // Moves only refresh the on-screen rect used by the cursor-wake
        // poll — zero overlay IPC, zero desync.
        unlisteners.push(
          await win.onMoved(() => {
            void updateRect().catch(() => undefined);
          }),
        );
        unlisteners.push(await win.onResized(queueSync));
        unlisteners.push(
          await win.onFocusChanged(({ payload: focused }) => {
            mainFocusedRef.current = focused;
          }),
        );
        unlisteners.push(
          await overlay.onFocusChanged(({ payload: focused }) => {
            overlayFocusedRef.current = focused;
          }),
        );
      } catch {
        /* overlay window may not exist yet */
      }
    })();
    return () => {
      disposed = true;
      timers.forEach((timer) => window.clearTimeout(timer));
      unlisteners.forEach((fn) => fn());
    };
  }, [engine]);

  /* Re-push bounds whenever the overlay dock shows/hides (surface resizes). */
  useEffect(() => {
    if (engine !== "native") return;
    pushBoundsRef.current?.();
  }, [controlsVisible, engine]);

  /* --------------------------------------------------------------- web play */
  useEffect(() => {
    if (engine !== "web") return;
    // A fresh stream (fallback / quality / voice switch) must clear the
    // previous failure overlay: it used to stay on top of a new stream
    // that was already playing, hiding the video and the controls.
    setWebError(null);
    if (playback.stream.kind === "iframe") {
      // Embedded third-party player: no <video> element, no HLS.js,
      // no progress reporting possible — mark ready and let its own
      // controls drive playback.
      update({ ready: true, buffering: false, paused: false });
      return;
    }
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    setEnded(false);
    update({
      time: playback.startedAt && playback.startedAt > 0 ? playback.startedAt : 0,
      duration: 0,
      buffered: 0,
      paused: true,
      buffering: true,
      ready: false,
      hwdec: null,
      audioTracks: [],
      subTracks: [],
      audioId: null,
      subId: null,
      videoWidth: 0,
      videoHeight: 0,
    });

    const url = playback.stream.url;
    const start = playback.startedAt ?? 0;
    const isHls = playback.stream.kind === "hls" || url.includes(".m3u8");

    video.volume = clamp(controlRef.current.volume / 100, 0, 1);
    video.muted = controlRef.current.muted;
    // Preserve speed across voice/quality switches (was reset to 1×).
    video.playbackRate = controlRef.current.speed || 1;

    const syncSubs = () => {
      const tracks: PlayerTrack[] = Array.from(video.textTracks).map(
        (track, index) => ({
          id: index + 1,
          kind: "sub",
          title: track.label || `Субтитры ${index + 1}`,
          lang: track.language || null,
          selected: track.mode === "showing",
          external: true,
        }),
      );
      // Auto-enable the first track when the browser left none selected.
      if (tracks.length > 0 && !tracks.some((track) => track.selected)) {
        const first = video.textTracks[0];
        if (first) {
          first.mode = "showing";
          tracks[0]!.selected = true;
        }
      }
      update({
        subTracks: tracks,
        subId: tracks.find((track) => track.selected)?.id ?? null,
      });
    };

    const syncHlsAudio = () => {
      const hls = hlsRef.current;
      if (!hls) return;
      const tracks: PlayerTrack[] = hls.audioTracks.map((track, index) => ({
        id: index + 1,
        kind: "audio",
        title: track.name || track.lang || `Дорожка ${index + 1}`,
        lang: track.lang ?? null,
        selected: hls.audioTrack === index,
        external: false,
      }));
      update({ audioTracks: tracks });
    };

    const startPlayback = () => {
      if (disposed) return;
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      if (start > 0 && duration > 0 && start < duration - 3) {
        video.currentTime = start;
      }
      update({
        duration,
        ready: true,
        buffering: !pausedBeforeStreamSwitch.current,
        paused: pausedBeforeStreamSwitch.current ? true : video.paused,
        speed: video.playbackRate,
        videoWidth: video.videoWidth || 0,
        videoHeight: video.videoHeight || 0,
      });
      if (pausedBeforeStreamSwitch.current) {
        // Same-episode voice/quality switch while paused: stay paused.
        pausedBeforeStreamSwitch.current = false;
      } else {
        void video.play().catch(() => update({ paused: true, buffering: false }));
      }
    };

    const onLoaded = () => {
      startPlayback();
      syncSubs();
      syncHlsAudio();
    };
    const onTime = () => {
      let bufferedEnd = video.currentTime;
      try {
        if (video.buffered.length > 0) {
          bufferedEnd = video.buffered.end(video.buffered.length - 1);
        }
      } catch {
        /* buffered ranges can shift while seeking */
      }
      update({
        time: video.currentTime,
        duration: Number.isFinite(video.duration)
          ? video.duration
          : controlRef.current.duration,
        buffered: bufferedEnd,
      });
    };
    const onPlay = () => {
      update({ paused: false });
      setEnded(false);
    };
    const onPause = () => update({ paused: true });
    const onWaiting = () => update({ buffering: true });
    const onPlaying = () => {
      update({ buffering: false, ready: true });
      syncHlsAudio();
    };
    const onVolume = () =>
      update({
        volume: Math.round(video.volume * 100),
        muted: video.muted,
      });
    const onRate = () => update({ speed: video.playbackRate });
    const onEnded = () => {
      update({
        time: Number.isFinite(video.duration) ? video.duration : controlRef.current.time,
        paused: true,
      });
      setEnded(true);
      void persistProgress(true);
    };
    const onError = () => {
      if (disposed) return;
      const code = video.error?.code;
      setWebError(
        code === 4
          ? "Веб-плеер не поддерживает этот контейнер/кодек. Установите libmpv-2.dll для MKV, HEVC и 4K HDR."
          : "Поток не открылся. Проверьте ссылку, DoH/прокси или выберите другой источник.",
      );
      update({ buffering: false });
    };

    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("stalled", onWaiting);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("volumechange", onVolume);
    video.addEventListener("ratechange", onRate);
    video.addEventListener("ended", onEnded);
    video.addEventListener("error", onError);

    if (isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90,
        xhrSetup: (xhr) => {
          for (const header of playback.stream.headers) {
            try {
              xhr.setRequestHeader(header.name, header.value);
            } catch {
              /* forbidden header in the webview */
            }
          }
        },
      });
      hlsRef.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        syncHlsAudio();
        syncSubs();
        if (!pausedBeforeStreamSwitch.current) {
          void video.play().catch(() => undefined);
        }
      });
      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => syncSubs());
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          try {
            hls.recoverMediaError();
            return;
          } catch {
            /* fall through to the error message */
          }
        }
        setWebError(
          data.type === Hls.ErrorTypes.NETWORK_ERROR
            ? "Сеть не отдала HLS-поток. Включите DoH/прокси или смените источник."
            : `HLS: ${data.details ?? data.type}`,
        );
        update({ buffering: false });
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else {
      video.src = url;
      video.load();
    }

    return () => {
      disposed = true;
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onWaiting);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("volumechange", onVolume);
      video.removeEventListener("ratechange", onRate);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onError);
      video.pause();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
    // Stream-keyed (see the native loader): alternates patches must not
    // restart playback.
  }, [engine, playback.stream, update, persistProgress]);

  /* ------------------------------------------------------------ save ticker */
  useEffect(() => {
    const timer = window.setInterval(() => void persistProgress(), 5000);
    return () => window.clearInterval(timer);
  }, [persistProgress]);

  // Closing the app window mid-playback must flush progress first —
  // the unmount cleanup does not run on process exit.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      try {
        const fn = await getCurrentWindow().onCloseRequested(async (event) => {
          event.preventDefault();
          await persistProgress(true);
          bumpProgress();
          void api.appQuit().catch(() => undefined);
        });
        if (disposed) fn();
        else unlisten = fn;
      } catch {
        /* best-effort */
      }
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [persistProgress, bumpProgress]);

  /* ---------------------------------------------------------------- on exit */
  useEffect(() => {
    return () => {
      // PiP geometry / fullscreen are restored ONLY on a real close
      // (playerSessionClosing, set by the close paths). Episode switches
      // REMOUNT this session (overlay key includes season/episode):
      // restoring here unconditionally used to exit fullscreen and
      // leave PiP on every episode change — remounts must leave the
      // window alone; the new instance re-syncs from the OS/store.
      if (playerSessionClosing) {
        playerSessionClosing = false;
        if (useUIStore.getState().pipMode && isTauri()) {
          void restorePipWindow();
        }
        setPipOn(false);
        if (fullscreenRef.current) {
          fullscreenRef.current = false;
          setFullscreen(false);
          if (isTauri()) {
            void api.winSetFullscreen(false).catch(() => undefined);
          } else if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => undefined);
          }
        }
      }
      // The dock is torn down by Rust playerDestroy below (hide surface +
      // hide/destroy dock first, then stop mpv). Deliberately NOT via a
      // dock://closed emit: on episode remount that async event could
      // land after the NEW dock was created and kill it. Ordered IPC to
      // Rust cannot race the next playerInit the same way.
      void persistProgress(true);
      bumpProgress();
      if (isTauri()) {
        void api.playerStop().catch(() => undefined);
        void api.playerDestroy().catch(() => undefined);
      }
      hlsRef.current?.destroy();
      hlsRef.current = null;
      const video = videoRef.current;
      if (video) {
        video.pause();
        video.removeAttribute("src");
      }
    };
  }, [persistProgress, bumpProgress]);

  // Re-sync fullscreen from the OS on (re)mount: episode switches
  // remount this session while the WINDOW stays fullscreen — starting
  // from `false` made the dock button and Esc handling lie until the
  // user toggled blindly. The OS is the source of truth.
  useEffect(() => {
    let active = true;
    const seqAtMount = fullscreenToggleSeq.current;
    if (isTauri()) {
      void getCurrentWindow()
        .isFullscreen()
        .then((value) => {
          // Ignore the sync result if the user already toggled manually
          // since mount (their newer intent wins over the OS snapshot).
          if (active && fullscreenToggleSeq.current === seqAtMount) {
            fullscreenRef.current = value;
            setFullscreen(value);
          }
        })
        .catch(() => undefined);
    } else {
      const value = Boolean(document.fullscreenElement);
      if (value) {
        fullscreenRef.current = true;
        setFullscreen(true);
      }
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onChange = () => {
      // Sync BOTH ways: leaving fullscreen via Esc/browser UI must clear
      // the flag too (previously it latched true forever in web preview).
      const active = Boolean(document.fullscreenElement);
      fullscreenRef.current = active;
      setFullscreen(active);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  /* ---------------------------------------------------------------- actions */
  const toggle = useCallback(() => {
    // Iframe embeds own their controls: our toggle can do nothing, and
    // flashing a play/pause HUD anyway would lie to the user.
    if (playbackRef.current.stream.kind === "iframe") return;
    flashHud(
      controlRef.current.paused ? { kind: "play" } : { kind: "pause" },
    );
    if (engineRef.current === "native") {
      void api
        .playerTogglePause()
        .then((paused) => update({ paused, buffering: false }))
        .catch((error) => toast("mpv не ответил", "error", String(error)));
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => toast("Нажмите ещё раз для запуска", "info"));
    } else {
      video.pause();
    }
  }, [update]);

  const seek = useCallback(
    (value: number, opts?: { flash?: boolean }) => {
      const duration = controlRef.current.duration;
      const target = clamp(value, 0, Math.max(duration, 0));
      // Single flash point for EVERY seek path (buttons, keys, scrub
      // bar, intro skip): the HUD shows the ACTUAL clamped delta, so
      // the user (and tests) can see exactly where a seek lands.
      if (opts?.flash !== false) {
        const delta = Math.round(target - controlRef.current.time);
        if (delta !== 0) flashHud({ kind: "seek", delta });
      }
      setEnded(false);
      setCountdown(null);
      suppressEndedUntil.current = Date.now() + 1600;
      if (engineRef.current === "native") {
        void api.playerSeek(target).catch(() => undefined);
        update({ time: target });
        // Seeking while paused stays paused (YouTube/Netflix behaviour):
        // previously a seek auto-resumed playback unexpectedly.
      } else {
        const video = videoRef.current;
        if (video) video.currentTime = target;
        update({ time: target });
      }
    },
    [update, flashHud],
  );

  const skip = useCallback(
    (delta: number) => {
      // Flash lives in seek() now (actual clamped delta).
      seek(controlRef.current.time + delta);
    },
    [seek],
  );

  /** Skip to the end of the detected intro/outro (AniSkip data or MKV
      chapters) — never guesses, so it cannot eat real plot footage. */
  const skipIntro = useCallback(() => {
    const timeNow = controlRef.current.time;
    const interval = skipIntervalsRef.current.find(
      (item) => timeNow >= item.start - 2 && timeNow <= item.end,
    );
    if (interval) {
      const target = interval.end + 0.5;
      seek(target);
    }
  }, [seek]);
  skipIntroRef.current = skipIntro;

  const setVolume = useCallback(
    (value: number, flash = false) => {
      const max = engineRef.current === "native" ? 130 : 100;
      const next = clamp(value, 0, max);
      if (engineRef.current === "native") {
        void api.playerVolume(next).catch(() => undefined);
      } else {
        const video = videoRef.current;
        if (video) {
          video.muted = false;
          video.volume = next / 100;
        }
      }
      update({ volume: next, muted: false });
      // Keyboard/dock-key volume changes flash the center HUD; dragging
      // the slider itself does not (the slider is the feedback).
      if (flash) {
        flashHud({
          kind: "volume",
          level: next,
          muted: next === 0,
        });
      }
    },
    [update, flashHud],
  );

  const toggleMute = useCallback(() => {
    const next = !controlRef.current.muted;
    if (engineRef.current === "native") {
      void api.playerMute(next).catch(() => undefined);
    } else {
      const video = videoRef.current;
      if (video) video.muted = next;
    }
    flashHud({
      kind: "volume",
      level: next ? 0 : controlRef.current.volume,
      muted: next,
    });
    update({ muted: next });
  }, [update, flashHud]);

  const setSpeed = useCallback(
    (value: number) => {
      flashHud({ kind: "speed", speed: value });
      update({ speed: value });
      if (engineRef.current === "native") {
        void api.playerSpeed(value).catch(() => undefined);
      } else {
        const video = videoRef.current;
        if (video) video.playbackRate = value;
      }
    },
    [update, flashHud],
  );

  const selectAudio = useCallback(
    (raw: string) => {
      const id = Number(raw);
      if (!Number.isFinite(id)) return;
      if (engineRef.current === "native") {
        void api
          .playerTrack("audio", id)
          .catch((error) => toast("Не удалось переключить аудио", "error", String(error)));
      } else {
        const hls = hlsRef.current;
        if (hls && id > 0) hls.audioTrack = id - 1;
        else toast("Аудиодорожки доступны в libmpv", "info");
      }
      update({ audioId: id > 0 ? id : null });
    },
    [update],
  );

  const selectSub = useCallback(
    (raw: string) => {
      const id = Number(raw);
      if (!Number.isFinite(id)) return;
      if (engineRef.current === "native") {
        void api
          .playerTrack("sub", id)
          .catch((error) => toast("Не удалось переключить субтитры", "error", String(error)));
      } else {
        const video = videoRef.current;
        if (video) {
          Array.from(video.textTracks).forEach((track, index) => {
            track.mode = id > 0 && index === id - 1 ? "showing" : "disabled";
          });
        }
      }
      update({ subId: id > 0 ? id : null });
    },
    [update],
  );

  const switchQuality = useCallback(
    (url: string) => {
      const next = playback.streams?.find((stream) => stream.url === url);
      if (!next || next.url === playback.stream.url) return;
      // Remember the manually chosen quality for future sessions.
      if (next.quality && next.quality !== "Auto") {
        void settings.update("default_quality", next.quality).catch(() => undefined);
      }
      pausedBeforeStreamSwitch.current = controlRef.current.paused;
      update({ buffering: true });
      usePlayerStore.getState().replace({
        ...playback,
        stream: next,
        startedAt: controlRef.current.time,
      });
    },
    [playback, update],
  );

  const voiceOptions = useMemo(() => {
    const all = [playback.stream, ...(playback.alternates || [])];
    const seen = new Set<string>();
    return all
      .filter((stream) => {
        if (seen.has(stream.url)) return false;
        seen.add(stream.url);
        return true;
      })
      .map((stream) => ({
        value: stream.url,
        label: stream.voice || stream.provider,
        hint: stream.quality || undefined,
      }));
  }, [playback]);

  const switchVoice = useCallback(
    (url: string) => {
      const all = [playback.stream, ...(playback.alternates || [])];
      const next = all.find((stream) => stream.url === url);
      if (!next || next.url === playback.stream.url) return;
      // Keep the merged quality pool when the target stream is part of
      // it (cross-source enrichment) — quality switching must survive
      // dub switching; only synthesize a list for truly new streams.
      const known = playback.streams?.some((stream) => stream.url === next.url);
      pausedBeforeStreamSwitch.current = controlRef.current.paused;
      usePlayerStore.getState().replace({
        ...playback,
        stream: next,
        streams: known ? playback.streams : [next, ...(playback.streams ?? [])],
        startedAt: controlRef.current.time,
      });
      // Remember the chosen dub across next/prev/jump (the builders
      // captured the originally-selected translation in closures).
      usePlayerStore.getState().setVoicePreference({
        providerId: next.provider,
        voice: next.voice ?? "",
      });
    },
    [playback],
  );

  /* Instant fallback: if the current stream fails to open (web error or
     a long buffering stall), silently switch to the next candidate with
     the same positioning — alternates (other dubs) first, then other
     qualities of the same source. */
  const tryStreamFallback = useCallback(() => {
    const active = playbackRef.current;
    const key = `${active.media.id}:${active.season ?? 0}:${active.episode ?? 0}:${active.stream.url}`;
    if (fallbackTriedKey === key) return;
    const pool = [
      ...(active.alternates ?? []),
      ...(active.streams ?? []),
    ].filter((stream) => stream.url !== active.stream.url);
    const lastGood = pool.find((stream) => stream.url === lastWorkingStreamUrl);
    const candidates = lastGood
      ? [lastGood, ...pool.filter((stream) => stream.url !== lastGood.url)]
      : pool;
    const nextStream = candidates[0];
    if (!nextStream) return;
    fallbackTriedKey = key;
    pausedBeforeStreamSwitch.current = controlRef.current.paused;
    toast("Переключился на резервный источник", "info");
    usePlayerStore.getState().replace({
      ...active,
      stream: nextStream,
      startedAt: controlRef.current.time,
    });
  }, []);

  useEffect(() => {
    if (webError) tryStreamFallback();
  }, [webError, tryStreamFallback]);

  useEffect(() => {
    if (control.ready && control.duration > 0) {
      lastWorkingStreamUrl = playback.stream.url;
    }
  }, [control.ready, control.duration, playback.stream.url]);

  /* Stall watchdog: a dead stream URL (e.g. built by a wrong-translation
     fetch after an episode switch) buffers forever at 0:00 — the
     spinner spins and nothing ever plays or errors. If buffering
     persists past 15s while not paused, fall back to the next
     candidate stream (once per stream, guarded inside the fallback). */
  const bufferingSinceRef = useRef(0);
  useEffect(() => {
    if (control.buffering && !control.paused) {
      if (!bufferingSinceRef.current) {
        bufferingSinceRef.current = performance.now();
      }
    } else {
      bufferingSinceRef.current = 0;
    }
  }, [control.buffering, control.paused]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (
        bufferingSinceRef.current &&
        performance.now() - bufferingSinceRef.current > 15000
      ) {
        bufferingSinceRef.current = 0;
        tryStreamFallback();
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [tryStreamFallback]);

  // A stream that never becomes ready (dead token, 403, hangs in mpv
  // with buffering=false) must still fall back: arm on !ready alone,
  // re-armed per stream URL so each candidate gets its own window.
  useEffect(() => {
    if (control.ready || engine === "probing") return;
    const timer = window.setTimeout(() => tryStreamFallback(), 8000);
    return () => window.clearTimeout(timer);
  }, [control.ready, engine, playback.stream.url, tryStreamFallback]);

  /* Prefetch the next episode early so autoplay / manual advance is
     instant instead of a fresh source search. The result is keyed to the
     episode it was fetched FOR: a manual jump while the request was in
     flight used to leave a different episode's playback in the buffer,
     and the next auto-advance consumed it — skipping a whole episode.
     The in-flight promise is kept too: pressing Next while the prefetch
     was still running used to fire a SECOND identical search instead of
     waiting for the one already underway. */
  const prefetchRef = useRef<{
    key: string;
    started: boolean;
    result: Playback | null;
    promise: Promise<Playback | null> | null;
    failedAt: number;
  }>({ key: "", started: false, result: null, promise: null, failedAt: 0 });

  const prefetchKey = `${playback.media.id}:${playback.season ?? 0}:${playback.episode ?? 0}`;

  useEffect(() => {
    if (!playback.next || control.duration <= 0) return;
    // Start early (as soon as playback is stable) instead of only in the
    // final 3 minutes: episode→episode used to wait for a full provider
    // search at the very end, which read as "the player froze". The
    // prefetch is keyed to this episode, so a jump discards it.
    if (control.time < 30 && control.time < control.duration - 240) return;
    const state = prefetchRef.current;
    if (state.key === prefetchKey && state.started) {
      // Don't retry a failed lookup on every 450ms poll: a provider
      // outage used to re-run the whole search dozens of times.
      if (state.result || state.promise) return;
      if (Date.now() - state.failedAt < 60_000) return;
    }
    const nextFn = playback.next;
    const promise = nextFn();
    prefetchRef.current = {
      key: prefetchKey,
      started: true,
      result: null,
      promise,
      failedAt: 0,
    };
    void promise
      .then((prefetched) => {
        // The user may have jumped/advanced elsewhere meanwhile.
        if (prefetchRef.current.key !== prefetchKey) return;
        prefetchRef.current.result = prefetched;
        prefetchRef.current.promise = null;
        if (!prefetched) prefetchRef.current.failedAt = Date.now();
      })
      .catch(() => {
        if (prefetchRef.current.key !== prefetchKey) return;
        prefetchRef.current.promise = null;
        prefetchRef.current.failedAt = Date.now();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [control.time, control.duration, playback]);

  const advance = useCallback(async () => {
    // In-flight guard: N-key / dock-next spam must not run parallel
    // transitions whose replace() calls race each other.
    if (advancingRef.current) return;
    advancingRef.current = true;
    const current = playbackRef.current;
    const currentKey = `${current.media.id}:${current.season ?? 0}:${current.episode ?? 0}`;
    const inFlight = prefetchRef.current;
    const sameEpisode = inFlight.key === currentKey;
    // Only consume a prefetch that belongs to THIS episode.
    let prefetched = sameEpisode ? inFlight.result : null;
    let prefetchSaysNo = false;
    if (!prefetched && sameEpisode && inFlight.promise) {
      // The prefetch is literally already running — wait for it instead
      // of starting an identical search and paying for it twice.
      setAdvancing(true);
      try {
        prefetched = await inFlight.promise;
        prefetchSaysNo = !prefetched;
      } catch {
        prefetched = null;
      }
      if (disposedRef.current) {
        advancingRef.current = false;
        setAdvancing(false);
        return;
      }
    }
    if (prefetched) {
      prefetchRef.current = {
        key: "",
        started: false,
        result: null,
        promise: null,
        failedAt: 0,
      };
      advancingRef.current = false;
      setAdvancing(false);
      usePlayerStore.getState().replace(prefetched);
      return;
    }
    if (prefetchSaysNo) {
      // Authoritative "no next episode" from the prefetch — retrying
      // would just replay the same failed lookup.
      advancingRef.current = false;
      setAdvancing(false);
      if (!disposedRef.current) {
        toast("Следующая серия не найдена", "info");
        setCountdown(null);
      }
      return;
    }
    if (!playback.next) {
      advancingRef.current = false;
      setAdvancing(false);
      return;
    }
    setAdvancing(true);
    try {
      const next = await playback.next();
      if (!next) {
        if (!disposedRef.current) {
          toast("Следующая серия не найдена", "info");
          setCountdown(null);
        }
        return;
      }
      // User closed the player while loading: do NOT reopen it.
      if (!disposedRef.current) usePlayerStore.getState().replace(next);
    } catch (error) {
      if (!disposedRef.current) {
        toast("Не удалось включить следующую серию", "error", String(error));
        setCountdown(null);
      }
    } finally {
      advancingRef.current = false;
      setAdvancing(false);
    }
  }, [playback]);

  const jumpToEpisode = useCallback(
    async (season: number, episode: number) => {
      const target = playbackRef.current;
      if (!target.jumpTo) {
        toast(
          "Выбор серии недоступен",
          "info",
          "Для этого источника нельзя открыть другую серию из плеера",
        );
        return;
      }
      if (season === target.season && episode === target.episode) return;
      if (jumpingRef.current) return;
      jumpingRef.current = true;
      setJumpLoading(true);
      await persistProgress(true);
      try {
        const next = await target.jumpTo(season, episode);
        if (!next) {
          if (!disposedRef.current) {
            toast(
              "Не удалось открыть серию",
              "error",
              "Эта серия недоступна у этого источника",
            );
          }
          return;
        }
        if (!disposedRef.current) usePlayerStore.getState().replace(next);
      } catch (error) {
        if (!disposedRef.current) {
          toast("Не удалось открыть серию", "error", String(error));
        }
      } finally {
        jumpingRef.current = false;
        setJumpLoading(false);
      }
    },
    [persistProgress],
  );

  const goPrev = useCallback(async () => {
    const prevFn = playbackRef.current.prev;
    if (!prevFn || advancingRef.current) return;
    advancingRef.current = true;
    setAdvancing(true);
    await persistProgress(true);
    try {
      const prev = await prevFn();
      if (!prev) {
        if (!disposedRef.current) {
          toast("Предыдущая серия не найдена", "info");
        }
        return;
      }
      if (!disposedRef.current) usePlayerStore.getState().replace(prev);
    } catch (error) {
      if (!disposedRef.current) {
        toast("Не удалось включить предыдущую серию", "error", String(error));
      }
    } finally {
      advancingRef.current = false;
      setAdvancing(false);
    }
  }, [persistProgress]);

  const repeat = useCallback(() => {
    setEnded(false);
    setCountdown(null);
    suppressEndedUntil.current = Date.now() + 2200;
    if (engineRef.current === "native") {
      void api.playerPause(false).catch(() => undefined);
      void api.playerSeek(0).catch(() => undefined);
      update({ time: 0, paused: false });
    } else {
      const video = videoRef.current;
      if (video) {
        video.currentTime = 0;
        void video.play().catch(() => undefined);
      }
      update({ time: 0, paused: false });
    }
  }, [update]);

  const applyUpscale = useCallback(
    (mode: string) => {
      setUpscaleMode(mode);
      void settings.update("upscale_mode", mode).catch(() => undefined);
      if (engineRef.current !== "native") {
        toast("Upscale доступен только в libmpv", "info");
        return;
      }
      api
        .playerUpscale(mode)
        .then((message) => toast(message, "success"))
        .catch((error) => toast("Не удалось применить масштаб", "error", String(error)));
    },
    [],
  );

  const toggleNight = useCallback(() => {
    // Ref-based (like togglePip): the dock listener captures this
    // callback once, so reading `nightOn` state went stale — every
    // click computed next=true and the mode could never be turned off.
    if (engineRef.current !== "native") {
      toast("Ночной режим доступен только в libmpv", "info");
      return;
    }
    const next = !nightOnRef.current;
    nightOnRef.current = next;
    lastNightOn = next;
    setNightOn(next);
    api.playerNight(next).catch((error) => {
      nightOnRef.current = false;
      lastNightOn = false;
      setNightOn(false);
      toast("Ночной режим не применился", "error", String(error));
    });
  }, []);

  /* ---------------------------------------- skip segments (multi-source) */
  // One resolver for every skip timing source: AniSkip (anime, submitted
  // reference cut), IntroDB (community database of intro/recap/outro
  // timestamps by IMDb id — works for live-action series too) and
  // embedded MKV chapters. Each candidate is verified against THIS
  // stream's actual duration; mismatched cuts are discarded instead of
  // placing a skip button at wrong timestamps.
  useEffect(() => {
    if (!playback.episode || control.duration <= 0) return;
    if (engine === "probing") return;
    const key = `${playback.media.id}:${playback.season ?? 0}:${playback.episode}`;
    // Refetch when the settled duration differs materially from the
    // duration the last fetch used (early estimates in mpv/HLS can be off).
    const fetchedFor = Math.round(control.duration);
    if (
      skipFetchedKey.current === key &&
      Math.abs(skipFetchedDur.current - fetchedFor) < 5
    ) {
      return;
    }
    skipFetchedKey.current = key;
    skipFetchedDur.current = fetchedFor;
    const seq = ++skipFetchSeq.current;
    // New episode: drop the previous episode's timings immediately so a
    // stale skip button can never show for footage it does not describe.
    setSkipCandidates([]);
    setChapterCandidates([]);
    setSkipIntervals([]);
    chaptersKeyRef.current = null;
    let retryTimer: number | undefined;
    const finish = (candidates: SkipCandidate[]) => {
      if (seq !== skipFetchSeq.current) return;
      setSkipCandidates(candidates);
      // Empty result: AniList/AniSkip/IntroDB misses are often transient
      // (or the first duration estimate was off) — retry once after a
      // pause instead of never showing the skip button for this episode.
      if (candidates.length === 0 && skipRetryKey.current !== key) {
        skipRetryKey.current = key;
        skipFetchedKey.current = null;
        retryTimer = window.setTimeout(() => {
          setSkipNonce((value) => value + 1);
        }, 5000);
      }
    };
    const season = playback.season ?? 1;
    const imdbId = playback.media.imdbId ?? "";
    const aniSkip = api
      .skipTimes({
        title: playback.media.title,
        originalTitle: playback.media.originalTitle,
        episode: playback.episode,
        season,
        duration: control.duration,
      })
      .then((list) =>
        list.flatMap((item): SkipCandidate[] => {
          const kind = skipKind(item.kind);
          if (!kind) return [];
          return [
            {
              kind,
              start: item.start,
              end: item.end,
              source: "aniskip",
              confidence: 0.92,
              refDuration: item.episodeLength ?? undefined,
            },
          ];
        }),
      )
      .catch(() => [] as SkipCandidate[]);
    // Playback started from Continue Watching / Library carries no
    // imdbId (the DB schema has no such column), so IntroDB silently
    // never applied to resumed episodes. Resolve it from TMDB details
    // (external_ids) on demand instead of requiring Details-page entry.
    const introDb: Promise<SkipCandidate[]> = (async (): Promise<
      SkipCandidate[]
    > => {
      let resolvedImdb = imdbId;
      if (!resolvedImdb && playback.media.id) {
        try {
          const det = await api.details(
            playback.media.mediaType,
            playback.media.id,
          );
          resolvedImdb = det.imdbId ?? "";
        } catch {
          resolvedImdb = "";
        }
      }
      if (!resolvedImdb) return [];
      const isMovie =
        playback.media.mediaType === "movie" || !playback.episode;
      const list = await api
        .skipIntroDb(
          isMovie
            ? { imdbId: resolvedImdb, isMovie: true }
            : {
                imdbId: resolvedImdb,
                season,
                episode: playback.episode,
              },
        )
        .catch(() => [] as SkipInterval[]);
      return list.flatMap((item): SkipCandidate[] => {
        const kind = skipKind(item.kind);
        if (!kind) return [];
        return [
          {
            kind,
            start: item.start,
            end: item.end,
            source: "introdb",
            confidence: 0.86,
          },
        ];
      });
    })();
    // Timings embedded in the stream itself (AniLibria episode metadata)
    // describe this exact cut — highest-trust candidates alongside AniSkip.
    const providerTimings: SkipCandidate[] = [];
    const ps = playback.stream;
    if (
      ps.introStart != null &&
      ps.introEnd != null &&
      ps.introEnd > ps.introStart
    ) {
      providerTimings.push({
        kind: "op",
        start: ps.introStart,
        end: ps.introEnd,
        source: "provider",
        confidence: 0.92,
      });
    }
    if (
      ps.outroStart != null &&
      ps.outroEnd != null &&
      ps.outroEnd > ps.outroStart
    ) {
      providerTimings.push({
        kind: "ed",
        start: ps.outroStart,
        end: ps.outroEnd,
        source: "provider",
        confidence: 0.92,
      });
    }
    void Promise.all([aniSkip, introDb]).then(([fromAniSkip, fromIntroDb]) =>
      finish([...fromAniSkip, ...fromIntroDb, ...providerTimings]),
    );
    return () => {
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [playback, engine, control.duration, skipNonce]);

  // Resolve every candidate set against the actual duration. Chapter
  // candidates arrive asynchronously from the state poll, so this is a
  // separate effect rather than being folded into the fetch above.
  useEffect(() => {
    if (control.duration <= 0) return;
    const resolved = resolveSkipIntervals(
      [...skipCandidates, ...chapterCandidates],
      control.duration,
    );
    setSkipIntervals((previous) =>
      intervalsEqual(previous, resolved) ? previous : resolved,
    );
  }, [skipCandidates, chapterCandidates, control.duration]);

  const toggleFullscreen = useCallback(async () => {
    fullscreenToggleSeq.current += 1;
    if (isTauri()) {
      const next = !fullscreenRef.current;
      fullscreenRef.current = next;
      setFullscreen(next);
      try {
        await api.winSetFullscreen(next);
        window.setTimeout(() => pushBoundsRef.current?.(), 200);
        window.setTimeout(() => pushBoundsRef.current?.(), 600);
        window.setTimeout(() => pushBoundsRef.current?.(), 1200);
        window.setTimeout(() => pushBoundsRef.current?.(), 1800);
      } catch (error) {
        toast("Не удалось переключить полный экран", "error", String(error));
      }
      return;
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        fullscreenRef.current = false;
        setFullscreen(false);
      } else {
        await document.documentElement.requestFullscreen();
        fullscreenRef.current = true;
        setFullscreen(true);
      }
    } catch {
      /* fullscreen may be blocked in the browser preview */
    }
  }, []);

  /* Picture-in-picture: shrink the app window itself into a corner mini
     player (always on top, chrome hidden) — the mpv surface and web
     video follow the host bounds automatically. */
  const togglePip = useCallback(async () => {
    if (!isTauri()) {
      toast("Мини-плеер доступен в приложении", "info");
      return;
    }
    // Ref-based toggle (NOT the pipOn state): the native dock captures
    // this callback in a long-lived listener, so a state closure went
    // stale — clicking "expand" in PiP re-entered PiP (overwriting the
    // restore geometry with the mini geometry) and the user was trapped
    // in the mini window. Flip the ref synchronously at entry so rapid
    // clicks cannot race the async resize either.
    const entering = !pipOnRef.current;
    pipOnRef.current = !entering;
    const win = getCurrentWindow();
    try {
      if (entering) {
        if (fullscreenRef.current) {
          await toggleFullscreen();
          // Windows keeps reporting the fullscreen bounds for a few
          // frames after leaving fullscreen. Measuring immediately
          // captured the screen-sized geometry as the "restore" target
          // (and derived the mini aspect from it), so wait for the
          // window manager to settle first.
          await new Promise((resolve) => window.setTimeout(resolve, 180));
        }
        const [size, pos, maximized] = await Promise.all([
          win.outerSize(),
          win.outerPosition(),
          win.isMaximized(),
        ]);
        pipRestore = {
          size: { width: size.width, height: size.height },
          pos: { x: pos.x, y: pos.y },
          maximized,
        };
        if (maximized) await win.unmaximize();
        await win.setMinSize(new LogicalSize(320, 180));
        // PiP size follows the VIDEO aspect, not a fixed rectangle: a
        // 2.39:1 film gets a wide short window, 4:3 gets a taller one.
        // Fallback 16:9 while the stream has not reported its size yet;
        // the aspect-lock effect below re-snaps once it does.
        const aspect = videoAspectRef.current || 16 / 9;
        const pipW = 560;
        const pipH = Math.round(clamp(pipW / aspect, 200, 560));
        await win.setSize(new LogicalSize(pipW, pipH));
        const scale = await win.scaleFactor().catch(() => 1);
        const physW = Math.round(pipW * scale);
        const physH = Math.round(pipH * scale);
        // Reopen PiP where the user parked it last time (mainstream
        // players remember the mini position across sessions). The saved
        // point is physical; validate it against the CURRENT monitor
        // layout so unplugging a display cannot strand the window
        // off-screen.
        let placed = false;
        if (lastPipPos) {
          const monitors = await availableMonitors().catch(() => []);
          placed = monitors.some(
            (monitor) =>
              lastPipPos!.x >= monitor.position.x &&
              lastPipPos!.x + physW <= monitor.position.x + monitor.size.width &&
              lastPipPos!.y >= monitor.position.y &&
              lastPipPos!.y + physH <= monitor.position.y + monitor.size.height,
          );
          if (placed) {
            await win
              .setPosition(new PhysicalPosition(lastPipPos.x, lastPipPos.y))
              .catch(() => {
                placed = false;
              });
          }
        }
        if (!placed) {
          const monitor = await currentMonitor().catch(() => null);
          if (monitor) {
            await win.setPosition(
              new PhysicalPosition(
                monitor.position.x + monitor.size.width - physW - 18,
                monitor.position.y + monitor.size.height - physH - 18,
              ),
            );
          }
        }
        await win.setAlwaysOnTop(true);
        setPipOn(true);
        useUIStore.getState().setPipMode(true);
      } else {
        // Position first: restore is about to move/resize the window
        // back, so the mini-placement must be read while it is still
        // parked in the corner.
        await rememberPipPos();
        // State first (like close()): flips pipOn off so the PiP
        // aspect-lock effect unsubscribes BEFORE restore resizes the
        // window — otherwise its delayed snap can re-shrink the
        // restored window right after expand.
        setPipOn(false);
        await restorePipWindow();
      }
      window.setTimeout(() => pushBoundsRef.current?.(), 200);
      window.setTimeout(() => pushBoundsRef.current?.(), 700);
      window.setTimeout(() => pushBoundsRef.current?.(), 1400);
    } catch (error) {
      // Revert the optimistic ref flip (state never changed on failure).
      pipOnRef.current = !entering;
      toast("Не удалось переключить мини-плеер", "error", String(error));
    }
  }, [toggleFullscreen, rememberPipPos]);

  /* PiP aspect lock: the mini window always matches the video aspect.
     Entering PiP (or a new stream reporting a different coded size)
     snaps the window; manual edge drags are corrected back to the
     aspect within a frame or two instead of free-stretching. */
  useEffect(() => {
    if (!pipOn || !isTauri()) return;
    const aspect =
      control.videoWidth > 0 && control.videoHeight > 0
        ? control.videoWidth / control.videoHeight
        : 0;
    if (!aspect) return;
    let disposed = false;
    let timer: number | null = null;
    const win = getCurrentWindow();
    /** Last size this effect produced. The dimension the user actually
        dragged is the one with the larger delta from it — deriving the
        aspect from width alone made vertical edge drags snap straight
        back (and clamping could leave a distorted window). */
    let last: { w: number; h: number } | null = null;
    const snap = async () => {
      try {
        const size = await win.innerSize();
        if (disposed) return;
        const scale = await win.scaleFactor().catch(() => 1);
        if (disposed) return;
        const logicalW = size.width / scale;
        const logicalH = size.height / scale;
        if (!last) last = { w: logicalW, h: logicalH };
        const dw = Math.abs(logicalW - last.w);
        const dh = Math.abs(logicalH - last.h);
        let wantedW = dw >= dh ? logicalW : logicalH * aspect;
        let wantedH = wantedW / aspect;
        if (wantedH < 180) {
          wantedH = 180;
          wantedW = 180 * aspect;
        } else if (wantedH > 1200) {
          wantedH = 1200;
          wantedW = 1200 * aspect;
        }
        wantedW = Math.round(clamp(wantedW, 320, 2400));
        wantedH = Math.round(wantedW / aspect);
        last = { w: wantedW, h: wantedH };
        if (
          Math.abs(wantedW - logicalW) > 2 ||
          Math.abs(wantedH - logicalH) > 2
        ) {
          await win.setSize(new LogicalSize(wantedW, wantedH));
        }
      } catch {
        /* window may be transitioning */
      }
    };
    void snap();
    let unlisten: (() => void) | undefined;
    void win
      .onResized(() => {
        if (timer) window.clearTimeout(timer);
        timer = window.setTimeout(() => void snap(), 50);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      unlisten?.();
    };
  }, [pipOn, control.videoWidth, control.videoHeight]);

  /* -------------------------------------------------------------- autoplay */
  const canNext = Boolean(playback.next);

  /** Segment currently on screen (from any source). */
  const currentSkip = useMemo(
    () =>
      ended
        ? undefined
        : skipIntervals.find(
            (interval) =>
              control.time >= interval.start - 2 && control.time <= interval.end,
          ),
    [ended, skipIntervals, control.time],
  );

  useEffect(() => {
    if (!ended || !canNext || !playback.season || !playback.episode) {
      setNextMeta(null);
      return;
    }
    const seasons = effectiveSeasons ?? [];
    const neighbour = seasons.length
      ? episodeNeighbour(seasons, playback.season, playback.episode, 1)
      : null;
    if (!neighbour) {
      setNextMeta(null);
      return;
    }
    setNextMeta({ ...neighbour });
    let active = true;
    void api
      .season(playback.media.id, neighbour.season)
      .then((list) => {
        if (!active) return;
        const episode = list.find(
          (item) => item.episodeNumber === neighbour.episode,
        );
        setNextMeta({
          ...neighbour,
          title: episode?.name ?? undefined,
          still: episode?.still ?? undefined,
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [
    ended,
    canNext,
    playback.season,
    playback.episode,
    playback.media.id,
    effectiveSeasons,
  ]);

  // Netflix-style auto-skip: while a clickable intro/recap pill is on
  // screen and playback is running, count down 6 seconds. Pausing freezes
  // the timer (tea break), seeking away cancels it, clicking the pill
  // skips immediately. Endings are never auto-cut — only intro/recap.
  useEffect(() => {
    const key =
      currentSkip && currentSkip.kind !== "ed" && !ended && !menuOpen
        ? `${currentSkip.start}:${currentSkip.end}`
        : "";
    if (!autoSkipEnabled || !key) {
      skipAutoRef.current = { key: "", left: 0, last: 0, fired: false };
      setSkipAutoLeft(null);
      return;
    }
    if (skipAutoRef.current.key !== key) {
      skipAutoRef.current = {
        key,
        left: AUTO_SKIP_SECONDS,
        last: performance.now(),
        fired: false,
      };
      setSkipAutoLeft(AUTO_SKIP_SECONDS);
    }
    const timer = window.setInterval(() => {
      const state = skipAutoRef.current;
      if (state.key !== key || state.fired) return;
      const now = performance.now();
      // Buffering is not "the user is watching": a stalled stream used
      // to burn the whole countdown while the frame was frozen.
      if (!control.paused && !control.buffering) {
        state.left = Math.max(0, state.left - (now - state.last) / 1000);
        setSkipAutoLeft(state.left);
        if (state.left <= 0) {
          state.fired = true;
          skipIntroRef.current();
        }
      }
      state.last = now;
    }, 120);
    return () => window.clearInterval(timer);
  }, [autoSkipEnabled, currentSkip, ended, control.paused, control.buffering, menuOpen]);

  useEffect(() => {
    if (!ended || !canNext || !autoplayNext) {
      setCountdown(null);
      return;
    }
    setCountdown(7);
  }, [ended, canNext, autoplayNext]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      void advance();
      return;
    }
    const timer = window.setTimeout(
      () => setCountdown((value) => (value === null ? null : value - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [countdown, advance]);

  /* -------------------------------------------------------------- keyboard */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // Physical codes keep K/M/F/N/P/S/J/L working in the Russian
      // layout, where event.key would be л/ь/а/т/з/ы/о/д instead.
      // Char-only events (some virtual keyboards/IMEs deliver no
      // `code`) fall back to mapping the produced character — incl.
      // RU letters on the physical K/M/F/N/P/S/J/L positions — back.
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
      // Discrete toggles must not fire on key-repeat (holding Space/K/M/F
      // would strobe play state); arrows/volume intentionally repeat.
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
      // Space after clicking a button/slider must still toggle play:
      // the focused control would otherwise swallow it (button activation
      // on keyup / range input doing nothing). Blur it first so the
      // keyup click cannot land on the control either.
      if (
        code === "Space" &&
        target &&
        (target.tagName === "BUTTON" ||
          (target.tagName === "INPUT" &&
            (target as HTMLInputElement).type === "range"))
      ) {
        event.preventDefault();
        target.blur();
        toggle();
        return;
      }
      // Typing in search/settings/subtitle-URL fields goes to the field,
      // never to the player (Space and arrows included).
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      switch (code) {
        case "Space":
        case "KeyK":
          event.preventDefault();
          toggle();
          break;
        case "ArrowLeft":
        case "KeyJ":
          event.preventDefault();
          skip(-10);
          break;
        case "ArrowRight":
        case "KeyL":
          event.preventDefault();
          skip(10);
          break;
        case "ArrowUp": {
          event.preventDefault();
          const nextVolume = clamp(controlRef.current.volume + 5, 0, 130);
          setVolume(nextVolume, true);
          break;
        }
        case "ArrowDown": {
          event.preventDefault();
          const nextVolume = clamp(controlRef.current.volume - 5, 0, 130);
          setVolume(nextVolume, true);
          break;
        }
        case "KeyM":
          toggleMute();
          break;
        case "KeyF":
        case "F11":
          event.preventDefault();
          void toggleFullscreen();
          break;
        case "KeyN":
          if (canNext) void advance();
          break;
        case "KeyP":
          void goPrev();
          break;
        case "Enter":
        case "NumpadEnter":
          // Confirm/play when focus is not on an interactive control
          // (buttons/inputs keep their native Enter behaviour).
          if (!target?.closest("button, a, select")) {
            event.preventDefault();
            toggle();
          }
          break;
        case "KeyS":
          skipIntro();
          break;
        case "Escape":
          // An open player menu (voice/subtitles/episodes/...) owns Esc
          // and closes itself; the player must not close underneath it.
          // Same for the app update modal when it is on screen.
          if (menuOpenRef.current) return;
          if (useUIStore.getState().updateModalOpen) return;
          if (pipOnRef.current) void togglePip();
          else if (fullscreenRef.current) void toggleFullscreen();
          else close();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, skip, skipIntro, setVolume, toggleMute, toggleFullscreen, togglePip, advance, goPrev, close, canNext]);

  /* YouTube-style surface taps: single = play/pause, double-tap on the
     left/right third = ∓10s seek (streaks accumulate), double-tap center
     = fullscreen. Delayed-single disambiguation prevents the double
     toggle flicker the old click+dblclick pairing caused. */
  const handleSurfaceTap = useTapZones({
    onSingle: toggle,
    onDoubleSide: (side) => skip(side === "left" ? -10 : 10),
    onDoubleCenter: () => void toggleFullscreen(),
  });
  const onVideoTap = (event: React.MouseEvent<HTMLElement>) => {
    handleSurfaceTap(
      tapZoneFromClientX(
        event.clientX,
        event.currentTarget.getBoundingClientRect(),
      ),
    );
  };

  /* ------------------------------------------------------------------- view */
  const qualityOptions = useMemo(() => {
    const list = playback.streams?.length ? playback.streams : [playback.stream];
    const map = new Map<string, string>();
    for (const stream of list) {
      const quality = stream.quality || "Auto";
      if (!map.has(quality)) map.set(quality, stream.url);
    }
    return [...map.entries()]
      .sort((a, b) => (qualityRank[b[0]] ?? 0) - (qualityRank[a[0]] ?? 0))
      .map(([quality, url]) => ({
        value: url,
        label: quality,
        hint: preferredStream(list, quality).hdr ? "HDR" : undefined,
      }));
  }, [playback]);

  const audioOptions = useMemo(
    () =>
      control.audioTracks.map((track) => ({
        value: String(track.id),
        label: track.title,
        hint: track.selected ? "выбрана" : track.lang ?? undefined,
      })),
    [control.audioTracks],
  );

  const subOptions = useMemo(
    () => [
      { value: "0", label: "Выкл" },
      ...control.subTracks.map((track) => ({
        value: String(track.id),
        label: track.title,
        hint: track.selected ? "включены" : track.lang ?? undefined,
      })),
    ],
    [control.subTracks],
  );

  const subtitle = [
    playback.episodeTitle,
    playback.stream.voice,
    playback.stream.quality,
    playback.stream.hdr ? "HDR" : null,
  ]
    .filter(Boolean)
    .join(" • ");

  // Netflix-style skip pill — shared with the native dock. Shows the
  // auto-skip countdown ring when that setting is on; endings are never
  // auto-cut, so their pill has no countdown.
  const skipProgress =
    skipAutoLeft !== null && currentSkip && currentSkip.kind !== "ed"
      ? 1 - skipAutoLeft / AUTO_SKIP_SECONDS
      : 0;
  const skipButton = currentSkip ? (
    <SkipPill
      label={skipPillLabel(currentSkip.kind)}
      seconds={autoSkipEnabled && currentSkip.kind !== "ed" ? skipAutoLeft : null}
      progress={skipProgress}
      onClick={() => skipIntro()}
      className="absolute bottom-[124px] right-5 z-30"
    />
  ) : null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.24 }}
      className={cn(
        "fixed inset-0 z-[200] flex flex-col bg-ink-950",
        !controlsVisible && "cursor-none",
      )}
      onMouseMove={pokeControls}
      onMouseDown={() => {
        lastWindowClickAt.current = Date.now();
        // Click reached our webview (dock hidden, after click-through):
        // wake the dock immediately, OS focus state notwithstanding.
        if (engine === "native") pokeControls();
      }}
      onMouseLeave={() => setControlsHover(false)}
      onClickCapture={(event) => {
        // Never leave keyboard focus on a player control: a focused
        // button/slider would swallow Space (activating itself instead
        // of play/pause). Blur whatever was clicked (click still fires).
        const el = (event.target as HTMLElement).closest(
          "button, input, select, a, [tabindex]",
        );
        // Text inputs (subtitle URL field) keep focus so they stay typable;
        // buttons/range sliders still blur so Space toggles play again.
        const isTextInput =
          el instanceof HTMLInputElement &&
          !["range", "checkbox", "radio"].includes(el.type);
        if (el instanceof HTMLElement && !isTextInput) el.blur();
      }}
    >
      {/* Dim the video while a player menu is open (web engine). */}
      <div
        className={cn(
          "pointer-events-none absolute inset-0 z-[15] bg-ink-950/35 transition-opacity duration-300",
          menuOpen ? "opacity-100" : "opacity-0",
        )}
      />

      {engine !== "native" && (
      <header
        data-tauri-drag-region
        className={cn(
          "absolute inset-x-0 top-0 z-20 flex h-12 items-center gap-2 bg-gradient-to-b from-ink-950/70 via-ink-950/30 to-transparent px-3 transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
          controlsVisible ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-2 opacity-0",
        )}
      >
        <button
          type="button"
          onClick={close}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/[0.07] bg-white/[0.03] text-white/55 transition hover:bg-white/[0.08] hover:text-white"
          title="Закрыть плеер (Esc)"
        >
          <ChevronLeft size={17} />
        </button>

        <div className="min-w-0 flex-1" data-tauri-drag-region>
          <h1 className="truncate text-[13px] font-semibold tracking-[-0.01em] text-white/90">
            {playback.media.title}
          </h1>
          <p className="truncate text-[10px] text-white/38">{subtitle}</p>
        </div>

        {!pipOn && effectiveSeasons?.length ? (
          <EpisodePickerButton
            seasons={effectiveSeasons}
            currentSeason={playback.season}
            currentEpisode={playback.episode}
            pickerSeason={pickerSeason}
            pickerEpisodes={pickerEpisodes}
            pickerLoading={pickerLoading}
            jumpLoading={jumpLoading || advancing}
            episodePercents={episodePercents}
            onPickerSeasonChange={(seasonValue) => void loadPickerSeason(seasonValue)}
            onJumpEpisode={(seasonValue, episodeValue) =>
              void jumpToEpisode(seasonValue, episodeValue)
            }
            onMenuOpenChange={setMenuOpen}
          />
        ) : null}
      </header>
      )}

      <div className="relative min-h-0 flex-1">
        <div ref={hostRef} className="absolute inset-0 overflow-hidden bg-black">
          {engine === "web" && playback.stream.kind === "iframe" && (
            <>
              <iframe
                key={playback.stream.url}
                src={playback.stream.url}
                title={playback.stream.label || playback.media.title}
                className="absolute inset-0 h-full w-full border-0 bg-black"
                allowFullScreen
                allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
              />
              <button
                type="button"
                onClick={close}
                title="Закрыть плеер (Esc)"
                className="absolute right-3 top-3 z-20 grid h-8 w-8 place-items-center rounded-xl border border-white/[0.14] bg-ink-950/70 text-white/70 backdrop-blur transition hover:bg-white/[0.12] hover:text-white"
              >
                <ChevronLeft size={17} />
              </button>
              <div className="pointer-events-none absolute bottom-3 left-3 z-20 rounded-full bg-ink-950/70 px-3 py-1 text-[10px] text-white/60 backdrop-blur">
                Веб-плеер источника • звук и субтитры — внутри
              </div>
            </>
          )}

          {engine === "web" && playback.stream.kind !== "iframe" && (
            <video
              ref={videoRef}
              className="h-full w-full object-contain"
              playsInline
              preload="auto"
              poster={playback.media.backdrop ?? undefined}
              onClick={onVideoTap}
            >
              {playback.stream.subtitles.map((track, index) => (
                <track
                  key={`${track.url}-${index}`}
                  kind="subtitles"
                  src={track.url}
                  label={track.label}
                  srcLang={track.lang || "und"}
                />
              ))}
            </video>
          )}

          {engine === "probing" && (
            <PlayerLoadingSplash
              title={playback.episodeTitle || playback.media.title}
              subtitle={subtitle}
              backdrop={playback.media.backdrop}
            />
          )}

          {engine === "web" && !webError && !ended && !control.ready && (
            <PlayerLoadingSplash
              title={playback.episodeTitle || playback.media.title}
              subtitle={subtitle}
              backdrop={playback.media.backdrop}
            />
          )}

          {/* Web engine buffering: centered ring while the stream stalls
              after it already started (the play-button spinner is easy to
              miss in the corner of the bar). Native uses the dock's veil
              instead — the mpv surface hides this webview. */}
          {engine === "web" &&
            !webError &&
            !ended &&
            control.ready &&
            control.buffering &&
            !control.paused && (
              <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center">
                <span className="grid h-14 w-14 place-items-center rounded-full border border-white/[0.14] bg-black/55 text-white/80 shadow-[0_18px_50px_-18px_rgba(0,0,0,0.9)] backdrop-blur-xl">
                  <Loader2 size={22} className="animate-spin" />
                </span>
              </div>
            )}

          {/* No center buffering pill (by design): the play button in
              the controls shows the spinner while buffering. */}

          {engine === "web" &&
            !webError &&
            !ended &&
            control.paused &&
            control.ready && (
              <button
                type="button"
                onClick={onVideoTap}
                className="absolute inset-0 grid place-items-center bg-ink-950/15"
                title="Воспроизвести"
              >
                {/* Persistent paused disc — hidden while any transient HUD
                    is on screen. Rendering both centered at once was the
                    overlapping Pause+Play glyph from the bug report. */}
                <AnimatePresence>
                  {!hud && (
                    <motion.span
                      key="paused-disc"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.85 }}
                      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                      className="grid h-16 w-16 place-items-center rounded-full border border-white/25 bg-white/12 text-white shadow-[0_20px_60px_-16px_rgba(0,0,0,.9)] backdrop-blur-xl"
                    >
                      <Play size={24} className="ml-1 fill-current" />
                    </motion.span>
                  )}
                </AnimatePresence>
              </button>
            )}

          {engine === "web" && webError && (
            <div className="absolute inset-0 grid place-items-center bg-ink-950/85 p-6 backdrop-blur-sm">
              <div className="glass-strong max-w-md rounded-3xl p-6 text-center">
                <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl border border-amber-300/20 bg-amber-300/10 text-amber-200">
                  <AlertTriangle size={20} />
                </div>
                <p className="mt-3 text-[14px] font-semibold text-white/90">
                  Поток не открылся
                </p>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-white/45">
                  {webError}
                </p>
                <div className="mt-4 flex justify-center gap-2">
                  <Button size="sm" variant="soft" onClick={close}>
                    Закрыть
                  </Button>
                  {isTauri() && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        api.openExternal(
                          "https://github.com/shinchiro/mpv-winbuild-cmake/releases",
                        )
                      }
                    >
                      Установить libmpv
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}

          {engine === "web" && ended && !webError && (
            <>
              <div className="pointer-events-none absolute inset-0 z-20 bg-gradient-to-t from-ink-950/90 via-ink-950/30 to-transparent" />
              <div className="absolute bottom-5 right-5 z-40">
                <UpNextCard
                  showTitle={playback.media.title}
                  episodeLabel={
                    nextMeta
                      ? `S${String(nextMeta.season).padStart(2, "0")} E${String(nextMeta.episode).padStart(2, "0")}`
                      : playback.season && playback.episode
                        ? `S${String(playback.season).padStart(2, "0")} E${String(playback.episode).padStart(2, "0")}`
                        : undefined
                  }
                  next={nextMeta}
                  cover={nextMeta?.still ?? playback.media.backdrop}
                  countdown={countdown}
                  advancing={advancing}
                  canNext={canNext}
                  compact={pipOn}
                  onNext={() => void advance()}
                  onRepeat={repeat}
                  onClose={pipOn ? closePlayerFully : close}
                />
              </div>
            </>
          )}
        </div>

        {engine !== "native" && !ended && (
        <>
          <AnimatePresence>{skipButton}</AnimatePresence>
          <PlayerHud hud={hud} />
        <div
          ref={dockRef}
          className={cn(
            "absolute inset-x-0 bottom-0 z-30 transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
            controlsVisible
              ? "translate-y-0 opacity-100"
              : "pointer-events-none translate-y-3 opacity-0",
          )}
        >
          <PlayerControls
        time={control.time}
        duration={control.duration}
        buffered={control.buffered}
        paused={control.paused}
        buffering={control.buffering}
        ready={control.ready}
        volume={control.volume}
        muted={control.muted}
        speed={control.speed}
        maxVolume={100}
        engine="web"
        qualityOptions={qualityOptions}
        qualityValue={playback.stream.url}
        audioOptions={audioOptions}
        audioValue={control.audioId !== null ? String(control.audioId) : "0"}
        subOptions={subOptions}
        subValue={control.subId !== null ? String(control.subId) : "0"}
        canNext={canNext}
        canPrev={Boolean(playback.prev)}
        onPrev={() => void goPrev()}
        fullscreen={fullscreen}
        upscaleValue={upscaleMode}
        nightOn={nightOn}
        onUpscale={applyUpscale}
        onNight={toggleNight}
        voiceOptions={voiceOptions}
        voiceValue={playback.stream.url}
        onVoice={switchVoice}
        onToggle={toggle}
        onSeek={seek}
        onSkip={skip}
        onVolume={setVolume}
        onMute={toggleMute}
        onSpeed={setSpeed}
        onAudio={selectAudio}
        onSub={selectSub}
        onQuality={switchQuality}
        onNext={() => void advance()}
        onFullscreen={() => void toggleFullscreen()}
        onMenuOpenChange={setMenuOpen}
        compact={pipOn}
        pipOn={pipOn}
        onPip={() => void togglePip()}
        onClose={pipOn ? closePlayerFully : undefined}
        onSubLoadFile={() => void loadSubFile()}
        onSubLoadUrl={(url) => void loadSubUrl(url)}
        subStyle={subStyle}
        onSubStyle={patchSubStyle}
        autoSkipIntro={autoSkipEnabled}
        autoplayNext={autoplayNext}
        onAutoSkipChange={(value) =>
          void settings.update("auto_skip_intro", value ? "true" : "false")
        }
        onAutoplayChange={(value) =>
          void settings.update("autoplay_next", value ? "true" : "false")
        }
          />
        </div>
        </>
        )}
      </div>
    </motion.div>
  );
}
