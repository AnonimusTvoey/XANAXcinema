import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { Transition } from "framer-motion";
import type { LibraryStatus } from "./types";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const spring: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 34,
  mass: 0.8,
};

export const softSpring: Transition = {
  type: "spring",
  stiffness: 180,
  damping: 26,
  mass: 0.9,
};

export const snappySpring: Transition = {
  type: "spring",
  stiffness: 620,
  damping: 38,
  mass: 0.6,
};

/** Single shared tween for width-driven panes (sidebar + titlebar logo).
    Using one easing/duration everywhere prevents the delayed second settle
    that two independent springs (plus delayed labels) used to cause. */
export const paneTransition: Transition = {
  duration: 0.28,
  ease: [0.22, 1, 0.36, 1],
};

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Russian pluralization: pick the correct noun form for a count. */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.floor(n));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export function formatRuntime(minutes?: number | null): string {
  if (!minutes || minutes <= 0) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h <= 0) return `${m} мин`;
  if (m <= 0) return `${h} ч`;
  return `${h} ч ${m} мин`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Б";
  const units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, index);
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function percent(value: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.min(100, Math.max(0, (value / total) * 100));
}

export function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash);
}

export function fallbackGradient(title: string): string {
  const hash = hashString(title || "xanax");
  const hue = hash % 360;
  return `linear-gradient(145deg, hsl(${hue} 45% 22%), hsl(${(hue + 52) % 360} 52% 12%) 55%, #070a10)`;
}

export function initials(title: string): string {
  return title
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join("");
}

