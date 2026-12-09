use crate::error::AppResult;
use crate::models::{
    MpvPlayMediaResponse, NetdiskPlayUrlResult, NetdiskSavedFileRecord, PancheckLinkInput,
    PancheckLinkResult, PancheckTaskStatus, UnifiedPlaySession,
};
use crate::playback::{launch_media_on_mpv, MediaLaunchSpec, ProxyRouting};
use crate::state::AppState;
use tauri::State;

// ─── Multi-Netdisk (T4.1 ~ T4.8) ─────────────────────────────────────────────

#[tauri::command]
pub async fn netdisk_validate_provider(
    state: State<'_, AppState>,
    provider: String,
    override_settings: Option<crate::models::AppSettings>,
) -> AppResult<String> {
    let settings = match override_settings {
        Some(s) => s,
        None => state.db.load_settings()?,
    };
    state.netdisk.validate_provider(&provider, &settings).await
}

#[tauri::command]
pub async fn netdisk_open_share(
    state: State<'_, AppState>,
    share_url: String,
    passcode: Option<String>,
    provider_hint: Option<String>,
    title: Option<String>,
) -> AppResult<UnifiedPlaySession> {
    let settings = state.db.load_settings()?;
    state
        .netdisk
        .open_share(
            &settings,
            &share_url,
            passcode.as_deref().unwrap_or(""),
            provider_hint.as_deref(),
            title.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn netdisk_get_session(
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<UnifiedPlaySession> {
    let settings = state.db.load_settings()?;
    state
        .netdisk
        .get_or_restore_session(&settings, &session_id)
        .await
}

#[tauri::command]
pub async fn netdisk_resolve_episode_url(
    state: State<'_, AppState>,
    session_id: String,
    episode_index: usize,
    file_fid: Option<String>,
    quality: Option<String>,
) -> AppResult<NetdiskPlayUrlResult> {
    let settings = state.db.load_settings()?;
    state
        .netdisk
        .resolve_episode_play(
            &settings,
            &session_id,
            episode_index,
            file_fid.as_deref(),
            quality.as_deref(),
        )
        .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn netdisk_play_episode(
    state: State<'_, AppState>,
    session_id: String,
    episode_index: usize,
    file_fid: Option<String>,
    quality: Option<String>,
    start_sec: Option<f64>,
    display_title: Option<String>,
) -> AppResult<MpvPlayMediaResponse> {
    let settings = state.db.load_settings()?;
    let resolved = state
        .netdisk
        .resolve_episode_play(
            &settings,
            &session_id,
            episode_index,
            file_fid.as_deref(),
            quality.as_deref(),
        )
        .await?;

    let title = display_title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            format!(
                "{} · 第 {} 集",
                resolved.provider.to_uppercase(),
                episode_index + 1
            )
        });

    let needs_proxy =
        resolved.use_stream_proxy || resolved.headers.as_ref().is_some_and(|h| !h.is_empty());
    let routing = if needs_proxy {
        ProxyRouting::ForceStream {
            headers: resolved.headers.unwrap_or_default(),
            allow_private: false,
            filename_hint: None,
        }
    } else {
        ProxyRouting::Direct {
            headers: resolved.headers,
        }
    };

    let (resp, _) = launch_media_on_mpv(
        &state,
        MediaLaunchSpec {
            raw_url: &resolved.url,
            title,
            session_id,
            episode_index,
            start_sec: start_sec.unwrap_or(0.0),
            subtitle_paths: Vec::new(),
            is_live: false,
            active_quality: resolved.active_quality,
            routing,
        },
    )
    .await?;

    Ok(resp)
}

#[tauri::command]
pub async fn netdisk_list_saved_files(
    state: State<'_, AppState>,
    provider: Option<String>,
) -> AppResult<Vec<NetdiskSavedFileRecord>> {
    state.db.list_netdisk_saved_files(provider.as_deref())
}

#[tauri::command]
pub async fn netdisk_delete_saved_files(
    state: State<'_, AppState>,
    provider: String,
    saved_fids: Vec<String>,
) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    state
        .netdisk
        .delete_temp_files(&settings, &provider, &saved_fids)
        .await
}

#[tauri::command]
pub async fn netdisk_run_lru_cleanup(
    state: State<'_, AppState>,
    provider: String,
) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    match provider.as_str() {
        "quark" => state.quark.run_lru_cleanup(&settings.quark, None).await,
        "uc" => state.netdisk.run_uc_lru_cleanup(&settings.netdisk, None).await,
        _ => Ok(0),
    }
}

// ─── Pancheck 10-Provider Async Liveness Checker (T4.9) ──────────────────────

#[tauri::command]
pub async fn pancheck_start(
    state: State<'_, AppState>,
    links: Vec<PancheckLinkInput>,
    force: Option<bool>,
) -> AppResult<PancheckTaskStatus> {
    Ok(state.pancheck.start_task(links, force.unwrap_or(false)))
}

#[tauri::command]
pub async fn pancheck_status(
    state: State<'_, AppState>,
    task_id: String,
) -> AppResult<Option<PancheckTaskStatus>> {
    Ok(state.pancheck.get_task_status(&task_id))
}

#[tauri::command]
pub async fn pancheck_cancel(state: State<'_, AppState>, task_id: String) -> AppResult<bool> {
    Ok(state.pancheck.cancel_task(&task_id))
}

#[tauri::command]
pub async fn pancheck_check_one(
    state: State<'_, AppState>,
    url: String,
    password: Option<String>,
    cloud_type: Option<String>,
    force: Option<bool>,
    note: Option<String>,
    expected_episodes: Option<u32>,
) -> AppResult<PancheckLinkResult> {
    Ok(state
        .pancheck
        .check_single_with_meta(
            &url,
            password.as_deref().unwrap_or(""),
            cloud_type.as_deref(),
            force.unwrap_or(false),
            note.as_deref(),
            expected_episodes,
        )
        .await)
}
