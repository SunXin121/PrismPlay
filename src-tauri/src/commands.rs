use crate::error::{AppError, AppResult};
use crate::m3u8::looks_like_m3u8_url;
use crate::models::{
    AppSettings, DanmakuAnime, DanmakuCacheStats, DanmakuEpisode, DanmakuFilterRule,
    DanmakuLoadedInfo, DanmakuMatchItem, DanmakuMemoryRecord, DanmakuSettings, DatabaseInfo,
    EmbeddedViewportRect, EpisodeFilterConfig, EpisodeTitleCorrection, FavoriteItem,
    MpvDetectInfo, MpvPlayMediaRequest, MpvPlayMediaResponse, MpvState, PansouSearchResult,
    PlayRecord, ProxyStats, QuarkPlayUrlItem, QuarkSessionInfo, QuarkTransferResult,
    SavedQuarkFileRecord, ScheduledTaskInfo, ScheduledTaskLogEntry, ScheduledTaskTriggerResult,
    SkipConfig, TmdbDetail, TmdbEpisode, TmdbPagedResult, UnifiedPlaySession,
};
use crate::playback::{launch_media_on_mpv, MediaLaunchSpec, ProxyRouting};
use crate::quark::assert_cookie_safe;
pub use crate::state::AppState;
use crate::tvbox::clear_tvbox_associations;
use chrono::Utc;
use serde::Serialize;
use tauri::State;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartPlayResponse {
    pub stream_url: String,
    pub saved_file_id: String,
    pub qualities: Vec<QuarkPlayUrlItem>,
    pub active_quality: String,
    pub downloaded_subtitles: Vec<String>,
    pub cleaned_temp_files: usize,
    pub embedded_active: bool,
    pub backend_used: String,
    pub fallback_notice: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuEpisodesPayload {
    pub anime_title: String,
    pub episodes: Vec<DanmakuEpisode>,
}

// ─── Settings ────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    state.db.load_settings()
}

#[tauri::command]
pub async fn save_settings(state: State<'_, AppState>, mut settings: AppSettings) -> AppResult<AppSettings> {
    if !settings.quark.cookie.trim().is_empty() {
        settings.quark.cookie = assert_cookie_safe(&settings.quark.cookie)?;
    }
    if !settings.sources.tvbox_bridge.enabled
        || settings.sources.tvbox_bridge.config_url.trim().is_empty()
    {
        clear_tvbox_associations(&state.db, &mut settings)?;
    }
    state.db.save_settings(&settings)?;
    state.sync_after_settings_mutation(&settings).await;
    Ok(settings)
}

#[tauri::command]
pub fn set_webview_background(r: f64, g: f64, b: f64) {
    crate::embedded_mpv::set_webview_idle_background(r, g, b);
}

#[tauri::command]
pub async fn get_db_info(state: State<'_, AppState>) -> AppResult<DatabaseInfo> {
    state.db.info()
}

#[tauri::command]
pub async fn quark_open_share_unified(
    state: State<'_, AppState>,
    share_url: String,
    passcode: Option<String>,
    title: Option<String>,
) -> AppResult<UnifiedPlaySession> {
    let settings = state.db.load_settings()?;
    let info = state
        .quark
        .open_share_session(
            &settings.quark.cookie,
            &share_url,
            passcode.as_deref().unwrap_or(""),
            title.as_deref(),
        )
        .await?;
    Ok(info.into_unified())
}

