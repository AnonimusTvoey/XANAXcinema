export type MediaType = "movie" | "tv";

export interface MediaItem {
  id: number;
  mediaType: MediaType;
  title: string;
  originalTitle: string;
  overview: string;
  poster?: string | null;
  backdrop?: string | null;
  year?: string | null;
  rating: number;
  isAnime: boolean;
  popularity: number;
  /** TMDB genre ids (search filtering happens in Rust; optional here). */
  genreIds?: number[];
  /** IMDb id (only populated on details-derived items) — keys IntroDB lookups. */
  imdbId?: string | null;
}

export interface HomeFeed {
  trending: MediaItem[];
  popularUa: MediaItem[];
  fresh: MediaItem[];
  anime: MediaItem[];
  topRated: MediaItem[];
}

export interface PageResult {
  items: MediaItem[];
  page: number;
  totalPages: number;
  totalResults: number;
}

export interface SeasonSummary {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  poster?: string | null;
  airDate?: string | null;
  overview: string;
}

export interface VideoEntry {
  key: string;
  name: string;
  site: string;
  kind: string;
  official: boolean;
}

export interface CastMember {
  id: number;
  name: string;
  character: string;
  profile?: string | null;
}

export interface CollectionInfo {
  id: number;
  name: string;
  parts: MediaItem[];
}

export interface TitleDetails {
  id: number;
  mediaType: MediaType;
  title: string;
  originalTitle: string;
  overview: string;
  tagline: string;
  poster?: string | null;
  backdrop?: string | null;
  year?: string | null;
  runtime?: number | null;
  rating: number;
  votes: number;
  genres: string[];
  countries: string[];
  status: string;
  seasons: SeasonSummary[];
  videos: VideoEntry[];
  cast: CastMember[];
  recommendations: MediaItem[];
  similar: MediaItem[];
  numberOfSeasons?: number | null;
  numberOfEpisodes?: number | null;
  certification?: string | null;
  isAnime: boolean;
  homepage?: string | null;
  imdbId?: string | null;
  /** Franchise/trilogy this movie belongs to (TMDB collection), if any. */
  collection?: CollectionInfo | null;
}

export interface Episode {
  seasonNumber: number;
  episodeNumber: number;
  name: string;
  overview: string;
  still?: string | null;
  airDate?: string | null;
  runtime?: number | null;
  rating: number;
}

export interface ProviderMatch {
  id: string;
  title: string;
  url: string;
  year?: string | null;
  poster?: string | null;
  note?: string | null;
}

export interface ProviderStatus {
  provider: string;
  name: string;
  accent: string;
  ok: boolean;
  error?: string | null;
  matches: ProviderMatch[];
  disabled?: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  accent: string;
  description: string;
  enabled: boolean;
}

export interface Translation {
  id: string;
  name: string;
  kind: "voice" | "sub" | "original" | string;
  url: string;
}

/** One dub merged across every source that carries it. */
export interface UnifiedVoiceOption {
  providerId: string;
  providerName: string;
  matchUrl: string;
  matchTitle: string;
  translation: Translation;
}

export interface UnifiedVoice {
  /** Normalized voice key (lowercase, punctuation stripped). */
  key: string;
  name: string;
  kind: string;
  options: UnifiedVoiceOption[];
}

export interface StreamHeader {
  name: string;
  value: string;
}

export interface SubtitleTrack {
  url: string;
  label: string;
  lang?: string | null;
}

export interface StreamLink {
  url: string;
  quality: string;
  kind: string;
  provider: string;
  voice: string;
  headers: StreamHeader[];
  subtitles: SubtitleTrack[];
  label?: string | null;
  hdr: boolean;
  /** Provider-supplied intro/outro timings (AniLibria metadata). */
  introStart?: number | null;
  introEnd?: number | null;
  outroStart?: number | null;
  outroEnd?: number | null;
}

