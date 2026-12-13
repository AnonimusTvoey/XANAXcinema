import type {
  ProviderMatch,
  ProviderStatus,
  StreamLink,
  Translation,
  UnifiedVoice,
} from "../../lib/types";
import { cn, qualityRank, voiceLabel } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { Skeleton } from "../ui/Skeleton";
import {
  AlertCircle,
  Check,
  ChevronRight,
  Download,
  ExternalLink,
  Link2,
  Magnet,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Subtitles,
  Volume2,
} from "lucide-react";
import { api } from "../../lib/api";

interface SourcePanelProps {
  isTv: boolean;
  season: number;
  episode: number;
  searching: boolean;
  statuses: ProviderStatus[] | null;
  error?: string | null;
  streamError?: string | null;
  onSearch: () => void;
  selectedProvider: string | null;
  selectedMatch: ProviderMatch | null;
  onSelectMatch: (status: ProviderStatus, match: ProviderMatch) => void;
  translations: Translation[];
  translationsLoading: boolean;
  selectedTranslation: Translation | null;
  onSelectTranslation: (translation: Translation) => void;
  /** Merged all-source dub list (null until collected). */
  unifiedVoices?: UnifiedVoice[] | null;
  unifiedLoading?: boolean;
  unifiedName?: string | null;
  onCollectUnified?: () => void;
  onSelectUnifiedVoice?: (voice: UnifiedVoice) => void;
  streams: StreamLink[];
  streamsLoading: boolean;
  preferredQuality: string;
  onPlay: (stream: StreamLink) => void;
  onDirect: () => void;
  onTorrent: () => void;
  /** Start the local TorrServer (shown on torrserver/torrentsearch cards when it is down). */
  onStartTorrServer?: () => void;
}

const kindLabel: Record<string, string> = {
  voice: "Озвучка",
  sub: "Субтитры",
  original: "Оригинал",
};

