//! Additional sources: HDrezka (ajax CDN protocol), ГидОнлайн and
//! MoviesJoy (DataLife sites with embed players), Tubi (best-effort
//! SSR scrape — geo/login walled on many IPs), JFF Theater (official
//! Japanese films, playback needs a free site account), CineBeta
//! (its web player is a TMDB-keyed VidLink SPA).

use std::collections::HashSet;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use futures::future::join_all;
use scraper::{Html, Selector};
use serde_json::Value;

use super::{
    extract_subtitles, make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink,
    Subtitle, Translation, VideoProvider,
};

/* ------------------------------------------------------------------ shared */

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

/// Fold cross-language title variants into one token space: ё→е,
/// ordinal words and roman numerals → digits («третья»/iii → 3, so
/// «Дюна: Часть третья» matches a catalogue's «Дюна 3»), articles and
/// «часть/part» dropped («The Mentalist» ≈ «Mentalist»).
fn fold_token(token: &str) -> Option<String> {
    let folded: String = token
        .chars()
        .map(|ch| if ch == 'ё' { 'е' } else { ch })
        .collect();
    let mapped = match folded.as_str() {
        "the" | "a" | "an" | "часть" | "part" | "chapter" => return None,
        "первая" | "first" | "i" => "1",
        "вторая" | "second" | "ii" => "2",
        "третья" | "third" | "iii" => "3",
        "четвёртая" | "четвертая" | "fourth" | "iv" => "4",
        "пятая" | "fifth" | "v" => "5",
        "шестая" | "sixth" | "vi" => "6",
        "седьмая" | "seventh" | "vii" => "7",
        "восьмая" | "eighth" | "viii" => "8",
        "девятая" | "ninth" | "ix" => "9",
        "десятая" | "tenth" | "x" => "10",
        other => other,
    };
    if mapped.chars().count() > 1 || mapped.chars().all(|ch| ch.is_ascii_digit()) {
        Some(mapped.to_string())
    } else {
        None
    }
}

fn norm_tokens(value: &str) -> HashSet<String> {
    let normalized: String = value
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
        .collect();
    normalized.split_whitespace().filter_map(fold_token).collect()
}

fn norm_text(value: &str) -> String {
    // Order-preserving (the old HashSet join scrambled word order and
    // broke exact/containment comparisons).
    let normalized: String = value
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { ' ' })
        .collect();
    normalized
        .split_whitespace()
        .filter_map(fold_token)
        .collect::<Vec<_>>()
        .join(" ")
}

/// Per-spelling match test. The old threshold counted the UNION of RU +
/// EN query tokens, so a candidate matching only one language (the
/// common case: site indexed by RU name, TMDB gives RU+EN) was rejected
/// as "no match". Accept when EITHER spelling overlaps by half its
/// tokens, contains/is-contained by the candidate, or shares its one
/// distinctive token with a short candidate title. Details' scoring
/// still ranks exact hits first.
fn candidate_matches_query(query: &SearchQuery, title: &str, url: &str) -> bool {
    let cand_tokens = norm_tokens(&format!("{title} {}", url.replace(['-', '_', '/'], " ")));
    let cand_norm = norm_text(title);
    for spelling in [query.title.as_str(), query.original_title.as_str()] {
        if spelling.trim().is_empty() {
            continue;
        }
        let st = norm_tokens(spelling);
        if st.is_empty() {
            continue;
        }
        let inter = st.intersection(&cand_tokens).count();
        if inter >= st.len().div_ceil(2).max(1) {
            return true;
        }
        let sn = norm_text(spelling);
        if !cand_norm.is_empty()
            && !sn.is_empty()
            && (cand_norm.contains(&sn) || sn.contains(&cand_norm))
        {
            return true;
        }
        let distinctive = st
            .iter()
            .filter(|token| token.chars().count() >= 4)
            .any(|token| cand_tokens.contains(token));
        if distinctive && inter >= 1 && cand_tokens.len() <= 4 {
            return true;
        }
    }
    false
}

fn relevance(query: &SearchQuery, title: &str, note: Option<&str>, url: &str, year: Option<&str>) -> i32 {
    let title_n = norm_text(title);
    let mut score = 0;
    for qt_raw in [query.title.as_str(), query.original_title.as_str()] {
        let qt = norm_text(qt_raw);
        if qt.is_empty() {
            continue;
        }
        if qt == title_n {
            score += 120;
        } else if title_n.contains(&qt) || qt.contains(&title_n) {
            score += 60;
        }
        if let Some(note) = note {
            let note_n = norm_text(note);
            if qt == note_n {
                score += 40;
            } else if note_n.contains(&qt) {
                score += 25;
            }
        }
    }
    let query_tokens: HashSet<String> = [query.title.as_str(), query.original_title.as_str()]
        .iter()
        .flat_map(|value| norm_tokens(value))
        .collect();
    if !query_tokens.is_empty() {
        let cand: HashSet<String> = norm_tokens(&format!(
            "{} {} {}",
            title,
            note.unwrap_or_default(),
            url.replace(['-', '_', '/'], " ")
        ))
        .into_iter()
        .collect();
        let matched = query_tokens.intersection(&cand).count() as i32;
        score += matched * 45 / query_tokens.len() as i32;
    }
    match (&query.year, &year) {
        (Some(expected), Some(actual)) if expected == actual => score += 25,
        (Some(_), Some(_)) => score -= 15,
        _ => {}
    }
    score
}