export interface LibraryEntry {
  id: number;
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  poster?: string | null;
  backdrop?: string | null;
  year?: string | null;
  rating?: number | null;
  status: LibraryStatus;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export type LibraryStatus =
  | "watching"
  | "planned"
  | "completed"
  | "dropped";

export interface LibraryStats {
  watching: number;
  planned: number;
  completed: number;
  dropped: number;
  favorites: number;
  total: number;
}

export interface LibraryInput {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  poster?: string | null;
  backdrop?: string | null;
  year?: string | null;
  rating?: number | null;
  status: LibraryStatus;
  favorite: boolean;
}

export interface ProgressEntry {
  tmdbId: number;
  mediaType: MediaType;
  season: number;
  episode: number;
  position: number;
  duration: number;
  title: string;
  poster?: string | null;
  backdrop?: string | null;
  episodeTitle?: string | null;
  voice?: string | null;
  updatedAt: string;
}

export interface ProgressInput {
  tmdbId: number;
  mediaType: MediaType;
  season: number;
  episode: number;
  position: number;
  duration: number;
  title: string;
  poster?: string | null;
  backdrop?: string | null;
  episodeTitle?: string | null;
  voice?: string | null;
}

/** Last provider/translation a title was played from, so episode→episode
    and resume can jump straight to the same source. */
export interface SourceMemory {
  tmdbId: number;
  mediaType: MediaType;
  provider: string;
  matchUrl: string;
  translationUrl?: string | null;
  translationName?: string | null;
  translationKind?: string | null;
  quality?: string | null;
  updatedAt: string;
}

export interface SourceInput {
  tmdbId: number;
  mediaType: MediaType;
  provider: string;
  matchUrl: string;
  translationUrl?: string | null;
  translationName?: string | null;
  translationKind?: string | null;
  quality?: string | null;
}
export interface TorrentFile {  id: number;
  path: string;
  length: number;
  quality: string;
}

export interface TorrentInfo {
  hash: string;
  title: string;
  name?: string | null;
  size: number;
  stat: number;
  link?: string | null;
  files: TorrentFile[];
}

export interface MpvAvailability {
  available: boolean;
  path?: string | null;
  error?: string | null;
}

export interface AppInfo {
  version: string;
  identifier: string;
  dataDir: string;
  cacheDir: string;
  mpv: MpvAvailability;
  providers: ProviderInfo[];
  platform: string;
}

export interface PlayerState {
  ready: boolean;
  time: number;
  duration: number;
  paused: boolean;
  buffering: boolean;
  volume: number;
  muted: boolean;
  speed: number;
  audioTracks: PlayerTrack[];
  subTracks: PlayerTrack[];
  audioId?: number | null;
  subId?: number | null;
  eof: boolean;
  title?: string | null;
  videoWidth: number;
  videoHeight: number;
  hwdec?: string | null;
  cacheSecs: number;
  chapters: { time: number; title: string }[];
}

export interface PlayerTrack {
  id: number;
  kind: string;
  title: string;
  lang?: string | null;
  selected: boolean;
  external: boolean;
}

export interface HealthItem {
  name: string;
  url: string;
  status?: number | null;
  ok: boolean;
  ms: number;
  detail: string;
}

export interface SkipInterval {
  kind: string;
  start: number;
  end: number;
  /** Reference episode length (sec) of the AniSkip submission these
      timings belong to — used to scale them to our actual stream
      duration and reject groups from a different cut. */
  episodeLength?: number;
}

export interface Playback {
  media: MediaItem;
  stream: StreamLink;
  streams?: StreamLink[];
  /** Best stream of each other dub translation (for in-player voice switching). */
  alternates?: StreamLink[];
  startedAt?: number;
  season?: number;
  episode?: number;
  episodeTitle?: string;
  /** All seasons of the title — powers the in-player season/episode picker. */
  seasons?: SeasonSummary[];
  next?: () => Promise<Playback | null>;
  prev?: () => Promise<Playback | null>;
  /** Open an arbitrary episode of the same title/source/translation. */
  jumpTo?: (season: number, episode: number) => Promise<Playback | null>;
}
