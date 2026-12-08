use crate::commands::AppState;
use crate::error::{AppError, AppResult};
use crate::models::{DownloadTaskRecord, EnqueueDownloadItem, OfflineEpisodeEntry};
use std::path::Path;
use tauri::State;

#[tauri::command]
pub async fn download_enqueue_batch(
    state: State<'_, AppState>,
    items: Vec<EnqueueDownloadItem>,
) -> AppResult<Vec<DownloadTaskRecord>> {
    state.downloader.enqueue_batch(items)
}

#[tauri::command]
pub async fn download_list(state: State<'_, AppState>) -> AppResult<Vec<DownloadTaskRecord>> {
    state.db.list_download_tasks()
}

#[tauri::command]
pub async fn download_pause(state: State<'_, AppState>, id: String) -> AppResult<bool> {
    state.downloader.pause_task(&id)
}

#[tauri::command]
pub async fn download_resume(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<DownloadTaskRecord> {
    state.downloader.resume_or_retry_task(&id)
}

#[tauri::command]
pub async fn download_retry(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<DownloadTaskRecord> {
    state.downloader.resume_or_retry_task(&id)
}

#[tauri::command]
pub async fn download_cancel(state: State<'_, AppState>, id: String) -> AppResult<bool> {
    state.downloader.cancel_task(&id)
}

#[tauri::command]
pub async fn download_delete(
    state: State<'_, AppState>,
    id: String,
    delete_file: Option<bool>,
) -> AppResult<()> {
    state
        .downloader
        .delete_task(&id, delete_file.unwrap_or(false))
}

#[tauri::command]
pub async fn download_open_folder(
    state: State<'_, AppState>,
    path: Option<String>,
) -> AppResult<String> {
    let target = match path.filter(|s| !s.trim().is_empty()) {
        Some(p) => {
            let pb = std::path::PathBuf::from(p);
            if pb.is_file() {
                pb.parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| state.downloader.resolve_root_dir())
            } else if pb.exists() {
                pb
            } else {
                state.downloader.resolve_root_dir()
            }
        }
        None => state.downloader.resolve_root_dir(),
    };

    let target_str = target.to_string_lossy().to_string();
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&target_str);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&target_str);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("explorer");
        c.arg(&target_str);
        c
    };

    cmd.spawn()
        .map_err(|e| AppError::msg(format!("打开目录失败: {e}")))?;
    Ok(target_str)
}

#[tauri::command]
pub async fn download_get_offline_map(
    state: State<'_, AppState>,
    session_id: String,
) -> AppResult<Vec<OfflineEpisodeEntry>> {
    state.downloader.list_offline_episodes(&session_id)
}

#[tauri::command]
pub async fn download_find_local_file(
    state: State<'_, AppState>,
    session_id: String,
    episode_index: usize,
) -> AppResult<Option<String>> {
    state.downloader.find_local_file(&session_id, episode_index)
}

#[tauri::command]
pub async fn download_clear_completed(
    state: State<'_, AppState>,
    include_failed: Option<bool>,
) -> AppResult<usize> {
    if include_failed.unwrap_or(false) {
        state
            .db
            .clear_finished_downloads(&["completed", "failed", "cancelled"])
    } else {
        state.db.clear_finished_downloads(&["completed"])
    }
}

#[tauri::command]
pub async fn download_get_root_dir(state: State<'_, AppState>) -> AppResult<String> {
    Ok(state
        .downloader
        .resolve_root_dir()
        .to_string_lossy()
        .to_string())
}