#[tauri::command]
pub async fn quark_get_session_unified(
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<UnifiedPlaySession> {
    let settings = state.db.load_settings()?;
    let session = state
        .quark
        .resolve_session(&session_id, &settings.quark.cookie)
        .await?;
    Ok(session.to_info().into_unified())
}

// ─── Quark Netdisk ───────────────────────────────────────────────────────────

#[tauri::command]
pub async fn quark_validate_cookie(state: State<'_, AppState>, cookie: String) -> AppResult<String> {
    state.quark.validate_cookie(&cookie).await
}

#[tauri::command]
pub async fn quark_open_share(
    state: State<'_, AppState>,
    share_url: String,
    passcode: Option<String>,
    title: Option<String>,
) -> AppResult<QuarkSessionInfo> {
    let settings = state.db.load_settings()?;
    state
        .quark
        .open_share_session(
            &settings.quark.cookie,
            &share_url,
            passcode.as_deref().unwrap_or(""),
            title.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn quark_get_session(
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<QuarkSessionInfo> {
    let settings = state.db.load_settings()?;
    let session = state
        .quark
        .resolve_session(&session_id, &settings.quark.cookie)
        .await?;
    Ok(session.to_info())
}

#[tauri::command]
pub async fn quark_transfer_share(
    state: State<'_, AppState>,
    share_url: String,
    passcode: Option<String>,
    save_path: Option<String>,
) -> AppResult<QuarkTransferResult> {
    let settings = state.db.load_settings()?;
    let target = save_path
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| settings.quark.save_path.clone());
    state
        .quark
        .transfer_share(
            &settings.quark.cookie,
            &share_url,
            passcode.as_deref().unwrap_or(""),
            &target,
        )
        .await
}

#[tauri::command]
pub async fn quark_list_saved_files(
    state: State<'_, AppState>,
) -> AppResult<Vec<SavedQuarkFileRecord>> {
    state.db.list_saved_quark_files()
}

#[tauri::command]
pub async fn quark_delete_saved_files(
    state: State<'_, AppState>,
    saved_fids: Vec<String>,
) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    state
        .quark
        .delete_drive_files(&settings.quark.cookie, &saved_fids)
        .await
}

#[tauri::command]
pub async fn quark_run_lru_cleanup(state: State<'_, AppState>) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    state.quark.run_lru_cleanup(&settings.quark, None).await
}

#[tauri::command]
pub async fn quark_get_episode_qualities(
    state: State<'_, AppState>,
    session_id: String,
    episode_index: usize,
) -> AppResult<Vec<QuarkPlayUrlItem>> {
    let settings = state.db.load_settings()?;
    let (_, saved_fid) = state
        .quark
        .ensure_episode_saved(&session_id, episode_index, &settings.quark)
        .await?;
    state
        .quark
        .get_or_refresh_play_urls(
            &session_id,
            &saved_fid,
            &settings.quark.cookie,
            &settings.quark.play_mode,
            None,
        )
        .await
}

#[tauri::command]
pub async fn quark_download_subtitle(
    state: State<'_, AppState>,
    session_id: String,
    subtitle_fid: String,
) -> AppResult<String> {
    let settings = state.db.load_settings()?;
    let path = state
        .quark
        .download_subtitle_to_cache(
            &session_id,
            &subtitle_fid,
            &settings.quark,
            &state.subtitle_cache_dir,
        )
        .await?;
    Ok(path.to_string_lossy().to_string())
}

// ─── Playback (Lazy-save → Proxy → MPV IPC) ──────────────────────────────────

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn play_quark_episode(
    state: State<'_, AppState>,
    session_id: String,
    episode_index: usize,
    quality: Option<String>,
    start_sec: Option<f64>,
    danmaku_ass_path: Option<String>,
    auto_load_subtitles: Option<bool>,
    display_title: Option<String>,
) -> AppResult<StartPlayResponse> {
    let settings = state.db.load_settings()?;
    if !settings.quark.enabled || settings.quark.cookie.trim().is_empty() {
        return Err(AppError::msg("夸克网盘未配置或未启用，请先在设置页填写 Cookie"));
    }

    let session = state
        .quark
        .resolve_session(&session_id, &settings.quark.cookie)
        .await?;
    let (file, saved_fid) = state
        .quark
        .ensure_episode_saved(&session_id, episode_index, &settings.quark)
        .await?;

    let qualities = state
        .quark
        .get_or_refresh_play_urls(
            &session_id,
            &saved_fid,
            &settings.quark.cookie,
            &settings.quark.play_mode,
            None,
        )
        .await?;

    let active_quality = quality
        .as_deref()
        .filter(|q| qualities.iter().any(|item| item.name == *q))
        .map(ToString::to_string)
        .or_else(|| qualities.first().map(|item| item.name.clone()))
        .unwrap_or_else(|| "原画".into());

    // Download matched external subtitles (up to 3) if requested
    let mut downloaded_subtitles = Vec::new();
    if auto_load_subtitles.unwrap_or(true) {
        let matched: Vec<_> = session
            .subtitles
            .iter()
            .filter(|s| s.matched_video_fid.as_deref() == Some(file.fid.as_str()))
            .take(3)
            .cloned()
            .collect();
        for sub in matched {
            if let Ok(path) = state
                .quark
                .download_subtitle_to_cache(
                    &session_id,
                    &sub.fid,
                    &settings.quark,
                    &state.subtitle_cache_dir,
                )
                .await
            {
                downloaded_subtitles.push(path.to_string_lossy().to_string());
            }
        }
    }

    let stream_url = state
        .proxy
        .stream_url(&session_id, episode_index, Some(&active_quality));

    let title = display_title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("{} - {}", session.title, file.display_title));

    let (_, outcome) = launch_media_on_mpv(
        &state,
        MediaLaunchSpec {
            raw_url: &stream_url,
            title,
            session_id: session_id.clone(),
            episode_index,
            start_sec: start_sec.unwrap_or(0.0),
            subtitle_paths: downloaded_subtitles.clone(),
            danmaku_ass_path,
            is_live: false,
            active_quality: active_quality.clone(),
            routing: ProxyRouting::Direct { headers: None },
        },
    )
    .await?;

    // Background LRU cleanup (never delete currently playing saved_fid)
    let cleaned = state
        .quark
        .run_lru_cleanup(&settings.quark, Some(&saved_fid))
        .await
        .unwrap_or(0);

    Ok(StartPlayResponse {
        stream_url,
        saved_file_id: saved_fid,
        qualities,
        active_quality,
        downloaded_subtitles,
        cleaned_temp_files: cleaned,
        embedded_active: outcome.embedded_active,
        backend_used: outcome.backend_used,
        fallback_notice: outcome.fallback_notice,
    })
}

/// Generic media playback command (T0.3): plays any direct URL, M3U8 playlist, live stream,
/// or local video path via mpv, with optional custom HTTP headers, external subtitles, and
/// local Axum proxy routing (`/proxy/stream`, `/proxy/vod/m3u8`, `/proxy/live/m3u8`).
#[tauri::command]
pub async fn mpv_play_media(
    state: State<'_, AppState>,
    request: MpvPlayMediaRequest,
) -> AppResult<MpvPlayMediaResponse> {
    let raw_url = request.url.trim().to_string();
    if raw_url.is_empty() {
        return Err(AppError::msg("播放地址不能为空"));
    }

    let is_http = raw_url.starts_with("http://") || raw_url.starts_with("https://");
    let mode = request
        .proxy_mode
        .as_deref()
        .map(str::trim)
        .unwrap_or("none")
        .to_ascii_lowercase();

    let title = if request.title.trim().is_empty() {
        raw_url
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or("PrismPlay 播放")
            .to_string()
    } else {
        request.title.trim().to_string()
    };

    let active_quality = request
        .quality_label
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if request.is_live {
                "直播".to_string()
            } else if !is_http {
                "本地".to_string()
            } else if looks_like_m3u8_url(&raw_url) {
                "HLS".to_string()
            } else {
                "直链".to_string()
            }
        });

    let source_key = request.source_key.as_deref();
    let routing = match mode.as_str() {
        "stream" => ProxyRouting::ForceStream {
            headers: request.headers.clone().unwrap_or_default(),
            allow_private: request.allow_private_proxy,
            filename_hint: None,
        },
        "vod_m3u8" => ProxyRouting::ForceM3u8 {
            is_live: false,
            source_key,
            headers: request.headers.clone().unwrap_or_default(),
            allow_private: request.allow_private_proxy,
        },
        "live_m3u8" => ProxyRouting::ForceM3u8 {
            is_live: true,
            source_key,
            headers: request.headers.clone().unwrap_or_default(),
            allow_private: request.allow_private_proxy,
        },
        "auto" => ProxyRouting::AutoVodOrLive {
            is_live: request.is_live,
            source_key,
            headers: request.headers.clone(),
            allow_private: request.allow_private_proxy,
        },
        _ => ProxyRouting::Direct {
            headers: request.headers.clone(),
        },
    };

    let (resp, _) = launch_media_on_mpv(
        &state,
        MediaLaunchSpec {
            raw_url: &raw_url,
            title,
            session_id: request.session_id,
            episode_index: request.episode_index,
            start_sec: request.start_sec.unwrap_or(0.0),
            subtitle_paths: request.subtitles,
            danmaku_ass_path: request.danmaku_ass_path,
            is_live: request.is_live,
            active_quality,
            routing,
        },
    )
    .await?;

    Ok(resp)
}

