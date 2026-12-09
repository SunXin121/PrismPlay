use crate::ad_filter::DEFAULT_CUSTOM_AD_FILTER_TEMPLATE;
use crate::cms::{
    apply_config_file, cms_video_to_unified_session, export_current_config_json,
};
use crate::commands::AppState;
use crate::error::{AppError, AppResult};
use crate::models::{
    AdFilterConfig, AdFilterTestResult, AppSettings, CmsCategoryNode, CmsPagedResult,
    CmsVideoItem, ConfigFileBundle, ConfigMergeSummary, ConfigSubscriptionSettings,
    ScriptResolvedPlayUrl, SourceScriptImportItem, SourceScriptRecord, SourceScriptSummary,
    SourceScriptTestResult, SourceValidationProgressEvent, SourceValidationResult,
    TvBoxBridgeConfigLoadResult, TvBoxBridgeCredentialStatus, TvBoxBridgeLoadedSite,
    TvBoxBridgeOverview, TvBoxBridgePlayResult, TvBoxBridgeProbeItem, TvBoxBridgeProbeResult,
    TvBoxBridgeSiteConfig, TvBoxBridgeSiteInfo, UnifiedPlaySession, UnifiedSourceListItem,
    VideoSourceConfig,
};
use crate::script_engine::{
    build_script_source_key, parse_script_source_value, DEFAULT_SOURCE_SCRIPT_TEMPLATE,
};
use crate::tvbox::{
    build_site_catalog, build_tvbox_source_value, clear_tvbox_associations,
    count_synced_tvbox_lives, get_active_config_url, is_local_site_api, is_searchable_site,
    parse_tvbox_source_value, resolve_endpoint,
};
use chrono::Utc;
use futures_util::stream::{self, StreamExt};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

fn build_unified_admin_sources(
    cms_sources: Vec<VideoSourceConfig>,
    settings: &AppSettings,
) -> Vec<UnifiedSourceListItem> {
    let pinned_set: HashSet<&str> = settings
        .sources
        .pinned_sources
        .iter()
        .map(String::as_str)
        .collect();

    let mut items: Vec<UnifiedSourceListItem> = cms_sources
        .into_iter()
        .map(|s| UnifiedSourceListItem {
            is_pinned: pinned_set.contains(s.key.as_str()),
            key: s.key,
            name: s.name,
            api: s.api,
            detail: s.detail,
            kind: "cms".to_string(),
            from: s.from,
            disabled: s.disabled,
            proxy_mode: s.proxy_mode,
            weight: s.weight,
        })
        .collect();

    let bridge = &settings.sources.tvbox_bridge;
    if get_active_config_url(bridge).is_some() {
        let blocked: HashSet<&str> = bridge
            .blocked_local_sites
            .iter()
            .map(String::as_str)
            .collect();
        for site in &bridge.sites {
            if blocked.contains(site.key.as_str()) || !is_searchable_site(site) {
                continue;
            }
            if site.api.as_deref().is_some_and(is_local_site_api) {
                continue;
            }
            let full_key = build_tvbox_source_value(&site.key);
            items.push(UnifiedSourceListItem {
                is_pinned: pinned_set.contains(full_key.as_str()),
                key: full_key,
                name: if site.name.trim().is_empty() {
                    site.key.clone()
                } else {
                    site.name.clone()
                },
                api: site.api.clone().unwrap_or_default(),
                detail: String::new(),
                kind: "tvbox".to_string(),
                from: "config".to_string(),
                disabled: !site.enabled,
                proxy_mode: false,
                weight: site.weight,
            });
        }
    }

    let order_map: HashMap<&str, usize> = settings
        .sources
        .video_source_order
        .iter()
        .enumerate()
        .map(|(i, k)| (k.as_str(), i))
        .collect();

    if !order_map.is_empty() {
        items.sort_by_key(|item| {
            order_map
                .get(item.key.as_str())
                .copied()
                .unwrap_or(usize::MAX)
        });
    }

    items
}

fn find_active_tvbox_site<'a>(
    settings: &'a AppSettings,
    site_key: &str,
) -> Option<&'a TvBoxBridgeSiteConfig> {
    let bridge = &settings.sources.tvbox_bridge;
    get_active_config_url(bridge)?;
    if bridge.blocked_local_sites.iter().any(|k| k == site_key) {
        return None;
    }
    bridge.sites.iter().find(|s| {
        s.key == site_key
            && s.enabled
            && !s.unsupported
            && !s.api.as_deref().is_some_and(is_local_site_api)
    })
}

fn emit_sources_changed(app: &AppHandle) {
    let _ = app.emit("sources:changed", serde_json::json!({ "ts": Utc::now().timestamp_millis() }));
}

// ─── T1.2: Video Source Management CRUD, Sorting, Validation & Cleanup ───────

#[tauri::command]
pub async fn sources_list_admin(
    state: State<'_, AppState>,
) -> AppResult<Vec<UnifiedSourceListItem>> {
    let cms_sources = state.db.list_video_sources()?;
    let settings = state.db.load_settings()?;
    Ok(build_unified_admin_sources(cms_sources, &settings))
}

#[tauri::command]
pub async fn sources_save_cms(
    app: AppHandle,
    state: State<'_, AppState>,
    source: VideoSourceConfig,
) -> AppResult<VideoSourceConfig> {
    let saved = state.db.upsert_video_source(&source)?;
    let mut settings = state.db.load_settings()?;
    if !settings
        .sources
        .video_source_order
        .iter()
        .any(|k| k == &saved.key)
    {
        settings.sources.video_source_order.push(saved.key.clone());
        let _ = state.db.save_settings(&settings);
    }
    emit_sources_changed(&app);
    Ok(saved)
}

