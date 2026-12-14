use std::collections::HashSet;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use serde_json::Value;

use super::{
    json_string, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Translation, VideoProvider,
};

const API: &str = "https://aniliberty.top/api/v1";
const SITE: &str = "https://anilibria.top";

pub struct AniLibria;

fn internal_url(id: i64) -> String {
    format!("anilibria:{id}")
}

fn parse_id(url: &str) -> Option<i64> {
    url.strip_prefix("anilibria:")?.parse().ok()
}

fn range_secs(episode: &Value, key: &str) -> (Option<f64>, Option<f64>) {
    let start = episode
        .pointer(&format!("/{key}/start"))
        .and_then(Value::as_f64);
    let stop = episode
        .pointer(&format!("/{key}/stop"))
        .and_then(Value::as_f64);
    match (start, stop) {
        (Some(s), Some(e)) if e > s && s >= 0.0 => (Some(s), Some(e)),
        _ => (None, None),
    }
}

#[async_trait]
impl VideoProvider for AniLibria {
    fn id(&self) -> &'static str {
        "anilibria"
    }
    fn name(&self) -> &'static str {
        "AniLibria"
    }
    fn accent(&self) -> &'static str {
        "#f472b6"
    }
    fn description(&self) -> &'static str {
        "AniLibria — русская озвучка аниме напрямую с их API (HLS 480/720/1080), тайминги интро из метаданных серий."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let mut spellings: Vec<String> = Vec::new();
        for cand in [query.original_title.trim(), query.title.trim()] {
            if !cand.is_empty() && !spellings.iter().any(|s| s == cand) {
                spellings.push(cand.to_string());
            }
        }
        let mut matches: Vec<ProviderMatch> = Vec::new();
        let mut seen: HashSet<i64> = HashSet::new();
        let mut last_error: Option<anyhow::Error> = None;
        for story in &spellings {
            let url = format!(
                "{API}/anime/catalog/releases?limit=20&f%5Bsearch%5D={}",
                urlencoding::encode(story)
            );
            let value = match util::fetch_json(&ctx.http, &url, Some(SITE)).await {
                Ok(value) => value,
                Err(error) => {
                    last_error = Some(error);
                    continue;
                }
            };
            let results = value
                .get("data")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for item in results {
                let Some(id) = item.get("id").and_then(Value::as_i64) else {
                    continue;
                };
                if !seen.insert(id) {
                    continue;
                }
                let title = json_string(&item, "/name/main")
                    .or_else(|| json_string(&item, "/name/english"))
                    .unwrap_or_else(|| query.title.clone());
                let year = item
                    .get("year")
                    .map(|v| match v {
                        Value::Number(n) => n.to_string(),
                        Value::String(s) => s.clone(),
                        _ => String::new(),
                    })
                    .filter(|y| !y.is_empty());
                let poster = json_string(&item, "/poster/src").map(|src| {
                    if src.starts_with("http") {
                        src
                    } else {
                        format!("{SITE}{src}")
                    }
                });
                let english = json_string(&item, "/name/english").unwrap_or_default();
                matches.push(ProviderMatch {
                    id: internal_url(id),
                    title,
                    url: internal_url(id),
                    year,
                    poster,
                    note: if english.is_empty() {
                        None
                    } else {
                        Some(english)
                    },
                });
            }
        }
        if matches.is_empty() {
            if let Some(error) = last_error {
                return Err(error);
            }
        }
        // Exact-ish name matches first: AniLibria catalog can return
        // spin-offs sequels before the requested season.
        let needles: Vec<String> = spellings
            .iter()
            .map(|s| s.to_lowercase())
            .collect();
        matches.sort_by_key(|m| {
            let hay = format!(
                "{} {}",
                m.title.to_lowercase(),
                m.note.clone().unwrap_or_default().to_lowercase()
            );
            if needles.iter().any(|n| hay.trim() == *n) {
                0
            } else if needles.iter().any(|n| hay.contains(n.as_str())) {
                1
            } else {
                2
            }
        });
        matches.truncate(12);
        Ok(matches)
    }

    async fn translations(
        &self,
        _ctx: &ProviderCtx,
        url: &str,
    ) -> Result<Vec<Translation>> {
        Ok(vec![Translation {
            id: url.to_string(),
            name: "AniLibria".to_string(),
            kind: "voice".to_string(),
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
        let id = parse_id(url)
            .ok_or_else(|| anyhow!("AniLibria: некорректная ссылка релиза"))?;
        let value =
            util::fetch_json(&ctx.http, &format!("{API}/anime/releases/{id}"), Some(SITE))
                .await?;
        let episodes = value
            .get("episodes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if episodes.is_empty() {
            return Err(anyhow!("AniLibria: у релиза нет серий"));
        }
        // AniLibria ordinals are absolute within the release (a
        // Shippuden release starts at 370). Match ordinal first; the
        // positional fallback only applies inside the first season,
        // where a missed ordinal can't silently play a wrong episode
        // from a later absolute-numbered release.
        let mut sorted = episodes.clone();
        sorted.sort_by(|a, b| {
            let ka = a.get("sort_order").and_then(Value::as_f64).unwrap_or(0.0);
            let kb = b.get("sort_order").and_then(Value::as_f64).unwrap_or(0.0);
            ka.partial_cmp(&kb).unwrap_or(std::cmp::Ordering::Equal)
        });
        let target = episode.unwrap_or(1) as f64;
        let found = sorted.iter().find(|e| {
            e.get("ordinal")
                .and_then(Value::as_f64)
                .map(|o| (o - target).abs() < 0.01)
                .unwrap_or(false)
        });
        let ep = match found {
            Some(e) => e.clone(),
            None => {
                let idx = episode.unwrap_or(1) as usize;
                if (season.unwrap_or(1) <= 1) && idx >= 1 && idx <= sorted.len() {
                    sorted[idx - 1].clone()
                } else {
                    return Err(anyhow!(
                        "AniLibria: серии {} нет в этом релизе",
                        episode.unwrap_or(1)
                    ));
                }
            }
        };
        let (intro_start, intro_end) = range_secs(&ep, "opening");
        let (outro_start, outro_end) = range_secs(&ep, "ending");
        let mut streams = Vec::new();
        for (key, quality) in [("hls_1080", "1080p"), ("hls_720", "720p"), ("hls_480", "480p")]
        {
            let Some(hls) = ep.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
            else {
                continue;
            };
            let mut link = make_stream(ctx, hls, "anilibria", "AniLibria", SITE, Vec::new());
            link.quality = quality.to_string();
            link.label = Some(quality.to_string());
            link.intro_start = intro_start;
            link.intro_end = intro_end;
            link.outro_start = outro_start;
            link.outro_end = outro_end;
            streams.push(link);
        }
        if streams.is_empty() {
            return Err(anyhow!("AniLibria: нет HLS-ссылок у этой серии"));
        }
        Ok(streams)
    }
}
