import { useEffect, useState, type ReactNode } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Activity,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  Globe2,
  HardDrive,
  Info,
  KeyRound,
  MonitorPlay,
  Network,
  PlayCircle,
  ServerCog,
  ShieldCheck,
  Sparkles,
  Trash2,
  Tv2,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { api, isTauri } from "../lib/api";
import { useAsync } from "../hooks/useAsync";
import { useSettings } from "../store/settings";
import { toast } from "../store/toast";
import { Button } from "../components/ui/Button";
import { GlassSelect } from "../components/ui/GlassSelect";
import { Switch } from "../components/ui/Switch";
import { Spinner } from "../components/ui/Spinner";
import type { HealthItem } from "../lib/types";
import { cn, formatBytes } from "../lib/utils";

const tmdbLanguages = [
  { value: "uk-UA", label: "Украинский", hint: "uk-UA" },
  { value: "ru-RU", label: "Русский", hint: "ru-RU" },
  { value: "en-US", label: "English", hint: "en-US" },
];

const qualities = ["4K", "1440p", "1080p", "720p", "480p", "Auto"].map((value) => ({
  value,
  label: value,
  hint: value === "4K" ? "максимальное" : value === "Auto" ? "по источнику" : undefined,
}));

const hwdecOptions = [
  { value: "auto-safe", label: "auto-safe", hint: "рекомендуется для Windows" },
  { value: "auto", label: "auto", hint: "все аппаратные декодеры" },
  { value: "d3d11va", label: "d3d11va", hint: "Direct3D 11" },
  { value: "dxva2", label: "dxva2", hint: "legacy DXVA" },
  { value: "no", label: "no", hint: "только программное декодирование" },
];

const voOptions = [
  { value: "gpu-next", label: "gpu-next", hint: "HDR / tone mapping" },
  { value: "gpu", label: "gpu", hint: "стабильный fallback" },
  { value: "direct3d", label: "direct3d", hint: "минимальный оверхед" },
];

const volumeOptions = [50, 60, 70, 80, 90, 100, 110, 120, 130].map((value) => ({
  value: String(value),
  label: `${value}%`,
}));

const fallbackProviders = [
  {
    id: "uakino",
    name: "UAKino",
    accent: "#ffd166",
    description: "Украинские озвучки, фильмы и сериалы. Прямые HLS-потоки.",
    enabled: true,
  },
  {
    id: "eneyida",
    name: "Eneyida",
    accent: "#78e5b9",
    description: "Украинские озвучки и субтитры для фильмов и сериалов.",
    enabled: true,
  },
  {
    id: "kodik",
    name: "Kodik",
    accent: "#a78bfa",
    description: "Аниме и сериалы: русские, украинские озвучки. Нужен токен.",
    enabled: true,
  },
  {
    id: "vidsrc",
    name: "VidSrc",
    accent: "#f472b6",
    description:
      "Оригинальная английская дорожка и субтитры. Часто требует браузерную проверку (Turnstile) — включён по запросу.",
    enabled: false,
  },
  {
    id: "torrserver",
    name: "TorrServer",
    accent: "#78e5b9",
    description: "4K HDR из magnet-ссылок через TorrServer.",
    enabled: true,
  },
  {
    id: "torrentsearch",
    name: "Torrent Search",
    accent: "#f59e0b",
    description:
      "Поиск торрентов по открытым трекерам. Просмотр — через локальный TorrServer.",
    enabled: true,
  },
];

