//! AllohaTV balancer (same catalogue Zona exposes as «Плеер 3»).
//!
//! Public API (api.alloha.tv) resolves a title by TMDB id, Kinopoisk id,
//! IMDb id or plain name and returns the Kinopoisk id, every dub
//! (`translation_iframe`) and, for serials, per-episode iframe links.
//! The player itself fetches its HLS over an obfuscated WebSocket
//! handshake, so a direct stream URL is usually not present in the
//! iframe HTML — `streams()` still tries the generic extraction (with
//! the Referer Alloha requires, without it the player host 404s) and
//! otherwise fails with a hint to use Collaps for direct HLS playback.
//! The Kinopoisk id from here also feeds the Collaps/Kinobox providers.

use std::collections::HashSet;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use serde_json::Value;

use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Translation, VideoProvider,
};

const API: &str = "https://api.alloha.tv/";
/// Circulating publisher token used by public API clients when the user
/// has not configured their own in Settings.
const PUBLIC_TOKEN: &str = "04941a9a3ca3ac16e2b4327347bbc1";

pub struct Alloha;

pub fn token(ctx: &ProviderCtx) -> String {
    let configured = ctx.setting("alloha_token", "");
    let configured = configured.trim();
    if configured.is_empty() {
        PUBLIC_TOKEN.to_string()
    } else {
        configured.to_string()
    }
}

fn field_str(value: &Value, key: &str) -> Option<String> {
    match value.get(key) {
        Some(Value::String(text)) if !text.is_empty() => Some(text.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn title_tokens(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .filter(|token| token.chars().count() > 1)
        .map(str::to_string)
        .collect()
}

/// Accept a name-search hit only when it plausibly is the same title:
/// same release year (when both known) or majority token overlap with
/// either query spelling. Playing the wrong movie is worse than none.
fn same_title(query: &SearchQuery, data: &Value) -> bool {
    if let (Some(expected), Some(actual)) = (&query.year, field_str(data, "year")) {
        if expected.trim() == actual.trim() {
            return true;
        }
    }
    let candidates = [
        field_str(data, "name").unwrap_or_default(),
        field_str(data, "original_name").unwrap_or_default(),
    ];
    let query_tokens: HashSet<String> = [query.title.as_str(), query.original_title.as_str()]
        .iter()
        .flat_map(|text| title_tokens(text))
        .collect();
    if query_tokens.is_empty() {
        return false;
    }
    for candidate in &candidates {
        let tokens = title_tokens(candidate);
        if tokens.is_empty() {
            continue;
        }
        let matched = query_tokens.intersection(&tokens).count();
        let needed = tokens.len().div_ceil(2);
        if matched >= needed.max(1) {
            return true;
        }
    }
    false
}

async fn fetch_data(ctx: &ProviderCtx, params: &str) -> Option<Value> {
    let url = format!("{API}?token={}&{params}", urlencoding::encode(&token(ctx)));
    let value = util::fetch_json(&ctx.http, &url, Some("https://api.alloha.tv/"))
        .await
        .ok()?;
    match value.get("data") {
        Some(data @ Value::Object(_)) => Some(data.clone()),
        _ => None,
    }
}

/// Resolve the Kinopoisk id for a query: exact TMDB lookup first, then
/// name search against the original and localized titles.
pub(crate) async fn resolve_kp_id(ctx: &ProviderCtx, query: &SearchQuery) -> Option<String> {
    if let Some(tmdb_id) = query.tmdb_id {
        if let Some(data) = fetch_data(ctx, &format!("tmdb={tmdb_id}")).await {
            if let Some(kp) = field_str(&data, "id_kp") {
                return Some(kp);
            }
        }
    }
    if let Some(imdb) = query.imdb_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let imdb = if imdb.starts_with("tt") {
            imdb.to_string()
        } else {
            format!("tt{imdb}")
        };
        if let Some(data) = fetch_data(ctx, &format!("imdb={imdb}")).await {
            if let Some(kp) = field_str(&data, "id_kp") {
                return Some(kp);
            }
        }
    }
    for name in [query.original_title.as_str(), query.title.as_str()] {
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        let params = format!("name={}", urlencoding::encode(name));
        if let Some(data) = fetch_data(ctx, &params).await {
            if same_title(query, &data) {
                if let Some(kp) = field_str(&data, "id_kp") {
                    return Some(kp);
                }
            }
        }
    }
    None
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let query = url.split('?').nth(1)?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(
                    urlencoding::decode(v)
                        .map(|d| d.into_owned())
                        .unwrap_or_else(|_| v.to_string()),
                );
            }
        }
    }
    None
}

