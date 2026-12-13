use std::collections::{HashSet, VecDeque};
use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use regex::Regex;
use serde_json::Value;

use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Subtitle, Translation, VideoProvider,
};

const MIRRORS: &[&str] = &["https://vidsrc.to", "https://vidsrc.sh"];

pub struct Vidsrc;

fn data_id_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"data-id=["'](\d+)["']"#).expect("vidsrc data id"))
}

fn data_api_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"data-api=["']([^"']+)["']"#).expect("vidsrc data-api"))
}

fn player_url_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""playerUrl"\s*:\s*"([^"]+)""#).expect("vidsrc playerUrl"))
}

fn config_api_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""api"\s*:\s*"([^"]+)""#).expect("vidsrc config api"))
}

fn api_token_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""apiToken"\s*:\s*"([^"]*)""#).expect("vidsrc api token"))
}

fn turnstile_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""turnstile"\s*:\s*(true|false)"#).expect("vidsrc turnstile"))
}

fn stream_base_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""streamBase"\s*:\s*"([^"]+)""#).expect("vidsrc streamBase"))
}

fn config_season_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""season"\s*:\s*(\d+)"#).expect("vidsrc season"))
}

fn config_episode_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""episode"\s*:\s*(\d+)"#).expect("vidsrc episode"))
}

impl Vidsrc {
    fn embed_url(&self, mirror: &str, query: &SearchQuery) -> Option<String> {
        let id = query.tmdb_id?;
        if query.media_type == "movie" {
            Some(format!("{mirror}/embed/movie/{id}"))
        } else {
            let season = query.season.unwrap_or(1);
            let episode = query.episode.unwrap_or(1);
            Some(format!("{mirror}/embed/tv/{id}/{season}/{episode}"))
        }
    }

    fn candidate_embeds(selected: &str) -> Vec<String> {
        let mut urls = vec![selected.to_string()];
        if let Ok(parsed) = reqwest::Url::parse(selected) {
            let path = parsed.path().trim_end_matches('/');
            if path.starts_with("/embed/") {
                if let Some(host) = parsed.host_str() {
                    let origin = format!("{}://{host}", parsed.scheme());
                    if !urls.contains(&origin) {
                        urls.push(format!("{origin}{path}"));
                    }
                }
                for origin in ["https://vidsrc.to", "https://vidsrc.sh", "https://vidsrc.xyz"] {
                    let candidate = format!("{origin}{path}");
                    if !urls.iter().any(|url| url == &candidate) {
                        urls.push(candidate);
                    }
                }
            }
        }
        util::dedupe(urls)
    }

    fn parse_stream_urls(json: &Value) -> (Vec<String>, bool) {
        let value = json
            .pointer("/data/stream_urls")
            .or_else(|| json.get("stream_urls"));
        match value {
            Some(Value::Array(items)) => (
                items
                    .iter()
                    .filter_map(|item| {
                        item.as_str().map(str::to_string).or_else(|| {
                            ["url", "file", "src", "source"]
                                .iter()
                                .find_map(|key| item.get(*key).and_then(Value::as_str))
                                .map(str::to_string)
                        })
                    })
                    .filter(|url| url.starts_with("http"))
                    .collect(),
                false,
            ),
            Some(Value::String(text)) => {
                let urls: Vec<String> = text
                    .lines()
                    .map(str::trim)
                    .filter(|url| url.starts_with("http"))
                    .map(str::to_string)
                    .collect();
                if urls.is_empty() {
                    // The current player wraps URLs in a WASM/ChaCha20
                    // envelope (`vs.wasm_url` + base64 ciphertext).
                    (urls, !text.trim().is_empty())
                } else {
                    (urls, false)
                }
            }
            _ => (Vec::new(), false),
        }
    }

    async fn resolve_stream_api(
        &self,
        ctx: &ProviderCtx,
        html: &str,
        current: &str,
    ) -> (Vec<String>, bool, bool, Option<String>) {
        let source = util::unescape_html_source(html);
        let token = api_token_regex()
            .captures(&source)
            .map(|captures| captures[1].to_string())
            .unwrap_or_default();
        let gated = turnstile_regex()
            .captures(&source)
            .map(|captures| &captures[1] == "true")
            .unwrap_or(false)
            && token.is_empty();
        if gated {
            return (Vec::new(), false, true, None);
        }
        // Movies expose a ready `api` URL; TV pages expose `streamBase`
        // (without season/episode/stream_urls) — build the request from it.
        let api_from_base = stream_base_regex()
            .captures(&source)
            .map(|captures| captures[1].replace("\\/", "/"));
        let mut api = match config_api_regex()
            .captures(&source)
            .map(|captures| captures[1].replace("\\/", "/"))
            .or(api_from_base)
        {
            Some(value) => value,
            None => return (Vec::new(), false, false, None),
        };
        if !api.contains("stream_urls") {
            if !api.contains("season=") {
                if let Some(season) = config_season_regex().captures(&source) {
                    api = format!("{api}&season={}", &season[1]);
                }
            }
            if !api.contains("episode=") {
                if let Some(episode) = config_episode_regex().captures(&source) {
                    api = format!("{api}&episode={}", &episode[1]);
                }
            }
            api = format!("{api}&stream_urls");
        }
        let request_url = if token.is_empty() {
            api.clone()
        } else {
            format!(
                "{}{}api_token={}",
                api,
                if api.contains('?') { "&" } else { "?" },
                urlencoding::encode(&token)
            )
        };
        match util::fetch_json(&ctx.http, &request_url, Some(current)).await {
            Ok(json) => {
                let (urls, encrypted) = Self::parse_stream_urls(&json);
                (urls, encrypted, false, None)
            }
            Err(error) => (Vec::new(), false, false, Some(error.to_string())),
        }
    }

    async fn resolve_ajax(&self, ctx: &ProviderCtx, html: &str, embed: &str) -> Result<Vec<String>> {
        let mut result = Vec::new();
        let Some(data_id) = data_id_regex()
            .captures(html)
            .and_then(|captures| captures.get(1))
            .map(|m| m.as_str().to_string())
        else {
            return Ok(result);
        };
        let Some(origin) = reqwest::Url::parse(embed)
            .ok()
            .map(|url| format!("{}://{}", url.scheme(), url.host_str().unwrap_or_default()))
        else {
            return Ok(result);
        };

        let sources_url = format!("{origin}/ajax/embed/episode/{data_id}/sources");
        if let Ok(sources) = util::fetch_json(&ctx.http, &sources_url, Some(embed)).await {
            if let Some(items) = sources.get("result").and_then(Value::as_array) {
                for item in items.iter().take(4) {
                    // Value::to_string() on a JSON string includes quotes —
                    // normalize number/string ids to a bare token.
                    let source_id = match item.get("id") {
                        Some(Value::String(text)) => text.clone(),
                        Some(Value::Number(number)) => number.to_string(),
                        _ => continue,
                    };
                    let source_url = format!("{origin}/ajax/embed/source/{source_id}");
                    if let Ok(link) = util::fetch_json(&ctx.http, &source_url, Some(embed)).await {
                        if let Some(url) = link.get("url").and_then(Value::as_str) {
                            if url.starts_with("http") {
                                result.push(url.to_string());
                            }
                        }
                    }
                }
            }
        }
        Ok(result)
    }
}

#[async_trait]
impl VideoProvider for Vidsrc {
    fn id(&self) -> &'static str {
        "vidsrc"
    }
    fn name(&self) -> &'static str {
        "VidSrc"
    }
    fn accent(&self) -> &'static str {
        "#f472b6"
    }
    fn description(&self) -> &'static str {
        "Оригинальная английская дорожка и субтитры для фильмов и сериалов."
    }

    async fn search(
        &self,
        _ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let Some(tmdb_id) = query.tmdb_id else {
            return Ok(Vec::new());
        };
        let mut matches = Vec::new();
        for mirror in MIRRORS {
            let Some(url) = self.embed_url(mirror, query) else {
                continue;
            };
            matches.push(ProviderMatch {
                id: format!("{mirror}:{tmdb_id}"),
                title: query.title.clone(),
                url,
                year: query.year.clone(),
                poster: None,
                note: Some(if query.media_type == "movie" {
                    "ENG • Original".to_string()
                } else {
                    format!(
                        "ENG • S{:02}E{:02}",
                        query.season.unwrap_or(1),
                        query.episode.unwrap_or(1)
                    )
                }),
            });
        }
        Ok(matches)
    }

    async fn translations(&self, _ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        Ok(vec![Translation {
            id: url.to_string(),
            name: "ENG • Оригинал + субтитры".to_string(),
            kind: "original".to_string(),
            url: url.to_string(),
        }])
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        _season: Option<u32>,
        _episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        // VidSrc is now a chain rather than a single page:
        // mirror → nested embed → data-api token URL → landing page →
        // player page → stream_urls API. Walk it breadth-first and stop as
        // soon as a direct HLS/MP4 candidate appears.
        let mut queue: VecDeque<(String, String)> = Self::candidate_embeds(url)
            .into_iter()
            .map(|candidate| (candidate, url.to_string()))
            .collect();
        let mut seen = HashSet::new();
        let mut candidates: Vec<String> = Vec::new();
        let mut subtitles: Vec<Subtitle> = Vec::new();
        let mut last_error: Option<String> = None;
        let mut gated = false;
        let mut encrypted = false;

        while let Some((current, referer)) = queue.pop_front() {
            if !seen.insert(current.clone()) || seen.len() > 10 {
                continue;
            }
            let html = match util::fetch_text(&ctx.http, &current, Some(&referer)).await {
                Ok(html) => {
                    // A later mirror answered — forget earlier failures so the
                    // final error never blames a stale fallback mirror.
                    last_error = None;
                    html
                }
                Err(error) => {
                    last_error = Some(error.to_string());
                    continue;
                }
            };

            for subtitle in extract_subtitles(&html) {
                if !subtitles.iter().any(|known| known.url == subtitle.url) {
                    subtitles.push(subtitle);
                }
            }
            candidates.extend(util::extract_stream_urls(&html, Some(&current)));
            if !candidates.is_empty() {
                break;
            }

            if let Ok(ajax_urls) = self.resolve_ajax(ctx, &html, &current).await {
                for candidate in ajax_urls {
                    if candidate.contains(".m3u8") || candidate.contains(".mp4") {
                        candidates.push(candidate);
                    } else if let Ok(page) =
                        util::fetch_text(&ctx.http, &candidate, Some(&current)).await
                    {
                        candidates.extend(util::extract_stream_urls(&page, Some(&candidate)));
                    }
                }
            }
            if !candidates.is_empty() {
                break;
            }

            let (api_urls, api_encrypted, api_gated, api_error) =
                self.resolve_stream_api(ctx, &html, &current).await;
            encrypted |= api_encrypted;
            gated |= api_gated;
            if let Some(error) = api_error {
                last_error = Some(error);
            }
            candidates.extend(api_urls);
            if !candidates.is_empty() {
                break;
            }

            let source = util::unescape_html_source(&html);
            if let Some(captures) = data_api_regex().captures(&source) {
                let api_url = util::absolutize(&current, &captures[1].replace("\\/", "/"));
                if let Ok(json) = util::fetch_json(&ctx.http, &api_url, Some(&current)).await {
                    if let Some(src) = json.get("src").and_then(Value::as_str) {
                        queue.push_back((src.to_string(), current.clone()));
                    }
                }
            }
            if let Some(captures) = player_url_regex().captures(&source) {
                let player_url =
                    util::absolutize(&current, &captures[1].replace("\\/", "/"));
                queue.push_back((player_url, current.clone()));
            }
            for (_label, frame) in util::extract_iframes(&html, &current) {
                if frame.contains("/embed/") {
                    queue.push_back((frame, current.clone()));
                }
            }
        }

        let mut streams = Vec::new();
        for candidate in util::dedupe(candidates) {
            streams.push(make_stream(
                ctx,
                &candidate,
                "vidsrc",
                "ENG",
                url,
                subtitles.clone(),
            ));
        }
        if streams.is_empty() {
            if gated {
                return Err(anyhow!(
                    "VidSrc защищён проверкой Cloudflare Turnstile и не отдаёт прямой поток без браузерной сессии плеера. Попробуйте другой источник или TorrServer."
                ));
            }
            if encrypted {
                return Err(anyhow!(
                    "VidSrc зашифровал список потоков (WASM/ChaCha20) и не отдаёт прямой поток без браузерного плеера. Попробуйте Eneyida, UAKino или TorrServer."
                ));
            }
            let detail = last_error
                .map(|error| format!(" ({error})"))
                .unwrap_or_default();
            return Err(anyhow!(
                "VidSrc не отдал прямой поток{detail}. Для оригинала включите TorrServer или выберите другую озвучку."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}
