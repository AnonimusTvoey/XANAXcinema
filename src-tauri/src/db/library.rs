use anyhow::Result;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Row, SqlitePool};

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    pub id: i64,
    pub tmdb_id: i64,
    pub media_type: String,
    pub title: String,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub year: Option<String>,
    pub rating: Option<f64>,
    pub status: String,
    pub favorite: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryInput {
    pub tmdb_id: i64,
    pub media_type: String,
    pub title: String,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub year: Option<String>,
    pub rating: Option<f64>,
    pub status: String,
    #[serde(default)]
    pub favorite: bool,
}

pub async fn upsert(pool: &SqlitePool, input: &LibraryInput) -> Result<LibraryEntry> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO library
            (tmdb_id, media_type, title, poster, backdrop, year, rating, status, favorite, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
            title = excluded.title,
            poster = excluded.poster,
            backdrop = excluded.backdrop,
            year = excluded.year,
            rating = excluded.rating,
            status = excluded.status,
            favorite = excluded.favorite,
            updated_at = excluded.updated_at",
    )
    .bind(input.tmdb_id)
    .bind(&input.media_type)
    .bind(&input.title)
    .bind(&input.poster)
    .bind(&input.backdrop)
    .bind(&input.year)
    .bind(input.rating)
    .bind(&input.status)
    .bind(input.favorite)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await?;

    let entry = sqlx::query_as::<_, LibraryEntry>(
        "SELECT * FROM library WHERE tmdb_id = ? AND media_type = ?",
    )
    .bind(input.tmdb_id)
    .bind(&input.media_type)
    .fetch_one(pool)
    .await?;
    Ok(entry)
}

pub async fn list(pool: &SqlitePool, status: Option<&str>, favorites_only: bool) -> Result<Vec<LibraryEntry>> {
    let entries = if favorites_only {
        sqlx::query_as::<_, LibraryEntry>(
            "SELECT * FROM library WHERE favorite = 1 ORDER BY updated_at DESC",
        )
        .fetch_all(pool)
        .await?
    } else if let Some(status) = status {
        sqlx::query_as::<_, LibraryEntry>(
            "SELECT * FROM library WHERE status = ? ORDER BY updated_at DESC",
        )
        .bind(status)
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query_as::<_, LibraryEntry>("SELECT * FROM library ORDER BY updated_at DESC")
            .fetch_all(pool)
            .await?
    };
    Ok(entries)
}

pub async fn get(pool: &SqlitePool, tmdb_id: i64, media_type: &str) -> Result<Option<LibraryEntry>> {
    let entry = sqlx::query_as::<_, LibraryEntry>(
        "SELECT * FROM library WHERE tmdb_id = ? AND media_type = ?",
    )
    .bind(tmdb_id)
    .bind(media_type)
    .fetch_optional(pool)
    .await?;
    Ok(entry)
}

pub async fn remove(pool: &SqlitePool, tmdb_id: i64, media_type: &str) -> Result<()> {
    sqlx::query("DELETE FROM library WHERE tmdb_id = ? AND media_type = ?")
        .bind(tmdb_id)
        .bind(media_type)
        .execute(pool)
        .await?;
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStats {
    pub watching: i64,
    pub planned: i64,
    pub completed: i64,
    pub dropped: i64,
    pub favorites: i64,
    pub total: i64,
}

pub async fn stats(pool: &SqlitePool) -> Result<LibraryStats> {
    let row = sqlx::query(
        "SELECT
            COALESCE(SUM(status = 'watching'), 0)  AS watching,
            COALESCE(SUM(status = 'planned'), 0)   AS planned,
            COALESCE(SUM(status = 'completed'), 0) AS completed,
            COALESCE(SUM(status = 'dropped'), 0)   AS dropped,
            COALESCE(SUM(favorite = 1), 0)         AS favorites,
            COUNT(*)                               AS total
         FROM library",
    )
    .fetch_one(pool)
    .await?;
    Ok(LibraryStats {
        watching: row.get("watching"),
        planned: row.get("planned"),
        completed: row.get("completed"),
        dropped: row.get("dropped"),
        favorites: row.get("favorites"),
        total: row.get("total"),
    })
}