#[tauri::command]
pub async fn get_proxy_stats(state: State<'_, AppState>) -> AppResult<ProxyStats> {
    Ok(state.proxy.stats())
}

#[tauri::command]
pub async fn clear_proxy_cache(state: State<'_, AppState>) -> AppResult<()> {
    state.proxy.clear_cache();
    state.tmdb.prune_expired();
    state.douban.prune_expired();
    state.anime.prune_expired();
    crate::trim_process_memory();
    Ok(())
}

// ─── Embedded Player Controls ────────────────────────────────────────────────

#[tauri::command]
pub async fn mpv_detect(state: State<'_, AppState>) -> AppResult<MpvDetectInfo> {
    Ok(state.mpv.detect_with_embedded())
}

#[tauri::command]
pub fn mpv_set_viewport(state: State<'_, AppState>, rect: EmbeddedViewportRect) {
    state.mpv.set_viewport(rect);
}

#[tauri::command]
pub async fn mpv_get_state(state: State<'_, AppState>) -> AppResult<MpvState> {
    Ok(state.mpv.snapshot())
}

#[tauri::command]
pub async fn mpv_toggle_pause(state: State<'_, AppState>) -> AppResult<()> {
    state.mpv.toggle_pause().await
}

#[tauri::command]
pub async fn mpv_seek(state: State<'_, AppState>, position_sec: f64, relative: Option<bool>) -> AppResult<()> {
    if relative.unwrap_or(false) {
        state.mpv.seek_relative(position_sec).await
    } else {
        state.mpv.seek_absolute(position_sec).await
    }
}

