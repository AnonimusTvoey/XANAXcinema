use std::collections::HashSet;
use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use regex::Regex;
use serde_json::Value;

use super::{
    extract_subtitles, json_string, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery,
    StreamLink, Translation, VideoProvider,
};

const API: &str = "https://kodik-api.com/search";

pub struct Kodik;

impl Kodik {
    async fn search_via_shikimori(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let mut spellings: Vec<String> = Vec::new();
        for cand in [
            query.original_title.trim(),
            query.title.trim(),
        ] {
            if !cand.is_empty() && !spellings.iter().any(|s| s == cand) {
                spellings.push(cand.to_string());
            }
        }
        let mut matches: Vec<ProviderMatch> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut last_error: Option<anyhow::Error> = None;
        for story in &spellings {
            let url = format!(
                "https://shikimori.one/api/anime?search={}&limit=10",
                urlencoding::encode(story)
            );
            let value = match util::fetch_json(&ctx.http, &url, None).await {
                Ok(v) => v,
                Err(error) => {
                    last_error = Some(error);
                    continue;
                }
            };
            let Some(results) = value.as_array() else {
                continue;
            };
            for item in results {
                let Some(id) = item.get("id").and_then(Value::as_i64) else {
                    continue;
                };
                let url = format!("https://kodik.tv/mini?shikimoriID={id}");
                if !seen.insert(url.clone()) {
                    continue;
                }
                let title = json_string(item, "/russian")
                    .or_else(|| json_string(item, "/name"))
                    .unwrap_or_else(|| query.title.clone());
                let year = item
                    .get("year")
                    .map(|v| match v {
                        Value::Number(n) => n.to_string(),
                        Value::String(s) => s.clone(),
                        _ => String::new(),
                    })
                    .filter(|y| !y.is_empty());
                let poster = json_string(item, "/image/original")
                    .map(|src| util::absolutize("https://shikimori.one", &src));
                let note = json_string(item, "/name");
                matches.push(ProviderMatch {
                    id: url.clone(),
                    title,
                    url,
                    year,
                    poster,
                    note,
                });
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
}

fn translation_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#""translation"\s*:\s*\{[^}]*?"title"\s*:\s*"([^"]+)""#).expect("kodik regex")
    })
}

