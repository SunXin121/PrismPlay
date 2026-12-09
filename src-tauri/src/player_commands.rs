use crate::error::{AppError, AppResult};
use crate::filename::is_video_file;
use crate::http_client::{build_sanitized_headers, ssrf_redirect_policy, DEFAULT_BROWSER_UA};
use crate::models::{
    DanmakuFilterRule, DanmakuHeatmapData, DanmakuLoadedInfo, DanmakuRenderItem, DanmakuSettings,
    FavoriteUpdateCheckSummary, MediaHttpHeaders, MpvState, PreparedSubtitleInfo, ShaderPresetInfo,
    SourceProbeCandidate, SourceProbeResult,
};
use crate::shader::ShaderManager;
use crate::ssrf::parse_proxy_url;
use crate::state::AppState;
use crate::subtitle::prepare_local_subtitle;
use crate::update_checker::run_favorite_update_check;
use base64::Engine;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::State;
use tokio::process::Command;

fn shared_prefetch_client() -> AppResult<&'static reqwest::Client> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(c) = CLIENT.get() {
        return Ok(c);
    }
    let built = reqwest::Client::builder()
        .pool_max_idle_per_host(4)
        .pool_idle_timeout(Duration::from_secs(20))
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(ssrf_redirect_policy(false, 5))
        .build()?;
    let _ = CLIENT.set(built);
    Ok(CLIENT.get().expect("prefetch client initialized"))
}

// ─── T3.2 Multi-source speed probing ─────────────────────────────────────────

#[tauri::command]
pub async fn player_probe_sources(
    state: State<'_, AppState>,
    candidates: Vec<SourceProbeCandidate>,
    strategy: Option<String>,
    mode: Option<String>,
    timeout_ms: Option<u64>,
    force: Option<bool>,
) -> AppResult<Vec<SourceProbeResult>> {
    // Use recommended defaults directly (balanced / fast / 6000ms)
    let strat = strategy.unwrap_or_else(|| "balanced".to_string());
    let md = mode.unwrap_or_else(|| "fast".to_string());
    let timeout = timeout_ms.unwrap_or(6000);
    Ok(state
        .speed_test
        .probe_batch(candidates, &strat, &md, timeout, force.unwrap_or(false), 5)
        .await)
}

// ─── T3.4 Next-ep prefetch & hover thumbnail preview ─────────────────────────

#[tauri::command]
pub async fn player_prefetch_stream(
    state: State<'_, AppState>,
    url: String,
    headers: Option<MediaHttpHeaders>,
) -> AppResult<usize> {
    let target = url.trim();
    if !target.starts_with("http://") && !target.starts_with("https://") {
        return Ok(0);
    }
    // Allow PrismPlay's own authenticated loopback proxy port; enforce public SSRF guard otherwise.
    let local_proxy_prefix = format!("http://127.0.0.1:{}/", state.proxy.port());
    let allow_private = target.starts_with(&local_proxy_prefix);
    let parsed = match parse_proxy_url(target, allow_private) {
        Ok(u) => u,
        Err(_) => return Ok(0),
    };
    let client = shared_prefetch_client()?;
    let default_headers = MediaHttpHeaders::default();
    let header_map = build_sanitized_headers(
        headers.as_ref().unwrap_or(&default_headers),
        DEFAULT_BROWSER_UA,
        None,
        Some("bytes=0-131071"),
    );
    let resp = client.get(parsed).headers(header_map).send().await?;
    let bytes = resp.bytes().await.unwrap_or_default();
    Ok(bytes.len())
}