#[tauri::command]
pub async fn mpv_set_volume(state: State<'_, AppState>, volume: f64) -> AppResult<()> {
    state.mpv.set_volume(volume).await
}

#[tauri::command]
pub async fn mpv_toggle_mute(state: State<'_, AppState>) -> AppResult<()> {
    state.mpv.toggle_mute().await
}

#[tauri::command]
pub async fn mpv_set_speed(state: State<'_, AppState>, speed: f64) -> AppResult<()> {
    state.mpv.set_speed(speed).await
}

#[tauri::command]
pub async fn mpv_set_audio_track(state: State<'_, AppState>, track_id: i64) -> AppResult<()> {
    state.mpv.set_audio_track(track_id).await
}

#[tauri::command]
pub async fn mpv_set_subtitle_track(state: State<'_, AppState>, track_id: Option<i64>) -> AppResult<()> {
    state.mpv.set_subtitle_track(track_id).await
}

#[tauri::command]
pub async fn mpv_add_subtitle_file(
    state: State<'_, AppState>,
    path: String,
    title: Option<String>,
) -> AppResult<()> {
    state.mpv.add_external_subtitle(&path, title.as_deref()).await
}

#[tauri::command]
pub async fn mpv_set_danmaku_visible(state: State<'_, AppState>, visible: bool) -> AppResult<()> {
    state.mpv.set_danmaku_visible(visible).await
}

#[tauri::command]
pub async fn mpv_show_osd(state: State<'_, AppState>, text: String, duration_ms: Option<u64>) -> AppResult<()> {
    state.mpv.show_osd(&text, duration_ms.unwrap_or(1800)).await
}

#[tauri::command]
pub async fn mpv_stop(state: State<'_, AppState>) -> AppResult<()> {
    let res = state.mpv.stop().await;
    state.proxy.clear_stream_cache();
    state.tmdb.prune_expired();
    state.douban.prune_expired();
    state.anime.prune_expired();
    crate::trim_process_memory();
    res
}