#[tauri::command]
pub async fn sources_delete_cms(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> AppResult<bool> {
    let clean = key.trim();
    let removed = state.db.delete_video_source(clean)?;
    if removed {
        let mut settings = state.db.load_settings()?;
        settings.sources.video_source_order.retain(|k| k != clean);
        settings.sources.pinned_sources.retain(|k| k != clean);
        state.db.save_settings(&settings)?;
        emit_sources_changed(&app);
    }
    Ok(removed)
}

#[tauri::command]
pub async fn sources_toggle_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    disabled: bool,
) -> AppResult<()> {
    let clean = key.trim();
    if let Some(site_key) = parse_tvbox_source_value(clean) {
        let mut settings = state.db.load_settings()?;
        let site = settings
            .sources
            .tvbox_bridge
            .sites
            .iter_mut()
            .find(|s| s.key == site_key)
            .ok_or_else(|| AppError::msg(format!("未找到 TVBox 站点: {site_key}")))?;
        site.enabled = !disabled;
        state.db.save_settings(&settings)?;
    } else {
        let affected = state
            .db
            .set_video_sources_disabled(&[clean.to_string()], disabled)?;
        if affected == 0 {
            return Err(AppError::msg(format!("未找到视频源: {clean}")));
        }
    }
    emit_sources_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn sources_update_weight(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    weight: i32,
) -> AppResult<()> {
    let clean = key.trim();
    let clamped = weight.clamp(0, 100);
    if let Some(site_key) = parse_tvbox_source_value(clean) {
        let mut settings = state.db.load_settings()?;
        let site = settings
            .sources
            .tvbox_bridge
            .sites
            .iter_mut()
            .find(|s| s.key == site_key)
            .ok_or_else(|| AppError::msg(format!("未找到 TVBox 站点: {site_key}")))?;
        site.weight = clamped;
        state.db.save_settings(&settings)?;
    } else {
        let mut src = state
            .db
            .get_video_source(clean)?
            .ok_or_else(|| AppError::msg(format!("未找到视频源: {clean}")))?;
        src.weight = clamped;
        src.updated_at = Utc::now().timestamp();
        state.db.upsert_video_source(&src)?;
    }
    emit_sources_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn sources_set_proxy_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    proxy_mode: bool,
) -> AppResult<()> {
    let mut src = state
        .db
        .get_video_source(&key)?
        .ok_or_else(|| AppError::msg(format!("未找到 CMS 视频源: {key}")))?;
    src.proxy_mode = proxy_mode;
    src.updated_at = Utc::now().timestamp();
    state.db.upsert_video_source(&src)?;
    emit_sources_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn sources_reorder(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_keys: Vec<String>,
) -> AppResult<()> {
    let mut dedup = Vec::new();
    let mut seen = HashSet::new();
    for k in ordered_keys {
        let t = k.trim();
        if !t.is_empty() && seen.insert(t.to_string()) {
            dedup.push(t.to_string());
        }
    }
    state.db.apply_video_sources_order(&dedup)?;

    let mut settings = state.db.load_settings()?;
    let pos_map: HashMap<&str, usize> = dedup
        .iter()
        .enumerate()
        .map(|(i, k)| (k.as_str(), i))
        .collect();
    settings.sources.tvbox_bridge.sites.sort_by_key(|s| {
        let full = build_tvbox_source_value(&s.key);
        pos_map.get(full.as_str()).copied().unwrap_or(usize::MAX)
    });
    settings.sources.video_source_order = dedup;
    state.db.save_settings(&settings)?;
    emit_sources_changed(&app);
    Ok(())
}

#[tauri::command]
pub async fn sources_toggle_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> AppResult<Vec<String>> {
    let clean = key.trim().to_string();
    if clean.is_empty() {
        return Err(AppError::msg("视频源 Key 不能为空"));
    }
    let mut settings = state.db.load_settings()?;
    if let Some(pos) = settings
        .sources
        .pinned_sources
        .iter()
        .position(|k| k == &clean)
    {
        settings.sources.pinned_sources.remove(pos);
    } else {
        settings.sources.pinned_sources.insert(0, clean);
    }
    state.db.save_settings(&settings)?;
    emit_sources_changed(&app);
    Ok(settings.sources.pinned_sources)
}

#[tauri::command]
pub async fn sources_set_disabled_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    keys: Vec<String>,
    disabled: bool,
) -> AppResult<usize> {
    let mut cms_keys = Vec::new();
    let mut tvbox_keys = HashSet::new();
    for k in keys {
        let t = k.trim();
        if let Some(sk) = parse_tvbox_source_value(t) {
            tvbox_keys.insert(sk.to_string());
        } else if !t.is_empty() {
            cms_keys.push(t.to_string());
        }
    }

    let mut affected = state.db.set_video_sources_disabled(&cms_keys, disabled)?;
    if !tvbox_keys.is_empty() {
        let mut settings = state.db.load_settings()?;
        for s in &mut settings.sources.tvbox_bridge.sites {
            if tvbox_keys.contains(&s.key) {
                s.enabled = !disabled;
                affected += 1;
            }
        }
        state.db.save_settings(&settings)?;
    }
    if affected > 0 {
        emit_sources_changed(&app);
    }
    Ok(affected)
}

#[tauri::command]
pub async fn sources_validate_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    keyword: String,
    keys: Option<Vec<String>>,
    timeout_ms: Option<u64>,
) -> AppResult<Vec<SourceValidationResult>> {
    let all_cms = state.db.list_video_sources()?;
    let target_set: Option<HashSet<String>> = keys.map(|list| list.into_iter().collect());
    let targets: Vec<VideoSourceConfig> = all_cms
        .into_iter()
        .filter(|s| target_set.as_ref().is_none_or(|set| set.contains(&s.key)))
        .collect();

    let total = targets.len();
    if total == 0 {
        return Ok(Vec::new());
    }

    let kw = if keyword.trim().is_empty() {
        "斗罗".to_string()
    } else {
        keyword.trim().to_string()
    };
    let timeout = timeout_ms.unwrap_or(10_000).clamp(2000, 30_000);
    let completed = Arc::new(AtomicUsize::new(0));
    let cms = state.cms.clone();

    let results: Vec<SourceValidationResult> = stream::iter(targets)
        .map(|site| {
            let cms = cms.clone();
            let kw = kw.clone();
            let app = app.clone();
            let completed = completed.clone();
            async move {
                let res = cms.validate_source(&site, &kw, timeout).await;
                let done = completed.fetch_add(1, Ordering::SeqCst) + 1;
                let _ = app.emit(
                    "sources:validate_progress",
                    SourceValidationProgressEvent {
                        completed: done,
                        total,
                        result: res.clone(),
                    },
                );
                res
            }
        })
        .buffer_unordered(6)
        .collect()
        .await;

    Ok(results)
}

