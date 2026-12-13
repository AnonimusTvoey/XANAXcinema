//! JacRed self-hosted torrent aggregator (docs.jacred.stream).
//!
//! JacRed is a user-run instance (Docker / Windows exe, port 9117)
//! aggregating ~25 RU torrent trackers into a local FileDB with a
//! Native JSON API. Search goes by IMDb/Kinopoisk/TMDB id (resolved
//! through Alloha on the JacRed side) or by title; playback reuses the
//! TorrServer stream path shared with TorrentSearch.
//!
//! Disabled until the user points `jacred_url` at their instance in
//! Settings — an unconfigured JacRed stays neutral (0 matches, no
//! OFFLINE badge), exactly like Kodik without a token.

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use serde_json::Value;

use super::torrentsearch;
use super::{
    util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink, Translation, VideoProvider,
};

pub struct JacRed;

fn field_str(value: &Value, key: &str) -> Option<String> {
    match value.get(key) {
        Some(Value::String(text)) if !text.is_empty() => Some(text.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn base_url(ctx: &ProviderCtx) -> String {
    ctx.setting("jacred_url", "")
        .trim()
        .trim_end_matches('/')
        .to_string()
}

#[async_trait]
impl VideoProvider for JacRed {
    fn id(&self) -> &'static str {
        "jacred"
    }
    fn name(&self) -> &'static str {
        "JacRed"
    }
    fn accent(&self) -> &'static str {
        "#facc15"
    }
    fn description(&self) -> &'static str {
        "Свой JacRed (25 торрент-трекеров, локальная FileDB): укажите адрес инстанса в настройках. Смотреть через TorrServer."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let base = base_url(ctx);
        if base.is_empty() {
            return Ok(Vec::new());
        }
        let apikey = ctx.setting("jacred_apikey", "");
        let apikey = apikey.trim();
        // ID search is exact on the JacRed side (Alloha resolve +
        // FileDB); fall back to the localized/original title.
        let search_term = query
            .imdb_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                if s.starts_with("tt") {
                    s.to_string()
                } else {
                    format!("tt{s}")
                }
            })
            .unwrap_or_else(|| query.title.trim().to_string());
        let kind = if query.media_type == "movie" {
            "movie"
        } else {
            "serial"
        };
        let build_url = |term: &str| {
            let mut url = format!(
                "{base}/api/v1.0/torrents?search={}&type={kind}",
                urlencoding::encode(term)
            );
            if let Some(year) = query.year.as_deref().filter(|y| !y.trim().is_empty()) {
                url.push_str(&format!("&year={}", urlencoding::encode(year.trim())));
            }
            if !apikey.is_empty() {
                url.push_str(&format!("&apikey={}", urlencoding::encode(apikey)));
            }
            url
        };
        let fetch_items = |term: String| {
            let base = base.clone();
            let url = build_url(&term);
            let http = ctx.http.clone();
            async move {
                let value = util::fetch_json(&http, &url, Some(&base))
                    .await
                    .map_err(|error| {
                        anyhow!(
                            "JacRed недоступен ({base}). Проверьте адрес и apikey в настройках: {error}"
                        )
                    })?;
                // Native API returns a bare array; tolerate wrapped
                // shapes ({results|items|data:[…]}) across instances.
                let items = value
                    .as_array()
                    .cloned()
                    .or_else(|| {
                        ["results", "items", "data"]
                            .iter()
                            .find_map(|key| value.get(*key).and_then(Value::as_array).cloned())
                    })
                    .unwrap_or_default();
                Ok::<Vec<Value>, anyhow::Error>(items)
            }
        };
        let mut items = fetch_items(search_term.clone()).await?;
        // ID search needs Alloha resolve on the JacRed side; instances
        // without it return empty for tt… queries — retry by title.
        if items.is_empty() && search_term.starts_with("tt") && !query.title.trim().is_empty() {
            items = fetch_items(query.title.trim().to_string()).await?;
        }
        let mut matches = Vec::new();
        for item in &items {
            let magnet = field_str(item, "magnet").unwrap_or_default();
            if magnet.is_empty() {
                continue;
            }
            let Some(hash) = torrentsearch::info_hash_of(&magnet) else {
                continue;
            };
            let title = field_str(item, "title").unwrap_or_else(|| query.title.clone());
            let tracker = field_str(item, "tracker").unwrap_or_else(|| "JacRed".to_string());
            let seeders = item
                .get("seeders")
                .and_then(Value::as_i64)
                .map(|n| n.to_string());
            let size_gb = item
                .get("size")
                .and_then(Value::as_i64)
                .map(|bytes| format!("{:.1} ГБ", bytes as f64 / 1_073_741_824.0));
            let note = [Some(tracker), seeders.map(|s| format!("сиды {s}")), size_gb]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(" • ");
            // Carry the full magnet (with trackers) in the URL; streams()
            // recovers the hash and hands the magnet to TorrServer.
            matches.push(ProviderMatch {
                id: hash,
                title,
                url: magnet,
                year: field_str(item, "year"),
                poster: None,
                note: Some(note),
            });
            if matches.len() >= 24 {
                break;
            }
        }
        Ok(matches)
    }

    async fn translations(&self, _ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        Ok(vec![Translation {
            id: url.to_string(),
            name: "JacRed • TorrServer".to_string(),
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
        let magnet = url.trim();
        let Some(hash) = torrentsearch::info_hash_of(magnet) else {
            return Err(anyhow!("JacRed не вернул magnet-ссылку раздачи."));
        };
        torrentsearch::stream_torrent_hash(ctx, &hash, magnet, "jacred", "Original", season, episode)
            .await
    }
}