export function episodeCode(season: number, episode: number): string {
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

export interface SeasonLike {
  seasonNumber: number;
  episodeCount: number;
}

/** Next/previous playable episode across season boundaries.
    Returns null at the very first episode (dir -1) or after the finale
    of the last season (dir 1). Episode numbers are assumed contiguous
    from 1 within each season, matching TMDB season summaries. */
export function episodeNeighbour(
  seasons: SeasonLike[],
  season: number,
  episode: number,
  dir: 1 | -1,
): { season: number; episode: number } | null {
  const ordered = [...seasons]
    .filter((item) => item.seasonNumber > 0 && item.episodeCount > 0)
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
  if (!ordered.length) return null;
  if (dir === 1) {
    const current = ordered.find((item) => item.seasonNumber === season);
    if (current && episode < current.episodeCount) {
      return { season, episode: episode + 1 };
    }
    const later = ordered.find((item) => item.seasonNumber > season);
    return later ? { season: later.seasonNumber, episode: 1 } : null;
  }
  if (episode > 1) return { season, episode: episode - 1 };
  const earlier = [...ordered]
    .reverse()
    .find((item) => item.seasonNumber < season);
  return earlier
    ? { season: earlier.seasonNumber, episode: earlier.episodeCount }
    : null;
}

export function normalizeSearch(value: string): string {
  return value.trim().toLowerCase();
}

export const statusMeta: Record<
  LibraryStatus,
  { label: string; short: string; color: string; dot: string }
> = {
  watching: {
    label: "Смотрю",
    short: "Смотрю",
    color: "text-mint-300",
    dot: "bg-mint-300",
  },
  planned: {
    label: "В планах",
    short: "В планах",
    color: "text-sky2-300",
    dot: "bg-sky2-300",
  },
  completed: {
    label: "Просмотрено",
    short: "Готово",
    color: "text-aura-300",
    dot: "bg-aura-300",
  },
  dropped: {
    label: "Брошено",
    short: "Брошено",
    color: "text-rose-300",
    dot: "bg-rose-300",
  },
};

export const qualityRank: Record<string, number> = {
  "4K": 5,
  "1440p": 4,
  "1080p": 3,
  "720p": 2,
  "480p": 1,
  Auto: 0,
};

export function pickQuality(streams: string[], preferred: string): string {
  if (!streams.length) return "";
  if (preferred && streams.includes(preferred)) return preferred;
  const sorted = [...streams].sort(
    (a, b) => (qualityRank[b] ?? 0) - (qualityRank[a] ?? 0),
  );
  return sorted[0];
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

/* ---------------------------------------------------------- voice naming
   Provider voice names are raw studio tags («ТВ3», «Universal Russia»,
   «Eng.Original», «delete»). Users should read «whose dub is this and
   in which language», so detection + display live in one place. */

export type VoiceLang = "uk" | "ru" | "original" | "sub" | "voice";

const KNOWN_STUDIOS: { match: RegExp; lang: VoiceLang; display: string }[] = [
  { match: /тв[- ]?3|tv[- ]?3/, lang: "ru", display: "ТВ-3" },
  { match: /universal\s*russia/, lang: "ru", display: "Universal Russia" },
  { match: /anilibria/, lang: "ru", display: "AniLibria" },
  { match: /anidub/, lang: "ru", display: "AniDUB" },
  { match: /lostfilm/, lang: "ru", display: "LostFilm" },
  { match: /baibako/, lang: "ru", display: "BaibaKo" },
  { match: /tvshows/, lang: "ru", display: "TVShows" },
  { match: /кубик/, lang: "ru", display: "Кубик в кубе" },
  { match: /jaskier/, lang: "ru", display: "Jaskier" },
  { match: /red\s*head/, lang: "ru", display: "Red Head Sound" },
  { match: /alexfilm/, lang: "ru", display: "AlexFilm" },
  { match: /cold\s*film/, lang: "uk", display: "Cold Film" },
  { match: /goblin|гоблін|гоблин/, lang: "uk", display: "Goblin" },
  { match: /гуртом/, lang: "uk", display: "Гуртом" },
  { match: /hdrezka|хдрезка/, lang: "voice", display: "HDRezka" },
  { match: /gidonline|гідонлайн|гидонлайн/, lang: "voice", display: "ГидОнлайн" },
];

export function voiceLang(name: string, kind?: string): VoiceLang {
  const text = `${name ?? ""} ${kind ?? ""}`.toLowerCase();
  if (kind === "sub" || /субтитр|subtitle|caption|forced/.test(text)) return "sub";
  if (kind === "original" || /оригин|original|\beng\b|english/.test(text)) return "original";
  if (/україн|украин|ukrainian/.test(text)) return "uk";
  if (/рус|російськ|russia|russian/.test(text)) return "ru";
  for (const studio of KNOWN_STUDIOS) {
    if (studio.match.test(text) && studio.lang !== "voice") return studio.lang;
  }
  return "voice";
}

function cleanVoiceName(name: string): string {
  return (name ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(дубляж|озвучка|озвучування|voice|dub)\s*[:•-]?\s*/i, "")
    .replace(/\s+delete$/i, "")
    .trim();
}

export function voiceLabel(name: string, kind?: string): string {
  const cleaned = cleanVoiceName(name);
  if (!cleaned) return "Без названия";
  const lang = voiceLang(cleaned, kind);
  const text = cleaned.toLowerCase();

  if (lang === "original") {
    if (/commentar|коммент/.test(text)) return "Оригинал с комментариями (EN)";
    if (/^(eng|en|english)?\.?\s*(original|orig|оригін\w*|оригинал\w*)\s*$/i.test(cleaned)) {
      return "Оригинал (EN)";
    }
    return cleaned;
  }

  if (lang === "sub") {
    const tag = /eng|англ/.test(text)
      ? "EN"
      : /укр|ukr/.test(text)
        ? "UA"
        : /рус|rus/.test(text)
          ? "RU"
          : "";
    const generic = /^(субтитр\w*|subtitle|caption)/i.test(cleaned);
    return generic
      ? `Субтитры${tag ? ` ${tag}` : ""}`
      : `Субтитры${tag ? ` ${tag}` : ""} • ${cleaned}`;
  }

  const studio =
    KNOWN_STUDIOS.find((entry) => entry.match.test(text))?.display ?? cleaned;

  if (lang === "ru") {
    if (/^(русск|російськ)/i.test(cleaned)) return cleaned;
    return `Русская озвучка • ${studio}`;
  }
  if (lang === "uk") {
    if (/^(українськ|украинск)/i.test(cleaned)) return cleaned;
    return `Украинская озвучка • ${studio}`;
  }
  return cleaned;
}