// ─── T1.3: Config File & Subscription Management ─────────────────────────────

#[tauri::command]
pub async fn config_file_get(state: State<'_, AppState>) -> AppResult<ConfigFileBundle> {
    let settings = state.db.load_settings()?;
    let sources = state.db.list_video_sources()?;
    let lives = state.db.list_live_source_stubs()?;
    let config_file = export_current_config_json(&state.db)?;
    let config_origin_count = sources.iter().filter(|s| s.from == "config").count();
    let custom_origin_count = sources.len().saturating_sub(config_origin_count);
    Ok(ConfigFileBundle {
        config_file,
        subscription: settings.sources.subscription,
        cms_count: sources.len(),
        config_origin_count,
        custom_origin_count,
        live_count: lives.len(),
    })
}

#[tauri::command]
pub async fn config_file_save(
    app: AppHandle,
    state: State<'_, AppState>,
    config_file: String,
    subscription_url: Option<String>,
    auto_update: Option<bool>,
    proxy: Option<String>,
    prune_removed: Option<bool>,
) -> AppResult<ConfigMergeSummary> {
    let prev = state.db.load_settings()?.sources.subscription;
    let next_sub = ConfigSubscriptionSettings {
        url: subscription_url
            .map(|s| s.trim().to_string())
            .unwrap_or(prev.url),
        auto_update: auto_update.unwrap_or(prev.auto_update),
        last_check: prev.last_check,
        proxy: proxy
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .unwrap_or(prev.proxy),
    };
    let summary = apply_config_file(
        &state.db,
        &config_file,
        Some(next_sub.clone()),
        prune_removed.unwrap_or(false),
    )?;
    let _ = state
        .scheduler
        .update_task("config_subscription", Some(next_sub.auto_update && !next_sub.url.is_empty()), None);
    emit_sources_changed(&app);
    Ok(summary)
}

#[tauri::command]
pub async fn config_subscription_pull(
    app: AppHandle,
    state: State<'_, AppState>,
    url: Option<String>,
    proxy: Option<String>,
    auto_update: Option<bool>,
    prune_removed: Option<bool>,
) -> AppResult<ConfigMergeSummary> {
    let prev = state.db.load_settings()?.sources.subscription;
    let target_url = url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| prev.url.clone());
    if target_url.is_empty() {
        return Err(AppError::msg("请先填写配置订阅 URL"));
    }
    let effective_proxy = proxy
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .unwrap_or_else(|| prev.proxy.clone());

    let raw = state
        .cms
        .fetch_subscription_raw(
            &target_url,
            if effective_proxy.is_empty() {
                None
            } else {
                Some(&effective_proxy)
            },
        )
        .await?;

    let next_sub = ConfigSubscriptionSettings {
        url: target_url,
        auto_update: auto_update.unwrap_or(prev.auto_update),
        last_check: Utc::now().to_rfc3339(),
        proxy: effective_proxy,
    };
    let summary = apply_config_file(
        &state.db,
        &raw,
        Some(next_sub.clone()),
        prune_removed.unwrap_or(false),
    )?;
    let _ = state
        .scheduler
        .update_task("config_subscription", Some(next_sub.auto_update), None);
    emit_sources_changed(&app);
    Ok(summary)
}

// ─── T1.1 / T1.4: Source Search, Category Browse & Unified Detail ────────────

