use crate::error::{AppError, AppResult};
use crate::models::{
    TmdbCast, TmdbCreditsResponse, TmdbCrew, TmdbDetail, TmdbEpisode, TmdbGenre, TmdbImageItem,
    TmdbImagesResponse, TmdbItem, TmdbPagedResult, TmdbSeasonSummary, TmdbSettings, TmdbVideoItem,
    DEFAULT_TMDB_API_BASE,
};
use parking_lot::RwLock;
use regex::Regex;
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

#[derive(Clone)]
struct CacheEntry<T> {
    value: T,
    expires_at: Instant,
}

pub struct TmdbService {
    default_client: Client,
    proxy_clients: RwLock<HashMap<String, Client>>,
    key_cursor: AtomicUsize,
    images_cache: RwLock<HashMap<String, CacheEntry<(Vec<TmdbImageItem>, usize, usize)>>>,
    episode_images_cache: RwLock<HashMap<String, CacheEntry<Vec<TmdbImageItem>>>>,
    videos_cache: RwLock<HashMap<String, CacheEntry<Vec<TmdbVideoItem>>>>,
    credits_cache: RwLock<HashMap<String, CacheEntry<TmdbCreditsResponse>>>,
    title_id_cache: RwLock<HashMap<String, CacheEntry<(String, i64)>>>,
    recs_cache: RwLock<HashMap<String, CacheEntry<Vec<TmdbItem>>>>,
}

