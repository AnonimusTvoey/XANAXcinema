use std::sync::OnceLock;
use std::time::Duration;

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
    let raw = value.get(key);
    raw.and_then(Value::as_i64)
        .or_else(|| raw.and_then(Value::as_f64).map(|n| n as i64))
        .or_else(|| {
            raw.and_then(Value::as_str)
                .and_then(|s| s.trim().parse::<i64>().ok())
        })
        .unwrap_or(0)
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
                .or_else(|| item.get("files"))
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

static TORR_SERVER_PID: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);

/// Kill a TorrServer process this app started itself (app exit).
pub fn kill_started_server() {
    // take(), not copy: a stale PID could have been reused by the OS
    // for an unrelated process tree, which must never be taskkilled.
    let pid = TORR_SERVER_PID.lock().ok().and_then(|mut slot| slot.take());
    if let Some(pid) = pid {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/F", "/T"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

const TORRSERVER_RELEASES_API: &str =
    "https://api.github.com/repos/YouROK/TorrServer/releases/latest";
const TORRSERVER_ASSET: &str = "TorrServer-windows-amd64.exe";

/// Download the official TorrServer MatriX Windows build from the
/// latest GitHub release into `<cache>/torrserver/TorrServer.exe`.
/// Returns the path when the binary is already there.
pub async fn download_server(
    client: &reqwest::Client,
    cache_dir: &std::path::Path,
) -> Result<std::path::PathBuf> {
    let dir = cache_dir.join("torrserver");
    let exe = dir.join("TorrServer.exe");
    if exe.is_file() {
        return Ok(exe);
    }
    let release = util::fetch_json(client, TORRSERVER_RELEASES_API, None)
        .await
        .map_err(|error| anyhow!("Не удалось проверить релиз TorrServer: {error}"))?;
    let assets = release
        .get("assets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let asset = assets
        .iter()
        .find(|asset| {
            asset.get("name").and_then(Value::as_str) == Some(TORRSERVER_ASSET)
        })
        .or_else(|| {
            assets.iter().find(|asset| {
                let name = asset.get("name").and_then(Value::as_str).unwrap_or_default();
                name.contains("windows-amd64") && name.ends_with(".exe") && !name.contains("gst")
            })
        })
        .ok_or_else(|| anyhow!("В последнем релизе TorrServer нет Windows-сборки."))?;
    let url = asset
        .get("browser_download_url")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Релиз TorrServer не дал ссылку на файл."))?;
    let response = client
        .get(url)
        .header("user-agent", crate::api::http::USER_AGENT)
        .send()
        .await
        .map_err(|error| anyhow!("Скачивание TorrServer не удалось: {error}"))?;
    if !response.status().is_success() {
        return Err(anyhow!(
            "Скачивание TorrServer: HTTP {}",
            response.status().as_u16()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| anyhow!("Скачивание TorrServer прервалось: {error}"))?;
    // Sanity: a real PE executable, not an HTML error page.
    if bytes.len() < 10_000_000 || bytes.first() != Some(&b'M') || bytes.get(1) != Some(&b'Z') {
        return Err(anyhow!("Скачанный файл не похож на TorrServer.exe."));
    }
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join("TorrServer.exe.tmp");
    std::fs::write(&tmp, &bytes)?;
    std::fs::rename(&tmp, &exe)?;
    Ok(exe)
}

fn server_candidates(hint: Option<&str>) -> Vec<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Some(hint) = hint.filter(|h| !h.trim().is_empty()) {
        candidates.push(std::path::PathBuf::from(hint.trim()));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("TorrServer.exe"));
            candidates.push(dir.join("TorrServer").join("TorrServer.exe"));
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        candidates.push(
            std::path::PathBuf::from(profile)
                .join("Downloads")
                .join("TorrServer.exe"),
        );
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            std::path::PathBuf::from(local)
                .join("Programs")
                .join("TorrServer")
                .join("TorrServer.exe"),
        );
    }
    candidates
}

/// Make sure a local TorrServer answers on `base`: if it does not and a
/// TorrServer.exe is available (settings path / next to the app /
/// LocalAppData install), start it detached and wait for readiness.
/// Remote (non-loopback) bases are never spawned toward.
pub async fn ensure_server(
    client: &reqwest::Client,
    base: &str,
    exe_hint: Option<&str>,
    cache_dir: Option<&std::path::Path>,
    auto_download: bool,
) -> Result<()> {
    if list(client, base).await.is_ok() {
        return Ok(());
    }
    let is_loopback = base.contains("127.0.0.1") || base.contains("localhost");
    if !is_loopback {
        return Err(anyhow!(
            "TorrServer недоступен по адресу {base}. Проверьте адрес в настройках."
        ));
    }
    let mut candidate = server_candidates(exe_hint)
        .into_iter()
        .find(|path| path.is_file());
    if candidate.is_none() {
        if let Some(dir) = cache_dir {
            let cached = dir.join("torrserver").join("TorrServer.exe");
            if cached.is_file() {
                candidate = Some(cached);
            }
        }
    }
    if candidate.is_none() && auto_download {
        if let Some(dir) = cache_dir {
            candidate = Some(download_server(client, dir).await?);
        }
    }
    let candidate = candidate.ok_or_else(|| {
        anyhow!(
            "TorrServer не запущен и не найден на диске. Включите автоскачивание в Настройках → Сеть, скачайте TorrServer кнопкой там же или укажите путь к нему."
        )
    })?;
    #[allow(unused_mut)]
    let mut command = std::process::Command::new(&candidate);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    if let Some(dir) = candidate.parent() {
        command.current_dir(dir);
    }
    // Reap any previous failed spawn first: overwriting its PID slot
    // used to orphan the earlier child process forever.
    kill_started_server();
    let child = command
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| anyhow!("Не удалось запустить TorrServer: {e}"))?;
    if let Ok(mut slot) = TORR_SERVER_PID.lock() {
        *slot = Some(child.id());
    }
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(700)).await;
        if list(client, base).await.is_ok() {
            return Ok(());
        }
    }
    // Unresponsive spawn: kill it now instead of leaving an untracked
    // orphan holding the port (the retry path above also reaps it).
    kill_started_server();
    Err(anyhow!(
        "TorrServer запущен, но не отвечает на {base} — проверьте, что порт свободен."
    ))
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