// ─── PanSou ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn pansou_search(
    state: State<'_, AppState>,
    keyword: String,
    cloud_types: Option<Vec<String>>,
    refresh: Option<bool>,
) -> AppResult<PansouSearchResult> {
    let settings = state.db.load_settings()?;
    if !settings.pansou.enabled {
        return Err(AppError::msg("PanSou 盘搜已在设置中关闭"));
    }
    state
        .pansou
        .search(&settings.pansou, &keyword, cloud_types, refresh.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn pansou_health_check(state: State<'_, AppState>, api_url: String) -> AppResult<String> {
    state.pansou.health_check(&api_url).await
}

// ─── Danmaku ─────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn danmaku_search(
    state: State<'_, AppState>,
    keyword: String,
) -> AppResult<Vec<DanmakuAnime>> {
    let settings = state.db.load_settings()?;
    state.danmaku.search_anime(&settings.danmaku, &keyword).await
}

#[tauri::command]
pub async fn danmaku_match(
    state: State<'_, AppState>,
    file_name: String,
) -> AppResult<Vec<DanmakuMatchItem>> {
    let settings = state.db.load_settings()?;
    state.danmaku.match_anime(&settings.danmaku, &file_name).await
}

#[tauri::command]
pub async fn danmaku_get_episodes(
    state: State<'_, AppState>,
    anime_id: i64,
) -> AppResult<DanmakuEpisodesPayload> {
    let settings = state.db.load_settings()?;
    let (anime_title, episodes) = state
        .danmaku
        .get_episodes(&settings.danmaku, anime_id)
        .await?;
    Ok(DanmakuEpisodesPayload {
        anime_title,
        episodes,
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn danmaku_load_to_mpv(
    state: State<'_, AppState>,
    episode_id: i64,
    anime_id: Option<i64>,
    anime_title: String,
    episode_title: String,
    force_refresh: Option<bool>,
    apply_to_mpv: Option<bool>,
    visible: Option<bool>,
    override_settings: Option<DanmakuSettings>,
    media_key: Option<String>,
) -> AppResult<DanmakuLoadedInfo> {
    let mut settings = state.db.load_settings()?;
    let dm_cfg = if let Some(ov) = override_settings {
        settings.danmaku = ov.clone();
        let _ = state.db.save_settings(&settings);
        ov
    } else {
        settings.danmaku.clone()
    };

    let info = state
        .danmaku
        .load_and_compile_ass(
            &dm_cfg,
            episode_id,
            anime_id,
            &anime_title,
            &episode_title,
            force_refresh.unwrap_or(false),
        )
        .await?;

    if let (Some(key), Some(aid)) = (media_key.filter(|k| !k.is_empty()), anime_id) {
        let _ = state.db.save_danmaku_memory(&key, aid, &anime_title);
    }

    if apply_to_mpv.unwrap_or(true) {
        let show = visible.unwrap_or(true);
        if let Err(e) = state.mpv.apply_danmaku_ass(&info.ass_path, show).await {
            tracing::warn!("[danmaku] failed to apply ASS to mpv: {e}");
            return Err(e);
        }
    }

    Ok(info)
}

#[tauri::command]
pub async fn danmaku_test_connection(
    state: State<'_, AppState>,
    danmaku_settings: DanmakuSettings,
) -> AppResult<String> {
    state.danmaku.test_connection(&danmaku_settings).await
}

#[tauri::command]
pub async fn danmaku_get_memory(
    state: State<'_, AppState>,
    media_key: String,
) -> AppResult<Option<DanmakuMemoryRecord>> {
    state.db.get_danmaku_memory(&media_key)
}

#[tauri::command]
pub async fn danmaku_list_filters(state: State<'_, AppState>) -> AppResult<Vec<DanmakuFilterRule>> {
    state.db.list_danmaku_filters()
}

#[tauri::command]
pub async fn danmaku_add_filter(
    state: State<'_, AppState>,
    pattern: String,
    is_regex: bool,
    note: Option<String>,
) -> AppResult<DanmakuFilterRule> {
    state
        .db
        .add_danmaku_filter(&pattern, is_regex, note.as_deref().unwrap_or(""))
}

#[tauri::command]
pub async fn danmaku_toggle_filter(
    state: State<'_, AppState>,
    id: i64,
    enabled: bool,
) -> AppResult<()> {
    state.db.toggle_danmaku_filter(id, enabled)
}

#[tauri::command]
pub async fn danmaku_delete_filter(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    state.db.delete_danmaku_filter(id)
}

#[tauri::command]
pub async fn danmaku_cache_stats(state: State<'_, AppState>) -> AppResult<DanmakuCacheStats> {
    state.db.danmaku_cache_stats()
}

#[tauri::command]
pub async fn danmaku_clear_cache(
    state: State<'_, AppState>,
    expired_only: Option<bool>,
) -> AppResult<usize> {
    state.db.clear_danmaku_cache(expired_only.unwrap_or(false))
}

// ─── TMDB ────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn tmdb_test_connection(
    state: State<'_, AppState>,
    tmdb_settings: crate::models::TmdbSettings,
) -> AppResult<String> {
    state.tmdb.test_connection(&tmdb_settings).await
}

#[tauri::command]
pub async fn tmdb_trending(
    state: State<'_, AppState>,
    media_type: Option<String>,
    time_window: Option<String>,
    page: Option<i32>,
) -> AppResult<TmdbPagedResult> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .trending(
            &settings.tmdb,
            media_type.as_deref().unwrap_or("all"),
            time_window.as_deref().unwrap_or("week"),
            page.unwrap_or(1),
        )
        .await
}

#[tauri::command]
pub async fn tmdb_upcoming(
    state: State<'_, AppState>,
    page: Option<i32>,
) -> AppResult<TmdbPagedResult> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .upcoming_movies(&settings.tmdb, page.unwrap_or(1))
        .await
}

#[tauri::command]
pub async fn tmdb_discover(
    state: State<'_, AppState>,
    category: String,
    page: Option<i32>,
    sort_by: Option<String>,
    genre: Option<String>,
    year: Option<String>,
    region: Option<String>,
) -> AppResult<TmdbPagedResult> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .discover(
            &settings.tmdb,
            &category,
            page.unwrap_or(1),
            sort_by.as_deref(),
            genre.as_deref(),
            year.as_deref(),
            region.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn tmdb_search(
    state: State<'_, AppState>,
    query: String,
    media_type: Option<String>,
    page: Option<i32>,
) -> AppResult<TmdbPagedResult> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .search(
            &settings.tmdb,
            &query,
            media_type.as_deref().unwrap_or("multi"),
            page.unwrap_or(1),
        )
        .await
}

#[tauri::command]
pub async fn tmdb_detail(
    state: State<'_, AppState>,
    media_type: String,
    id: i64,
) -> AppResult<TmdbDetail> {
    let settings = state.db.load_settings()?;
    state.tmdb.detail(&settings.tmdb, &media_type, id).await
}

#[tauri::command]
pub async fn tmdb_season_episodes(
    state: State<'_, AppState>,
    tv_id: i64,
    season_number: i32,
) -> AppResult<Vec<TmdbEpisode>> {
    let settings = state.db.load_settings()?;
    state
        .tmdb
        .season_episodes(&settings.tmdb, tv_id, season_number)
        .await
}

// ─── Library (Records / Favorites / Search History) ──────────────────────────

#[tauri::command]
pub async fn list_play_records(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<PlayRecord>> {
    state.db.list_play_records(limit.unwrap_or(50))
}

#[tauri::command]
pub async fn save_play_record(
    state: State<'_, AppState>,
    mut record: PlayRecord,
) -> AppResult<()> {
    if record.updated_at <= 0 {
        record.updated_at = Utc::now().timestamp();
    }
    state.db.upsert_play_record(&record)
}

#[tauri::command]
pub async fn delete_play_record(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_play_record(&id)
}

#[tauri::command]
pub async fn clear_play_records(state: State<'_, AppState>) -> AppResult<()> {
    state.db.clear_play_records()
}

#[tauri::command]
pub async fn list_favorites(state: State<'_, AppState>) -> AppResult<Vec<FavoriteItem>> {
    state.db.list_favorites()
}

#[tauri::command]
pub async fn save_favorite(state: State<'_, AppState>, mut item: FavoriteItem) -> AppResult<()> {
    if item.added_at <= 0 {
        item.added_at = Utc::now().timestamp();
    }
    state.db.upsert_favorite(&item)
}

#[tauri::command]
pub async fn remove_favorite(state: State<'_, AppState>, key: String) -> AppResult<()> {
    state.db.remove_favorite(&key)
}

#[tauri::command]
pub async fn list_search_history(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    state.db.list_search_history()
}

#[tauri::command]
pub async fn add_search_history(state: State<'_, AppState>, keyword: String) -> AppResult<()> {
    state.db.add_search_history(&keyword)
}

#[tauri::command]
pub async fn remove_search_history(state: State<'_, AppState>, keyword: String) -> AppResult<()> {
    state.db.remove_search_history(&keyword)
}

#[tauri::command]
pub async fn clear_search_history(state: State<'_, AppState>) -> AppResult<()> {
    state.db.clear_search_history()
}

#[tauri::command]
pub async fn delete_play_records(state: State<'_, AppState>, ids: Vec<String>) -> AppResult<usize> {
    state.db.delete_play_records(&ids)
}

// ─── Phase 0 Auxiliary Persistence (Skip / Episode Filter / Title Correction / Global KV) ───

#[tauri::command]
pub async fn get_skip_config(
    state: State<'_, AppState>,
    key: String,
) -> AppResult<Option<SkipConfig>> {
    state.db.get_skip_config(&key)
}

#[tauri::command]
pub async fn save_skip_config(
    state: State<'_, AppState>,
    config: SkipConfig,
) -> AppResult<SkipConfig> {
    state.db.save_skip_config(&config)
}

#[tauri::command]
pub async fn get_episode_filter_config(
    state: State<'_, AppState>,
    key: String,
) -> AppResult<Option<EpisodeFilterConfig>> {
    state.db.get_episode_filter_config(&key)
}

#[tauri::command]
pub async fn save_episode_filter_config(
    state: State<'_, AppState>,
    config: EpisodeFilterConfig,
) -> AppResult<EpisodeFilterConfig> {
    state.db.save_episode_filter_config(&config)
}

#[tauri::command]
pub async fn get_episode_title_correction(
    state: State<'_, AppState>,
    key: String,
) -> AppResult<Option<EpisodeTitleCorrection>> {
    state.db.get_episode_title_correction(&key)
}

#[tauri::command]
pub async fn save_episode_title_correction(
    state: State<'_, AppState>,
    correction: EpisodeTitleCorrection,
) -> AppResult<EpisodeTitleCorrection> {
    state.db.save_episode_title_correction(&correction)
}

#[tauri::command]
pub async fn delete_episode_title_correction(
    state: State<'_, AppState>,
    key: String,
) -> AppResult<()> {
    state.db.delete_episode_title_correction(&key)
}

// ─── Background Task Scheduler (T0.6) ────────────────────────────────────────

#[tauri::command]
pub async fn scheduler_list_tasks(
    state: State<'_, AppState>,
) -> AppResult<Vec<ScheduledTaskInfo>> {
    Ok(state.scheduler.list_tasks())
}

#[tauri::command]
pub async fn scheduler_update_task(
    state: State<'_, AppState>,
    task_id: String,
    enabled: Option<bool>,
    interval_secs: Option<u64>,
) -> AppResult<ScheduledTaskInfo> {
    let info = state.scheduler.update_task(&task_id, enabled, interval_secs)?;
    if task_id == "config_subscription" {
        if let Some(en) = enabled {
            if let Ok(mut settings) = state.db.load_settings() {
                if settings.sources.subscription.auto_update != en {
                    settings.sources.subscription.auto_update = en;
                    let _ = state.db.save_settings(&settings);
                }
            }
        }
    }
    Ok(info)
}

#[tauri::command]
pub async fn scheduler_trigger_task(
    state: State<'_, AppState>,
    task_id: String,
    force: Option<bool>,
) -> AppResult<ScheduledTaskTriggerResult> {
    state
        .scheduler
        .trigger_task(&task_id, force.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn scheduler_list_logs(
    state: State<'_, AppState>,
    task_id: Option<String>,
    limit: Option<usize>,
) -> AppResult<Vec<ScheduledTaskLogEntry>> {
    Ok(state
        .scheduler
        .list_logs(task_id.as_deref(), limit.unwrap_or(50)))
}

#[tauri::command]
pub async fn scheduler_clear_logs(state: State<'_, AppState>) -> AppResult<()> {
    state.scheduler.clear_logs();
    Ok(())
}
