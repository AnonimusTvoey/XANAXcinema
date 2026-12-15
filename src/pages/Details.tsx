import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Clock3,
  Download,
  ExternalLink,
  Film,
  Globe2,
  Heart,
  Layers,
  ListVideo,
  Magnet,
  Play,
  Sparkles,
  Star,
  Trash2,
  Tv,
  Users,
} from "lucide-react";
import { api, isTauri } from "../lib/api";
import type {
  Episode,
  MediaItem,
  Playback,
  ProviderMatch,
  ProviderStatus,
  StreamLink,
  Translation,
  UnifiedVoice,
  UnifiedVoiceOption,
} from "../lib/types";
import { useAsync } from "../hooks/useAsync";
import { useDragScroll } from "../hooks/useDragScroll";
import { usePlayerStore } from "../store/player";
import { useLibraryStore } from "../store/library";
import { useSettings } from "../store/settings";
import { toast } from "../store/toast";
import { SourcePanel } from "../components/details/SourcePanel";
import { EpisodeGrid } from "../components/details/EpisodeGrid";
import { MediaCard } from "../components/media/MediaCard";
import { MediaRow } from "../components/media/MediaRow";
import { AvatarImage, BackdropImage, PosterImage } from "../components/ui/PosterImage";
import { Button } from "../components/ui/Button";
import { GlassSelect } from "../components/ui/GlassSelect";
import { Modal } from "../components/ui/Modal";
import { Skeleton } from "../components/ui/Skeleton";
import { Spinner } from "../components/ui/Spinner";
import { ErrorState } from "../components/ui/StateView";
import {
  cn,
  episodeNeighbour,
  formatRuntime,
  formatTime,
  percent,
  qualityRank,
  statusMeta,
  voiceLabel,
  voiceLang,
} from "../lib/utils";
import logoUrl from "../assets/logo.png";

const statusOptions = [
  { value: "watching", label: "Смотрю" },
  { value: "planned", label: "В планах" },
  { value: "completed", label: "Просмотрено" },
  { value: "dropped", label: "Брошено" },
];

function pickBestStream(list: StreamLink[], preferred: string): StreamLink {
  return (
    list.find((stream) => stream.quality === preferred && stream.hdr) ??
    list.find((stream) => stream.quality === preferred) ??
    [...list].sort(
      (a, b) => (qualityRank[b.quality] ?? 0) - (qualityRank[a.quality] ?? 0),
    )[0]
  );
}