/// Generic DataLife search (POST /index.php?do=search, story=…) raced
/// across mirror bases and both title spellings.
async fn datlife_search(
    ctx: &ProviderCtx,
    bases: &[&str],
    query: &SearchQuery,
    hints: &[&str],
) -> Result<Vec<ProviderMatch>> {
    async fn once(
        ctx: &ProviderCtx,
        base: &str,
        story: &str,
        query: &SearchQuery,
        hints: &[&str],
    ) -> Vec<ProviderMatch> {
        let response = ctx
            .http
            .post(format!("{base}/index.php?do=search"))
            .form(&[
                ("do", "search"),
                ("subaction", "search"),
                ("story", story),
                ("full_search", "1"),
            ])
            .header("referer", format!("{base}/"))
            .header("user-agent", crate::api::http::USER_AGENT)
            .send()
            .await;
        let Ok(response) = response else {
            return Vec::new();
        };
        if !response.status().is_success() {
            return Vec::new();
        }
        let Ok(html) = response.text().await else {
            return Vec::new();
        };
        let mut results = Vec::new();
        let mut seen = HashSet::new();
        for (text, url) in util::extract_anchors(&html, base, hints) {
            if !seen.insert(url.clone()) {
                continue;
            }
            let title = util::clean_text(&text);
            if title.len() < 2 {
                continue;
            }
            if !candidate_matches_query(query, &title, &url) {
                continue;
            }
            let year = find_year(&title).or_else(|| find_year(&url));
            results.push(ProviderMatch {
                id: url.clone(),
                title,
                url,
                year,
                poster: None,
                note: None,
            });
            if results.len() >= 24 {
                break;
            }
        }
        results
    }

    let mut spellings: Vec<&str> = vec![query.title.trim()];
    let original = query.original_title.trim();
    if !original.is_empty() && original != query.title.trim() {
        spellings.push(original);
    }
    let mut tasks = Vec::new();
    for base in bases {
        for story in &spellings {
            tasks.push(once(ctx, base, story, query, hints));
        }
    }
    let outcomes = join_all(tasks).await;
    let mut results: Vec<ProviderMatch> = Vec::new();
    let mut seen = HashSet::new();
    for list in outcomes {
        for candidate in list {
            if seen.insert(candidate.url.clone()) {
                results.push(candidate);
            }
        }
    }
    results.sort_by_key(|candidate| {
        std::cmp::Reverse(relevance(
            query,
            &candidate.title,
            candidate.note.as_deref(),
            &candidate.url,
            candidate.year.as_deref(),
        ))
    });
    results.truncate(16);
    Ok(results)
}

/// Direct stream URLs on the page, else one level of playable iframes.
async fn nested_streams(
    ctx: &ProviderCtx,
    html: &str,
    page_url: &str,
    provider_id: &str,
    voice: &str,
) -> Vec<StreamLink> {
    let mut streams = Vec::new();
    let subtitles = extract_subtitles(html);
    for url in util::extract_stream_urls(html, Some(page_url)) {
        streams.push(make_stream(ctx, &url, provider_id, voice, page_url, subtitles.clone()));
    }
    if streams.is_empty() {
        for (_label, frame) in util::extract_iframes(html, page_url).into_iter().take(4) {
            if frame == page_url {
                continue;
            }
            if let Ok(inner) = util::fetch_text(&ctx.http, &frame, Some(page_url)).await {
                let inner_subs = extract_subtitles(&inner);
                for url in util::extract_stream_urls(&inner, Some(&frame)) {
                    streams.push(make_stream(
                        ctx,
                        &url,
                        provider_id,
                        voice,
                        &frame,
                        inner_subs.clone(),
                    ));
                }
                if !streams.is_empty() {
                    break;
                }
            }
        }
    }
    streams
}

