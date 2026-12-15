use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use futures::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::api::tmdb::{DiscoveryQuery, Episode, PageResult, TitleDetails};
use crate::db::library::{LibraryEntry, LibraryInput, LibraryStats};
use crate::db::progress::{ProgressEntry, ProgressInput};
use crate::player::{Bounds, LoadRequest, MpvAvailability, PlayerState};
use crate::providers::{
    torrserv::{self, TorrentInfo},
    ProviderInfo, ProviderStatus, SearchQuery, StreamLink, Translation,
};
use crate::state::AppState;

type CmdResult<T> = Result<T, String>;

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/* ------------------------------------------------------------------ window */

#[tauri::command]
pub fn win_minimize(window: tauri::WebviewWindow) -> CmdResult<()> {
    // Hide the player dock synchronously first: without this it floats
    // over other applications until the delayed focus-loss check runs.
    crate::player::hide_overlay(window.app_handle());
    window.minimize().map_err(err)
}

#[tauri::command]
pub fn win_toggle_maximize(window: tauri::WebviewWindow) -> CmdResult<bool> {
    if window.is_maximized().map_err(err)? {
        window.unmaximize().map_err(err)?;
        Ok(false)
    } else {
        window.maximize().map_err(err)?;
        Ok(true)
    }
}

#[tauri::command]
pub fn win_close(window: tauri::WebviewWindow) -> CmdResult<()> {
    window.close().map_err(err)
}

