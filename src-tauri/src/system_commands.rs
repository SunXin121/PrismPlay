use crate::commands::AppState;
use crate::error::{AppError, AppResult};
use crate::migration::{export_full_backup, import_backup, KV_LOCAL_PREFS};
use crate::models::{
    DeepLinkAction, MigrationImportResult, NotificationRecord, VersionCheckResult,
};
use crate::version::{
    check_latest_version, parse_deep_link, register_url_scheme_handler, APP_VERSION,
    UPSTREAM_BASELINE,
};
use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

// ─── Notifications (T7.2) ────────────────────────────────────────────────────

#[tauri::command]
pub async fn notification_list(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<NotificationRecord>> {
    state.db.list_notifications(limit.unwrap_or(60))
}

#[tauri::command]
pub async fn notification_unread_count(state: State<'_, AppState>) -> AppResult<usize> {
    state.db.unread_notification_count()
}

#[tauri::command]
pub async fn notification_create(
    state: State<'_, AppState>,
    kind: String,
    title: String,
    content: String,
    link_json: Option<String>,
    send_os_toast: Option<bool>,
) -> AppResult<NotificationRecord> {
    state.notifications.notify(
        &kind,
        title,
        content,
        link_json,
        send_os_toast.unwrap_or(false),
    )
}

#[tauri::command]
pub async fn notification_mark_read(
    state: State<'_, AppState>,
    id: String,
    read: Option<bool>,
) -> AppResult<()> {
    state.db.mark_notification_read(&id, read.unwrap_or(true))
}

#[tauri::command]
pub async fn notification_mark_all_read(state: State<'_, AppState>) -> AppResult<usize> {
    state.db.mark_all_notifications_read()
}

#[tauri::command]
pub async fn notification_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.db.delete_notification(&id)
}

#[tauri::command]
pub async fn notification_clear(state: State<'_, AppState>) -> AppResult<usize> {
    state.db.clear_notifications()
}

#[tauri::command]
pub async fn notification_send_test(state: State<'_, AppState>) -> AppResult<NotificationRecord> {
    state.notifications.notify(
        "system",
        "PrismPlay 通知测试",
        "站内通知中心与系统桌面通知通道工作正常。",
        Some(r#"{"route":"settings","tab":"system"}"#.into()),
        true,
    )
}

// ─── Local Prefs Whitelist Backup/Sync (T7.3) ────────────────────────────────

#[tauri::command]
pub async fn local_prefs_load(state: State<'_, AppState>) -> AppResult<HashMap<String, String>> {
    Ok(state
        .db
        .get_global_kv(KV_LOCAL_PREFS)?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}

#[tauri::command]
pub async fn local_prefs_save(
    state: State<'_, AppState>,
    data: HashMap<String, String>,
) -> AppResult<usize> {
    let json = serde_json::to_string(&data)?;
    if json.len() > 128 * 1024 {
        return Err(AppError::msg("本地偏好快照超过 128KB 限制"));
    }
    state.db.set_global_kv(KV_LOCAL_PREFS, &json)?;
    Ok(data.len())
}

// ─── Full Data Migration & MoonTVPlus Compatibility (T7.4) ───────────────────

#[tauri::command]
pub async fn migration_export_to_file(
    state: State<'_, AppState>,
    file_path: String,
    local_prefs: Option<HashMap<String, String>>,
) -> AppResult<usize> {
    let json = export_full_backup(&state.db, local_prefs)?;
    let len = json.len();
    std::fs::write(&file_path, json)
        .map_err(|e| AppError::msg(format!("写入备份文件失败: {e}")))?;
    Ok(len)
}

#[tauri::command]
pub async fn migration_import_from_file(
    state: State<'_, AppState>,
    file_path: String,
    conflict_strategy: Option<String>,
) -> AppResult<MigrationImportResult> {
    let raw = std::fs::read_to_string(&file_path)
        .map_err(|e| AppError::msg(format!("读取备份文件失败: {e}")))?;
    import_backup(
        &state.db,
        &raw,
        conflict_strategy.as_deref().unwrap_or("merge"),
    )
}

#[tauri::command]
pub async fn migration_import_json(
    state: State<'_, AppState>,
    raw_json: String,
    conflict_strategy: Option<String>,
) -> AppResult<MigrationImportResult> {
    import_backup(
        &state.db,
        &raw_json,
        conflict_strategy.as_deref().unwrap_or("merge"),
    )
}

#[tauri::command]
pub async fn system_factory_reset(
    state: State<'_, AppState>,
    keep_downloads: Option<bool>,
) -> AppResult<()> {
    state.db.factory_reset(keep_downloads.unwrap_or(true))?;
    state.netdisk.clear_auth_caches();
    state.pancheck.clear_cache();
    state.proxy.clear_cache();
    Ok(())
}

// ─── Version Check, App Metadata & moontv:// Protocol (T7.5) ─────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppMetaInfo {
    pub version: String,
    pub upstream_baseline: String,
    pub os: String,
    pub arch: String,
    pub executable: String,
}

#[tauri::command]
pub async fn system_get_app_meta() -> AppResult<AppMetaInfo> {
    Ok(AppMetaInfo {
        version: APP_VERSION.into(),
        upstream_baseline: UPSTREAM_BASELINE.into(),
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        executable: std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
    })
}

#[tauri::command]
pub async fn system_check_version(
    state: State<'_, AppState>,
    override_repo_url: Option<String>,
) -> AppResult<VersionCheckResult> {
    let repo = match override_repo_url {
        Some(r) => r,
        None => state.db.load_settings()?.appearance.update_repo_url,
    };
    Ok(check_latest_version(&repo).await)
}

#[tauri::command]
pub async fn system_parse_deep_link(raw_url: String) -> AppResult<Option<DeepLinkAction>> {
    Ok(parse_deep_link(&raw_url))
}

#[tauri::command]
pub async fn system_register_url_scheme() -> AppResult<String> {
    register_url_scheme_handler()
}

#[tauri::command]
pub async fn system_take_pending_deep_link(
    state: State<'_, AppState>,
) -> AppResult<Option<DeepLinkAction>> {
    Ok(state.pending_deep_link.lock().take())
}
