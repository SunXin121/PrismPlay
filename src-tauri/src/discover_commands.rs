use crate::commands::AppState;
use crate::db::KV_CUSTOM_CATEGORIES;
use crate::error::{AppError, AppResult};
use crate::models::{
    AnimeScheduleData, AnimeSettings, BangumiCalendarDay, BangumiSubject, BannerResponse,
    BannerSlide, CmsVideoItem, CustomCategoryItem, DoubanCommentsResponse, DoubanDetail,
    DoubanListResponse, DoubanRecommendationItem, DoubanSearchItem, DoubanSettings,
    MetadataCorrection, SearchStreamStartResponse, SearchSuggestionItem,
    SmartRecommendationItem, SmartRecommendationsResponse, TmdbCreditsResponse, TmdbImageItem,
    TmdbImagesResponse, TmdbVideoItem,
};
use std::collections::HashSet;
use tauri::{AppHandle, State};

// ─── T2.1: Douban Data Source Commands ───────────────────────────────────────

#[tauri::command]
pub async fn douban_test_connection(
    state: State<'_, AppState>,
    douban_settings: DoubanSettings,
) -> AppResult<String> {
    state.douban.test_connection(&douban_settings).await
}

#[tauri::command]
pub async fn douban_categories(
    state: State<'_, AppState>,
    kind: String,
    category: String,
    #[allow(non_snake_case)] typeName: String,
    limit: Option<usize>,
    start: Option<usize>,
) -> AppResult<DoubanListResponse> {
    let settings = state.db.load_settings()?;
    state
        .douban
        .categories(
            &settings.douban,
            &kind,
            &category,
            &typeName,
            limit.unwrap_or(20),
            start.unwrap_or(0),
        )
        .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn douban_recommends(
    state: State<'_, AppState>,
    kind: String,
    category: Option<String>,
    format: Option<String>,
    label: Option<String>,
    region: Option<String>,
    year: Option<String>,
    platform: Option<String>,
    sort: Option<String>,
    limit: Option<usize>,
    start: Option<usize>,
) -> AppResult<DoubanListResponse> {
    let settings = state.db.load_settings()?;
    state
        .douban
        .recommends(
            &settings.douban,
            &kind,
            category.as_deref().unwrap_or(""),
            format.as_deref().unwrap_or(""),
            label.as_deref().unwrap_or(""),
            region.as_deref().unwrap_or(""),
            year.as_deref().unwrap_or(""),
            platform.as_deref().unwrap_or(""),
            sort.as_deref().unwrap_or(""),
            limit.unwrap_or(25),
            start.unwrap_or(0),
        )
        .await
}

#[tauri::command]
pub async fn douban_list(
    state: State<'_, AppState>,
    media_type: String,
    tag: String,
    limit: Option<usize>,
    start: Option<usize>,
) -> AppResult<DoubanListResponse> {
    let settings = state.db.load_settings()?;
    state
        .douban
        .list(
            &settings.douban,
            &media_type,
            &tag,
            limit.unwrap_or(20),
            start.unwrap_or(0),
        )
        .await
}

#[tauri::command]
pub async fn douban_detail(state: State<'_, AppState>, id: String) -> AppResult<DoubanDetail> {
    let settings = state.db.load_settings()?;
    state.douban.detail(&settings.douban, &id).await
}

#[tauri::command]
pub async fn douban_search(
    state: State<'_, AppState>,
    query: String,
) -> AppResult<Vec<DoubanSearchItem>> {
    let settings = state.db.load_settings()?;
    state.douban.search(&settings.douban, &query).await
}

#[tauri::command]
pub async fn douban_recommendations(
    state: State<'_, AppState>,
    id: String,
    media_type: Option<String>,
) -> AppResult<Vec<DoubanRecommendationItem>> {
    let settings = state.db.load_settings()?;
    state
        .douban
        .recommendations(&settings.douban, &id, media_type.as_deref())
        .await
}

#[tauri::command]
pub async fn douban_comments(
    state: State<'_, AppState>,
    id: String,
    media_type: Option<String>,
    start: Option<usize>,
    limit: Option<usize>,
    sort: Option<String>,
) -> AppResult<DoubanCommentsResponse> {
    let settings = state.db.load_settings()?;
    if !settings.douban.enable_comments {
        return Err(AppError::msg("全局豆瓣短评开关已关闭"));
    }
    state
        .douban
        .comments(
            &settings.douban,
            &id,
            media_type.as_deref(),
            start.unwrap_or(0),
            limit.unwrap_or(20),
            sort.as_deref().unwrap_or("hot"),
        )
        .await
}

#[tauri::command]
pub async fn douban_clear_cache(state: State<'_, AppState>) -> AppResult<()> {
    state.douban.clear_cache();
    state.anime.clear_cache();
    state.tmdb.clear_cache();
    Ok(())
}

// ─── T2.2: Anime / Bangumi / AniList / YuC Commands ──────────────────────────

#[tauri::command]
pub async fn anime_test_connection(
    state: State<'_, AppState>,
    anime_settings: AnimeSettings,
) -> AppResult<String> {
    state.anime.test_connection(&anime_settings).await
}

#[tauri::command]
pub async fn bangumi_calendar(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> AppResult<Vec<BangumiCalendarDay>> {
    let settings = state.db.load_settings()?;
    state
        .anime
        .get_bangumi_calendar(&settings.anime, force_refresh.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn bangumi_subject(state: State<'_, AppState>, id: i64) -> AppResult<BangumiSubject> {
    let settings = state.db.load_settings()?;
    state.anime.get_bangumi_subject(&settings.anime, id).await
}

#[tauri::command]
pub async fn anime_schedule(
    state: State<'_, AppState>,
    source: Option<String>,
    force_refresh: Option<bool>,
) -> AppResult<AnimeScheduleData> {
    let settings = state.db.load_settings()?;
    state
        .anime
        .get_schedule(
            &settings.anime,
            source.as_deref(),
            force_refresh.unwrap_or(false),
        )
        .await
}

// ─── T2.3: Extended TMDB Commands ────────────────────────────────────────────

#[tauri::command]
pub async fn tmdb_images(
    state: State<'_, AppState>,
    media_type: String,
    id: i64,
    page: Option<usize>,
    page_size: Option<usize>,
) -> AppResult<TmdbImagesResponse> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .images(&settings.tmdb, &media_type, id, page, page_size)
        .await
}

#[tauri::command]
pub async fn tmdb_episode_images(
    state: State<'_, AppState>,
    tv_id: i64,
    season_number: i32,
    episode_number: i32,
) -> AppResult<Vec<TmdbImageItem>> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .episode_images(&settings.tmdb, tv_id, season_number, episode_number)
        .await
}

#[tauri::command]
pub async fn tmdb_videos(
    state: State<'_, AppState>,
    media_type: String,
    id: i64,
) -> AppResult<Vec<TmdbVideoItem>> {
    let settings = state.db.load_settings()?;
    state.tmdb.videos(&settings.tmdb, &media_type, id).await
}

#[tauri::command]
pub async fn tmdb_credits(
    state: State<'_, AppState>,
    media_type: String,
    id: i64,
) -> AppResult<TmdbCreditsResponse> {
    let settings = state.db.load_settings()?;
    state.tmdb.credits(&settings.tmdb, &media_type, id).await
}

#[tauri::command]
pub async fn tmdb_resolve_by_title(
    state: State<'_, AppState>,
    title: String,
    media_type: Option<String>,
    year: Option<String>,
) -> AppResult<Option<(String, i64)>> {
    let settings = state.db.load_settings()?;
    if settings.tmdb.api_key.trim().is_empty() {
        return Ok(None);
    }
    state
        .tmdb
        .resolve_id_by_title(
            &settings.tmdb,
            &title,
            media_type.as_deref(),
            year.as_deref(),
        )
        .await
}

/// T2.3 + T2.7: Multi-source smart recommendation fusion (`mixed` | `douban` | `tmdb`).
#[tauri::command]
pub async fn smart_recommendations(
    state: State<'_, AppState>,
    title: String,
    douban_id: Option<String>,
    tmdb_id: Option<i64>,
    media_type: Option<String>,
    year: Option<String>,
    mode: Option<String>,
) -> AppResult<SmartRecommendationsResponse> {
    let settings = state.db.load_settings()?;
    let eff_mode = match mode
        .as_deref()
        .unwrap_or(settings.douban.recommendation_source.as_str())
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "douban" => "douban",
        "tmdb" => "tmdb",
        _ => "mixed",
    };

    let has_tmdb = !settings.tmdb.api_key.trim().is_empty();
    let mut resolved_sources = Vec::new();
    let mut items: Vec<SmartRecommendationItem> = Vec::new();
    let mut seen_titles: HashSet<String> = HashSet::new();
    let mut matched_tmdb_id = tmdb_id;
    let mut matched_tmdb_type = media_type.clone();

    let norm = |s: &str| -> String {
        s.trim()
            .to_lowercase()
            .chars()
            .filter(|c| c.is_alphanumeric())
            .collect()
    };

    let mut push_unique = |item: SmartRecommendationItem| {
        let key = norm(&item.title);
        if key.is_empty() || !seen_titles.insert(key) {
            return;
        }
        items.push(item);
    };

    let want_douban = eff_mode == "douban" || eff_mode == "mixed";
    let want_tmdb = eff_mode == "tmdb" || eff_mode == "mixed";

    if want_douban {
        let mut eff_douban_id = douban_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        if eff_douban_id.is_none() && !title.trim().is_empty() {
            if let Ok(hits) = state.douban.search(&settings.douban, title.trim()).await {
                if let Some(first) = hits.into_iter().next() {
                    eff_douban_id = Some(first.id);
                }
            }
        }
        if let Some(did) = eff_douban_id {
            if let Ok(drecs) = state
                .douban
                .recommendations(&settings.douban, &did, media_type.as_deref())
                .await
            {
                if !drecs.is_empty() {
                    resolved_sources.push("douban".to_string());
                    for r in drecs {
                        push_unique(SmartRecommendationItem {
                            title: r.title,
                            poster: r.poster,
                            rating: r.rating.parse::<f64>().unwrap_or(0.0),
                            year: r.year,
                            media_type: if r.media_type == "tv" {
                                "tv".to_string()
                            } else {
                                "movie".to_string()
                            },
                            source: "douban".to_string(),
                            douban_id: Some(r.douban_id),
                            tmdb_id: None,
                        });
                    }
                }
            }
        }
    }

    if want_tmdb && has_tmdb {
        let resolved_pair = if let Some(tid) = tmdb_id {
            Some((
                media_type
                    .as_deref()
                    .filter(|m| *m == "tv" || *m == "movie")
                    .unwrap_or("movie")
                    .to_string(),
                tid,
            ))
        } else if !title.trim().is_empty() {
            state
                .tmdb
                .resolve_id_by_title(
                    &settings.tmdb,
                    title.trim(),
                    media_type.as_deref(),
                    year.as_deref(),
                )
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        if let Some((mt, tid)) = resolved_pair {
            matched_tmdb_id = Some(tid);
            matched_tmdb_type = Some(mt.clone());
            if let Ok(trecs) = state.tmdb.recommendations(&settings.tmdb, &mt, tid).await {
                if !trecs.is_empty() {
                    resolved_sources.push("tmdb".to_string());
                    for r in trecs {
                        let yr = r.release_date.get(..4).unwrap_or("").to_string();
                        push_unique(SmartRecommendationItem {
                            title: r.title,
                            poster: r.poster_path.unwrap_or_default(),
                            rating: r.vote_average,
                            year: yr,
                            media_type: r.media_type,
                            source: "tmdb".to_string(),
                            douban_id: None,
                            tmdb_id: Some(r.id),
                        });
                    }
                }
            }
        }
    }

    items.truncate(24);
    Ok(SmartRecommendationsResponse {
        mode: eff_mode.to_string(),
        resolved_sources,
        matched_tmdb_id,
        matched_tmdb_type,
        from_cache: false,
        items,
    })
}

// ─── T2.5: Multi-source Home Banner (TMDB / TX / Douban) & Hot Duanju ────────

#[tauri::command]
pub async fn home_banner(
    state: State<'_, AppState>,
    source: Option<String>,
) -> AppResult<BannerResponse> {
    let settings = state.db.load_settings()?;
    let requested = source
        .as_deref()
        .unwrap_or(settings.home.banner_data_source.as_str())
        .trim()
        .to_ascii_lowercase();
    let has_tmdb = !settings.tmdb.api_key.trim().is_empty();

    let effective = match requested.as_str() {
        "tmdb" if has_tmdb => "tmdb",
        "tx" => "tx",
        "douban" => "douban",
        "tmdb" => "douban",
        _ => if has_tmdb { "tmdb" } else { "douban" },
    };

    let mut fallback_notice = if requested == "tmdb" && !has_tmdb {
        Some("未配置 TMDB API Key，轮播图已自动切换为豆瓣热门".to_string())
    } else {
        None
    };

    let fetch_tmdb = || async {
        let trending = state.tmdb.trending(&settings.tmdb, "all", "week", 1).await?;
        let slides: Vec<BannerSlide> = trending
            .results
            .into_iter()
            .filter(|it| it.backdrop_path.as_deref().is_some_and(|p| !p.is_empty()))
            .take(8)
            .map(|it| {
                let yr = it.release_date.get(..4).unwrap_or("").to_string();
                BannerSlide {
                    id: format!("tmdb:{}:{}", it.media_type, it.id),
                    title: it.title,
                    subtitle: String::new(),
                    overview: it.overview,
                    backdrop: it.backdrop_path.unwrap_or_default(),
                    poster: it.poster_path.unwrap_or_default(),
                    year: yr,
                    rating: it.vote_average,
                    media_type: it.media_type,
                    tags: Vec::new(),
                    source: "tmdb".to_string(),
                    tmdb_id: Some(it.id),
                    douban_id: None,
                    trailer_key: None,
                }
            })
            .collect();
        Ok::<Vec<BannerSlide>, AppError>(slides)
    };

    match effective {
        "tmdb" => match fetch_tmdb().await {
            Ok(slides) if !slides.is_empty() => Ok(BannerResponse {
                source: "tmdb".to_string(),
                slides,
                fallback_notice,
            }),
            Err(e) => {
                if let Ok(slides) = state.douban.banner_douban(&settings.douban).await {
                    if !slides.is_empty() {
                        return Ok(BannerResponse {
                            source: "douban".to_string(),
                            slides,
                            fallback_notice: Some(format!("TMDB 轮播失败({e})，已回退豆瓣")),
                        });
                    }
                }
                Err(e)
            }
            Ok(_) => Ok(BannerResponse {
                source: "tmdb".to_string(),
                slides: Vec::new(),
                fallback_notice,
            }),
        },
        "tx" => match state.douban.banner_tx().await {
            Ok(slides) if !slides.is_empty() => Ok(BannerResponse {
                source: "tx".to_string(),
                slides,
                fallback_notice,
            }),
            res => {
                let reason = match res {
                    Err(e) => e.to_string(),
                    Ok(_) => "返回空列表".to_string(),
                };
                if let Ok(slides) = state.douban.banner_douban(&settings.douban).await {
                    if !slides.is_empty() {
                        return Ok(BannerResponse {
                            source: "douban".to_string(),
                            slides,
                            fallback_notice: Some(format!("腾讯轮播异常({reason})，已回退豆瓣")),
                        });
                    }
                }
                if has_tmdb {
                    if let Ok(slides) = fetch_tmdb().await {
                        if !slides.is_empty() {
                            return Ok(BannerResponse {
                                source: "tmdb".to_string(),
                                slides,
                                fallback_notice: Some(format!(
                                    "腾讯轮播异常({reason})，已回退 TMDB"
                                )),
                            });
                        }
                    }
                }
                Err(AppError::msg(format!("腾讯视频轮播获取失败: {reason}")))
            }
        },
        _ => match state.douban.banner_douban(&settings.douban).await {
            Ok(slides) if !slides.is_empty() => Ok(BannerResponse {
                source: "douban".to_string(),
                slides,
                fallback_notice,
            }),
            res => {
                let reason = match res {
                    Err(e) => e.to_string(),
                    Ok(_) => "返回空列表".to_string(),
                };
                if has_tmdb {
                    if let Ok(slides) = fetch_tmdb().await {
                        if !slides.is_empty() {
                            fallback_notice =
                                Some(format!("豆瓣轮播异常({reason})，已回退 TMDB"));
                            return Ok(BannerResponse {
                                source: "tmdb".to_string(),
                                slides,
                                fallback_notice,
                            });
                        }
                    }
                }
                Err(AppError::msg(format!("豆瓣轮播获取失败: {reason}")))
            }
        },
    }
}

/// Quick hot short-drama feed for HomePage `热播短剧` module:
/// probes enabled normal CMS sources for a 短剧/爽剧 category first.
#[tauri::command]
pub async fn home_hot_duanju(state: State<'_, AppState>) -> AppResult<Vec<CmsVideoItem>> {
    crate::duanju::get_duanju_recommends(&state.db, &state.cms, 18).await
}

// ─── T2.4: Custom Categories (merged with config.json imports) ───────────────

#[tauri::command]
pub async fn list_custom_categories(
    state: State<'_, AppState>,
) -> AppResult<Vec<CustomCategoryItem>> {
    let settings = state.db.load_settings()?;
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    // User/admin categories saved directly in AppSettings
    for c in settings.custom_categories {
        if c.name.trim().is_empty() || c.query.trim().is_empty() {
            continue;
        }
        let mt = if c.media_type == "tv" { "tv" } else { "movie" };
        let key = format!("{mt}:{}", c.query.trim());
        if seen.insert(key) {
            out.push(CustomCategoryItem {
                name: c.name.trim().to_string(),
                media_type: mt.to_string(),
                query: c.query.trim().to_string(),
                from: if c.from.is_empty() {
                    "custom".to_string()
                } else {
                    c.from
                },
            });
        }
    }

    // Categories imported from config.json (T1.3 `KV_CUSTOM_CATEGORIES`)
    if let Ok(Some(raw)) = state.db.get_global_kv(KV_CUSTOM_CATEGORIES) {
        if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(&raw) {
            for v in arr {
                let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
                let query = v.get("query").and_then(|x| x.as_str()).unwrap_or("").trim();
                let mt = if v.get("type").and_then(|x| x.as_str()) == Some("tv") {
                    "tv"
                } else {
                    "movie"
                };
                if name.is_empty() || query.is_empty() {
                    continue;
                }
                let key = format!("{mt}:{query}");
                if seen.insert(key) {
                    out.push(CustomCategoryItem {
                        name: name.to_string(),
                        media_type: mt.to_string(),
                        query: query.to_string(),
                        from: "config".to_string(),
                    });
                }
            }
        }
    }

    Ok(out)
}

#[tauri::command]
pub async fn save_custom_categories(
    state: State<'_, AppState>,
    categories: Vec<CustomCategoryItem>,
) -> AppResult<Vec<CustomCategoryItem>> {
    let mut settings = state.db.load_settings()?;
    let mut cleaned = Vec::new();
    let mut seen = HashSet::new();
    for c in categories {
        let name = c.name.trim().to_string();
        let query = c.query.trim().to_string();
        if name.is_empty() || query.is_empty() {
            continue;
        }
        let mt = if c.media_type == "tv" { "tv" } else { "movie" }.to_string();
        if seen.insert(format!("{mt}:{query}")) {
            cleaned.push(CustomCategoryItem {
                name,
                media_type: mt,
                query,
                from: if c.from == "config" {
                    "config".to_string()
                } else {
                    "custom".to_string()
                },
            });
        }
    }
    settings.custom_categories = cleaned.clone();
    state.db.save_settings(&settings)?;
    // Keep KV mirror aligned for config-origin edits
    let kv_val: Vec<serde_json::Value> = cleaned
        .iter()
        .map(|c| serde_json::json!({ "name": c.name, "type": c.media_type, "query": c.query }))
        .collect();
    let _ = state
        .db
        .set_global_kv(KV_CUSTOM_CATEGORIES, &serde_json::to_string(&kv_val)?);
    Ok(cleaned)
}

// ─── T2.6: Streaming Multi-Source Search & Suggestions ───────────────────────

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn search_stream_start(
    app: AppHandle,
    state: State<'_, AppState>,
    keyword: String,
    search_id: Option<String>,
    max_pages: Option<usize>,
    source_keys: Option<Vec<String>>,
    force_refresh: Option<bool>,
) -> AppResult<SearchStreamStartResponse> {
    state.search_stream.start(
        app,
        state.db.clone(),
        state.cms.clone(),
        state.tvbox.clone(),
        state.scripts.clone(),
        state.proxy.port(),
        keyword,
        search_id,
        max_pages,
        source_keys,
        force_refresh.unwrap_or(false),
    )
}

#[tauri::command]
pub async fn search_stream_cancel(
    state: State<'_, AppState>,
    search_id: Option<String>,
) -> AppResult<usize> {
    Ok(state.search_stream.cancel(search_id.as_deref()))
}

#[tauri::command]
pub async fn search_stream_clear_cache(state: State<'_, AppState>) -> AppResult<()> {
    state.search_stream.clear_cache();
    Ok(())
}

#[tauri::command]
pub async fn search_suggestions(
    state: State<'_, AppState>,
    query: String,
) -> AppResult<Vec<SearchSuggestionItem>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let q_lower = q.to_lowercase();
    let settings = state.db.load_settings()?;
    let mut items: Vec<SearchSuggestionItem> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // 1. Local search history prefix/contains matches
    if let Ok(hist) = state.db.list_search_history() {
        for h in hist {
            let hl = h.to_lowercase();
            if hl.contains(&q_lower) && seen.insert(hl.clone()) {
                items.push(SearchSuggestionItem {
                    text: h,
                    suggestion_type: "history".to_string(),
                    source: "history".to_string(),
                    year: String::new(),
                    media_type: String::new(),
                    poster: String::new(),
                    douban_id: None,
                    tmdb_id: None,
                    score: if hl == q_lower { 3.0 } else if hl.starts_with(&q_lower) { 2.6 } else { 2.1 },
                });
            }
        }
    }

    // 2. Concurrent Douban subject_suggest + optional TMDB search (fast timeout)
    let douban_svc = state.douban.clone();
    let db_cfg = settings.douban.clone();
    let q_db = q.to_string();
    let douban_fut = tokio::time::timeout(
        std::time::Duration::from_secs(4),
        async move { douban_svc.search(&db_cfg, &q_db).await },
    );

    let has_tmdb = !settings.tmdb.api_key.trim().is_empty();
    let tmdb_svc = state.tmdb.clone();
    let tmdb_cfg = settings.tmdb.clone();
    let q_tm = q.to_string();
    let tmdb_fut = async move {
        if !has_tmdb {
            return None;
        }
        tokio::time::timeout(
            std::time::Duration::from_secs(4),
            tmdb_svc.search(&tmdb_cfg, &q_tm, "multi", 1),
        )
        .await
        .ok()
        .and_then(Result::ok)
    };

    let (db_res, tm_res) = tokio::join!(douban_fut, tmdb_fut);

    if let Ok(Ok(hits)) = db_res {
        for hit in hits.into_iter().take(6) {
            let key = hit.title.to_lowercase();
            if !seen.insert(key.clone()) {
                continue;
            }
            let score = if key == q_lower {
                2.5
            } else if key.starts_with(&q_lower) {
                2.0
            } else {
                1.6
            };
            items.push(SearchSuggestionItem {
                text: hit.title,
                suggestion_type: if score >= 2.5 { "exact" } else { "related" }.to_string(),
                source: "douban".to_string(),
                year: hit.year,
                media_type: hit.media_type,
                poster: hit.img,
                douban_id: Some(hit.id),
                tmdb_id: None,
                score,
            });
        }
    }

    if let Some(paged) = tm_res {
        for hit in paged.results.into_iter().take(5) {
            let key = hit.title.to_lowercase();
            if !seen.insert(key.clone()) {
                continue;
            }
            let score = if key == q_lower {
                2.4
            } else if key.starts_with(&q_lower) {
                1.9
            } else {
                1.5
            };
            items.push(SearchSuggestionItem {
                text: hit.title,
                suggestion_type: if score >= 2.4 { "exact" } else { "related" }.to_string(),
                source: "tmdb".to_string(),
                year: hit.release_date.get(..4).unwrap_or("").to_string(),
                media_type: hit.media_type,
                poster: hit.poster_path.unwrap_or_default(),
                douban_id: None,
                tmdb_id: Some(hit.id),
                score,
            });
        }
    }

    // 3. Fallback: first fast enabled normal CMS source if still sparse
    if items.len() < 4 {
        if let Ok(sources) = state.db.list_video_sources() {
            if let Some(first_site) = sources.into_iter().find(|s| !s.disabled) {
                let disable_yellow = settings.sources.disable_yellow_filter;
                if let Ok(Ok(paged)) = tokio::time::timeout(
                    std::time::Duration::from_secs(3),
                    state.cms.search_page(&first_site, q, 1, disable_yellow),
                )
                .await
                {
                    for vid in paged.results.into_iter().take(6) {
                        let key = vid.title.to_lowercase();
                        if key.is_empty() || !seen.insert(key.clone()) {
                            continue;
                        }
                        items.push(SearchSuggestionItem {
                            text: vid.title,
                            suggestion_type: if key == q_lower { "exact" } else { "suggestion" }
                                .to_string(),
                            source: "cms".to_string(),
                            year: vid.year,
                            media_type: String::new(),
                            poster: vid.poster,
                            douban_id: vid.douban_id.map(|n| n.to_string()),
                            tmdb_id: None,
                            score: if key == q_lower { 2.2 } else { 1.2 },
                        });
                    }
                }
            }
        }
    }

    items.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.text.len().cmp(&b.text.len()))
    });
    items.truncate(10);
    Ok(items)
}

// ─── T2.7: Metadata Corrections Persistence Commands ─────────────────────────

#[tauri::command]
pub async fn get_metadata_correction(
    state: State<'_, AppState>,
    key: String,
) -> AppResult<Option<MetadataCorrection>> {
    state.db.get_metadata_correction(&key)
}

#[tauri::command]
pub async fn save_metadata_correction(
    state: State<'_, AppState>,
    correction: MetadataCorrection,
) -> AppResult<MetadataCorrection> {
    state.db.save_metadata_correction(&correction)?;
    Ok(state
        .db
        .get_metadata_correction(&correction.key)?
        .unwrap_or(correction))
}

#[tauri::command]
pub async fn delete_metadata_correction(state: State<'_, AppState>, key: String) -> AppResult<()> {
    state.db.delete_metadata_correction(&key)
}

#[tauri::command]
pub async fn list_metadata_corrections(
    state: State<'_, AppState>,
) -> AppResult<Vec<MetadataCorrection>> {
    state.db.list_metadata_corrections()
}