#[tauri::command]
pub fn win_set_fullscreen(window: tauri::WebviewWindow, fullscreen: bool) -> CmdResult<()> {
    window.set_fullscreen(fullscreen).map_err(err)?;
    // Fullscreen must be truly edge-to-edge: the app's DWM rounded-corner
    // preference and window shadow both survive into fullscreen on
    // Windows 11 and draw a visible frame around the video. Drop them
    // while fullscreen and restore the rounded look on exit.
    let _ = window.set_shadow(!fullscreen);
    #[cfg(windows)]
    {
        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
        if let Ok(handle) = window.window_handle() {
            if let RawWindowHandle::Win32(win32) = handle.as_raw() {
                // 1 = DWMWCP_DONOTROUND, 2 = DWMWCP_ROUND (app default)
                let preference: i32 = if fullscreen { 1 } else { 2 };
                unsafe {
                    let _ = DwmSetWindowAttribute(
                        win32.hwnd.get() as HWND,
                        33,
                        &preference as *const i32 as *const std::ffi::c_void,
                        std::mem::size_of::<i32>() as u32,
                    );
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn win_is_maximized(window: tauri::WebviewWindow) -> CmdResult<bool> {
    window.is_maximized().map_err(err)
}

/// Hover wake-up: true when the cursor is over the visible player window
/// (main or dock), independent of the focused application.
#[tauri::command]
pub fn win_cursor_over_player(app: AppHandle) -> bool {
    crate::player::cursor_over_player(&app)
}

#[tauri::command]
pub fn app_quit(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    state.quitting.store(true, Ordering::SeqCst);
    torrserv::kill_started_server();
    state.mpv.shutdown();
    app.exit(0);
    Ok(())
}

/// Start the local TorrServer if it is not responding yet (used by the
/// "Запустить TorrServer" button in the sources panel).
#[tauri::command]
pub async fn torrserver_start(state: State<'_, AppState>) -> CmdResult<String> {
    let base = state
        .setting_or("torrserver_url", "http://127.0.0.1:8090")
        .trim()
        .trim_end_matches('/')
        .to_string();
    let hint = state.setting_or("torrserver_path", "");
    let auto_download = state
        .provider_ctx()
        .bool_setting("torrserver_auto_download", true);
    torrserv::ensure_server(
        &state.http_client(),
        &base,
        Some(&hint),
        Some(&state.paths.cache),
        auto_download,
    )
    .await
    .map_err(err)?;
    Ok("TorrServer запущен".to_string())
}

/* ---------------------------------------------------------------- settings */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    identifier: String,
    data_dir: String,
    cache_dir: String,
    mpv: MpvAvailability,
    providers: Vec<ProviderInfo>,
    platform: String,
}

#[tauri::command]
pub fn settings_all(state: State<'_, AppState>) -> HashMap<String, String> {
    state.settings_snapshot()
}

#[tauri::command]
pub async fn settings_set(state: State<'_, AppState>, key: String, value: String) -> CmdResult<()> {
    state.set_setting(&key, &value).await.map_err(err)
}

#[tauri::command]
pub async fn settings_set_many(
    state: State<'_, AppState>,
    values: HashMap<String, String>,
) -> CmdResult<()> {
    state.set_settings(values).await.map_err(err)
}

#[tauri::command]
pub fn app_info(app: AppHandle, state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        identifier: app.config().identifier.clone(),
        data_dir: state.paths.data.display().to_string(),
        cache_dir: state.paths.cache.display().to_string(),
        mpv: crate::player::probe(&app),
        providers: state.providers.infos(&state.settings_snapshot()),
        platform: std::env::consts::OS.to_string(),
    }
}

#[tauri::command]
pub async fn tmdb_test(
    state: State<'_, AppState>,
    key: Option<String>,
) -> CmdResult<String> {
    let key = key
        .filter(|key| !key.trim().is_empty())
        .unwrap_or_else(|| state.setting("tmdb_key"));
    // Empty stored key means "use the built-in project key" everywhere
    // else in the app — the test must exercise that same key, not error.
    let key = if key.trim().is_empty() {
        crate::state::DEFAULT_TMDB_KEY.to_string()
    } else {
        key
    };
    crate::api::tmdb::test_key(state.http_client(), key.trim())
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn torr_test(state: State<'_, AppState>, url: Option<String>) -> CmdResult<String> {
    let base = url
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| state.setting_or("torrserver_url", "http://127.0.0.1:8090"));
    let count = torrserv::test(&state.http_client(), base.trim().trim_end_matches('/'))
        .await
        .map_err(err)?;
    Ok(format!("TorrServer доступен • {count} торрентов"))
}

#[tauri::command]
pub fn provider_list(state: State<'_, AppState>) -> Vec<ProviderInfo> {
    state.providers.infos(&state.settings_snapshot())
}

/* -------------------------------------------------------------------- TMDB */

#[tauri::command]
pub async fn tmdb_home(state: State<'_, AppState>) -> CmdResult<crate::api::tmdb::HomeFeed> {
    state.tmdb().home().await.map_err(err)
}

#[tauri::command]
pub async fn tmdb_discover(
    state: State<'_, AppState>,
    payload: DiscoveryQuery,
) -> CmdResult<PageResult> {
    state.tmdb().discover(&payload).await.map_err(err)
}

#[tauri::command]
pub async fn tmdb_trending(
    state: State<'_, AppState>,
    window: Option<String>,
) -> CmdResult<Vec<crate::api::tmdb::MediaItem>> {
    state
        .tmdb()
        .trending(window.as_deref().unwrap_or("week"))
        .await
        .map_err(err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailsRequest {
    pub media_type: String,
    pub id: i64,
}

#[tauri::command]
pub async fn tmdb_details(
    state: State<'_, AppState>,
    payload: DetailsRequest,
) -> CmdResult<TitleDetails> {
    state
        .tmdb()
        .details(&payload.media_type, payload.id)
        .await
        .map_err(err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonRequest {
    pub tv_id: i64,
    pub season: i64,
}

#[tauri::command]
pub async fn tmdb_season(
    state: State<'_, AppState>,
    payload: SeasonRequest,
) -> CmdResult<Vec<Episode>> {
    state
        .tmdb()
        .season(payload.tv_id, payload.season)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn tmdb_genres(
    state: State<'_, AppState>,
    media_type: Option<String>,
) -> CmdResult<Vec<Value>> {
    state
        .tmdb()
        .genres(media_type.as_deref().unwrap_or("movie"))
        .await
        .map_err(err)
}

/* --------------------------------------------------------------- providers */

#[tauri::command]
pub async fn provider_search(
    state: State<'_, AppState>,
    payload: SearchQuery,
) -> CmdResult<Vec<ProviderStatus>> {
    let ctx = state.provider_ctx();
    Ok(state.providers.search_all(&ctx, &payload).await)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub provider: String,
    pub url: String,
}

#[tauri::command]
pub async fn provider_translations(
    state: State<'_, AppState>,
    payload: SourceRef,
) -> CmdResult<Vec<Translation>> {
    let provider = state
        .providers
        .get(&payload.provider)
        .ok_or_else(|| format!("Неизвестный источник: {}", payload.provider))?;
    let ctx = state.provider_ctx();
    match tokio::time::timeout(
        Duration::from_secs(20),
        provider.translations(&ctx, &payload.url),
    )
    .await
    {
        Ok(result) => result.map_err(|error| {
            crate::providers::friendly_error(&error.to_string())
        }),
        Err(_) => Err("Источник не ответил за 20 секунд".to_string()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamsRequest {
    pub provider: String,
    pub url: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
}

#[tauri::command]
pub async fn provider_streams(
    state: State<'_, AppState>,
    payload: StreamsRequest,
) -> CmdResult<Vec<StreamLink>> {
    let provider = state
        .providers
        .get(&payload.provider)
        .ok_or_else(|| format!("Неизвестный источник: {}", payload.provider))?;
    let ctx = state.provider_ctx();
    let streams = match tokio::time::timeout(
        Duration::from_secs(30),
        provider.streams(&ctx, &payload.url, payload.season, payload.episode),
    )
    .await
    {
        Ok(result) => result.map_err(|error| {
            crate::providers::friendly_error(&error.to_string())
        })?,
        Err(_) => {
            return Err("Источник не ответил за 30 секунд".to_string());
        }
    };
    let streams =
        crate::providers::filter_streams_for_episode(streams, payload.season, payload.episode);
    if streams.is_empty() {
        return Err("Источник не вернул ни одного потока".into());
    }
    Ok(streams)
}

/* -------------------------------------------------------------------- Torr */

#[tauri::command]
pub async fn torr_list(
    state: State<'_, AppState>,
    url: Option<String>,
) -> CmdResult<Vec<TorrentInfo>> {
    let base = url
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| state.setting_or("torrserver_url", "http://127.0.0.1:8090"));
    torrserv::list(&state.http_client(), base.trim().trim_end_matches('/'))
        .await
        .map_err(err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TorrentAddRequest {
    pub link: String,
    pub url: Option<String>,
}

#[tauri::command]
pub async fn torr_add(
    state: State<'_, AppState>,
    payload: TorrentAddRequest,
) -> CmdResult<Value> {
    let base = payload
        .url
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| state.setting_or("torrserver_url", "http://127.0.0.1:8090"));
    let base = base.trim().trim_end_matches('/').to_string();
    let link = payload.link.trim().to_string();
    if !link.starts_with("magnet:") && !link.starts_with("http") {
        return Err("Ожидается magnet-ссылка или HTTP-ссылка на торрент".into());
    }
    let hint = state.setting_or("torrserver_path", "");
    let auto_download = state
        .provider_ctx()
        .bool_setting("torrserver_auto_download", true);
    torrserv::ensure_server(
        &state.http_client(),
        &base,
        Some(&hint),
        Some(&state.paths.cache),
        auto_download,
    )
    .await
    .map_err(err)?;
    let value = torrserv::add(&state.http_client(), &base, &link)
        .await
        .map_err(err)?;

    let mut hash = value
        .get("hash")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            value
                .get("torrent")
                .and_then(|t| t.get("hash"))
                .and_then(Value::as_str)
                .map(str::to_string)
        });

    if hash.is_none() {
        // TorrServer does not always return a hash; poll the list once metadata starts loading.
        for _ in 0..8 {
            tokio::time::sleep(std::time::Duration::from_millis(700)).await;
            if let Ok(list) = torrserv::list(&state.http_client(), &base).await {
                let needle = link
                    .split("btih:")
                    .nth(1)
                    .and_then(|rest| rest.split('&').next())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if let Some(found) = list.into_iter().find(|torrent| {
                    !needle.is_empty() && torrent.hash.to_ascii_lowercase() == needle
                }) {
                    hash = Some(found.hash);
                    break;
                }
            }
        }
    }

    Ok(json!({ "hash": hash, "response": value }))
}

#[tauri::command]
pub async fn torr_stream(
    state: State<'_, AppState>,
    hash: String,
    file_id: Option<i64>,
) -> CmdResult<String> {
    let base = state
        .setting_or("torrserver_url", "http://127.0.0.1:8090")
        .trim()
        .trim_end_matches('/')
        .to_string();
    let base = base.trim();
    let url = match file_id {
        Some(id) => format!("{base}/stream/{hash}/{id}?play"),
        None => format!("{base}/stream/{hash}?play"),
    };
    Ok(url)
}

/* ---------------------------------------------------------------- library */

#[tauri::command]
pub async fn library_list(
    state: State<'_, AppState>,
    status: Option<String>,
    favorites: Option<bool>,
) -> CmdResult<Vec<LibraryEntry>> {
    crate::db::library::list(
        &state.db,
        status.as_deref().filter(|status| *status != "all"),
        favorites.unwrap_or(false),
    )
    .await
    .map_err(err)
}

#[tauri::command]
pub async fn library_get(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> CmdResult<Option<LibraryEntry>> {
    crate::db::library::get(&state.db, tmdb_id, &media_type)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn library_upsert(
    state: State<'_, AppState>,
    payload: LibraryInput,
) -> CmdResult<LibraryEntry> {
    crate::db::library::upsert(&state.db, &payload)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn library_remove(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> CmdResult<()> {
    crate::db::library::remove(&state.db, tmdb_id, &media_type)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn library_stats(state: State<'_, AppState>) -> CmdResult<LibraryStats> {
    crate::db::library::stats(&state.db).await.map_err(err)
}

/* --------------------------------------------------------------- progress */

#[tauri::command]
pub async fn progress_upsert(
    state: State<'_, AppState>,
    payload: ProgressInput,
) -> CmdResult<()> {
    crate::db::progress::upsert(&state.db, &payload)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn progress_continue(state: State<'_, AppState>) -> CmdResult<Vec<ProgressEntry>> {
    crate::db::progress::continue_watching(&state.db, 24)
        .await
        .map_err(err)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressKey {
    pub tmdb_id: i64,
    pub media_type: String,
    pub season: Option<i64>,
    pub episode: Option<i64>,
}

#[tauri::command]
pub async fn progress_get(
    state: State<'_, AppState>,
    payload: ProgressKey,
) -> CmdResult<Option<ProgressEntry>> {
    crate::db::progress::get(
        &state.db,
        payload.tmdb_id,
        &payload.media_type,
        payload.season.unwrap_or(0),
        payload.episode.unwrap_or(0),
    )
    .await
    .map_err(err)
}

#[tauri::command]
pub async fn progress_for_title(
    state: State<'_, AppState>,
    payload: ProgressKey,
) -> CmdResult<Vec<ProgressEntry>> {
    crate::db::progress::for_title(&state.db, payload.tmdb_id, &payload.media_type)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn progress_remove(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> CmdResult<()> {
    crate::db::progress::remove(&state.db, tmdb_id, &media_type)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn history_clear(state: State<'_, AppState>) -> CmdResult<()> {
    crate::db::progress::clear_all(&state.db).await.map_err(err)?;
    crate::db::sources::clear_all(&state.db).await.map_err(err)
}

/* ---------------------------------------------------------------- sources */

#[tauri::command]
pub async fn source_for(
    state: State<'_, AppState>,
    payload: ProgressKey,
) -> CmdResult<Option<crate::db::sources::SourceMemory>> {
    crate::db::sources::get(&state.db, payload.tmdb_id, &payload.media_type)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn source_remember(
    state: State<'_, AppState>,
    payload: crate::db::sources::SourceInput,
) -> CmdResult<()> {
    crate::db::sources::remember(&state.db, &payload)
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn source_forget(
    state: State<'_, AppState>,
    tmdb_id: i64,
    media_type: String,
) -> CmdResult<()> {
    crate::db::sources::remove(&state.db, tmdb_id, &media_type)
        .await
        .map_err(err)
}

/* ----------------------------------------------------------------- player */

#[tauri::command]
pub fn player_probe(app: AppHandle) -> MpvAvailability {
    crate::player::probe(&app)
}

#[tauri::command]
pub async fn player_init(
    app: AppHandle,
    state: State<'_, AppState>,
    bounds: Bounds,
) -> CmdResult<MpvAvailability> {
    state
        .mpv
        .init(&app, &bounds, &state.settings_snapshot())
        .map_err(err)
}

#[tauri::command]
pub fn player_destroy(app: AppHandle, state: State<'_, AppState>) {
    state.mpv.destroy(&app);
}

#[tauri::command]
pub fn player_load(state: State<'_, AppState>, payload: LoadRequest) -> CmdResult<()> {
    state.mpv.load(&payload).map_err(err)
}

#[tauri::command]
pub fn player_pause(state: State<'_, AppState>, paused: bool) -> CmdResult<()> {
    state
        .mpv
        .set_property_str("pause", if paused { "yes" } else { "no" })
        .map_err(err)
}

#[tauri::command]
pub fn player_toggle_pause(state: State<'_, AppState>) -> CmdResult<bool> {
    let current = state.mpv.current_state().map_err(err)?;
    let next = !current.paused;
    state
        .mpv
        .set_property_str("pause", if next { "yes" } else { "no" })
        .map_err(err)?;
    Ok(next)
}

#[tauri::command]
pub fn player_seek(state: State<'_, AppState>, seconds: f64) -> CmdResult<()> {
    state
        .mpv
        .command(&[
            "seek".to_string(),
            format!("{:.3}", seconds.max(0.0)),
            "absolute+exact".to_string(),
        ])
        .map_err(err)
}

#[tauri::command]
pub fn player_volume(state: State<'_, AppState>, volume: f64) -> CmdResult<()> {
    state
        .mpv
        .set_property_str("volume", &format!("{:.1}", volume.clamp(0.0, 130.0)))
        .map_err(err)
}

#[tauri::command]
pub fn player_mute(state: State<'_, AppState>, muted: bool) -> CmdResult<()> {
    state
        .mpv
        .set_property_str("mute", if muted { "yes" } else { "no" })
        .map_err(err)
}

#[tauri::command]
pub fn player_speed(state: State<'_, AppState>, speed: f64) -> CmdResult<()> {
    state
        .mpv
        .set_property_str("speed", &format!("{:.2}", speed.clamp(0.25, 4.0)))
        .map_err(err)
}

#[tauri::command]
pub fn player_track(state: State<'_, AppState>, kind: String, id: i64) -> CmdResult<()> {
    if kind != "audio" && kind != "sub" {
        return Err("kind должен быть audio или sub".into());
    }
    let value = if id <= 0 { "no".to_string() } else { id.to_string() };
    state
        .mpv
        .command(&["set".to_string(), kind, value])
        .map_err(err)
}

#[tauri::command]
pub fn player_set_bounds(
    app: AppHandle,
    state: State<'_, AppState>,
    bounds: Bounds,
) -> CmdResult<()> {
    state.mpv.set_bounds(&app, bounds).map_err(err)
}

#[tauri::command]
pub fn player_state(state: State<'_, AppState>) -> CmdResult<PlayerState> {
    state.mpv.current_state().map_err(err)
}

#[tauri::command]
pub fn player_stop(state: State<'_, AppState>) -> CmdResult<()> {
    state
        .mpv
        .command(&["stop".to_string()])
        .map_err(err)
}

/* ---------------------------------------------------------- smart player extras */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipInterval {
    pub kind: String,
    pub start: f64,
    pub end: f64,
    /// Reference episode length from the AniSkip submission these
    /// timings belong to (seconds). The frontend scales start/end by
    /// streamDuration/referenceLength and discards groups from a
    /// different cut whose length is too far off ours.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode_length: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipRequest {
    pub title: String,
    pub original_title: Option<String>,
    pub episode: u32,
    #[serde(default)]
    pub season: Option<u32>,
    pub duration: Option<f64>,
}

fn roman(n: u32) -> &'static str {
    match n {
        2 => "II",
        3 => "III",
        4 => "IV",
        5 => "V",
        6 => "VI",
        7 => "VII",
        8 => "VIII",
        9 => "IX",
        10 => "X",
        _ => "",
    }
}

async fn anilist_mal_id(client: &reqwest::Client, title: &str) -> Option<i64> {
    let response = client
        .post("https://graphql.anilist.co")
        .json(&json!({
            "query": "query($s:String){Media(search:$s,type:ANIME){idMal}}",
            "variables": { "s": title }
        }))
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    let value: Value = response.json().await.ok()?;
    value.pointer("/data/Media/idMal").and_then(Value::as_i64)
}

/// AniSkip opening/ending intervals for an anime episode (best-effort):
/// resolve the title to a MyAnimeList id via AniList, then query AniSkip.
/// Any failure yields an empty list — the skip button simply never appears.
#[tauri::command]
pub async fn skip_times(state: State<'_, AppState>, payload: SkipRequest) -> CmdResult<Vec<SkipInterval>> {
    let client = state.http_client();
    // Original (romaji/English) titles match AniList far more reliably
    // than localized dub titles — try them first. For later seasons
    // their AniList/MAL entries are usually separate titles ("… Season
    // 2", "… II") with per-season episode numbering, so search those
    // variants before falling back to the base title.
    let season = payload.season.unwrap_or(1);
    let mut bases: Vec<String> = Vec::new();
    for candidate in [
        payload.original_title.as_deref().unwrap_or("").trim(),
        payload.title.trim(),
    ] {
        if !candidate.is_empty() && !bases.iter().any(|b| b == candidate) {
            bases.push(candidate.to_string());
        }
    }
    let mut variants: Vec<String> = Vec::new();
    if season > 1 {
        for base in &bases {
            variants.push(format!("{base} Season {season}"));
            let r = roman(season);
            if !r.is_empty() {
                variants.push(format!("{base} {r}"));
            }
            variants.push(format!("{base} {season}"));
        }
    }
    variants.extend(bases);
    let mut mal_id = None;
    for variant in &variants {
        mal_id = anilist_mal_id(&client, variant).await;
        if mal_id.is_some() {
            break;
        }
    }
    let Some(mal_id) = mal_id else {
        return Ok(Vec::new());
    };
    // Duration-verified probing: AniSkip only returns submissions
    // whose episodeLength matches the requested length, and provider
    // cuts differ (fan logos, different rips), so query OUR stream
    // duration first, then common anime episode lengths. Each result
    // carries its own reference episodeLength for frontend scaling.
    let ours = payload.duration.unwrap_or(0.0).ceil() as i64;
    let mut lengths: Vec<i64> = Vec::new();
    // AniSkip matches submissions within a narrow window around the
    // requested length (observed: 1400 hit a 1388s submission, 1420
    // missed it), and episodeLength=0 returns the best submission
    // regardless — probe ours ±15s, common lengths, then 0 last. The
    // frontend re-verifies/scales by refDuration and discards cuts
    // from a different version, so a loose candidate is safe.
    let mut probes: Vec<i64> = vec![ours];
    if ours > 20 {
        probes.push(ours - 15);
        probes.push(ours + 15);
    }
    probes.extend([1420, 1320, 1440, 1500, 1200, 0]);
    for len in probes {
        if len >= 0 && !lengths.contains(&len) {
            lengths.push(len);
        }
    }
    for length in lengths {
        let url = format!(
            "https://api.aniskip.com/v2/skip-times/{mal_id}/{}?types%5B%5D=op&types%5B%5D=ed&types%5B%5D=recap&episodeLength={length}",
            payload.episode
        );
        let Ok(value) = crate::providers::util::fetch_json(&client, &url, None).await else {
            continue;
        };
        let mut intervals = Vec::new();
        if let Some(results) = value.get("results").and_then(Value::as_array) {
            for item in results {
                let kind = item
                    .get("skipType")
                    .and_then(Value::as_str)
                    .unwrap_or("op")
                    .to_string();
                let get_f64 = |key: &str| {
                    item.pointer(&format!("/interval/{key}"))
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0)
                };
                let start = get_f64("startTime");
                let end = get_f64("endTime");
                let episode_length = item
                    .get("episodeLength")
                    .and_then(Value::as_f64)
                    .filter(|v| *v > 0.0);
                if end > start {
                    intervals.push(SkipInterval {
                        kind,
                        start,
                        end,
                        episode_length,
                    });
                }
            }
        }
        if !intervals.is_empty() {
            return Ok(intervals);
        }
    }
    Ok(Vec::new())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntroDbRequest {
    pub imdb_id: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    #[serde(default)]
    pub is_movie: bool,
}

/// IntroDB (community segment database, SponsorBlock-style): intro /
/// recap / outro timestamps by IMDb id. Free reads, no key. Any failure
/// yields an empty list — other resolver sources still apply.
#[tauri::command]
pub async fn skip_introdb(state: State<'_, AppState>, payload: IntroDbRequest) -> CmdResult<Vec<SkipInterval>> {
    let imdb = payload.imdb_id.trim();
    if imdb.is_empty() {
        return Ok(Vec::new());
    }
    let mut url = format!("https://api.introdb.app/segments?imdb_id={imdb}");
    if payload.is_movie {
        url.push_str("&is_movie=true");
    } else if let (Some(season), Some(episode)) = (payload.season, payload.episode) {
        url.push_str(&format!("&season={season}&episode={episode}"));
    } else {
        return Ok(Vec::new());
    }
    let client = state.http_client();
    let Ok(value) = crate::providers::util::fetch_json(&client, &url, None).await else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for (field, kind) in [("intro", "op"), ("recap", "recap"), ("outro", "ed")] {
        let Some(seg) = value.get(field) else { continue };
        if seg.is_null() {
            continue;
        }
        let start = seg.get("start_sec").and_then(Value::as_f64).unwrap_or(-1.0);
        let end = seg.get("end_sec").and_then(Value::as_f64).unwrap_or(-1.0);
        if end > start && start >= 0.0 {
            out.push(SkipInterval {
                kind: kind.to_string(),
                start,
                end,
                episode_length: None,
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn player_upscale(app: AppHandle, state: State<'_, AppState>, mode: String) -> CmdResult<String> {
    let mpv = &state.mpv;
    let set = |key: &str, value: &str| mpv.set_property_str(key, value);
    match mode.as_str() {
        "off" => {
            let _ = set("scale", "bicubic");
            let _ = set("cscale", "bicubic");
            let _ = set("dscale", "bicubic");
            let _ = set("tscale", "bicubic");
            let _ = set("deband", "no");
            let _ = set("interpolation", "no");
            let _ = set("video-sync", "audio");
            let _ = set("vf", "");
            let _ = set("glsl-shaders", "");
            Ok("Масштаб по умолчанию".to_string())
        }
        "enhanced" | "fsr" => {
            let (scale, unsharp, label) = if mode == "fsr" {
                (
                    "ewa_lanczos",
                    "unsharp=luma_msize_x=7:luma_msize_y=7:luma_amount=0.9:chroma_msize_x=5:chroma_msize_y=5:chroma_amount=0.7",
                    "FSR-стиль: ewa_lanczos + unsharp + интерполяция + deband",
                )
            } else {
                (
                    "ewa_lanczossharp",
                    "unsharp=luma_msize_x=7:luma_msize_y=7:luma_amount=1.4:chroma_msize_x=5:chroma_msize_y=5:chroma_amount=1.0",
                    "Улучшение: ewa_lanczossharp + unsharp + интерполяция + deband",
                )
            };
            set("scale", scale).map_err(err)?;
            let _ = set("cscale", scale);
            let _ = set("tscale", scale);
            let _ = set("scale-antiring", "0.7");
            let _ = set("cscale-antiring", "0.7");
            let _ = set("dscale", "mitchell");
            let _ = set("deband", "yes");
            let _ = set("deband-iterations", "4");
            let _ = set("deband-threshold", "4");
            let _ = set("interpolation", "yes");
            let _ = set("video-sync", "display-resample");
            let _ = set("vf", unsharp);
            let _ = set("glsl-shaders", "");
            Ok(label.to_string())
        }
        "anime4k" => {
            let mut dirs = Vec::new();
            if let Ok(resource) = app.path().resource_dir() {
                dirs.push(resource.join("anime4k"));
            }
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    dirs.push(dir.join("anime4k"));
                    dirs.push(dir.join("resources").join("anime4k"));
                }
            }
            if let Ok(cwd) = std::env::current_dir() {
                dirs.push(cwd.join("src-tauri").join("resources").join("anime4k"));
            }
            let mut shaders: Vec<String> = Vec::new();
            for dir in dirs {
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    for entry in entries.flatten().map(|e| e.path()) {
                        if entry.extension().and_then(|ext| ext.to_str()) == Some("glsl") {
                            shaders.push(entry.display().to_string());
                        }
                    }
                }
                if !shaders.is_empty() {
                    break;
                }
            }
            shaders.sort();
            if shaders.is_empty() {
                let _ = set("scale", "ewa_lanczossharp");
                let _ = set("cscale", "ewa_lanczossharp");
                let _ = set("tscale", "ewa_lanczossharp");
                let _ = set("dscale", "mitchell");
                let _ = set("deband", "yes");
                let _ = set("deband-iterations", "4");
                let _ = set("deband-threshold", "4");
                let _ = set("interpolation", "yes");
                let _ = set("video-sync", "display-resample");
                let _ = set("scale-antiring", "0.7");
                let _ = set("cscale-antiring", "0.7");
                let _ = set(
                    "vf",
                    "unsharp=luma_msize_x=7:luma_msize_y=7:luma_amount=2.2:chroma_msize_x=5:chroma_msize_y=5:chroma_amount=1.4",
                );
                return Ok(
                    "Anime4K: усиленный пресет (ewa_lanczossharp + unsharp + deband)"
                        .to_string(),
                );
            }
            let _ = set("tscale", "ewa_lanczossharp");
            let _ = set("interpolation", "yes");
            let _ = set("video-sync", "display-resample");
            let _ = set("vf", "");
            set("glsl-shaders", &shaders.join(";")).map_err(err)?;
            Ok(format!("Anime4K: загружено шейдеров — {}", shaders.len()))
        }
        _ => Err("Неизвестный режим масштабирования".into()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubStyleRequest {
    pub size: f64,
    pub color: String,
    pub backface: String,
    pub delay: f64,
}

#[tauri::command]
pub fn player_sub_style(
    state: State<'_, AppState>,
    payload: SubStyleRequest,
) -> CmdResult<()> {
    state
        .mpv
        .set_sub_style(payload.size, &payload.color, &payload.backface, payload.delay)
        .map_err(err)
}

/// Load external subtitles (local .srt/.vtt file or URL) into mpv via
/// the sub-add command — for streams that carry no subtitle tracks.
#[tauri::command]
pub fn player_sub_load(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Пустой путь к субтитрам".into());
    }
    state
        .mpv
        .command(&[
            "sub-add".to_string(),
            trimmed.to_string(),
            "auto".to_string(),
        ])
        .map_err(err)
}

#[tauri::command]
pub fn player_night(state: State<'_, AppState>, enabled: bool) -> CmdResult<()> {
    let value = if enabled {
        // Night listening: reference-level loudness (-23 LUFS) with a
        // compressed range, so quiet dialogue comes forward without the
        // overall level jumping up like a plain volume boost.
        "lavfi=[loudnorm=I=-23:TP=-2:LRA=7]"
    } else {
        ""
    };
    state.mpv.set_property_str("af", value).map_err(err)
}

/* ----------------------------------------------------------------- updates ---------------------------------------------- */

/// Download a release asset (app exe or installer) into the cache dir
/// and return its path, ready for update_apply / manual launch.
#[tauri::command]
pub async fn update_download(state: State<'_, AppState>, url: String) -> CmdResult<String> {
    let client = reqwest::Client::builder()
        .user_agent("XANAXCinema-Updater")
        .build()
        .map_err(err)?;
    let response = client.get(&url).send().await.map_err(err)?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let bytes = response.bytes().await.map_err(err)?;
    if bytes.len() < 1024 * 1024 {
        return Err("Скачанный файл слишком маленький — это не приложение".into());
    }
    let dir = state.paths.cache.join("update");
    tokio::fs::create_dir_all(&dir).await.map_err(err)?;
    let name = if url.to_lowercase().contains("setup") {
        "XANAX Cinema Setup.exe"
    } else {
        "XANAX Cinema.new.exe"
    };
    let path = dir.join(name);
    tokio::fs::write(&path, &bytes).await.map_err(err)?;
    Ok(path.to_string_lossy().to_string())
}

/// Replace the running exe with the downloaded one after this process
/// exits (detached PowerShell waiter), then relaunch. Discord-style
/// seamless update: download → quit → swap → relaunch.
#[tauri::command]
pub fn update_apply(pending: String) -> CmdResult<()> {
    let exe = std::env::current_exe().map_err(err)?;
    let pid = std::process::id();
    // Bounded wait: if the expected quit never happens (user cancelled,
    // process wedged), the waiter must give up instead of polling — and
    // potentially swapping/relaunching — forever.
    let script = r#"
$pidToWait = [int]$env:XANAX_PID
$deadline = (Get-Date).AddMinutes(5)
while ((Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 250 }
if (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) { exit 0 }
Copy-Item -LiteralPath $env:XANAX_PENDING -Destination $env:XANAX_EXE -Force
Start-Process -FilePath $env:XANAX_EXE
"#;
    std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
        .env("XANAX_PID", pid.to_string())
        .env("XANAX_PENDING", &pending)
        .env("XANAX_EXE", exe.to_string_lossy().to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(err)?;
    Ok(())
}

/// Launch a downloaded installer asset (fallback when no plain app exe
/// is published with the release).
#[tauri::command]
pub fn update_run_installer(path: String) -> CmdResult<()> {
    std::process::Command::new(&path)
        .spawn()
        .map_err(err)?;
    Ok(())
}

/* ----------------------------------------------------------------- health ---------------------------------------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthItem {
    pub name: String,
    pub url: String,
    pub status: Option<u16>,
    pub ok: bool,
    pub ms: u128,
    pub detail: String,
}

async fn probe_http(
    client: reqwest::Client,
    name: &str,
    url: &str,
    bearer: Option<&str>,
    post_body: Option<Value>,
) -> HealthItem {
    let started = Instant::now();
    let mut request = if let Some(body) = &post_body {
        client.post(url).json(body)
    } else {
        client.get(url)
    };
    if let Some(token) = bearer {
        request = request.bearer_auth(token);
    }
    let outcome = tokio::time::timeout(Duration::from_secs(7), request.send()).await;
    let ms = started.elapsed().as_millis();
    match outcome {
        Ok(Ok(response)) => {
            let status = response.status().as_u16();
            let detail = match status {
                200..=299 => "OK".to_string(),
                401 | 403 => "Отвечает, нужен ключ/доступ".to_string(),
                _ => format!("HTTP {status}"),
            };
            HealthItem {
                name: name.to_string(),
                url: url.to_string(),
                status: Some(status),
                ok: status < 400,
                ms,
                detail,
            }
        }
        Ok(Err(error)) => HealthItem {
            name: name.to_string(),
            url: url.to_string(),
            status: None,
            ok: false,
            ms,
            detail: format!("Недоступен: {error}"),
        },
        Err(_) => HealthItem {
            name: name.to_string(),
            url: url.to_string(),
            status: None,
            ok: false,
            ms,
            detail: "Таймаут 7 секунд".to_string(),
        },
    }
}

/// Pre-flight availability check from this machine: keyless metadata APIs
/// plus the already-integrated providers. No third-party bypassing —
/// Cloudflare 403 is reported as-is.
#[tauri::command]
pub async fn health_check(state: State<'_, AppState>) -> CmdResult<Vec<HealthItem>> {
    let client = state.http_client();
    let tmdb_key = {
        let stored = state.setting("tmdb_key");
        if stored.trim().is_empty() {
            crate::state::DEFAULT_TMDB_KEY.to_string()
        } else {
            stored
        }
    };
    let (tmdb_url, tmdb_bearer) = if tmdb_key.starts_with("eyJ") {
        ("https://api.themoviedb.org/3/configuration".to_string(), Some(tmdb_key.clone()))
    } else if tmdb_key.is_empty() {
        ("https://api.themoviedb.org/3/configuration".to_string(), None)
    } else {
        (format!("https://api.themoviedb.org/3/configuration?api_key={tmdb_key}"), None)
    };

    type HealthFuture<'a> =
        std::pin::Pin<Box<dyn std::future::Future<Output = HealthItem> + Send + 'a>>;
    let mut tasks: Vec<HealthFuture<'_>> = vec![
        Box::pin(probe_http(client.clone(), "TMDB API", &tmdb_url, tmdb_bearer.as_deref(), None)),
        Box::pin(probe_http(client.clone(), "TVmaze API", "https://api.tvmaze.com/search/shows?q=test", None, None)),
        Box::pin(probe_http(
            client.clone(),
            "AniList GraphQL",
            "https://graphql.anilist.co",
            None,
            Some(json!({"query": "query{Media(search:\"Naruto\",type:ANIME){idMal}}"})),
        )),
        Box::pin(probe_http(
            client.clone(),
            "AniSkip API",
            "https://api.aniskip.com/v2/skip-times/1/1?types%5B%5D=op&types%5B%5D=ed&episodeLength=0",
            None,
            None,
        )),
        Box::pin(probe_http(client.clone(), "Shikimori API", "https://shikimori.one/api/animes?limit=1", None, None)),
        Box::pin(probe_http(client.clone(), "Eneyida", "https://eneyida.tv/", None, None)),
        Box::pin(probe_http(client.clone(), "UAKino", "https://uakino.best/", None, None)),
        Box::pin(probe_http(client.clone(), "VidSrc embed", "https://vidsrc.to/embed/movie/969681", None, None)),
        Box::pin(probe_http(client.clone(), "Kodik API", "https://kodik-api.com/search", None, None)),
    ];

    let torr_started = Instant::now();
    let torr_base = state
        .setting_or("torrserver_url", "http://127.0.0.1:8090")
        .trim()
        .trim_end_matches('/')
        .to_string();
    let torr_client = client.clone();
    let torr_url = format!("{torr_base}/torrents");
    tasks.push(Box::pin(async move {
        let started = torr_started;
        match tokio::time::timeout(Duration::from_secs(4), torrserv::list(&torr_client, &torr_base)).await {
            Ok(Ok(list)) => HealthItem {
                name: "TorrServer (локальный)".to_string(),
                url: torr_url,
                status: Some(200),
                ok: true,
                ms: started.elapsed().as_millis(),
                detail: format!("Доступен, торрентов: {}", list.len()),
            },
            Ok(Err(error)) => HealthItem {
                name: "TorrServer (локальный)".to_string(),
                url: torr_url,
                status: None,
                ok: false,
                ms: started.elapsed().as_millis(),
                detail: format!("Не запущен или недоступен: {error}"),
            },
            Err(_) => HealthItem {
                name: "TorrServer (локальный)".to_string(),
                url: torr_url,
                status: None,
                ok: false,
                ms: started.elapsed().as_millis(),
                detail: "Таймаут 4 секунды".to_string(),
            },
        }
    }));

    Ok(join_all(tasks).await)
}

/* ------------------------------------------------------------------ cache */

fn dir_size(path: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(dir) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                stack.push(entry.path());
            } else {
                total += meta.len();
            }
        }
    }
    total
}

#[tauri::command]
pub fn cache_size(state: State<'_, AppState>) -> u64 {
    dir_size(&state.paths.cache)
}

#[tauri::command]
pub fn cache_clear(state: State<'_, AppState>) -> CmdResult<u64> {
    let mut removed = 0;
    let Ok(entries) = std::fs::read_dir(&state.paths.cache) else {
        return Ok(0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            if std::fs::remove_dir_all(&path).is_ok() {
                removed += 1;
            }
        } else if std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}
