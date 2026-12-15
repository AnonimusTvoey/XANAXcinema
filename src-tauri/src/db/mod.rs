use std::path::Path;
use std::time::Duration;

use anyhow::Result;
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous,
};
use sqlx::SqlitePool;

pub mod library;
pub mod progress;
pub mod settings;
pub mod sources;

const SCHEMA: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
    );",
    "CREATE TABLE IF NOT EXISTS library (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        tmdb_id     INTEGER NOT NULL,
        media_type  TEXT NOT NULL,
        title       TEXT NOT NULL,
        poster      TEXT,
        backdrop    TEXT,
        year        TEXT,
        rating      REAL,
        status      TEXT NOT NULL DEFAULT 'planned',
        favorite    INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        UNIQUE(tmdb_id, media_type)
    );",
    "CREATE INDEX IF NOT EXISTS idx_library_status ON library(status);",
    "CREATE INDEX IF NOT EXISTS idx_library_updated ON library(updated_at DESC);",
    "CREATE TABLE IF NOT EXISTS progress (
        tmdb_id       INTEGER NOT NULL,
        media_type    TEXT NOT NULL,
        season        INTEGER NOT NULL DEFAULT 0,
        episode       INTEGER NOT NULL DEFAULT 0,
        position      REAL NOT NULL DEFAULT 0,
        duration      REAL NOT NULL DEFAULT 0,
        title         TEXT NOT NULL,
        poster        TEXT,
        backdrop      TEXT,
        episode_title TEXT,
        updated_at    TEXT NOT NULL,
        PRIMARY KEY (tmdb_id, media_type, season, episode)
    );",
    "CREATE INDEX IF NOT EXISTS idx_progress_updated ON progress(updated_at DESC);",
    "CREATE TABLE IF NOT EXISTS sources (
        tmdb_id          INTEGER NOT NULL,
        media_type       TEXT NOT NULL,
        provider         TEXT NOT NULL,
        match_url        TEXT NOT NULL,
        translation_url  TEXT,
        translation_name TEXT,
        translation_kind TEXT,
        quality          TEXT,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (tmdb_id, media_type)
    );",
];

pub async fn init(path: &Path) -> Result<SqlitePool> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(6)
        .min_connections(1)
        .connect_with(options)
        .await?;

    for statement in SCHEMA {
        sqlx::query(statement).execute(&pool).await?;
    }
    // Migration: remember which dub the user watched so resume can
    // re-select the same voice instead of the quality-preferred one.
    let _ = sqlx::query("ALTER TABLE progress ADD COLUMN voice TEXT")
        .execute(&pool)
        .await;
    Ok(pool)
}
