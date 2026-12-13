use std::collections::HashMap;

use anyhow::{anyhow, Context, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const API: &str = "https://api.themoviedb.org/3";
const IMG: &str = "https://image.tmdb.org/t/p";

#[derive(Clone)]
pub struct TmdbClient {
    http: Client,
    key: String,
    language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: i64,
    pub media_type: String,
    pub title: String,
    pub original_title: String,
    pub overview: String,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub year: Option<String>,
    pub rating: f64,
    pub is_anime: bool,
    pub popularity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeed {
    pub trending: Vec<MediaItem>,
    pub popular_ua: Vec<MediaItem>,
    pub fresh: Vec<MediaItem>,
    pub anime: Vec<MediaItem>,
    pub top_rated: Vec<MediaItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageResult {
    pub items: Vec<MediaItem>,
    pub page: u32,
    pub total_pages: u32,
    pub total_results: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonSummary {
    pub season_number: i64,
    pub name: String,
    pub episode_count: i64,
    pub poster: Option<String>,
    pub air_date: Option<String>,
    pub overview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoEntry {
    pub key: String,
    pub name: String,
    pub site: String,
    pub kind: String,
    pub official: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastMember {
    pub id: i64,
    pub name: String,
    pub character: String,
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionInfo {
    pub id: i64,
    pub name: String,
    pub parts: Vec<MediaItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleDetails {
    pub id: i64,
    pub media_type: String,
    pub title: String,
    pub original_title: String,
    pub overview: String,
    pub tagline: String,
    pub poster: Option<String>,
    pub backdrop: Option<String>,
    pub year: Option<String>,
    pub runtime: Option<i64>,
    pub rating: f64,
    pub votes: i64,
    pub genres: Vec<String>,
    pub countries: Vec<String>,
    pub status: String,
    pub seasons: Vec<SeasonSummary>,
    pub videos: Vec<VideoEntry>,
    pub cast: Vec<CastMember>,
    pub recommendations: Vec<MediaItem>,
    pub similar: Vec<MediaItem>,
    pub number_of_seasons: Option<i64>,
    pub number_of_episodes: Option<i64>,
    pub certification: Option<String>,
    pub is_anime: bool,
    pub homepage: Option<String>,
    pub imdb_id: Option<String>,
    pub collection: Option<CollectionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    pub season_number: i64,
    pub episode_number: i64,
    pub name: String,
    pub overview: String,
    pub still: Option<String>,
    pub air_date: Option<String>,
    pub runtime: Option<i64>,
    pub rating: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryQuery {
    #[serde(default = "default_media")]
    pub media_type: String,
    pub query: Option<String>,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub min_rating: Option<f64>,
    pub sort: Option<String>,
    pub page: Option<u32>,
}

fn default_media() -> String {
    "movie".to_string()
}

impl TmdbClient {
    pub fn new(http: Client, settings: &HashMap<String, String>) -> Self {
        Self {
            http,
            key: crate::state::setting_of(settings, "tmdb_key").trim().to_string(),
            language: crate::state::setting_of(settings, "metadata_language"),
        }
    }

    fn request(&self, path: &str) -> reqwest::RequestBuilder {
        let url = format!("{API}{path}");
        let builder = self.http.get(url);
        if self.key.starts_with("eyJ") {
            builder.bearer_auth(&self.key)
        } else {
            builder.query(&[("api_key", self.key.as_str())])
        }
    }

    async fn get(&self, path: &str, params: &[(&str, String)]) -> Result<Value> {
        if self.key.is_empty() {
            return Err(anyhow!(
                "TMDB API ключ не задан. Откройте «Настройки» и вставьте ключ."
            ));
        }
        let mut request = self
            .request(path)
            .query(&[("language", self.language.clone())]);
        for (key, value) in params {
            if !value.is_empty() {
                request = request.query(&[(key, value.as_str())]);
            }
        }
        let response = request.send().await.context("TMDB недоступен")?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            let message = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| {
                    v.get("status_message")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
            return Err(anyhow!("TMDB: {message}"));
        }
        serde_json::from_str(&body).context("Некорректный ответ TMDB")
    }

    pub async fn trending(&self, window: &str) -> Result<Vec<MediaItem>> {
        let value = self.get(&format!("/trending/all/{window}"), &[]).await?;
        Ok(items_from(&value))
    }

    pub async fn popular_ua(&self) -> Result<Vec<MediaItem>> {
        let value = self
            .get(
                "/discover/movie",
                &[
                    ("sort_by", "popularity.desc".to_string()),
                    ("region", "UA".to_string()),
                    ("vote_count.gte", "60".to_string()),
                    ("page", "1".to_string()),
                ],
            )
            .await?;
        Ok(items_from(&value))
    }

    pub async fn top_rated(&self) -> Result<Vec<MediaItem>> {
        let value = self.get("/movie/top_rated", &[]).await?;
        Ok(items_from(&value))
    }

    pub async fn anime(&self) -> Result<Vec<MediaItem>> {
        let value = self
            .get(
                "/discover/tv",
                &[
                    ("with_genres", "16".to_string()),
                    ("with_origin_country", "JP".to_string()),
                    ("sort_by", "popularity.desc".to_string()),
                    ("vote_count.gte", "40".to_string()),
                    ("page", "1".to_string()),
                ],
            )
            .await?;
        Ok(items_from(&value))
    }

    pub async fn home(&self) -> Result<HomeFeed> {
        let (trending, popular_ua, fresh, anime, top_rated) = tokio::join!(
            self.trending("week"),
            self.popular_ua(),
            self.trending("day"),
            self.anime(),
            self.top_rated()
        );
        let mut feed = HomeFeed {
            trending: trending.unwrap_or_default(),
            popular_ua: popular_ua.unwrap_or_default(),
            fresh: fresh.unwrap_or_default(),
            anime: anime.unwrap_or_default(),
            top_rated: top_rated.unwrap_or_default(),
        };
        if feed.trending.is_empty()
            && feed.popular_ua.is_empty()
            && feed.fresh.is_empty()
            && feed.top_rated.is_empty()
        {
            // Surface the real network/API error instead of a silent empty home page.
            let probe = self.get("/configuration", &[]).await;
            if let Err(error) = probe {
                return Err(error);
            }
        }
        if feed.popular_ua.is_empty() {
            feed.popular_ua = self
                .get(
                    "/discover/movie",
                    &[("sort_by", "popularity.desc".to_string())],
                )
                .await
                .map(|v| items_from(&v))
                .unwrap_or_default();
        }
        Ok(feed)
    }

    pub async fn search(&self, query: &DiscoveryQuery) -> Result<PageResult> {
        let page = query.page.unwrap_or(1).max(1);
        let value = self
            .get(
                "/search/multi",
                &[
                    ("query", query.query.clone().unwrap_or_default()),
                    ("page", page.to_string()),
                    ("include_adult", "false".to_string()),
                ],
            )
            .await?;

        let mut items: Vec<MediaItem> = value
            .get("results")
            .and_then(Value::as_array)
            .map(|array| array.iter().filter_map(media_from).collect())
            .unwrap_or_default();

        let kind = query.media_type.as_str();
        if kind == "movie" || kind == "tv" || kind == "anime" {
            items.retain(|item| {
                if kind == "anime" {
                    item.is_anime
                } else {
                    item.media_type == kind
                }
            });
        }
        if let Some(year) = query.year.as_deref().filter(|y| !y.is_empty()) {
            items.retain(|item| item.year.as_deref() == Some(year));
        }
        if let Some(min) = query.min_rating {
            items.retain(|item| item.rating >= min);
        }

        Ok(PageResult {
            items,
            page: value.get("page").and_then(Value::as_u64).unwrap_or(1) as u32,
            total_pages: value
                .get("total_pages")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            total_results: value
                .get("total_results")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
        })
    }

    pub async fn discover(&self, query: &DiscoveryQuery) -> Result<PageResult> {
        if query
            .query
            .as_deref()
            .map(|q| !q.trim().is_empty())
            .unwrap_or(false)
        {
            return self.search(query).await;
        }

        let page = query.page.unwrap_or(1).max(1);
        let kind = query.media_type.as_str();
        let (endpoint, default_sort) = if kind == "tv" || kind == "anime" {
            ("/discover/tv", "popularity.desc")
        } else {
            ("/discover/movie", "popularity.desc")
        };

        let mut params: Vec<(&str, String)> = vec![
            ("page", page.to_string()),
            ("include_adult", "false".to_string()),
            ("sort_by", query.sort.clone().unwrap_or_else(|| default_sort.into())),
            ("vote_count.gte", "20".to_string()),
        ];

        if kind == "anime" {
            params.push(("with_genres", "16".to_string()));
            params.push(("with_origin_country", "JP".to_string()));
        } else if let Some(genre) = query.genre.as_deref().filter(|g| !g.is_empty()) {
            params.push(("with_genres", genre.to_string()));
        }

        if let Some(year) = query.year.as_deref().filter(|y| !y.is_empty()) {
            if kind == "tv" || kind == "anime" {
                params.push(("first_air_date_year", year.to_string()));
            } else {
                params.push(("primary_release_year", year.to_string()));
            }
        }
        if let Some(min) = query.min_rating.filter(|v| *v > 0.0) {
            params.push(("vote_average.gte", min.to_string()));
        }

        let value = self.get(endpoint, &params).await?;

        let mut items = items_from(&value);
        if kind == "anime" {
            items.retain(|item| item.is_anime);
        }

        Ok(PageResult {
            items,
            page: value.get("page").and_then(Value::as_u64).unwrap_or(1) as u32,
            total_pages: value
                .get("total_pages")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            total_results: value
                .get("total_results")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
        })
    }

    pub async fn genres(&self, media_type: &str) -> Result<Vec<Value>> {
        let endpoint = if media_type == "movie" {
            "/genre/movie/list"
        } else {
            "/genre/tv/list"
        };
        let value = self.get(endpoint, &[]).await?;
        Ok(value
            .get("genres")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }

    pub async fn details(&self, media_type: &str, id: i64) -> Result<TitleDetails> {
        let is_tv = media_type == "tv" || media_type == "anime";
        let endpoint = if is_tv {
            format!("/tv/{id}")
        } else {
            format!("/movie/{id}")
        };
        let append = if is_tv {
            "credits,videos,recommendations,similar,external_ids,content_ratings"
        } else {
            "credits,videos,recommendations,similar,external_ids,release_dates"
        };
        let value = self
            .get(&endpoint, &[("append_to_response", append.to_string())])
            .await?;

        let title = if is_tv {
            str_field(&value, "name")
        } else {
            str_field(&value, "title")
        };
        let original_title = if is_tv {
            str_field(&value, "original_name")
        } else {
            str_field(&value, "original_title")
        };
        let date = if is_tv {
            str_field(&value, "first_air_date")
        } else {
            str_field(&value, "release_date")
        };
        let genres: Vec<String> = value
            .get("genres")
            .and_then(Value::as_array)
            .map(|genres| {
                genres
                    .iter()
                    .filter_map(|g| g.get("name").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let is_anime = is_tv
            && genres
                .iter()
                .any(|g| g.eq_ignore_ascii_case("Animation") || g == "Анімація" || g == "Мультфильм")
            && value
                .get("origin_country")
                .and_then(Value::as_array)
                .map(|countries| countries.iter().any(|c| c.as_str() == Some("JP")))
                .unwrap_or(false);

        let runtime = if is_tv {
            value
                .get("episode_run_time")
                .and_then(Value::as_array)
                .and_then(|times| times.first())
                .and_then(Value::as_i64)
        } else {
            value.get("runtime").and_then(Value::as_i64)
        };

        let mut seasons: Vec<SeasonSummary> = value
            .get("seasons")
            .and_then(Value::as_array)
            .map(|seasons| {
                seasons
                    .iter()
                    .map(|s| SeasonSummary {
                        season_number: s.get("season_number").and_then(Value::as_i64).unwrap_or(0),
                        name: str_field(s, "name"),
                        episode_count: s.get("episode_count").and_then(Value::as_i64).unwrap_or(0),
                        poster: image(s.get("poster_path"), "w342"),
                        air_date: opt_str(s, "air_date"),
                        overview: str_field(s, "overview"),
                    })
                    .collect()
            })
            .unwrap_or_default();
        seasons.sort_by_key(|s| s.season_number);

        let mut videos: Vec<VideoEntry> = value
            .get("videos")
            .and_then(|v| v.get("results"))
            .and_then(Value::as_array)
            .map(|videos| {
                videos
                    .iter()
                    .filter_map(|v| {
                        let site = str_field(v, "site");
                        if site != "YouTube" {
                            return None;
                        }
                        Some(VideoEntry {
                            key: str_field(v, "key"),
                            name: str_field(v, "name"),
                            site,
                            kind: str_field(v, "type"),
                            official: v.get("official").and_then(Value::as_bool).unwrap_or(false),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        videos.sort_by_key(|v| {
            let kind_rank = match v.kind.as_str() {
                "Trailer" => 0,
                "Teaser" => 1,
                _ => 2,
            };
            (if v.official { 0 } else { 1 }, kind_rank)
        });
        videos.truncate(6);

        let cast: Vec<CastMember> = value
            .get("credits")
            .and_then(|c| c.get("cast"))
            .and_then(Value::as_array)
            .map(|cast| {
                cast.iter()
                    .take(18)
                    .map(|member| CastMember {
                        id: member.get("id").and_then(Value::as_i64).unwrap_or(0),
                        name: str_field(member, "name"),
                        character: str_field(member, "character"),
                        profile: image(member.get("profile_path"), "w185"),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let recommendations = value
            .get("recommendations")
            .map(items_from)
            .unwrap_or_default();
        let similar = value.get("similar").map(items_from).unwrap_or_default();

        let certification = if is_tv {
            value
                .get("content_ratings")
                .and_then(|c| c.get("results"))
                .and_then(Value::as_array)
                .and_then(|ratings| {
                    ratings
                        .iter()
                        .find(|r| r.get("iso_3166_1").and_then(Value::as_str) == Some("UA"))
                        .or_else(|| ratings.iter().find(|r| r.get("iso_3166_1").and_then(Value::as_str) == Some("US")))
                        .map(|r| str_field(r, "rating"))
                })
                .filter(|r| !r.is_empty())
        } else {
            value
                .get("release_dates")
                .and_then(|r| r.get("results"))
                .and_then(Value::as_array)
                .and_then(|releases| {
                    releases
                        .iter()
                        .find(|r| r.get("iso_3166_1").and_then(Value::as_str) == Some("UA"))
                        .or_else(|| releases.iter().find(|r| r.get("iso_3166_1").and_then(Value::as_str) == Some("US")))
                        .and_then(|r| r.get("release_dates"))
                        .and_then(Value::as_array)
                        .and_then(|dates| dates.iter().find_map(|d| opt_str(d, "certification")))
                })
                .filter(|r| !r.is_empty())
        };

        let countries: Vec<String> = value
            .get("production_countries")
            .and_then(Value::as_array)
            .map(|countries| {
                countries
                    .iter()
                    .filter_map(|c| c.get("name").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_else(|| {
                value
                    .get("origin_country")
                    .and_then(Value::as_array)
                    .map(|c| {
                        c.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default()
            });

        // TMDB movie details only embed {id, name} of the collection —
        // the ordered parts list lives on /collection/{id}.
        let mut collection = value
            .get("belongs_to_collection")
            .filter(|c| !c.is_null())
            .and_then(|c| {
                let cid = c.get("id").and_then(Value::as_i64)?;
                Some(CollectionInfo {
                    id: cid,
                    name: str_field(c, "name"),
                    parts: Vec::new(),
                })
            });
        if let Some(coll) = collection.as_mut() {
            if let Ok(cv) = self.get(&format!("/collection/{}", coll.id), &[]).await {
                coll.parts = cv
                    .get("parts")
                    .and_then(Value::as_array)
                    .map(|parts| parts.iter().filter_map(media_from).collect())
                    .unwrap_or_default();
                let localized = str_field(&cv, "name");
                if !localized.is_empty() {
                    coll.name = localized;
                }
            }
            if coll.parts.is_empty() {
                collection = None;
            }
        }

        Ok(TitleDetails {
            id,
            media_type: if is_tv { "tv" } else { "movie" }.to_string(),
            title,
            original_title,
            overview: str_field(&value, "overview"),
            tagline: str_field(&value, "tagline"),
            poster: image(value.get("poster_path"), "w500"),
            backdrop: image(value.get("backdrop_path"), "w1280"),
            year: date.get(0..4).map(str::to_string),
            runtime,
            rating: value
                .get("vote_average")
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            votes: value.get("vote_count").and_then(Value::as_i64).unwrap_or(0),
            genres,
            countries,
            status: str_field(&value, "status"),
            seasons,
            videos,
            cast,
            recommendations,
            similar,
            number_of_seasons: value.get("number_of_seasons").and_then(Value::as_i64),
            number_of_episodes: value.get("number_of_episodes").and_then(Value::as_i64),
            certification,
            is_anime,
            homepage: opt_str(&value, "homepage"),
            imdb_id: value
                .get("external_ids")
                .and_then(|e| e.get("imdb_id"))
                .and_then(Value::as_str)
                .map(str::to_string),
            collection,
        })
    }

    pub async fn season(&self, tv_id: i64, season_number: i64) -> Result<Vec<Episode>> {
        let value = self
            .get(&format!("/tv/{tv_id}/season/{season_number}"), &[])
            .await?;
        let episodes = value
            .get("episodes")
            .and_then(Value::as_array)
            .map(|episodes| {
                episodes
                    .iter()
                    .map(|e| Episode {
                        season_number: e
                            .get("season_number")
                            .and_then(Value::as_i64)
                            .unwrap_or(season_number),
                        episode_number: e
                            .get("episode_number")
                            .and_then(Value::as_i64)
                            .unwrap_or(0),
                        name: str_field(e, "name"),
                        overview: str_field(e, "overview"),
                        still: image(e.get("still_path"), "w300"),
                        air_date: opt_str(e, "air_date"),
                        runtime: e.get("runtime").and_then(Value::as_i64),
                        rating: e
                            .get("vote_average")
                            .and_then(Value::as_f64)
                            .unwrap_or(0.0),
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(episodes)
    }

    pub async fn configuration(&self) -> Result<Value> {
        self.get("/configuration", &[]).await
    }
}

pub fn image(path: Option<&Value>, size: &str) -> Option<String> {
    let path = path?.as_str()?;
    if path.is_empty() {
        return None;
    }
    if path.starts_with("http") {
        return Some(path.to_string());
    }
    Some(format!("{IMG}/{size}{path}"))
}

pub fn str_field(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

pub fn opt_str(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn media_from(value: &Value) -> Option<MediaItem> {
    let raw_type = value
        .get("media_type")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| {
            if value.get("title").is_some() || value.get("release_date").is_some() {
                "movie".to_string()
            } else {
                "tv".to_string()
            }
        });
    if raw_type == "person" {
        return None;
    }
    let is_tv = raw_type != "movie";
    let id = value.get("id").and_then(Value::as_i64)?;
    let title = if is_tv {
        str_field(value, "name")
    } else {
        str_field(value, "title")
    };
    if title.is_empty() {
        return None;
    }
    let original_title = if is_tv {
        str_field(value, "original_name")
    } else {
        str_field(value, "original_title")
    };
    let date = if is_tv {
        str_field(value, "first_air_date")
    } else {
        str_field(value, "release_date")
    };
    let genre_ids: Vec<i64> = value
        .get("genre_ids")
        .and_then(Value::as_array)
        .map(|ids| ids.iter().filter_map(Value::as_i64).collect())
        .unwrap_or_default();
    let is_anime = is_tv
        && genre_ids.contains(&16)
        && value
            .get("original_language")
            .and_then(Value::as_str)
            .map(|lang| lang == "ja")
            .unwrap_or(false);

    Some(MediaItem {
        id,
        media_type: if is_tv { "tv" } else { "movie" }.to_string(),
        title,
        original_title,
        overview: str_field(value, "overview"),
        poster: image(value.get("poster_path"), "w500"),
        backdrop: image(value.get("backdrop_path"), "w1280"),
        year: date.get(0..4).map(str::to_string),
        rating: value
            .get("vote_average")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        is_anime,
        popularity: value
            .get("popularity")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
    })
}

pub fn items_from(value: &Value) -> Vec<MediaItem> {
    value
        .get("results")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(media_from).collect())
        .unwrap_or_default()
}

pub async fn test_key(http: Client, key: &str) -> Result<String> {
    let builder = http.get(format!("{API}/authentication"));
    let builder = if key.starts_with("eyJ") {
        builder.bearer_auth(key)
    } else {
        builder.query(&[("api_key", key)])
    };
    let response = builder.send().await.context("TMDB недоступен")?;
    if response.status().is_success() {
        Ok("TMDB подключён".to_string())
    } else {
        let code = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        let message = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.get("status_message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("HTTP {code}"));
        Err(anyhow!("{message}"))
    }
}

#[allow(dead_code)]
pub fn debug_payload() -> Value {
    json!({ "ok": true })
}