export function Details() {
  const { mediaType: routeType = "movie", id } = useParams();
  const tmdbId = Number(id);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { get } = useSettings();
  const castScroll = useDragScroll<HTMLDivElement>();
  const collectionScroll = useDragScroll<HTMLDivElement>();
  const bump = useLibraryStore((state) => state.bump);
  const progressVersion = useLibraryStore((state) => state.progressVersion);
  const libraryVersion = useLibraryStore((state) => state.version);
  const playback = usePlayerStore((state) => state.playback);

  const detailsQ = useAsync(
    () => api.details(routeType, tmdbId),
    [routeType, tmdbId],
  );
  const data = detailsQ.data;
  const type = data?.mediaType ?? (routeType === "movie" ? "movie" : "tv");
  const isTv = type === "tv";

  // Deep links (ContinueCard / manual URLs) may carry an explicit target;
  // otherwise browsing always starts from the first season / first episode.
  const [season, setSeason] = useState(() => Number(params.get("season")) || 0);
  const [episode, setEpisode] = useState(() => Number(params.get("episode")) || 0);

  const seasonList = useMemo(() => {
    const list = data?.seasons ?? [];
    if (list.length <= 1) return list;
    const filtered = list.filter((item) => item.seasonNumber > 0);
    return filtered.length ? filtered : list;
  }, [data]);

  const effectiveSeason = isTv ? season || seasonList[0]?.seasonNumber || 1 : 0;
  const effectiveEpisode = isTv ? episode || 1 : 0;

  const episodesQ = useAsync(
    () =>
      isTv && effectiveSeason > 0
        ? api.season(tmdbId, effectiveSeason)
        : Promise.resolve<Episode[]>([]),
    [isTv, tmdbId, effectiveSeason],
    { keepPrevious: true },
  );
  const episodes = episodesQ.data ?? [];

  const libraryQ = useAsync(
    () => api.libraryGet(tmdbId, type),
    [tmdbId, type, libraryVersion],
  );
  const entry = libraryQ.data;

  const progressQ = useAsync(
    () => api.progressForTitle(tmdbId, type),
    [tmdbId, type, progressVersion],
  );

  const progressMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof progressQ.data>[number]>();
    for (const item of progressQ.data ?? []) {
      map.set(`${item.mediaType}:${item.season}:${item.episode}`, item);
    }
    return map;
  }, [progressQ.data]);

  const latestProgress = useMemo(() => {
    const rows = progressQ.data ?? [];
    return [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }, [progressQ.data]);

  /** Match a stored voice designation against a translation list. The
      same dub appears as a raw translation name ("AniLibria"), a
      formatted label ("Русская озвучка • AniLibria") and a normalized
      key — generated by different paths (Details selection, in-player
      switch, persisted progress). Try ALL forms: comparing only raw
      `t.name === storedVoice` silently missed and fell back to the
      default (often Ukrainian) dub on next-episode builds. */
  const matchVoice = (trs: Translation[], voice?: string | null) => {
    if (!voice) return undefined;
    const norm = (v: string) =>
      v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const nv = norm(voice);
    return trs.find(
      (t) =>
        t.name === voice ||
        voiceLabel(t.name, t.kind) === voice ||
        norm(t.name) === nv ||
        norm(voiceLabel(t.name, t.kind)) === nv,
    );
  };

  /** The dub to use for episode builds RIGHT NOW: in-player preference
      first (updated on every voice switch), then the current
      playback's voice, then persisted progress voice. Reading the
      player store at call time (not render closures) is what makes
      the choice survive next/prev/jump. */
  const preferredTranslation = (trs: Translation[]) => {
    const state = usePlayerStore.getState();
    return (
      matchVoice(trs, state.voicePreference?.voice) ??
      matchVoice(trs, state.playback?.stream.voice) ??
      matchVoice(trs, latestProgress?.voice)
    );
  };

  const currentProgress = progressMap.get(
    `${type}:${effectiveSeason}:${effectiveEpisode}`,
  );

  const movieProgress = progressMap.get(`${type}:0:0`);

  /** Where "Продолжить" should land for series:
      the latest episode with a position (resumed), or — when that episode
      was finished (>=97%) — the next episode after it. Null when the show
      was never started or fully finished, meaning a fresh start at S01E01. */
  const continueTarget = useMemo(() => {
    if (!isTv || !latestProgress) return null;
    const finished =
      latestProgress.duration > 0 &&
      latestProgress.position / latestProgress.duration >= 0.97;
    if (!finished) {
      return {
        season: latestProgress.season,
        episode: latestProgress.episode,
        resume: latestProgress.position > 5 ? latestProgress.position : 0,
      };
    }
    const next = episodeNeighbour(
      seasonList,
      latestProgress.season,
      latestProgress.episode,
      1,
    );
    return next ? { ...next, resume: 0 } : null;
  }, [isTv, latestProgress, seasonList]);

  const hasAnyProgress = (progressQ.data?.length ?? 0) > 0;
  const firstSeasonNumber = seasonList[0]?.seasonNumber ?? 1;

  /* --------------------------------------------------------------- sources */
  const [searching, setSearching] = useState(false);
  const [statuses, setStatuses] = useState<ProviderStatus[] | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [selectedMatch, setSelectedMatch] = useState<ProviderMatch | null>(null);
  const [translations, setTranslations] = useState<Translation[]>([]);
  const [translationsLoading, setTranslationsLoading] = useState(false);
  const [selectedTranslation, setSelectedTranslation] = useState<Translation | null>(
    null,
  );
  const [streams, setStreams] = useState<StreamLink[]>([]);
  const [streamsLoading, setStreamsLoading] = useState(false);
  // Unified dub list: every voice from every source merged into one.
  const [unifiedVoices, setUnifiedVoices] = useState<UnifiedVoice[] | null>(null);
  const [unifiedLoading, setUnifiedLoading] = useState(false);
  const [unifiedName, setUnifiedName] = useState<string | null>(null);
  const unifiedAlternatesRef = useRef<{ key: string; list: StreamLink[] } | null>(null);
  // Instant-start splash: shown the moment Play is pressed, while the
  // source search + autopick runs behind it. Token-guarded so Cancel
  // (or a second press) invalidates the in-flight attempt.
  const [starting, setStarting] = useState(false);
  const startTokenRef = useRef(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  // Sources live in a corner dropdown panel, not in the page flow.
  const [sourcesOpen, setSourcesOpen] = useState(false);
  // Sequence guards: rapid episode/voice switching must not let a slow
  // earlier response overwrite the newest search/streams state.
  const searchSeq = useRef(0);
  const streamsSeq = useRef(0);
  const matchSeq = useRef(0);
  const [sourcesAnchor, setSourcesAnchor] = useState<{ top: number; right: number } | null>(
    null,
  );
  const sourcesPanelRef = useRef<HTMLDivElement>(null);
  const sourcesTriggerRef = useRef<HTMLDivElement>(null);
  const autoStarted = useRef(false);
  const wasPlaying = useRef(false);

  const [directOpen, setDirectOpen] = useState(false);
  const [directUrl, setDirectUrl] = useState("");
  const [torrentOpen, setTorrentOpen] = useState(false);
  const [magnet, setMagnet] = useState("");
  const [addingTorrent, setAddingTorrent] = useState(false);

  useEffect(() => {
    if (!seasonList.length) return;
    if (!seasonList.some((item) => item.seasonNumber === season)) {
      setSeason(seasonList[0].seasonNumber);
      setEpisode(0);
    }
  }, [seasonList, season]);

  useEffect(() => {
    if (!isTv) return;
    if (!episodes.length) return;
    if (!episodes.some((item) => item.episodeNumber === episode)) {
      setEpisode(episodes[0].episodeNumber);
    }
  }, [isTv, episodes, episode]);

  useEffect(() => {
    if (!data) return;
    const next = new URLSearchParams(params);
    if (isTv) {
      const s = String(effectiveSeason);
      const e = String(effectiveEpisode);
      if (next.get("season") !== s) next.set("season", s);
      if (next.get("episode") !== e) next.set("episode", e);
    } else {
      next.delete("season");
      next.delete("episode");
    }
    if (next.toString() !== params.toString()) {
      setParams(next, { replace: true });
    }
  }, [data, isTv, effectiveSeason, effectiveEpisode, params, setParams]);

  useEffect(() => {
    if (playback) {
      wasPlaying.current = true;
    } else if (wasPlaying.current) {
      wasPlaying.current = false;
      progressQ.reload();
    }
  }, [playback, progressQ]);

  const streamCache = useRef(new Map<string, { at: number; list: StreamLink[] }>());
  const searchCache = useRef(
    new Map<string, { at: number; statuses: ProviderStatus[] }>(),
  );
  const searchCacheKey = (s: number, e: number) =>
    `${type}:${tmdbId}:${s}:${e}`;
  // TorrServer availability probe (60s memo): when it is down, torrent
  // candidates are skipped quietly and direct streams just play.
  const torrState = useRef<{ at: number; available: boolean } | null>(null);
  const checkTorrServer = useCallback(async (): Promise<boolean> => {
    const now = Date.now();
    if (torrState.current && now - torrState.current.at < 60_000) {
      return torrState.current.available;
    }
    const url = get("torrserver_url", "http://127.0.0.1:8090");
    let available = false;
    try {
      await Promise.race([
        api.torrTest(url),
        new Promise((_, reject) =>
          window.setTimeout(() => reject(new Error("timeout")), 2500),
        ),
      ]);
      available = true;
    } catch {
      available = false;
    }
    torrState.current = { at: now, available };
    return available;
  }, [get]);

  const fetchStreams = useCallback(
    async (providerId: string, urlStr: string, s: number, e: number): Promise<StreamLink[]> => {
      const key = `${providerId}|${urlStr}|${s}|${e}`;
      const cached = streamCache.current.get(key);
      if (cached && Date.now() - cached.at < 20 * 60_000) return cached.list;
      const list = await api.providerStreams({
        provider: providerId,
        url: urlStr,
        season: isTv ? s : undefined,
        episode: isTv ? e : undefined,
      });
      const seen = new Set<string>();
      const unique = list.filter((stream) => {
        if (seen.has(stream.url)) return false;
        seen.add(stream.url);
        return true;
      });
      streamCache.current.set(key, { at: Date.now(), list: unique });
      return unique;
    },
    [isTv],
  );

  const rankTranslations = useCallback(
    (list: Translation[]): Translation[] => {
      if (!list.length) return [];
      const prefSetting = get("audio_language", "auto");
      const meta = get("metadata_language", "uk-UA");
      const order =
        prefSetting === "ua_en_ru"
          ? ["uk", "original", "sub", "ru"]
          : prefSetting === "uk"
          ? ["uk", "ru", "original"]
          : prefSetting === "ru"
            ? ["ru", "uk", "original"]
            : prefSetting === "original"
              ? ["original", "uk", "ru"]
              : meta.toLowerCase().startsWith("ru")
                ? ["ru", "uk", "original"]
                : ["uk", "ru", "original"];
      const classify = (t: Translation): string => voiceLang(t.name, t.kind);
      const scored = list.map((t) => {
        const kind = classify(t);
        const idx = order.indexOf(kind);
        let score = idx >= 0 ? (order.length - idx) * 10 : 0;
        if (kind === "voice") score += 5;
        if (t.kind === "voice") score += 3;
        return { t, score };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored.map((entry) => entry.t);
    },
    [get],
  );

  const pickTranslation = useCallback(
    (list: Translation[]): Translation | null => rankTranslations(list)[0] ?? null,
    [rankTranslations],
  );

  const scoreStatusMatch = useCallback(
    (status: ProviderStatus, match: ProviderMatch): number => {
      const providerBonus: Record<string, number> = {
        eneyida: 80,
        uakino: 80,
        kodik: 30,
        hdrezka: 70,
        gidonline: 60,
        kinogo: 60,
        lostfilm: 65,
        moviesjoy: 10,
        tubi: 0,
        jfftheater: 10,
        // CineBeta match is synthesized from the TMDB id (VidLink SPA
        // player, often no direct stream) — keep it as a last resort.
        cinebeta: -40,
        // Collaps plays direct multi-dub HLS — top priority alongside
        // the Ukrainian catalogues. Alloha/Vibix/VeoVeo are iframe
        // players: keep them as fallbacks, never burn early attempts.
        collaps: 90,
        vibix: 5,
        veoveo: 5,
        alloha: -10,
        jacred: 15,
        torrserver: 20,
        // VidSrc embed URLs are synthetic (title/year copied from the query)
        // and usually gated — never let them outrank a real catalogue hit.
        vidsrc: -30,
      };
      let score = providerBonus[status.provider] ?? 0;
      const norm = (v?: string | null) =>
        (v || "")
          .toLowerCase()
          .replaceAll("ё", "е")
          .replace(/\b(the|a|an)\b/g, " ")
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim()
          .replace(/\s+/g, " ");
      const title = norm(match.title);
      const note = norm(match.note);
      const qTitles = [norm(data?.title), norm(data?.originalTitle)].filter(Boolean);
      if (qTitles.includes(title)) score += 120;
      else if (qTitles.some((q) => title.includes(q) || q.includes(title))) score += 60;
      if (qTitles.includes(note)) score += 40;
      else if (qTitles.some((q) => note && note.includes(q))) score += 25;
      if (data?.year && match.year) score += data.year === match.year ? 25 : -15;
      return score;
    },
    [data],
  );

  const buildAlternates = useCallback(
    async (
      providerId: string,
      current: Translation,
      all: Translation[],
      matchUrl: string,
      s: number,
      e: number,
    ): Promise<StreamLink[] | undefined> => {
      const others = all.filter((t) => t.url !== current.url).slice(0, 3);
      if (!others.length) return undefined;
      // Parallel: sequential fetching made the voice list appear a
      // minute late (quality select looked "missing" meanwhile).
      const settled = await Promise.all(
        others.map(async (tr) => {
          try {
            const list = await fetchStreams(providerId, tr.url || matchUrl, s, e);
            if (list.length) {
              const best = pickBestStream(list, get("default_quality", "1080p"));
              return { ...best, voice: voiceLabel(tr.name, tr.kind) } as StreamLink;
            }
          } catch {
            /* alternate voice is best-effort */
          }
          return null;
        }),
      );
      const out = settled.filter((stream): stream is StreamLink => stream !== null);
      return out.length ? out : undefined;
    },
    [fetchStreams, get],
  );

  /** Background dub enrichment: after playback starts instantly, quietly
      fetch the same provider's other dubs AND the top matches of other
      providers, then merge everything into the player's voice list.
      Never blocks the first frame; drops stale results when the user
      already switched episode/stream. */
  const enrichAlternatesInBackground = useCallback(
    (args: {
      providerId?: string | null;
      translation?: Translation | null;
      matchUrl: string;
      allTranslations: Translation[];
      s: number;
      e: number;
      mediaId: number;
      streamUrl: string;
      extraCandidates?: { providerId: string; matchUrl: string; providerName: string }[];
    }) => {
      void (async () => {
        const collected: StreamLink[] = [];
        const qualityPool: StreamLink[] = [];
        if (args.providerId && args.translation && args.allTranslations.length > 1) {
          try {
            const own = await buildAlternates(
              args.providerId,
              args.translation,
              args.allTranslations,
              args.matchUrl,
              args.s,
              args.e,
            );
            if (own) collected.push(...own);
          } catch {
            /* best-effort */
          }
        }
        for (const cand of (args.extraCandidates ?? []).slice(0, 6)) {
          // Stop burning source requests once the player is closed or
          // switched away — enrichment is purely opportunistic.
          const live = usePlayerStore.getState().playback;
          if (
            !live ||
            live.media.id !== args.mediaId ||
            live.stream.url !== args.streamUrl
          ) {
            break;
          }
          try {
            const trs = await api.providerTranslations(cand.providerId, cand.matchUrl);
            // Every dub of this source (up to four) goes into the
            // player's voice list — not just the top-ranked one.
            // Fetched in parallel: sequential made qualities appear
            // minutes late (users saw "no quality selector").
            const dubResults = await Promise.all(
              rankTranslations(trs)
                .slice(0, 4)
                .map(async (tr) => {
                  try {
                    const list = await fetchStreams(
                      cand.providerId,
                      tr.url || cand.matchUrl,
                      args.s,
                      args.e,
                    );
                    return { tr, list };
                  } catch {
                    return { tr, list: [] as StreamLink[] };
                  }
                }),
            );
            for (const { tr, list } of dubResults) {
              if (!list.length) continue;
              const label = `${cand.providerName} • ${voiceLabel(tr.name, tr.kind)}`;
              collected.push({
                ...pickBestStream(list, get("default_quality", "1080p")),
                voice: label,
              });
              // Every quality of this foreign dub joins the player's
              // quality pool too — switching quality may land on a
              // stream from a different source entirely.
              for (const stream of list) {
                qualityPool.push({ ...stream, voice: label });
              }
            }
          } catch {
            /* cross-source dub is best-effort */
          }
        }
        if (!collected.length && !qualityPool.length) return;
        const current = usePlayerStore.getState().playback;
        if (
          !current ||
          current.media.id !== args.mediaId ||
          current.stream.url !== args.streamUrl
        ) {
          return;
        }
        const mergedAlternates = [...(current.alternates ?? []), ...collected].filter(
          (stream, index, arr) =>
            stream.url !== current.stream.url &&
            arr.findIndex((item) => item.url === stream.url) === index,
        );
        const mergedStreams = [...(current.streams ?? []), ...qualityPool].filter(
          (stream, index, arr) =>
            arr.findIndex((item) => item.url === stream.url) === index,
        );
        usePlayerStore.setState({
          playback: {
            ...current,
            alternates: mergedAlternates.length
              ? mergedAlternates
              : current.alternates,
            streams:
              mergedStreams.length > (current.streams?.length ?? 0)
                ? mergedStreams
                : current.streams,
          },
        });
      })();
    },
    [buildAlternates, fetchStreams, get, rankTranslations],
  );

  const runSearch = useCallback(
    async (seasonArg = effectiveSeason, episodeArg = effectiveEpisode) => {
      if (!data) return null;
      if (!isTauri()) {
        setSourceError("Поиск источников доступен только в настольном приложении.");
        return null;
      }
      const seq = ++searchSeq.current;
      setSearching(true);
      setSourceError(null);
      setStatuses(null);
      setStreams([]);
      setStreamError(null);
      setSelectedProvider(null);
      setSelectedMatch(null);
      setTranslations([]);
      setSelectedTranslation(null);
      setUnifiedVoices(null);
      setUnifiedName(null);
      unifiedAlternatesRef.current = null;
      const cacheKey = searchCacheKey(seasonArg, episodeArg);
      const hit = searchCache.current.get(cacheKey);
      if (hit && Date.now() - hit.at < 15 * 60_000) {
        setStatuses(hit.statuses);
        setSearching(false);
        return hit.statuses;
      }
      try {
        const list = await api.providerSearch({
          title: data.title,
          originalTitle: data.originalTitle,
          year: data.year,
          tmdbId: data.id,
          imdbId: data.imdbId,
          mediaType: type,
          season: isTv ? seasonArg : undefined,
          episode: isTv ? episodeArg : undefined,
        });
        if (seq !== searchSeq.current) return list;
        searchCache.current.set(cacheKey, { at: Date.now(), statuses: list });
        setStatuses(list);
        const matches = list.reduce((total, status) => total + status.matches.length, 0);
        if (matches === 0) {
          toast(
            "Источники не нашли совпадений",
            "info",
            "Попробуйте прямую ссылку или добавьте торрент в TorrServer.",
          );
        }
        return list;
      } catch (error) {
        if (seq === searchSeq.current) {
          setSourceError(String(error));
          toast("Не удалось выполнить поиск", "error", String(error));
        }
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    },
    [data, type, isTv, effectiveSeason, effectiveEpisode],
  );

  const loadStreams = useCallback(
    async (
      providerId: string,
      match: ProviderMatch,
      translation: Translation,
      s = effectiveSeason,
      e = effectiveEpisode,
    ): Promise<StreamLink[]> => {
      const seq = ++streamsSeq.current;
      setSelectedTranslation(translation);
      setStreams([]);
      setStreamError(null);
      setStreamsLoading(true);
      try {
        const unique = await fetchStreams(providerId, translation.url || match.url, s, e);
        if (seq === streamsSeq.current) {
          setStreams(unique);
          if (unique.length === 0) {
            const message = "Источник не вернул ни одного потока.";
            setStreamError(message);
            toast("Пустой ответ источника", "error", message);
          }
        }
        return unique;
      } catch (error) {
        if (seq === streamsSeq.current) {
          const message = String(error);
          const isTorr =
            (providerId === "torrserver" || providerId === "torrentsearch") &&
            /TorrServer|8090|connect|refused|127\.0\.0\.1/i.test(message);
          if (isTorr) {
            const friendly =
              "Требуется локальный TorrServer (127.0.0.1:8090). Запустите его кнопкой в карточке источника или укажите путь в Настройках → Сеть.";
            setStreamError(friendly);
            toast("Нужен TorrServer", "info", friendly);
          } else {
            setStreamError(message);
            toast("Не удалось получить поток", "error", message);
          }
        }
        return [];
      } finally {
        if (seq === streamsSeq.current) setStreamsLoading(false);
      }
    },
    [effectiveSeason, effectiveEpisode, isTv, fetchStreams],
  );

  const selectMatch = useCallback(
    async (status: ProviderStatus, match: ProviderMatch) => {
      // Sequence guard: rapid clicks on different matches must not let
      // a slow earlier response overwrite the newest selection (the
      // same guard loadStreams already had via streamsSeq).
      const seq = ++matchSeq.current;
      setUnifiedName(null);
      unifiedAlternatesRef.current = null;
      setSelectedProvider(status.provider);
      setSelectedMatch(match);
      setTranslations([]);
      setSelectedTranslation(null);
      setStreams([]);
      setStreamError(null);
      setTranslationsLoading(true);
      try {
        const list = await api.providerTranslations(status.provider, match.url);
        if (seq !== matchSeq.current) return;
        setTranslations(list);
        if (list.length === 1) {
          await loadStreams(status.provider, match, list[0]);
        } else if (list.length === 0) {
          setStreamError("У источника нет озвучек для этого тайтла.");
        }
      } catch (error) {
        if (seq !== matchSeq.current) return;
        setSourceError(String(error));
        toast("Не удалось получить озвучки", "error", String(error));
      } finally {
        if (seq === matchSeq.current) setTranslationsLoading(false);
      }
    },
    [loadStreams],
  );

  const selectTranslation = useCallback(
    async (translation: Translation) => {
      if (!selectedProvider || !selectedMatch) return;
      await loadStreams(selectedProvider, selectedMatch, translation);
    },
    [selectedProvider, selectedMatch, loadStreams],
  );

  /** Merge every dub of every source into one list (same voice from
      several providers becomes one entry with all its sources). */
  const collectUnified = useCallback(async () => {
    if (!statuses || unifiedLoading) return;
    setUnifiedLoading(true);
    try {
      const jobs = statuses
        .filter((status) => status.ok && status.matches.length > 0)
        .map(async (status) => {
          const best = status.matches
            .slice()
            .sort((a, b) => scoreStatusMatch(status, b) - scoreStatusMatch(status, a))[0];
          const trs = await api
            .providerTranslations(status.provider, best.url)
            .catch(() => [] as Translation[]);
          return { status, best, trs };
        });
      const results = await Promise.all(jobs);
      const map = new Map<string, UnifiedVoice>();
      const keyOf = (name: string) =>
        name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      for (const { status, best, trs } of results) {
        for (const tr of trs) {
          const key = keyOf(tr.name);
          if (!key) continue;
          const option: UnifiedVoiceOption = {
            providerId: status.provider,
            providerName: status.name,
            matchUrl: best.url,
            matchTitle: best.title,
            translation: tr,
          };
          const existing = map.get(key);
          if (existing) {
            if (
              !existing.options.some(
                (item) =>
                  item.providerId === option.providerId &&
                  item.translation.url === option.translation.url,
              )
            ) {
              existing.options.push(option);
            }
          } else {
            map.set(key, { key, name: tr.name, kind: tr.kind, options: [option] });
          }
        }
      }
      const voices = [...map.values()].sort(
        (a, b) => b.options.length - a.options.length || a.name.localeCompare(b.name, "ru"),
      );
      setUnifiedVoices(voices);
      if (!voices.length) {
        toast("Озвучки не собраны", "info", "Источники не отдали список озвучек.");
      }
    } finally {
      setUnifiedLoading(false);
    }
  }, [statuses, scoreStatusMatch, unifiedLoading]);

  /** Load streams for one merged voice from ALL its sources at once —
      the step-3 list then holds every quality of every provider. */
  const selectUnifiedVoice = useCallback(
    async (voice: UnifiedVoice) => {
      const seq = ++streamsSeq.current;
      const s = effectiveSeason;
      const e = effectiveEpisode;
      setUnifiedName(voice.key);
      setStreams([]);
      setStreamError(null);
      setStreamsLoading(true);
      const perOption = await Promise.all(
        voice.options.map(async (opt) => {
          try {
            const list = await fetchStreams(
              opt.providerId,
              opt.translation.url || opt.matchUrl,
              s,
              e,
            );
            return { opt, list };
          } catch {
            return { opt, list: [] as StreamLink[] };
          }
        }),
      );
      if (seq !== streamsSeq.current) return;
      const seen = new Set<string>();
      const unique = perOption
        .flatMap((entry) => entry.list)
        .filter((stream) => {
          if (seen.has(stream.url)) return false;
          seen.add(stream.url);
          return true;
        });
      const first = perOption.find((entry) => entry.list.length) ?? perOption[0];
      if (first) {
        setSelectedProvider(first.opt.providerId);
        setSelectedMatch({
          id: first.opt.matchUrl,
          title: first.opt.matchTitle,
          url: first.opt.matchUrl,
          year: data?.year ?? null,
          poster: null,
          note: null,
        });
        setSelectedTranslation(first.opt.translation);
        try {
          const trs = await api.providerTranslations(
            first.opt.providerId,
            first.opt.matchUrl,
          );
          if (seq === streamsSeq.current) setTranslations(trs);
        } catch {
          /* step-2 list is best-effort for unified voices */
        }
      }
      if (seq !== streamsSeq.current) return;
      setStreams(unique);
      setStreamsLoading(false);
      if (!unique.length) {
        setStreamError(
          "Ни один источник не отдал поток для этой озвучки. Попробуйте другую или откройте источник вручную ниже.",
        );
      }
      // Player voice-switch alternates: best stream of every other
      // merged voice, collected quietly in the background.
      void (async () => {
        const alts: StreamLink[] = [];
        for (const other of (unifiedVoices ?? [])
          .filter((item) => item.key !== voice.key)
          .slice(0, 8)) {
          for (const opt of other.options.slice(0, 2)) {
            try {
              const list = await fetchStreams(
                opt.providerId,
                opt.translation.url || opt.matchUrl,
                s,
                e,
              );
              if (list.length) {
                alts.push({
                  ...pickBestStream(list, get("default_quality", "1080p")),
                  voice: `${opt.providerName} • ${voiceLabel(opt.translation.name, opt.translation.kind)}`,
                });
                break;
              }
            } catch {
              /* alternate voice is best-effort */
            }
          }
        }
        if (seq === streamsSeq.current && alts.length) {
          unifiedAlternatesRef.current = { key: `${s}:${e}:${voice.key}`, list: alts };
        }
      })();
    },
    [fetchStreams, effectiveSeason, effectiveEpisode, data?.year, get, unifiedVoices],
  );

  const changeSeason = useCallback(
    async (value: string) => {
      const nextSeason = Number(value);
      if (!Number.isFinite(nextSeason)) return;
      setSeason(nextSeason);
      setEpisode(0);
      if (selectedProvider && selectedMatch && selectedTranslation) {
        try {
          const list = await api.season(tmdbId, nextSeason);
          const first = list[0]?.episodeNumber ?? 1;
          setEpisode(first);
          await loadStreams(
            selectedProvider,
            selectedMatch,
            selectedTranslation,
            nextSeason,
            first,
          );
        } catch {
          /* keep the season switch even if episode metadata fails */
        }
      }
    },
    [tmdbId, selectedProvider, selectedMatch, selectedTranslation, loadStreams],
  );

  const changeEpisode = useCallback(
    (value: number) => {
      setEpisode(value);
      if (selectedProvider && selectedMatch && selectedTranslation) {
        void loadStreams(
          selectedProvider,
          selectedMatch,
          selectedTranslation,
          effectiveSeason,
          value,
        );
      }
    },
    [
      selectedProvider,
      selectedMatch,
      selectedTranslation,
      loadStreams,
      effectiveSeason,
    ],
  );

  const buildMedia = useCallback((): MediaItem | null => {
    if (!data) return null;
    return {
      id: data.id,
      mediaType: data.mediaType,
      title: data.title,
      originalTitle: data.originalTitle,
      overview: data.overview,
      poster: data.poster,
      backdrop: data.backdrop,
      year: data.year,
      rating: data.rating,
      isAnime: data.isAnime,
      popularity: 0,
      imdbId: data.imdbId ?? null,
    };
  }, [data]);

  const resumeFor = useCallback(
    (s: number, e: number) => {
      const item = progressMap.get(`${type}:${s}:${e}`);
      if (!item) return undefined;
      if (item.duration > 0 && item.position / item.duration >= 0.97) return undefined;
      return item.position > 5 ? item : undefined;
    },
    [progressMap, type],
  );

  const playStream = useCallback(
    async (
      stream: StreamLink,
      list: StreamLink[],
      options: {
        startAt?: number;
        season?: number;
        episode?: number;
        canNext?: boolean;
        alternates?: StreamLink[];
        voiceLabel?: string;
        providerId?: string;
        translation?: Translation;
        matchUrl?: string;
        episodeTitle?: string;
        allTranslations?: Translation[];
        /** Start-attempt token: when cancelled, never open the player. */
        startToken?: number;
        /** Other-provider candidates for background dub enrichment. */
        extraCandidates?: {
          providerId: string;
          matchUrl: string;
          providerName: string;
        }[];
      } = {},
    ): Promise<void> => {
      if (
        options.startToken !== undefined &&
        startTokenRef.current !== options.startToken
      ) {
        return;
      }
      const media = buildMedia();
      if (!media) return;
      const s = options.season ?? effectiveSeason;
      const e = options.episode ?? effectiveEpisode;
      const resume = resumeFor(s, e);
      const startAt = options.startAt ?? resume?.position ?? 0;
      const episodeTitle =
        options.episodeTitle ??
        (s === effectiveSeason
          ? episodes.find((item) => item.episodeNumber === e)?.name
          : undefined);
      const providerId = options.providerId ?? stream.provider ?? selectedProvider;
      const translation = options.translation ?? selectedTranslation;
      const matchUrl =
        translation?.url || options.matchUrl || selectedMatch?.url || "";
      const allTranslations = options.allTranslations ?? translations;
      // Series navigation (next/prev/picker) must exist for EVERY TV
      // playback: buildViaSearch needs only the title context, so
      // gating on provider context silently removed next-episode from
      // autopick-started plays. Only trailers opt out (canNext:false).
      const wantsEpisodes = options.canNext ?? isTv;
      // VidSrc embed URLs are synthetic per-episode pages — jumping the
      // generic stream endpoint cannot rebuild them, so no picker there.
      const jumpable = Boolean(
        isTv && wantsEpisodes && providerId && translation && matchUrl && providerId !== "vidsrc",
      );

      // Alternates are enriched in the background AFTER the player opens
      // (see enrichAlternatesInBackground) — awaiting them here was the
      // multi-second "card thinks, then opens" delay. Unified-voice
      // alternates collected earlier for this exact voice/episode win.
      const alternates =
        options.alternates ??
        (unifiedName &&
        unifiedAlternatesRef.current?.key === `${s}:${e}:${unifiedName}`
          ? unifiedAlternatesRef.current.list
          : undefined);

      const currentStream: StreamLink = {
        ...stream,
        voice:
          options.voiceLabel ??
          (translation ? voiceLabel(translation.name, translation.kind) : stream.voice),
      };

      /** Build a full Playback for any episode of this title/source/dub.
          Wired recursively so next/prev/jump keep working down the chain. */
      const buildEpisode = async (
        ts: number,
        te: number,
      ): Promise<Playback | null> => {
        if (!providerId || !matchUrl) return null;
        try {
          // Resolve the dub at CALL time: the user may have switched
          // voice inside the player since this builder was created.
          const tr =
            preferredTranslation(allTranslations) ??
            translation ??
            allTranslations[0];
          if (!tr) return null;
          const fetched = await fetchStreams(providerId, tr.url || matchUrl, ts, te);
          if (!fetched.length) return null;
          const best = pickBestStream(fetched, get("default_quality", "1080p"));
          // Episode title from the already-loaded list (same season) —
          // a fresh TMDB round-trip sat in the critical path of every
          // next/prev/jump and made transitions feel slower than they are.
          let title: string | undefined =
            ts === effectiveSeason
              ? episodes.find((item) => item.episodeNumber === te)?.name
              : undefined;
          if (!title) {
            try {
              const items = await api.season(tmdbId, ts);
              title =
                items.find((item) => item.episodeNumber === te)?.name || undefined;
            } catch {
              title = undefined;
            }
          }
          const resumeItem = resumeFor(ts, te);
          const nNext = episodeNeighbour(seasonList, ts, te, 1);
          const nPrev = episodeNeighbour(seasonList, ts, te, -1);
          const built: Playback = {
            media,
            stream: { ...best, voice: tr.name },
            streams: fetched,
            alternates: undefined,
            startedAt: resumeItem?.position ?? 0,
            season: ts,
            episode: te,
            episodeTitle: title,
            seasons: seasonList,
            next:
              jumpable && nNext
                ? () => buildEpisode(nNext.season, nNext.episode)
                : undefined,
            prev:
              jumpable && nPrev
                ? () => buildEpisode(nPrev.season, nPrev.episode)
                : undefined,
            jumpTo: jumpable
              ? (js: number, je: number) => buildEpisode(js, je)
              : undefined,
          };
          enrichAlternatesInBackground({
            providerId,
            translation: tr,
            matchUrl,
            allTranslations,
            s: ts,
            e: te,
            mediaId: media.id,
            streamUrl: built.stream.url,
            extraCandidates: options.extraCandidates,
          });
          return built;
        } catch {
          return null;
        }
      };

      /** Search-based episode builder for sources that cannot jump
          directly (embed providers like VidSrc, or playback started
          without provider context): fresh source search for the target
          episode, autopick dub/streams, same Playback shape. This is
          what makes "Следующая серия" and the episode picker exist for
          EVERY series playback, not only jumpable providers. */
      const buildViaSearch = async (
        ts: number,
        te: number,
      ): Promise<Playback | null> => {
        try {
          if (!data) return null;
          /** Shared tail: title lookup (local list first), navigation,
              remembered-source write and the Playback object. */
          const finish = async (
            providerId: string,
            matchUrl: string,
            tr: Translation,
            fetched: StreamLink[],
          ): Promise<Playback> => {
            const best = pickBestStream(fetched, get("default_quality", "1080p"));
            let title: string | undefined =
              ts === effectiveSeason
                ? episodes.find((item) => item.episodeNumber === te)?.name
                : undefined;
            if (!title) {
              try {
                const items = await api.season(tmdbId, ts);
                title =
                  items.find((item) => item.episodeNumber === te)?.name || undefined;
              } catch {
                title = undefined;
              }
            }
            const navNext = episodeNeighbour(seasonList, ts, te, 1);
            const navPrev = episodeNeighbour(seasonList, ts, te, -1);
            if (isTauri()) {
              void api
                .sourceRemember({
                  tmdbId,
                  mediaType: type,
                  provider: providerId,
                  matchUrl,
                  translationUrl: tr.url || null,
                  translationName: tr.name,
                  translationKind: tr.kind,
                  quality: best.quality ?? null,
                })
                .catch(() => undefined);
            }
            return {
              media,
              stream: { ...best, voice: tr.name },
              streams: fetched,
              alternates: undefined,
              startedAt: resumeFor(ts, te)?.position ?? 0,
              season: ts,
              episode: te,
              episodeTitle: title,
              seasons: seasonList,
              next: navNext
                ? () => buildViaSearch(navNext.season, navNext.episode)
                : undefined,
              prev: navPrev
                ? () => buildViaSearch(navPrev.season, navPrev.episode)
                : undefined,
              jumpTo: (js: number, je: number) => buildViaSearch(js, je),
            };
          };

          // Remembered source first: the next episode/jump is almost
          // always served by the provider that played the previous one,
          // so this turns a full multi-provider search into one call.
          if (isTauri()) {
            const memory = await api.sourceFor(tmdbId, type).catch(() => null);
            if (memory?.provider && memory.matchUrl) {
              try {
                const trs = await api
                  .providerTranslations(memory.provider, memory.matchUrl)
                  .catch(() => [] as Translation[]);
                const tr =
                  preferredTranslation(trs) ??
                  matchVoice(trs, memory.translationName ?? undefined) ??
                  pickTranslation(trs) ??
                  (memory.translationUrl
                    ? {
                        id: memory.translationUrl,
                        name: memory.translationName ?? "Озвучка",
                        kind: memory.translationKind ?? "voice",
                        url: memory.translationUrl,
                      }
                    : null);
                if (tr) {
                  const fetched = await fetchStreams(
                    memory.provider,
                    tr.url || memory.matchUrl,
                    ts,
                    te,
                  );
                  if (fetched.length > 0) {
                    return await finish(
                      memory.provider,
                      memory.matchUrl,
                      tr,
                      fetched,
                    );
                  }
                }
              } catch {
                /* stale memory: run the full search below */
              }
            }
          }

          // Direct silent search — NOT runSearch: that helper resets
          // panel state (statuses/streams/selection) and toasts on
          // empty results, which would fire DURING playback when the
          // next-episode prefetch runs in the last 3 minutes.
          const searched = await api
            .providerSearch({
              title: data.title,
              originalTitle: data.originalTitle,
              year: data.year,
              tmdbId: data.id,
              imdbId: data.imdbId,
              mediaType: type,
              season: ts,
              episode: te,
            })
            .catch(() => [] as ProviderStatus[]);
          if (!searched.length) return null;
          const candidates = searched
            .filter((status) => status.ok && status.matches.length > 0)
            .flatMap((status) =>
              status.matches.map((match) => ({
                status,
                match,
                score: scoreStatusMatch(status, match),
              })),
            )
            .sort((a, b) => b.score - a.score);
          // The provider behind the user's chosen dub goes first —
          // otherwise a higher-scored foreign-dub source wins the
          // next episode and the voice silently flips language.
          const prefProviderId =
            usePlayerStore.getState().voicePreference?.providerId ??
            usePlayerStore.getState().playback?.stream.provider;
          if (prefProviderId) {
            candidates.sort(
              (a, b) =>
                Number(b.status.provider === prefProviderId) -
                  Number(a.status.provider === prefProviderId) ||
                b.score - a.score,
            );
          }
          let attempts = 0;
          for (const cand of candidates) {
            if (attempts >= 4) break;
            if (
              (cand.status.provider === "torrserver" ||
                cand.status.provider === "torrentsearch") &&
              !(await checkTorrServer())
            ) {
              continue;
            }
            attempts += 1;
            const trs = await api
              .providerTranslations(cand.status.provider, cand.match.url)
              .catch(() => [] as Translation[]);
            const tr = preferredTranslation(trs) ?? pickTranslation(trs);
            if (!tr) continue;
            const fetched = await fetchStreams(
              cand.status.provider,
              tr.url || cand.match.url,
              ts,
              te,
            );
            if (!fetched.length) continue;
            return await finish(cand.status.provider, cand.match.url, tr, fetched);
          }
          return null;
        } catch {
          return null;
        }
      };

      const nNext = episodeNeighbour(seasonList, s, e, 1);
      const nPrev = episodeNeighbour(seasonList, s, e, -1);

      usePlayerStore.getState().open({
        media,
        stream: currentStream,
        streams: list,
        alternates,
        startedAt: startAt,
        season: isTv ? s : 0,
        episode: isTv ? e : 0,
        episodeTitle,
        seasons: isTv ? seasonList : undefined,
        next:
          isTv && wantsEpisodes && nNext
            ? () =>
                jumpable
                  ? buildEpisode(nNext.season, nNext.episode)
                  : buildViaSearch(nNext.season, nNext.episode)
            : undefined,
        prev:
          isTv && wantsEpisodes && nPrev
            ? () =>
                jumpable
                  ? buildEpisode(nPrev.season, nPrev.episode)
                  : buildViaSearch(nPrev.season, nPrev.episode)
            : undefined,
        jumpTo:
          isTv && wantsEpisodes
            ? (js: number, je: number) =>
                jumpable ? buildEpisode(js, je) : buildViaSearch(js, je)
            : undefined,
      });
      // Player is already open — fill the voice list in the background.
      enrichAlternatesInBackground({
        providerId,
        translation,
        matchUrl,
        allTranslations,
        s,
        e,
        mediaId: media.id,
        streamUrl: currentStream.url,
        extraCandidates: options.extraCandidates,
      });
      // Remember the exact source + dub so the next episode (and a resume
      // from Continue Watching) can skip the multi-second provider search
      // and go straight back to the same working Good match.
      if (isTauri() && providerId && matchUrl) {
        void api
          .sourceRemember({
            tmdbId,
            mediaType: type,
            provider: providerId,
            matchUrl,
            translationUrl: translation?.url ?? null,
            translationName: translation?.name ?? null,
            translationKind: translation?.kind ?? null,
            quality: currentStream.quality ?? null,
          })
          .catch(() => undefined);
      }
    },
    [
      buildMedia,
      effectiveSeason,
      effectiveEpisode,
      resumeFor,
      episodes,
      selectedProvider,
      selectedTranslation,
      selectedMatch,
      translations,
      buildAlternates,
      enrichAlternatesInBackground,
      fetchStreams,
      seasonList,
      tmdbId,
      get,
      unifiedName,
      isTv,
      // buildViaSearch (search-based next/prev/jump fallback) reads these:
      checkTorrServer,
      latestProgress,
    ],
  );

  /** Automatically pick the best source + preferred dub and start playback.
      If the top candidate fails (e.g. VidSrc Turnstile gate), fall through
      to the next-best matches instead of giving up. */
  const openBest = async (
    list: ProviderStatus[],
    s = effectiveSeason,
    e = effectiveEpisode,
    token?: number,
  ): Promise<boolean> => {
    const cancelled = () =>
      token !== undefined && startTokenRef.current !== token;
    // Per-candidate deadlines: a hung provider (Turnstile gate, dead
    // token) used to stall the splash for minutes across up to 4
    // sequential attempts. Invoke cannot be aborted, but racing lets
    // the next candidate start; sequence guards in loadStreams keep a
    // late-finishing loser from overwriting the winner's state.
    const withTimeout = async <T,>(work: Promise<T>, ms: number): Promise<T | null> => {
      let timer: number | undefined;
      try {
        return await Promise.race([
          work,
          new Promise<null>((resolve) => {
            timer = window.setTimeout(() => resolve(null), ms);
          }),
        ]);
      } finally {
        if (timer !== undefined) window.clearTimeout(timer);
      }
    };
    const candidates: { status: ProviderStatus; match: ProviderMatch; score: number }[] = [];
    for (const status of list) {
      if (!status.ok) continue;
      for (const match of status.matches) {
        candidates.push({ status, match, score: scoreStatusMatch(status, match) });
      }
    }
    candidates.sort((a, b) => b.score - a.score);

    let attempts = 0;
    for (const best of candidates) {
      if (attempts >= 4) break;
      // TorrServer is optional: when it is down, quietly skip torrent
      // candidates and let a direct stream play instead of erroring.
      if (
        (best.status.provider === "torrserver" ||
          best.status.provider === "torrentsearch") &&
        !(await checkTorrServer())
      ) {
        continue;
      }
      if (cancelled()) return false;
      attempts += 1;
      setSelectedProvider(best.status.provider);
      setSelectedMatch(best.match);
      setStreamError(null);
      setSourceError(null);
      try {
        const trsOrNull = await withTimeout(
          api.providerTranslations(best.status.provider, best.match.url),
          12000,
        );
        if (cancelled()) return false;
        if (!trsOrNull) continue;
        const trs = trsOrNull;
        setTranslations(trs);
        // Resume with the dub the user actually watched last time
        // (renamed/normalized matching — raw name equality missed
        // formatted labels and fell back to the default dub).
        const tr = preferredTranslation(trs) ?? pickTranslation(trs);
        if (!tr) continue;
        const fetchedOrNull = await withTimeout(
          loadStreams(best.status.provider, best.match, tr, s, e),
          20000,
        );
        if (cancelled()) return false;
        if (!fetchedOrNull?.length) continue;
        const fetched = fetchedOrNull;
        // Other providers' top matches feed the player's voice list in
        // the background — playback itself starts right now.
        const extraCandidates = candidates
          .filter(
            (cand) =>
              cand.status.provider !== best.status.provider &&
              cand.status.provider !== "torrserver" &&
              cand.status.provider !== "torrentsearch",
          )
          .filter(
            (cand, index, arr) =>
              arr.findIndex((item) => item.status.provider === cand.status.provider) ===
              index,
          )
          .slice(0, 6)
          .map((cand) => ({
            providerId: cand.status.provider,
            matchUrl: cand.match.url,
            providerName: cand.status.name,
          }));
        await playStream(pickBestStream(fetched, get("default_quality", "1080p")), fetched, {
          season: s,
          episode: e,
          voiceLabel: voiceLabel(tr.name, tr.kind),
          providerId: best.status.provider,
          translation: tr,
          matchUrl: best.match.url,
          allTranslations: trs,
          startToken: token,
          extraCandidates,
        });
        return true;
      } catch (error) {
        setStreamError(String(error));
        continue;
      }
    }
    return false;
  };

  /** First playable episode of the first season — the only correct target
      for a brand-new viewing session (never whatever is browsed below). */
  const resolveFreshTarget = useCallback(async () => {
    if (!isTv) return { season: 0, episode: 0 };
    const s = firstSeasonNumber;
    let e = 1;
    try {
      const list =
        s === effectiveSeason && episodes.length
          ? episodes
          : await api.season(tmdbId, s);
      e = list[0]?.episodeNumber ?? 1;
    } catch {
      e = 1;
    }
    return { season: s, episode: e };
  }, [isTv, firstSeasonNumber, effectiveSeason, episodes, tmdbId]);

  /** Play a concrete target episode, reusing an already-selected source/dub
      when possible and falling back to search + autopick otherwise. */
  const playTarget = useCallback(
    async (s: number, e: number) => {
      if (!isTauri()) {
        toast("Воспроизведение доступно в приложении", "info", "Запустите XANAX Cinema через Tauri.");
        return;
      }
      // Instant feedback: the splash covers the card while search +
      // autopick run underneath; playback replaces it seamlessly.
      const token = ++startTokenRef.current;
      setStarting(true);
      const cancelled = () => startTokenRef.current !== token;
      try {
      if (isTv) {
        setSeason(s);
        setEpisode(e);
      }
      const isCurrentSelection =
        !isTv || (s === effectiveSeason && e === effectiveEpisode);
      if (isCurrentSelection && streams.length > 0) {
        await playStream(pickBestStream(streams, get("default_quality", "1080p")), streams, {
          season: isTv ? s : undefined,
          episode: isTv ? e : undefined,
          startToken: token,
        });
        return;
      }
      if (selectedProvider && selectedMatch && selectedTranslation) {
        const list = await loadStreams(
          selectedProvider,
          selectedMatch,
          selectedTranslation,
          isTv ? s : undefined,
          isTv ? e : undefined,
        );
        if (cancelled()) return;
        if (list.length > 0) {
          let title: string | undefined;
          if (isTv && s !== effectiveSeason) {
            try {
              const items = await api.season(tmdbId, s);
              title = items.find((item) => item.episodeNumber === e)?.name || undefined;
            } catch {
              title = undefined;
            }
          }
          if (cancelled()) return;
          await playStream(pickBestStream(list, get("default_quality", "1080p")), list, {
            season: isTv ? s : undefined,
            episode: isTv ? e : undefined,
            episodeTitle: title,
            startToken: token,
          });
          return;
        }
        // Selected source/dub yielded nothing for this episode: fall
        // through to search + autopick instead of returning silently
        // (Play appeared dead with the splash simply closing).
      }
      if (cancelled()) return;
      // Remembered source: a title's last working provider/dub often
      // still has the next episode. Trying it first turns episode→episode
      // and Continue Watching resumes from a full multi-provider search
      // (seconds) into one provider call. Any failure falls through to
      // the normal search silently.
      if (isTauri()) {
        const memory = await api.sourceFor(tmdbId, type).catch(() => null);
        if (cancelled()) return;
        if (memory?.provider && memory.matchUrl) {
          try {
            const trs = await api
              .providerTranslations(memory.provider, memory.matchUrl)
              .catch(() => [] as Translation[]);
            const remembered =
              trs.find((t) => t.url && t.url === memory.translationUrl) ??
              matchVoice(trs, memory.translationName ?? undefined);
            const tr: Translation | undefined =
              preferredTranslation(trs) ??
              remembered ??
              pickTranslation(trs) ??
              (memory.translationUrl
                ? {
                    id: memory.translationUrl,
                    name: memory.translationName ?? "Озвучка",
                    kind: memory.translationKind ?? "voice",
                    url: memory.translationUrl,
                  }
                : undefined);
            const list = await fetchStreams(
              memory.provider,
              tr?.url || memory.matchUrl,
              isTv ? s : 0,
              isTv ? e : 0,
            );
            if (cancelled()) return;
            if (list.length > 0) {
              let title: string | undefined;
              if (isTv && s !== effectiveSeason) {
                try {
                  const items = await api.season(tmdbId, s);
                  title =
                    items.find((item) => item.episodeNumber === e)?.name || undefined;
                } catch {
                  title = undefined;
                }
              }
              if (cancelled()) return;
              await playStream(pickBestStream(list, get("default_quality", "1080p")), list, {
                season: isTv ? s : undefined,
                episode: isTv ? e : undefined,
                episodeTitle: title,
                providerId: memory.provider,
                translation: tr,
                matchUrl: memory.matchUrl,
                allTranslations: trs.length ? trs : undefined,
                startToken: token,
              });
              return;
            }
          } catch {
            /* stale memory: fall through to the search below */
          }
        }
      }
      if (cancelled()) return;
      const searched =
        isCurrentSelection && statuses
          ? statuses
          : await runSearch(isTv ? s : undefined, isTv ? e : undefined);
      if (cancelled()) return;
      if (searched && searched.length) {
        const opened = await openBest(
          searched,
          isTv ? s : undefined,
          isTv ? e : undefined,
          token,
        );
        if (opened) return;
      }
      if (cancelled()) return;
      setSourcesOpen(true);
      toast(
        "Автоподбор не нашёл поток",
        "info",
        "Откройте «Источники» в правом верхнем углу или вставьте прямую ссылку.",
      );
      } finally {
        if (startTokenRef.current === token) setStarting(false);
      }
    },
    [
      isTv,
      effectiveSeason,
      effectiveEpisode,
      streams,
      playStream,
      get,
      selectedProvider,
      selectedMatch,
      selectedTranslation,
      loadStreams,
      statuses,
      runSearch,
      openBest,
      tmdbId,
      fetchStreams,
      preferredTranslation,
      pickTranslation,
    ],
  );

  /** Main hero button: resume the latest episode when there is watch
      progress, otherwise start strictly from the first season/episode. */
  const primaryPlay = useCallback(async () => {
    if (!isTv) {
      await playTarget(0, 0);
      return;
    }
    if (continueTarget) {
      await playTarget(continueTarget.season, continueTarget.episode);
      return;
    }
    const fresh = await resolveFreshTarget();
    await playTarget(fresh.season, fresh.episode);
  }, [isTv, continueTarget, resolveFreshTarget, playTarget]);

  /** Explicit play of a browsed episode (episode card ▶ button). */
  const playEpisodeNow = useCallback(
    async (ep: number) => {
      if (!isTv) return;
      await playTarget(effectiveSeason, ep);
    },
    [isTv, effectiveSeason, playTarget],
  );

  // Keep the sources panel glued to its trigger button while the page
  // scrolls: recompute the anchor from the trigger rect on scroll/resize.
  useEffect(() => {
    if (!sourcesOpen) return;
    const updateAnchor = () => {
      const rect = sourcesTriggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setSourcesAnchor({
        top: Math.max(58, rect.bottom + 10),
        right: Math.max(12, window.innerWidth - rect.right),
      });
    };
    updateAnchor();
    const scroller = document.querySelector("main");
    scroller?.addEventListener("scroll", updateAnchor, { passive: true });
    window.addEventListener("resize", updateAnchor);
    return () => {
      scroller?.removeEventListener("scroll", updateAnchor);
      window.removeEventListener("resize", updateAnchor);
    };
  }, [sourcesOpen]);

  // Close the sources dropdown on outside click / Escape.
  useEffect(() => {
    if (!sourcesOpen) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        sourcesPanelRef.current?.contains(target) ||
        sourcesTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setSourcesOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSourcesOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [sourcesOpen]);

  useEffect(() => {
    if (!data || autoStarted.current) return;
    const wantsPlay = params.get("play") === "1";
    const wantsResume = params.get("resume") === "1";
    if (!wantsPlay && !wantsResume) return;
    if (wantsResume && progressQ.loading) return;
    autoStarted.current = true;
    // Consume the one-shot params: without this, pressing Back to this
    // URL remounted Details and auto-played again instead of just
    // opening the page.
    {
      const next = new URLSearchParams(params);
      next.delete("play");
      next.delete("resume");
      if (next.toString() !== params.toString()) {
        setParams(next, { replace: true });
      }
    }

    void (async () => {
      if (!isTv) {
        await playTarget(0, 0);
        return;
      }
      const urlSeason = Number(params.get("season")) || 0;
      const urlEpisode = Number(params.get("episode")) || 0;
      let target: { season: number; episode: number };
      if (wantsResume && continueTarget) {
        target = continueTarget;
      } else if (urlSeason > 0 && urlEpisode > 0) {
        // Explicit deep-link target (resume links, manual URLs).
        target = { season: urlSeason, episode: urlEpisode };
      } else {
        // Fresh "Смотреть" from hero/library = first season, first episode.
        target = await resolveFreshTarget();
      }
      await playTarget(target.season, target.episode);
    })();
  }, [
    data,
    params,
    progressQ.loading,
    continueTarget,
    isTv,
    resolveFreshTarget,
    playTarget,
  ]);

  /* --------------------------------------------------------------- library */
  const saveLibrary = useCallback(
    async (status: string, favorite: boolean) => {
      if (!data) return;
      if (!isTauri()) {
        toast("Библиотека доступна в приложении", "info");
        return;
      }
      try {
        await api.libraryUpsert({
          tmdbId: data.id,
          mediaType: data.mediaType,
          title: data.title,
          poster: data.poster,
          backdrop: data.backdrop,
          year: data.year,
          rating: data.rating,
          status: status as never,
          favorite,
        });
        bump();
        toast("Библиотека обновлена", "success", data.title);
      } catch (error) {
        toast("Не удалось сохранить", "error", String(error));
      }
    },
    [data, bump],
  );

  const removeLibrary = useCallback(async () => {
    if (!data) return;
    try {
      // Also drop watch progress: otherwise the Library page's merged
      // list re-synthesizes this title from progress and the deletion
      // appears to do nothing.
      const results = await Promise.allSettled([
        api.libraryRemove(data.id, data.mediaType),
        api.progressRemove(data.id, data.mediaType),
      ]);
      if (results.every((result) => result.status === "rejected")) {
        throw new Error("Не удалось удалить запись");
      }
      bump();
      toast("Удалено из библиотеки", "info", data.title);
    } catch (error) {
      toast("Не удалось удалить", "error", String(error));
    }
  }, [data, bump]);

  const toggleFavorite = useCallback(() => {
    if (!data) return;
    if (!entry) {
      void saveLibrary("planned", true);
      return;
    }
    void saveLibrary(entry.status, !entry.favorite);
  }, [data, entry, saveLibrary]);

  /* ---------------------------------------------------------------- torrent */
  const addTorrent = useCallback(async () => {
    if (!data) return;
    const link = magnet.trim();
    if (!link.startsWith("magnet:") && !link.startsWith("http")) {
      toast("Нужна magnet-ссылка или HTTP-ссылка", "error");
      return;
    }
    setAddingTorrent(true);
    try {
      const result = await api.torrAdd({ link });
      if (!result.hash) {
        toast(
          "TorrServer не вернул hash",
          "error",
          "Проверьте, что TorrServer запущен, и обновите список вручную.",
        );
        return;
      }
      const url = `torrserv://${result.hash}`;
      const match: ProviderMatch = {
        id: result.hash,
        title: data.title,
        url,
        year: data.year,
        poster: data.poster,
        note: "Добавлено в TorrServer",
      };
      const translation: Translation = {
        id: url,
        name: "TorrServer • Original",
        kind: "original",
        url,
      };
      setSelectedProvider("torrserver");
      setSelectedMatch(match);
      setTranslations([translation]);
      setSelectedTranslation(translation);
      setTorrentOpen(false);
      setMagnet("");
      toast("Торрент добавлен", "success", "Ищем видеофайлы в TorrServer…");
      await loadStreams("torrserver", match, translation);
    } catch (error) {
      toast("Не удалось добавить торрент", "error", String(error));
    } finally {
      setAddingTorrent(false);
    }
  }, [data, magnet, loadStreams]);

  const playDirect = useCallback(() => {
    const url = directUrl.trim();
    if (!url.startsWith("http")) {
      toast("Введите корректную HTTP(S)-ссылку", "error");
      return;
    }
    const link: StreamLink = {
      url,
      quality: "Auto",
      kind: url.includes(".m3u8") ? "hls" : "file",
      provider: "direct",
      voice: "Direct URL",
      headers: [],
      subtitles: [],
      label: null,
      hdr: false,
    };
    setDirectOpen(false);
    playStream(link, [link], { startAt: 0, canNext: false });
  }, [directUrl, playStream]);

  /* ------------------------------------------------------------------- meta */
  const trailer = data?.videos.find(
    (video) => video.site.toLowerCase() === "youtube" && video.kind === "Trailer",
  );
  const recommended = useMemo(() => {
    const seen = new Set<number>();
    return [...(data?.recommendations ?? []), ...(data?.similar ?? [])].filter(
      (item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      },
    );
  }, [data]);

  // Progress bar in the hero reflects the episode the main button will
  // actually play (continue target for series, the movie itself otherwise).
  const heroProgress = isTv
    ? continueTarget
      ? progressMap.get(`${type}:${continueTarget.season}:${continueTarget.episode}`)
      : undefined
    : movieProgress;
  const progressPercent = heroProgress
    ? percent(heroProgress.position, heroProgress.duration)
    : currentProgress
      ? percent(currentProgress.position, currentProgress.duration)
      : 0;

  // Franchise/trilogy parts in release order + the next installment.
  const collectionParts = useMemo(() => {
    const parts = data?.collection?.parts ?? [];
    return [...parts].sort((a, b) => {
      const yearDiff = Number(a.year ?? 0) - Number(b.year ?? 0);
      return yearDiff !== 0 ? yearDiff : a.id - b.id;
    });
  }, [data]);
  const collectionIndex = collectionParts.findIndex((part) => part.id === data?.id);
  const nextPart =
    collectionIndex >= 0 && collectionIndex < collectionParts.length - 1
      ? collectionParts[collectionIndex + 1]
      : null;

  if (detailsQ.loading) {
    return <DetailsSkeleton />;
  }

  if (detailsQ.error || !data) {
    return (
      <div className="mx-auto max-w-3xl px-7 py-16">
        <ErrorState
          title="Не удалось открыть тайтл"
          message={detailsQ.error ?? "TMDB не вернул данные."}
          onRetry={detailsQ.reload}
          action={
            <Button size="sm" variant="soft" onClick={() => navigate("/")}>
              На главную
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[1560px] px-7 pb-20 pt-5">
      <button
        type="button"
        onClick={() => navigate(-1)}
        className="mb-4 flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-3 py-1.5 text-[11px] font-medium text-white/45 transition hover:bg-white/[0.07] hover:text-white/85"
      >
        <ArrowLeft size={12} />
        Назад
      </button>

      <motion.section
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        className="relative overflow-hidden rounded-[30px] border border-white/[0.07] bg-ink-900 shadow-[0_50px_120px_-60px_rgba(0,0,0,1)]"
      >
        <BackdropImage src={data.backdrop || data.poster} title={data.title} />
        <div className="absolute inset-0 bg-gradient-to-r from-ink-950 via-ink-950/82 to-ink-950/45" />
        <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/30 to-transparent" />
        <div className="pointer-events-none absolute -right-20 top-0 h-[420px] w-[420px] rounded-full bg-white/[0.04] blur-[120px]" />

        <div className="relative flex flex-col gap-7 p-7 lg:flex-row lg:items-end lg:p-9">
          <motion.div
            initial={{ opacity: 0, y: 22, rotate: -1.5 }}
            animate={{ opacity: 1, y: 0, rotate: 0 }}
            transition={{ delay: 0.08, duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
            className="w-[190px] shrink-0 overflow-hidden rounded-[22px] shadow-[0_40px_90px_-30px_rgba(0,0,0,1)] ring-1 ring-white/10 sm:w-[218px]"
          >
            <PosterImage
              src={data.poster}
              title={data.title}
              className="aspect-[2/3] w-full"
              rounded="rounded-[22px]"
              eager
            />
          </motion.div>

          <div className="min-w-0 flex-1 pb-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {data.isAnime && (
                <span className="inline-flex items-center gap-1 rounded-full border border-aura-300/25 bg-aura-400/10 px-2 py-1 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-aura-200">
                  <Sparkles size={9} />
                  Аниме
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[9.5px] font-medium uppercase tracking-[0.12em] text-white/45">
                {isTv ? <Tv size={9} /> : <Film size={9} />}
                {isTv ? "Сериал" : "Фильм"}
              </span>
              {data.certification && (
                <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[9.5px] font-semibold text-white/45">
                  {data.certification}
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[9.5px] font-semibold text-white/75">
                <Star size={9} className="fill-white/60 text-white/60" />
                {data.rating > 0 ? data.rating.toFixed(1) : "—"}
                <span className="font-normal text-white/35">
                  ({(data.votes / 1000).toFixed(1)}k)
                </span>
              </span>
            </div>

            <h1 className="mt-3 text-balance font-display text-[clamp(30px,3.6vw,50px)] font-semibold leading-[0.98] tracking-[-0.045em] text-white">
              <span className="metal-text">{data.title}</span>
            </h1>
            {data.originalTitle && data.originalTitle !== data.title && (
              <p className="mt-1.5 text-[12.5px] tracking-wide text-white/35">
                {data.originalTitle}
              </p>
            )}
            {data.tagline && (
              <p className="mt-2 max-w-2xl text-[12px] italic text-mint-200/60">
                «{data.tagline}»
              </p>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11.5px] text-white/45">
              {data.year && (
                <span className="inline-flex items-center gap-1">
                  <CalendarDays size={11} />
                  {data.year}
                </span>
              )}
              {isTv ? (
                <span className="inline-flex items-center gap-1">
                  <Layers size={11} />
                  {data.numberOfSeasons ?? seasonList.length} сез.
                  {data.numberOfEpisodes ? ` • ${data.numberOfEpisodes} серий` : ""}
                </span>
              ) : (
                data.runtime && (
                  <span className="inline-flex items-center gap-1">
                    <Clock3 size={11} />
                    {formatRuntime(data.runtime)}
                  </span>
                )
              )}
              {data.countries.length > 0 && (
                <span className="inline-flex items-center gap-1">
                  <Globe2 size={11} />
                  {data.countries.slice(0, 2).join(", ")}
                </span>
              )}
              <span className="text-white/25">•</span>
              <span className="text-white/35">UA • RU • ENG</span>
            </div>

            {data.genres.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {data.genres.map((genre) => (
                  <span key={genre} className="chip">
                    {genre}
                  </span>
                ))}
              </div>
            )}

            <p className="mt-4 max-w-3xl text-[12.5px] leading-relaxed text-white/55">
              {data.overview || "Описание пока отсутствует в TMDB."}
            </p>

            {heroProgress && (
              <div className="mt-4 flex max-w-md items-center gap-3">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-white/45"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                <span className="text-[10px] tabular-nums text-white/35">
                  {formatTime(heroProgress.position)} / {formatTime(heroProgress.duration)}
                </span>
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-2">
              <Button size="lg" variant="primary" className="px-7" onClick={() => void primaryPlay()}>
                <Play size={16} className="fill-current" />
                {isTv
                  ? continueTarget
                    ? "Продолжить"
                    : "Смотреть"
                  : movieProgress && percent(movieProgress.position, movieProgress.duration) > 2
                    ? "Продолжить"
                    : "Смотреть"}
              </Button>
              {isTv && (
                <span className="text-[10.5px] text-white/35">
                  {continueTarget
                    ? "продолжить с места остановки"
                    : hasAnyProgress
                      ? "сериал просмотрен — сначала с первой серии"
                      : "сначала с первой серии"}
                </span>
              )}

              {trailer && (
                <Button
                  size="lg"
                  variant="glass"
                  onClick={() =>
                    void api.openExternal(`https://www.youtube.com/watch?v=${trailer.key}`)
                  }
                >
                  <Play size={14} />
                  Трейлер
                </Button>
              )}

              <Button
                size="lg"
                variant="glass"
                onClick={toggleFavorite}
                className={cn(entry?.favorite && "text-rose-200")}
              >
                <Heart
                  size={15}
                  className={cn(entry?.favorite && "fill-rose-300 text-rose-300")}
                />
                {entry?.favorite ? "В избранном" : "Избранное"}
              </Button>

              <div ref={sourcesTriggerRef} className="ml-auto">
                <Button
                  size="lg"
                  variant="glass"
                  onClick={() => {
                    if (!sourcesOpen) {
                      const rect =
                        sourcesTriggerRef.current?.getBoundingClientRect();
                      if (rect) {
                        setSourcesAnchor({
                          top: Math.max(58, rect.bottom + 10),
                          right: Math.max(12, window.innerWidth - rect.right),
                        });
                      }
                    }
                    setSourcesOpen((value) => !value);
                  }}
                  className={cn(
                    sourcesOpen && "border-white/20 bg-white/[0.09] text-white",
                  )}
                >
                  <Download size={15} />
                  Источники
                  {selectedTranslation && streams.length > 0 && (
                    <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-white/70" />
                  )}
                </Button>
              </div>

              <GlassSelect
                className="w-[172px]"
                value={entry?.status ?? ""}
                options={
                  entry
                    ? statusOptions
                    : [{ value: "", label: "В библиотеку" }, ...statusOptions]
                }
                onChange={(value) => {
                  if (!value) return;
                  void saveLibrary(value, entry?.favorite ?? false);
                }}
                placeholder="В библиотеку"
              />

              {entry && (
                <Button size="lg" variant="ghost" onClick={() => void removeLibrary()}>
                  <Trash2 size={14} />
                </Button>
              )}
            </div>
          </div>
        </div>
      </motion.section>

      {/* Sources dropdown — fixed to the top-right corner, outside the
          page flow, so the main content stays put underneath. */}
      <AnimatePresence>
        {sourcesOpen && (
          <motion.div
            ref={sourcesPanelRef}
            initial={{ opacity: 0, x: 28 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            style={sourcesAnchor ?? { top: 62, right: 20 }}
            className="fixed z-[130] max-h-[calc(100vh-82px)] w-[min(800px,calc(100vw-2.5rem))] overflow-y-auto rounded-[26px] shadow-[0_40px_120px_-30px_rgba(0,0,0,1)]"
          >
            <SourcePanel
              isTv={isTv}
              season={effectiveSeason}
              episode={effectiveEpisode}
              searching={searching}
              statuses={statuses}
              error={sourceError}
              streamError={streamError}
              onSearch={() => {
                searchCache.current.delete(
                  searchCacheKey(effectiveSeason, effectiveEpisode),
                );
                torrState.current = null;
                void runSearch();
              }}
              onStartTorrServer={() => {
                void (async () => {
                  try {
                    const message = await api.torrserverStart();
                    toast(message, "success");
                    torrState.current = null;
                    searchCache.current.delete(
                      searchCacheKey(effectiveSeason, effectiveEpisode),
                    );
                    await runSearch();
                  } catch (caught) {
                    toast("Не удалось запустить TorrServer", "error", String(caught));
                  }
                })();
              }}
              selectedProvider={selectedProvider}
              selectedMatch={selectedMatch}
              onSelectMatch={(status, match) => void selectMatch(status, match)}
              translations={translations}
              translationsLoading={translationsLoading}
              selectedTranslation={selectedTranslation}
              onSelectTranslation={(translation) => void selectTranslation(translation)}
              unifiedVoices={unifiedVoices}
              unifiedLoading={unifiedLoading}
              unifiedName={unifiedName}
              onCollectUnified={() => void collectUnified()}
              onSelectUnifiedVoice={(voice) => void selectUnifiedVoice(voice)}
              streams={streams}
              streamsLoading={streamsLoading}
              preferredQuality={get("default_quality", "1080p")}
              onPlay={(stream) => {
                setSourcesOpen(false);
                void playStream(stream, streams);
              }}
              onDirect={() => setDirectOpen(true)}
              onTorrent={() => setTorrentOpen(true)}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {data.cast.length > 0 && (
        <section className="mt-7">
          <div className="mb-3 flex items-center gap-2 px-1">
            <Users size={13} className="text-white/35" />
            <h2 className="text-[14px] font-semibold tracking-[-0.02em] text-white/85">
              В ролях
            </h2>
          </div>
          <div
            ref={castScroll.ref}
            {...castScroll.handlers}
            className={cn(
              "row-mask no-scrollbar flex select-none gap-3 overflow-x-auto px-1 pb-2",
              castScroll.dragging ? "cursor-grabbing" : "cursor-grab",
            )}
          >
            {data.cast.slice(0, 18).map((member) => (
              <div
                key={member.id}
                className="glass-soft flex w-[188px] shrink-0 items-center gap-2.5 rounded-2xl p-2.5"
              >
                <AvatarImage src={member.profile} name={member.name} />
                <div className="min-w-0">
                  <p className="truncate text-[11.5px] font-medium text-white/80">
                    {member.name}
                  </p>
                  <p className="truncate text-[9.5px] text-white/32">{member.character}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {data.collection && collectionParts.length > 1 && (
        <section className="mt-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 px-1">
            <div className="flex items-center gap-2">
              <Layers size={14} className="text-white/35" />
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white/90">
                {data.collection.name}
              </h2>
              <span className="rounded-full border border-white/[0.06] bg-white/[0.035] px-2 py-0.5 text-[9.5px] text-white/30">
                {collectionParts.length} части
              </span>
            </div>
            {nextPart && (
              <button
                type="button"
                onClick={() =>
                  navigate(`/title/${nextPart.mediaType}/${nextPart.id}`)
                }
                className="flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.07] px-3.5 py-2 text-[11.5px] font-medium text-white/75 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl transition hover:bg-white/[0.13] hover:text-white active:scale-[0.97]"
                title={nextPart.title}
              >
                <Play size={12} className="fill-current" />
                Следующая часть
                <ArrowRight size={13} />
              </button>
            )}
          </div>
          <div
            ref={collectionScroll.ref}
            {...collectionScroll.handlers}
            className={cn(
              "row-mask no-scrollbar flex select-none gap-4 overflow-x-auto px-1 pb-4 pt-1",
              collectionScroll.dragging ? "cursor-grabbing" : "cursor-grab",
            )}
          >
            {collectionParts.map((part, index) => {
              const isCurrent = part.id === data.id;
              return (
                <div
                  key={`${part.mediaType}-${part.id}`}
                  className={cn(
                    "relative shrink-0 rounded-[20px]",
                    isCurrent && "ring-2 ring-white/70",
                  )}
                >
                  <MediaCard item={part} index={index} />
                  {isCurrent && (
                    <span className="absolute left-2.5 top-2.5 z-10 rounded-full bg-white px-2 py-0.5 text-[8.5px] font-bold uppercase tracking-wider text-ink-950 shadow-[0_4px_14px_rgba(0,0,0,0.45)]">
                      Сейчас
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {isTv && (
        <section className="mt-8">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 px-1">
            <div className="flex items-center gap-2">
              <ListVideo size={14} className="text-white/35" />
              <h2 className="text-[16px] font-semibold tracking-[-0.02em] text-white/90">
                Серии
              </h2>
              {episodes.length > 0 && (
                <span className="rounded-full border border-white/[0.06] bg-white/[0.035] px-2 py-0.5 text-[9.5px] text-white/30">
                  {episodes.length}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <GlassSelect
                className="w-[210px]"
                value={String(effectiveSeason)}
                options={seasonList.map((item) => ({
                  value: String(item.seasonNumber),
                  label: item.name || `Сезон ${item.seasonNumber}`,
                  hint: `${item.episodeCount} серий`,
                }))}
                onChange={(value) => void changeSeason(value)}
              />
              <GlassSelect
                className="w-[250px]"
                value={String(effectiveEpisode)}
                options={episodes.map((item) => ({
                  value: String(item.episodeNumber),
                  label: `Серия ${item.episodeNumber}${
                    item.name ? ` • ${item.name}` : ""
                  }`,
                  hint: [
                    item.runtime ? formatRuntime(item.runtime) : null,
                    progressMap.get(
                      `${type}:${effectiveSeason}:${item.episodeNumber}`,
                    )
                      ? `${Math.round(
                          percent(
                            progressMap.get(
                              `${type}:${effectiveSeason}:${item.episodeNumber}`,
                            )!.position,
                            progressMap.get(
                              `${type}:${effectiveSeason}:${item.episodeNumber}`,
                            )!.duration,
                          ),
                        )}% просмотрено`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" • ") || undefined,
                }))}
                onChange={(value) => changeEpisode(Number(value))}
                placeholder="Выбрать серию"
                disabled={episodes.length === 0}
              />
            </div>
          </div>

          <EpisodeGrid
            season={effectiveSeason}
            episodes={episodes}
            loading={episodesQ.loading}
            error={episodesQ.error}
            onRetry={episodesQ.reload}
            selectedEpisode={effectiveEpisode}
            progressMap={progressMap}
            onSelect={changeEpisode}
            onPlay={(ep) => void playEpisodeNow(ep)}
          />

          {selectedTranslation && streams.length > 0 && (
            <div className="mt-3 flex items-center justify-end">
              <Button
                size="sm"
                variant="soft"
                onClick={() =>
                  playStream(
                    pickBestStream(streams, get("default_quality", "1080p")),
                    streams,
                    { startAt: 0 },
                  )
                }
              >
                <Play size={12} />
                Смотреть эту серию с начала
              </Button>
            </div>
          )}
        </section>
      )}

      {recommended.length > 0 && (
        <div className="mt-9">
          <MediaRow
            title="Рекомендации для вас"
            items={recommended}
            actionLabel="В каталог"
            actionHref={`/catalog?type=${isTv ? "tv" : "movie"}`}
          />
        </div>
      )}

      <div className="mt-8 grid gap-3 lg:grid-cols-3">
        <InfoCard title="Оригинальное название" value={data.originalTitle || data.title} />
        <InfoCard
          title="Статус"
          value={data.status || (isTv ? "Сериал" : "Фильм")}
        />
        <InfoCard
          title="Страны"
          value={data.countries.join(", ") || "Не указаны"}
        />
      </div>

      <AnimatePresence>
        {directOpen && (
          <Modal
            open={directOpen}
            onClose={() => setDirectOpen(false)}
            title="Прямая ссылка"
            subtitle="Вставьте HLS (.m3u8), MP4 или другой прямой поток. Заголовки источника добавить нельзя — для защиты используйте libmpv."
          >
            <input
              value={directUrl}
              onChange={(event) => setDirectUrl(event.target.value)}
              placeholder="https://example.com/stream.m3u8"
              className="field font-mono text-[12px]"
              autoFocus
              onKeyDown={(event) => {
                if (event.key === "Enter") playDirect();
              }}
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDirectOpen(false)}>
                Отмена
              </Button>
              <Button variant="primary" onClick={playDirect} disabled={!directUrl.trim()}>
                <Play size={13} className="fill-current" />
                Смотреть
              </Button>
            </div>
          </Modal>
        )}

        {torrentOpen && (
          <Modal
            open={torrentOpen}
            onClose={() => setTorrentOpen(false)}
            title="Добавить торрент"
            subtitle={`Magnet-ссылка будет добавлена в TorrServer (${get("torrserver_url", "http://127.0.0.1:8090")}) и воспроизведена через mpv.`}
          >
            <textarea
              value={magnet}
              onChange={(event) => setMagnet(event.target.value)}
              placeholder="magnet:?xt=urn:btih:..."
              rows={4}
              className="field resize-none font-mono text-[11.5px] leading-relaxed"
              autoFocus
            />
            <div className="mt-4 flex items-center justify-between gap-3">
              <span className="text-[10.5px] text-white/30">
                4K HDR • выбор файла по качеству
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={() => setTorrentOpen(false)}>
                  Отмена
                </Button>
                <Button
                  variant="primary"
                  onClick={() => void addTorrent()}
                  disabled={addingTorrent || !magnet.trim()}
                >
                  {addingTorrent ? <Spinner size={14} /> : <Magnet size={13} />}
                  Добавить
                </Button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* Portal to body: inside the page's transformed scroller the
          fixed splash loses the stacking war against the mascot (z-40
          at app root) and the mascot peeks over the splash. */}
      {createPortal(
        <AnimatePresence>
          {starting && (
            <StartSplash
              title={data.title}
              subtitle={
                isTv
                  ? `Сезон ${effectiveSeason} • Серия ${effectiveEpisode}`
                  : "Скоро начнём"
              }
              backdrop={data.backdrop}
              onCancel={() => {
                startTokenRef.current += 1;
                setStarting(false);
              }}
            />
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

const START_STEPS = [
  "Ищем источники…",
  "Сравниваем озвучки…",
  "Проверяем потоки…",
  "Подбираем лучшее качество…",
  "Готовим плеер…",
];

/** Apple-style launch splash shown instantly on Play while the source
    search/autopick runs behind it — replaces the dead "card thinks for
    7 seconds" wait. */
function StartSplash({
  title,
  subtitle,
  backdrop,
  onCancel,
}: {
  title: string;
  subtitle: string;
  backdrop?: string | null;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(
      () => setStep((value) => (value + 1) % START_STEPS.length),
      1600,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
      className="fixed inset-0 z-[320] flex flex-col items-center justify-center overflow-hidden bg-ink-950"
    >
      {backdrop && (
        <img
          src={backdrop}
          alt=""
          className="absolute inset-0 h-full w-full scale-110 object-cover opacity-35 blur-2xl"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-ink-950/70 via-ink-950/85 to-ink-950" />
      <div className="absolute left-1/2 top-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.06] blur-[110px]" />
      <div className="relative flex flex-col items-center px-6 text-center">
        <motion.img
          src={logoUrl}
          alt="XANAX Cinema"
          draggable={false}
          initial={{ opacity: 0, scale: 0.82, y: 14 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 22 }}
          className="h-[92px] w-[92px] rounded-[24px] shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)] ring-1 ring-white/10"
        />
        <motion.p
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.12 }}
          className="mt-6 max-w-[520px] truncate text-[19px] font-semibold tracking-[-0.01em] text-white/95"
        >
          {title}
        </motion.p>
        {subtitle && (
          <p className="mt-1.5 text-[12px] text-white/45">{subtitle}</p>
        )}
        <div className="mt-7 h-[3px] w-[190px] overflow-hidden rounded-full bg-white/[0.10]">
          <motion.div
            className="h-full w-[42%] rounded-full bg-white"
            animate={{ x: ["-110%", "260%"] }}
            transition={{ duration: 1.35, repeat: Infinity, ease: "easeInOut" }}
          />
        </div>
        <div className="relative mt-4 h-5">
          <AnimatePresence mode="wait">
            <motion.p
              key={step}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.3 }}
              className="text-[11px] uppercase tracking-[0.22em] text-white/45"
            >
              {START_STEPS[step]}
            </motion.p>
          </AnimatePresence>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="mt-8 rounded-full border border-white/[0.14] bg-white/[0.06] px-5 py-2 text-[12px] font-medium text-white/70 backdrop-blur transition hover:bg-white/[0.12] hover:text-white active:scale-[0.97]"
        >
          Отмена
        </button>
      </div>
    </motion.div>
  );
}

function InfoCard({ title, value }: { title: string; value: string }) {
  return (
    <div className="glass-soft rounded-2xl px-4 py-3">
      <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/25">
        {title}
      </p>
      <p className="mt-1.5 line-clamp-2 text-[12px] text-white/70">{value}</p>
    </div>
  );
}

function DetailsSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[1560px] px-7 pb-20 pt-5">
      <Skeleton className="mb-4 h-7 w-20 rounded-full" />
      <div className="relative overflow-hidden rounded-[30px] border border-white/[0.06] p-7 lg:p-9">
        <Skeleton className="absolute inset-0 rounded-[30px]" />
        <div className="relative flex flex-col gap-7 lg:flex-row lg:items-end">
          <Skeleton className="aspect-[2/3] w-[190px] shrink-0 rounded-[22px] sm:w-[218px]" />
          <div className="flex-1 space-y-4 pb-2">
            <Skeleton className="h-3 w-44" />
            <Skeleton className="h-12 w-3/5" />
            <Skeleton className="h-3 w-72" />
            <Skeleton className="h-3 w-full max-w-2xl" />
            <Skeleton className="h-3 w-4/5 max-w-xl" />
            <div className="flex gap-2 pt-3">
              <Skeleton className="h-12 w-32 rounded-2xl" />
              <Skeleton className="h-12 w-32 rounded-2xl" />
            </div>
          </div>
        </div>
      </div>
      <div className="mt-8 flex items-center gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-9 w-52 rounded-2xl" />
      </div>
      <div className="mt-3 grid gap-2.5 xl:grid-cols-2">
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-[112px] w-full rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
