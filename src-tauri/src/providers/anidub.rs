use std::collections::HashSet;
use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use regex::Regex;

use super::{
    make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink, Translation,
    VideoProvider,
};

const SITE: &str = "https://anidub.com";

pub struct AniDub;

fn anchor_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)<a\s+href="(https://anidub\.com/\d+-[^"]+\.html)"[^>]*>(.*?)</a>"#)
            .expect("anidub anchor regex")
    })
}

fn tab_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)<span\s+data="(https?://[^"]+)"[^>]*>([^<]*)</span>"#)
            .expect("anidub tab regex")
    })
}

fn strip_tags(html: &str) -> String {
    let stripped = Regex::new(r"(?s)<[^>]+>")
        .expect("tag regex")
        .replace_all(html, " ");
    util::clean_text(&stripped)
}

#[async_trait]
impl VideoProvider for AniDub {
    fn id(&self) -> &'static str {
        "anidub"
    }
    fn name(&self) -> &'static str {
        "AniDUB"
    }
    fn accent(&self) -> &'static str {
        "#38bdf8"
    }
    fn description(&self) -> &'static str {
        "AniDUB Online — русская озвучка аниме (видео Sibnet со страниц релизов)."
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
        let mut seen: HashSet<String> = HashSet::new();
        let mut last_error: Option<anyhow::Error> = None;
        for story in &spellings {
            let url = format!(
                "{SITE}/index.php?do=search&subaction=search&search_start=1&full_search=1&story={}",
                urlencoding::encode(story)
            );
            let html = match util::fetch_text(&ctx.http, &url, Some(SITE)).await {
                Ok(html) => html,
                Err(error) => {
                    last_error = Some(error);
                    continue;
                }
            };
            for captures in anchor_regex().captures_iter(&html) {
                let href = captures.get(1).map(|m| m.as_str()).unwrap_or("");
                let title_raw = captures.get(2).map(|m| m.as_str()).unwrap_or("");
                let title = strip_tags(title_raw);
                let lower = title.to_lowercase();
                if title.chars().count() < 4
                    || lower.contains("подробнее")
                    || lower.contains("все серии")
                {
                    continue;
                }
                if !seen.insert(href.to_string()) {
                    continue;
                }
                matches.push(ProviderMatch {
                    id: href.to_string(),
                    title,
                    url: href.to_string(),
                    year: None,
                    poster: None,
                    note: Some("AniDUB".to_string()),
                });
                if matches.len() >= 12 {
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

    async fn translations(
        &self,
        _ctx: &ProviderCtx,
        url: &str,
    ) -> Result<Vec<Translation>> {
        Ok(vec![Translation {
            id: url.to_string(),
            name: "AniDUB".to_string(),
            kind: "voice".to_string(),
            url: url.to_string(),
        }])
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        _season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let html = util::fetch_text(&ctx.http, url, Some(SITE)).await?;
        // Episode tabs: <span data="https://video.sibnet.ru/shell.php?videoid=…">Серия N</span>
        let mut tabs: Vec<(String, String)> = Vec::new();
        for captures in tab_regex().captures_iter(&html) {
            let target = captures.get(1).map(|m| m.as_str()).unwrap_or("");
            let label = captures.get(2).map(|m| m.as_str()).unwrap_or("");
            let label_clean = util::clean_text(label);
            if !target.contains("shell.php") && !label_clean.to_lowercase().contains("сери") {
                continue;
            }
            tabs.push((target.to_string(), label_clean));
        }
        let shell_url = if tabs.is_empty() {
            return Err(anyhow!("AniDUB: на странице релиза нет вкладок серий"));
        } else if tabs.len() == 1 {
            tabs[0].0.clone()
        } else {
            let wanted = episode.unwrap_or(1);
            let by_label = tabs.iter().find(|(_, label)| {
                label
                    .rsplit(|c: char| !c.is_ascii_digit())
                    .next()
                    .and_then(|tail| tail.parse::<u32>().ok())
                    .map(|n| n == wanted)
                    .unwrap_or(false)
            });
            match by_label {
                Some((target, _)) => target.clone(),
                None => {
                    let idx = wanted as usize;
                    if idx >= 1 && idx <= tabs.len() {
                        tabs[idx - 1].0.clone()
                    } else {
                        return Err(anyhow!("AniDUB: серии {wanted} нет на странице релиза"));
                    }
                }
            }
        };
        let shell_html = util::fetch_text(&ctx.http, &shell_url, Some(url)).await?;
        let mut streams = Vec::new();
        for stream_url in util::extract_stream_urls(&shell_html, Some(&shell_url)) {
            let mut link = make_stream(ctx, &stream_url, "anidub", "AniDUB", url, Vec::new());
            if link.kind == "iframe" {
                continue;
            }
            link.label = Some("AniDUB".to_string());
            streams.push(link);
        }
        if streams.is_empty() {
            // Direct file hidden behind the shell player: hand the shell
            // page itself to the web player as an embed fallback.
            let mut link = make_stream(ctx, &shell_url, "anidub", "AniDUB", url, Vec::new());
            link.kind = "iframe".to_string();
            link.quality = "WEB".to_string();
            link.label = Some("Веб-плеер AniDUB".to_string());
            streams.push(link);
        }
        Ok(streams)
    }
}
