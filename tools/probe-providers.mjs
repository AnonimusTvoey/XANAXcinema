// Probe reachability of integrated providers + reference services from THIS PC.
// Usage: node tools/probe-providers.mjs   (optional: TMDB_API_KEY=... node tools/probe-providers.mjs)
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const tmdbKey = process.env.TMDB_API_KEY ?? "";
const targets = [
  {
    name: "TMDB API (метаданные)",
    url: `https://api.themoviedb.org/3/configuration${tmdbKey ? `?api_key=${tmdbKey}` : ""}`,
    note: tmdbKey ? "интегрирован" : "без ключа ожидается 401",
  },
  { name: "Eneyida (интегрирован)", url: "https://eneyida.tv/", note: "UA озвучки" },
  { name: "UAKino club (интегрирован)", url: "https://uakino.club/", note: "UA озвучки" },
  { name: "UAKino best (интегрирован)", url: "https://uakino.best/", note: "UA озвучки" },
  { name: "VidSrc embed (интегрирован)", url: "https://vidsrc.to/embed/movie/969681", note: "ENG оригинал" },
  { name: "Kodik (нужен токен)", url: "https://kodik.biz/", note: "API-токен — свой, из кабинета" },
  { name: "TorrServer local", url: "http://127.0.0.1:8090/torrents", note: "локальный сервис" },
  { name: "IVI (легальный, подписка)", url: "https://www.ivi.ru/", note: "не интегрируется без подписки" },
  { name: "Okko (легальный, подписка)", url: "https://okko.tv/", note: "не интегрируется без подписки" },
  { name: "MEGOGO (легальный, подписка)", url: "https://megogo.net/", note: "не интегрируется без подписки" },
  { name: "Sweet.tv (легальный, подписка)", url: "https://sweet.tv/", note: "не интегрируется без подписки" },
  { name: "Kinopoisk (легальный, подписка)", url: "https://www.kinopoisk.ru/", note: "не интегрируется без подписки" },
];

async function probe(target) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(target.url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/json,*/*" },
      redirect: "follow",
      signal: controller.signal,
    });
    // Drain a small prefix so timing reflects a real response, then stop.
    await response.body?.cancel().catch(() => undefined);
    return {
      name: target.name,
      url: target.url,
      note: target.note,
      status: response.status,
      ms: Date.now() - started,
      finalHost: safeHost(response.url),
    };
  } catch (error) {
    return {
      name: target.name,
      url: target.url,
      note: target.note,
      status: "ERR",
      ms: Date.now() - started,
      error: String(error?.cause?.code ?? error?.message ?? error),
    };
  } finally {
    clearTimeout(timer);
  }
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

const results = await Promise.all(targets.map(probe));
for (const r of results) {
  const status = String(r.status).padEnd(4, " ");
  const ms = `${r.ms}ms`.padStart(7, " ");
  const extra = r.error ? `error=${r.error}` : `final=${r.finalHost}`;
  console.log(`${status} ${ms}  ${r.name.padEnd(34, " ")} ${r.url}  [${r.note}] ${extra}`);
}
