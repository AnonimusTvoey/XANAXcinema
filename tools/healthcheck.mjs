// Pre-flight health check (run from the user's PC): keyless metadata APIs
// + already-integrated providers. Usage: node tools/healthcheck.mjs
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const aniskipUrl = new URL("https://api.aniskip.com/v2/skip-times/1/1");
aniskipUrl.searchParams.append("types[]", "op");
aniskipUrl.searchParams.append("types[]", "ed");
aniskipUrl.searchParams.set("episodeLength", "0");

const targets = [
  { name: "TVmaze API", url: "https://api.tvmaze.com/search/shows?q=wednesday", expect: "JSON" },
  {
    name: "AniList GraphQL",
    url: "https://graphql.anilist.co",
    method: "POST",
    body: { query: 'query { Media(search: "Naruto", type: ANIME) { idMal title { romaji } } }' },
    expect: "JSON",
  },
  { name: "Jikan API (MAL)", url: "https://api.jikan.moe/v4/top/anime?limit=1", expect: "JSON" },
  { name: "AniSkip API", url: aniskipUrl.toString(), expect: "JSON" },
  { name: "Shikimori API", url: "https://shikimori.one/api/animes?limit=1", expect: "JSON" },
  { name: "TMDB API (без ключа)", url: "https://api.themoviedb.org/3/configuration", expect: "401=жив" },
  { name: "Eneyida (интегрирован)", url: "https://eneyida.tv/", expect: "HTML" },
  { name: "UAKino best (интегрирован)", url: "https://uakino.best/", expect: "HTML/CF" },
  { name: "VidSrc embed (интегрирован)", url: "https://vidsrc.to/embed/movie/969681", expect: "HTML" },
  { name: "TorrServer local", url: "http://127.0.0.1:8090/torrents", expect: "JSON" },
];

async function probe(t) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const init = {
      headers: { "User-Agent": UA, Accept: "application/json,text/html,*/*" },
      redirect: "follow",
      signal: controller.signal,
    };
    if (t.method === "POST") {
      init.method = "POST";
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(t.body);
    }
    const response = await fetch(t.url, init);
    const text = await response.text().catch(() => "");
    let host = "";
    try {
      host = new URL(response.url).host;
    } catch {}
    return { ...t, status: response.status, ms: Date.now() - started, host, snippet: text.slice(0, 80).replace(/\s+/g, " ") };
  } catch (error) {
    return { ...t, status: "ERR", ms: Date.now() - started, error: String(error?.cause?.code ?? error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

for (const t of targets) {
  const r = await probe(t);
  const verdict =
    r.status === 200 ? "OK" : r.status === 401 ? "ЖИВ (401)" : r.status === 403 ? "CF/403" : r.status;
  console.log(
    `${String(r.status).padEnd(4, " ")} ${String(r.ms).padStart(6, " ")}ms  ${verdict.padEnd(8, " ")} ${t.name.padEnd(26, " ")} ${t.url}${r.error ? `  error=${r.error}` : `  [${t.expect}] ${r.snippet}`}`,
  );
}