export function Settings() {
  const { settings, info, update, get } = useSettings();

  const [tmdbKey, setTmdbKey] = useState(settings.tmdb_key ?? "");
  const [proxyUrl, setProxyUrl] = useState(settings.proxy_url ?? "");
  const [torrUrl, setTorrUrl] = useState(
    settings.torrserver_url ?? "http://127.0.0.1:8090",
  );
  const [torrPath, setTorrPath] = useState(settings.torrserver_path ?? "");
  const [kodikToken, setKodikToken] = useState(settings.kodik_token ?? "");
  const [allohaToken, setAllohaToken] = useState(settings.alloha_token ?? "");
  const [collapsToken, setCollapsToken] = useState(settings.collaps_token ?? "");
  const [jacredUrl, setJacredUrl] = useState(settings.jacred_url ?? "");
  const [jacredApikey, setJacredApikey] = useState(settings.jacred_apikey ?? "");
  const [mpvArgs, setMpvArgs] = useState(settings.mpv_extra_args ?? "");
  const [testingTmdb, setTestingTmdb] = useState(false);
  const [testingTorr, setTestingTorr] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [health, setHealth] = useState<HealthItem[] | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [advancedChecked, setAdvancedChecked] = useState(false);
  const [advancedUnlocked, setAdvancedUnlocked] = useState(false);

  useEffect(() => setTmdbKey(settings.tmdb_key ?? ""), [settings.tmdb_key]);
  useEffect(() => setProxyUrl(settings.proxy_url ?? ""), [settings.proxy_url]);
  useEffect(
    () => setTorrUrl(settings.torrserver_url ?? "http://127.0.0.1:8090"),
    [settings.torrserver_url],
  );
  useEffect(() => setTorrPath(settings.torrserver_path ?? ""), [settings.torrserver_path]);
  useEffect(() => setKodikToken(settings.kodik_token ?? ""), [settings.kodik_token]);
  useEffect(() => setAllohaToken(settings.alloha_token ?? ""), [settings.alloha_token]);
  useEffect(() => setCollapsToken(settings.collaps_token ?? ""), [settings.collaps_token]);
  useEffect(() => setJacredUrl(settings.jacred_url ?? ""), [settings.jacred_url]);
  useEffect(() => setJacredApikey(settings.jacred_apikey ?? ""), [settings.jacred_apikey]);
  useEffect(() => setMpvArgs(settings.mpv_extra_args ?? ""), [settings.mpv_extra_args]);

  const cache = useAsync(() => api.cacheSize(), []);

  const save = async (key: string, value: string, message = "Сохранено") => {
    try {
      await update(key, value);
      toast(message, "success");
    } catch (error) {
      toast("Не удалось сохранить настройку", "error", String(error));
    }
  };

  const saveBool = (key: string, value: boolean) => {
    void save(key, value ? "true" : "false").catch(() => undefined);
  };

  const testTmdb = async () => {
    setTestingTmdb(true);
    try {
      const result = await api.tmdbTest(tmdbKey.trim() || undefined);
      toast("TMDB отвечает", "success", result);
    } catch (error) {
      toast("TMDB недоступен", "error", String(error));
    } finally {
      setTestingTmdb(false);
    }
  };

  const testTorr = async () => {
    setTestingTorr(true);
    try {
      const result = await api.torrTest(torrUrl.trim() || undefined);
      toast("TorrServer доступен", "success", result);
    } catch (error) {
      toast("TorrServer недоступен", "error", String(error));
    } finally {
      setTestingTorr(false);
    }
  };

  const runHealth = async () => {
    setHealthLoading(true);
    try {
      const items = await api.healthCheck();
      setHealth(items);
      const okCount = items.filter((item) => item.ok).length;
      toast(
        "Проверка источников завершена",
        okCount > 0 ? "success" : "error",
        `Доступно: ${okCount}/${items.length}`,
      );
    } catch (error) {
      toast("Проверка не удалась", "error", String(error));
    } finally {
      setHealthLoading(false);
    }
  };

  const clearCache = async () => {
    setClearing(true);
    try {
      const removed = await api.cacheClear();
      cache.reload();
      toast("Кэш очищен", "success", `Удалено объектов: ${removed}`);
    } catch (error) {
      toast("Не удалось очистить кэш", "error", String(error));
    } finally {
      setClearing(false);
    }
  };

  const providers = info?.providers?.length ? info.providers : fallbackProviders;

  return (
    <div className="mx-auto w-full max-w-[1240px] px-7 pb-20 pt-6">
      <div className="flex flex-wrap items-end justify-between gap-4 px-1">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-mint-300/70">
            Конфигурация
          </p>
          <h1 className="mt-2 font-display text-[30px] font-semibold leading-none tracking-[-0.04em] text-white">
            Настройки
          </h1>
          <p className="mt-2 text-[12px] text-white/38">
            Ключи, источники, сеть и воспроизведение. Изменения сохраняются в SQLite.
          </p>
        </div>
        <span className="chip">
          <ShieldCheck size={11} className="text-mint-300" />
          Данные остаются на устройстве
        </span>
      </div>

      <Section
        icon={ShieldCheck}
        title="Расширенные настройки"
        description="Ключи, сеть, прокси и параметры mpv — для опытных пользователей."
        className="mt-6"
      >
        {!advancedUnlocked ? (
          <div className="py-3">
            <p className="text-[11.5px] leading-relaxed text-amber-100/75">
              Внимание: неправильный ключ TMDB, адрес TorrServer, прокси или аргументы mpv
              могут сломать поиск источников и воспроизведение. Базовые настройки выше
              (язык, озвучка, качество) менять безопасно.
            </p>
            <label className="mt-3 flex cursor-pointer items-start gap-2.5 text-[12px] leading-relaxed text-white/65">
              <input
                type="checkbox"
                checked={advancedChecked}
                onChange={(event) => setAdvancedChecked(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-mint-300"
              />
              Я понимаю риски и хочу открыть расширенные настройки.
            </label>
            <div className="mt-3">
              <Button
                variant="soft"
                disabled={!advancedChecked}
                onClick={() => setAdvancedUnlocked(true)}
              >
                Показать расширенные настройки
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4 py-3">
            <p className="text-[11.5px] leading-relaxed text-white/45">
              Расширенные настройки открыты. Меняйте ключи, сеть и аргументы mpv только
              если понимаете последствия.
            </p>
            <Button variant="ghost" size="sm" onClick={() => setAdvancedUnlocked(false)}>
              Скрыть
            </Button>
          </div>
        )}
      </Section>

      <div className="mt-6 grid gap-5 xl:grid-cols-2">
        <Section
          icon={KeyRound}
          title="Метаданные TMDB"
          description="Ключ v3 (api_key) или Read Access Token v4 (Bearer)."
        >
          {advancedUnlocked && (
          <div className="py-3">
            <label className="label">TMDB API key</label>
            <div className="mt-2 flex gap-2">
              <input
                type="password"
                autoComplete="off"
                value={tmdbKey}
                onChange={(event) => setTmdbKey(event.target.value)}
                placeholder="ce776ed6c02d17d72114c82bb242c0f2"
                className="field flex-1 font-mono text-[11.5px]"
                spellCheck={false}
                onKeyDown={(event) => {
                  // Empty Enter used to persist "" and break every TMDB
                  // request; the button is disabled when empty, so the
                  // keyboard path must be too (empty = built-in key).
                  if (event.key === "Enter" && tmdbKey.trim()) {
                    void save("tmdb_key", tmdbKey.trim());
                  }
                }}
              />
              <Button
                variant="soft"
                onClick={() => void save("tmdb_key", tmdbKey.trim())}
                disabled={!tmdbKey.trim()}
              >
                Сохранить
              </Button>
              <Button variant="primary" onClick={() => void testTmdb()} disabled={testingTmdb}>
                {testingTmdb ? <Spinner size={13} /> : <CheckCircle2 size={13} />}
                Тест
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Если ключ пуст, используется встроенный ключ проекта. v4-токен начинается с
              «eyJ» и отправляется в заголовке Authorization.
            </p>
          </div>
          )}

          <Row label="Язык метаданных" hint="Названия, описания и постеры TMDB">
            <GlassSelect
              className="w-[190px]"
              value={get("metadata_language", "uk-UA")}
              options={tmdbLanguages}
              onChange={(value) => void save("metadata_language", value)}
            />
          </Row>

          <Row label="Язык озвучки" hint="Автоподбор при нажатии «Смотреть»">
            <GlassSelect
              className="w-[190px]"
              value={get("audio_language", "auto")}
              options={[
                { value: "auto", label: "Авто (по метаданным)" },
                { value: "uk", label: "Украинская" },
                { value: "ru", label: "Русская" },
                { value: "original", label: "Оригинал" },
                { value: "ua_en_ru", label: "UA → Оригинал+сабы → RU" },
              ]}
              onChange={(value) => void save("audio_language", value)}
            />
          </Row>
        </Section>

        <Section
          icon={MonitorPlay}
          title="Воспроизведение"
          description="libmpv, аппаратное декодирование и качество по умолчанию."
        >
          <Row
            label="Нативный плеер libmpv"
            hint="4K HDR, MKV, аудио/субтитры и аппаратное декодирование"
          >
            <Switch
              checked={get("prefer_native", "true") !== "false"}
              onChange={(value) => saveBool("prefer_native", value)}
            />
          </Row>

          <Row label="Качество по умолчанию" hint="Выбирается при запуске потока">
            <GlassSelect
              className="w-[150px]"
              value={get("default_quality", "1080p")}
              options={qualities}
              onChange={(value) => void save("default_quality", value)}
            />
          </Row>

          {advancedUnlocked && (
          <>
          <Row label="Аппаратное декодирование" hint="hwdec для mpv">
            <GlassSelect
              className="w-[170px]"
              value={get("hwdec", "auto-safe")}
              options={hwdecOptions}
              onChange={(value) => void save("hwdec", value)}
            />
          </Row>

          <Row label="Видеовыход mpv" hint="vo / gpu-next лучше для HDR">
            <GlassSelect
              className="w-[160px]"
              value={get("mpv_vo", "gpu-next")}
              options={voOptions}
              onChange={(value) => void save("mpv_vo", value)}
            />
          </Row>

          <Row label="Громкость при запуске" hint="Ограничение mpv — 130%">
            <GlassSelect
              className="w-[130px]"
              value={get("player_volume", "100")}
              options={volumeOptions}
              onChange={(value) => void save("player_volume", value)}
            />
          </Row>

          <Row label="Автопереход к следующей серии" hint="После окончания эпизода">
            <Switch
              checked={get("autoplay_next", "true") !== "false"}
              onChange={(value) => saveBool("autoplay_next", value)}
            />
          </Row>

          <Row
            label="Автопропуск интро"
            hint="Через 6 секунд, если не нажать кнопку"
          >
            <Switch
              checked={get("auto_skip_intro", "true") !== "false"}
              onChange={(value) => saveBool("auto_skip_intro", value)}
            />
          </Row>

          <div className="border-t border-white/[0.05] py-3">
            <label className="label">Дополнительные аргументы mpv</label>
            <div className="mt-2 flex gap-2">
              <input
                value={mpvArgs}
                onChange={(event) => setMpvArgs(event.target.value)}
                placeholder="--profile=gpu-hq --deband=yes"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("mpv_extra_args", mpvArgs.trim())}
              >
                Сохранить
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Формат: пары <span className="font-mono">ключ=значение</span> через пробел.
              Применяются при следующем запуске плеера.
            </p>
          </div>
          </>
          )}
        </Section>

        {advancedUnlocked && (
        <Section
          icon={Network}
          title="Сеть и TorrServer"
          description="DNS over HTTPS, прокси и адрес TorrServer."
        >
          <Row
            label="DNS over HTTPS"
            hint="Cloudflare DoH помогает, если сайты источников блокируются провайдером"
          >
            <Switch
              checked={get("doh_enabled", "true") !== "false"}
              onChange={(value) => saveBool("doh_enabled", value)}
            />
          </Row>

          <div className="border-t border-white/[0.05] py-3">
            <label className="label">HTTP(S) прокси</label>
            <div className="mt-2 flex gap-2">
              <input
                value={proxyUrl}
                onChange={(event) => setProxyUrl(event.target.value)}
                placeholder="http://127.0.0.1:1080"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("proxy_url", proxyUrl.trim())}
              >
                Сохранить
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Поддерживаются http:// и socks5://. HTTP-клиент пересоздаётся сразу после
              сохранения.
            </p>
          </div>

          <div className="border-t border-white/[0.05] py-3">
            <label className="label">TorrServer</label>
            <div className="mt-2 flex gap-2">
              <input
                value={torrUrl}
                onChange={(event) => setTorrUrl(event.target.value)}
                placeholder="http://127.0.0.1:8090"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("torrserver_url", torrUrl.trim())}
              >
                Сохранить
              </Button>
              <Button variant="primary" onClick={() => void testTorr()} disabled={testingTorr}>
                {testingTorr ? <Spinner size={13} /> : <ServerCog size={13} />}
                Тест
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              С TorrServer доступны 4K HDR, MKV и выбор файла по качеству через libmpv.
            </p>
            <div className="mt-3 flex gap-2">
              <input
                value={torrPath}
                onChange={(event) => setTorrPath(event.target.value)}
                placeholder="Путь к TorrServer.exe для автозапуска (необязательно)"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("torrserver_path", torrPath.trim())}
              >
                Сохранить
              </Button>
              <Button
                variant="soft"
                onClick={() => {
                  void (async () => {
                    try {
                      const picked = await openFileDialog({
                        multiple: false,
                        filters: [{ name: "TorrServer", extensions: ["exe"] }],
                      });
                      if (typeof picked === "string" && picked) {
                        setTorrPath(picked);
                        await save("torrserver_path", picked);
                      }
                    } catch {
                      /* dialog unavailable (web preview) */
                    }
                  })();
                }}
              >
                Выбрать…
              </Button>
              <Button
                variant="soft"
                onClick={() =>
                  void api.openExternal("https://github.com/YouROK/TorrServer/releases")
                }
              >
                Скачать
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Если TorrServer не запущен, приложение поднимет его само при
              клике на торрент-поток и остановит при выходе.
            </p>
            <div className="mt-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-[12px] font-medium text-white/80">
                  Скачивать TorrServer автоматически
                </p>
                <p className="mt-0.5 text-[10.5px] leading-relaxed text-white/35">
                  Если бинаря нет на диске — приложение само скачает официальный
                  TorrServer с GitHub в свой кэш и запустит. Ничего устанавливать вручную не нужно.
                </p>
              </div>
              <Switch
                checked={get("torrserver_auto_download", "true") !== "false"}
                onChange={(value) => saveBool("torrserver_auto_download", value)}
              />
            </div>
          </div>
        </Section>
        )}

        {advancedUnlocked && (
        <Section
          icon={ServerCog}
          title="Источники"
          description="Включайте только те сайты, которые вам доступны."
        >
          <div className="space-y-1 pt-1">
            {providers.map((provider) => (
              <div
                key={provider.id}
                className="flex items-center gap-3 rounded-xl px-1 py-2 transition-colors hover:bg-white/[0.025]"
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: provider.accent,
                    boxShadow: `0 0 10px ${provider.accent}77`,
                  }}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-white/80">{provider.name}</p>
                  <p className="truncate text-[10px] text-white/30">{provider.description}</p>
                </div>
                <Switch
                  checked={get(`provider_${provider.id}`, provider.enabled ? "true" : "false") !== "false"}
                  onChange={(value) => saveBool(`provider_${provider.id}`, value)}
                />
              </div>
            ))}
          </div>

          <div className="mt-3 border-t border-white/[0.05] pt-3">
            <label className="label">Kodik token</label>
            <div className="mt-2 flex gap-2">
              <input
                value={kodikToken}
                onChange={(event) => setKodikToken(event.target.value)}
                placeholder="Токен Kodik API"
                type="password"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("kodik_token", kodikToken.trim())}
              >
                Сохранить
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Нужен для поиска аниме и сериалов на Kodik (токен — в кабинете kodikapi.com). Без токена источник ничего не найдёт.
            </p>
            <label className="label mt-4">Alloha / Collaps token</label>
            <div className="mt-2 flex gap-2">
              <input
                value={allohaToken}
                onChange={(event) => setAllohaToken(event.target.value)}
                placeholder="Alloha API token (пусто — публичный)"
                type="password"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("alloha_token", allohaToken.trim())}
              >
                Сохранить
              </Button>
            </div>
            <div className="mt-2 flex gap-2">
              <input
                value={collapsToken}
                onChange={(event) => setCollapsToken(event.target.value)}
                placeholder="Collaps API token (пусто — публичный)"
                type="password"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("collaps_token", collapsToken.trim())}
              >
                Сохранить
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Необязательно: без своих токенов Alloha и Collaps работают на публичных. Vibix и VeoVeo подключаются через агрегатор Kinobox без токена.
            </p>
            <label className="label mt-4">JacRed (свой инстанс)</label>
            <div className="mt-2 flex gap-2">
              <input
                value={jacredUrl}
                onChange={(event) => setJacredUrl(event.target.value)}
                placeholder="http://127.0.0.1:9117"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("jacred_url", jacredUrl.trim())}
              >
                Сохранить
              </Button>
            </div>
            <div className="mt-2 flex gap-2">
              <input
                value={jacredApikey}
                onChange={(event) => setJacredApikey(event.target.value)}
                placeholder="JacRed apikey (если задан в init.yaml)"
                type="password"
                className="field flex-1 font-mono text-[11px]"
                spellCheck={false}
              />
              <Button
                variant="soft"
                onClick={() => void save("jacred_apikey", jacredApikey.trim())}
              >
                Сохранить
              </Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                { url: "https://jac.red", label: "Публичный узел jac.red (без ключа)" },
                { url: "https://jacred.freebie.tom.ru", label: "Публичный узел freebie (без ключа)" },
                { url: "http://127.0.0.1:9117", label: "Мой локальный :9117" },
              ].map((preset) => (
                <button
                  key={preset.url}
                  type="button"
                  onClick={() => {
                    // Presets used to only fill the input — navigating
                    // away silently lost the choice. Persist right away.
                    setJacredUrl(preset.url);
                    void save("jacred_url", preset.url);
                  }}
                  className="rounded-full border border-white/[0.09] bg-white/[0.04] px-2.5 py-1 text-[10px] text-white/60 transition hover:text-white"
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[10.5px] text-white/28">
              Свой JacRed: Docker ghcr.io/jacred-fdb/jacred (порт 9117), в его конфиге укажите alloha.token — все 25 трекеров появятся одним источником здесь, просмотр — через TorrServer. Публичные узлы могут быть недоступны/лимитированы.
            </p>
          </div>
        </Section>
        )}

        <Section
          icon={Tv2}
          title="Окно и интерфейс"
          description="Поведение окна и анимаций."
        >
          <Row
            label="Сворачивать в трей при закрытии"
            hint="Воспроизведение и загрузки продолжают работать"
          >
            <Switch
              checked={get("close_to_tray", "true") !== "false"}
              onChange={(value) => saveBool("close_to_tray", value)}
            />
          </Row>
          <Row
            label="Уменьшить движение"
            hint="Отключает пружинные анимации Framer Motion"
          >
            <Switch
              checked={get("reduce_motion", "false") === "true"}
              onChange={(value) => saveBool("reduce_motion", value)}
            />
          </Row>
          <Row label="Язык интерфейса" hint="Русский">
            <span className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-[11.5px] text-white/50">
              Русский
            </span>
          </Row>
        </Section>

        <Section
          icon={HardDrive}
          title="Кэш и хранилище"
          description="Постеры, субтитры и служебные файлы."
        >
          <Row label="Размер кэша" hint="Локальная папка приложения">
            <span className="text-[13px] font-semibold tabular-nums text-white/80">
              {cache.data !== null ? formatBytes(cache.data) : "—"}
            </span>
          </Row>
          <div className="flex items-center justify-between gap-4 border-t border-white/[0.05] py-3">
            <div>
              <p className="text-[12px] font-medium text-white/80">Очистить кэш</p>
              <p className="mt-0.5 text-[10.5px] text-white/30">
                Настройки, библиотека и прогресс не удаляются.
              </p>
            </div>
            <Button variant="danger" onClick={() => void clearCache()} disabled={clearing}>
              {clearing ? <Spinner size={13} /> : <Trash2 size={13} />}
              Очистить
            </Button>
          </div>
        </Section>
      </div>

      <Section
        icon={Activity}
        title="Источники и доступность"
        description="Pre-flight проверка с этого ПК: открытые API без ключей и интегрированные источники. 403 означает Cloudflare/ограничение, а не мёртвый домен."
        className="mt-5"
      >
        <div className="flex items-center justify-between gap-4 pt-1">
          <p className="text-[11px] leading-relaxed text-white/35">
            Пинг выполняется локально через тот же HTTP-клиент, что и поиск источников.
            Зеркала встроены в провайдеры; адреса источников не редактируются вручную.
          </p>
          <Button size="sm" variant="primary" onClick={() => void runHealth()} disabled={healthLoading}>
            {healthLoading ? <Spinner size={13} /> : <Activity size={13} />}
            Проверить
          </Button>
        </div>
        {health && (
          <div className="mt-3 divide-y divide-white/[0.05]">
            {health.map((item) => (
              <div key={`${item.name}-${item.url}`} className="flex items-center gap-3 py-2.5">
                <span
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-full",
                    item.ok
                      ? "bg-mint-300 shadow-[0_0_8px_rgba(120,229,185,.8)]"
                      : item.status === 403
                        ? "bg-amber-300"
                        : "bg-rose-400",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-white/80">{item.name}</p>
                  <p className="truncate text-[10px] text-white/30">
                    {item.detail} • {item.url}
                  </p>
                </div>
                <span className="shrink-0 text-[10px] tabular-nums text-white/35">
                  {item.ms} ms
                </span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider",
                    item.ok
                      ? "bg-mint-300/10 text-mint-200"
                      : item.status === 403
                        ? "bg-amber-300/10 text-amber-200"
                        : "bg-rose-400/10 text-rose-200",
                  )}
                >
                  {item.status ?? "ERR"}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        icon={Info}
        title="О приложении"
        description="Сборка, окружение и нативный плеер."
        className="mt-5"
      >
        <div className="grid gap-3 pt-2 sm:grid-cols-2 xl:grid-cols-4">
          <InfoTile icon={Sparkles} label="Версия" value={info?.version ?? "1.0.0"} />
          <InfoTile
            icon={Globe2}
            label="Идентификатор"
            value={info?.identifier ?? "com.xanax.cinema"}
            mono
          />
          <InfoTile icon={Cpu} label="Платформа" value={info?.platform ?? "windows"} />
          <InfoTile
            icon={Database}
            label="Каталог данных"
            value={info?.dataDir ?? "—"}
            mono
          />
        </div>

        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div
            className={cn(
              "rounded-2xl border px-4 py-3.5",
              info?.mpv.available
                ? "border-mint-300/20 bg-mint-300/[0.05]"
                : "border-amber-300/20 bg-amber-300/[0.05]",
            )}
          >
            <div className="flex items-center gap-2">
              <PlayCircle
                size={14}
                className={info?.mpv.available ? "text-mint-200" : "text-amber-200"}
              />
              <p className="text-[12px] font-medium text-white/80">
                libmpv {info?.mpv.available ? "подключён" : "не найден"}
              </p>
              {info?.mpv.available && (
                <span className="ml-auto rounded-full bg-mint-300/15 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-mint-200">
                  4K HDR
                </span>
              )}
            </div>
            <p className="mt-1.5 break-all font-mono text-[10px] leading-relaxed text-white/35">
              {info?.mpv.available
                ? info.mpv.path
                : info?.mpv.error ??
                  "Положите libmpv-2.dll рядом с exe, в resources или задайте MPV_LIB_PATH."}
            </p>
            {!info?.mpv.available && (
              <Button
                size="sm"
                variant="soft"
                className="mt-2.5"
                onClick={() =>
                  void api.openExternal(
                    "https://github.com/shinchiro/mpv-winbuild-cmake/releases",
                  )
                }
              >
                <Download size={12} />
                Скачать libmpv
              </Button>
            )}
          </div>

          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3.5">
            <div className="flex items-center gap-2">
              <Volume2 size={14} className="text-sky2-200" />
              <p className="text-[12px] font-medium text-white/80">Стек</p>
            </div>
            <p className="mt-1.5 text-[10.5px] leading-relaxed text-white/35">
              Tauri v2 • Rust • React 19 • TypeScript • Vite • Tailwind • Framer Motion •
              SQLite/sqlx • hls.js • libmpv
            </p>
            <p className="mt-2 text-[10px] leading-relaxed text-white/25">
              Парсеры источников работают по best-effort: сайты могут менять разметку или
              блокировать запросы. В таком случае используйте прямую ссылку или TorrServer.
            </p>
          </div>
        </div>
      </Section>
    </div>
  );
}

function Section({
  icon: Icon,
  title,
  description,
  children,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("glass rounded-[26px] p-5", className)}>
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-white/[0.08] bg-white/[0.04] text-mint-200/80">
          <Icon size={16} />
        </span>
        <div>
          <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-white/90">
            {title}
          </h2>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-white/32">{description}</p>
        </div>
      </div>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-white/[0.05] py-3 first:border-t-0">
      <div className="min-w-0">
        <p className="text-[12px] font-medium text-white/80">{label}</p>
        {hint && <p className="mt-0.5 text-[10.5px] leading-relaxed text-white/30">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function InfoTile({
  icon: Icon,
  label,
  value,
  mono,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="rounded-2xl border border-white/[0.065] bg-white/[0.02] px-4 py-3">
      <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.18em] text-white/25">
        <Icon size={10} />
        {label}
      </div>
      <p
        className={cn(
          "mt-1.5 line-clamp-2 break-all text-[11.5px] text-white/70",
          mono && "font-mono text-[10.5px]",
        )}
      >
        {value}
      </p>
    </div>
  );
}
