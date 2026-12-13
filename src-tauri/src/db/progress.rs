use anyhow::Result;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEntry {
    pub tmdb_id: i64,
    pub media_type: String,
    pub season: i64,
    pub episode: i64,
    pub position: f64,
    pub duration: f64,
    pub title: String,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub episode_title: Option<String>,
    pub voice: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressInput {
    pub tmdb_id: i64,
    pub media_type: String,
    #[serde(default)]
    pub season: i64,
    #[serde(default)]
    pub episode: i64,
    pub position: f64,
    pub duration: f64,
    pub title: String,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub episode_title: Option<String>,
    #[serde(default)]
    pub voice: Option<String>,
}

pub async fn upsert(pool: &SqlitePool, input: &ProgressInput) -> Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO progress
            (tmdb_id, media_type, season, episode, position, duration, title, poster, backdrop, episode_title, voice, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tmdb_id, media_type, season, episode) DO UPDATE SET
            position = excluded.position,
            duration = excluded.duration,
            title = excluded.title,
            poster = excluded.poster,
            backdrop = excluded.backdrop,
            episode_title = excluded.episode_title,
            voice = COALESCE(excluded.voice, progress.voice),
            updated_at = excluded.updated_at",
    )
    .bind(input.tmdb_id)
    .bind(&input.media_type)
    .bind(input.season)
    .bind(input.episode)
    .bind(input.position)
    .bind(input.duration)
    .bind(&input.title)
    .bind(&input.poster)
    .bind(&input.backdrop)
    .bind(&input.episode_title)
    .bind(&input.voice)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get(
    pool: &SqlitePool,
    tmdb_id: i64,
    media_type: &str,
    season: i64,
    episode: i64,
) -> Result<Option<ProgressEntry>> {
    let row = sqlx::query_as::<_, ProgressEntry>(
        "SELECT * FROM progress
         WHERE tmdb_id = ? AND media_type = ? AND season = ? AND episode = ?",
    )
    .bind(tmdb_id)
    .bind(media_type)
    .bind(season)
    .bind(episode)
    .fetch_optional(pool)
    .await?;
    Ok(row)
}

/// Latest unfinished entry per title, used by the "Continue watching" row.
pub async fn continue_watching(pool: &SqlitePool, limit: i64) -> Result<Vec<ProgressEntry>> {
    let rows = sqlx::query_as::<_, ProgressEntry>(
        "SELECT * FROM progress p
         WHERE p.updated_at = (
             SELECT MAX(q.updated_at) FROM progress q
             WHERE q.tmdb_id = p.tmdb_id AND q.media_type = p.media_type
         )
         AND (p.duration <= 0 OR p.position / p.duration < 0.97)
         ORDER BY p.updated_at DESC
         LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn for_title(
    pool: &SqlitePool,
    tmdb_id: i64,
    media_type: &str,
) -> Result<Vec<ProgressEntry>> {
    let rows = sqlx::query_as::<_, ProgressEntry>(
        "SELECT * FROM progress WHERE tmdb_id = ? AND media_type = ? ORDER BY season, episode",
    )
    .bind(tmdb_id)
    .bind(media_type)
    .fetch_all(pool)
    .await?;
    Ok(rows)
}

pub async fn remove(pool: &SqlitePool, tmdb_id: i64, media_type: &str) -> Result<()> {
    sqlx::query("DELETE FROM progress WHERE tmdb_id = ? AND media_type = ?")
        .bind(tmdb_id)
        .bind(media_type)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn clear_all(pool: &SqlitePool) -> Result<()> {
    sqlx::query("DELETE FROM progress").execute(pool).await?;
    Ok(())
}
