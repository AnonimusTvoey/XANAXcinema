//! Zona's «Плеер 2» (Vibix) and «Плеер 4» (VeoVeo) via the Kinobox
//! aggregator — the same free players-by-Kinopoisk API public cinema
//! sites embed. Kinobox returns an iframe URL per balancer type; the
//! Vibix/VeoVeo players then load their streams through obfuscated
//! in-browser JS, so direct HLS extraction is best-effort: we fetch
//! the iframe (and one nested level) looking for a published master
//! playlist and otherwise fail with a clear hint. Their catalogues
//! overlap Collaps, which plays directly.

use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use serde_json::Value;

use super::alloha;
use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Translation, VideoProvider,
};

const PLAYERS_API: &str = "https://api.kinobox.tv/api/players";

pub struct Vibix;
pub struct Veoveo;

struct KinoboxPlayer {
    id: &'static str,
    name: &'static str,
    accent: &'static str,
    kinobox_type: &'static str,
}

/// Kinobox anti-abuse ts token: quantized epoch seconds plus a random
/// session suffix (same scheme public embed clients use).
fn ts_token() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() % 100_000)
        .unwrap_or(0);
    let i = secs % 100;
    let quantized = secs - i + (i - i % 3);
    let session = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() % 100)
        .unwrap_or(0);
    format!("{quantized}.{session}")
}

async fn players(ctx: &ProviderCtx, kinopoisk_id: &str) -> Result<Vec<(String, String)>> {
    let url = format!(
        "{PLAYERS_API}?kinopoisk={}&ts={}",
        urlencoding::encode(kinopoisk_id),
        ts_token()
    );
    let response = ctx
        .http
        .get(&url)
        .header("user-agent", crate::api::http::USER_AGENT)
        .header("accept", "application/json")
        .header("referer", "https://kinohost.web.app/")
        .header("origin", "https://kinohost.web.app")
        .send()
        .await
        .map_err(|error| anyhow!("Kinobox недоступен: {error}"))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(anyhow!("Kinobox ответил HTTP {}", status.as_u16()));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| anyhow!("Kinobox вернул не-JSON ответ."))?;
    let mut players = Vec::new();
    if let Some(items) = value.get("data").and_then(Value::as_array) {
        for item in items {
            let kind = item
                .get("type")
                .or_else(|| item.get("source"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let iframe = item
                .get("iframeUrl")
                .or_else(|| item.get("iframe_url"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            if !kind.is_empty() && !iframe.is_empty() {
                players.push((kind, iframe));
            }
        }
    }
    Ok(players)
}

impl KinoboxPlayer {
    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let Some(kp) = alloha::resolve_kp_id(ctx, query).await else {
            return Ok(Vec::new());
        };
        let found = players(ctx, &kp).await?;
        for (kind, iframe) in found {
            if kind.eq_ignore_ascii_case(self.kinobox_type) {
                return Ok(vec![ProviderMatch {
                    id: iframe.clone(),
                    title: query.title.clone(),
                    url: iframe,
                    year: query.year.clone(),
                    poster: None,
                    note: Some(format!("{} • плеер Kinobox", self.name)),
                }]);
            }
        }
        Ok(Vec::new())
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let mut target = url.to_string();
        if let (Some(season), Some(episode)) = (season, episode) {
            let joiner = if target.contains('?') { '&' } else { '?' };
            target = format!("{target}{joiner}season={season}&episode={episode}");
        }
        let referer = Some("https://kinohost.web.app/");
        let html = util::fetch_text(&ctx.http, &target, referer).await?;
        let subtitles = extract_subtitles(&html);
        let mut urls = util::extract_stream_urls(&html, Some(&target));
        if urls.is_empty() {
            for (_label, nested) in util::extract_iframes(&html, &target).into_iter().take(2) {
                if let Ok(nested_html) = util::fetch_text(&ctx.http, &nested, referer).await {
                    urls.extend(util::extract_stream_urls(&nested_html, Some(&nested)));
                    if !urls.is_empty() {
                        break;
                    }
                }
            }
        }
        if urls.is_empty() {
            // Browser-only player: hand the iframe itself to the
            // in-app web player instead of failing the source.
            let mut link = make_stream(
                ctx,
                &target,
                self.id,
                self.name,
                &target,
                subtitles.clone(),
            );
            link.kind = "iframe".to_string();
            link.quality = "WEB".to_string();
            link.label = Some(format!("Веб-плеер {}", self.name));
            return Ok(vec![link]);
        }
        Ok(urls
            .into_iter()
            .take(4)
            .map(|stream_url| {
                make_stream(
                    ctx,
                    &stream_url,
                    self.id,
                    self.name,
                    &target,
                    subtitles.clone(),
                )
            })
            .collect())
    }

    fn single_translation(&self, url: &str) -> Vec<Translation> {
        vec![Translation {
            id: url.to_string(),
            name: self.name.to_string(),
            kind: "voice".to_string(),
            url: url.to_string(),
        }]
    }
}

const VIBIX: KinoboxPlayer = KinoboxPlayer {
    id: "vibix",
    name: "Vibix",
    accent: "#e879f9",
    kinobox_type: "Vibix",
};

const VEOVEO: KinoboxPlayer = KinoboxPlayer {
    id: "veoveo",
    name: "VeoVeo",
    accent: "#34d399",
    kinobox_type: "VeoVeo",
};

#[async_trait]
impl VideoProvider for Vibix {
    fn id(&self) -> &'static str {
        VIBIX.id
    }
    fn name(&self) -> &'static str {
        VIBIX.name
    }
    fn accent(&self) -> &'static str {
        VIBIX.accent
    }
    fn description(&self) -> &'static str {
        "Каталог Vibix через агрегатор Kinobox (Zona «Плеер 2»); поток — фирменный iframe-плеер."
    }
    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        VIBIX.search(ctx, query).await
    }
    async fn translations(&self, _ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        Ok(VIBIX.single_translation(url))
    }
    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        VIBIX.streams(ctx, url, season, episode).await
    }
}

#[async_trait]
impl VideoProvider for Veoveo {
    fn id(&self) -> &'static str {
        VEOVEO.id
    }
    fn name(&self) -> &'static str {
        VEOVEO.name
    }
    fn accent(&self) -> &'static str {
        VEOVEO.accent
    }
    fn description(&self) -> &'static str {
        "Каталог VeoVeo через агрегатор Kinobox (Zona «Плеер 4»); поток — фирменный iframe-плеер."
    }
    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        VEOVEO.search(ctx, query).await
    }
    async fn translations(&self, _ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        Ok(VEOVEO.single_translation(url))
    }
    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        VEOVEO.streams(ctx, url, season, episode).await
    }
}