#[tauri::command]
pub async fn player_extract_thumbnail(
    state: State<'_, AppState>,
    stream_url: String,
    time_sec: f64,
    width: Option<u32>,
) -> AppResult<Option<String>> {
    let target = stream_url.trim();
    if target.is_empty() || target.starts_with('-') || !time_sec.is_finite() || time_sec < 0.0 {
        return Ok(None);
    }
    // Restrict ffmpeg inputs strictly to valid HTTP(S) URLs (own proxy or public remote) or existing local video files.
    let local_proxy_prefix = format!("http://127.0.0.1:{}/", state.proxy.port());
    if target.starts_with("http://") || target.starts_with("https://") {
        let allow_private = target.starts_with(&local_proxy_prefix);
        if parse_proxy_url(target, allow_private).is_err() {
            return Ok(None);
        }
    } else {
        let local_path = Path::new(target);
        if !local_path.is_file() || !is_video_file(target) {
            return Ok(None);
        }
    }
    let Ok(ffmpeg) = which::which("ffmpeg") else {
        return Ok(None);
    };

    // Quantize to 5-second buckets for aggressive disk cache hit rate
    let bucket_sec = ((time_sec / 5.0).round() as u64) * 5;
    let w = width.unwrap_or(192).clamp(96, 320);

    let mut hasher = Sha256::new();
    hasher.update(target.as_bytes());
    hasher.update(bucket_sec.to_le_bytes());
    hasher.update(w.to_le_bytes());
    let key = hex::encode(&hasher.finalize()[..10]);

    let thumb_dir = state.thumb_cache_dir.clone();
    let _ = tokio::fs::create_dir_all(&thumb_dir).await;
    let out_file = thumb_dir.join(format!("th_{key}.jpg"));

    if let Ok(bytes) = tokio::fs::read(&out_file).await {
        if !bytes.is_empty() {
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            return Ok(Some(format!("data:image/jpeg;base64,{b64}")));
        }
    }

    // Cap concurrent thumbnail extractions to 1 so rapid timeline scrubbing never spawns
    // parallel 4K ffmpeg decoders streaming through the local proxy.
    static THUMB_SEM: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    let sem = THUMB_SEM.get_or_init(|| tokio::sync::Semaphore::new(1));
    let Ok(_permit) = sem.try_acquire() else {
        return Ok(None);
    };

    let ts = format!("{bucket_sec}");
    let scale_arg = format!("scale={w}:-1:flags=fast_bilinear");
    let mut cmd = Command::new(ffmpeg);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-protocol_whitelist",
        "file,http,https,tcp,tls,crypto",
        "-threads",
        "1",
        "-ss",
        &ts,
        "-i",
        target,
        "-an",
        "-sn",
        "-dn",
        "-frames:v",
        "1",
        "-vf",
        &scale_arg,
        "-q:v",
        "8",
        "-y",
    ])
    .arg(&out_file)
    .kill_on_drop(true)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return Ok(None),
    };
    let ok = match tokio::time::timeout(Duration::from_secs(4), child.wait()).await {
        Ok(Ok(status)) => status.success(),
        _ => {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(200), child.wait()).await;
            false
        }
    };
    if !ok {
        let _ = tokio::fs::remove_file(&out_file).await;
        return Ok(None);
    }

    match tokio::fs::read(&out_file).await {
        Ok(bytes) if !bytes.is_empty() => {
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            Ok(Some(format!("data:image/jpeg;base64,{b64}")))
        }
        _ => Ok(None),
    }
}

// ─── T3.5 Subtitles: encoding detection, conversion & mpv styling ────────────

#[tauri::command]
pub async fn subtitle_prepare_and_load(
    state: State<'_, AppState>,
    path: String,
    load_to_mpv: Option<bool>,
) -> AppResult<PreparedSubtitleInfo> {
    let input = PathBuf::from(path.trim());
    let cache_dir = state.subtitle_cache_dir.clone();
    let info = tokio::task::spawn_blocking(move || prepare_local_subtitle(&input, &cache_dir))
        .await
        .map_err(|e| AppError::msg(format!("处理字幕失败: {e}")))??;

    if load_to_mpv.unwrap_or(true) {
        state
            .mpv
            .add_external_subtitle(&info.prepared_path, Some(&info.title))
            .await?;
    }
    Ok(info)
}

#[tauri::command]
pub async fn mpv_set_sub_delay(state: State<'_, AppState>, delay_sec: f64) -> AppResult<()> {
    state.mpv.set_sub_delay(delay_sec).await
}

#[tauri::command]
pub async fn mpv_set_sub_scale(state: State<'_, AppState>, scale: f64) -> AppResult<()> {
    state.mpv.set_sub_scale(scale).await
}

