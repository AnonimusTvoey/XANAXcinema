use std::collections::HashSet;
use std::time::Duration;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use futures::future::join_all;
use regex::Regex;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use urlencoding::encode;

use super::{
    make_stream, torrserv, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink, Translation,
    VideoProvider,
};

/// Working torrent/magnet sources confirmed by probe2.log:
/// rutor.info, nyaa.si, rutracker.org, therarbg.com, toloka.to, nnmclub.to.
/// These need no API key, registration or auth — plain HTTP GET/POST only.
/// Playback goes through the local TorrServer (add magnet → list files →
/// stream the largest video file), same as the TorrServer provider.
pub struct TorrentSearchProvider;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentHit {
    pub hash: String,
    pub title: String,
    pub link: String,
    pub size: Option<i64>,
    pub seeders: Option<i64>,
    pub source: String,
}

fn site_search_base(site: &str, query: &str) -> String {
    let encoded = encode(query.trim());
    match site {
        "rutor" => format!("https://rutor.info/search/{encoded}"),
        "nyaa" => format!("https://nyaa.si/?q={encoded}&s=seeders&o=desc"),
        "rutracker" => format!("https://rutracker.org/forum/tracker.php?nm={encoded}"),
        "therarbg" => format!("https://therarbg.com/search/{encoded}"),
        "toloka" => format!("https://toloka.to/search/{encoded}"),
        "nnmclub" => format!("https://nnmclub.to/forum/tracker.php?nm={encoded}"),
        _ => format!("https://{site}/search/{encoded}"),
    }
}

fn decode_base32_btih(token: &str) -> Option<String> {
    // RFC 4648 base32 (A-Z2-7, no padding) → 20-byte info hash → hex.
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut bits: u32 = 0;
    let mut nbits: u32 = 0;
    let mut out: Vec<u8> = Vec::with_capacity(20);
    for ch in token.chars().filter(|c| *c != '=') {
        let value = alphabet
            .iter()
            .position(|&b| b.eq_ignore_ascii_case(&(ch as u8)))?;
        bits = (bits << 5) | value as u32;
        nbits += 5;
        if nbits >= 8 {
            nbits -= 8;
            out.push((bits >> nbits) as u8);
        }
    }
    if out.len() != 20 {
        return None;
    }
    Some(out.iter().map(|b| format!("{b:02x}")).collect())
}

