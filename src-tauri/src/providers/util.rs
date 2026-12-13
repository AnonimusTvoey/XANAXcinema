use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use regex::Regex;
use reqwest::Client;
use scraper::{Html, Selector};
use serde_json::Value;

use crate::api::http::USER_AGENT;

pub fn html_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)(?:https?:)?//[^"'\s\\<>]+?\.(?:m3u8|mp4)(?:\?[^"'\s\\<>]*)?"#)
            .expect("valid media regex")
    })
}

pub fn json_media_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:file|src|source|url|hls|stream|video)\s*[:=]\s*["']([^"']+?\.(?:m3u8|mp4)[^"']*)["']"#,
        )
        .expect("valid json media regex")
    })
}

pub fn unescape_html_source(html: &str) -> String {
    html.replace("\\/", "/")
        .replace("\\u0026", "&")
        .replace("\\u003d", "=")
        .replace("\\u002f", "/")
        .replace("\\u002F", "/")
        .replace("\\u003f", "?")
        .replace("\\u003F", "?")
        .replace("&#x2f;", "/")
        .replace("&#x2F;", "/")
        .replace("&#x3f;", "?")
        .replace("&#x3F;", "?")
        .replace("&amp;", "&")
        .replace("&#038;", "&")
        .replace("&quot;", "\"")
}

pub fn clean_text(value: &str) -> String {
    let collapsed = value.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .replace("&nbsp;", " ")
        .replace("&laquo;", "«")
        .replace("&raquo;", "»")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&#8211;", "–")
        .replace("&#171;", "«")
        .replace("&#187;", "»")
        .trim()
        .to_string()
}

pub fn absolutize(base: &str, href: &str) -> String {
    let href = href.trim();
    if href.starts_with("http://") || href.starts_with("https://") {
        return href.to_string();
    }
    // Proper RFC 3986 resolution (scheme-relative, root-relative with
    // port preserved, and parent-directory-relative all handled).
    if let Ok(parsed) = reqwest::Url::parse(base) {
        if let Ok(joined) = parsed.join(href) {
            return joined.to_string();
        }
    }
    if href.starts_with("//") {
        return format!("https:{href}");
    }
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        href.trim_start_matches("./")
    )
}

pub fn dedupe(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for value in values {
        let key = value.trim().to_string();
        if key.is_empty() {
            continue;
        }
        if seen.insert(key.clone()) {
            result.push(key);
        }
    }
    result
}