#[tauri::command]
pub async fn mpv_set_sub_pos(state: State<'_, AppState>, pos: f64) -> AppResult<()> {
    state.mpv.set_sub_pos(pos).await
}

// ─── Anime4K GLSL Super-Resolution Switcher ──────────────────────────────────

#[tauri::command]
pub async fn mpv_list_shader_presets() -> AppResult<Vec<ShaderPresetInfo>> {
    Ok(ShaderManager::list_presets())
}

#[tauri::command]
pub async fn mpv_set_shader(
    state: State<'_, AppState>,
    preset: String,
    scale: Option<f64>,
    persist: Option<bool>,
) -> AppResult<MpvState> {
    let target_scale = scale.unwrap_or_else(|| state.mpv.snapshot().active_shader_scale);
    let (norm_mode, norm_scale, paths) = state
        .shaders
        .resolve_shader_paths(&preset, target_scale)?;
    state
        .mpv
        .apply_shaders(&norm_mode, norm_scale, paths)
        .await?;

    if persist.unwrap_or(true) {
        let mut settings = state.db.load_settings()?;
        if settings.mpv.shader_preset != norm_mode
            || (settings.mpv.shader_scale - norm_scale).abs() > 0.01
        {
            settings.mpv.shader_preset = norm_mode.clone();
            settings.mpv.shader_scale = norm_scale;
            state.db.save_settings(&settings)?;
        }
    }

    tracing::info!(
        "[shader] {}",
        ShaderManager::display_label(&norm_mode, norm_scale)
    );
    Ok(state.mpv.snapshot())
}

// ─── T3.7 Danmaku Heatmap, Preload, Local XML Import & Filter I/O ────────────

#[tauri::command]
pub async fn danmaku_get_comments(
    state: State<'_, AppState>,
    episode_id: i64,
    traditional_to_simplified: Option<bool>,
    max_count: Option<usize>,
) -> AppResult<Vec<DanmakuRenderItem>> {
    let settings = state.db.load_settings()?;
    let to_simp = traditional_to_simplified.unwrap_or(settings.danmaku.traditional_to_simplified);
    let limit = max_count.unwrap_or(settings.danmaku.max_count);
    state
        .danmaku
        .get_cached_render_items(episode_id, to_simp, limit)
}

#[tauri::command]
pub async fn danmaku_get_heatmap(
    state: State<'_, AppState>,
    episode_id: i64,
    duration_sec: Option<f64>,
    bucket_count: Option<usize>,
) -> AppResult<Option<DanmakuHeatmapData>> {
    let settings = state.db.load_settings()?;
    state.danmaku.get_cached_heatmap(
        episode_id,
        settings.danmaku.time_shift_sec,
        duration_sec,
        bucket_count.unwrap_or(120),
    )
}

#[tauri::command]
pub async fn danmaku_preload_episode(
    state: State<'_, AppState>,
    episode_id: i64,
) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    if !settings.danmaku.enabled || !settings.danmaku.preload_next {
        return Ok(0);
    }
    state
        .danmaku
        .preload_episode(&settings.danmaku, episode_id)
        .await
}

#[tauri::command]
pub async fn danmaku_import_xml(
    state: State<'_, AppState>,
    file_path: Option<String>,
    raw_xml: Option<String>,
    title: Option<String>,
    apply_to_mpv: Option<bool>,
    visible: Option<bool>,
    override_settings: Option<DanmakuSettings>,
) -> AppResult<DanmakuLoadedInfo> {
    let settings = state.db.load_settings()?;
    let dm_cfg = override_settings.unwrap_or(settings.danmaku);
    let path_buf = file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let info = state
        .danmaku
        .import_local_xml(&dm_cfg, path_buf.as_deref(), raw_xml.as_deref(), title.as_deref())
        .await?;

    if apply_to_mpv.unwrap_or(true) {
        let _ = state.mpv.set_danmaku_visible(visible.unwrap_or(true)).await;
    }
    Ok(info)
}

