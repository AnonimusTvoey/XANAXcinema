import { useCallback, useEffect, useRef, useState } from "react";
import { emitTo, listen } from "@tauri-apps/api/event";
import { ChevronLeft } from "lucide-react";
import {
  EndedBanner,
  EpisodePickerButton,
  PlayerControls,
  type TrackOption,
} from "./PlayerControls";
import { Button } from "../ui/Button";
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

  const poke = () => {
    setHover(true);
    if (idleTimer.current) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setHover(false), 2000);
  };

  useEffect(() => {
    let unlistenState: (() => void) | undefined;
    let unlistenPoke: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      const [a, b] = await Promise.all([
        listen<DockState>("dock://state", (event) => setDock(event.payload)),
        listen("dock://poke", () => poke()),
      ]);
      if (cancelled) {
        a();
        b();
      } else {
        unlistenState = a;
        unlistenPoke = b;
      }
    })();
    return () => {
      cancelled = true;
      unlistenState?.();
      unlistenPoke?.();
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
    };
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
      <div className="flex items-center gap-3 rounded-2xl border border-white/[0.10] bg-ink-950/55 px-3.5 py-2.5 backdrop-blur-2xl">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-white/85">{dock.bannerLabel || "Опенинг"}</p>
          <p className="text-[10px] text-white/40">AniSkip</p>
        </div>
        <Button
          size="sm"
          variant="soft"
          className="border-white/20 bg-white font-semibold text-ink-950 hover:bg-white/85 hover:text-ink-950"
          onClick={() => act({ type: "skip" })}
        >
          Пропустить
        </Button>
      </div>
    ) : undefined;

  return (
    <div
      className={cn(
        "flex h-full w-full flex-col justify-between bg-transparent",
        !visible && "cursor-none",
      )}
      onMouseMove={poke}
      onMouseLeave={() => setHover(false)}
    >
      <div
        className={cn(
          "transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-2 opacity-0",
        )}
      >
        <div className="flex h-12 items-center gap-2 bg-gradient-to-b from-ink-950/70 via-ink-950/30 to-transparent px-3">
          <button
            type="button"
            onClick={() => act({ type: "close" })}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-white/[0.07] bg-white/[0.03] text-white/55 transition hover:bg-white/[0.08] hover:text-white"
            title="Закрыть плеер (Esc)"
          >
            <ChevronLeft size={16} />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold tracking-[-0.01em] text-white/90">
              {dock.mediaTitle}
            </p>
            <p className="truncate text-[10px] text-white/40">{dock.subtitle}</p>
          </div>
          {effectiveSeasons.length ? (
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
          "transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
          visible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0",
        )}
      >
        <PlayerControls
          time={dock.time}
          duration={dock.duration}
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
