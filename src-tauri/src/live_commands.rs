use crate::commands::AppState;
use crate::duanju::{detect_duanju_sources, get_duanju_recommends, list_duanju_videos};
use crate::error::{AppError, AppResult};
use crate::models::{
    CmsPagedResult, CmsVideoItem, DuanjuSourceInfo, EpgChannelSchedule, IptvChannelsPayload,
    IptvLineProbeResult, IptvRefreshSummary, IptvSourceRecord, MediaHttpHeaders,
    MpvPlayMediaResponse, UnifiedPlaySession, WebLiveSourceRecord, WebLiveStreamInfo,
};
use crate::mpv::PlayLaunchOptions;
use chrono::Utc;
use std::collections::HashMap;
use tauri::State;

// ─── IPTV Live Sources, Channels, EPG & Probe (T5.1 ~ T5.4) ──────────────────

#[tauri::command]
pub async fn iptv_list_sources(state: State<'_, AppState>) -> AppResult<Vec<IptvSourceRecord>> {
    // Auto-import once if empty and stubs exist
    let existing = state.db.list_iptv_sources()?;
    if existing.is_empty() {
        let imported = state.iptv.import_from_stubs(&state.db).unwrap_or(0);
        if imported > 0 {
            return state.db.list_iptv_sources();
        }
    }
    Ok(existing)
}

#[tauri::command]
pub async fn iptv_save_source(
    state: State<'_, AppState>,
    mut source: IptvSourceRecord,
) -> AppResult<IptvSourceRecord> {
    if source.name.trim().is_empty() {
        return Err(AppError::msg("直播源名称不能为空"));
    }
    if source.url.trim().is_empty() && source.tvbox_channels_json.is_none() {
        return Err(AppError::msg("直播源 M3U/TXT 地址不能为空"));
    }
    if source.key.trim().is_empty() {
        source.key = format!("iptv_{}", &uuid::Uuid::new_v4().simple().to_string()[..10]);
    }
    if !matches!(source.proxy_mode.as_str(), "full" | "m3u8-only" | "direct") {
        source.proxy_mode = "m3u8-only".into();
    }
    if source.from.trim().is_empty() {
        source.from = "custom".into();
    }
    source.updated_at = Utc::now().timestamp();
    state.db.upsert_iptv_source(&source)?;
    Ok(source)
}

#[tauri::command]
pub async fn iptv_delete_source(state: State<'_, AppState>, key: String) -> AppResult<()> {
    state.db.delete_iptv_source(&key)
}

#[tauri::command]
pub async fn iptv_import_stubs(state: State<'_, AppState>) -> AppResult<usize> {
    state.iptv.import_from_stubs(&state.db)
}

