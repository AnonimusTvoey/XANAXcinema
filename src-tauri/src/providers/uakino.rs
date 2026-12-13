use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use regex::Regex;
use scraper::{Html, Selector};

use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Translation, VideoProvider,
};

const BASES: &[&str] = &["https://uakino.club", "https://uakino.best"];
const SEARCH_HINTS: &[&str] = &["/film/", "/series/", "/seria/", "/cartoon/"];

pub struct Uakino;

fn year_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(19|20)\d{2}\b").expect("year regex"))
}

impl Uakino {
    async fn fetch_search(&self, ctx: &ProviderCtx, title: &str) -> Result<(String, String)> {
        let mut last_error = None;
        for base in BASES {
            let search_url = format!("{base}/index.php?do=search");
            let request = ctx
                .http
                .post(&search_url)
                .form(&[
                    ("do", "search"),
                    ("subaction", "search"),
                    ("story", title),
                    ("full_search", "1"),
                ])
                .header("referer", format!("{base}/"))
                .header(
                    "user-agent",
                    crate::api::http::USER_AGENT,
                );
            match request.send().await {
                Ok(response) if response.status().is_success() => {
                    let html = response.text().await.unwrap_or_default();
                    if !html.trim().is_empty() {
                        return Ok((base.to_string(), html));
                    }
                }
                Ok(response) => {
                    last_error = Some(format!("HTTP {} от UAKino", response.status().as_u16()));
                }
                Err(error) => last_error = Some(error.to_string()),
            }
        }
        Err(anyhow!(
            "UAKino недоступен: {}",
            last_error.unwrap_or_else(|| "нет ответа".into())
        ))
    }

    async fn page_base(&self, ctx: &ProviderCtx) -> String {
        // Prefer a host that is actually reachable right now.
        for base in BASES {
            if let Ok(response) = ctx
                .http
                .head(*base)
                .header("user-agent", crate::api::http::USER_AGENT)
                .send()
                .await
            {
                if response.status().is_success() || response.status().is_redirection() {
                    return (*base).to_string();
                }
            }
        }
        BASES[0].to_string()
    }
}

#[async_trait]
impl VideoProvider for Uakino {
    fn id(&self) -> &'static str {
        "uakino"
    }
    fn name(&self) -> &'static str {
        "UAKino"
    }
    fn accent(&self) -> &'static str {
        "#ffd166"
    }
    fn description(&self) -> &'static str {
        "Украинские озвучки, фильмы и сериалы. Прямые HLS-потоки."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let (base, html) = self.fetch_search(ctx, query.title.trim()).await?;
        let anchors = util::extract_anchors(&html, &base, SEARCH_HINTS);
        let document = Html::parse_document(&html);
        let card_selector = Selector::parse("div.movie-item, div.th-item, article").ok();
        let mut notes = std::collections::HashMap::new();
        if let Some(selector) = card_selector {
            for card in document.select(&selector) {
                if let Some(link) = card
                    .select(&Selector::parse("a[href]").unwrap())
                    .next()
                    .and_then(|a| a.value().attr("href"))
                {
                    let text = util::clean_text(&card.text().collect::<Vec<_>>().join(" "));
                    notes.entry(util::absolutize(&base, link)).or_insert(text);
                }
            }
        }

        let mut results = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for (text, url) in anchors {
            if !seen.insert(url.clone()) {
                continue;
            }
            let title = util::clean_text(&text)
                .replace("Дивитися онлайн", "")
                .trim()
                .to_string();
            if title.len() < 2 {
                continue;
            }
            let year = year_regex()
                .find(&title)
                .map(|m| m.as_str().to_string())
                .or_else(|| {
                    notes
                        .get(&url)
                        .and_then(|note| year_regex().find(note).map(|m| m.as_str().to_string()))
                });
            let note = notes.get(&url).cloned().filter(|note| note.len() < 160);
            results.push(ProviderMatch {
                id: url.clone(),
                title,
                url,
                year,
                poster: None,
                note,
            });
            if results.len() >= 16 {
                break;
            }
        }
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let base = self.page_base(ctx).await;
        let html = util::fetch_text(&ctx.http, url, Some(&format!("{base}/"))).await?;
        let iframes = util::extract_iframes(&html, url);
        if iframes.is_empty() {
            return Ok(vec![Translation {
                id: url.to_string(),
                name: "Українська озвучка".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            }]);
        }

        let document = Html::parse_document(&html);
        let selector = Selector::parse(
            ".tabs__caption li, ul.tabs li a, .playlists a, .voice-list a, .translations a, .tab-link",
        )
        .ok();
        let labels: Vec<String> = selector
            .map(|selector| {
                document
                    .select(&selector)
                    .map(|node| util::clean_text(&node.text().collect::<Vec<_>>().join(" ")))
                    .filter(|label| !label.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        let mut translations = Vec::new();
        for (index, (title, frame_url)) in iframes.into_iter().enumerate() {
            let name = labels
                .get(index)
                .cloned()
                .or(title)
                .unwrap_or_else(|| format!("Озвучка {}", index + 1));
            let lower = name.to_ascii_lowercase();
            let kind = if lower.contains("суб") || lower.contains("sub") {
                "sub"
            } else if lower.contains("ориг") || lower.contains("original") {
                "original"
            } else {
                "voice"
            };
            translations.push(Translation {
                id: frame_url.clone(),
                name,
                kind: kind.to_string(),
                url: frame_url,
            });
        }
        if translations.is_empty() {
            translations.push(Translation {
                id: url.to_string(),
                name: "Українська озвучка".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            });
        }
        Ok(translations)
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        _season: Option<u32>,
        _episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let html = util::fetch_text(&ctx.http, url, Some("https://uakino.club/")).await?;
        let voice = "UAKino";
        let mut streams = Vec::new();
        let subtitles = extract_subtitles(&html);
        for stream_url in util::extract_stream_urls(&html) {
            streams.push(make_stream(
                ctx,
                &stream_url,
                "uakino",
                voice,
                url,
                subtitles.clone(),
            ));
        }

        // Many UAKino players are a thin wrapper around a second iframe.
        if streams.is_empty() {
            for (_title, nested) in util::extract_iframes(&html, url).into_iter().take(3) {
                if nested == url {
                    continue;
                }
                if let Ok(nested_html) = util::fetch_text(&ctx.http, &nested, Some(url)).await {
                    let nested_subs = extract_subtitles(&nested_html);
                    for stream_url in util::extract_stream_urls(&nested_html) {
                        streams.push(make_stream(
                            ctx,
                            &stream_url,
                            "uakino",
                            voice,
                            &nested,
                            nested_subs.clone(),
                        ));
                    }
                    if !streams.is_empty() {
                        break;
                    }
                }
            }
        }

        if streams.is_empty() {
            return Err(anyhow!(
                "Плеер не отдал прямой поток. Откройте другую озвучку или источник."
            ));
        }
        streams.sort_by(|a, b| b.quality.cmp(&a.quality));
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}
