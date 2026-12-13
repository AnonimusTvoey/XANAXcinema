import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import Hls from "hls.js";
import {
  AlertTriangle,
  ChevronLeft,
  Play,
  SkipForward,
} from "lucide-react";
import type { Episode, Playback, PlayerTrack, SkipInterval } from "../../lib/types";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { api, isTauri } from "../../lib/api";
import { useSettings } from "../../store/settings";
import { usePlayerStore } from "../../store/player";
import { useLibraryStore } from "../../store/library";
import { toast } from "../../store/toast";
import { clamp, cn, formatTime, percent, qualityRank } from "../../lib/utils";
import {
  EndedBanner,
  EpisodePickerButton,
  PlayerControls,
  preferredStream,
} from "./PlayerControls";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";

type Engine = "probing" | "native" | "web";

interface ControlState {
  time: number;
  duration: number;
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
  const bumpProgress = useLibraryStore((state) => state.bumpProgress);
  const initialVolume = clamp(
    Number(settings.get("player_volume", "100")) || 100,
    0,
    130,
  );

  const [control, setControl] = useState<ControlState>({
    time: playback.startedAt && playback.startedAt > 0 ? playback.startedAt : 0,
    duration: 0,
    paused: true,
    buffering: true,
    volume: initialVolume,
    muted: false,
    speed: 1,
    audioTracks: [],
    subTracks: [],
    audioId: null,
    subId: null,
    hwdec: null,
    ready: false,
  });
  const controlRef = useRef(control);
  const update = useCallback((patch: Partial<ControlState>) => {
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
  const [upscaleMode, setUpscaleMode] = useState("off");
  const [nightOn, setNightOn] = useState(false);
  const [skipIntervals, setSkipIntervals] = useState<SkipInterval[]>([]);
  const skipFetchedKey = useRef<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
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
  const controlsVisibleRef = useRef(true);
  const dockRef = useRef<HTMLDivElement>(null);
  const hoverRef = useRef(true);
  const skipIntervalsRef = useRef<SkipInterval[]>([]);

  const controlsVisible = controlsHover || control.paused || menuOpen || ended;
  skipIntervalsRef.current = skipIntervals;

  const pokeControls = useCallback(() => {
    const wasHover = hoverRef.current;
    hoverRef.current = true;
    setControlsHover(true);
    if (!wasHover) {
      void emitTo("player-overlay", "dock://poke", {}).catch(() => undefined);
    }
    if (controlsIdleTimer.current) window.clearTimeout(controlsIdleTimer.current);
    controlsIdleTimer.current = window.setTimeout(() => {
      hoverRef.current = false;
      setControlsHover(false);
    }, 2000);
  }, []);

  useEffect(() => {
    controlsVisibleRef.current = controlsVisible;
  }, [controlsVisible]);

  useEffect(() => {
    return () => {
      if (controlsIdleTimer.current) window.clearTimeout(controlsIdleTimer.current);
    };
  }, []);

  const hostRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const playbackRef = useRef(playback);
  const fullscreenRef = useRef(false);
  const lastSaved = useRef(0);
  const suppressEndedUntil = useRef(0);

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
      });
    } catch {
      /* progress persistence must never interrupt playback */
    }
  }, []);

  const close = useCallback(() => {
    if (engineRef.current === "native") {
      void api.playerPause(true).catch(() => undefined);
    } else {
      videoRef.current?.pause();
    }
    usePlayerStore.getState().close();
  }, []);

  /* --------------------------------------------------------------- boot mpv */
  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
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
        await api.playerSpeed(1).catch(() => undefined);
        update({ paused: false, buffering: true });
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
  }, [engine, playback, setEngine, update]);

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
        });
        if (snapshot.eof && Date.now() > suppressEndedUntil.current) {
          setEnded(true);
        }
      } catch {
        /* player may be shutting down */
      }
    };
    const timer = window.setInterval(() => void tick(), 450);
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
      (interval) => control.time >= interval.start && control.time <= interval.end,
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
      bannerLabel: skipNow ? (skipNow.kind === "ed" ? "Эндинг" : "Опенинг") : undefined,
      endedTitle: playback.episodeTitle || playback.media.title,
      countdown,
      advancing,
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
    }).catch(() => undefined);
    // Option lists are read from the latest render closure; control polls
    // every 450ms re-run this effect and keep the overlay state fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, control, upscaleMode, nightOn, fullscreen, ended, skipIntervals, countdown, advancing, episodePercents]);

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
            const iv = skipIntervalsRef.current.find(
              (interval) =>
                controlRef.current.time >= interval.start && controlRef.current.time <= interval.end,
            );
            if (iv) seek(iv.end + 0.5);
            break;
          }
          case "volume":
            setVolume(num);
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
          case "jump":
            if (jumpSeason > 0 && jumpEpisode > 0) {
              void jumpToEpisode(jumpSeason, jumpEpisode);
            }
            break;
          case "repeat":
            repeat();
            break;
          case "close":
            close();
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
        const sync = async () => {
          try {
            const [pos, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
            await overlay.setPosition(new PhysicalPosition(pos.x, pos.y));
            await overlay.setSize(new PhysicalSize(size.width, size.height));
          } catch {
            /* best-effort */
          }
        };
        // Fullscreen/resize transitions settle over a few hundred ms —
        // re-sync repeatedly so no transparent frame/gap remains at edges.
        const queueSync = () => {
          void sync();
          timers.push(
            window.setTimeout(() => void sync(), 150),
            window.setTimeout(() => void sync(), 450),
            window.setTimeout(() => void sync(), 900),
            window.setTimeout(() => void sync(), 1600),
          );
        };
        queueSync();
        if (disposed) return;
        unlisteners.push(await win.onMoved(queueSync));
        unlisteners.push(await win.onResized(queueSync));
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
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    setEnded(false);
    update({
      time: playback.startedAt && playback.startedAt > 0 ? playback.startedAt : 0,
      duration: 0,
      paused: true,
      buffering: true,
      ready: false,
      hwdec: null,
      audioTracks: [],
      subTracks: [],
      audioId: null,
      subId: null,
    });

    const url = playback.stream.url;
    const start = playback.startedAt ?? 0;
    const isHls = playback.stream.kind === "hls" || url.includes(".m3u8");

    video.volume = clamp(controlRef.current.volume / 100, 0, 1);
    video.muted = controlRef.current.muted;
    video.playbackRate = 1;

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
      update({ duration, ready: true, buffering: false, paused: video.paused });
      void video.play().catch(() => update({ paused: true, buffering: false }));
    };

    const onLoaded = () => {
      startPlayback();
      syncSubs();
      syncHlsAudio();
    };
    const onTime = () =>
      update({
        time: video.currentTime,
        duration: Number.isFinite(video.duration)
          ? video.duration
          : controlRef.current.duration,
      });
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
        void video.play().catch(() => undefined);
      });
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
  }, [engine, playback, update, persistProgress]);

  /* ------------------------------------------------------------ save ticker */
  useEffect(() => {
    const timer = window.setInterval(() => void persistProgress(), 5000);
    return () => window.clearInterval(timer);
  }, [persistProgress]);

  /* ---------------------------------------------------------------- on exit */
  useEffect(() => {
    return () => {
      void persistProgress(true);
      bumpProgress();
      if (isTauri()) {
        void api.playerStop().catch(() => undefined);
        void api.playerDestroy().catch(() => undefined);
        if (fullscreenRef.current) {
          void api.winSetFullscreen(false).catch(() => undefined);
        }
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

  useEffect(() => {
    const onChange = () => {
      const active = Boolean(document.fullscreenElement);
      if (active) {
        fullscreenRef.current = true;
        setFullscreen(true);
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  /* ---------------------------------------------------------------- actions */
  const toggle = useCallback(() => {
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
    (value: number) => {
      const duration = controlRef.current.duration;
      const target = clamp(value, 0, Math.max(duration, 0));
      setEnded(false);
      setCountdown(null);
      suppressEndedUntil.current = Date.now() + 1600;
      if (engineRef.current === "native") {
        void api.playerSeek(target).catch(() => undefined);
        update({ time: target });
        if (controlRef.current.paused) {
          void api.playerPause(false).catch(() => undefined);
          update({ paused: false });
        }
      } else {
        const video = videoRef.current;
        if (video) video.currentTime = target;
        update({ time: target });
      }
    },
    [update],
  );

  const skip = useCallback(
    (delta: number) => seek(controlRef.current.time + delta),
    [seek],
  );

  const setVolume = useCallback(
    (value: number) => {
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
    },
    [update],
  );

  const toggleMute = useCallback(() => {
    const next = !controlRef.current.muted;
    if (engineRef.current === "native") {
      void api.playerMute(next).catch(() => undefined);
    } else {
      const video = videoRef.current;
      if (video) video.muted = next;
    }
    update({ muted: next });
  }, [update]);

  const setSpeed = useCallback(
    (value: number) => {
      update({ speed: value });
      if (engineRef.current === "native") {
        void api.playerSpeed(value).catch(() => undefined);
      } else {
        const video = videoRef.current;
        if (video) video.playbackRate = value;
      }
    },
    [update],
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
      usePlayerStore.getState().replace({
        ...playback,
        stream: next,
        streams: [next],
        startedAt: controlRef.current.time,
      });
    },
    [playback],
  );

  const advance = useCallback(async () => {
    if (!playback.next) return;
    setAdvancing(true);
    try {
      const next = await playback.next();
      if (!next) {
        toast("Следующая серия не найдена", "info");
        setCountdown(null);
        return;
      }
      usePlayerStore.getState().replace(next);
    } catch (error) {
      toast("Не удалось включить следующую серию", "error", String(error));
      setCountdown(null);
    } finally {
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
      setJumpLoading(true);
      await persistProgress(true);
      try {
        const next = await target.jumpTo(season, episode);
        if (!next) {
          toast(
            "Не удалось открыть серию",
            "error",
            "Эта серия недоступна у этого источника",
          );
          return;
        }
        usePlayerStore.getState().replace(next);
      } catch (error) {
        toast("Не удалось открыть серию", "error", String(error));
      } finally {
        setJumpLoading(false);
      }
    },
    [persistProgress],
  );

  const goPrev = useCallback(async () => {
    const prevFn = playbackRef.current.prev;
    if (!prevFn) return;
    setAdvancing(true);
    await persistProgress(true);
    try {
      const prev = await prevFn();
      if (!prev) {
        toast("Предыдущая серия не найдена", "info");
        return;
      }
      usePlayerStore.getState().replace(prev);
    } catch (error) {
      toast("Не удалось включить предыдущую серию", "error", String(error));
    } finally {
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
    const next = !nightOn;
    setNightOn(next);
    if (engineRef.current !== "native") {
      toast("Ночной режим доступен только в libmpv", "info");
      return;
    }
    api
      .playerNight(next)
      .catch((error) => {
        setNightOn(false);
        toast("Ночной режим не применился", "error", String(error));
      });
  }, [nightOn]);

  /* ------------------------------------------------------------ AniSkip */
  useEffect(() => {
    if (!playback.media.isAnime || !playback.episode || control.duration <= 0) return;
    if (engine === "probing") return;
    const key = `${playback.media.id}:${playback.episode}`;
    if (skipFetchedKey.current === key) return;
    skipFetchedKey.current = key;
    let active = true;
    api
      .skipTimes({
        title: playback.media.title,
        originalTitle: playback.media.originalTitle,
        episode: playback.episode,
        duration: control.duration,
      })
      .then((intervals) => {
        if (active) setSkipIntervals(intervals);
      })
      .catch(() => {
        if (active) setSkipIntervals([]);
      });
    return () => {
      active = false;
    };
  }, [playback, engine, control.duration]);

  const toggleFullscreen = useCallback(async () => {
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

  /* -------------------------------------------------------------- autoplay */
  const autoplayNext = settings.getBool("autoplay_next", true);
  const canNext = Boolean(playback.next);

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
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      switch (event.key) {
        case " ":
        case "k":
          event.preventDefault();
          toggle();
          break;
        case "ArrowLeft":
        case "j":
          event.preventDefault();
          skip(-10);
          break;
        case "ArrowRight":
        case "l":
          event.preventDefault();
          skip(10);
          break;
        case "ArrowUp":
          event.preventDefault();
          setVolume(controlRef.current.volume + 5);
          break;
        case "ArrowDown":
          event.preventDefault();
          setVolume(controlRef.current.volume - 5);
          break;
        case "m":
          toggleMute();
          break;
        case "f":
          void toggleFullscreen();
          break;
        case "n":
          if (canNext) void advance();
          break;
        case "Escape":
          if (fullscreenRef.current) void toggleFullscreen();
          else close();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, skip, setVolume, toggleMute, toggleFullscreen, advance, close, canNext]);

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

  const endedBanner =
    engine === "native" && ended ? (
      <EndedBanner
        title={playback.episodeTitle || playback.media.title}
        countdown={countdown}
        advancing={advancing}
        canNext={canNext}
        onNext={() => void advance()}
        onRepeat={repeat}
        onClose={close}
      />
    ) : undefined;

  const currentSkip = !ended
    ? skipIntervals.find(
        (interval) => control.time >= interval.start && control.time <= interval.end,
      )
    : undefined;

  const skipBanner = currentSkip ? (
    <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.035] px-3.5 py-2.5">
      <span className="grid h-8 w-8 place-items-center rounded-xl bg-white/[0.06] text-white/75">
        <SkipForward size={13} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium text-white/85">
          {currentSkip.kind === "ed" ? "Эндинг" : "Опенинг"}
        </p>
        <p className="text-[10px] text-white/35">AniSkip • до {formatTime(currentSkip.end)}</p>
      </div>
      <Button size="sm" variant="primary" onClick={() => seek(currentSkip.end + 0.5)}>
        Пропустить
      </Button>
    </div>
  ) : undefined;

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
      onMouseLeave={() => setControlsHover(false)}
    >
      {engine !== "native" && (
      <header
        data-tauri-drag-region
        className={cn(
          "absolute inset-x-0 top-0 z-20 flex h-12 items-center gap-2 bg-gradient-to-b from-ink-950/70 via-ink-950/30 to-transparent px-3 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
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

        {effectiveSeasons?.length ? (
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
          {engine === "web" && (
            <video
              ref={videoRef}
              className="h-full w-full object-contain"
              playsInline
              preload="auto"
              poster={playback.media.backdrop ?? undefined}
              onClick={toggle}
              onDoubleClick={() => void toggleFullscreen()}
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
            <div className="absolute inset-0 grid place-items-center bg-ink-950">
              <div className="flex flex-col items-center gap-3">
                <Spinner size={30} />
                <p className="text-[11px] uppercase tracking-[0.22em] text-white/35">
                  Готовим плеер
                </p>
              </div>
            </div>
          )}

          {engine === "web" && !webError && control.buffering && !ended && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center">
              <div className="glass-strong flex items-center gap-2.5 rounded-full px-4 py-2">
                <Spinner size={15} />
                <span className="text-[11px] text-white/60">Буферизация</span>
              </div>
            </div>
          )}

          {engine === "web" &&
            !webError &&
            !ended &&
            control.paused &&
            control.ready &&
            !control.buffering && (
              <button
                type="button"
                onClick={toggle}
                className="absolute inset-0 grid place-items-center bg-ink-950/15"
                title="Воспроизвести"
              >
                <span className="grid h-16 w-16 place-items-center rounded-full border border-white/25 bg-white/12 text-white shadow-[0_20px_60px_-16px_rgba(0,0,0,.9)] backdrop-blur-xl transition hover:scale-105 hover:bg-white hover:text-ink-950">
                  <Play size={24} className="ml-1 fill-current" />
                </span>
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
            <div className="absolute inset-0 grid place-items-center bg-ink-950/70 p-6 backdrop-blur-sm">
              <div className="glass-strong w-full max-w-md rounded-3xl p-6 text-center">
                <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-white/40">
                  Воспроизведение завершено
                </p>
                <h2 className="mt-2 text-[18px] font-semibold tracking-[-0.02em] text-white">
                  {playback.episodeTitle || playback.media.title}
                </h2>
                {canNext && autoplayNext && countdown !== null && (
                  <p className="mt-1.5 text-[11.5px] text-white/40">
                    Следующая серия через {countdown} с
                  </p>
                )}
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  {canNext && (
                    <Button variant="primary" onClick={() => void advance()} disabled={advancing}>
                      {advancing ? <Spinner size={13} /> : <Play size={13} className="fill-current" />}
                      Следующая серия
                    </Button>
                  )}
                  <Button variant="soft" onClick={repeat}>
                    Повторить
                  </Button>
                  <Button variant="ghost" onClick={close}>
                    Закрыть
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>

        {engine !== "native" && (
        <div
          ref={dockRef}
          className={cn(
            "absolute inset-x-0 bottom-0 z-30 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
            controlsVisible
              ? "translate-y-0 opacity-100"
              : "pointer-events-none translate-y-3 opacity-0",
          )}
        >
          <PlayerControls
        time={control.time}
        duration={control.duration}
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
        banner={endedBanner ?? skipBanner}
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
          />
        </div>
        )}
      </div>
    </motion.div>
  );
}
