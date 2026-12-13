use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::RwLock;

use anyhow::{Context, Result};
use reqwest::Client;
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager};

use crate::api::http;
use crate::db;
use crate::player::MpvState;
use crate::providers::ProviderRegistry;

/// Read-only TMDB key provided by the user. v3 keys also work; paste a v4
/// Read Access Token in Settings and it will be sent as a Bearer token.
pub const DEFAULT_TMDB_KEY: &str = "ce776ed6c02d17d72114c82bb242c0f2";

pub struct Paths {
    pub data: PathBuf,
    pub cache: PathBuf,
}

pub struct AppState {
    pub db: SqlitePool,
    pub settings: RwLock<HashMap<String, String>>,
    pub http: RwLock<Client>,
    pub providers: ProviderRegistry,
    pub mpv: MpvState,
    pub paths: Paths,
    pub quitting: AtomicBool,
}

fn default_http() -> Client {
    Client::builder()
        .user_agent(http::USER_AGENT)
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("fallback HTTP client")
}

impl AppState {
    pub async fn new(app: &AppHandle) -> Result<Self> {
        let data = app
            .path()
            .app_data_dir()
            .context("Не удалось получить папку данных приложения")?;
        let cache = data.join("cache");
        tokio::fs::create_dir_all(&data).await?;
        tokio::fs::create_dir_all(&cache).await?;

        let db_path = data.join("xanax-cinema.db");
        let pool = db::init(&db_path).await?;
        db::settings::ensure_defaults(&pool).await?;
        let settings = db::settings::all(&pool).await?;

        let client = match http::build(&settings) {
            Ok(client) => client,
            Err(error) => {
                log::warn!("HTTP client fallback: {error:#}");
                default_http()
            }
        };

        Ok(Self {
            db: pool,
            settings: RwLock::new(settings),
            http: RwLock::new(client),
            providers: ProviderRegistry::new(),
            mpv: MpvState::new(),
            paths: Paths { data, cache },
            quitting: AtomicBool::new(false),
        })
    }

    pub fn setting(&self, key: &str) -> String {
        self.settings
            .read()
            .ok()
            .and_then(|map| map.get(key).cloned())
            .unwrap_or_default()
    }

    pub fn setting_or(&self, key: &str, fallback: &str) -> String {
        let value = self.setting(key);
        if value.is_empty() {
            fallback.to_string()
        } else {
            value
        }
    }

    pub fn bool_setting(&self, key: &str, fallback: bool) -> bool {
        self.settings
            .read()
            .ok()
            .and_then(|map| map.get(key).cloned())
            .map(|value| value != "false" && value != "0")
            .unwrap_or(fallback)
    }

    pub fn settings_snapshot(&self) -> HashMap<String, String> {
        self.settings
            .read()
            .map(|map| map.clone())
            .unwrap_or_default()
    }

    pub fn http_client(&self) -> Client {
        self.http
            .read()
            .map(|client| client.clone())
            .unwrap_or_else(|_| default_http())
    }

    pub async fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        db::settings::set(&self.db, key, value).await?;
        if let Ok(mut map) = self.settings.write() {
            map.insert(key.to_string(), value.to_string());
        }
        if matches!(
            key,
            "proxy_url" | "doh_enabled" | "tmdb_key" | "metadata_language"
        ) {
            self.reload_http();
        }
        Ok(())
    }

    pub async fn set_settings(&self, updates: HashMap<String, String>) -> Result<()> {
        let mut network_changed = false;
        for (key, value) in &updates {
            db::settings::set(&self.db, key, value).await?;
            if matches!(
                key.as_str(),
                "proxy_url" | "doh_enabled" | "tmdb_key" | "metadata_language"
            ) {
                network_changed = true;
            }
        }
        if let Ok(mut map) = self.settings.write() {
            for (key, value) in updates {
                map.insert(key, value);
            }
        }
        if network_changed {
            self.reload_http();
        }
        Ok(())
    }

    pub fn reload_http(&self) {
        let settings = self.settings_snapshot();
        match http::build(&settings) {
            Ok(client) => {
                if let Ok(mut guard) = self.http.write() {
                    *guard = client;
                }
            }
            Err(error) => log::warn!("Не удалось пересоздать HTTP-клиент: {error:#}"),
        }
    }

    pub fn tmdb(&self) -> crate::api::tmdb::TmdbClient {
        crate::api::tmdb::TmdbClient::new(self.http_client(), &self.settings_snapshot())
    }

    pub fn provider_ctx(&self) -> crate::providers::ProviderCtx {
        crate::providers::ProviderCtx {
            http: self.http_client(),
            settings: self.settings_snapshot(),
            cache_dir: self.paths.cache.clone(),
        }
    }
}

pub fn setting_of(settings: &HashMap<String, String>, key: &str) -> String {
    settings.get(key).cloned().unwrap_or_default()
}

pub fn default_settings() -> Vec<(&'static str, &'static str)> {
    vec![
        ("tmdb_key", DEFAULT_TMDB_KEY),
        ("metadata_language", "uk-UA"),
        ("audio_language", "auto"),
        ("torrserver_url", "http://127.0.0.1:8090"),
        ("torrserver_auto_download", "true"),
        ("kodik_token", ""),
        ("alloha_token", ""),
        ("collaps_token", ""),
        ("jacred_url", ""),
        ("jacred_apikey", ""),
        ("proxy_url", ""),
        ("doh_enabled", "true"),
        ("default_quality", "1080p"),
        ("autoplay_next", "true"),
        ("close_to_tray", "true"),
        ("prefer_native", "true"),
        ("hwdec", "auto-safe"),
        ("mpv_vo", "gpu-next"),
        ("mpv_extra_args", ""),
        ("player_volume", "100"),
        ("provider_uakino", "true"),
        ("provider_eneyida", "true"),
        ("provider_kodik", "true"),
        ("provider_vidsrc", "false"),
        ("provider_torrserver", "true"),
        ("provider_torrentsearch", "true"),
        ("torrent_stream_url", "http://127.0.0.1:8091"),
        ("reduce_motion", "false"),
        ("first_run", "true"),
    ]
}