/// Extract a 40-char info hash from a magnet link (`btih:` token, hex or
/// base32) or a `.torrent` download URL. This is the value TorrServer needs.
pub fn info_hash_of(link: &str) -> Option<String> {
    let needle = link.to_ascii_lowercase();
    if let Some(rest) = needle.split("btih:").nth(1) {
        let token = rest
            .split(['&', ' ', '\n', '"', '\'', '<'])
            .next()
            .unwrap_or_default()
            .trim();
        let hex: String = token
            .chars()
            .filter(|ch| ch.is_ascii_hexdigit())
            .collect::<String>()
            .to_ascii_lowercase();
        if hex.len() == 40 && token.len() <= 40 {
            return Some(hex);
        }
        if token.len() == 32 {
            if let Some(decoded) = decode_base32_btih(token) {
                return Some(decoded);
            }
        }
    }
    // Some torrent URLs expose the hash directly.
    for capture in Regex::new(r#"(?i)([a-f0-9]{40})"#)
        .ok()?
        .captures_iter(&needle)
    {
        if let Some(matched) = capture.get(1) {
            return Some(matched.as_str().to_string());
        }
    }
    None
}

pub fn collect_hits(html: &str, base: &str, fallback_title: Option<&str>) -> Vec<TorrentHit> {
    let document = Html::parse_document(html);
    let selector = Selector::parse("a[href]").expect("anchor selector");
    let mut hits = Vec::new();
    let mut seen = HashSet::new();

    for anchor in document.select(&selector) {
        let Some(href) = anchor.value().attr("href") else { continue };
        // listing magnet links are usually icon-only anchors (no text)
        let hash = info_hash_of(href);
        let Some(hash) = hash else { continue };
        if !seen.insert(hash.clone()) {
            continue;
        }
        let text = util::clean_text(&anchor.text().collect::<Vec<_>>().join(" "));
        let title = if text.len() >= 2 {
            text
        } else {
            fallback_title.unwrap_or_default().to_string()
        };
        hits.push(TorrentHit {
            hash,
            title,
            link: util::absolutize(base, href),
            size: None,
            seeders: None,
            source: util::host_of(base),
        });
    }
    hits
}

/// Detail-page candidates from a listing (torrent topic links). Magnets
/// usually live on the detail page, not in search-result rows.
fn detail_candidates(html: &str, base: &str) -> Vec<(String, String)> {
    let document = Html::parse_document(html);
    let selector = Selector::parse("a[href]").expect("anchor selector");
    let mut result: Vec<(String, String)> = Vec::new();
    let mut seen = HashSet::new();
    for anchor in document.select(&selector) {
        let Some(href) = anchor.value().attr("href") else { continue };
        let lower = href.to_ascii_lowercase();
        let looks_like_detail = lower.contains("/torrent/")
            || lower.contains("/view/")
            || lower.contains("viewtopic")
            || lower.contains("tracker.php")
            || lower.contains("/t");
        if !looks_like_detail || lower.contains("magnet:") {
            continue;
        }
        let text = util::clean_text(&anchor.text().collect::<Vec<_>>().join(" "));
        if text.len() < 8 {
            continue;
        }
        let url = util::absolutize(base, href);
        if seen.insert(url.clone()) {
            result.push((text, url));
            if result.len() >= 8 {
                break;
            }
        }
    }
    result
}

pub async fn search_site(client: &reqwest::Client, site: &str, query: &str) -> Result<Vec<TorrentHit>> {
    let url = site_search_base(site, query);
    let html = tokio::time::timeout(
        Duration::from_secs(6),
        util::fetch_text(client, &url, Some(&url)),
    )
    .await
    .map_err(|_| anyhow!("таймаут поиска на {site}"))??;
    let base = util::host_of(&url);
    let mut hits = collect_hits(&html, &base, None);

    if hits.is_empty() {
        // Follow detail pages (in parallel) — magnets live there.
        let candidates = detail_candidates(&html, &util::absolutize(&url, "/"));
        let fetched = join_all(candidates.iter().map(|(title, link)| {
            let search_url = url.clone();
            async move {
                let page = tokio::time::timeout(
                    Duration::from_secs(5),
                    util::fetch_text(client, link, Some(&search_url)),
                )
                .await;
                (title, page)
            }
        }))
        .await;
        let mut seen: HashSet<String> = hits.iter().map(|hit| hit.hash.clone()).collect();
        for (title, page) in fetched {
            if let Ok(Ok(detail_html)) = page {
                for hit in collect_hits(&detail_html, &base, Some(title)) {
                    if seen.insert(hit.hash.clone()) {
                        hits.push(hit);
                    }
                }
            }
        }
    }
    Ok(hits)
}

/// Shared TorrServer playback for torrent-index providers
/// (TorrentSearch, JacRed): add the magnet, poll until file metadata
/// arrives, then expose every video file as its own stream — files
/// matching the requested episode first (season packs name them
/// S01E05-style), largest first otherwise.
pub(crate) async fn stream_torrent_hash(
    ctx: &ProviderCtx,
    hash: &str,
    magnet: &str,
    provider_id: &str,
    voice: &str,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<Vec<StreamLink>> {
    let base = torrserv::base_url(ctx);
    let hint = ctx.setting("torrserver_path", "");
    torrserv::ensure_server(
        &ctx.http,
        &base,
        Some(&hint),
        Some(&ctx.cache_dir),
        ctx.bool_setting("torrserver_auto_download", true),
    )
    .await?;
    torrserv::add(&ctx.http, &base, magnet).await?;

    let video_exts = ["mkv", "mp4", "avi", "webm", "mov", "m2ts", "wmv", "ts"];
    let mut videos: Vec<torrserv::TorrentFile> = Vec::new();
    for _ in 0..12 {
        if let Ok(torrents) = torrserv::list(&ctx.http, &base).await {
            if let Some(torrent) = torrents
                .iter()
                .find(|t| t.hash.eq_ignore_ascii_case(hash))
            {
                videos = torrent
                    .files
                    .iter()
                    .filter(|file| {
                        file.path
                            .rsplit('.')
                            .next()
                            .map(|ext| video_exts.contains(&ext.to_ascii_lowercase().as_str()))
                            .unwrap_or(false)
                    })
                    .cloned()
                    .collect();
                if !videos.is_empty() {
                    break;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(900)).await;
    }

    let matches_episode = |file: &torrserv::TorrentFile| match (season, episode) {
        (Some(s), Some(e)) => torrserv::episode_file_matches(&file.path, s, e),
        _ => false,
    };
    videos.sort_by(|a, b| {
        matches_episode(b)
            .cmp(&matches_episode(a))
            .then_with(|| b.length.cmp(&a.length))
    });
    // Season pack: when episode-named files exist, other episodes are
    // wrong content — keep only the requested episode's files.
    if season.is_some() && episode.is_some() && videos.iter().any(&matches_episode) {
        videos.retain(&matches_episode);
    }

    if videos.is_empty() {
        let stream_url = format!("{base}/stream/{hash}?play");
        let mut link = make_stream(
            ctx,
            &stream_url,
            provider_id,
            voice,
            &stream_url,
            Vec::new(),
        );
        link.kind = "file".to_string();
        link.label = Some(format!("Торрент {hash}"));
        return Ok(vec![link]);
    }

    Ok(videos
        .into_iter()
        .take(8)
        .map(|file| {
            let encoded = file
                .path
                .split('/')
                .map(urlencoding::encode)
                .collect::<Vec<_>>()
                .join("/");
            let stream_url = format!(
                "{base}/stream/{encoded}?link={hash}&index={}&play",
                file.id
            );
            let mut link = make_stream(
                ctx,
                &stream_url,
                provider_id,
                voice,
                &stream_url,
                Vec::new(),
            );
            link.kind = "file".to_string();
            link.quality = file.quality.clone();
            link.label = Some(format!("Торрент • {}", file.path));
            link
        })
        .collect())
}

#[async_trait]
impl VideoProvider for TorrentSearchProvider {
    fn id(&self) -> &'static str {
        "torrentsearch"
    }
    fn name(&self) -> &'static str {
        "Torrent Search"
    }
    fn accent(&self) -> &'static str {
        "#f59e0b"
    }
    fn description(&self) -> &'static str {
        "Поиск торрентов/магнетов по рабочим доменам (rutor, nyaa, rutracker, toloka, nnmclub, therarbg). Смотреть без скачивания через встроенный движок."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let sites = ["rutor", "nyaa", "rutracker", "toloka", "nnmclub", "therarbg"];
        let mut needles: Vec<String> = Vec::new();
        for candidate in [query.title.trim(), query.original_title.trim()] {
            if !candidate.is_empty()
                && !needles.iter().any(|n| n.eq_ignore_ascii_case(candidate))
            {
                needles.push(candidate.to_string());
            }
        }
        if needles.is_empty() {
            needles.push(query.title.trim().to_string());
        }

        // All sites × titles in parallel — the registry gives this
        // provider 20s total; sequential site walks always blew it.
        let tasks: Vec<_> = sites
            .iter()
            .flat_map(|site| {
                needles.iter().map(move |needle| {
                    let site_ref: &str = site;
                    let client = &ctx.http;
                    async move {
                        tokio::time::timeout(
                            Duration::from_secs(10),
                            search_site(client, site_ref, needle),
                        )
                        .await
                    }
                })
            })
            .collect();
        let results = join_all(tasks).await;

        let mut matches = Vec::new();
        let mut seen_hashes: HashSet<String> = HashSet::new();
        let mut first_error: Option<String> = None;
        for result in results {
            match result {
                Ok(Ok(hits)) => {
                    for hit in hits {
                        if seen_hashes.insert(hit.hash.clone()) {
                            matches.push(ProviderMatch {
                                id: hit.hash.clone(),
                                title: if hit.title.is_empty() {
                                    hit.hash.clone()
                                } else {
                                    hit.title.clone()
                                },
                                url: format!("torrent://{}", hit.hash),
                                year: None,
                                poster: None,
                                note: Some(hit.source.clone()),
                            });
                        }
                    }
                }
                Ok(Err(error)) => {
                    if first_error.is_none() {
                        first_error = Some(error.to_string());
                    }
                }
                Err(_) => {
                    if first_error.is_none() {
                        first_error = Some("таймаут поиска".to_string());
                    }
                }
            }
        }
        if matches.is_empty() {
            return Err(match first_error {
                Some(message) => anyhow!("Торрент-поиск недоступен: {message}"),
                None => anyhow!("Торрент-поиск не вернул совпадений"),
            });
        }
        Ok(matches)
    }

    async fn translations(&self, _ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        Ok(vec![Translation {
            id: url.to_string(),
            name: "Torrent • Original".to_string(),
            kind: "original".to_string(),
            url: url.to_string(),
        }])
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let hash = url
            .trim_start_matches("torrent://")
            .split(['?', '&', '#'])
            .next()
            .unwrap_or_default()
            .to_string();
        if hash.is_empty() {
            return Err(anyhow!("Некорректный torrent hash"));
        }
        let magnet = format!("magnet:?xt=urn:btih:{hash}");
        stream_torrent_hash(ctx, &hash, &magnet, "torrentsearch", "Original", season, episode)
            .await
    }
}
