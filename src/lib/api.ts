import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  AppInfo,
  Episode,
  HomeFeed,
  LibraryEntry,
  LibraryInput,
  LibraryStats,
  MediaItem,
  MpvAvailability,
  PageResult,
  HealthItem,
  Playback,
  PlayerState,
  SkipInterval,
  ProgressEntry,
  ProgressInput,
  ProviderInfo,
  ProviderStatus,
  SourceInput,
  SourceMemory,
  StreamHeader,
  StreamLink,
  SubtitleTrack,
  TitleDetails,
  TorrentInfo,
  Translation,
} from "./types";

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    if (typeof error === "string") {
      const wrapped = new Error(error);
      // Many call sites use String(error); keep it equal to the message
      // instead of the default "Error: <message>".
      Object.defineProperty(wrapped, "toString", { value: () => error });
      throw wrapped;
    }
    if (error instanceof Error) throw error;
    throw new Error(String(error));
  }
}

export const api = {
  /* settings */
  settingsAll: () => call<Record<string, string>>("settings_all"),
  settingsSet: (key: string, value: string) =>
    call<void>("settings_set", { key, value }),
  settingsSetMany: (values: Record<string, string>) =>
    call<void>("settings_set_many", { values }),
  appInfo: () => call<AppInfo>("app_info"),
  tmdbTest: (key?: string) => call<string>("tmdb_test", { key }),
  torrTest: (url?: string) => call<string>("torr_test", { url }),
  providerList: () => call<ProviderInfo[]>("provider_list"),

  /* TMDB */
  home: () => call<HomeFeed>("tmdb_home"),
  discover: (payload: {
    mediaType: string;
    query?: string;
    genre?: string;
    year?: string;
    minRating?: number;
    sort?: string;
    page?: number;
  }) => call<PageResult>("tmdb_discover", { payload }),
  details: (mediaType: string, id: number) =>
    call<TitleDetails>("tmdb_details", { payload: { mediaType, id } }),
  season: (tvId: number, season: number) =>
    call<Episode[]>("tmdb_season", { payload: { tvId, season } }),
  genres: (mediaType: string) =>
    call<Array<{ id: number; name: string }>>("tmdb_genres", { mediaType }),
  trending: (window: "day" | "week" = "week") =>
    call<MediaItem[]>("tmdb_trending", { window }),

  /* providers */
  providerSearch: (payload: {
    title: string;
    originalTitle?: string;
    year?: string | null;
    tmdbId?: number;
    imdbId?: string | null;
    mediaType: string;
    season?: number;
    episode?: number;
  }) => call<ProviderStatus[]>("provider_search", { payload }),
  providerTranslations: (provider: string, url: string) =>
    call<Translation[]>("provider_translations", { payload: { provider, url } }),
  providerStreams: (payload: {
    provider: string;
    url: string;
    season?: number;
    episode?: number;
  }) => call<StreamLink[]>("provider_streams", { payload }),

  /* TorrServer */
  torrList: (url?: string) => call<TorrentInfo[]>("torr_list", { url }),
  torrAdd: (payload: { link: string; url?: string }) =>
    call<{ hash?: string | null; response: unknown }>("torr_add", { payload }),
  torrStream: (hash: string, fileId?: number) =>
    call<string>("torr_stream", { hash, fileId }),

  /* library */
  libraryList: (status?: string, favorites?: boolean) =>
    call<LibraryEntry[]>("library_list", { status, favorites }),
  libraryGet: (tmdbId: number, mediaType: string) =>
    call<LibraryEntry | null>("library_get", { tmdbId, mediaType }),
  libraryUpsert: (payload: LibraryInput) =>
    call<LibraryEntry>("library_upsert", { payload }),
  libraryRemove: (tmdbId: number, mediaType: string) =>
    call<void>("library_remove", { tmdbId, mediaType }),
  libraryStats: () => call<LibraryStats>("library_stats"),

  /* progress */
  progressUpsert: (payload: ProgressInput) =>
    call<void>("progress_upsert", { payload }),
  continueWatching: () => call<ProgressEntry[]>("progress_continue"),
  progressGet: (payload: {
    tmdbId: number;
    mediaType: string;
    season?: number;
    episode?: number;
  }) => call<ProgressEntry | null>("progress_get", { payload }),
  progressForTitle: (tmdbId: number, mediaType: string) =>
    call<ProgressEntry[]>("progress_for_title", {
      payload: { tmdbId, mediaType },
    }),
  progressRemove: (tmdbId: number, mediaType: string) =>
    call<void>("progress_remove", { tmdbId, mediaType }),
  historyClear: () => call<void>("history_clear"),

  /* sources */
  sourceFor: (tmdbId: number, mediaType: string) =>
    call<SourceMemory | null>("source_for", {
      payload: { tmdbId, mediaType },
    }),
  sourceRemember: (payload: SourceInput) =>
    call<void>("source_remember", { payload }),
  sourceForget: (tmdbId: number, mediaType: string) =>
    call<void>("source_forget", { tmdbId, mediaType }),

  /* native player */
  playerProbe: () => call<MpvAvailability>("player_probe"),
  cursorOverPlayer: () => call<boolean>("win_cursor_over_player"),
  playerInit: (bounds: { x: number; y: number; width: number; height: number }) =>
    call<MpvAvailability>("player_init", { bounds }),
  playerDestroy: () => call<void>("player_destroy"),
  playerLoad: (payload: {
    url: string;
    headers?: StreamHeader[];
    start?: number;
    subtitles?: SubtitleTrack[];
  }) => call<void>("player_load", { payload }),
  playerPause: (paused: boolean) => call<void>("player_pause", { paused }),
  playerTogglePause: () => call<boolean>("player_toggle_pause"),
  playerSeek: (seconds: number) => call<void>("player_seek", { seconds }),
  playerVolume: (volume: number) => call<void>("player_volume", { volume }),
  playerMute: (muted: boolean) => call<void>("player_mute", { muted }),
  playerSpeed: (speed: number) => call<void>("player_speed", { speed }),
  playerTrack: (kind: "audio" | "sub", id: number) =>
    call<void>("player_track", { kind, id }),
  playerSetBounds: (bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => call<void>("player_set_bounds", { bounds }),
  playerState: () => call<PlayerState>("player_state"),
  playerStop: () => call<void>("player_stop"),
  playerUpscale: (mode: string) => call<string>("player_upscale", { mode }),
  playerNight: (enabled: boolean) => call<void>("player_night", { enabled }),
  playerSubStyle: (payload: { size: number; color: string; backface: string; delay: number }) =>
    call<void>("player_sub_style", { payload }),
  playerSubLoad: (path: string) => call<void>("player_sub_load", { path }),
  updateDownload: (url: string) => call<string>("update_download", { url }),
  updateApply: (pending: string) => call<void>("update_apply", { pending }),
  updateRunInstaller: (path: string) => call<void>("update_run_installer", { path }),
  torrserverStart: () => call<string>("torrserver_start"),
  skipTimes: (payload: {
    title: string;
    originalTitle?: string;
    episode: number;
    season?: number;
    duration?: number;
  }) => call<SkipInterval[]>("skip_times", { payload }),
  skipIntroDb: (payload: {
    imdbId: string;
    season?: number;
    episode?: number;
    isMovie?: boolean;
  }) => call<SkipInterval[]>("skip_introdb", { payload }),
  healthCheck: () => call<HealthItem[]>("health_check"), // pre-flight monitor

  /* window */
  winMinimize: () => call<void>("win_minimize"),
  winToggleMaximize: () => call<boolean>("win_toggle_maximize"),
  winClose: () => call<void>("win_close"),
  winSetFullscreen: (fullscreen: boolean) =>
    call<void>("win_set_fullscreen", { fullscreen }),
  winIsMaximized: () => call<boolean>("win_is_maximized"),
  appQuit: () => call<void>("app_quit"),

  /* cache */
  cacheSize: () => call<number>("cache_size"),
  cacheClear: () => call<number>("cache_clear"),

  openExternal: async (url: string) => {
    try {
      await openUrl(url);
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  },
};

export type { Playback };