fn kind_of(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.contains("субтит") || lower.contains("sub") {
        "sub"
    } else if lower.contains("оригин") || lower.contains("original") {
        "original"
    } else {
        "voice"
    }
}

impl Alloha {
    /// Fetch the Alloha record addressed by a match/translation URL
    /// (our pseudo-URL carries tmdb/kp, falling back to token changes).
    async fn data_for_url(&self, ctx: &ProviderCtx, url: &str) -> Option<Value> {
        let base = url.split('#').next().unwrap_or(url);
        // pseudo_url always carries tmdb/kp, either may be empty when
        // Alloha lacks that id — an empty tmdb= lookup could return an
        // unrelated first record, so skip empty params entirely.
        if let Some(tmdb) = query_param(base, "tmdb").filter(|s| !s.is_empty()) {
            if let Some(data) = fetch_data(ctx, &format!("tmdb={tmdb}")).await {
                return Some(data);
            }
        }
        if let Some(kp) = query_param(base, "kp").filter(|s| !s.is_empty()) {
            return fetch_data(ctx, &format!("kp={kp}")).await;
        }
        None
    }

    fn pseudo_url(data: &Value) -> String {
        let token_movie = field_str(data, "token_movie").unwrap_or_default();
        let tmdb = field_str(data, "id_tmdb").unwrap_or_default();
        let kp = field_str(data, "id_kp").unwrap_or_default();
        format!("https://api.alloha.tv/?token_movie={token_movie}&tmdb={tmdb}&kp={kp}")
    }
}