export function SourcePanel({
  isTv,
  season,
  episode,
  searching,
  statuses,
  error,
  streamError,
  onSearch,
  selectedProvider,
  selectedMatch,
  onSelectMatch,
  translations,
  translationsLoading,
  selectedTranslation,
  onSelectTranslation,
  unifiedVoices = null,
  unifiedLoading = false,
  unifiedName = null,
  onCollectUnified,
  onSelectUnifiedVoice,
  streams,
  streamsLoading,
  preferredQuality,
  onPlay,
  onDirect,
  onTorrent,
  onStartTorrServer,
}: SourcePanelProps) {
  const totalMatches =
    statuses?.reduce((total, status) => total + status.matches.length, 0) ?? 0;

  return (
    <section className="glass relative overflow-hidden rounded-[26px] p-6">
      <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-mint-400/[0.06] blur-3xl" />

      <div className="relative flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-mint-300/70">
            <Download size={11} />
            Источники
          </div>
          <h2 className="mt-1.5 text-[20px] font-semibold tracking-[-0.03em] text-white">
            Выберите источник и озвучку
          </h2>
          <p className="mt-1 text-[11.5px] text-white/38">
            {isTv
              ? `Сезон ${season} • серия ${episode} • UA / RU / оригинал`
              : "Фильм • UA / RU / оригинал"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="soft" onClick={onDirect}>
            <Link2 size={12} />
            Прямая ссылка
          </Button>
          <Button size="sm" variant="soft" onClick={onTorrent}>
            <Magnet size={12} />
            Торрент
          </Button>
          <Button size="sm" variant="glass" onClick={onSearch} disabled={searching}>
            <RefreshCw size={12} className={cn(searching && "animate-spin")} />
            {statuses ? "Обновить" : "Найти источники"}
          </Button>
        </div>
      </div>

      <div className="relative mt-4 flex flex-wrap items-center gap-1.5">
        <Step index={1} label="Источник" done={Boolean(selectedMatch)} />
        <ChevronRight size={11} className="text-white/15" />
        <Step index={2} label="Озвучка" done={Boolean(selectedTranslation)} />
        <ChevronRight size={11} className="text-white/15" />
        <Step index={3} label="Поток" done={streams.length > 0} />
        {statuses && (
          <span className="ml-auto rounded-full border border-white/[0.07] bg-white/[0.03] px-2 py-1 text-[9.5px] text-white/35">
            {totalMatches} совпадений
          </span>
        )}
      </div>

      {error && (
        <div className="relative mt-4 flex items-start gap-2 rounded-2xl border border-rose-300/20 bg-rose-400/[0.07] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-rose-200/85">
          <AlertCircle size={13} className="mt-0.5 shrink-0" />
          {error}
        </div>
      )}

      {!statuses && !searching && (
        <div className="relative mt-5 rounded-2xl border border-dashed border-white/[0.09] bg-white/[0.015] px-6 py-8 text-center">
          <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl border border-white/[0.08] bg-white/[0.04] text-mint-200/70">
            <Search size={18} />
          </div>
          <p className="mt-3 text-[13px] font-medium text-white/75">
            Соберём доступные озвучки и качества
          </p>
          <p className="mx-auto mt-1 max-w-md text-[11.5px] leading-relaxed text-white/35">
            Поиск идёт сразу по всем подключённым источникам. Выберите источник,
            затем озвучку — или соберите все озвучки одним списком ниже.
          </p>
          <Button className="mt-4" size="sm" variant="primary" onClick={onSearch}>
            <Search size={12} />
            Найти источники
          </Button>
        </div>
      )}

      {searching && (
        <div className="relative mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="rounded-2xl border border-white/[0.06] p-4">
              <div className="flex items-center gap-2">
                <Skeleton className="h-2 w-2 rounded-full" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="mt-4 h-10 w-full rounded-xl" />
              <Skeleton className="mt-2 h-10 w-full rounded-xl" />
            </div>
          ))}
        </div>
      )}

      {statuses && (
        <div className="relative mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {statuses.map((status) => {
            const active = selectedProvider === status.provider;
            return (
              <div
                key={status.provider}
                className={cn(
                  "rounded-2xl border p-3.5 transition-colors",
                  active
                    ? "border-white/[0.16] bg-white/[0.055]"
                    : "border-white/[0.065] bg-white/[0.02]",
                )}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: status.accent,
                      boxShadow: `0 0 10px ${status.accent}88`,
                    }}
                  />
                  <span className="truncate text-[12px] font-semibold text-white/85">
                    {status.name}
                  </span>
                  <span
                    className={cn(
                      "ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-[8.5px] font-semibold uppercase tracking-wider",
                      status.disabled
                        ? "bg-white/[0.06] text-white/40"
                        : status.ok
                          ? "bg-white/[0.08] text-white/70"
                          : "bg-rose-400/10 text-rose-200/80",
                    )}
                  >
                    {status.disabled
                      ? "выключен"
                      : status.ok
                        ? `${status.matches.length}`
                        : status.error && /403|cloudflare/i.test(status.error)
                          ? "403"
                          : "offline"}
                  </span>
                </div>

                {status.error && (
                  <p className="mt-2 line-clamp-2 text-[10.5px] leading-relaxed text-rose-200/55">
                    {status.error}
                  </p>
                )}

                {onStartTorrServer &&
                  (status.provider === "torrserver" ||
                    status.provider === "torrentsearch") &&
                  status.error &&
                  /TorrServer|8090/i.test(status.error) && (
                    <button
                      type="button"
                      onClick={onStartTorrServer}
                      className="mt-2 flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.07] px-3 py-1.5 text-[10.5px] font-semibold text-white/80 backdrop-blur transition hover:bg-white/[0.13] hover:text-white active:scale-[0.97]"
                    >
                      <Play size={11} className="fill-current" />
                      Запустить TorrServer
                    </button>
                  )}

                {status.ok && status.matches.length === 0 && (
                  <p className="mt-2 text-[10.5px] text-white/30">
                    Совпадений нет — попробуйте другое название или прямую ссылку.
                  </p>
                )}

                <div className="mt-2 space-y-1">
                  {status.matches.slice(0, 8).map((match) => {
                    const isSelected =
                      active && selectedMatch?.url === match.url;
                    return (
                      <div
                        key={`${status.provider}-${match.id}-${match.url}`}
                        className={cn(
                          "flex w-full items-center gap-1 rounded-xl border px-2.5 py-2 transition-colors",
                          isSelected
                            ? "border-white/[0.16] bg-white/[0.08]"
                            : "border-transparent hover:border-white/[0.08] hover:bg-white/[0.05]",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectMatch(status, match)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[11px] font-medium text-white/75">
                              {match.title}
                            </p>
                            <p className="truncate text-[9.5px] text-white/30">
                              {[match.year, match.note].filter(Boolean).join(" • ") ||
                                "Без описания"}
                            </p>
                          </div>
                          {isSelected ? (
                            <Check size={12} className="shrink-0 text-mint-300" />
                          ) : (
                            <ChevronRight size={12} className="shrink-0 text-white/20" />
                          )}
                        </button>
                        {match.url.startsWith("http") && (
                          <button
                            type="button"
                            title="Открыть источник в браузере"
                            onClick={(event) => {
                              event.stopPropagation();
                              void api.openExternal(match.url);
                            }}
                            className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-white/35 transition hover:bg-white/[0.08] hover:text-white"
                          >
                            <ExternalLink size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {statuses && totalMatches === 0 && (
        <div className="relative mt-4 rounded-2xl border border-amber-300/15 bg-amber-300/[0.05] px-4 py-3 text-[11.5px] leading-relaxed text-amber-100/70">
          Ни один источник не нашёл тайтл. Вставьте прямую HLS/MP4-ссылку или добавьте
          magnet-ссылку в TorrServer — оба варианта доступны выше.
        </div>
      )}

      {statuses && totalMatches > 0 && onCollectUnified && (
        <div className="relative mt-5 rounded-2xl border border-mint-300/[0.14] bg-mint-300/[0.03] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-mint-300/70">
                Все озвучки • один список
              </p>
              <p className="mt-1 text-[12px] font-medium text-white/85">
                Озвучки со всех источников вместе
              </p>
              <p className="mt-0.5 text-[10.5px] leading-relaxed text-white/38">
                Одна и та же озвучка с разных источников объединяется в одну карточку:
                потоки подгрузятся со всех сразу, лучшее качество — первым.
              </p>
            </div>
            {unifiedLoading && <Spinner size={15} />}
            <Button
              size="sm"
              variant="soft"
              onClick={onCollectUnified}
              disabled={unifiedLoading}
            >
              <Sparkles size={12} className={cn(unifiedLoading && "animate-spin")} />
              {unifiedVoices ? "Пересобрать" : "Собрать все озвучки"}
            </Button>
          </div>

          {unifiedVoices && unifiedVoices.length === 0 && (
            <p className="mt-3 text-[11px] text-white/30">
              Источники не отдали списки озвучек — выберите озвучку вручную ниже.
            </p>
          )}

          {unifiedVoices && unifiedVoices.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {unifiedVoices.map((voice) => {
                const isSelected = unifiedName === voice.key;
                const providers = [...new Set(voice.options.map((o) => o.providerName))];
                return (
                  <button
                    key={voice.key}
                    type="button"
                    onClick={() => onSelectUnifiedVoice?.(voice)}
                    className={cn(
                      "flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-[11px] transition-colors",
                      isSelected
                        ? "border-mint-300/35 bg-mint-300/10 text-mint-100"
                        : "border-white/[0.07] bg-white/[0.035] text-white/60 hover:border-white/[0.14] hover:text-white",
                    )}
                  >
                    <Volume2 size={12} className="shrink-0" />
                    <span className="max-w-[210px] truncate font-medium">{voiceLabel(voice.name, voice.kind)}</span>
                    <span className="text-[8.5px] uppercase tracking-wider text-white/35">
                      {providers.slice(0, 3).join(" • ")}
                      {providers.length > 3 ? ` +${providers.length - 3}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {selectedMatch && (
        <div className="relative mt-5 rounded-2xl border border-white/[0.065] bg-white/[0.02] p-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/30">
                Шаг 2 • Озвучка
              </p>
              <p className="mt-1 truncate text-[12px] font-medium text-white/80">
                {selectedMatch.title}
              </p>
            </div>
            {translationsLoading && <Spinner size={15} />}
          </div>

          {!translationsLoading && translations.length === 0 && (
            <p className="mt-3 text-[11px] text-white/30">Озвучки не найдены.</p>
          )}

          <div className="mt-3 flex flex-wrap gap-1.5">
            {translations.map((translation) => {
              const isSelected = selectedTranslation?.url === translation.url;
              const Icon =
                translation.kind === "sub"
                  ? Subtitles
                  : translation.kind === "original"
                    ? Sparkles
                    : Volume2;
              return (
                <button
                  key={`${translation.id}-${translation.url}`}
                  type="button"
                  onClick={() => onSelectTranslation(translation)}
                  className={cn(
                    "flex items-center gap-2 rounded-xl border px-3 py-2 text-[11px] transition-colors",
                    isSelected
                      ? "border-mint-300/35 bg-mint-300/10 text-mint-100"
                      : "border-white/[0.07] bg-white/[0.035] text-white/60 hover:border-white/[0.14] hover:text-white",
                  )}
                >
                  <Icon size={12} className="shrink-0" />
                  <span className="max-w-[230px] truncate">{voiceLabel(translation.name, translation.kind)}</span>
                  <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[8.5px] uppercase tracking-wider text-white/35">
                    {kindLabel[translation.kind] ?? translation.kind}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {selectedTranslation && (
        <div className="relative mt-3 rounded-2xl border border-white/[0.065] bg-white/[0.02] p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-[9px] font-semibold uppercase tracking-[0.18em] text-white/30">
                Шаг 3 • Поток
              </p>
              <p className="mt-1 text-[11.5px] text-white/55">
                Предпочтительное качество: {preferredQuality}
              </p>
            </div>
            {streamsLoading && <Spinner size={15} />}
          </div>

          {streamError && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-300/20 bg-rose-400/[0.07] px-3 py-2 text-[11px] leading-relaxed text-rose-200/80">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              {streamError}
            </div>
          )}

          {!streamsLoading && !streamError && streams.length === 0 && (
            <p className="mt-3 text-[11px] text-white/30">
              Потоки не найдены. Попробуйте другую озвучку или источник.
            </p>
          )}

          <div className="mt-3 space-y-1.5">
            {[...streams]
              .sort(
                (a, b) =>
                  (qualityRank[b.quality] ?? 0) - (qualityRank[a.quality] ?? 0),
              )
              .map((stream, index) => {
                const best =
                  stream.quality === preferredQuality ||
                  (index === 0 && streams.length === 1);
                return (
                  <button
                    key={`${stream.url}-${index}`}
                    type="button"
                    onClick={() => onPlay(stream)}
                    className="group flex w-full items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.025] px-3 py-2.5 text-left transition-colors hover:border-white/[0.14] hover:bg-white/[0.06]"
                  >
                    <span className="grid h-9 w-12 shrink-0 place-items-center rounded-lg border border-white/[0.08] bg-ink-950/60 text-[10px] font-semibold tracking-wide text-white/75">
                      {stream.quality || "AUTO"}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-[11.5px] font-medium text-white/80">
                          {stream.voice || "Оригинал"}
                        </p>
                        {stream.hdr && (
                          <span className="rounded border border-aura-300/25 bg-aura-400/10 px-1 py-px text-[8px] font-semibold tracking-wider text-aura-200">
                            HDR
                          </span>
                        )}
                        {best && (
                          <span className="rounded border border-mint-300/25 bg-mint-300/10 px-1 py-px text-[8px] font-semibold uppercase tracking-wider text-mint-200">
                            лучшее
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[9.5px] text-white/30">
                        {[stream.provider, stream.kind === "iframe" ? "веб-плеер" : stream.kind, stream.label]
                          .filter(Boolean)
                          .join(" • ")}
                      </p>
                    </div>
                    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/15 bg-white/[0.06] text-white/60 transition-colors group-hover:border-mint-300/40 group-hover:bg-mint-300 group-hover:text-ink-950">
                      <Play size={12} className="ml-0.5 fill-current" />
                    </span>
                  </button>
                );
              })}
          </div>
        </div>
      )}
    </section>
  );
}

function Step({ index, label, done }: { index: number; label: string; done: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium transition-colors",
        done
          ? "border-mint-300/25 bg-mint-300/10 text-mint-200"
          : "border-white/[0.07] bg-white/[0.03] text-white/35",
      )}
    >
      <span
        className={cn(
          "grid h-4 w-4 place-items-center rounded-full text-[8.5px] font-semibold",
          done ? "bg-mint-300 text-ink-950" : "bg-white/[0.07] text-white/40",
        )}
      >
        {done ? <Check size={9} strokeWidth={3} /> : index}
      </span>
      {label}
    </span>
  );
}
