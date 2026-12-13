//! Collaps balancer (Zona's «Плеер 5», datavex embed host).
//!
//! Catalogue API (api.bhcesh.me) is keyed by Kinopoisk id — resolved
//! from the TMDB id through Alloha. The embed page carries a ready
//! VenomPlayer playlist: for movies a `source.hls`, for serials a
//! per-episode `"hls"` next to `"season":N` / `"episode":"M"` markers.
//! The master HLS contains every dub as an audio track, so libmpv can
//! switch voices in-player; translations() only lists their names.

use std::collections::HashSet;
use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use regex::Regex;
use serde_json::Value;

use super::alloha;
use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Translation, VideoProvider,
};

const MIRRORS: &[&str] = &["https://api.bhcesh.me/list", "https://api1644392427.bhcesh.me/list"];
/// Circulating publisher token used by public API clients when the user
/// has not configured their own in Settings.
const PUBLIC_TOKEN: &str = "4c250f7ac0a8c8a658c789186b9a58a5";

pub struct Collaps;

fn token(ctx: &ProviderCtx) -> String {
    let configured = ctx.setting("collaps_token", "");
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

fn audio_names_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""names"\s*:\s*\[([^\]]*)\]"#).expect("collaps audio names"))
}

fn quoted_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // Names may contain escaped quotes (studio nicknames in «…»),
    // a naive [^"]+ split would break one dub into two entries.
    RE.get_or_init(|| Regex::new(r#""((?:[^"\\]|\\.)+)""#).expect("quoted strings"))
}

fn hls_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    // Serial playlists quote the key (`"hls":"…"`), the movie source
    // block leaves it bare (`hls: "…"`).
    RE.get_or_init(|| {
        Regex::new(r#""?hls"?\s*:\s*"(https?://[^"]+?\.m3u8[^"]*)""#).expect("collaps hls")
    })
}

fn audio_names(html: &str) -> Vec<String> {
    // Dubs differ per season (e.g. ТВ-3 in S1, Universal Russia later),
    // so union the names of every episode object instead of taking the
    // first season the shuffled playlist happens to start with.
    let mut names = Vec::new();
    for captures in audio_names_regex().captures_iter(html) {
        for inner in quoted_regex().captures_iter(&captures[1]) {
            let name = util::clean_text(&inner[1].replace("\\\"", "\"").replace("\\\\", "\\"));
            if !name.is_empty() && name != "delete" {
                names.push(name);
            }
        }
    }
    util::dedupe(names)
}

/// Slice of the embed page belonging to one episode (its `cc` subtitle
/// objects included), so subtitle extraction does not collect tracks
/// from every episode of the serial.
fn episode_segment(html: &str, season: Option<u32>, episode: Option<u32>) -> &str {
    let (Some(season), Some(episode)) = (season, episode) else {
        return html;
    };
    let season_marker = format!("\"season\":{season},");
    let Some(season_start) = html.find(&season_marker) else {
        return html;
    };
    let episode_marker = format!("\"episode\":\"{episode}\"");
    let Some(relative) = html[season_start..].find(&episode_marker) else {
        return html;
    };
    let start = season_start + relative;
    let search_from = start + episode_marker.len();
    let end = html[search_from..]
        .find("\"episode\":")
        .map(|offset| search_from + offset)
        .unwrap_or(html.len());
    &html[start..end]
}

/// Extract the HLS URL for one episode from the embed playlist, or the
/// movie `source.hls` when no episode is requested.
fn episode_hls(html: &str, season: Option<u32>, episode: Option<u32>) -> Option<String> {
    let clean = |url: &str| util::unescape_html_source(url);
    if let (Some(season), Some(episode)) = (season, episode) {
        // Trailing comma matters: playlist season order is shuffled,
        // so bare `"season":1` could land inside `"season":10`.
        let season_marker = format!("\"season\":{season},");
        let season_start = html.find(&season_marker)?;
        let episode_marker = format!("\"episode\":\"{episode}\"");
        let episode_start = html[season_start..].find(&episode_marker)? + season_start;
        let after = &html[episode_start..];
        if let Some(captures) = hls_regex().captures(after) {
            return Some(clean(&captures[1]));
        }
        return None;
    }
    // Movie (or whole-serial) page: the first source block wins. Skip
    // the player-bootstrap code by looking for a quoted "hls" key with
    // a real https URL — the JS regex literal in ch() never matches.
    hls_regex()
        .captures(html)
        .map(|captures| clean(&captures[1]))
}

#[async_trait]
impl VideoProvider for Collaps {
    fn id(&self) -> &'static str {
        "collaps"
    }
    fn name(&self) -> &'static str {
        "Collaps"
    }
    fn accent(&self) -> &'static str {
        "#22d3ee"
    }
    fn description(&self) -> &'static str {
        "Фильмы и сериалы с несколькими русскими дорожками в одном HLS-потоке (Zona «Плеер 5»)."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        // Collaps catalogue is keyed by Kinopoisk id (resolved via
        // Alloha) or by numeric IMDb id without the `tt` prefix.
        let mut id_params: Vec<String> = Vec::new();
        if let Some(kp) = alloha::resolve_kp_id(ctx, query).await {
            id_params.push(format!("kinopoisk_id={kp}"));
        }
        if let Some(imdb) = query.imdb_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let digits: String = imdb.chars().filter(|ch| ch.is_ascii_digit()).collect();
            if !digits.is_empty() {
                let param = format!("imdb_id={digits}");
                if !id_params.contains(&param) {
                    id_params.push(param);
                }
            }
        }
        if id_params.is_empty() {
            // Neither id resolved — not an outage, stay neutral.
            return Ok(Vec::new());
        }
        let tok = token(ctx);
        let mut last_error: Option<anyhow::Error> = None;
        let mut seen: HashSet<String> = HashSet::new();
        let mut matches = Vec::new();
        for mirror in MIRRORS {
          for id_param in &id_params {
            let url = format!(
                "{mirror}?token={}&{id_param}",
                urlencoding::encode(&tok)
            );
            let value = match util::fetch_json(&ctx.http, &url, Some("https://collaps.ws/")).await
            {
                Ok(value) => value,
                Err(error) => {
                    last_error = Some(error);
                    continue;
                }
            };
            let results = value
                .get("results")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for item in &results {
                let Some(iframe) = field_str(item, "iframe_url") else {
                    continue;
                };
                if !seen.insert(iframe.clone()) {
                    continue;
                }
                let title = field_str(item, "name").unwrap_or_else(|| query.title.clone());
                let quality = field_str(item, "quality").unwrap_or_default();
                let kind = field_str(item, "type").unwrap_or_default();
                let note = match (quality.is_empty(), kind.is_empty()) {
                    (false, false) => Some(format!("{quality} • {kind}")),
                    (false, true) => Some(quality),
                    _ => None,
                };
                matches.push(ProviderMatch {
                    id: iframe.clone(),
                    title,
                    url: iframe,
                    year: field_str(item, "year"),
                    poster: field_str(item, "poster"),
                    note,
                });
            }
            if !matches.is_empty() {
                break;
            }
          }
            if !matches.is_empty() {
                break;
            }
        }
        if matches.is_empty() {
            if let Some(error) = last_error {
                return Err(error);
            }
        }
        Ok(matches)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let target = url.split('#').next().unwrap_or(url);
        let html = util::fetch_text(&ctx.http, target, Some("https://www.kinopoisk.ru/")).await?;
        let names = audio_names(&html);
        if names.is_empty() {
            return Ok(vec![Translation {
                id: url.to_string(),
                name: "Collaps".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            }]);
        }
        Ok(names
            .into_iter()
            .enumerate()
            .map(|(index, name)| Translation {
                id: format!("{target}#{index}"),
                name,
                kind: "voice".to_string(),
                // Fragment is informational: all dubs live inside the
                // single master HLS as audio tracks for libmpv.
                url: format!("{target}#{index}"),
            })
            .collect())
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
        let mut target = base.to_string();
        if let (Some(season), Some(episode)) = (season, episode) {
            let joiner = if target.contains('?') { '&' } else { '?' };
            target = format!("{target}{joiner}season={season}&episode={episode}");
        }
        let html = util::fetch_text(&ctx.http, &target, Some("https://www.kinopoisk.ru/")).await?;
        let subtitles =
            extract_subtitles(episode_segment(&html, season, episode));
        let mut voice = "Collaps".to_string();
        if let Some(index) = fragment.and_then(|f| f.parse::<usize>().ok()) {
            if let Some(name) = audio_names(&html).into_iter().nth(index) {
                voice = name;
            }
        }
        let mut candidates = Vec::new();
        if let Some(hls) = episode_hls(&html, season, episode) {
            candidates.push(hls);
        }
        // Generic extraction as a movie fallback only: on a serial page
        // the first master playlist belongs to some other episode, and
        // silently playing the wrong episode is worse than an error.
        if candidates.is_empty() && season.is_none() && episode.is_none() {
            candidates = util::extract_stream_urls(&html, Some(&target))
                .into_iter()
                .filter(|candidate| candidate.contains("master.m3u8") || candidate.contains(".m3u8"))
                .take(1)
                .collect();
        }
        if candidates.is_empty() {
            return Err(anyhow!(
                "Collaps не отдал HLS этого эпизода в своём плеере. Попробуйте открыть тайтл заново или выбрать другой источник."
            ));
        }
        Ok(candidates
            .into_iter()
            .map(|stream_url| {
                make_stream(
                    ctx,
                    &stream_url,
                    "collaps",
                    &voice,
                    &target,
                    subtitles.clone(),
                )
            })
            .collect())
    }
}
