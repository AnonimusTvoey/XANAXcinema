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
        "Аниме и сериалы: русские, украинские озвучки и субтитры. Нужен токен Kodik."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let token = ctx.setting("kodik_token", "");
        if token.trim().is_empty() {
            // Unconfigured is not "offline": empty success lets the UI
            // show a neutral 0 instead of a dead-source badge.
            return Ok(Vec::new());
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
        let html = util::fetch_text(&ctx.http, url, Some("https://kodik.info/")).await?;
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
        let target = url.split('#').next().unwrap_or(url);
        let html = util::fetch_text(&ctx.http, target, Some("https://kodik.info/")).await?;
        let subtitles = extract_subtitles(&html);
        let mut streams = Vec::new();
        for stream_url in util::extract_stream_urls(&html, Some(target)) {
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