#[tauri::command]
pub async fn iptv_get_channels(
    state: State<'_, AppState>,
    source_key: String,
    force_refresh: Option<bool>,
) -> AppResult<IptvChannelsPayload> {
    state
        .iptv
        .get_channels(&state.db, &source_key, force_refresh.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn iptv_refresh_source(
    state: State<'_, AppState>,
    source_key: String,
) -> AppResult<IptvChannelsPayload> {
    state.iptv.refresh_source(&state.db, &source_key).await
}

#[tauri::command]
pub async fn iptv_refresh_all(state: State<'_, AppState>) -> AppResult<IptvRefreshSummary> {
    state.iptv.refresh_all_enabled(&state.db).await
}

#[tauri::command]
pub async fn iptv_get_epg(
    state: State<'_, AppState>,
    epg_url: String,
    tvg_id: String,
    channel_name: String,
    date_ymd: Option<String>,
    force: Option<bool>,
) -> AppResult<EpgChannelSchedule> {
    state
        .iptv
        .query_epg(
            &state.db,
            &epg_url,
            &tvg_id,
            &channel_name,
            date_ymd.as_deref(),
            force.unwrap_or(false),
        )
        .await
}

#[tauri::command]
pub async fn iptv_probe_lines(
    state: State<'_, AppState>,
    urls: Vec<String>,
    ua: Option<String>,
) -> AppResult<Vec<IptvLineProbeResult>> {
    Ok(state.iptv.probe_lines(urls, ua.as_deref()).await)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn iptv_play_channel(
    state: State<'_, AppState>,
    url: String,
    channel_name: String,
    source_key: String,
    session_id: Option<String>,
    ua: Option<String>,
    proxy_mode: Option<String>,
) -> AppResult<MpvPlayMediaResponse> {
    let settings = state.db.load_settings()?;
    let src = state.db.get_iptv_source(&source_key)?;
    let effective_mode = proxy_mode
        .filter(|s| !s.trim().is_empty())
        .or_else(|| src.as_ref().map(|s| s.proxy_mode.clone()))
        .unwrap_or_else(|| "m3u8-only".into());
    let effective_ua = ua
        .filter(|s| !s.trim().is_empty())
        .or_else(|| src.as_ref().map(|s| s.ua.clone()).filter(|s| !s.is_empty()))
        .unwrap_or_else(|| settings.live.default_ua.clone());

    let headers = MediaHttpHeaders {
        user_agent: if effective_ua.is_empty() {
            None
        } else {
            Some(effective_ua)
        },
        referer: None,
        origin: None,
        cookie: None,
        extra: HashMap::new(),
    };

    let lower = url.to_ascii_lowercase();
    let is_m3u8 = lower.contains(".m3u8") || lower.contains("format=m3u8") || lower.contains("m3u8?");
    let (stream_url, proxied, proxy_token, mpv_headers) = match effective_mode.as_str() {
        "direct" => (url.clone(), false, None, Some(headers)),
        "full" => {
            let token = state.proxy.register_profile(headers, false, None, None);
            let built = if is_m3u8 {
                state
                    .proxy
                    .build_m3u8_proxy_url(true, &url, Some(&source_key), Some(&token))
            } else {
                state.proxy.build_stream_proxy_url(&url, Some(&token), None)
            };
            (built, true, Some(token), None)
        }
        _ => {
            // m3u8-only
            if is_m3u8 {
                let token = state.proxy.register_profile(headers, false, None, None);
                let built =
                    state
                        .proxy
                        .build_m3u8_proxy_url(true, &url, Some(&source_key), Some(&token));
                (built, true, Some(token), None)
            } else {
                (url.clone(), false, None, Some(headers))
            }
        }
    };

    let sid = session_id.unwrap_or_else(|| format!("live:{source_key}:{channel_name}"));
    let outcome = state
        .mpv
        .launch_or_load(PlayLaunchOptions {
            stream_url: stream_url.clone(),
            title: channel_name,
            session_id: sid,
            episode_index: 0,
            start_sec: 0.0,
            subtitle_paths: Vec::new(),
            danmaku_ass_path: None,
            headers: mpv_headers,
            is_live: true,
        })
        .await?;

    Ok(MpvPlayMediaResponse {
        stream_url,
        original_url: url,
        proxied,
        proxy_token,
        active_quality: "直播".into(),
        embedded_active: outcome.embedded_active,
        backend_used: outcome.backend_used,
        fallback_notice: outcome.fallback_notice,
    })
}

// ─── Web Live (Huya / Bilibili / Douyin) (T5.5) ──────────────────────────────

#[tauri::command]
pub async fn web_live_list_sources(
    state: State<'_, AppState>,
) -> AppResult<Vec<WebLiveSourceRecord>> {
    state.db.list_web_live_sources()
}

#[tauri::command]
pub async fn web_live_save_source(
    state: State<'_, AppState>,
    mut source: WebLiveSourceRecord,
) -> AppResult<WebLiveSourceRecord> {
    let plat = source.platform.trim().to_ascii_lowercase();
    if !matches!(plat.as_str(), "huya" | "bilibili" | "douyin") {
        return Err(AppError::msg("平台仅支持 huya / bilibili / douyin"));
    }
    source.platform = plat;
    source.room_id = source.room_id.trim().to_string();
    if source.room_id.is_empty() {
        return Err(AppError::msg("房间号不能为空"));
    }
    let now = Utc::now().timestamp();
    if source.id.trim().is_empty() {
        source.id = format!("wl_{}_{}", source.platform, source.room_id);
        source.created_at = now;
    }
    if source.name.trim().is_empty() {
        source.name = format!("{} #{}", source.platform.to_uppercase(), source.room_id);
    }
    if source.category.trim().is_empty() {
        source.category = "默认".into();
    }
    source.updated_at = now;
    state.db.upsert_web_live_source(&source)?;
    Ok(source)
}

#[tauri::command]
pub async fn web_live_delete_source(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_web_live_source(&id)
}

#[tauri::command]
pub async fn web_live_resolve(
    state: State<'_, AppState>,
    platform: String,
    room_id: String,
) -> AppResult<WebLiveStreamInfo> {
    let settings = state.db.load_settings()?;
    state
        .web_live
        .resolve_stream(&platform, &room_id, &settings.live.douyin_cookie)
        .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn web_live_play(
    state: State<'_, AppState>,
    platform: String,
    room_id: String,
    override_url: Option<String>,
    override_format: Option<String>,
    title: Option<String>,
) -> AppResult<MpvPlayMediaResponse> {
    let settings = state.db.load_settings()?;
    let (target_url, format, headers, display_title) = if let Some(u) = override_url.filter(|s| !s.trim().is_empty()) {
        let referer = match platform.as_str() {
            "huya" => "https://www.huya.com/",
            "douyin" => "https://live.douyin.com/",
            _ => "https://live.bilibili.com/",
        };
        let hdr = MediaHttpHeaders {
            user_agent: Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36".into()),
            referer: Some(referer.into()),
            origin: Some(referer.trim_end_matches('/').into()),
            cookie: None,
            extra: HashMap::new(),
        };
        let fmt = override_format.unwrap_or_else(|| {
            if u.contains(".flv") { "flv".into() } else { "m3u8".into() }
        });
        (
            u,
            fmt,
            hdr,
            title.unwrap_or_else(|| format!("{} #{room_id}", platform.to_uppercase())),
        )
    } else {
        let info = state
            .web_live
            .resolve_stream(&platform, &room_id, &settings.live.douyin_cookie)
            .await?;
        if !info.is_live || info.url.is_empty() {
            return Err(AppError::msg(if info.message.is_empty() {
                "主播当前未开播".into()
            } else {
                info.message
            }));
        }
        let dt = title.unwrap_or_else(|| {
            if !info.anchor_name.is_empty() && !info.title.is_empty() {
                format!("{} · {}", info.anchor_name, info.title)
            } else if !info.title.is_empty() {
                info.title.clone()
            } else {
                format!("{} #{room_id}", platform.to_uppercase())
            }
        });
        (
            info.url,
            info.format,
            info.headers.unwrap_or_default(),
            dt,
        )
    };

    let token = state.proxy.register_profile(headers, false, None, None);
    let stream_url = if format == "m3u8" {
        state
            .proxy
            .build_m3u8_proxy_url(true, &target_url, Some(&format!("weblive:{platform}")), Some(&token))
    } else {
        state
            .proxy
            .build_stream_proxy_url(&target_url, Some(&token), Some("live.flv"))
    };

    let sid = format!("weblive:{platform}:{room_id}");
    let outcome = state
        .mpv
        .launch_or_load(PlayLaunchOptions {
            stream_url: stream_url.clone(),
            title: display_title,
            session_id: sid,
            episode_index: 0,
            start_sec: 0.0,
            subtitle_paths: Vec::new(),
            danmaku_ass_path: None,
            headers: None,
            is_live: true,
        })
        .await?;

    Ok(MpvPlayMediaResponse {
        stream_url,
        original_url: target_url,
        proxied: true,
        proxy_token: Some(token),
        active_quality: format.to_uppercase(),
        embedded_active: outcome.embedded_active,
        backend_used: outcome.backend_used,
        fallback_notice: outcome.fallback_notice,
    })
}

// ─── Short Dramas / Duanju (T5.6 ~ T5.7) ─────────────────────────────────────

#[tauri::command]
pub async fn duanju_get_sources(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> AppResult<Vec<DuanjuSourceInfo>> {
    detect_duanju_sources(&state.db, &state.cms, force_refresh.unwrap_or(false)).await
}

#[tauri::command]
pub async fn duanju_get_videos(
    state: State<'_, AppState>,
    source_key: String,
    type_id: Option<String>,
    page: Option<usize>,
) -> AppResult<CmsPagedResult> {
    list_duanju_videos(
        &state.db,
        &state.cms,
        &source_key,
        type_id.as_deref(),
        page.unwrap_or(1),
    )
    .await
}

#[tauri::command]
pub async fn duanju_get_recommends(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<CmsVideoItem>> {
    get_duanju_recommends(&state.db, &state.cms, limit.unwrap_or(18).clamp(1, 60)).await
}

#[tauri::command]
pub async fn duanju_get_session(
    state: State<'_, AppState>,
    source_key: String,
    item_id: String,
) -> AppResult<UnifiedPlaySession> {
    let site = state
        .db
        .get_video_source(&source_key)?
        .filter(|s| !s.disabled)
        .ok_or_else(|| AppError::msg(format!("未找到短剧视频源: {source_key}")))?;
    let detail = state.cms.get_detail(&site, &item_id).await?;
    let mut session = crate::cms::cms_video_to_unified_session(&site, &detail);
    session.is_duanju = true;
    Ok(session)
}