impl TmdbService {
    pub fn new() -> AppResult<Self> {
        let default_client = Client::builder()
            .pool_max_idle_per_host(4)
            .pool_idle_timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(20))
            .build()?;
        Ok(Self {
            default_client,
            proxy_clients: RwLock::new(HashMap::new()),
            key_cursor: AtomicUsize::new(0),
            images_cache: RwLock::new(HashMap::new()),
            episode_images_cache: RwLock::new(HashMap::new()),
            videos_cache: RwLock::new(HashMap::new()),
            credits_cache: RwLock::new(HashMap::new()),
            title_id_cache: RwLock::new(HashMap::new()),
            recs_cache: RwLock::new(HashMap::new()),
        })
    }

    pub fn clear_cache(&self) {
        self.images_cache.write().clear();
        self.episode_images_cache.write().clear();
        self.videos_cache.write().clear();
        self.credits_cache.write().clear();
        self.title_id_cache.write().clear();
        self.recs_cache.write().clear();
    }

    pub fn prune_expired(&self) {
        fn prune<T>(map: &mut HashMap<String, CacheEntry<T>>, max_len: usize) {
            let now = Instant::now();
            map.retain(|_, v| v.expires_at > now);
            while map.len() > max_len {
                if let Some(oldest) = map
                    .iter()
                    .min_by_key(|(_, v)| v.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest);
                } else {
                    break;
                }
            }
            map.shrink_to_fit();
        }
        prune(&mut self.images_cache.write(), 48);
        prune(&mut self.episode_images_cache.write(), 48);
        prune(&mut self.videos_cache.write(), 48);
        prune(&mut self.credits_cache.write(), 48);
        prune(&mut self.title_id_cache.write(), 96);
        prune(&mut self.recs_cache.write(), 48);
    }

    fn client_for(&self, proxy_url: &str) -> AppResult<Client> {
        let trimmed = proxy_url.trim();
        if trimmed.is_empty() {
            return Ok(self.default_client.clone());
        }
        if let Some(c) = self.proxy_clients.read().get(trimmed) {
            return Ok(c.clone());
        }
        let proxy = reqwest::Proxy::all(trimmed)
            .map_err(|e| AppError::msg(format!("TMDB 代理地址无效: {e}")))?;
        let client = Client::builder()
            .proxy(proxy)
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .build()?;
        self.proxy_clients
            .write()
            .insert(trimmed.to_string(), client.clone());
        Ok(client)
    }

    fn next_api_key(&self, raw_keys: &str) -> AppResult<String> {
        let keys: Vec<&str> = raw_keys
            .split([',', '\n', ';'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if keys.is_empty() {
            return Err(AppError::msg("请先在设置页填写 TMDB API Key（支持逗号分隔多个 Key 轮询）"));
        }
        let idx = self.key_cursor.fetch_add(1, Ordering::Relaxed) % keys.len();
        Ok(keys[idx].to_string())
    }

    fn base_url(cfg: &TmdbSettings) -> String {
        let b = cfg.api_base_url.trim().trim_end_matches('/');
        if b.is_empty() {
            DEFAULT_TMDB_API_BASE.to_string()
        } else {
            b.to_string()
        }
    }

    fn lang(cfg: &TmdbSettings) -> &str {
        let l = cfg.language.trim();
        if l.is_empty() { "zh-CN" } else { l }
    }

    async fn get_tmdb(&self, cfg: &TmdbSettings, path: &str, params: &[(&str, String)]) -> AppResult<Value> {
        self.get_tmdb_with_lang(cfg, path, Some(Self::lang(cfg)), params).await
    }

    async fn get_tmdb_with_lang(
        &self,
        cfg: &TmdbSettings,
        path: &str,
        language: Option<&str>,
        params: &[(&str, String)],
    ) -> AppResult<Value> {
        let key = self.next_api_key(&cfg.api_key)?;
        let base = Self::base_url(cfg);
        let client = self.client_for(&cfg.proxy_url)?;
        let is_bearer = key.starts_with("eyJ") && key.len() > 80;

        let query = {
            let mut qs = url::form_urlencoded::Serializer::new(String::new());
            if !is_bearer {
                qs.append_pair("api_key", &key);
            }
            if let Some(lang) = language.filter(|l| !l.is_empty()) {
                qs.append_pair("language", lang);
            }
            for (k, v) in params {
                if !v.is_empty() {
                    qs.append_pair(k, v);
                }
            }
            qs.finish()
        };
        let url = format!("{base}/3{path}?{query}");
        let mut req = client.get(&url);
        if is_bearer {
            req = req.bearer_auth(&key);
        }
        let resp = req.send().await?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            let msg = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("status_message").and_then(Value::as_str).map(ToString::to_string))
                .unwrap_or_else(|| format!("TMDB 请求失败 (HTTP {status})"));
            return Err(AppError::msg(msg));
        }
        Ok(resp.json().await?)
    }

    pub async fn test_connection(&self, cfg: &TmdbSettings) -> AppResult<String> {
        let v = self.get_tmdb(cfg, "/configuration", &[]).await?;
        if v.get("images").is_some() {
            Ok("TMDB API 连接正常".to_string())
        } else {
            Err(AppError::msg("TMDB 返回数据异常"))
        }
    }

    pub async fn trending(
        &self,
        cfg: &TmdbSettings,
        media_type: &str, // "all" | "movie" | "tv"
        time_window: &str, // "day" | "week"
        page: i32,
    ) -> AppResult<TmdbPagedResult> {
        let mt = match media_type {
            "movie" | "tv" => media_type,
            _ => "all",
        };
        let tw = if time_window == "day" { "day" } else { "week" };
        let data = self
            .get_tmdb(
                cfg,
                &format!("/trending/{mt}/{tw}"),
                &[("page", page.max(1).to_string())],
            )
            .await?;
        let forced = if mt == "all" { None } else { Some(mt) };
        Ok(parse_paged(&data, forced))
    }

    pub async fn upcoming_movies(&self, cfg: &TmdbSettings, page: i32) -> AppResult<TmdbPagedResult> {
        let data = self
            .get_tmdb(cfg, "/movie/upcoming", &[("page", page.max(1).to_string())])
            .await?;
        Ok(parse_paged(&data, Some("movie")))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn discover(
        &self,
        cfg: &TmdbSettings,
        category: &str, // "movie" | "tv" | "anime" | "show"
        page: i32,
        sort_by: Option<&str>,
        genre: Option<&str>,
        year: Option<&str>,
        region: Option<&str>,
    ) -> AppResult<TmdbPagedResult> {
        let mut params = vec![
            ("page", page.max(1).to_string()),
            (
                "sort_by",
                sort_by
                    .filter(|s| !s.is_empty())
                    .unwrap_or("popularity.desc")
                    .to_string(),
            ),
        ];

        let (endpoint, forced_type) = match category {
            "movie" => {
                if let Some(g) = genre.filter(|s| !s.is_empty()) {
                    params.push(("with_genres", g.to_string()));
                }
                if let Some(y) = year.filter(|s| !s.is_empty()) {
                    params.push(("primary_release_year", y.to_string()));
                }
                ("/discover/movie", "movie")
            }
            "anime" => {
                let g = match genre.filter(|s| !s.is_empty()) {
                    Some(extra) => format!("16,{extra}"),
                    None => "16".to_string(),
                };
                params.push(("with_genres", g));
                if let Some(y) = year.filter(|s| !s.is_empty()) {
                    params.push(("first_air_date_year", y.to_string()));
                }
                ("/discover/tv", "tv")
            }
            "show" => {
                params.push(("with_genres", "10764|10767".to_string()));
                if let Some(y) = year.filter(|s| !s.is_empty()) {
                    params.push(("first_air_date_year", y.to_string()));
                }
                ("/discover/tv", "tv")
            }
            _ => {
                if let Some(g) = genre.filter(|s| !s.is_empty()) {
                    params.push(("with_genres", g.to_string()));
                }
                if let Some(y) = year.filter(|s| !s.is_empty()) {
                    params.push(("first_air_date_year", y.to_string()));
                }
                ("/discover/tv", "tv")
            }
        };

        if let Some(r) = region.filter(|s| !s.is_empty()) {
            params.push(("with_origin_country", r.to_string()));
        }
        if sort_by == Some("vote_average.desc") {
            params.push(("vote_count.gte", "150".to_string()));
        }

        let data = self.get_tmdb(cfg, endpoint, &params).await?;
        Ok(parse_paged(&data, Some(forced_type)))
    }

    pub async fn search(
        &self,
        cfg: &TmdbSettings,
        query: &str,
        media_type: &str, // "multi" | "movie" | "tv"
        page: i32,
    ) -> AppResult<TmdbPagedResult> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(TmdbPagedResult {
                page: 1,
                total_pages: 0,
                total_results: 0,
                results: Vec::new(),
            });
        }
        let mt = match media_type {
            "movie" | "tv" => media_type,
            _ => "multi",
        };
        let data = self
            .get_tmdb(
                cfg,
                &format!("/search/{mt}"),
                &[
                    ("query", q.to_string()),
                    ("page", page.max(1).to_string()),
                    ("include_adult", "false".to_string()),
                ],
            )
            .await?;
        let forced = if mt == "multi" { None } else { Some(mt) };
        Ok(parse_paged(&data, forced))
    }

    pub async fn detail(
        &self,
        cfg: &TmdbSettings,
        media_type: &str,
        id: i64,
    ) -> AppResult<TmdbDetail> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let data = self
            .get_tmdb(
                cfg,
                &format!("/{mt}/{id}"),
                &[("append_to_response", "credits,recommendations".to_string())],
            )
            .await?;

        let title = data
            .get(if mt == "movie" { "title" } else { "name" })
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let original_title = data
            .get(if mt == "movie" { "original_title" } else { "original_name" })
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let release_date = data
            .get(if mt == "movie" { "release_date" } else { "first_air_date" })
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let runtime = data
            .get("runtime")
            .and_then(Value::as_i64)
            .or_else(|| {
                data.get("episode_run_time")
                    .and_then(Value::as_array)
                    .and_then(|a| a.first())
                    .and_then(Value::as_i64)
            })
            .map(|n| n as i32);

        let genres = data
            .get("genres")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|g| {
                        Some(TmdbGenre {
                            id: g.get("id")?.as_i64()?,
                            name: g.get("name")?.as_str()?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let seasons = data
            .get("seasons")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|s| {
                        Some(TmdbSeasonSummary {
                            id: s.get("id").and_then(Value::as_i64).unwrap_or(0),
                            name: s.get("name")?.as_str()?.to_string(),
                            season_number: s.get("season_number")?.as_i64()? as i32,
                            episode_count: s.get("episode_count").and_then(Value::as_i64).unwrap_or(0) as i32,
                            air_date: s.get("air_date").and_then(Value::as_str).map(ToString::to_string),
                            poster_path: s.get("poster_path").and_then(Value::as_str).map(ToString::to_string),
                            overview: s.get("overview").and_then(Value::as_str).unwrap_or("").to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let cast = data
            .pointer("/credits/cast")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(16)
                    .filter_map(|c| {
                        Some(TmdbCast {
                            id: c.get("id")?.as_i64()?,
                            name: c.get("name")?.as_str()?.to_string(),
                            character: c.get("character").and_then(Value::as_str).unwrap_or("").to_string(),
                            profile_path: c.get("profile_path").and_then(Value::as_str).map(ToString::to_string),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let recommendations = data
            .pointer("/recommendations/results")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .take(18)
                    .filter_map(|it| parse_item(it, Some(mt)))
                    .collect()
            })
            .unwrap_or_default();

        let origin_country = data
            .get("origin_country")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default();

        Ok(TmdbDetail {
            id,
            media_type: mt.to_string(),
            title,
            original_title,
            tagline: data.get("tagline").and_then(Value::as_str).unwrap_or("").to_string(),
            overview: data.get("overview").and_then(Value::as_str).unwrap_or("").to_string(),
            poster_path: data.get("poster_path").and_then(Value::as_str).map(ToString::to_string),
            backdrop_path: data.get("backdrop_path").and_then(Value::as_str).map(ToString::to_string),
            release_date,
            vote_average: data.get("vote_average").and_then(Value::as_f64).unwrap_or(0.0),
            vote_count: data.get("vote_count").and_then(Value::as_i64).unwrap_or(0),
            runtime,
            status: data.get("status").and_then(Value::as_str).unwrap_or("").to_string(),
            genres,
            number_of_seasons: data.get("number_of_seasons").and_then(Value::as_i64).map(|n| n as i32),
            number_of_episodes: data.get("number_of_episodes").and_then(Value::as_i64).map(|n| n as i32),
            seasons,
            cast,
            recommendations,
            origin_country,
        })
    }

    pub async fn season_episodes(
        &self,
        cfg: &TmdbSettings,
        tv_id: i64,
        season_number: i32,
    ) -> AppResult<Vec<TmdbEpisode>> {
        let data = self
            .get_tmdb(cfg, &format!("/tv/{tv_id}/season/{season_number}"), &[])
            .await?;
        let episodes = data
            .get("episodes")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|e| {
                        Some(TmdbEpisode {
                            id: e.get("id").and_then(Value::as_i64).unwrap_or(0),
                            name: e.get("name")?.as_str()?.to_string(),
                            episode_number: e.get("episode_number")?.as_i64()? as i32,
                            season_number: e.get("season_number").and_then(Value::as_i64).unwrap_or(season_number as i64) as i32,
                            air_date: e.get("air_date").and_then(Value::as_str).map(ToString::to_string),
                            overview: e.get("overview").and_then(Value::as_str).unwrap_or("").to_string(),
                            still_path: e.get("still_path").and_then(Value::as_str).map(ToString::to_string),
                            runtime: e.get("runtime").and_then(Value::as_i64).map(|n| n as i32),
                            vote_average: e.get("vote_average").and_then(Value::as_f64).unwrap_or(0.0),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(episodes)
    }

    /// T2.3: Movie / TV gallery images (backdrops + posters), sorted by rating and paginated.
    pub async fn images(
        &self,
        cfg: &TmdbSettings,
        media_type: &str,
        id: i64,
        page: Option<usize>,
        page_size: Option<usize>,
    ) -> AppResult<TmdbImagesResponse> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let cache_key = format!("{mt}:{id}");
        let cached = self
            .images_cache
            .read()
            .get(&cache_key)
            .filter(|h| h.expires_at > Instant::now())
            .map(|h| h.value.clone());
        let (all, backdrop_count, poster_count) = if let Some(hit) = cached {
            hit
        } else {
            let data = self
                .get_tmdb_with_lang(
                    cfg,
                    &format!("/{mt}/{id}/images"),
                    None,
                    &[("include_image_language", "zh,en,ja,null".to_string())],
                )
                .await?;
            let parsed = parse_tmdb_images(&data);
            self.images_cache.write().insert(
                cache_key,
                CacheEntry {
                    value: parsed.clone(),
                    expires_at: Instant::now() + Duration::from_secs(1800),
                },
            );
            parsed
        };

        Ok(paginate_tmdb_images(
            &all,
            backdrop_count,
            poster_count,
            page,
            page_size,
        ))
    }

    /// T2.3: Single TV episode still images.
    pub async fn episode_images(
        &self,
        cfg: &TmdbSettings,
        tv_id: i64,
        season_number: i32,
        episode_number: i32,
    ) -> AppResult<Vec<TmdbImageItem>> {
        let cache_key = format!("{tv_id}:{season_number}:{episode_number}");
        if let Some(hit) = self.episode_images_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let data = self
            .get_tmdb_with_lang(
                cfg,
                &format!("/tv/{tv_id}/season/{season_number}/episode/{episode_number}/images"),
                None,
                &[],
            )
            .await?;
        let mut stills = parse_image_array(data.get("stills").and_then(Value::as_array), "still");
        sort_tmdb_images(&mut stills);
        self.episode_images_cache.write().insert(
            cache_key,
            CacheEntry {
                value: stills.clone(),
                expires_at: Instant::now() + Duration::from_secs(1800),
            },
        );
        Ok(stills)
    }

    /// T2.3: Trailers / videos list (merges configured language + en-US fallback, official Trailers first).
    pub async fn videos(
        &self,
        cfg: &TmdbSettings,
        media_type: &str,
        id: i64,
    ) -> AppResult<Vec<TmdbVideoItem>> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let lang = Self::lang(cfg);
        let cache_key = format!("{mt}:{id}:{lang}");
        if let Some(hit) = self.videos_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let primary = self
            .get_tmdb_with_lang(cfg, &format!("/{mt}/{id}/videos"), Some(lang), &[])
            .await?;
        let mut list = parse_tmdb_videos(&primary);
        if lang != "en-US" && list.len() < 3 {
            if let Ok(en_data) = self
                .get_tmdb_with_lang(cfg, &format!("/{mt}/{id}/videos"), Some("en-US"), &[])
                .await
            {
                let mut seen: HashSet<String> = list.iter().map(|v| v.key.clone()).collect();
                for v in parse_tmdb_videos(&en_data) {
                    if seen.insert(v.key.clone()) {
                        list.push(v);
                    }
                }
            }
        }
        sort_tmdb_videos(&mut list);
        self.videos_cache.write().insert(
            cache_key,
            CacheEntry {
                value: list.clone(),
                expires_at: Instant::now() + Duration::from_secs(1800),
            },
        );
        Ok(list)
    }

    /// T2.3: Full cast & crew credits.
    pub async fn credits(
        &self,
        cfg: &TmdbSettings,
        media_type: &str,
        id: i64,
    ) -> AppResult<TmdbCreditsResponse> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let cache_key = format!("{mt}:{id}:{}", Self::lang(cfg));
        if let Some(hit) = self.credits_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let data = self
            .get_tmdb(cfg, &format!("/{mt}/{id}/credits"), &[])
            .await?;
        let res = parse_tmdb_credits(&data, id);
        self.credits_cache.write().insert(
            cache_key,
            CacheEntry {
                value: res.clone(),
                expires_at: Instant::now() + Duration::from_secs(1800),
            },
        );
        Ok(res)
    }

    /// T2.3: Cached title -> (media_type, id) matcher using year + season stripping.
    pub async fn resolve_id_by_title(
        &self,
        cfg: &TmdbSettings,
        title: &str,
        media_type_hint: Option<&str>,
        year_hint: Option<&str>,
    ) -> AppResult<Option<(String, i64)>> {
        let cleaned = strip_season_info(title);
        if cleaned.is_empty() {
            return Ok(None);
        }
        let mt_key = media_type_hint.unwrap_or("any");
        let yr_key = year_hint.unwrap_or("");
        let cache_key = format!("{}:{mt_key}:{yr_key}", cleaned.to_lowercase());
        if let Some(hit) = self.title_id_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(Some(hit.value.clone()));
            }
        }
        let search = self.search(cfg, &cleaned, "multi", 1).await?;
        let matched = pick_best_tmdb_match(&search.results, &cleaned, media_type_hint, year_hint);
        if let Some(m) = matched {
            let pair = (m.media_type.clone(), m.id);
            self.title_id_cache.write().insert(
                cache_key,
                CacheEntry {
                    value: pair.clone(),
                    expires_at: Instant::now() + Duration::from_secs(24 * 3600),
                },
            );
            return Ok(Some(pair));
        }
        Ok(None)
    }

    /// T2.3: Cached TMDB recommendations list for a movie or TV series.
    pub async fn recommendations(
        &self,
        cfg: &TmdbSettings,
        media_type: &str,
        id: i64,
    ) -> AppResult<Vec<TmdbItem>> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let cache_key = format!("{mt}:{id}:{}", Self::lang(cfg));
        if let Some(hit) = self.recs_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let data = self
            .get_tmdb(cfg, &format!("/{mt}/{id}/recommendations"), &[("page", "1".to_string())])
            .await?;
        let mut items = parse_paged(&data, Some(mt)).results;
        items.retain(|it| it.poster_path.as_deref().is_some_and(|p| !p.is_empty()));
        items.truncate(20);
        self.recs_cache.write().insert(
            cache_key,
            CacheEntry {
                value: items.clone(),
                expires_at: Instant::now() + Duration::from_secs(3600),
            },
        );
        Ok(items)
    }
}

pub fn strip_season_info(title: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(第[一二三四五六七八九十百\d]+[（(]\d+[）)][季部期]|第[一二三四五六七八九十百\d]+[季部期]|\s+season\s+\d+|\s+S\d{1,2}\b)").unwrap()
    });
    re.replace_all(title.trim(), "").trim().to_string()
}

fn pick_best_tmdb_match<'a>(
    results: &'a [TmdbItem],
    cleaned_title: &str,
    media_type_hint: Option<&str>,
    year_hint: Option<&str>,
) -> Option<&'a TmdbItem> {
    if results.is_empty() {
        return None;
    }
    let needle = cleaned_title.to_lowercase();
    let yr = year_hint.map(str::trim).filter(|s| s.len() >= 4);
    results
        .iter()
        .max_by_key(|it| {
            let mut score = 0i32;
            let t = it.title.trim().to_lowercase();
            let ot = it
                .original_title
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_lowercase();
            if t == needle || ot == needle {
                score += 100;
            } else if t.contains(&needle) || needle.contains(&t) {
                score += 40;
            }
            if let Some(mt) = media_type_hint.filter(|m| *m == "movie" || *m == "tv") {
                if it.media_type == mt {
                    score += 35;
                }
            }
            if let Some(y) = yr {
                if it.release_date.starts_with(&y[..4]) {
                    score += 50;
                } else if let (Ok(a), Ok(b)) = (
                    y[..4].parse::<i32>(),
                    it.release_date.get(..4).unwrap_or("").parse::<i32>(),
                ) {
                    if (a - b).abs() <= 1 {
                        score += 20;
                    }
                }
            }
            if it.poster_path.is_some() {
                score += 5;
            }
            score
        })
}

