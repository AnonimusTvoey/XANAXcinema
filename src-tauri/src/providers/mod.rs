pub mod anidub;
pub mod anilibria;
pub mod alloha;
pub mod collaps;
pub mod eneyida;
pub mod extra;
pub mod jacred;
pub mod kinobox;
pub mod kodik;
pub mod torrserv;
pub mod torrentsearch;
pub mod uakino;
pub mod util;
pub mod vidsrc;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use futures::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::http;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMatch {
    pub id: String,
    pub title: String,
    pub url: String,
    pub year: Option<String>,
    pub poster: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Translation {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Subtitle {
    pub url: String,
    pub label: String,
    pub lang: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamLink {
    pub url: String,
    pub quality: String,
    pub kind: String,
    pub provider: String,
    pub voice: String,
    pub headers: Vec<Header>,
    pub subtitles: Vec<Subtitle>,
    pub label: Option<String>,
    pub hdr: bool,
    /// Provider-supplied intro/outro timings (seconds, AniLibria episode
    /// metadata). Fed into the frontend skip resolver as high-confidence
    /// candidates; absent for every other provider.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intro_start: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intro_end: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outro_start: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outro_end: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub provider: String,
    pub name: String,
    pub accent: String,
    pub ok: bool,
    pub error: Option<String>,
    pub matches: Vec<ProviderMatch>,
    /// Intentionally disabled in settings — not a failure, UI shows a
    /// neutral "выключен" badge instead of OFFLINE.
    pub disabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub accent: String,
    pub description: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub title: String,
    #[serde(default)]
    pub original_title: String,
    pub year: Option<String>,
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub imdb_id: Option<String>,
    #[serde(default = "movie_type")]
    pub media_type: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
}

fn movie_type() -> String {
    "movie".to_string()
}

pub struct ProviderCtx {
    pub http: reqwest::Client,
    pub settings: HashMap<String, String>,
    pub cache_dir: PathBuf,
}

impl ProviderCtx {
    pub fn setting(&self, key: &str, fallback: &str) -> String {
        self.settings
            .get(key)
            .cloned()
            .unwrap_or_else(|| fallback.to_string())
    }

    pub fn bool_setting(&self, key: &str, fallback: bool) -> bool {
        self.settings
            .get(key)
            .map(|value| value != "false" && value != "0")
            .unwrap_or(fallback)
    }

    pub fn stream_headers(&self, referer: &str) -> Vec<Header> {
        // Build headers directly: the old comma-join+re-split corrupted
        // the User-Agent (it legitimately contains a comma).
        let mut headers = vec![Header {
            name: "User-Agent".to_string(),
            value: http::USER_AGENT.to_string(),
        }];
        let clean = referer.replace([',', '\n', '\r'], " ");
        if !clean.trim().is_empty() {
            headers.push(Header {
                name: "Referer".to_string(),
                value: clean,
            });
            let origin = http::origin_of(referer);
            if !origin.is_empty() {
                headers.push(Header {
                    name: "Origin".to_string(),
                    value: origin,
                });
            }
        }
        headers
    }
}

#[async_trait]
pub trait VideoProvider: Send + Sync {
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn accent(&self) -> &'static str;
    fn description(&self) -> &'static str;

    async fn search(&self, ctx: &ProviderCtx, query: &SearchQuery)
        -> anyhow::Result<Vec<ProviderMatch>>;

    async fn translations(&self, ctx: &ProviderCtx, url: &str)
        -> anyhow::Result<Vec<Translation>>;

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> anyhow::Result<Vec<StreamLink>>;
}

pub struct ProviderRegistry {
    providers: Vec<Arc<dyn VideoProvider>>,
}

impl ProviderRegistry {
    pub fn new() -> Self {
        Self {
            providers: vec![
                Arc::new(uakino::Uakino),
                Arc::new(eneyida::Eneyida),
                Arc::new(kodik::Kodik),
                Arc::new(anilibria::AniLibria),
                Arc::new(anidub::AniDub),
                Arc::new(alloha::Alloha),
                Arc::new(collaps::Collaps),
                Arc::new(kinobox::Vibix),
                Arc::new(kinobox::Veoveo),
                Arc::new(jacred::JacRed),
                Arc::new(extra::HdRezka),
                Arc::new(extra::GidOnline),
                Arc::new(extra::Kinogo),
                Arc::new(extra::LostFilm),
                Arc::new(extra::MoviesJoy),
                Arc::new(extra::Tubi),
                Arc::new(extra::JffTheater),
                Arc::new(extra::CineBeta),
                Arc::new(vidsrc::Vidsrc),
                Arc::new(torrserv::TorrServerProvider),
                Arc::new(torrentsearch::TorrentSearchProvider),
            ],
        }
    }

    pub fn all(&self) -> &[Arc<dyn VideoProvider>] {
        &self.providers
    }

    pub fn get(&self, id: &str) -> Option<Arc<dyn VideoProvider>> {
        self.providers
            .iter()
            .find(|provider| provider.id() == id)
            .cloned()
    }

    pub fn infos(&self, settings: &HashMap<String, String>) -> Vec<ProviderInfo> {
        self.providers
            .iter()
            .map(|provider| ProviderInfo {
                id: provider.id().to_string(),
                name: provider.name().to_string(),
                accent: provider.accent().to_string(),
                description: provider.description().to_string(),
                enabled: settings
                    .get(&format!("provider_{}", provider.id()))
                    .map(|v| v != "false")
                    .unwrap_or(true),
            })
            .collect()
    }

    pub async fn search_all(&self, ctx: &ProviderCtx, query: &SearchQuery) -> Vec<ProviderStatus> {
        let tasks = self.providers.iter().map(|provider| {
            let provider = provider.clone();
            async move {
                if !ctx.bool_setting(&format!("provider_{}", provider.id()), true) {
                    return ProviderStatus {
                        provider: provider.id().to_string(),
                        name: provider.name().to_string(),
                        accent: provider.accent().to_string(),
                        ok: true,
                        error: Some("Источник отключён в настройках".to_string()),
                        matches: Vec::new(),
                        disabled: true,
                    };
                }
                match tokio::time::timeout(Duration::from_secs(20), provider.search(ctx, query))
                    .await
                {
                    Ok(Ok(mut matches)) => {
                        matches.truncate(24);
                        ProviderStatus {
                            provider: provider.id().to_string(),
                            name: provider.name().to_string(),
                            accent: provider.accent().to_string(),
                            ok: true,
                            error: None,
                            matches,
                            disabled: false,
                        }
                    }
                    Ok(Err(error)) => ProviderStatus {
                        provider: provider.id().to_string(),
                        name: provider.name().to_string(),
                        accent: provider.accent().to_string(),
                        ok: false,
                        error: Some(friendly_error(&error.to_string())),
                        matches: Vec::new(),
                        disabled: false,
                    },
                    Err(_) => ProviderStatus {
                        provider: provider.id().to_string(),
                        name: provider.name().to_string(),
                        accent: provider.accent().to_string(),
                        ok: false,
                        error: Some("Источник не ответил за 20 секунд".to_string()),
                        matches: Vec::new(),
                        disabled: false,
                    },
                }
            }
        });

        join_all(tasks).await
    }
}

pub fn friendly_error(error: &str) -> String {
    let cleaned = error.trim().strip_prefix("Error:").unwrap_or(error).trim();
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("invalid api token") || lower.contains("turnstile") {
        "VidSrc требует свежую браузерную сессию плеера (Turnstile) и не отдал прямой поток. Попробуйте другой источник или TorrServer."
            .to_string()
    } else if lower.contains("cloudflare") || lower.contains("just a moment") {
        "Источник закрыт проверкой Cloudflare. Попробуйте прокси или другой источник.".to_string()
    } else if (lower.contains("127.0.0.1") || lower.contains("localhost"))
        && (lower.contains("запрос") || lower.contains("connect") || lower.contains("refused"))
    {
        "Локальный TorrServer недоступен. Запустите TorrServer на этом ПК или укажите его адрес в настройках."
            .to_string()
    } else if lower.contains("dns") || lower.contains("connect") || lower.contains("timed out") {
        "Сайт источника недоступен. Включите DoH или прокси в настройках.".to_string()
    } else if lower.contains("403") {
        "Источник отклонил запрос (403). Попробуйте прокси или другой источник.".to_string()
    } else if lower.contains("404") {
        "Ничего не найдено на этом источнике.".to_string()
    } else {
        cleaned.to_string()
    }
}

fn episode_code_in(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut i = 0;
    while i + 5 < bytes.len() {
        if bytes[i] == b's' && bytes[i + 3] == b'e' {
            let season: String = bytes[i + 1..i + 3].iter().map(|b| *b as char).collect();
            let episode: String = bytes[i + 4..i + 6.min(bytes.len())].iter().map(|b| *b as char).collect();
            if season.chars().all(|c| c.is_ascii_digit())
                && episode.len() == 2
                && episode.chars().all(|c| c.is_ascii_digit())
            {
                return Some(format!("S{season}E{episode}").to_ascii_uppercase());
            }
        }
        i += 1;
    }
    None
}

/// Some providers (notably Eneyida/HDVBUA) return every episode as separate
/// HLS URLs containing `s01e02` markers. When the caller asked for a
/// specific episode, keep only matching streams; when no URL carries a
/// marker (e.g. VidSrc episode embed URLs), keep the provider's list as is.
/// Matching URLs also get a human-readable episode label for the UI.
pub fn filter_streams_for_episode(
    mut streams: Vec<StreamLink>,
    season: Option<u32>,
    episode: Option<u32>,
) -> Vec<StreamLink> {
    for stream in &mut streams {
        if stream.label.is_none() {
            if let Some(code) = episode_code_in(&stream.url) {
                stream.label = Some(code);
            }
        }
    }
    let (Some(season), Some(episode)) = (season, episode) else {
        return streams;
    };
    let markers = [
        format!("s{season:02}e{episode:02}"),
        format!("s{season}e{episode}"),
    ];
    let filtered: Vec<StreamLink> = streams
        .iter()
        .filter(|stream| {
            let haystack = format!(
                "{} {} {}",
                stream.url,
                stream.label.as_deref().unwrap_or_default(),
                stream.voice
            )
            .to_ascii_lowercase();
            markers.iter().any(|marker| haystack.contains(marker))
        })
        .cloned()
        .collect();
    if filtered.is_empty() {
        // Streams carry episode markers but none match the requested
        // episode: returning everything would play the wrong episode.
        // Only fall back to the full list when nothing is coded at all
        // (embed-style providers where the URL itself selects episode).
        let any_coded = streams.iter().any(|stream| stream.label.is_some());
        if any_coded {
            Vec::new()
        } else {
            streams
        }
    } else {
        filtered
    }
}

pub fn make_stream(
    ctx: &ProviderCtx,
    url: &str,
    provider: &str,
    voice: &str,
    referer: &str,
    subtitles: Vec<Subtitle>,
) -> StreamLink {
    StreamLink {
        url: url.to_string(),
        quality: util::quality_of(url),
        kind: util::guess_kind(url).to_string(),
        provider: provider.to_string(),
        voice: voice.to_string(),
        headers: ctx.stream_headers(referer),
        subtitles,
        label: None,
        hdr: util::is_hdr(url),
        intro_start: None,
        intro_end: None,
        outro_start: None,
        outro_end: None,
    }
}

/// Language tag guessed from a subtitle name/URL («Eng. full» → EN,
/// …/ru/… → RU). Used only for display labels.
fn subtitle_lang_tag(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect();
    for (needle, tag) in [
        ("україн", "UA"),
        ("украин", "UA"),
        ("ukrainian", "UA"),
        ("російськ", "RU"),
        ("русск", "RU"),
        ("russian", "RU"),
        ("english", "EN"),
    ] {
        if lower.contains(needle) {
            return Some(tag);
        }
    }
    for token in compact.split(|ch: char| !ch.is_alphanumeric()) {
        match token {
            "ru" | "rus" => return Some("RU"),
            "uk" | "ukr" => return Some("UA"),
            "en" | "eng" => return Some("EN"),
            _ => {}
        }
    }
    // Path-segment form (…/ru/…, …/eng/…) also survives separators
    // because we split the raw lowercased text on non-letters above;
    // the compact pass covers «eng-full» style names.
    if compact.contains("eng") && (compact.contains("full") || compact.contains("sub")) {
        return Some("EN");
    }
    None
}

fn subtitle_label(url: &str, name: Option<&str>, index: usize) -> (String, Option<String>) {
    let format_name = if url.to_lowercase().contains(".srt") {
        "SRT"
    } else {
        "WebVTT"
    };
    if let Some(name) = name.map(str::trim).filter(|s| !s.is_empty()) {
        let lang = subtitle_lang_tag(name).or_else(|| subtitle_lang_tag(url));
        let label = match lang {
            Some(tag) => format!("Субтитры {tag} • {name}"),
            None => format!("Субтитры • {name}"),
        };
        return (label, lang.map(str::to_lowercase));
    }
    match subtitle_lang_tag(url) {
        Some(tag) => (
            format!("Субтитры {tag} ({format_name})"),
            Some(tag.to_lowercase()),
        ),
        None => (
            format!("Субтитры {} ({format_name})", index + 1),
            None,
        ),
    }
}

/// Best-effort extraction of subtitle tracks next to a player script.
/// Named `cc:[{url,name}]` objects (Collaps/Venom) win over bare URLs:
/// their track names («Eng. full») become the display label. Unnamed
/// tracks get a language tag from the URL or a positional number so
/// several tracks stay distinguishable in the player menu.
pub fn extract_subtitles(html: &str) -> Vec<Subtitle> {
    let source = util::unescape_html_source(html);
    let mut seen = std::collections::HashSet::new();
    let mut subtitles: Vec<Subtitle> = Vec::new();
    let push = |url: &str,
                name: Option<&str>,
                seen: &mut std::collections::HashSet<String>,
                subtitles: &mut Vec<Subtitle>| {
        let url = if url.starts_with("//") {
            format!("https:{url}")
        } else {
            url.to_string()
        };
        if !seen.insert(url.clone()) {
            return;
        }
        let (label, lang) = subtitle_label(&url, name, subtitles.len());
        subtitles.push(Subtitle { url, label, lang });
    };

    // Named objects, both key orders, confined to one {...} object.
    let named_patterns = [
        r#"(?i)"url"\s*:\s*["']([^"']+?\.(?:vtt|srt)[^"']*)["'][^}]{0,120}?"name"\s*:\s*"([^"]{1,80})""#,
        r##"(?i)"name"\s*:\s*"([^"]{1,80})"[^}]{0,120}?"(?:url|src|file)"\s*:\s*["']([^"']+?\.(?:vtt|srt)[^"']*)["']"##,
    ];
    if let Ok(regex) = regex::Regex::new(named_patterns[0]) {
        for captures in regex.captures_iter(&source) {
            push(&captures[1], Some(&captures[2]), &mut seen, &mut subtitles);
        }
    }
    if let Ok(regex) = regex::Regex::new(named_patterns[1]) {
        for captures in regex.captures_iter(&source) {
            push(&captures[2], Some(&captures[1]), &mut seen, &mut subtitles);
        }
    }

    let patterns = [
        r#"(?i)(?:subtitle|sub|vtt|srt|captions?)\s*[:=]\s*["']([^"']+?\.(?:vtt|srt)[^"']*)["']"#,
        r#"(?i)(?:https?:)?//[^"'\s\\<>]+?\.(?:vtt|srt)(?:\?[^"'\s\\<>]*)?"#,
    ];
    for pattern in patterns {
        if let Ok(regex) = regex::Regex::new(pattern) {
            for captures in regex.captures_iter(&source) {
                let url = captures
                    .get(1)
                    .map(|m| m.as_str())
                    .or_else(|| captures.get(0).map(|m| m.as_str()));
                if let Some(url) = url {
                    push(url, None, &mut seen, &mut subtitles);
                }
            }
        }
    }
    subtitles.truncate(8);
    subtitles
}

pub fn json_string(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}