#[async_trait]
impl VideoProvider for Alloha {
    fn id(&self) -> &'static str {
        "alloha"
    }
    fn name(&self) -> &'static str {
        "Alloha"
    }
    fn accent(&self) -> &'static str {
        "#fb923c"
    }
    fn description(&self) -> &'static str {
        "Огромный каталог с русскими и украинскими озвучками; поток отдаётся фирменным iframe-плеером."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let mut data: Option<Value> = None;
        if let Some(tmdb_id) = query.tmdb_id {
            if let Some(found) = fetch_data(ctx, &format!("tmdb={tmdb_id}")).await {
                data = Some(found);
            }
        }
        if data.is_none() {
            if let Some(imdb) = query.imdb_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let imdb = if imdb.starts_with("tt") {
                    imdb.to_string()
                } else {
                    format!("tt{imdb}")
                };
                if let Some(found) = fetch_data(ctx, &format!("imdb={imdb}")).await {
                    data = Some(found);
                }
            }
        }
        if data.is_none() {
            for name in [query.original_title.as_str(), query.title.as_str()] {
                let name = name.trim();
                if name.is_empty() {
                    continue;
                }
                let params = format!("name={}", urlencoding::encode(name));
                if let Some(found) = fetch_data(ctx, &params).await {
                    if same_title(query, &found) {
                        data = Some(found);
                        break;
                    }
                }
            }
        }
        let Some(data) = data else {
            return Ok(Vec::new());
        };
        let title = field_str(&data, "name").unwrap_or_else(|| query.title.clone());
        let note = field_str(&data, "translation").map(|text| {
            let trimmed: String = text.chars().take(140).collect();
            trimmed
        });
        Ok(vec![ProviderMatch {
            id: Self::pseudo_url(&data),
            title,
            url: Self::pseudo_url(&data),
            year: field_str(&data, "year"),
            poster: field_str(&data, "poster"),
            note,
        }])
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let Some(data) = self.data_for_url(ctx, url).await else {
            return Ok(vec![Translation {
                id: url.to_string(),
                name: "Alloha".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            }]);
        };
        let base = url.split('#').next().unwrap_or(url).to_string();
        let mut translations = Vec::new();
        if let Some(map) = data.get("translation_iframe").and_then(Value::as_object) {
            for (tid, entry) in map {
                let Some(name) = field_str(entry, "name") else {
                    continue;
                };
                translations.push(Translation {
                    id: format!("{base}#{tid}"),
                    name: name.clone(),
                    kind: kind_of(&name).to_string(),
                    // Fragment in url: streams() resolves the dub by id.
                    url: format!("{base}#{tid}"),
                });
            }
        }
        if translations.is_empty() {
            if let Some(names) = field_str(&data, "translation") {
                for name in names.split(',') {
                    let name = name.trim();
                    if !name.is_empty() {
                        translations.push(Translation {
                            id: format!("{base}#{name}"),
                            name: name.to_string(),
                            kind: kind_of(name).to_string(),
                            url: format!("{base}#{name}"),
                        });
                    }
                }
            }
        }
        if translations.is_empty() {
            translations.push(Translation {
                id: base.clone(),
                name: "Alloha".to_string(),
                kind: "voice".to_string(),
                url: base,
            });
        }
        Ok(translations)
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let (base, fragment) = match url.split_once('#') {
            Some((base, fragment)) => (base, Some(fragment.to_string())),
            None => (url, None),
        };
        let Some(data) = self.data_for_url(ctx, base).await else {
            return Err(anyhow!(
                "Alloha не нашёл этот тайтл при повторном запросе. Попробуйте обновить поиск."
            ));
        };
        // Resolve the iframe for the requested dub / episode.
        let mut iframe: Option<String> = None;
        let mut voice_name = "Alloha".to_string();
        if let (Some(season), Some(episode)) = (season, episode) {
            if let Some(season_value) = data
                .get("seasons")
                .and_then(|s| s.get(season.to_string()))
            {
                if let Some(episode_value) = season_value
                    .get("episodes")
                    .and_then(|e| e.get(episode.to_string()))
                {
                    if let Some(tid) = &fragment {
                        if let Some(entry) = episode_value
                            .get("translation")
                            .and_then(|t| t.get(tid.as_str()))
                        {
                            iframe = field_str(entry, "iframe");
                            voice_name = field_str(entry, "translation")
                                .or_else(|| field_str(entry, "name"))
                                .unwrap_or(voice_name);
                        }
                    }
                    if iframe.is_none() {
                        iframe = field_str(episode_value, "iframe");
                    }
                }
            }
        }
        if iframe.is_none() {
            if let Some(tid) = &fragment {
                if let Some(entry) = data
                    .get("translation_iframe")
                    .and_then(|t| t.get(tid.as_str()))
                {
                    iframe = field_str(entry, "iframe");
                    voice_name = field_str(entry, "name").unwrap_or(voice_name);
                } else if let Some(map) =
                    data.get("translation_iframe").and_then(Value::as_object)
                {
                    // Fallback translations carry the voice NAME as the
                    // fragment — match it against the map's entries.
                    for entry in map.values() {
                        if field_str(entry, "name").as_deref() == Some(tid.as_str()) {
                            iframe = field_str(entry, "iframe");
                            break;
                        }
                    }
                    if iframe.is_some() {
                        voice_name = tid.clone();
                    }
                }
            }
        }
        let iframe = iframe
            .or_else(|| field_str(&data, "iframe"))
            .ok_or_else(|| anyhow!("Alloha не отдал ссылку плеера для этой озвучки."))?;
        // Alloha's player host 404s without a Referer header — always send one.
        let html = util::fetch_text(&ctx.http, &iframe, Some("https://www.kinopoisk.ru/")).await?;
        let subtitles = extract_subtitles(&html);
        let mut streams = Vec::new();
        for stream_url in util::extract_stream_urls(&html, Some(&iframe)) {
            streams.push(make_stream(
                ctx,
                &stream_url,
                "alloha",
                &voice_name,
                &iframe,
                subtitles.clone(),
            ));
        }
        if streams.is_empty() {
            // Alloha loads its HLS over an obfuscated WebSocket — no
            // direct playlist exists. Fall back to the embedded web
            // player (kind=iframe) instead of failing outright.
            let mut link = make_stream(
                ctx,
                &iframe,
                "alloha",
                &voice_name,
                &iframe,
                subtitles.clone(),
            );
            link.kind = "iframe".to_string();
            link.quality = "WEB".to_string();
            link.label = Some("Веб-плеер Alloha".to_string());
            return Ok(vec![link]);
        }
        Ok(streams)
    }
}