fn parse_image_array(arr: Option<&Vec<Value>>, image_type: &str) -> Vec<TmdbImageItem> {
    arr.map(|list| {
        list.iter()
            .filter_map(|it| {
                let file_path = it.get("file_path")?.as_str()?.trim().to_string();
                if file_path.is_empty() {
                    return None;
                }
                Some(TmdbImageItem {
                    file_path,
                    width: it.get("width").and_then(Value::as_i64).unwrap_or(0) as i32,
                    height: it.get("height").and_then(Value::as_i64).unwrap_or(0) as i32,
                    aspect_ratio: it.get("aspect_ratio").and_then(Value::as_f64).unwrap_or(0.0),
                    vote_average: it.get("vote_average").and_then(Value::as_f64).unwrap_or(0.0),
                    vote_count: it.get("vote_count").and_then(Value::as_i64).unwrap_or(0),
                    iso_639_1: it
                        .get("iso_639_1")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    image_type: image_type.to_string(),
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

fn sort_tmdb_images(list: &mut [TmdbImageItem]) {
    list.sort_by(|a, b| {
        b.vote_average
            .partial_cmp(&a.vote_average)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.vote_count.cmp(&a.vote_count))
            .then_with(|| b.width.cmp(&a.width))
    });
}

pub fn parse_tmdb_images(data: &Value) -> (Vec<TmdbImageItem>, usize, usize) {
    let backdrops = parse_image_array(data.get("backdrops").and_then(Value::as_array), "backdrop");
    let posters = parse_image_array(data.get("posters").and_then(Value::as_array), "poster");
    let bc = backdrops.len();
    let pc = posters.len();
    let mut all = Vec::with_capacity(bc + pc);
    all.extend(backdrops);
    all.extend(posters);
    sort_tmdb_images(&mut all);
    (all, bc, pc)
}

pub fn paginate_tmdb_images(
    all: &[TmdbImageItem],
    backdrop_count: usize,
    poster_count: usize,
    page: Option<usize>,
    page_size: Option<usize>,
) -> TmdbImagesResponse {
    let total = all.len();
    match (page, page_size) {
        (Some(p), Some(ps)) => {
            let ps = ps.clamp(1, 60);
            let total_pages = total.div_ceil(ps).max(1);
            let safe_page = p.max(1).min(total_pages);
            let start = (safe_page - 1) * ps;
            let end = (start + ps).min(total);
            TmdbImagesResponse {
                page: safe_page,
                page_size: ps,
                total,
                total_pages,
                backdrop_count,
                poster_count,
                list: all[start..end].to_vec(),
            }
        }
        _ => TmdbImagesResponse {
            page: 1,
            page_size: total.max(1),
            total,
            total_pages: 1,
            backdrop_count,
            poster_count,
            list: all.to_vec(),
        },
    }
}

pub fn parse_tmdb_videos(data: &Value) -> Vec<TmdbVideoItem> {
    data.get("results")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    let key = v.get("key")?.as_str()?.trim().to_string();
                    if key.is_empty() {
                        return None;
                    }
                    let site = v
                        .get("site")
                        .and_then(Value::as_str)
                        .unwrap_or("YouTube")
                        .to_string();
                    let url = if site.eq_ignore_ascii_case("YouTube") {
                        format!("https://www.youtube.com/watch?v={key}")
                    } else if site.eq_ignore_ascii_case("Vimeo") {
                        format!("https://vimeo.com/{key}")
                    } else {
                        String::new()
                    };
                    if url.is_empty() {
                        return None;
                    }
                    Some(TmdbVideoItem {
                        id: v
                            .get("id")
                            .and_then(Value::as_str)
                            .map(ToString::to_string)
                            .unwrap_or_else(|| key.clone()),
                        key,
                        name: v
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("预告片")
                            .to_string(),
                        site,
                        size: v.get("size").and_then(Value::as_i64).unwrap_or(0) as i32,
                        video_type: v
                            .get("type")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        official: v.get("official").and_then(Value::as_bool).unwrap_or(false),
                        published_at: v
                            .get("published_at")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        iso_639_1: v
                            .get("iso_639_1")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        url,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn sort_tmdb_videos(list: &mut [TmdbVideoItem]) {
    let type_rank = |t: &str| -> u8 {
        match t {
            "Trailer" => 3,
            "Teaser" => 2,
            "Clip" => 1,
            _ => 0,
        }
    };
    list.sort_by(|a, b| {
        b.official
            .cmp(&a.official)
            .then_with(|| type_rank(&b.video_type).cmp(&type_rank(&a.video_type)))
            .then_with(|| b.published_at.cmp(&a.published_at))
    });
}

pub fn parse_tmdb_credits(data: &Value, id: i64) -> TmdbCreditsResponse {
    let cast: Vec<TmdbCast> = data
        .get("cast")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    Some(TmdbCast {
                        id: c.get("id")?.as_i64()?,
                        name: c.get("name")?.as_str()?.to_string(),
                        character: c
                            .get("character")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        profile_path: c
                            .get("profile_path")
                            .and_then(Value::as_str)
                            .map(ToString::to_string),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let crew: Vec<TmdbCrew> = data
        .get("crew")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    Some(TmdbCrew {
                        id: c.get("id")?.as_i64()?,
                        name: c.get("name")?.as_str()?.to_string(),
                        job: c.get("job").and_then(Value::as_str).unwrap_or("").to_string(),
                        department: c
                            .get("department")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        profile_path: c
                            .get("profile_path")
                            .and_then(Value::as_str)
                            .map(ToString::to_string),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let mut seen_dir = HashSet::new();
    let directors = crew
        .iter()
        .filter(|c| c.job == "Director" || c.job == "Series Director")
        .filter(|c| seen_dir.insert(c.id))
        .cloned()
        .collect();

    let mut seen_wri = HashSet::new();
    let writers = crew
        .iter()
        .filter(|c| c.department == "Writing" || c.job == "Writer" || c.job == "Screenplay")
        .filter(|c| seen_wri.insert(c.id))
        .cloned()
        .collect();

    TmdbCreditsResponse {
        id,
        cast,
        crew,
        directors,
        writers,
    }
}

fn parse_item(v: &Value, forced_media_type: Option<&str>) -> Option<TmdbItem> {
    let media_type = v
        .get("media_type")
        .and_then(Value::as_str)
        .or(forced_media_type)
        .unwrap_or_else(|| if v.get("title").is_some() { "movie" } else { "tv" });
    if media_type != "movie" && media_type != "tv" {
        return None;
    }
    let id = v.get("id")?.as_i64()?;
    let title = v
        .get("title")
        .or_else(|| v.get("name"))
        .and_then(Value::as_str)?
        .to_string();
    let original_title = v
        .get("original_title")
        .or_else(|| v.get("original_name"))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let release_date = v
        .get("release_date")
        .or_else(|| v.get("first_air_date"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let genre_ids = v
        .get("genre_ids")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_i64).collect())
        .unwrap_or_default();
    let origin_country = v
        .get("origin_country")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect())
        .unwrap_or_default();

    Some(TmdbItem {
        id,
        title,
        original_title,
        media_type: media_type.to_string(),
        poster_path: v.get("poster_path").and_then(Value::as_str).map(ToString::to_string),
        backdrop_path: v.get("backdrop_path").and_then(Value::as_str).map(ToString::to_string),
        release_date,
        overview: v.get("overview").and_then(Value::as_str).unwrap_or("").to_string(),
        vote_average: v.get("vote_average").and_then(Value::as_f64).unwrap_or(0.0),
        vote_count: v.get("vote_count").and_then(Value::as_i64).unwrap_or(0),
        genre_ids,
        origin_country,
    })
}

fn parse_paged(data: &Value, forced_media_type: Option<&str>) -> TmdbPagedResult {
    let results = data
        .get("results")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|it| parse_item(it, forced_media_type))
                .collect()
        })
        .unwrap_or_default();
    TmdbPagedResult {
        page: data.get("page").and_then(Value::as_i64).unwrap_or(1) as i32,
        total_pages: data.get("total_pages").and_then(Value::as_i64).unwrap_or(1) as i32,
        total_results: data.get("total_results").and_then(Value::as_i64).unwrap_or(0),
        results,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn strips_season_suffixes() {
        assert_eq!(strip_season_info("庆余年 第二季"), "庆余年");
        assert_eq!(strip_season_info("进击的巨人第4季"), "进击的巨人");
        assert_eq!(strip_season_info("Arcane Season 2"), "Arcane");
        assert_eq!(strip_season_info("Severance S02"), "Severance");
    }

    #[test]
    fn parses_sorts_and_paginates_images() {
        let data = json!({
            "backdrops": [
                { "file_path": "/b1.jpg", "width": 1920, "height": 1080, "vote_average": 5.0, "vote_count": 2 },
                { "file_path": "/b2.jpg", "width": 3840, "height": 2160, "vote_average": 8.5, "vote_count": 10 }
            ],
            "posters": [
                { "file_path": "/p1.jpg", "width": 1000, "height": 1500, "vote_average": 7.0, "vote_count": 5 }
            ]
        });
        let (all, bc, pc) = parse_tmdb_images(&data);
        assert_eq!(bc, 2);
        assert_eq!(pc, 1);
        assert_eq!(all[0].file_path, "/b2.jpg");
        assert_eq!(all[1].file_path, "/p1.jpg");
        let page2 = paginate_tmdb_images(&all, bc, pc, Some(2), Some(2));
        assert_eq!(page2.total_pages, 2);
        assert_eq!(page2.list.len(), 1);
        assert_eq!(page2.list[0].file_path, "/b1.jpg");
    }

    #[test]
    fn parses_and_sorts_videos_and_credits() {
        let vdata = json!({
            "results": [
                { "id": "1", "key": "abc", "name": "Fan Clip", "site": "YouTube", "type": "Clip", "official": false, "published_at": "2026-01-01" },
                { "id": "2", "key": "xyz", "name": "Official Trailer", "site": "YouTube", "type": "Trailer", "official": true, "published_at": "2026-02-01" }
            ]
        });
        let mut videos = parse_tmdb_videos(&vdata);
        sort_tmdb_videos(&mut videos);
        assert_eq!(videos[0].key, "xyz");
        assert_eq!(videos[0].url, "https://www.youtube.com/watch?v=xyz");

        let cdata = json!({
            "cast": [{ "id": 10, "name": "Actor A", "character": "Hero", "profile_path": "/a.jpg" }],
            "crew": [
                { "id": 20, "name": "Dir B", "job": "Director", "department": "Directing" },
                { "id": 30, "name": "Wri C", "job": "Screenplay", "department": "Writing" }
            ]
        });
        let credits = parse_tmdb_credits(&cdata, 99);
        assert_eq!(credits.cast.len(), 1);
        assert_eq!(credits.directors.len(), 1);
        assert_eq!(credits.writers.len(), 1);
    }
}