#[tauri::command]
pub async fn danmaku_export_filters(
    state: State<'_, AppState>,
    file_path: Option<String>,
) -> AppResult<String> {
    let rules = state.db.list_danmaku_filters()?;
    let json = serde_json::to_string_pretty(&rules)?;
    if let Some(raw_path) = file_path {
        let trimmed = raw_path.trim();
        if !trimmed.is_empty() {
            let p = std::path::Path::new(trimmed);
            if let Some(parent) = p.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent)
                        .map_err(|e| AppError::msg(format!("创建导出目录失败: {e}")))?;
                }
            }
            std::fs::write(p, json.as_bytes())
                .map_err(|e| AppError::msg(format!("写入弹幕过滤规则文件失败: {e}")))?;
        }
    }
    Ok(json)
}

#[tauri::command]
pub async fn danmaku_import_filters(
    state: State<'_, AppState>,
    payload: String,
    replace: Option<bool>,
) -> AppResult<usize> {
    let trimmed = payload.trim();
    if trimmed.is_empty() {
        return Ok(0);
    }

    let parsed: Vec<(String, bool, String)> = if trimmed.starts_with('[') {
        let arr: Vec<serde_json::Value> = serde_json::from_str(trimmed)
            .map_err(|e| AppError::msg(format!("过滤规则 JSON 解析失败: {e}")))?;
        arr.into_iter()
            .filter_map(|v| {
                let pat = v
                    .get("pattern")
                    .or_else(|| v.get("keyword"))
                    .and_then(|x| x.as_str())?
                    .trim()
                    .to_string();
                if pat.is_empty() {
                    return None;
                }
                let is_regex = v
                    .get("isRegex")
                    .or_else(|| v.get("is_regex"))
                    .and_then(|x| x.as_bool())
                    .unwrap_or_else(|| v.get("type").and_then(|x| x.as_str()) == Some("regex"));
                let note = v
                    .get("note")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string();
                Some((pat, is_regex, note))
            })
            .collect()
    } else {
        // Plain-text: one rule per line; `/regex/` treated as regex
        trimmed
            .lines()
            .filter_map(|line| {
                let l = line.trim();
                if l.is_empty() || l.starts_with('#') {
                    return None;
                }
                if l.len() >= 3 && l.starts_with('/') && l.ends_with('/') {
                    Some((l[1..l.len() - 1].to_string(), true, String::new()))
                } else {
                    Some((l.to_string(), false, String::new()))
                }
            })
            .collect()
    };

    if replace.unwrap_or(false) {
        for r in state.db.list_danmaku_filters()? {
            let _ = state.db.delete_danmaku_filter(r.id);
        }
    }

    let existing: Vec<DanmakuFilterRule> = state.db.list_danmaku_filters()?;
    let mut added = 0usize;
    for (pat, is_regex, note) in parsed {
        if existing.iter().any(|r| r.pattern == pat && r.is_regex == is_regex) {
            continue;
        }
        if state.db.add_danmaku_filter(&pat, is_regex, &note).is_ok() {
            added += 1;
        }
    }
    Ok(added)
}

// ─── T3.9 Favorites Update Check, Completion & Play Record Cleanup ───────────

#[tauri::command]
pub async fn check_favorites_updates(
    state: State<'_, AppState>,
    max_items: Option<usize>,
) -> AppResult<FavoriteUpdateCheckSummary> {
    run_favorite_update_check(
        &state.db,
        &state.cms,
        Some(&state.scripts),
        Some(&state.tvbox),
        max_items.unwrap_or(60),
    )
    .await
}

#[tauri::command]
pub async fn set_favorite_completed(
    state: State<'_, AppState>,
    key: String,
    completed: bool,
) -> AppResult<()> {
    if let Some(mut item) = state.db.get_favorite(&key)? {
        item.is_completed = completed;
        state.db.upsert_favorite(&item)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn remove_favorites_batch(
    state: State<'_, AppState>,
    keys: Vec<String>,
) -> AppResult<usize> {
    let mut count = 0usize;
    for k in keys {
        if state.db.remove_favorite(&k).is_ok() {
            count += 1;
        }
    }
    Ok(count)
}

#[tauri::command]
pub async fn cleanup_old_play_records(
    state: State<'_, AppState>,
    max_records: Option<usize>,
) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    let limit = max_records.unwrap_or(settings.site.max_play_records);
    if limit == 0 {
        return Ok(0);
    }
    state.db.cleanup_old_play_records(limit)
}