#[async_trait]
impl VideoProvider for Kodik {
    fn id(&self) -> &'static str {
        "kodik"
    }
    fn name(&self) -> &'static str {
        "Kodik"
    }
    fn accent(&self) -> &'static str {
        "#a78bfa"
    }
    fn description(&self) -> &'static str {
        "Аниме и сериалы: русские, украинские озвучки и субтитры. Без токена — виджет Kodik по Shikimori ID, с токеном — прямые HLS-ссылки."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let token = ctx.setting("kodik_token", "");
        if token.trim().is_empty() {
            // Token-less fallback: resolve the title to a Shikimori id
            // (public API) and hand the Kodik widget embed
            // (kodik.tv/mini?shikimoriID=…) to the web player. Without
            // this, Kodik — the largest RU anime dub aggregator — was
            // dead for everyone without a personal API token.
            return self.search_via_shikimori(ctx, query).await;
        }
        let mut spellings: Vec<String> = vec![query.title.trim().to_string()];
        let original = query.original_title.trim();
        if !original.is_empty() && original != query.title.trim() {
            spellings.push(original.to_string());
        }
        let mut matches = Vec::new();
        let mut seen = HashSet::new();
        let mut last_error: Option<anyhow::Error> = None;
        for story in &spellings {
          let url = format!(
            "{API}?token={}&title={}&limit=20&with_material_data=true",
            urlencoding::encode(token.trim()),
            urlencoding::encode(story)
          );
          let value = match util::fetch_json(&ctx.http, &url, Some("https://kodik.info/")).await {
            Ok(value) => value,
            Err(error) => {
                last_error = Some(error);
                continue;
            }
          };
          if let Some(api_error) = json_string(&value, "/error").filter(|s| !s.is_empty()) {
            last_error = Some(anyhow!("Kodik: {api_error}"));
            continue;
          }
          let results = value
            .get("results")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
          for item in results {
            let raw_link = json_string(&item, "/link")
                .or_else(|| json_string(&item, "/player_link"))
                .unwrap_or_default();
            if raw_link.is_empty() {
                continue;
            }
            let url = util::absolutize("https://kodik.info", &raw_link);
            let title = json_string(&item, "/title")
                .or_else(|| json_string(&item, "/material_data/title"))
                .unwrap_or_else(|| query.title.clone());
            let year = item
                .get("year")
                .map(|value| match value {
                    Value::Number(n) => n.to_string(),
                    Value::String(s) => s.clone(),
                    _ => String::new(),
                })
                .filter(|year| !year.is_empty());
            let translation = json_string(&item, "/translation/name")
                .or_else(|| json_string(&item, "/translation/title"));
            let poster = json_string(&item, "/material_data/poster_url");
            let note = translation.clone();
            if seen.insert(url.clone()) {
                matches.push(ProviderMatch {
                    id: url.clone(),
                    title,
                    url,
                    year,
                    poster,
                    note,
                });
            }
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
        let html = match util::fetch_text(&ctx.http, target, Some("https://kodik.info/")).await {
            Ok(html) => html,
            Err(_) => {
                // Widget/mini pages sometimes refuse plain fetches; the
                // embed itself still plays in the web player, so hand
                // back a single default voice instead of failing.
                return Ok(vec![Translation {
                    id: url.to_string(),
                    name: "Kodik".to_string(),
                    kind: "voice".to_string(),
                    url: url.to_string(),
                }]);
            }
        };
        let mut names = Vec::new();
        for captures in translation_regex().captures_iter(&html) {
            if let Some(name) = captures.get(1) {
                let name = util::clean_text(name.as_str());
                if !name.is_empty() {
                    names.push(name);
                }
            }
        }
        names = util::dedupe(names);
        if names.is_empty() {
            return Ok(vec![Translation {
                id: url.to_string(),
                name: "Kodik".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            }]);
        }
        Ok(names
            .into_iter()
            .enumerate()
            .map(|(index, name)| {
                let lower = name.to_ascii_lowercase();
                let kind = if lower.contains("суб") || lower.contains("sub") {
                    "sub"
                } else if lower.contains("ориг") || lower.contains("original") {
                    "original"
                } else {
                    "voice"
                };
                Translation {
                    id: format!("{url}#{}", index),
                    name,
                    kind: kind.to_string(),
                    // Fragment in url (not just id): the UI keys selection
                    // and alternates on url, streams() strips it back off.
                    url: format!("{url}#{index}"),
                }
            })
            .collect())
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        _season: Option<u32>,
        _episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        // translations() encodes the chosen translation as `#index`.
        // The page embeds EVERY translation's streams, so taking the
        // first URL on the page silently plays a different dub than
        // the one picked in the UI (reported: AniLibria selected,
        // Ukrainian audio played). Slice the HTML at the selected
        // translation's title occurrence and extract only its region
        // (titles and stream URLs are interleaved in page order, the
        // same order translations() enumerated them).
        let (target, wanted_idx) = match url.split_once('#') {
            Some((base, frag)) => (base, frag.parse::<usize>().ok()),
            None => (url, None),
        };
        let html = util::fetch_text(&ctx.http, target, Some("https://kodik.info/")).await?;
        let subtitles = extract_subtitles(&html);
        // URLs belonging to the SELECTED translation only (see above).
        // Empty when no index was encoded or the region held no media
        // links — then the page-wide extraction below is the fallback.
        let mut region_urls: Vec<String> = Vec::new();
        if let Some(idx) = wanted_idx {
            let starts: Vec<usize> = translation_regex()
                .captures_iter(&html)
                .filter_map(|c| c.get(0).map(|m| m.start()))
                .collect();
            if idx < starts.len() {
                let from = starts[idx];
                let to = starts.get(idx + 1).copied().unwrap_or(html.len());
                if from < to && to <= html.len() {
                    region_urls =
                        util::extract_stream_urls(&html[from..to], Some(target));
                }
            }
        }
        let urls: Vec<String> = if region_urls.is_empty() {
            util::extract_stream_urls(&html, Some(target))
        } else {
            region_urls
        };
        let mut streams = Vec::new();
        for stream_url in urls {
            streams.push(make_stream(
                ctx,
                &stream_url,
                "kodik",
                "Kodik",
                target,
                subtitles.clone(),
            ));
        }
        if streams.is_empty() {
            for (_label, nested) in util::extract_iframes(&html, target).into_iter().take(2) {
                if let Ok(nested_html) = util::fetch_text(&ctx.http, &nested, Some(target)).await {
                    if let Some(stream_url) = util::extract_stream_urls(&nested_html, Some(&nested)).into_iter().next()
                    {
                        streams.push(make_stream(
                            ctx,
                            &stream_url,
                            "kodik",
                            "Kodik",
                            &nested,
                            extract_subtitles(&nested_html),
                        ));
                        break;
                    }
                }
            }
        }
        if streams.is_empty() {
            // Player page itself is the fallback surface.
            let mut link = make_stream(
                ctx,
                target,
                "kodik",
                "Kodik",
                target,
                subtitles.clone(),
            );
            link.kind = "iframe".to_string();
            link.quality = "WEB".to_string();
            link.label = Some("Веб-плеер Kodik".to_string());
            return Ok(vec![link]);
        }
        Ok(streams)
    }
}