/// Does a torrent file path look like season X episode Y?
/// Handles the common release-name shapes: S01E05, s1e5, 1x05 and
/// the Russian «сезон 1 серия 5» / «1 сезон 5 серия» forms.
pub fn episode_file_matches(path: &str, season: u32, episode: u32) -> bool {
    let lower = path.to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect();
    let patterns = [
        format!("s{season:02}e{episode:02}"),
        format!("s{season}e{episode:02}"),
        format!("s{season:02}e{episode}"),
        format!("s{season}e{episode}"),
        format!("{season}x{episode:02}"),
        format!("{season}x{episode}"),
        format!("сезон{season}серия{episode}"),
        format!("сезон{season}эпизод{episode}"),
        format!("{season}сезон{episode}серия"),
        format!("season{season}episode{episode}"),
    ];
    patterns.iter().any(|pattern| compact.contains(pattern.as_str()))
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
        // Unicode lowercase (Cyrillic titles!), both localized and
        // original spellings, scored by token hits instead of a loose
        // threshold that matched everything for short titles.
        let mut tokens: Vec<String> = Vec::new();
        for source in [query.title.as_str(), query.original_title.as_str()] {
            for token in source.to_lowercase().split_whitespace() {
                if token.chars().count() > 2
                    && !tokens.iter().any(|known| known == token)
                {
                    tokens.push(token.to_string());
                }
            }
        }
        let mut scored: Vec<(usize, ProviderMatch)> = Vec::new();
        for torrent in torrents {
            let haystack = format!(
                "{} {}",
                torrent.title,
                torrent.name.clone().unwrap_or_default()
            )
            .to_lowercase();
            let hits = tokens.iter().filter(|token| haystack.contains(token.as_str())).count();
            if !tokens.is_empty() && hits == 0 {
                continue;
            }
            scored.push((
                hits,
                ProviderMatch {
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
                },
            ));
        }
        scored.sort_by_key(|(hits, _)| std::cmp::Reverse(*hits));
        Ok(scored.into_iter().map(|(_, item)| item).collect())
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
        season: Option<u32>,
        episode: Option<u32>,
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
        // Poll briefly for file metadata: freshly added torrents often
        // have no file_stats on the first list response.
        let mut torrent_opt: Option<TorrentInfo> = None;
        for attempt in 0..9 {
            let torrents = list(&ctx.http, &base).await?;
            if let Some(found) = torrents
                .into_iter()
                .find(|torrent| torrent.hash.eq_ignore_ascii_case(&hash))
            {
                let has_videos = !found.files.is_empty();
                torrent_opt = Some(found);
                if has_videos || attempt == 8 {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(900)).await;
        }
        let Some(torrent) = torrent_opt else {
            return Err(anyhow!("Торрент не найден в TorrServer"));
        };

        let mut streams = Vec::new();
        let mut video_files: Vec<&TorrentFile> = torrent
            .files
            .iter()
            .filter(|file| {
                let lower = file.path.to_ascii_lowercase();
                [
                    ".mkv", ".mp4", ".avi", ".m4v", ".webm", ".ts", ".m2ts", ".mov", ".wmv",
                ]
                .iter()
                .any(|ext| lower.ends_with(ext))
            })
            .collect();
        // Files matching the requested episode sort first (release
        // packs name them S01E05-style); size breaks remaining ties.
        video_files.sort_by(|a, b| {
            let score = |file: &TorrentFile| -> (bool, i64) {
                let matches = match (season, episode) {
                    (Some(s), Some(e)) => episode_file_matches(&file.path, s, e),
                    _ => false,
                };
                (matches, file.length)
            };
            score(b).cmp(&score(a))
        });
        let first_file = video_files.first().map(|file| (*file).clone());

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
                        .rsplit(['/', '\\'])
                        .next()
                        .unwrap_or(&file.path)
                        .to_string(),
                );
                streams.push(link);
            }
            // Legacy path shape as an extra candidate for older servers
            // that reject the MatriX query form.
            if let Some(file) = &first_file {
                let mut legacy = make_stream(
                    ctx,
                    &format!("{}?play", stream_base(&base, &hash, Some(file.id))),
                    "torrserver",
                    "Original",
                    &base,
                    Vec::new(),
                );
                legacy.quality = file.quality.clone();
                legacy.label = Some("Legacy-формат".to_string());
                streams.push(legacy);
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