fn track_subtitles(html: &str) -> Vec<Subtitle> {
    // <track ... src="x.vtt" label="English" data-lang="en"> style tracks
    // (NextEmbed player config) — richer labels than the generic scrape.
    let mut subs = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(re) = regex::Regex::new(r#"(?i)<track[^>]*>"#) {
        for tag in re.find_iter(html) {
            let tag = tag.as_str();
            let src = regex::Regex::new(r#"src=["']([^"']+)["']"#)
                .ok()
                .and_then(|r| r.captures(tag))
                .map(|c| c[1].to_string());
            let Some(src) = src else { continue };
            if !seen.insert(src.clone()) {
                continue;
            }
            let label = regex::Regex::new(r#"(?i)(?:label|data-title|title)=["']([^"']+)["']"#)
                .ok()
                .and_then(|r| r.captures(tag))
                .map(|c| c[1].to_string())
                .unwrap_or_else(|| "Субтитры".to_string());
            let lang = regex::Regex::new(r#"(?i)(?:data-lang|srclang)=["']([^"']+)["']"#)
                .ok()
                .and_then(|r| r.captures(tag))
                .map(|c| c[1].to_string());
            subs.push(Subtitle {
                url: src,
                label,
                lang,
            });
        }
    }
    if subs.is_empty() {
        subs = extract_subtitles(html);
    }
    subs
}

/* --------------------------------------------------------------- HDrezka */

const REZKA_BASES: &[&str] = &[
    "https://hdrezka.ag",
    "https://rezka.ag",
    "https://rezka-ua.tv",
    "https://hdrezka.me",
    "https://hello-rezka.tv",
    "https://hdrezka.co",
];

pub struct HdRezka;

fn rezka_parse_previews(html: &str, base: &str, query: &SearchQuery) -> Vec<ProviderMatch> {
    let document = Html::parse_document(html);
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(card_selector) = Selector::parse("div.b-content__preview") {
        let link_selector = Selector::parse("a[href]").ok();
        for card in document.select(&card_selector) {
            let Some(link_selector) = &link_selector else {
                break;
            };
            let mut href: Option<String> = None;
            let mut title_text = String::new();
            for anchor in card.select(link_selector) {
                let Some(h) = anchor.value().attr("href") else {
                    continue;
                };
                if h.contains(".html") && (h.contains("/films/") || h.contains("/series/")) {
                    href = Some(h.to_string());
                    let text = util::clean_text(&anchor.text().collect::<Vec<_>>().join(" "));
                    if text.len() > title_text.len() {
                        title_text = text;
                    }
                }
            }
            let Some(href) = href else { continue };
            let url = util::absolutize(base, &href);
            if !seen.insert(url.clone()) {
                continue;
            }
            let title = if title_text.len() >= 2 {
                Some(title_text)
            } else {
                None
            };
            let Some(title) = title else { continue };
            let block_text = util::clean_text(&card.text().collect::<Vec<_>>().join(" "));
            let year = find_year(&block_text).or_else(|| find_year(&url));
            let poster = Selector::parse("img")
                .ok()
                .and_then(|selector| card.select(&selector).next())
                .and_then(|img| {
                    img.value()
                        .attr("data-src")
                        .or_else(|| img.value().attr("src"))
                })
                .map(|src| util::absolutize(base, src));
            results.push(ProviderMatch {
                id: url.clone(),
                title,
                url,
                year,
                poster,
                note: None,
            });
        }
    }
    if results.is_empty() {
        // Fallback: relevance-filtered detail anchors.
        for (text, url) in util::extract_anchors(html, base, &["/films/", "/series/"]) {
            if !seen.insert(url.clone()) {
                continue;
            }
            let title = util::clean_text(&text);
            if title.len() < 2 {
                continue;
            }
            if !candidate_matches_query(query, &title, &url) {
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
        }
    }
    results.sort_by_key(|candidate| {
        std::cmp::Reverse(relevance(
            query,
            &candidate.title,
            candidate.note.as_deref(),
            &candidate.url,
            candidate.year.as_deref(),
        ))
    });
    results.truncate(16);
    results
}

fn rezka_post_and_translators(html: &str) -> (Option<String>, Vec<(String, String, bool)>) {
    // (post_id, [(translator_id, name, premium)])
    let unescaped = util::unescape_html_source(html);
    let post_id = regex::Regex::new(r#"(?i)(?:id|name)=["']post_id["'][^>]*value=["']?(\d+)"#)
        .ok()
        .and_then(|re| re.captures(&unescaped))
        .map(|c| c[1].to_string())
        .or_else(|| {
            regex::Regex::new(r#"(?i)initCDN(?:Movies|Series)Events\(\s*(\d+)"#)
                .ok()
                .and_then(|re| re.captures(&unescaped))
                .map(|c| c[1].to_string())
        })
        .or_else(|| {
            regex::Regex::new(r#"(?i)"id"\s*:\s*(\d{4,})"#)
                .ok()
                .and_then(|re| re.captures(&unescaped))
                .map(|c| c[1].to_string())
        });
    let document = Html::parse_document(html);
    let mut tabs: Vec<(String, String, bool)> = Vec::new();
    if let Ok(selector) = Selector::parse(".b-translator__item[data-translator_id]") {
        for node in document.select(&selector) {
            let Some(tid) = node.value().attr("data-translator_id") else {
                continue;
            };
            let name = util::clean_text(&node.text().collect::<Vec<_>>().join(" "));
            let classes = node.value().attr("class").unwrap_or_default();
            let premium = classes.contains("prem");
            tabs.push((tid.to_string(), name, premium));
        }
    }
    if tabs.is_empty() {
        // Films carry no tabs: translator id hides in the inline init script.
        if let Some(tid) = regex::Regex::new(r#"(?i)initCDNMoviesEvents\(\s*\d+\s*,\s*(\d+)"#)
            .ok()
            .and_then(|re| re.captures(&unescaped))
            .map(|c| c[1].to_string())
            .or_else(|| {
                regex::Regex::new(r#""translator_id"\s*:\s*"?(\d+)"#)
                    .ok()
                    .and_then(|re| re.captures(&unescaped))
                    .map(|c| c[1].to_string())
            })
        {
            let name = regex::Regex::new(r#"(?is)В переводе.{0,400}?</td>\s*<td[^>]*>([^<]+)"#)
                .ok()
                .and_then(|re| re.captures(&unescaped))
                .map(|c| util::clean_text(&c[1]))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| "HDrezka".to_string());
            tabs.push((tid, name, false));
        }
    }
    (post_id, tabs)
}

fn rezka_parse_stream_field(field: &str) -> Vec<(String, String)> {
    // "[360p]https://… or https://…, [720p]https://…" (plain form).
    let mut out: Vec<(String, String)> = Vec::new();
    for part in field.split(',') {
        let part = util::unescape_html_source(part.trim());
        let url = part
            .split(" or ")
            .next()
            .unwrap_or("")
            .trim()
            .trim_start_matches(|ch| ch == '[' || ch == ']')
            .to_string();
        let label = part
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
            .to_string();
        if url.starts_with("http") {
            out.push((label, url));
        }
    }
    if out.is_empty() {
        // Any bare media URLs in the field.
        if let Ok(re) = regex::Regex::new(r#"https?://[^\s"'<>\[\],]+"#) {
            for m in re.find_iter(field) {
                out.push((String::new(), util::unescape_html_source(m.as_str())));
            }
        }
    }
    out
}

#[async_trait]
impl VideoProvider for HdRezka {
    fn id(&self) -> &'static str {
        "hdrezka"
    }
    fn name(&self) -> &'static str {
        "HDrezka"
    }
    fn accent(&self) -> &'static str {
        "#f5c518"
    }
    fn description(&self) -> &'static str {
        "Русские озвучки и субтитры, HDrezka Studio и др."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let mut tasks = Vec::new();
        for base in REZKA_BASES {
            let mut titles: Vec<&str> = vec![query.title.trim()];
            let original = query.original_title.trim();
            if !original.is_empty() && original != query.title.trim() {
                titles.push(original);
            }
            for title in titles {
                let url = format!(
                    "{base}/search/?q={}",
                    utf8_percent_encode(title)
                );
                let http = ctx.http.clone();
                let base_owned = base.to_string();
                let query_owned = SearchQuery {
                    title: query.title.clone(),
                    original_title: query.original_title.clone(),
                    year: query.year.clone(),
                    tmdb_id: query.tmdb_id,
                    imdb_id: query.imdb_id.clone(),
                    media_type: query.media_type.clone(),
                    season: query.season,
                    episode: query.episode,
                };
                tasks.push(async move {
                    let html = util::fetch_text(&http, &url, Some(&format!("{base_owned}/")))
                        .await
                        .ok()?;
                    let list = rezka_parse_previews(&html, &base_owned, &query_owned);
                    if list.is_empty() {
                        None
                    } else {
                        Some(list)
                    }
                });
            }
        }
        let outcomes = join_all(tasks).await;
        let mut results: Vec<ProviderMatch> = Vec::new();
        let mut seen = HashSet::new();
        for outcome in outcomes.into_iter().flatten() {
            for candidate in outcome {
                if seen.insert(candidate.url.clone()) {
                    results.push(candidate);
                }
            }
        }
        if results.is_empty() {
            // Distinguish "site unreachable" (offline badge) from no hits:
            // one probe against the primary mirror surfaces the real error.
            let probe_url = format!(
                "{}/search/?q={}",
                REZKA_BASES[0],
                utf8_percent_encode(query.title.trim())
            );
            util::fetch_text(&ctx.http, &probe_url, Some(&format!("{}/", REZKA_BASES[0])))
                .await?;
            return Ok(results);
        }
        results.sort_by_key(|candidate| {
            std::cmp::Reverse(relevance(
                query,
                &candidate.title,
                candidate.note.as_deref(),
                &candidate.url,
                candidate.year.as_deref(),
            ))
        });
        results.truncate(16);
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let html = util::fetch_text(&ctx.http, url, Some(url)).await?;
        let (post_id, tabs) = rezka_post_and_translators(&html);
        let Some(post_id) = post_id else {
            return Err(anyhow!(
                "HDrezka: не нашёл id публикации на странице (возможно, страница закрыта проверкой)."
            ));
        };
        let mut result = Vec::new();
        for (tid, name, premium) in tabs {
            if premium {
                continue; // PRO-only qualities 403 without a subscription.
            }
            let lower = name.to_lowercase();
            let kind = if lower.contains("субтит") || lower.contains("sub") {
                "sub"
            } else if lower.contains("оригинал") || lower.contains("original") {
                "original"
            } else {
                "voice"
            };
            result.push(Translation {
                id: tid.clone(),
                name: if name.is_empty() {
                    format!("HDrezka #{tid}")
                } else {
                    name
                },
                kind: kind.to_string(),
                url: format!("{url}#{post_id}/{tid}"),
            });
        }
        if result.is_empty() {
            result.push(Translation {
                id: "0".to_string(),
                name: "HDrezka".to_string(),
                kind: "voice".to_string(),
                url: format!("{url}#{post_id}/0"),
            });
        }
        Ok(result)
    }

    async fn streams(
        &self,
        ctx: &ProviderCtx,
        url: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> Result<Vec<StreamLink>> {
        let (page_url, post_id, translator_id) = match url.split_once('#') {
            Some((page, frag)) => {
                let mut parts = frag.split('/');
                let post = parts.next().unwrap_or_default().to_string();
                let tr = parts.next().unwrap_or("0").to_string();
                (page.to_string(), post, tr)
            }
            None => (url.to_string(), String::new(), "0".to_string()),
        };
        let base = origin_of(&page_url);
        if base.is_empty() {
            return Err(anyhow!("HDrezka: битый URL источника"));
        }
        // Resolve the human voice name for the stream label.
        let mut voice = "HDrezka".to_string();
        let html = util::fetch_text(&ctx.http, &page_url, Some(&page_url)).await?;
        let (_, tabs) = rezka_post_and_translators(&html);
        if let Some((_, name, _)) = tabs.iter().find(|(tid, _, _)| tid == &translator_id) {
            if !name.is_empty() {
                voice = name.clone();
            }
        }
        let is_series = page_url.contains("/series/");
        let action = if is_series { "get_stream" } else { "get_movie" };
        let mut form: Vec<(&str, String)> = vec![
            ("id", post_id.clone()),
            ("translator_id", translator_id.clone()),
            ("action", action.to_string()),
            ("season", season.unwrap_or(1).to_string()),
            ("episode", episode.unwrap_or(1).to_string()),
        ];
        if post_id.is_empty() {
            form.retain(|(key, _)| *key != "id");
        }
        let response = ctx
            .http
            .post(format!("{base}/ajax/get_cdn_series/"))
            .form(&form)
            .header("referer", &page_url)
            .header("user-agent", crate::api::http::USER_AGENT)
            .header("x-requested-with", "XMLHttpRequest")
            .send()
            .await?;
        let mut streams: Vec<StreamLink> = Vec::new();
        if response.status().is_success() {
            if let Ok(value) = response.json::<Value>().await {
                if value.get("success").and_then(Value::as_bool) != Some(false) {
                    let mut subtitles: Vec<Subtitle> = Vec::new();
                    if let Some(sub) = value.get("subtitle").and_then(Value::as_str) {
                        subtitles = track_subtitles(sub);
                    }
                    if subtitles.is_empty() {
                        subtitles = extract_subtitles(&html);
                    }
                    if let Some(field) = value
                        .get("url")
                        .and_then(Value::as_str)
                        .or_else(|| value.get("message").and_then(Value::as_str))
                    {
                        for (label, media_url) in rezka_parse_stream_field(field) {
                            let mut stream = make_stream(
                                ctx,
                                &media_url,
                                "hdrezka",
                                &voice,
                                &page_url,
                                subtitles.clone(),
                            );
                            if !label.is_empty() {
                                stream.quality = label;
                            }
                            streams.push(stream);
                        }
                    }
                }
            }
        }
        if streams.is_empty() {
            // First-paint inline player config carries the default voice's
            // stream list as "[720p]https://…" pairs inside a script.
            let unescaped = util::unescape_html_source(&html);
            if let Ok(re) = regex::Regex::new(r#"\[(\d+p)\]\s*(https?://[^\s"'<>\]]+)"#) {
                for captures in re.captures_iter(&unescaped) {
                    let mut stream = make_stream(
                        ctx,
                        &captures[2],
                        "hdrezka",
                        &voice,
                        &page_url,
                        extract_subtitles(&html),
                    );
                    stream.quality = captures[1].to_string();
                    streams.push(stream);
                }
            }
        }
        if streams.is_empty() {
            return Err(anyhow!(
                "HDrezka не отдала прямой поток для этой озвучки/серии. Попробуйте другую озвучку или источник."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(super::filter_streams_for_episode(streams, season, episode))
    }
}

fn origin_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .map(|parsed| {
            format!(
                "{}://{}",
                parsed.scheme(),
                parsed.host_str().unwrap_or_default()
            )
        })
        .unwrap_or_default()
}

fn utf8_percent_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/* ------------------------------------------------------------- GidOnline */

const GIDONLINE_BASES: &[&str] = &[
    "https://gidonline.pro",
    "https://gidonline.net",
    "https://gidonline.io",
    "https://gidonline.me",
    "https://gidonline.rich",
    "https://gidonline.now",
];

pub struct GidOnline;

#[async_trait]
impl VideoProvider for GidOnline {
    fn id(&self) -> &'static str {
        "gidonline"
    }
    fn name(&self) -> &'static str {
        "ГидОнлайн"
    }
    fn accent(&self) -> &'static str {
        "#46c8ff"
    }
    fn description(&self) -> &'static str {
        "Русские озвучки, фильмы и сериалы в HD."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        datlife_search(
            ctx,
            GIDONLINE_BASES,
            query,
            &[".html"],
        )
        .await
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let _ = ctx;
        Ok(vec![Translation {
            id: url.to_string(),
            name: "Русская озвучка".to_string(),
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
        let html = util::fetch_text(&ctx.http, url, Some(url)).await?;
        let frames = util::extract_iframes(&html, url);
        // Preferred: NextEmbed player (direct HLS + VTT subtitles in page).
        for (_label, frame) in &frames {
            if frame.contains("nextembed") {
                let target = rewrite_nextembed_episode(frame, season, episode);
                if let Ok(inner) = util::fetch_text(&ctx.http, &target, Some(url)).await {
                    let subtitles = track_subtitles(&inner);
                    let mut streams: Vec<StreamLink> = util::extract_stream_urls(&inner, Some(&target))
                        .into_iter()
                        .map(|media| {
                            make_stream(ctx, &media, "gidonline", "Русская озвучка", &target, subtitles.clone())
                        })
                        .collect();
                    if !streams.is_empty() {
                        streams.dedup_by(|a, b| a.url == b.url);
                        return Ok(streams);
                    }
                }
            }
        }
        // Fallback: direct urls on the page / other embedded players.
        let mut streams = nested_streams(ctx, &html, url, "gidonline", "Русская озвучка").await;
        if streams.is_empty() {
            return Err(anyhow!(
                "ГидОнлайн не отдал прямой поток. Попробуйте HDrezka или торрент-источник."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}

fn rewrite_nextembed_episode(frame: &str, season: Option<u32>, episode: Option<u32>) -> String {
    // api.nextembed.ws/embed/tv/{tmdb}/{season}/{episode}
    if let (Some(season), Some(episode)) = (season, episode) {
        if let Ok(re) = regex::Regex::new(r"(/embed/tv/\d+/)\d+/\d+") {
            return re
                .replace(frame, &format!("${{1}}{season}/{episode}"))
                .to_string();
        }
    }
    frame.to_string()
}

/* ------------------------------------------------------------- MoviesJoy */

const MOVIESJOY_BASES: &[&str] = &["https://moviesjoy.cc", "https://moviesjoy.to"];

pub struct MoviesJoy;

#[async_trait]
impl VideoProvider for MoviesJoy {
    fn id(&self) -> &'static str {
        "moviesjoy"
    }
    fn name(&self) -> &'static str {
        "MoviesJoy"
    }
    fn accent(&self) -> &'static str {
        "#ffb35c"
    }
    fn description(&self) -> &'static str {
        "Английский оригинал с субтитрами, серверные плееры."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        datlife_search(ctx, MOVIESJOY_BASES, query, &["moviesonline/watch/", "watch-movie/"]).await
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let _ = ctx;
        Ok(vec![Translation {
            id: url.to_string(),
            name: "Original (EN)".to_string(),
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
        // Catalogue page (/moviesonline/watch/…) links to the player page
        // (/watch-movie/…), which embeds server players (VidSrc/AutoEmbed).
        let html = util::fetch_text(&ctx.http, url, Some(url)).await?;
        let mut streams = nested_streams(ctx, &html, url, "moviesjoy", "Original (EN)").await;
        if streams.is_empty() {
            if let Ok(re) = regex::Regex::new(r#"href=["']([^"']*watch-movie/[^"']+)["']"#) {
                if let Some(captures) = re.captures(&html) {
                    let player_url = util::absolutize(url, &captures[1]);
                    if let Ok(player_html) =
                        util::fetch_text(&ctx.http, &player_url, Some(url)).await
                    {
                        streams = nested_streams(
                            ctx,
                            &player_html,
                            &player_url,
                            "moviesjoy",
                            "Original (EN)",
                        )
                        .await;
                    }
                }
            }
        }
        if streams.is_empty() {
            return Err(anyhow!(
                "MoviesJoy не отдал прямой поток (плеер требует браузерную сессию). Попробуйте другой источник."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}

/* ------------------------------------------------------------------ Tubi */

pub struct Tubi;

fn tubi_slug(title: &str) -> String {
    let slug: String = title
        .to_lowercase()
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { '_' })
        .collect();
    slug.split('_')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("_")
}

fn tubi_walk_strings(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(s) => out.push(s.clone()),
        Value::Array(items) => {
            for item in items {
                tubi_walk_strings(item, out);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                tubi_walk_strings(v, out);
            }
        }
        _ => {}
    }
}

fn tubi_next_data(html: &str) -> Option<Value> {
    let start = html.find("__NEXT_DATA__")?;
    let tag_end = html[start..].find('>')? + start + 1;
    let end = html[tag_end..].find("</script>")? + tag_end;
    serde_json::from_str(&html[tag_end..end]).ok()
}

#[async_trait]
impl VideoProvider for Tubi {
    fn id(&self) -> &'static str {
        "tubi"
    }
    fn name(&self) -> &'static str {
        "Tubi"
    }
    fn accent(&self) -> &'static str {
        "#fa382f"
    }
    fn description(&self) -> &'static str {
        "Бесплатный легальный каталог (EN, реклама в потоке), зависит от региона."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let slug = tubi_slug(&query.title);
        if slug.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!("https://tubitv.com/search/{slug}");
        let html = util::fetch_text(&ctx.http, &url, Some("https://tubitv.com/")).await?;
        if html.len() < 5000 || !html.contains("__NEXT_DATA__") {
            return Err(anyhow!(
                "Tubi недоступен из вашего региона (показывает страницу согласия/блокировки)."
            ));
        }
        let Some(data) = tubi_next_data(&html) else {
            return Err(anyhow!("Tubi не отдал каталог"));
        };
        // Collect any object that looks like a video card.
        fn collect(value: &Value, out: &mut Vec<(String, String, Option<String>)>) {
            match value {
                Value::Object(map) => {
                    let title = map
                        .get("title")
                        .or_else(|| map.get("name"))
                        .and_then(Value::as_str);
                    let id = map
                        .get("id")
                        .or_else(|| map.get("videoId"))
                        .or_else(|| map.get("video_id"))
                        .and_then(|v| {
                            v.as_i64()
                                .map(|n| n.to_string())
                                .or_else(|| v.as_str().map(str::to_string))
                        });
                    let poster = map
                        .get("image")
                        .or_else(|| map.get("poster"))
                        .or_else(|| map.get("thumbnail"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    if let (Some(title), Some(id)) = (title, id) {
                        if !title.trim().is_empty() {
                            out.push((id, title.to_string(), poster));
                        }
                    }
                    for v in map.values() {
                        collect(v, out);
                    }
                }
                Value::Array(items) => {
                    for item in items {
                        collect(item, out);
                    }
                }
                _ => {}
            }
        }
        let mut cards = Vec::new();
        collect(&data, &mut cards);
        let mut results: Vec<ProviderMatch> = Vec::new();
        let mut seen = HashSet::new();
        for (id, title, poster) in cards {
            let video_url = format!("https://tubitv.com/videos/{id}");
            if !seen.insert(video_url.clone()) {
                continue;
            }
            results.push(ProviderMatch {
                id: video_url.clone(),
                year: find_year(&title),
                title,
                url: video_url,
                poster,
                note: Some("EN".to_string()),
            });
        }
        results.sort_by_key(|candidate| {
            std::cmp::Reverse(relevance(
                query,
                &candidate.title,
                candidate.note.as_deref(),
                &candidate.url,
                candidate.year.as_deref(),
            ))
        });
        results.truncate(16);
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let _ = ctx;
        Ok(vec![Translation {
            id: url.to_string(),
            name: "English (Tubi)".to_string(),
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
        let html = util::fetch_text(&ctx.http, url, Some("https://tubitv.com/")).await?;
        let unescaped = util::unescape_html_source(&html);
        let mut urls: Vec<String> = Vec::new();
        if let Ok(re) = regex::Regex::new(r#"https?://[^\s"'<>]+\.m3u8[^\s"'<>]*"#) {
            for m in re.find_iter(&unescaped) {
                urls.push(m.as_str().to_string());
            }
        }
        if urls.is_empty() {
            if let Some(data) = tubi_next_data(&html) {
                let mut strings = Vec::new();
                tubi_walk_strings(&data, &mut strings);
                for s in strings {
                    if s.contains(".m3u8") {
                        urls.push(s);
                    }
                }
            }
        }
        let subtitles = extract_subtitles(&html);
        let streams: Vec<StreamLink> = util::dedupe(urls)
            .into_iter()
            .map(|media| make_stream(ctx, &media, "tubi", "English (Tubi)", url, subtitles.clone()))
            .collect();
        if streams.is_empty() {
            return Err(anyhow!(
                "Tubi не отдал поток (регион или требуется вход на сайте)."
            ));
        }
        Ok(streams)
    }
}

/* ---------------------------------------------------------- JFF Theater */

const JFF_BASE: &str = "https://en.jff.jpf.go.jp";

pub struct JffTheater;

#[async_trait]
impl VideoProvider for JffTheater {
    fn id(&self) -> &'static str {
        "jfftheater"
    }
    fn name(&self) -> &'static str {
        "JFF Theater"
    }
    fn accent(&self) -> &'static str {
        "#e6007e"
    }
    fn description(&self) -> &'static str {
        "Официальные японские фильмы с субтитрами; просмотр — после бесплатной регистрации на сайте."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        // Catalogue list, token-filtered (the site search is JS-driven).
        let html = util::fetch_text(&ctx.http, &format!("{JFF_BASE}/movie/"), Some(JFF_BASE)).await?;
        let mut results = Vec::new();
        let mut seen = HashSet::new();
        for (text, url) in util::extract_anchors(&html, JFF_BASE, &["/movie/"]) {
            if !seen.insert(url.clone()) {
                continue;
            }
            let title = util::clean_text(&text);
            if title.len() < 2 {
                continue;
            }
            if !candidate_matches_query(query, &title, &url) {
                continue;
            }
            results.push(ProviderMatch {
                id: url.clone(),
                year: find_year(&title),
                title,
                url,
                poster: None,
                note: Some("JA + subs".to_string()),
            });
            if results.len() >= 16 {
                break;
            }
        }
        results.sort_by_key(|candidate| {
            std::cmp::Reverse(relevance(
                query,
                &candidate.title,
                candidate.note.as_deref(),
                &candidate.url,
                candidate.year.as_deref(),
            ))
        });
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let _ = ctx;
        Ok(vec![Translation {
            id: url.to_string(),
            name: "Оригинал (JA) + субтитры".to_string(),
            kind: "sub".to_string(),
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
        let html = util::fetch_text(&ctx.http, url, Some(JFF_BASE)).await?;
        let subtitles = track_subtitles(&html);
        let mut streams: Vec<StreamLink> =
            util::extract_stream_urls(&html, Some(url))
                .into_iter()
                .map(|media| {
                    make_stream(ctx, &media, "jfftheater", "Оригинал (JA)", url, subtitles.clone())
                })
                .collect();
        if streams.is_empty() {
            streams = nested_streams(ctx, &html, url, "jfftheater", "Оригинал (JA)").await;
        }
        if streams.is_empty() {
            return Err(anyhow!(
                "JFF Theater показывает видео только после входа в бесплатный аккаунт на сайте (кнопка Play скрыта для гостей)."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}

/* ---------------------------------------------------------------- Kinogo */

const KINOGO_BASES: &[&str] = &[
    "https://kinogo.net",
    "https://1.kinogoline.net",
    "https://kinogo.biz",
];

pub struct Kinogo;

fn kinogo_player_buttons(html: &str) -> Vec<(String, String)> {
    // (embed_url, button_label) from <button data-player="…">…</button>
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(re) = regex::Regex::new(
        r#"(?is)<button[^>]*data-player=["']([^"']+)["'][^>]*>(.*?)</button>"#,
    ) {
        for captures in re.captures_iter(html) {
            let url = util::unescape_html_source(&captures[1]);
            if url.contains("youtube.") || url.contains("youtu.be") {
                continue;
            }
            if seen.insert(url.clone()) {
                let label = util::clean_text(&captures[2]);
                out.push((url, label));
            }
        }
    }
    out
}

#[async_trait]
impl VideoProvider for Kinogo {
    fn id(&self) -> &'static str {
        "kinogo"
    }
    fn name(&self) -> &'static str {
        "Киного"
    }
    fn accent(&self) -> &'static str {
        "#ff7847"
    }
    fn description(&self) -> &'static str {
        "Русские озвучки в HD, плееры Domem/NextEmbed."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        // Kinogo (DataLife redesign) searches via GET with story=…
        let mut tasks = Vec::new();
        let mut spellings: Vec<&str> = vec![query.title.trim()];
        let original = query.original_title.trim();
        if !original.is_empty() && original != query.title.trim() {
            spellings.push(original);
        }
        for base in KINOGO_BASES {
            for story in &spellings {
                let url = format!(
                    "{base}/?do=search&subaction=search&story={}",
                    utf8_percent_encode(story)
                );
                let http = ctx.http.clone();
                let base_owned = base.to_string();
                tasks.push(async move {
                    let html = util::fetch_text(&http, &url, Some(&format!("{base_owned}/")))
                        .await
                        .ok()?;
                    Some((html, base_owned))
                });
            }
        }
        let outcomes = join_all(tasks).await;
        let mut results: Vec<ProviderMatch> = Vec::new();
        let mut seen = HashSet::new();
        for outcome in outcomes.into_iter().flatten() {
            let (html, base) = outcome;
            for (text, url) in util::extract_anchors(&html, &base, &[".html"]) {
                if !seen.insert(url.clone()) {
                    continue;
                }
                let title = util::clean_text(&text);
                if title.len() < 2 {
                    continue;
                }
                if !candidate_matches_query(query, &title, &url) {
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
            }
        }
        results.sort_by_key(|candidate| {
            std::cmp::Reverse(relevance(
                query,
                &candidate.title,
                candidate.note.as_deref(),
                &candidate.url,
                candidate.year.as_deref(),
            ))
        });
        results.truncate(16);
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let html = util::fetch_text(&ctx.http, url, Some(url)).await?;
        let buttons = kinogo_player_buttons(&html);
        if buttons.is_empty() {
            return Ok(vec![Translation {
                id: url.to_string(),
                name: "Русская озвучка".to_string(),
                kind: "voice".to_string(),
                url: url.to_string(),
            }]);
        }
        Ok(buttons
            .into_iter()
            .enumerate()
            .map(|(index, (embed_url, label))| Translation {
                id: embed_url.clone(),
                name: if label.is_empty() {
                    format!("Киного Плеер {}", index + 1)
                } else {
                    label
                },
                kind: "voice".to_string(),
                url: embed_url,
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
        // url is either an embed URL (chosen player) or the catalogue page.
        let target = if url.contains("data-player") || url.ends_with(".html") {
            let html = util::fetch_text(&ctx.http, url, Some(url)).await?;
            match kinogo_player_buttons(&html).into_iter().next() {
                Some((embed, _)) => embed,
                None => url.to_string(),
            }
        } else {
            url.to_string()
        };
        let html = util::fetch_text(&ctx.http, &target, Some(url)).await?;
        let subtitles = track_subtitles(&html);
        let mut streams: Vec<StreamLink> = util::extract_stream_urls(&html, Some(&target))
            .into_iter()
            .map(|media| {
                make_stream(ctx, &media, "kinogo", "Русская озвучка", &target, subtitles.clone())
            })
            .collect();
        if streams.is_empty() {
            return Err(anyhow!(
                "Киного не отдало прямой поток из плеера. Попробуйте другую озвучку/источник."
            ));
        }
        streams.dedup_by(|a, b| a.url == b.url);
        Ok(streams)
    }
}

/* -------------------------------------------------------------- LostFilm */

const LOSTFILM_BASE: &str = "https://www.lostfilm.tv";

pub struct LostFilm;

#[async_trait]
impl VideoProvider for LostFilm {
    fn id(&self) -> &'static str {
        "lostfilm"
    }
    fn name(&self) -> &'static str {
        "LostFilm"
    }
    fn accent(&self) -> &'static str {
        "#7dd35f"
    }
    fn description(&self) -> &'static str {
        "Студийная озвучка LostFilm, сериалы и фильмы в HD."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let mut tasks = Vec::new();
        let mut spellings: Vec<&str> = vec![query.title.trim()];
        let original = query.original_title.trim();
        if !original.is_empty() && original != query.title.trim() {
            spellings.push(original);
        }
        for story in &spellings {
            let url = format!(
                "{LOSTFILM_BASE}/search/?q={}",
                utf8_percent_encode(story)
            );
            let http = ctx.http.clone();
            tasks.push(async move {
                util::fetch_text(&http, &url, Some(LOSTFILM_BASE))
                    .await
                    .ok()
            });
        }
        let outcomes = join_all(tasks).await;
        let mut results: Vec<ProviderMatch> = Vec::new();
        let mut seen = HashSet::new();
        for outcome in outcomes.into_iter().flatten() {
            for (text, raw_url) in util::extract_anchors(&outcome, LOSTFILM_BASE, &["/series/", "/movies/"]) {
                // Normalise episode deep-links back to the series root.
                let root = match raw_url.find("/season_") {
                    Some(idx) => raw_url[..idx].to_string(),
                    None => raw_url,
                };
                if !seen.insert(root.clone()) {
                    continue;
                }
                let title = util::clean_text(&text);
                if title.len() < 2 {
                    continue;
                }
                if !candidate_matches_query(query, &title, &root) {
                    continue;
                }
                results.push(ProviderMatch {
                    id: root.clone(),
                    year: find_year(&title).or_else(|| find_year(&root)),
                    title,
                    url: root,
                    poster: None,
                    note: Some("LostFilm".to_string()),
                });
            }
        }
        results.sort_by_key(|candidate| {
            std::cmp::Reverse(relevance(
                query,
                &candidate.title,
                candidate.note.as_deref(),
                &candidate.url,
                candidate.year.as_deref(),
            ))
        });
        results.truncate(16);
        Ok(results)
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let _ = ctx;
        Ok(vec![Translation {
            id: url.to_string(),
            name: "LostFilm (RU)".to_string(),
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
        // Episode pages carry their own play button with data-src mp4.
        let root = match url.find("/season_") {
            Some(idx) => url[..idx].to_string(),
            None => url.trim_end_matches('/').to_string(),
        };
        let target = if root.contains("/series/") {
            if let (Some(season), Some(episode)) = (season, episode) {
                format!("{root}/season_{season}/episode_{episode}/")
            } else {
                format!("{root}/")
            }
        } else {
            format!("{root}/")
        };
        let html = util::fetch_text(&ctx.http, &target, Some(url)).await?;
        let document = Html::parse_document(&html);
        let mut found: Option<(String, Vec<String>)> = None;
        if let Ok(selector) = Selector::parse("[data-quality][data-src]") {
            for node in document.select(&selector) {
                let Some(src) = node.value().attr("data-src") else {
                    continue;
                };
                if src.ends_with(".mp4") || src.contains(".mp4") {
                    let qualities = node
                        .value()
                        .attr("data-quality")
                        .unwrap_or_default()
                        .split(',')
                        .map(|value| value.trim().to_string())
                        .filter(|value| !value.is_empty())
                        .collect();
                    found = Some((src.to_string(), qualities));
                    break;
                }
            }
        }
        let Some((base_mp4, qualities)) = found else {
            return Err(anyhow!(
                "LostFilm не отдал файл этой серии (страница эпизода без плеера)."
            ));
        };
        let mut streams: Vec<StreamLink> = Vec::new();
        let labels: Vec<String> = if qualities.is_empty() {
            vec![String::new()]
        } else {
            qualities
        };
        for label in labels {
            let media = if label.is_empty() {
                base_mp4.clone()
            } else if let Ok(re) = regex::Regex::new(r"_\d+p(\.mp4)") {
                re.replace(&base_mp4, &format!("_{label}$1")).to_string()
            } else {
                base_mp4.clone()
            };
            let mut stream = make_stream(ctx, &media, "lostfilm", "LostFilm", &target, Vec::new());
            if !label.is_empty() {
                stream.quality = label;
            }
            stream.kind = "file".to_string();
            streams.push(stream);
        }
        if streams.is_empty() {
            return Err(anyhow!("LostFilm не отдал прямой поток."));
        }
        Ok(streams)
    }
}

/* -------------------------------------------------------------- CineBeta */

pub struct CineBeta;

#[async_trait]
impl VideoProvider for CineBeta {
    fn id(&self) -> &'static str {
        "cinebeta"
    }
    fn name(&self) -> &'static str {
        "CineBeta"
    }
    fn accent(&self) -> &'static str {
        "#039d88"
    }
    fn description(&self) -> &'static str {
        "Переводы Agasobanuye (EN-субтитры), плеер VidLink."
    }

    async fn search(
        &self,
        _ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        // CineBeta's web catalogue is JS-driven and its player resolves
        // titles by TMDB id on VidLink — synthesize that exact match.
        let Some(tmdb_id) = query.tmdb_id else {
            return Ok(Vec::new());
        };
        let url = if query.media_type == "tv" {
            format!("https://vidlink.pro/tv/{tmdb_id}/1/1")
        } else {
            format!("https://vidlink.pro/movie/{tmdb_id}")
        };
        Ok(vec![ProviderMatch {
            id: url.clone(),
            title: query.title.clone(),
            url,
            year: query.year.clone(),
            poster: None,
            note: Some("VidLink".to_string()),
        }])
    }

    async fn translations(&self, ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        let _ = ctx;
        Ok(vec![Translation {
            id: url.to_string(),
            name: "Multi (VidLink)".to_string(),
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
        let target = if url.contains("/tv/") {
            if let Ok(re) = regex::Regex::new(r"(/tv/\d+/)\d+/\d+") {
                re.replace(url, &format!("${{1}}{}/{episode}", season.unwrap_or(1), episode = episode.unwrap_or(1)))
                    .to_string()
            } else {
                url.to_string()
            }
        } else {
            url.to_string()
        };
        let html = util::fetch_text(&ctx.http, &target, Some("https://cinebeta.cc/")).await?;
        let subtitles = extract_subtitles(&html);
        let streams: Vec<StreamLink> = util::extract_stream_urls(&html, Some(&target))
            .into_iter()
            .map(|media| make_stream(ctx, &media, "cinebeta", "Multi (VidLink)", &target, subtitles.clone()))
            .collect();
        if streams.is_empty() {
            return Err(anyhow!(
                "CineBeta (VidLink) не отдал прямой поток из SPA-плеера. Попробуйте другой источник."
            ));
        }
        Ok(streams)
    }
}