#[tauri::command]
pub async fn source_browse_list_sources(
    state: State<'_, AppState>,
    source_type: Option<String>, // "normal" | "tvbox" | "script" | "all"
) -> AppResult<Vec<UnifiedSourceListItem>> {
    let kind_filter = source_type
        .as_deref()
        .map(str::trim)
        .unwrap_or("normal")
        .to_ascii_lowercase();
    let settings = state.db.load_settings()?;
    let pinned_set: HashSet<&str> = settings
        .sources
        .pinned_sources
        .iter()
        .map(String::as_str)
        .collect();

    let mut out = Vec::new();
    if matches!(kind_filter.as_str(), "normal" | "cms" | "tvbox" | "all") {
        let cms = state.db.list_video_sources()?;
        let unified = build_unified_admin_sources(cms, &settings);
        for item in unified {
            if item.disabled {
                continue;
            }
            if (kind_filter == "normal" || kind_filter == "cms") && item.kind != "cms" {
                continue;
            }
            if kind_filter == "tvbox" && item.kind != "tvbox" {
                continue;
            }
            out.push(item);
        }
    }

    if matches!(kind_filter.as_str(), "script" | "all") {
        let scripts = state.db.list_source_scripts()?;
        for sc in scripts {
            if !sc.enabled {
                continue;
            }
            let skey = build_script_source_key(&sc.key);
            out.push(UnifiedSourceListItem {
                key: skey.clone(),
                name: sc.name,
                api: String::new(),
                detail: sc.description,
                kind: "script".to_string(),
                from: "custom".to_string(),
                disabled: false,
                proxy_mode: false,
                weight: 0,
                is_pinned: pinned_set.contains(skey.as_str()),
            });
        }
    }

    // Put user-pinned sources first while preserving relative order inside pinned & unpinned groups
    let pin_pos: HashMap<&str, usize> = settings
        .sources
        .pinned_sources
        .iter()
        .enumerate()
        .map(|(i, k)| (k.as_str(), i))
        .collect();
    out.sort_by_key(|item| {
        if let Some(&idx) = pin_pos.get(item.key.as_str()) {
            (0u8, idx)
        } else {
            (1u8, 0)
        }
    });

    Ok(out)
}

#[tauri::command]
pub async fn source_browse_categories(
    state: State<'_, AppState>,
    source_key: String,
) -> AppResult<Vec<CmsCategoryNode>> {
    let settings = state.db.load_settings()?;
    let disable_yellow = settings.sources.disable_yellow_filter;

    if let Some(site_key) = parse_tvbox_source_value(&source_key) {
        let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
            .ok_or_else(|| AppError::msg("TVBox 桥接未启用或未加载订阅"))?;
        let site = find_active_tvbox_site(&settings, site_key)
            .ok_or_else(|| AppError::msg("该 TVBox 源不可用或已禁用"))?;
        let home = state
            .tvbox
            .browse_home(&ep, site, state.proxy.port(), disable_yellow)
            .await?;
        return Ok(home.categories);
    }

    let site = state
        .db
        .get_video_source(&source_key)?
        .filter(|s| !s.disabled)
        .ok_or_else(|| AppError::msg(format!("未找到可用视频源: {source_key}")))?;
    state.cms.get_categories(&site, disable_yellow).await
}

#[tauri::command]
pub async fn source_browse_videos(
    state: State<'_, AppState>,
    source_key: String,
    category_id: String,
    page: Option<usize>,
) -> AppResult<CmsPagedResult> {
    let settings = state.db.load_settings()?;
    let disable_yellow = settings.sources.disable_yellow_filter;
    let pg = page.unwrap_or(1).max(1);

    if let Some(site_key) = parse_tvbox_source_value(&source_key) {
        let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
            .ok_or_else(|| AppError::msg("TVBox 桥接未启用或未加载订阅"))?;
        let site = find_active_tvbox_site(&settings, site_key)
            .ok_or_else(|| AppError::msg("该 TVBox 源不可用或已禁用"))?;
        return state
            .tvbox
            .browse_category(&ep, site, &category_id, pg, state.proxy.port(), disable_yellow)
            .await;
    }

    let site = state
        .db
        .get_video_source(&source_key)?
        .filter(|s| !s.disabled)
        .ok_or_else(|| AppError::msg(format!("未找到可用视频源: {source_key}")))?;
    state
        .cms
        .get_videos(&site, &category_id, pg, disable_yellow)
        .await
}

#[tauri::command]
pub async fn source_browse_search(
    state: State<'_, AppState>,
    source_key: String,
    keyword: String,
    page: Option<usize>,
) -> AppResult<CmsPagedResult> {
    let pg = page.unwrap_or(1).max(1);

    if let Some((script_key, sub_id)) = parse_script_source_value(&source_key) {
        let script = state
            .db
            .get_source_script_by_key(&script_key)?
            .filter(|s| s.enabled)
            .ok_or_else(|| AppError::msg(format!("脚本源「{script_key}」不存在或已停用")))?;
        return state
            .scripts
            .search(&script, &keyword, pg, Some(&sub_id))
            .await;
    }

    let settings = state.db.load_settings()?;
    let disable_yellow = settings.sources.disable_yellow_filter;

    if let Some(site_key) = parse_tvbox_source_value(&source_key) {
        let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
            .ok_or_else(|| AppError::msg("TVBox 桥接未启用或未加载订阅"))?;
        let site = find_active_tvbox_site(&settings, site_key)
            .ok_or_else(|| AppError::msg("该 TVBox 源不可用或已禁用"))?;
        return state
            .tvbox
            .search_site(&ep, site, &keyword, pg, state.proxy.port(), disable_yellow)
            .await;
    }

    let site = state
        .db
        .get_video_source(&source_key)?
        .filter(|s| !s.disabled)
        .ok_or_else(|| AppError::msg(format!("未找到可用视频源: {source_key}")))?;
    state
        .cms
        .search_page(&site, &keyword, pg, disable_yellow)
        .await
}

