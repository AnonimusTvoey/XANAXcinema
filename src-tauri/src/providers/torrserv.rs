use std::sync::OnceLock;

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{
    make_stream, util, ProviderCtx, ProviderMatch, SearchQuery, StreamLink, Translation,
    VideoProvider,
};

const DEFAULT_BASE: &str = "http://127.0.0.1:8090";

pub struct TorrServerProvider;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentFile {
    pub id: i64,
    pub path: String,
    pub length: i64,
    pub quality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentInfo {
    pub hash: String,
    pub title: String,
    pub name: Option<String>,
    pub size: i64,
    pub stat: i64,
    pub link: Option<String>,
    pub files: Vec<TorrentFile>,
}

pub fn base_url(ctx: &ProviderCtx) -> String {
    let base = ctx.setting("torrserver_url", DEFAULT_BASE);
    if base.trim().is_empty() {
        DEFAULT_BASE.to_string()
    } else {
        base.trim().trim_end_matches('/').to_string()
    }
}

fn number(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

pub fn parse_torrents(value: &Value) -> Vec<TorrentInfo> {
    let array = value
        .as_array()
        .cloned()
        .or_else(|| value.get("torrents").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    array
        .iter()
        .map(|item| {
            let files = item
                .get("file_stats")
                .and_then(Value::as_array)
                .map(|files| {
                    files
                        .iter()
                        .map(|file| {
                            let path = file
                                .get("path")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string();
                            TorrentFile {
                                id: number(file, "id"),
                                quality: util::quality_of(&path),
                                path,
                                length: number(file, "length"),
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            TorrentInfo {
                hash: item
                    .get("hash")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                title: item
                    .get("title")
                    .and_then(Value::as_str)
                    .filter(|t| !t.is_empty())
                    .or_else(|| item.get("name").and_then(Value::as_str))
                    .unwrap_or("Без названия")
                    .to_string(),
                name: item.get("name").and_then(Value::as_str).map(str::to_string),
                size: number(item, "size"),
                stat: number(item, "stat"),
                link: item.get("link").and_then(Value::as_str).map(str::to_string),
                files,
            }
        })
        .filter(|torrent| !torrent.hash.is_empty())
        .collect()
}

pub async fn list(client: &reqwest::Client, base: &str) -> Result<Vec<TorrentInfo>> {
    let value = util::fetch_json(client, &format!("{base}/torrents"), None).await?;
    Ok(parse_torrents(&value))
}

pub async fn add(client: &reqwest::Client, base: &str, link: &str) -> Result<Value> {
    let response = client
        .post(format!("{base}/torrents"))
        .json(&json!({
            "action": "add",
            "link": link,
            "save_to_db": true,
            "title": "",
            "poster": "",
            "category": "movie"
        }))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(anyhow!(
            "TorrServer отклонил ссылку (HTTP {})",
            response.status().as_u16()
        ));
    }
    let value: Value = response.json().await.unwrap_or(Value::Null);
    if let Some(error) = value.get("error").and_then(Value::as_str) {
        if !error.is_empty() {
            return Err(anyhow!("TorrServer: {error}"));
        }
    }
    Ok(value)
}

pub async fn test(client: &reqwest::Client, base: &str) -> Result<usize> {
    let torrents = list(client, base).await?;
    Ok(torrents.len())
}

fn stream_base(base: &str, hash: &str, file_id: Option<i64>) -> String {
    match file_id {
        Some(id) => format!("{base}/stream/{hash}/{id}"),
        None => format!("{base}/stream/{hash}"),
    }
}

fn encode_path(path: &str) -> String {
    path.split('/')
        .map(urlencoding::encode)
        .collect::<Vec<_>>()
        .join("/")
}

/// TorrServer-MatriX stream URL: `/stream/<file path>?link=<hash>&index=<id>&play`.
/// This is the format current TorrServer builds expect; the legacy
/// `/stream/<hash>/<id>` shape is kept only as a fallback candidate.
fn matrix_stream_url(base: &str, hash: &str, file_path: &str, file_id: i64) -> String {
    format!(
        "{base}/stream/{}?link={hash}&index={file_id}&play",
        encode_path(file_path)
    )
}

#[async_trait]
impl VideoProvider for TorrServerProvider {
    fn id(&self) -> &'static str {
        "torrserver"
    }
    fn name(&self) -> &'static str {
        "TorrServer"
    }
    fn accent(&self) -> &'static str {
        "#78e5b9"
    }
    fn description(&self) -> &'static str {
        "4K HDR из magnet-ссылок через TorrServer. Аппаратное декодирование в mpv."
    }

    async fn search(
        &self,
        ctx: &ProviderCtx,
        query: &SearchQuery,
    ) -> Result<Vec<ProviderMatch>> {
        let base = base_url(ctx);
        let torrents = list(&ctx.http, &base).await?;
        let needle = query.title.to_ascii_lowercase();
        let tokens: Vec<&str> = needle
            .split_whitespace()
            .filter(|token| token.len() > 2)
            .collect();
        let mut matches = Vec::new();
        for torrent in torrents {
            let haystack = format!("{} {}", torrent.title, torrent.name.clone().unwrap_or_default())
                .to_ascii_lowercase();
            let hits = tokens.iter().filter(|token| haystack.contains(**token)).count();
            if tokens.is_empty() || hits >= tokens.len().saturating_sub(1) {
                matches.push(ProviderMatch {
                    id: torrent.hash.clone(),
                    title: torrent.title.clone(),
                    url: format!("torrserv://{}", torrent.hash),
                    year: None,
                    poster: None,
                    note: Some(format!(
                        "{} • {} файлов",
                        humansize(torrent.size),
                        torrent.files.len()
                    )),
                });
            }
        }
        Ok(matches)
    }

    async fn translations(&self, _ctx: &ProviderCtx, url: &str) -> Result<Vec<Translation>> {
        Ok(vec![Translation {
            id: url.to_string(),
            name: "TorrServer • Original".to_string(),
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
        let base = base_url(ctx);
        let hash = url
            .trim_start_matches("torrserv://")
            .split(['?', '&'])
            .next()
            .unwrap_or_default()
            .to_string();
        if hash.is_empty() {
            return Err(anyhow!("Некорректный torrent hash"));
        }
        let torrents = list(&ctx.http, &base).await?;
        let Some(torrent) = torrents
            .iter()
            .find(|torrent| torrent.hash.eq_ignore_ascii_case(&hash))
        else {
            return Err(anyhow!("Торрент не найден в TorrServer"));
        };

        let mut streams = Vec::new();
        let mut video_files: Vec<&TorrentFile> = torrent
            .files
            .iter()
            .filter(|file| {
                let lower = file.path.to_ascii_lowercase();
                [".mkv", ".mp4", ".avi", ".m4v", ".webm", ".ts"]
                    .iter()
                    .any(|ext| lower.ends_with(ext))
            })
            .collect();
        video_files.sort_by_key(|file| std::cmp::Reverse(file.length));

        if video_files.is_empty() {
            // Metadata not loaded yet: try the MatriX query form first,
            // then the legacy path form as a fallback candidate.
            streams.push(make_stream(
                ctx,
                &format!("{base}/stream?link={hash}&play"),
                "torrserver",
                "Original",
                &base,
                Vec::new(),
            ));
            streams.push(make_stream(
                ctx,
                &format!("{}?play", stream_base(&base, &hash, None)),
                "torrserver",
                "Original",
                &base,
                Vec::new(),
            ));
        } else {
            for file in video_files.into_iter().take(8) {
                let mut link = make_stream(
                    ctx,
                    &matrix_stream_url(&base, &hash, &file.path, file.id),
                    "torrserver",
                    "Original",
                    &base,
                    Vec::new(),
                );
                link.quality = file.quality.clone();
                link.label = Some(
                    file.path
                        .split(['/', '\\'])
                        .last()
                        .unwrap_or(&file.path)
                        .to_string(),
                );
                streams.push(link);
            }
        }
        Ok(streams)
    }
}

pub fn humansize(bytes: i64) -> String {
    let mut size = bytes as f64;
    let units = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
    let mut index = 0;
    while size >= 1024.0 && index < units.len() - 1 {
        size /= 1024.0;
        index += 1;
    }
    if index == 0 {
        format!("{} {}", bytes, units[index])
    } else {
        format!("{size:.1} {}", units[index])
    }
}

#[allow(dead_code)]
fn _assert_regex() {
    static RE: OnceLock<bool> = OnceLock::new();
    let _ = RE.get_or_init(|| true);
}
