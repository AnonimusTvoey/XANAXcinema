use std::collections::HashSet;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use futures::future::join_all;
use scraper::{Html, Selector};

use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Translation, VideoProvider,
};

const BASE: &str = "https://eneyida.tv";

pub struct Eneyida;

fn find_year(value: &str) -> Option<String> {
    let chars: Vec<char> = value.chars().collect();
    for start in 0..chars.len().saturating_sub(3) {
        let chunk: String = chars[start..start + 4].iter().collect();
        if chunk.chars().all(|ch| ch.is_ascii_digit()) {
            if let Ok(year) = chunk.parse::<i32>() {
                if (1900..=2100).contains(&year) {
                    return Some(chunk);
                }
            }
        }
    }
    None
}

fn tokens(value: &str) -> Vec<String> {
    let normalized: String = value
        .to_lowercase()
        .chars()
        .map(|ch| if ch == 'ё' { 'е' } else if ch.is_alphanumeric() { ch } else { ' ' })
        .collect();
    normalized
        .split_whitespace()
        .filter(|token| token.chars().count() > 2)
        .map(str::to_string)
        .collect()
}

fn normalized_text(value: &str) -> String {
    let normalized: String = value
        .to_lowercase()
        .chars()
        .map(|ch| if ch == 'ё' { 'е' } else if ch.is_alphanumeric() { ch } else { ' ' })
        .collect();
    normalized.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn relevance_score(query: &SearchQuery, candidate: &ProviderMatch) -> i32 {
    let title = normalized_text(&candidate.title);
    let note = normalized_text(candidate.note.as_deref().unwrap_or_default());
    let query_titles: Vec<String> = [query.title.as_str(), query.original_title.as_str()]
        .iter()
        .map(|value| normalized_text(value))
        .filter(|value| !value.is_empty())
        .collect();
    let mut score = 0;
    if query_titles.iter().any(|qt| qt == &title) {
        score += 120;
    } else if query_titles
        .iter()
        .any(|qt| title.contains(qt.as_str()) || qt.contains(title.as_str()))
    {
        score += 60;
    }
    if query_titles.iter().any(|qt| qt == &note) {
        score += 40;
    } else if query_titles.iter().any(|qt| note.contains(qt.as_str())) {
        score += 25;
    }
    let query_tokens: HashSet<String> = query_titles
        .iter()
        .flat_map(|value| tokens(value))
        .collect();
    if !query_tokens.is_empty() {
        let candidate_tokens: HashSet<String> = tokens(&format!(
            "{} {} {}",
            candidate.title,
            candidate.note.as_deref().unwrap_or_default(),
            candidate.url.replace(['-', '_'], " ")
        ))
        .into_iter()
        .collect();
        let matched = query_tokens.intersection(&candidate_tokens).count() as i32;
        score += matched * 45 / query_tokens.len() as i32;
    }
    match (&query.year, &candidate.year) {
        (Some(expected), Some(actual)) if expected == actual => score += 25,
        (Some(_), Some(_)) => score -= 15,
        _ => {}
    }
    score
}

fn parse_search_results(html: &str, query: &SearchQuery) -> Vec<ProviderMatch> {
    let document = Html::parse_document(html);
    let mut results = Vec::new();
    let mut seen = HashSet::new();

    // Eneyida wraps real search hits in `article.short` cards. Generic page
    // anchors also include category links (/series/) and sidebar records,
    // which previously surfaced as false positives.
    if let Ok(card_selector) = Selector::parse("article.short") {
        if let Ok(title_selector) = Selector::parse("a.short_title") {
            for card in document.select(&card_selector) {
                let Some(link) = card.select(&title_selector).next() else {
                    continue;
                };
                let Some(href) = link.value().attr("href") else {
                    continue;
                };
                let url = util::absolutize(BASE, href);
                if !seen.insert(url.clone()) {
                    continue;
                }
                let raw_title = util::clean_text(&link.text().collect::<Vec<_>>().join(" "));
                let raw_title = if raw_title.len() >= 2 {
                    raw_title
                } else {
                    link.value()
                        .attr("title")
                        .map(util::clean_text)
                        .unwrap_or_default()
                };
                if raw_title.len() < 2 {
                    continue;
                }
                let (title, alternate) = match raw_title.split_once(" / ") {
                    Some((first, rest)) => (first.trim().to_string(), Some(rest.trim().to_string())),
                    None => (raw_title, None),
                };

                let subtitle = Selector::parse(".short_subtitle")
                    .ok()
                    .and_then(|selector| card.select(&selector).next())
                    .map(|node| util::clean_text(&node.text().collect::<Vec<_>>().join(" ")))
                    .unwrap_or_default();
                let year = find_year(&subtitle)
                    .or_else(|| find_year(&title))
                    .or_else(|| find_year(&url));
                let original = subtitle
                    .split('•')
                    .nth(1)
                    .map(str::trim)
                    .filter(|part| !part.is_empty())
                    .map(str::to_string)
                    .or(alternate);
                let poster = Selector::parse("img[data-src], img[src]")
                    .ok()
                    .and_then(|selector| card.select(&selector).next())
                    .and_then(|img| img.value().attr("data-src").or_else(|| img.value().attr("src")))
                    .map(|src| util::absolutize(BASE, src));

                results.push(ProviderMatch {
                    id: url.clone(),
                    title,
                    url,
                    year,
                    poster,
                    note: original,
                });
                if results.len() >= 40 {
                    break;
                }
            }
        }
    }

    if !results.is_empty() {
        results.sort_by_key(|candidate| std::cmp::Reverse(relevance_score(query, candidate)));
        results.truncate(16);
        return results;
    }

    // Fallback if the card markup changes: relevance-filter detail anchors.
    let query_tokens: HashSet<String> = [query.title.as_str(), query.original_title.as_str()]
        .iter()
        .flat_map(|value| tokens(value))
        .collect();
    if query_tokens.is_empty() {
        return results;
    }
    let threshold = ((query_tokens.len() + 1) / 2).max(1);
    for (text, url) in util::extract_anchors(html, BASE, &[".html"]) {
        if !seen.insert(url.clone()) {
            continue;
        }
        let title = util::clean_text(&text);
        if title.len() < 2 || title.eq_ignore_ascii_case("дивитися") {
            continue;
        }
        let candidate_tokens: HashSet<String> = tokens(&format!("{title} {url}")).into_iter().collect();
        let matched = query_tokens.intersection(&candidate_tokens).count();
        if matched < threshold {
            continue;
        }
        results.push(ProviderMatch {
            id: url.clone(),
            year: find_year(&title).or_else(|| find_year(&url)),
            title,
            url,
            poster: None,
            note: None,
        });
        if results.len() >= 40 {
            break;
        }
    }
    results.sort_by_key(|candidate| std::cmp::Reverse(relevance_score(query, candidate)));
    results.truncate(16);
    results
}

#[async_trait]
impl VideoProvider for Eneyida {
    fn id(&self) -> &'static str {
        "eneyida"
    }
    fn name(&self) -> &'static str {
        "Eneyida"
    }
    fn accent(&self) -> &'static str {
        "#8ad8ff"
    }
    fn description(&self) -> &'static str {
        "Украинские переводы, субтитры и оригинальные дорожки."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        async fn search_once(
            ctx: &ProviderCtx,
            story: &str,
            query: &SearchQuery,
        ) -> Result<Vec<ProviderMatch>> {
            let response = ctx
                .http
                .post(format!("{BASE}/index.php?do=search"))
                .form(&[
                    ("do", "search"),
                    ("subaction", "search"),
                    ("story", story),
                    ("full_search", "1"),
                ])
                .header("referer", format!("{BASE}/"))
                .header("user-agent", crate::api::http::USER_AGENT)
                .send()
                .await?;
            if !response.status().is_success() {
                return Err(anyhow!("HTTP {} от Eneyida", response.status().as_u16()));
            }
            let html = response.text().await?;
            Ok(parse_search_results(&html, query))
        }

        // Search both spellings in parallel (UA catalogue indexed by UA
        // title, TMDB may hand us RU/original). A failure of one spelling
        // must not abort the other, and sequential searches blew the
        // registry's 20s budget losing even completed results.
        let mut spellings: Vec<&str> = vec![query.title.trim()];
        let original = query.original_title.trim();
        if !original.is_empty() && original != query.title.trim() {
            spellings.push(original);
        }
        let outcomes = join_all(
            spellings
                .iter()
                .map(|story| search_once(ctx, story, query)),
        )
        .await;
        let mut results: Vec<ProviderMatch> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut last_error: Option<anyhow::Error> = None;
        for outcome in outcomes {
            match outcome {
                Ok(list) => {
                    for candidate in list {
                        if seen.insert(candidate.url.clone()) {
                            results.push(candidate);
                        }
                    }
                }
                Err(error) => last_error = Some(error),
            }
        }
        if results.is_empty() {
            if let Some(error) = last_error {
                return Err(error);
            }
            return Ok(results);
        }
        results.sort_by_key(|candidate| std::cmp::Reverse(relevance_score(query, candidate)));
        results.truncate(16);
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let html = util::fetch_text(&ctx.http, url, Some(&format!("{BASE}/"))).await?;
        let mut iframes = util::extract_iframes(&html, url);
        // Eneyida marks the trailer tab with `?tr=1`; it is not a voice track.
        iframes.retain(|(_, frame_url)| !frame_url.contains("tr=1"));
        let document = Html::parse_document(&html);
        let labels: Vec<String> = Selector::parse(
            ".tabs__caption li, .tabs li a, .tabs_link, .playlists a, .voice a",
        )
            .ok()
            .map(|selector| {
                document
                    .select(&selector)
                    .map(|node| util::clean_text(&node.text().collect::<Vec<_>>().join(" ")))
                    .filter(|label| !label.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        if iframes.is_empty() {
            return Ok(vec![Translation {
                id: url.to_string(),
                name: "Украинская озвучка".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            }]);
        }

        let mut result = Vec::new();
        for (index, (title, frame_url)) in iframes.into_iter().enumerate() {
            let raw_name = labels.get(index).cloned().or(title);
            let name = raw_name
                .filter(|candidate| {
                    let lower = candidate.to_lowercase();
                    !matches!(
                        lower.as_str(),
                        "онлайн"
                            | "online"
                            | "дивитися"
                            | "смотреть"
                            | "перевод"
                            | "озвучка"
                    )
                })
                .unwrap_or_else(|| {
                    if frame_url.to_ascii_lowercase().contains("hdvbua") {
                        "Украинская озвучка".to_string()
                    } else {
                        format!("Перевод {}", index + 1)
                    }
                });
            let lower = name.to_ascii_lowercase();
            let kind = if lower.contains("суб") || lower.contains("sub") {
                "sub"
            } else if lower.contains("ориг") || lower.contains("original") {
                "original"
            } else {
                "voice"
            };
            result.push(Translation {
                id: frame_url.clone(),
                name,
                kind: kind.to_string(),
                url: frame_url,
            });
        }
        Ok(result)
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        _season: Option<u32>,
        _episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let html = util::fetch_text(&ctx.http, url, Some(BASE)).await?;
        let subtitles = extract_subtitles(&html);
        let mut streams = Vec::new();
        for stream_url in util::extract_stream_urls(&html, Some(url)) {
            streams.push(make_stream(
                ctx,
                &stream_url,
                "eneyida",
                "Eneyida",
                url,
                subtitles.clone(),
            ));
        }
        if streams.is_empty() {
            // Same trailer filtering as translations(): ?tr=1 players are
            // trailers and must never surface as the feature stream.
            let mut frames = util::extract_iframes(&html, url);
            frames.retain(|(_, frame_url)| !frame_url.contains("tr=1"));
            for (_label, nested) in frames.into_iter().take(3) {
                if nested == url {
                    continue;
                }
                if let Ok(nested_html) = util::fetch_text(&ctx.http, &nested, Some(url)).await {
                    let nested_subs = extract_subtitles(&nested_html);
                    for stream_url in util::extract_stream_urls(&nested_html, Some(&nested)) {
                        streams.push(make_stream(
                            ctx,
                            &stream_url,
                            "eneyida",
                            "Eneyida",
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
                "Eneyida не отдала прямой поток. Попробуйте другую озвучку."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}