#[tauri::command]
pub async fn source_get_detail_session(
    state: State<'_, AppState>,
    source_key: String,
    item_id: String,
) -> AppResult<UnifiedPlaySession> {
    if let Some((script_key, sub_id)) = parse_script_source_value(&source_key) {
        let script = state
            .db
            .get_source_script_by_key(&script_key)?
            .filter(|s| s.enabled)
            .ok_or_else(|| AppError::msg(format!("脚本源「{script_key}」不存在或已停用")))?;
        return state
            .scripts
            .get_detail_session(&script, &item_id, Some(&sub_id))
            .await;
    }

    if let Some(site_key) = parse_tvbox_source_value(&source_key) {
        let settings = state.db.load_settings()?;
        let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
            .ok_or_else(|| AppError::msg("TVBox 桥接未启用或未加载订阅"))?;
        let site = find_active_tvbox_site(&settings, site_key)
            .ok_or_else(|| AppError::msg("该 TVBox 源不可用或已禁用"))?;
        return state
            .tvbox
            .get_detail_session(&ep, site, &item_id, state.proxy.port())
            .await;
    }

    let site = state
        .db
        .get_video_source(&source_key)?
        .filter(|s| !s.disabled)
        .ok_or_else(|| AppError::msg(format!("未找到可用视频源: {source_key}")))?;
    let detail = state.cms.get_detail(&site, &item_id).await?;
    Ok(cms_video_to_unified_session(&site, &detail))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiSourceSearchResponse {
    pub results: Vec<CmsVideoItem>,
    pub searched_sources: usize,
    pub failed_sources: usize,
}

/// Concurrent multi-source search across enabled CMS, TVBox, and script sources.
#[tauri::command]
pub async fn sources_search_multi(
    state: State<'_, AppState>,
    keyword: String,
) -> AppResult<MultiSourceSearchResponse> {
    let kw = keyword.trim().to_string();
    if kw.is_empty() {
        return Ok(MultiSourceSearchResponse {
            results: Vec::new(),
            searched_sources: 0,
            failed_sources: 0,
        });
    }

    let settings = state.db.load_settings()?;
    let disable_yellow = settings.sources.disable_yellow_filter;
    let proxy_port = state.proxy.port();

    enum Target {
        Cms(VideoSourceConfig),
        TvBox(crate::tvbox::TvBoxEndpoint, TvBoxBridgeSiteConfig),
        Script(SourceScriptRecord),
    }

    let mut targets: Vec<(i32, Target)> = Vec::new();

    for s in state.db.list_video_sources()? {
        if !s.disabled {
            targets.push((s.weight, Target::Cms(s)));
        }
    }

    if let Some(ep) = resolve_endpoint(&settings.sources.tvbox_bridge, true) {
        let blocked: HashSet<&str> = settings
            .sources
            .tvbox_bridge
            .blocked_local_sites
            .iter()
            .map(String::as_str)
            .collect();
        for site in &settings.sources.tvbox_bridge.sites {
            if site.enabled
                && is_searchable_site(site)
                && !blocked.contains(site.key.as_str())
                && !site.api.as_deref().is_some_and(is_local_site_api)
            {
                targets.push((site.weight, Target::TvBox(ep.clone(), site.clone())));
            }
        }
    }

    for sc in state.db.list_source_scripts()? {
        if sc.enabled {
            let hooks = state.scripts.detect_hooks(&sc.code);
            if hooks.iter().any(|h| h == "search") {
                targets.push((0, Target::Script(sc)));
            }
        }
    }

    // Higher weight sources first
    targets.sort_by_key(|a| std::cmp::Reverse(a.0));
    let searched_sources = targets.len();
    let cms_svc = state.cms.clone();
    let tvbox_svc = state.tvbox.clone();
    let script_svc = state.scripts.clone();

    let per_source: Vec<(i32, Result<Vec<CmsVideoItem>, AppError>)> = stream::iter(targets)
        .map(|(weight, target)| {
            let kw = kw.clone();
            let cms_svc = cms_svc.clone();
            let tvbox_svc = tvbox_svc.clone();
            let script_svc = script_svc.clone();
            async move {
                let res = match target {
                    Target::Cms(site) => cms_svc
                        .search_page(&site, &kw, 1, disable_yellow)
                        .await
                        .map(|p| p.results),
                    Target::TvBox(ep, site) => tvbox_svc
                        .search_site(&ep, &site, &kw, 1, proxy_port, disable_yellow)
                        .await
                        .map(|p| p.results),
                    Target::Script(sc) => script_svc
                        .search(&sc, &kw, 1, None)
                        .await
                        .map(|p| p.results),
                };
                (weight, res)
            }
        })
        .buffer_unordered(8)
        .collect()
        .await;

    let mut failed_sources = 0usize;
    let mut bucketed: Vec<(i32, Vec<CmsVideoItem>)> = Vec::new();
    for (w, res) in per_source {
        match res {
            Ok(items) => bucketed.push((w, items)),
            Err(_) => failed_sources += 1,
        }
    }
    bucketed.sort_by_key(|a| std::cmp::Reverse(a.0));
    let results: Vec<CmsVideoItem> = bucketed.into_iter().flat_map(|(_, v)| v).collect();

    Ok(MultiSourceSearchResponse {
        results,
        searched_sources,
        failed_sources,
    })
}

// ─── T1.5 ~ T1.7: Source Script Engine & Advanced Recommendation ─────────────

#[tauri::command]
pub async fn scripts_list(state: State<'_, AppState>) -> AppResult<Vec<SourceScriptRecord>> {
    let mut items = state.db.list_source_scripts()?;
    for item in &mut items {
        item.hooks = state.scripts.detect_hooks(&item.code);
    }
    Ok(items)
}

#[tauri::command]
pub async fn scripts_get_template() -> AppResult<String> {
    Ok(DEFAULT_SOURCE_SCRIPT_TEMPLATE.to_string())
}

#[tauri::command]
pub async fn scripts_save(
    app: AppHandle,
    state: State<'_, AppState>,
    script: SourceScriptRecord,
) -> AppResult<SourceScriptRecord> {
    let mut saved = state.db.save_source_script(&script)?;
    state.scripts.clear_cache_for_script(&saved.id);
    saved.hooks = state.scripts.detect_hooks(&saved.code);
    emit_sources_changed(&app);
    Ok(saved)
}

#[tauri::command]
pub async fn scripts_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<bool> {
    if let Some(key) = state.db.delete_source_script(&id)? {
        state.scripts.clear_cache_for_script(&id);
        let skey = build_script_source_key(&key);
        let mut settings = state.db.load_settings()?;
        settings.sources.pinned_sources.retain(|k| k != &skey);
        state.db.save_settings(&settings)?;
        emit_sources_changed(&app);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub async fn scripts_toggle(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<SourceScriptRecord> {
    let mut rec = state.db.toggle_source_script(&id)?;
    state.scripts.clear_cache_for_script(&rec.id);
    rec.hooks = state.scripts.detect_hooks(&rec.code);
    emit_sources_changed(&app);
    Ok(rec)
}

#[tauri::command]
pub async fn scripts_import(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<SourceScriptImportItem>,
) -> AppResult<Vec<SourceScriptRecord>> {
    if items.is_empty() {
        return Err(AppError::msg("导入列表不能为空"));
    }
    let mut out = Vec::new();
    for item in items {
        let key = item.key.trim();
        let name = item.name.trim();
        if key.is_empty() || name.is_empty() || item.code.trim().is_empty() {
            return Err(AppError::msg("导入脚本缺少必要字段: key / name / code"));
        }
        let existing = state.db.get_source_script_by_key(key)?;
        let config_json = match item.config {
            Some(map) => serde_json::to_string(&map)?,
            None => existing
                .as_ref()
                .map(|e| e.config_json.clone())
                .unwrap_or_else(|| "{}".to_string()),
        };
        let to_save = SourceScriptRecord {
            id: existing.as_ref().map(|e| e.id.clone()).unwrap_or_default(),
            key: key.to_string(),
            name: name.to_string(),
            description: item.description.unwrap_or_default(),
            enabled: item
                .enabled
                .or_else(|| existing.as_ref().map(|e| e.enabled))
                .unwrap_or(true),
            code: item.code,
            config_json,
            ..Default::default()
        };
        let mut saved = state.db.save_source_script(&to_save)?;
        saved.hooks = state.scripts.detect_hooks(&saved.code);
        out.push(saved);
    }
    state.scripts.clear_cache_all();
    emit_sources_changed(&app);
    Ok(out)
}

#[tauri::command]
pub async fn scripts_export(
    state: State<'_, AppState>,
    ids: Option<Vec<String>>,
) -> AppResult<String> {
    let filter: Option<HashSet<String>> = ids.map(|v| v.into_iter().collect());
    let items: Vec<Value> = state
        .db
        .list_source_scripts()?
        .into_iter()
        .filter(|s| filter.as_ref().is_none_or(|f| f.contains(&s.id)))
        .map(|s| {
            let cfg: Value = serde_json::from_str(&s.config_json).unwrap_or_else(|_| serde_json::json!({}));
            let mut obj = serde_json::Map::new();
            obj.insert("key".into(), Value::String(s.key));
            obj.insert("name".into(), Value::String(s.name));
            obj.insert("description".into(), Value::String(s.description));
            obj.insert("enabled".into(), Value::Bool(s.enabled));
            obj.insert("code".into(), Value::String(s.code));
            if cfg.as_object().is_some_and(|m| !m.is_empty()) {
                obj.insert("config".into(), cfg);
            }
            Value::Object(obj)
        })
        .collect();
    if items.len() == 1 {
        Ok(serde_json::to_string_pretty(&items[0])?)
    } else {
        Ok(serde_json::to_string_pretty(&items)?)
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn scripts_test(
    state: State<'_, AppState>,
    code: String,
    hook: String,
    payload: Option<Value>,
    key: Option<String>,
    name: Option<String>,
    config_json: Option<String>,
    timeout_ms: Option<u64>,
) -> AppResult<SourceScriptTestResult> {
    let temp = SourceScriptRecord {
        id: format!(
            "test-{}",
            key.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("sandbox")
        ),
        key: key.unwrap_or_else(|| "test-script".to_string()),
        name: name.unwrap_or_else(|| "测试脚本".to_string()),
        description: String::new(),
        enabled: true,
        version: "test".to_string(),
        code,
        config_json: config_json.unwrap_or_else(|| "{}".to_string()),
        created_at: 0,
        updated_at: 0,
        hooks: Vec::new(),
    };
    Ok(state
        .scripts
        .execute_hook(
            &temp,
            hook.trim(),
            payload.unwrap_or_else(|| serde_json::json!({})),
            None,
            timeout_ms,
        )
        .await)
}

#[tauri::command]
pub async fn scripts_list_recommend_sources(
    state: State<'_, AppState>,
) -> AppResult<Vec<SourceScriptSummary>> {
    let scripts = state.db.list_source_scripts()?;
    let mut out = Vec::new();
    for s in scripts {
        if !s.enabled {
            continue;
        }
        let hooks = state.scripts.detect_hooks(&s.code);
        if !hooks.iter().any(|h| h == "recommend") {
            continue;
        }
        out.push(SourceScriptSummary {
            id: s.id,
            key: s.key,
            name: s.name,
            description: s.description,
            version: s.version,
            updated_at: s.updated_at,
            hooks,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn scripts_get_recommend(
    state: State<'_, AppState>,
    script_key: String,
    page: Option<usize>,
) -> AppResult<CmsPagedResult> {
    let script = state
        .db
        .get_source_script_by_key(&script_key)?
        .filter(|s| s.enabled)
        .ok_or_else(|| AppError::msg(format!("脚本「{script_key}」不存在或已停用")))?;
    state.scripts.recommend(&script, page.unwrap_or(1).max(1)).await
}

#[tauri::command]
pub async fn scripts_resolve_play_url(
    state: State<'_, AppState>,
    script_key: String,
    source_id: String,
    episode_index: usize,
    play_url: String,
) -> AppResult<ScriptResolvedPlayUrl> {
    let script = state
        .db
        .get_source_script_by_key(&script_key)?
        .filter(|s| s.enabled)
        .ok_or_else(|| AppError::msg(format!("脚本「{script_key}」不存在或已停用")))?;
    state
        .scripts
        .resolve_play_url(&script, &play_url, &source_id, episode_index)
        .await
}

// ─── T1.8: TVBox Bridge & Multi-Repo Depot ───────────────────────────────────

async fn build_tvbox_overview(state: &AppState, probe_remote: bool) -> AppResult<TvBoxBridgeOverview> {
    let mut settings = state.db.load_settings()?;
    let active_config_url = get_active_config_url(&settings.sources.tvbox_bridge);
    let synced_live_count = count_synced_tvbox_lives(&state.db);

    let fallback_sites = |cfg: &crate::models::TvBoxBridgeConfig| -> Vec<TvBoxBridgeSiteInfo> {
        let blocked: HashSet<&str> = cfg.blocked_local_sites.iter().map(String::as_str).collect();
        cfg.sites
            .iter()
            .map(|s| {
                let api = s.api.clone().unwrap_or_default();
                let is_local = is_local_site_api(&api);
                TvBoxBridgeSiteInfo {
                    key: s.key.clone(),
                    name: s.name.clone(),
                    site_type: s.site_type.unwrap_or(0),
                    api,
                    uses_companion: None,
                    engine: s.engine.clone(),
                    unsupported: Some(s.unsupported),
                    searchable: s.searchable,
                    login_site_key: None,
                    loaded: None,
                    is_local,
                    blocked: is_local || blocked.contains(s.key.as_str()),
                    enabled: s.enabled,
                    weight: s.weight,
                }
            })
            .collect()
    };

    if !probe_remote {
        let sites = fallback_sites(&settings.sources.tvbox_bridge);
        return Ok(TvBoxBridgeOverview {
            config: settings.sources.tvbox_bridge,
            active_config_url,
            status: None,
            status_error: None,
            sites,
            synced_live_count,
        });
    }

    let Some(ep) = resolve_endpoint(&settings.sources.tvbox_bridge, false) else {
        let sites = fallback_sites(&settings.sources.tvbox_bridge);
        return Ok(TvBoxBridgeOverview {
            config: settings.sources.tvbox_bridge,
            active_config_url,
            status: None,
            status_error: None,
            sites,
            synced_live_count,
        });
    };

    let (status, status_error) = match state.tvbox.get_status(&ep).await {
        Ok(mut st) => {
            if active_config_url.is_none() {
                st.config_loaded = false;
                st.config_url = None;
                st.sites = 0;
                st.loaded_sites.clear();
            }
            (Some(st), None)
        }
        Err(e) => (None, Some(e.to_string())),
    };

    let sites = if status.as_ref().is_some_and(|s| s.config_loaded) && active_config_url.is_some() {
        match state.tvbox.list_sites(&ep).await {
            Ok(discovered) => {
                let (site_configs, blocked, enriched) =
                    build_site_catalog(&discovered, &settings.sources.tvbox_bridge);
                if site_configs != settings.sources.tvbox_bridge.sites
                    || blocked != settings.sources.tvbox_bridge.blocked_local_sites
                {
                    settings.sources.tvbox_bridge.sites = site_configs;
                    settings.sources.tvbox_bridge.blocked_local_sites = blocked;
                    let _ = state.db.save_settings(&settings);
                }
                enriched
            }
            Err(_) => fallback_sites(&settings.sources.tvbox_bridge),
        }
    } else {
        fallback_sites(&settings.sources.tvbox_bridge)
    };

    Ok(TvBoxBridgeOverview {
        config: settings.sources.tvbox_bridge,
        active_config_url,
        status,
        status_error,
        sites,
        synced_live_count: count_synced_tvbox_lives(&state.db),
    })
}

#[tauri::command]
pub async fn tvbox_get_overview(
    state: State<'_, AppState>,
    probe_remote: Option<bool>,
) -> AppResult<TvBoxBridgeOverview> {
    build_tvbox_overview(&state, probe_remote.unwrap_or(true)).await
}

#[tauri::command]
pub async fn tvbox_save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    base_url: String,
    token: String,
    config_url: Option<String>,
    selected_depot_url: Option<String>,
) -> AppResult<TvBoxBridgeOverview> {
    let mut settings = state.db.load_settings()?;
    settings.sources.tvbox_bridge.enabled = enabled;
    settings.sources.tvbox_bridge.base_url = base_url.trim().trim_end_matches('/').to_string();
    settings.sources.tvbox_bridge.token = token.trim().to_string();
    if let Some(cu) = config_url {
        settings.sources.tvbox_bridge.config_url = cu.trim().to_string();
    }
    if let Some(sd) = selected_depot_url {
        settings.sources.tvbox_bridge.selected_depot_url = sd.trim().to_string();
    }

    let has_config = !settings.sources.tvbox_bridge.config_url.trim().is_empty();
    if !enabled || !has_config {
        clear_tvbox_associations(&state.db, &mut settings)?;
    }
    state.db.save_settings(&settings)?;
    emit_sources_changed(&app);
    build_tvbox_overview(&state, enabled).await
}

#[tauri::command]
pub async fn tvbox_load_config(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> AppResult<TvBoxBridgeConfigLoadResult> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, false)
        .ok_or_else(|| AppError::msg("请先启用 TVBox 桥接并填写正确的桥接服务地址"))?;
    let res = state
        .tvbox
        .load_or_pick_config(&state.db, &ep, &url, false)
        .await?;
    emit_sources_changed(&app);
    Ok(res)
}

#[tauri::command]
pub async fn tvbox_pick_depot(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> AppResult<TvBoxBridgeConfigLoadResult> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, false)
        .ok_or_else(|| AppError::msg("请先启用 TVBox 桥接并填写正确的桥接服务地址"))?;
    let res = state
        .tvbox
        .load_or_pick_config(&state.db, &ep, &url, true)
        .await?;
    emit_sources_changed(&app);
    Ok(res)
}

#[tauri::command]
pub async fn tvbox_load_site(
    state: State<'_, AppState>,
    site_key: String,
) -> AppResult<TvBoxBridgeLoadedSite> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用或未加载具体订阅"))?;
    state.tvbox.load_site(&ep, site_key.trim()).await
}

#[tauri::command]
pub async fn tvbox_sync_lives(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<usize> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用或未加载具体订阅"))?;
    let n = state.tvbox.sync_live_sources(&state.db, &ep).await?;
    emit_sources_changed(&app);
    Ok(n)
}

#[tauri::command]
pub async fn tvbox_resolve_play(
    state: State<'_, AppState>,
    site_key: String,
    flag: String,
    episode_id: String,
) -> AppResult<TvBoxBridgePlayResult> {
    let settings = state.db.load_settings()?;
    let _site = find_active_tvbox_site(&settings, site_key.trim())
        .ok_or_else(|| AppError::msg("该 TVBox 源不可用或已被停用"))?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用"))?;
    state
        .tvbox
        .resolve_play(&ep, site_key.trim(), &flag, &episode_id, state.proxy.port())
        .await
}

#[tauri::command]
pub async fn tvbox_probe_lines(
    state: State<'_, AppState>,
    items: Vec<TvBoxBridgeProbeItem>,
) -> AppResult<Vec<TvBoxBridgeProbeResult>> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, true)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用"))?;
    let blocked: HashSet<&str> = settings
        .sources
        .tvbox_bridge
        .blocked_local_sites
        .iter()
        .map(String::as_str)
        .collect();
    let permitted: HashSet<String> = settings
        .sources
        .tvbox_bridge
        .sites
        .iter()
        .filter(|s| {
            s.enabled
                && !s.unsupported
                && !blocked.contains(s.key.as_str())
                && !s.api.as_deref().is_some_and(is_local_site_api)
        })
        .map(|s| s.key.clone())
        .collect();
    Ok(state
        .tvbox
        .probe_batch(&ep, &permitted, items, state.proxy.port())
        .await)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TvBoxCredentialsSnapshot {
    pub netdisk: HashMap<String, TvBoxBridgeCredentialStatus>,
    pub bili: Option<TvBoxBridgeCredentialStatus>,
}

#[tauri::command]
pub async fn tvbox_get_credentials(
    state: State<'_, AppState>,
    site_key: Option<String>,
) -> AppResult<TvBoxCredentialsSnapshot> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, false)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用"))?;
    let netdisk = if let Some(sk) = site_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        state
            .tvbox
            .get_netdisk_credentials(&ep, sk)
            .await
            .unwrap_or_default()
    } else {
        HashMap::new()
    };
    let bili = state.tvbox.get_bili_credential(&ep).await.ok();
    Ok(TvBoxCredentialsSnapshot { netdisk, bili })
}

#[tauri::command]
pub async fn tvbox_set_netdisk_credential(
    state: State<'_, AppState>,
    site_key: String,
    provider: String,
    cookie: Option<String>,
    token: Option<String>,
) -> AppResult<Value> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, false)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用"))?;
    state
        .tvbox
        .set_netdisk_credential(
            &ep,
            site_key.trim(),
            provider.trim(),
            cookie.as_deref(),
            token.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn tvbox_set_bili_credential(
    state: State<'_, AppState>,
    cookie: String,
) -> AppResult<TvBoxBridgeCredentialStatus> {
    let settings = state.db.load_settings()?;
    let ep = resolve_endpoint(&settings.sources.tvbox_bridge, false)
        .ok_or_else(|| AppError::msg("TVBox 桥接未启用"))?;
    state.tvbox.set_bili_credential(&ep, cookie.trim()).await
}

// ─── T1.10: Custom M3U8 Ad Filter ────────────────────────────────────────────

#[tauri::command]
pub async fn ad_filter_get_config(state: State<'_, AppState>) -> AppResult<AdFilterConfig> {
    Ok(state.ad_filter.get_config())
}

#[tauri::command]
pub async fn ad_filter_get_template() -> AppResult<String> {
    Ok(DEFAULT_CUSTOM_AD_FILTER_TEMPLATE.to_string())
}

#[tauri::command]
pub async fn ad_filter_save_config(
    state: State<'_, AppState>,
    config: AdFilterConfig,
) -> AppResult<AdFilterConfig> {
    state.ad_filter.save_config(config)
}

#[tauri::command]
pub async fn ad_filter_test(
    state: State<'_, AppState>,
    source_key: String,
    m3u8_content: String,
    override_config: Option<AdFilterConfig>,
) -> AppResult<AdFilterTestResult> {
    Ok(state
        .ad_filter
        .test_filter(source_key, m3u8_content, override_config)
        .await)
}
