use anyhow::Result;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

/// The last stream provider/translation a title was played from. Remembering
/// it lets episode→episode and resume transitions skip the slow provider
/// search and go straight to the known Good match.
#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SourceMemory {
    pub tmdb_id: i64,
    pub media_type: String,
    pub provider: String,
    pub match_url: String,
    pub translation_url: Option<String>,
    pub translation_name: Option<String>,
    pub translation_kind: Option<String>,
    pub quality: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInput {
    pub tmdb_id: i64,
    pub media_type: String,
    pub provider: String,
    pub match_url: String,
    #[serde(default)]
    pub translation_url: Option<String>,
    #[serde(default)]
    pub translation_name: Option<String>,
    #[serde(default)]
    pub translation_kind: Option<String>,
    #[serde(default)]
    pub quality: Option<String>,
}

pub async fn remember(pool: &SqlitePool, input: &SourceInput) -> Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO sources
            (tmdb_id, media_type, provider, match_url, translation_url, translation_name, translation_kind, quality, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
            provider = excluded.provider,
            match_url = excluded.match_url,
            translation_url = COALESCE(excluded.translation_url, sources.translation_url),
            translation_name = COALESCE(excluded.translation_name, sources.translation_name),
            translation_kind = COALESCE(excluded.translation_kind, sources.translation_kind),
            quality = COALESCE(excluded.quality, sources.quality),
            updated_at = excluded.updated_at",
    )
    .bind(input.tmdb_id)
    .bind(&input.media_type)
    .bind(&input.provider)
    .bind(&input.match_url)
    .bind(&input.translation_url)
    .bind(&input.translation_name)
    .bind(&input.translation_kind)
    .bind(&input.quality)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get(
    pool: &SqlitePool,
    tmdb_id: i64,
    media_type: &str,
) -> Result<Option<SourceMemory>> {
    let row = sqlx::query_as::<_, SourceMemory>(
        "SELECT * FROM sources WHERE tmdb_id = ? AND media_type = ?",
    )
    .bind(tmdb_id)
    .bind(media_type)
    .fetch_optional(pool)
    .await?;
    Ok(row)
}

pub async fn remove(pool: &SqlitePool, tmdb_id: i64, media_type: &str) -> Result<()> {
    sqlx::query("DELETE FROM sources WHERE tmdb_id = ? AND media_type = ?")
        .bind(tmdb_id)
        .bind(media_type)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn clear_all(pool: &SqlitePool) -> Result<()> {
    sqlx::query("DELETE FROM sources").execute(pool).await?;
    Ok(())
}
