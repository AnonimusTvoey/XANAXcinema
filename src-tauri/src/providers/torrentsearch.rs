use std::collections::HashSet;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use regex::Regex;
use scraper::{Html, Selector};
use urlencoding::encode;

use super::{
    make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink, Translation,
    VideoProvider,
};

/// Working torrent/magnet sources confirmed by probe2.log:
/// rutor.info, nyaa.si, rutracker.org, therarbg.com, toloka.to, nnmclub.to.
/// These need no API key, registration or auth — plain HTTP GET/POST only.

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
        "nyaa" => format!("https://nyaa.si/?q={encoded}&s=0"),
        "rutracker" => format!("https://rutracker.org/forum/tracker.php?nm={encoded}"),
        "therarbg" => format!("https://torrarbg.com/search/{encoded}"),
        "toloka" => format!("https://toloka.to/search/{encoded}"),
        "nnmclub" => format!("https://nnmclub.to/forum/tracker.php?nm={encoded}"),
        _ => format!("https://{site}/search/{encoded}"),
    }
}

/// Extract a 40-char info hash from a magnet link (`btih:` token) or a
/// `.torrent` download URL. This is the value the built-in engine needs.
pub fn info_hash_of(link: &str) -> Option<String> {
    let needle = link.to_ascii_lowercase();
    if let Some(rest) = needle.split("btih:").nth(1) {
        let token = rest
            .split(['&', ' ', '\n'])
            .next()
            .unwrap_or_default()
            .trim();
        let hex = token
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric())
            .filter(|ch| ch.is_ascii_hexdigit())
            .collect::<String>();
        if hex.len() == 40 {
            return Some(hex);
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

pub fn collect_hits(html: &str, base: &str) -> Vec<TorrentHit> {
    let document = Html::parse_document(html);
    let selector = Selector::parse("a[href]").expect("anchor selector");
    let mut hits = Vec::new();
    let mut seen = HashSet::new();

    for anchor in document.select(&selector) {
        let Some(href) = anchor.value().attr("href") else { continue };
        let text = util::clean_text(&anchor.text().collect::<Vec<_>>().join(" "));
        if text.len() < 2 { continue; }
        let url = util::absolutize(base, href);
        let hash = info_hash_of(&url);
        if let Some(hash) = hash {
            if seen.insert(hash.clone()) {
                hits.push(TorrentHit {
                    hash,
                    title: text.clone(),
                    link: url.clone(),
                    size: None,
                    seeders: None,
                    source: base.to_string(),
                });
            }
        }
    }
    hits.truncate(24);
    hits
}

pub async fn search_site(client: &reqwest::Client, site: &str, query: &str) -> Result<Vec<TorrentHit>> {
    let url = site_search_base(site, query);
    let html = util::fetch_text(client, &url, Some(&url)).await?;
    let base = util::host_of(&url);
    Ok(collect_hits(&html, &base))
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
        let needle = query.title.trim().to_ascii_lowercase();
        let mut matches = Vec::new();
        let sites = ["rutor", "nyaa", "rutracker", "toloka", "nnmclub", "therarbg"];
        for site in sites {
            match tokio::time::timeout(
                std::time::Duration::from_secs(15),
                search_site(&ctx.http, site, &needle),
            )
            .await
            {
                Ok(Ok(hits)) => {
                    for hit in hits {
                        matches.push(ProviderMatch {
                            id: hit.hash.clone(),
                            title: hit.title.clone(),
                            url: format!("torrent://{}", hit.hash),
                            year: None,
                            poster: None,
                            note: Some(hit.source.clone()),
                        });
                    }
                }
                Ok(Err(error)) => {
                    // Skip a dead site silently; the registry already filters by friendly_error.
                    continue;
                }
                Err(_) => continue,
            }
        }
        if matches.is_empty() {
            return Err(anyhow!("Торрент-поиск не вернул совпадений"));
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
        _season: Option<u32>,
        _episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let hash = url
            .trim_start_matches("torrent://")
            .split(['?', '&'])
            .next()
            .unwrap_or_default()
            .to_string();
        if hash.is_empty() {
            return Err(anyhow!("Некорректный torrent hash"));
        }
        // Built-in engine stream endpoint: mpv reads bytes on-the-fly, no full download.
        let stream_url = format!(
            "http://127.0.0.1:8091/stream/{hash}?play"
        );
        let mut link = make_stream(
            ctx,
            &stream_url,
            "torrentsearch",
            "Original",
            &stream_url,
            Vec::new(),
        );
        link.kind = "magnet".to_string();
        link.quality = "Auto".to_string();
        link.label = Some(format!("Торрент {hash}"));
        Ok(vec![link])
    }
}