fn is_ad_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    [
        "doubleclick",
        "googlesyndication",
        "adservice",
        "adserver",
        "vast.",
        "banner",
        "popunder",
        "onclick",
        "yandexad",
        "adsystem",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub fn extract_stream_urls(html: &str, page_url: Option<&str>) -> Vec<String> {
    let source = unescape_html_source(html);
    let mut urls: Vec<String> = html_regex()
        .find_iter(&source)
        .map(|m| m.as_str().trim_end_matches([')', ';', '}']).to_string())
        .collect();

    for captures in json_media_regex().captures_iter(&source) {
        if let Some(value) = captures.get(1) {
            urls.push(value.as_str().trim().to_string());
        }
    }

    // Absolutize against <base> if present, else the page the media was
    // found on — player-relative "/hls/..." URLs otherwise reach mpv
    // verbatim and fail to play.
    let base = meta_base(&source).or_else(|| page_url.map(str::to_string));
    if let Some(base) = base {
        urls = urls.into_iter().map(|url| absolutize(&base, &url)).collect();
    }

    dedupe(urls.into_iter().filter(|url| !is_ad_url(url)))
}

pub fn meta_base(html: &str) -> Option<String> {
    for capture in Regex::new(r#"(?i)<base[^>]+href=["']([^"']+)["']"#)
        .ok()?
        .captures_iter(html)
    {
        if let Some(href) = capture.get(1) {
            return Some(href.as_str().to_string());
        }
    }
    None
}

pub fn extract_iframes(html: &str, base: &str) -> Vec<(Option<String>, String)> {
    let document = Html::parse_document(html);
    let selector = Selector::parse("iframe").expect("iframe selector");
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for frame in document.select(&selector) {
        let src = frame
            .value()
            .attr("src")
            .or_else(|| frame.value().attr("data-src"))
            .or_else(|| frame.value().attr("data-lazy-src"));
        let Some(src) = src else { continue };
        if src.starts_with("about:") || src.starts_with("javascript:") || src.is_empty() {
            continue;
        }
        let lower = src.to_ascii_lowercase();
        // Trailers and ad frames are not playable voices and have no direct
        // media URL for libmpv/hls.js extraction.
        if lower.contains("youtube.com/embed/")
            || lower.contains("youtu.be/")
            || lower.contains("doubleclick")
            || lower.contains("googlesyndication")
            || lower.contains("adservice")
        {
            continue;
        }
        let url = absolutize(base, src);
        let label = frame
            .value()
            .attr("title")
            .filter(|t| !t.trim().is_empty())
            .map(clean_text);
        if seen.insert(url.clone()) {
            result.push((label, url));
        }
    }
    result
}

fn anchor_text_score(text: &str) -> usize {
    // Poster cards often repeat the same URL: first an icon/rating label
    // ("+20 34 FHD 1080p"), then the real title link. Keep the richest text.
    text.chars().filter(|ch| ch.is_alphanumeric()).count()
}

pub fn extract_anchors(html: &str, base: &str, path_hints: &[&str]) -> Vec<(String, String)> {
    let document = Html::parse_document(html);
    let selector = Selector::parse("a[href]").expect("anchor selector");
    let mut positions: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut result: Vec<(String, String)> = Vec::new();
    for anchor in document.select(&selector) {
        let Some(href) = anchor.value().attr("href") else {
            continue;
        };
        if !path_hints.is_empty() && !path_hints.iter().any(|hint| href.contains(hint)) {
            continue;
        }
        if href.contains("search") || href.contains("javascript") {
            continue;
        }
        let text = clean_text(&anchor.text().collect::<Vec<_>>().join(" "));
        if text.len() < 2 {
            continue;
        }
        let url = absolutize(base, href);
        if let Some(&index) = positions.get(&url) {
            if anchor_text_score(&text) > anchor_text_score(&result[index].0) {
                result[index].0 = text;
            }
        } else {
            positions.insert(url.clone(), result.len());
            result.push((text, url));
        }
    }
    result
}

pub fn quality_of(url: &str) -> String {
    // Inspect path/query tokens only. Searching the whole URL misreads host
    // names such as `s11.hdvbua.pro` (contains "hd") as a 720p rendition.
    let target = reqwest::Url::parse(url)
        .map(|parsed| {
            format!(
                "{} {}",
                parsed.path(),
                parsed.query().unwrap_or_default()
            )
        })
        .unwrap_or_else(|_| url.to_string())
        .to_ascii_lowercase();
    let tokens: Vec<String> = target
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(str::to_string)
        .collect();
    let has = |needles: &[&str]| {
        tokens
            .iter()
            .any(|token| needles.iter().any(|needle| token == needle || token.starts_with(needle)))
    };

    if has(&["2160", "4k", "uhd"]) {
        "4K".into()
    } else if has(&["1440"]) {
        "1440p".into()
    } else if has(&["1080", "fullhd", "fhd"]) {
        "1080p".into()
    } else if has(&["720"]) {
        "720p".into()
    } else if has(&["480"]) {
        "480p".into()
    } else if has(&["hd"]) {
        "720p".into()
    } else {
        "Auto".into()
    }
}

pub fn is_hdr(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("hdr") || lower.contains("dolby") || lower.contains("dvhe")
}

pub fn guess_kind(url: &str) -> &'static str {
    let lower = url.to_ascii_lowercase();
    if lower.contains(".m3u8") || lower.contains("m3u8") {
        "hls"
    } else if lower.contains(".mp4") {
        "mp4"
    } else if lower.starts_with("magnet:") {
        "magnet"
    } else {
        "stream"
    }
}

pub async fn fetch_text(client: &Client, url: &str, referer: Option<&str>) -> Result<String> {
    let mut request = client
        .get(url)
        .header("user-agent", USER_AGENT)
        .header(
            "accept",
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        .header("accept-language", "uk-UA,uk;q=0.9,ru-UA;q=0.8,ru;q=0.7,en;q=0.6");
    if let Some(referer) = referer {
        request = request.header("referer", referer);
    }
    let origin = crate::api::http::origin_of(url);
    if !origin.is_empty() {
        request = request.header("origin", origin);
    }
    let response = request
        .send()
        .await
        .with_context(|| format!("HTTP запрос не удался: {url}"))?;
    let status = response.status();
    // reqwest decodes by charset/BOM (windows-1251 RU sites stay readable).
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(240)
            .collect();
        return Err(anyhow!(
            "HTTP {} от {}: {}",
            status.as_u16(),
            host_of(url),
            snippet
        ));
    }
    if text.len() > 8 * 1024 * 1024 {
        return Err(anyhow!("Ответ слишком большой"));
    }
    Ok(text)
}

pub async fn fetch_json(client: &Client, url: &str, referer: Option<&str>) -> Result<Value> {
    let text = fetch_text(client, url, referer).await?;
    serde_json::from_str(&text).with_context(|| format!("Ожидался JSON от {}", host_of(url)))
}

pub fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string())
}

pub async fn wait_ready(client: &Client, url: &str, attempts: u32, pause: Duration) -> Result<bool> {
    for _ in 0..attempts {
        if let Ok(response) = client.head(url).send().await {
            if response.status().is_success() {
                return Ok(true);
            }
        }
        tokio::time::sleep(pause).await;
    }
    Ok(false)
}
