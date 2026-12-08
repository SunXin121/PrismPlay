use crate::ad_filter::{apply_ad_filter_sync, AdFilterService};
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{DownloadTaskRecord, EnqueueDownloadItem, MediaHttpHeaders, OfflineEpisodeEntry};
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use chrono::Utc;
use futures_util::stream::{self, StreamExt};
use parking_lot::Mutex;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, COOKIE, ORIGIN, RANGE, REFERER, USER_AGENT};
use reqwest::Client;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::fs::{File, OpenOptions};
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use tracing::warn;
use url::Url;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

#[derive(Clone, Copy, PartialEq, Eq)]
enum StopReason {
    Pause,
    Cancel,
}

struct RunningControl {
    token: CancellationToken,
    reason: Arc<Mutex<Option<StopReason>>>,
}

pub struct DownloadManager {
    db: Arc<Database>,
    ad_filter: Arc<AdFilterService>,
    default_root: PathBuf,
    app_handle: Option<AppHandle>,
    client: Client,
    running: Mutex<HashMap<String, RunningControl>>,
    slot_semaphore: Mutex<(usize, Arc<Semaphore>)>,
}

impl DownloadManager {
    pub fn new(
        db: Arc<Database>,
        ad_filter: Arc<AdFilterService>,
        default_root: PathBuf,
        app_handle: Option<AppHandle>,
    ) -> AppResult<Self> {
        std::fs::create_dir_all(&default_root)?;
        // Any task left mid-flight from a previous crashed run resets cleanly to paused for resume
        let _ = db.pause_all_active_downloads();

        let client = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::limited(8))
            .build()?;

        let max_conc = db
            .load_settings()
            .map(|s| s.download.max_concurrent_tasks.clamp(1, 8))
            .unwrap_or(2);

        Ok(Self {
            db,
            ad_filter,
            default_root,
            app_handle,
            client,
            running: Mutex::new(HashMap::new()),
            slot_semaphore: Mutex::new((max_conc, Arc::new(Semaphore::new(max_conc)))),
        })
    }

    pub fn resolve_root_dir(&self) -> PathBuf {
        if let Ok(s) = self.db.load_settings() {
            let custom = s.download.download_dir.trim();
            if !custom.is_empty() {
                let p = PathBuf::from(custom);
                if std::fs::create_dir_all(&p).is_ok() {
                    return p;
                }
            }
        }
        let _ = std::fs::create_dir_all(&self.default_root);
        self.default_root.clone()
    }

    fn current_semaphore(&self, desired: usize) -> Arc<Semaphore> {
        let clamped = desired.clamp(1, 8);
        let mut guard = self.slot_semaphore.lock();
        if guard.0 != clamped {
            *guard = (clamped, Arc::new(Semaphore::new(clamped)));
        }
        guard.1.clone()
    }

    fn emit_task(&self, task: &DownloadTaskRecord) {
        if let Some(ref handle) = self.app_handle {
            let _ = handle.emit("download:progress", task);
        }
    }

    fn persist_and_emit(&self, task: &DownloadTaskRecord) {
        let _ = self.db.upsert_download_task(task);
        self.emit_task(task);
    }

    pub fn enqueue_batch(
        self: &Arc<Self>,
        items: Vec<EnqueueDownloadItem>,
    ) -> AppResult<Vec<DownloadTaskRecord>> {
        let settings = self.db.load_settings()?;
        let root = self.resolve_root_dir();
        let now = Utc::now().timestamp();
        let mut created = Vec::new();

        for item in items {
            let url = item.url.trim().to_string();
            if url.is_empty() {
                continue;
            }
            let inferred_type = item.task_type.clone().unwrap_or_else(|| {
                let lower = url.to_ascii_lowercase();
                if lower.contains(".m3u8") || lower.contains("m3u8?") || lower.contains("format=m3u8")
                {
                    "m3u8".into()
                } else {
                    "direct".into()
                }
            });
            let remux_mp4 = item.remux_mp4.unwrap_or(settings.download.remux_mp4);
            let id = format!("dl_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
            let show_dir = root.join(sanitize_filename(&item.title, "PrismPlay_Video"));
            let _ = std::fs::create_dir_all(&show_dir);

            let ep_label = if item.episode_name.trim().is_empty() {
                format!("E{:02}", item.episode_index + 1)
            } else {
                sanitize_filename(&item.episode_name, &format!("E{:02}", item.episode_index + 1))
            };
            let ext = if inferred_type == "m3u8" {
                if remux_mp4 { "mp4" } else { "ts" }
            } else {
                guess_direct_ext(&url)
            };
            let out_name = format!(
                "{}_{:03}_{}.{}",
                sanitize_filename(&item.title, "video"),
                item.episode_index + 1,
                ep_label,
                ext
            );
            let output_path = show_dir.join(out_name);
            let temp_dir = root.join(".tmp").join(&id);

            let headers_json = item
                .headers
                .as_ref()
                .and_then(|h| serde_json::to_string(h).ok())
                .unwrap_or_default();

            let rec = DownloadTaskRecord {
                id: id.clone(),
                task_type: inferred_type,
                session_id: item.session_id,
                source_key: item.source_key,
                source_name: item.source_name,
                title: item.title,
                episode_index: item.episode_index,
                episode_name: item.episode_name,
                poster: item.poster,
                url,
                headers_json,
                output_path: output_path.to_string_lossy().to_string(),
                temp_dir: temp_dir.to_string_lossy().to_string(),
                status: "queued".into(),
                progress: 0.0,
                downloaded_bytes: 0,
                total_bytes: 0,
                downloaded_segments: 0,
                total_segments: 0,
                speed_bps: 0,
                error_message: String::new(),
                remux_mp4,
                created_at: now,
                updated_at: now,
            };
            self.persist_and_emit(&rec);
            self.spawn_task(id);
            created.push(rec);
        }

        Ok(created)
    }

    pub fn spawn_task(self: &Arc<Self>, task_id: String) {
        let token = CancellationToken::new();
        let reason = Arc::new(Mutex::new(None));
        {
            let mut map = self.running.lock();
            if map.contains_key(&task_id) {
                return;
            }
            map.insert(
                task_id.clone(),
                RunningControl {
                    token: token.clone(),
                    reason: reason.clone(),
                },
            );
        }

        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            let max_conc = mgr
                .db
                .load_settings()
                .map(|s| s.download.max_concurrent_tasks)
                .unwrap_or(2);
            let sem = mgr.current_semaphore(max_conc);

            let permit = tokio::select! {
                _ = token.cancelled() => {
                    mgr.finalize_stopped(&task_id, &reason);
                    mgr.running.lock().remove(&task_id);
                    return;
                }
                p = sem.acquire_owned() => match p {
                    Ok(p) => p,
                    Err(_) => {
                        mgr.running.lock().remove(&task_id);
                        return;
                    }
                }
            };

            let res = mgr.execute_task(&task_id, &token).await;
            drop(permit);

            if token.is_cancelled() {
                mgr.finalize_stopped(&task_id, &reason);
            } else if let Err(err) = res {
                if let Ok(Some(mut rec)) = mgr.db.get_download_task(&task_id) {
                    rec.status = "failed".into();
                    rec.speed_bps = 0;
                    rec.error_message = err.to_string();
                    rec.updated_at = Utc::now().timestamp();
                    mgr.persist_and_emit(&rec);
                }
            }
            mgr.running.lock().remove(&task_id);
        });
    }

    fn finalize_stopped(&self, task_id: &str, reason: &Arc<Mutex<Option<StopReason>>>) {
        let stop = reason.lock().unwrap_or(StopReason::Pause);
        if let Ok(Some(mut rec)) = self.db.get_download_task(task_id) {
            if rec.status == "completed" {
                return;
            }
            rec.status = match stop {
                StopReason::Pause => "paused".into(),
                StopReason::Cancel => "cancelled".into(),
            };
            rec.speed_bps = 0;
            rec.updated_at = Utc::now().timestamp();
            self.persist_and_emit(&rec);
            if stop == StopReason::Cancel && !rec.temp_dir.is_empty() {
                let _ = std::fs::remove_dir_all(&rec.temp_dir);
            }
        }
    }

    pub fn pause_task(&self, task_id: &str) -> AppResult<bool> {
        if let Some(ctrl) = self.running.lock().get(task_id) {
            *ctrl.reason.lock() = Some(StopReason::Pause);
            ctrl.token.cancel();
            return Ok(true);
        }
        if let Some(mut rec) = self.db.get_download_task(task_id)? {
            if matches!(rec.status.as_str(), "queued" | "downloading" | "merging") {
                rec.status = "paused".into();
                rec.speed_bps = 0;
                rec.updated_at = Utc::now().timestamp();
                self.persist_and_emit(&rec);
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn resume_or_retry_task(self: &Arc<Self>, task_id: &str) -> AppResult<DownloadTaskRecord> {
        let mut rec = self
            .db
            .get_download_task(task_id)?
            .ok_or_else(|| AppError::msg(format!("未找到下载任务: {task_id}")))?;
        if rec.status == "completed" && Path::new(&rec.output_path).exists() {
            return Ok(rec);
        }
        rec.status = "queued".into();
        rec.error_message.clear();
        rec.speed_bps = 0;
        rec.updated_at = Utc::now().timestamp();
        self.persist_and_emit(&rec);
        self.spawn_task(rec.id.clone());
        Ok(rec)
    }

    pub fn cancel_task(&self, task_id: &str) -> AppResult<bool> {
        if let Some(ctrl) = self.running.lock().get(task_id) {
            *ctrl.reason.lock() = Some(StopReason::Cancel);
            ctrl.token.cancel();
            return Ok(true);
        }
        if let Some(mut rec) = self.db.get_download_task(task_id)? {
            rec.status = "cancelled".into();
            rec.speed_bps = 0;
            rec.updated_at = Utc::now().timestamp();
            self.persist_and_emit(&rec);
            if !rec.temp_dir.is_empty() {
                let _ = std::fs::remove_dir_all(&rec.temp_dir);
            }
            return Ok(true);
        }
        Ok(false)
    }

    pub fn delete_task(&self, task_id: &str, delete_file: bool) -> AppResult<()> {
        let _ = self.cancel_task(task_id);
        if let Some(rec) = self.db.get_download_task(task_id)? {
            if !rec.temp_dir.is_empty() {
                let _ = std::fs::remove_dir_all(&rec.temp_dir);
            }
            let part = format!("{}.part", rec.output_path);
            let _ = std::fs::remove_file(&part);
            if delete_file && !rec.output_path.is_empty() {
                let _ = std::fs::remove_file(&rec.output_path);
            }
        }
        self.db.delete_download_task(task_id)
    }

    pub fn list_offline_episodes(&self, session_id: &str) -> AppResult<Vec<OfflineEpisodeEntry>> {
        self.db.list_offline_episodes(session_id)
    }

    pub fn find_local_file(&self, session_id: &str, episode_index: usize) -> AppResult<Option<String>> {
        let eps = self.db.list_offline_episodes(session_id)?;
        Ok(eps
            .into_iter()
            .find(|e| e.episode_index == episode_index)
            .map(|e| e.output_path))
    }

    /// Gracefully pause all running tasks on desktop app exit so resume works cleanly next launch.
    pub fn pause_all_on_exit(&self) {
        let controls: Vec<(CancellationToken, Arc<Mutex<Option<StopReason>>>)> = self
            .running
            .lock()
            .values()
            .map(|c| (c.token.clone(), c.reason.clone()))
            .collect();
        for (tok, reason) in controls {
            *reason.lock() = Some(StopReason::Pause);
            tok.cancel();
        }
        let _ = self.db.pause_all_active_downloads();
    }

    async fn execute_task(&self, task_id: &str, token: &CancellationToken) -> AppResult<()> {
        let mut rec = self
            .db
            .get_download_task(task_id)?
            .ok_or_else(|| AppError::msg("任务不存在"))?;
        rec.status = "downloading".into();
        rec.error_message.clear();
        rec.updated_at = Utc::now().timestamp();
        self.persist_and_emit(&rec);

        let headers = parse_headers_map(&rec.headers_json);
        let settings = self.db.load_settings()?;
        let threads = settings.download.threads_per_task.clamp(1, 16);

        if rec.task_type == "m3u8" {
            self.run_m3u8_download(rec, headers, threads, token).await
        } else {
            self.run_direct_download(rec, headers, token).await
        }
    }

    async fn run_m3u8_download(
        &self,
        mut rec: DownloadTaskRecord,
        headers: HeaderMap,
        threads: usize,
        token: &CancellationToken,
    ) -> AppResult<()> {
        // 1. Fetch & resolve master -> highest-bandwidth variant if needed
        let (playlist_text, playlist_url) = self
            .resolve_media_playlist(&rec.url, &headers, token)
            .await?;

        // 2. Apply MoonTV AdFilterService rules when enabled
        let filtered_text = if self.ad_filter.is_enabled() {
            let cfg = self.ad_filter.get_config();
            apply_ad_filter_sync(&rec.source_key, &playlist_text, &cfg, Some(&playlist_url))
                .filtered
        } else {
            playlist_text
        };

        // 3. Parse init map, segments & AES-128 keys
        let parsed = parse_m3u8_media(&filtered_text, &playlist_url)?;
        if parsed.segments.is_empty() {
            return Err(AppError::msg("M3U8 中未找到任何可下载分片"));
        }

        let temp_dir = PathBuf::from(&rec.temp_dir);
        tokio::fs::create_dir_all(&temp_dir).await?;

        // 4. Fetch unique AES-128 keys
        let mut key_cache: HashMap<String, [u8; 16]> = HashMap::new();
        for seg in &parsed.segments {
            if let Some(ref k) = seg.key {
                if !key_cache.contains_key(&k.uri) {
                    if token.is_cancelled() {
                        return Ok(());
                    }
                    let resp = self
                        .client
                        .get(&k.uri)
                        .headers(headers.clone())
                        .send()
                        .await?;
                    if !resp.status().is_success() {
                        return Err(AppError::msg(format!(
                            "拉取 AES-128 密钥失败: HTTP {}",
                            resp.status().as_u16()
                        )));
                    }
                    let kb = resp.bytes().await?;
                    if kb.len() != 16 {
                        return Err(AppError::msg(format!(
                            "AES-128 密钥长度异常: {} 字节",
                            kb.len()
                        )));
                    }
                    let mut arr = [0u8; 16];
                    arr.copy_from_slice(&kb);
                    key_cache.insert(k.uri.clone(), arr);
                }
            }
        }
        let key_cache = Arc::new(key_cache);

        // Optional fMP4 init segment
        let init_file = temp_dir.join("init.bin");
        if let Some(ref init_uri) = parsed.init_uri {
            if !init_file.exists() {
                let bytes = self
                    .download_bytes_with_retry(init_uri, &headers, token)
                    .await?;
                tokio::fs::write(&init_file, &bytes).await?;
            }
        }

        let total_segs = parsed.segments.len();
        rec.total_segments = total_segs;

        // Resume: count already completed segment files
        let mut pre_done = 0usize;
        let mut pre_bytes = 0u64;
        for idx in 0..total_segs {
            let p = temp_dir.join(format!("seg_{idx:06}.bin"));
            if let Ok(md) = std::fs::metadata(&p) {
                if md.len() > 0 {
                    pre_done += 1;
                    pre_bytes += md.len();
                }
            }
        }

        let done_counter = Arc::new(AtomicUsize::new(pre_done));
        let bytes_counter = Arc::new(AtomicU64::new(pre_bytes));
        let session_bytes = Arc::new(AtomicU64::new(0));
        let started = Instant::now();
        let last_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));
        let shared_rec = Arc::new(Mutex::new(rec.clone()));

        {
            let mut r = shared_rec.lock();
            r.downloaded_segments = pre_done;
            r.downloaded_bytes = pre_bytes;
            r.progress = (pre_done as f64 / total_segs as f64) * 95.0;
            r.updated_at = Utc::now().timestamp();
            self.persist_and_emit(&r);
        }

        let pending: Vec<(usize, M3u8Segment)> = parsed
            .segments
            .into_iter()
            .enumerate()
            .filter(|(idx, _)| {
                let p = temp_dir.join(format!("seg_{idx:06}.bin"));
                std::fs::metadata(&p).map(|m| m.len() == 0).unwrap_or(true)
            })
            .collect();

        let first_err: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let inner_cancel = token.child_token();

        stream::iter(pending)
            .for_each_concurrent(threads, |(idx, seg)| {
                let headers = headers.clone();
                let key_cache = Arc::clone(&key_cache);
                let temp_dir = temp_dir.clone();
                let done_counter = Arc::clone(&done_counter);
                let bytes_counter = Arc::clone(&bytes_counter);
                let session_bytes = Arc::clone(&session_bytes);
                let last_emit = Arc::clone(&last_emit);
                let shared_rec = Arc::clone(&shared_rec);
                let first_err = Arc::clone(&first_err);
                let inner_cancel = inner_cancel.clone();
                async move {
                    if inner_cancel.is_cancelled() {
                        return;
                    }
                    let fetched = self
                        .download_bytes_with_retry(&seg.url, &headers, &inner_cancel)
                        .await;
                    let mut raw = match fetched {
                        Ok(b) => b,
                        Err(e) => {
                            if !inner_cancel.is_cancelled() {
                                let mut fe = first_err.lock();
                                if fe.is_none() {
                                    *fe = Some(format!("分片 #{idx} 下载失败: {e}"));
                                }
                                inner_cancel.cancel();
                            }
                            return;
                        }
                    };
                    if let Some(ref k) = seg.key {
                        if let Some(key_bytes) = key_cache.get(&k.uri) {
                            let iv = k.iv.unwrap_or_else(|| seq_to_iv(seg.sequence));
                            match decrypt_aes_128_cbc(&mut raw, key_bytes, &iv) {
                                Ok(plain) => raw = plain,
                                Err(e) => {
                                    let mut fe = first_err.lock();
                                    if fe.is_none() {
                                        *fe = Some(format!("分片 #{idx} AES-128 解密失败: {e}"));
                                    }
                                    inner_cancel.cancel();
                                    return;
                                }
                            }
                        }
                    }
                    let seg_path = temp_dir.join(format!("seg_{idx:06}.bin"));
                    let tmp_path = temp_dir.join(format!("seg_{idx:06}.tmp"));
                    if let Err(e) = tokio::fs::write(&tmp_path, &raw).await {
                        let mut fe = first_err.lock();
                        if fe.is_none() {
                            *fe = Some(format!("写入分片失败: {e}"));
                        }
                        inner_cancel.cancel();
                        return;
                    }
                    let _ = tokio::fs::rename(&tmp_path, &seg_path).await;

                    let len = raw.len() as u64;
                    let done = done_counter.fetch_add(1, Ordering::Relaxed) + 1;
                    let total_b = bytes_counter.fetch_add(len, Ordering::Relaxed) + len;
                    let sess_b = session_bytes.fetch_add(len, Ordering::Relaxed) + len;

                    let should_emit = {
                        let mut le = last_emit.lock();
                        if le.elapsed() >= Duration::from_millis(350) || done == total_segs {
                            *le = Instant::now();
                            true
                        } else {
                            false
                        }
                    };
                    if should_emit {
                        let elapsed = started.elapsed().as_secs_f64().max(0.1);
                        let speed = (sess_b as f64 / elapsed) as u64;
                        let mut r = shared_rec.lock();
                        r.downloaded_segments = done;
                        r.downloaded_bytes = total_b;
                        r.speed_bps = speed;
                        r.progress = (done as f64 / total_segs as f64) * 95.0;
                        r.updated_at = Utc::now().timestamp();
                        self.persist_and_emit(&r);
                    }
                }
            })
            .await;

        if token.is_cancelled() {
            return Ok(());
        }
        if let Some(msg) = first_err.lock().take() {
            return Err(AppError::msg(msg));
        }

        // 5. Merge sequentially into output file
        let mut rec = shared_rec.lock().clone();
        rec.status = "merging".into();
        rec.speed_bps = 0;
        rec.progress = 96.0;
        rec.updated_at = Utc::now().timestamp();
        self.persist_and_emit(&rec);

        let final_path = PathBuf::from(&rec.output_path);
        if let Some(parent) = final_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let merged_ts = if rec.remux_mp4 {
            temp_dir.join("merged.ts")
        } else {
            final_path.clone()
        };

        let mut out = File::create(&merged_ts).await?;
        let mut merged_bytes = 0u64;
        if init_file.exists() {
            let init_data = tokio::fs::read(&init_file).await?;
            out.write_all(&init_data).await?;
            merged_bytes += init_data.len() as u64;
        }
        for idx in 0..total_segs {
            if token.is_cancelled() {
                drop(out);
                return Ok(());
            }
            let seg_path = temp_dir.join(format!("seg_{idx:06}.bin"));
            let data = tokio::fs::read(&seg_path).await?;
            out.write_all(&data).await?;
            merged_bytes += data.len() as u64;
        }
        out.flush().await?;
        drop(out);

        let mut actual_output = final_path.clone();
        if rec.remux_mp4 {
            let status = tokio::process::Command::new("ffmpeg")
                .args([
                    "-y",
                    "-loglevel",
                    "error",
                    "-i",
                    &merged_ts.to_string_lossy(),
                    "-c",
                    "copy",
                    "-movflags",
                    "+faststart",
                    &final_path.to_string_lossy(),
                ])
                .status()
                .await;
            match status {
                Ok(st) if st.success() && final_path.exists() => {
                    merged_bytes = std::fs::metadata(&final_path)
                        .map(|m| m.len())
                        .unwrap_or(merged_bytes);
                }
                _ => {
                    warn!("[downloader] ffmpeg remux failed; keeping .ts output");
                    let ts_fallback = final_path.with_extension("ts");
                    tokio::fs::rename(&merged_ts, &ts_fallback).await?;
                    actual_output = ts_fallback;
                }
            }
        }

        let _ = tokio::fs::remove_dir_all(&temp_dir).await;

        rec.output_path = actual_output.to_string_lossy().to_string();
        rec.downloaded_segments = total_segs;
        rec.downloaded_bytes = merged_bytes;
        rec.total_bytes = merged_bytes;
        rec.progress = 100.0;
        rec.speed_bps = 0;
        rec.status = "completed".into();
        rec.updated_at = Utc::now().timestamp();
        self.persist_and_emit(&rec);
        Ok(())
    }

    async fn run_direct_download(
        &self,
        mut rec: DownloadTaskRecord,
        headers: HeaderMap,
        token: &CancellationToken,
    ) -> AppResult<()> {
        let final_path = PathBuf::from(&rec.output_path);
        if let Some(parent) = final_path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let part_path = PathBuf::from(format!("{}.part", rec.output_path));
        let mut existing_len = std::fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

        let mut req = self.client.get(&rec.url).headers(headers);
        if existing_len > 0 {
            req = req.header(RANGE, format!("bytes={existing_len}-"));
        }

        let mut resp = tokio::select! {
            _ = token.cancelled() => return Ok(()),
            r = req.send() => r?,
        };

        let status = resp.status();
        if status.as_u16() == 416 && existing_len > 0 {
            // Already completely downloaded
            tokio::fs::rename(&part_path, &final_path).await?;
            rec.downloaded_bytes = existing_len;
            rec.total_bytes = existing_len;
            rec.progress = 100.0;
            rec.status = "completed".into();
            rec.updated_at = Utc::now().timestamp();
            self.persist_and_emit(&rec);
            return Ok(());
        }
        if !status.is_success() && status.as_u16() != 206 {
            return Err(AppError::msg(format!("HTTP {}", status.as_u16())));
        }

        let is_partial = status.as_u16() == 206;
        if !is_partial {
            existing_len = 0;
        }
        let content_len = resp.content_length().unwrap_or(0);
        let total_bytes = if is_partial && content_len > 0 {
            existing_len + content_len
        } else {
            content_len
        };

        let mut file = if is_partial && existing_len > 0 {
            OpenOptions::new().append(true).open(&part_path).await?
        } else {
            File::create(&part_path).await?
        };

        rec.downloaded_bytes = existing_len;
        rec.total_bytes = total_bytes;
        rec.progress = if total_bytes > 0 {
            (existing_len as f64 / total_bytes as f64) * 100.0
        } else {
            0.0
        };
        self.persist_and_emit(&rec);

        let started = Instant::now();
        let mut session_bytes = 0u64;
        let mut last_emit = Instant::now();

        loop {
            let chunk = tokio::select! {
                _ = token.cancelled() => {
                    let _ = file.flush().await;
                    rec.downloaded_bytes = existing_len + session_bytes;
                    rec.speed_bps = 0;
                    rec.updated_at = Utc::now().timestamp();
                    let _ = self.db.upsert_download_task(&rec);
                    return Ok(());
                }
                c = resp.chunk() => c?,
            };
            let Some(bytes) = chunk else { break };
            file.write_all(&bytes).await?;
            session_bytes += bytes.len() as u64;
            if last_emit.elapsed() >= Duration::from_millis(350) {
                last_emit = Instant::now();
                let downloaded = existing_len + session_bytes;
                let elapsed = started.elapsed().as_secs_f64().max(0.1);
                rec.downloaded_bytes = downloaded;
                rec.speed_bps = (session_bytes as f64 / elapsed) as u64;
                rec.progress = if total_bytes > 0 {
                    ((downloaded as f64 / total_bytes as f64) * 100.0).min(99.9)
                } else {
                    0.0
                };
                rec.updated_at = Utc::now().timestamp();
                self.persist_and_emit(&rec);
            }
        }
        file.flush().await?;
        drop(file);

        let final_size = std::fs::metadata(&part_path)
            .map(|m| m.len())
            .unwrap_or(existing_len + session_bytes);
        tokio::fs::rename(&part_path, &final_path).await?;

        rec.downloaded_bytes = final_size;
        rec.total_bytes = final_size;
        rec.progress = 100.0;
        rec.speed_bps = 0;
        rec.status = "completed".into();
        rec.updated_at = Utc::now().timestamp();
        self.persist_and_emit(&rec);
        Ok(())
    }

    async fn resolve_media_playlist(
        &self,
        url: &str,
        headers: &HeaderMap,
        token: &CancellationToken,
    ) -> AppResult<(String, String)> {
        let mut cur_url = url.to_string();
        for _ in 0..4 {
            if token.is_cancelled() {
                return Err(AppError::msg("任务已暂停"));
            }
            let resp = self
                .client
                .get(&cur_url)
                .headers(headers.clone())
                .send()
                .await?;
            if !resp.status().is_success() {
                return Err(AppError::msg(format!(
                    "拉取 M3U8 失败: HTTP {}",
                    resp.status().as_u16()
                )));
            }
            let final_url = resp.url().to_string();
            let text = resp.text().await?;
            if let Some(best_variant) = pick_best_m3u8_variant(&text, &final_url) {
                cur_url = best_variant;
                continue;
            }
            return Ok((text, final_url));
        }
        Err(AppError::msg("M3U8 嵌套层级过深"))
    }

    async fn download_bytes_with_retry(
        &self,
        url: &str,
        headers: &HeaderMap,
        token: &CancellationToken,
    ) -> AppResult<Vec<u8>> {
        let mut last_err = String::new();
        for attempt in 0..3u32 {
            if token.is_cancelled() {
                return Err(AppError::msg("cancelled"));
            }
            let fut = self.client.get(url).headers(headers.clone()).send();
            let resp_res = tokio::select! {
                _ = token.cancelled() => return Err(AppError::msg("cancelled")),
                r = fut => r,
            };
            match resp_res {
                Ok(resp) if resp.status().is_success() => {
                    let bytes_res = tokio::select! {
                        _ = token.cancelled() => return Err(AppError::msg("cancelled")),
                        b = resp.bytes() => b,
                    };
                    match bytes_res {
                        Ok(b) if !b.is_empty() => return Ok(b.to_vec()),
                        Ok(_) => last_err = "空分片".into(),
                        Err(e) => last_err = e.to_string(),
                    }
                }
                Ok(resp) => last_err = format!("HTTP {}", resp.status().as_u16()),
                Err(e) => last_err = e.to_string(),
            }
            tokio::select! {
                _ = token.cancelled() => return Err(AppError::msg("cancelled")),
                _ = tokio::time::sleep(Duration::from_millis(350 * (attempt as u64 + 1))) => {}
            }
        }
        Err(AppError::msg(last_err))
    }
}

// ─── M3U8 Parsing & AES-128-CBC Decryption ───────────────────────────────────

#[derive(Debug, Clone)]
pub struct M3u8KeyInfo {
    pub uri: String,
    pub iv: Option<[u8; 16]>,
}

#[derive(Debug, Clone)]
pub struct M3u8Segment {
    pub url: String,
    pub sequence: u64,
    pub key: Option<M3u8KeyInfo>,
}

#[derive(Debug, Clone)]
pub struct ParsedM3u8Media {
    pub init_uri: Option<String>,
    pub segments: Vec<M3u8Segment>,
}

fn join_url(base: &str, rel: &str) -> String {
    let t = rel.trim();
    if t.starts_with("http://") || t.starts_with("https://") {
        return t.to_string();
    }
    Url::parse(base)
        .ok()
        .and_then(|b| b.join(t).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| t.to_string())
}

pub fn pick_best_m3u8_variant(content: &str, base_url: &str) -> Option<String> {
    if !content.contains("#EXT-X-STREAM-INF") {
        return None;
    }
    let bw_re = Regex::new(r"(?i)BANDWIDTH=(\d+)").ok()?;
    let lines: Vec<&str> = content.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let mut best: Option<(u64, String)> = None;
    for i in 0..lines.len() {
        if lines[i].starts_with("#EXT-X-STREAM-INF") {
            let bw = bw_re
                .captures(lines[i])
                .and_then(|c| c.get(1))
                .and_then(|m| m.as_str().parse::<u64>().ok())
                .unwrap_or(0);
            if let Some(next) = lines.get(i + 1) {
                if !next.starts_with('#') {
                    let abs = join_url(base_url, next);
                    if best.as_ref().is_none_or(|(b, _)| bw >= *b) {
                        best = Some((bw, abs));
                    }
                }
            }
        }
    }
    best.map(|(_, u)| u)
}

fn parse_quoted_attr(line: &str, name: &str) -> Option<String> {
    let pat = format!(r#"(?i){}\s*=\s*"([^"]+)""#, regex::escape(name));
    Regex::new(&pat)
        .ok()?
        .captures(line)?
        .get(1)
        .map(|m| m.as_str().trim().to_string())
}

fn parse_iv_hex(line: &str) -> Option<[u8; 16]> {
    let re = Regex::new(r"(?i)IV\s*=\s*0x([0-9a-fA-F]+)").ok()?;
    let hex_str = re.captures(line)?.get(1)?.as_str();
    let padded = format!("{hex_str:0>32}");
    let slice = &padded[padded.len().saturating_sub(32)..];
    let bytes = hex::decode(slice).ok()?;
    if bytes.len() == 16 {
        let mut out = [0u8; 16];
        out.copy_from_slice(&bytes);
        Some(out)
    } else {
        None
    }
}

pub fn parse_m3u8_media(content: &str, base_url: &str) -> AppResult<ParsedM3u8Media> {
    let mut media_seq: u64 = 0;
    let mut cur_key: Option<M3u8KeyInfo> = None;
    let mut init_uri: Option<String> = None;
    let mut segments = Vec::new();

    for raw in content.lines() {
        let line = raw.trim().trim_start_matches('\u{FEFF}');
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
            media_seq = rest.trim().parse::<u64>().unwrap_or(0);
        } else if line.starts_with("#EXT-X-MAP:") {
            if let Some(uri) = parse_quoted_attr(line, "URI") {
                init_uri = Some(join_url(base_url, &uri));
            }
        } else if line.starts_with("#EXT-X-KEY:") {
            let upper = line.to_ascii_uppercase();
            if upper.contains("METHOD=NONE") {
                cur_key = None;
            } else if upper.contains("METHOD=AES-128") {
                if let Some(uri) = parse_quoted_attr(line, "URI") {
                    cur_key = Some(M3u8KeyInfo {
                        uri: join_url(base_url, &uri),
                        iv: parse_iv_hex(line),
                    });
                }
            }
        } else if !line.starts_with('#') {
            let seq = media_seq + segments.len() as u64;
            segments.push(M3u8Segment {
                url: join_url(base_url, line),
                sequence: seq,
                key: cur_key.clone(),
            });
        }
    }

    Ok(ParsedM3u8Media { init_uri, segments })
}

pub fn seq_to_iv(seq: u64) -> [u8; 16] {
    let mut iv = [0u8; 16];
    iv[8..].copy_from_slice(&seq.to_be_bytes());
    iv
}

pub fn decrypt_aes_128_cbc(data: &mut [u8], key: &[u8; 16], iv: &[u8; 16]) -> AppResult<Vec<u8>> {
    if data.is_empty() || !data.len().is_multiple_of(16) {
        return Err(AppError::msg("密文长度不是 16 的倍数"));
    }
    let dec = Aes128CbcDec::new(key.into(), iv.into());
    let plain = dec
        .decrypt_padded_mut::<Pkcs7>(data)
        .map_err(|_| AppError::msg("PKCS7 去填充失败"))?;
    Ok(plain.to_vec())
}

fn parse_headers_map(json: &str) -> HeaderMap {
    let mut map = HeaderMap::new();
    let mut has_ua = false;
    if !json.trim().is_empty() {
        if let Ok(h) = serde_json::from_str::<MediaHttpHeaders>(json) {
            if let Some(ua) = h.user_agent.filter(|s| !s.trim().is_empty()) {
                if let Ok(v) = HeaderValue::from_str(&ua) {
                    map.insert(USER_AGENT, v);
                    has_ua = true;
                }
            }
            if let Some(r) = h.referer.filter(|s| !s.trim().is_empty()) {
                if let Ok(v) = HeaderValue::from_str(&r) {
                    map.insert(REFERER, v);
                }
            }
            if let Some(o) = h.origin.filter(|s| !s.trim().is_empty()) {
                if let Ok(v) = HeaderValue::from_str(&o) {
                    map.insert(ORIGIN, v);
                }
            }
            if let Some(c) = h.cookie.filter(|s| !s.trim().is_empty()) {
                if let Ok(v) = HeaderValue::from_str(&c) {
                    map.insert(COOKIE, v);
                }
            }
            for (k, v) in h.extra {
                if let (Ok(hn), Ok(hv)) = (
                    HeaderName::from_bytes(k.as_bytes()),
                    HeaderValue::from_str(&v),
                ) {
                    map.insert(hn, hv);
                }
            }
        }
    }
    if !has_ua {
        map.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));
    }
    map
}

fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' => '_',
            _ => c,
        })
        .collect();
    let trimmed = clean.trim_matches(|c| c == '.' || c == '_' || c == ' ');
    let out: String = trimmed.chars().take(64).collect();
    if out.is_empty() {
        fallback.to_string()
    } else {
        out
    }
}

fn guess_direct_ext(url: &str) -> &'static str {
    let lower = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    for ext in ["mkv", "mp4", "webm", "flv", "ts", "mov", "avi", "m4v"] {
        if lower.ends_with(&format!(".{ext}")) {
            return ext;
        }
    }
    "mp4"
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncryptMut;

    type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;

    #[test]
    fn parses_m3u8_segments_keys_and_media_sequence() {
        let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=3500000\nhigh/index.m3u8\n";
        let picked = pick_best_m3u8_variant(master, "https://cdn.test/v/master.m3u8").unwrap();
        assert_eq!(picked, "https://cdn.test/v/high/index.m3u8");

        let media = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:10\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\",IV=0x0000000000000000000000000000000A\n#EXTINF:5,\n0.ts\n#EXTINF:5,\n1.ts\n";
        let parsed = parse_m3u8_media(media, "https://cdn.test/v/high/index.m3u8").unwrap();
        assert_eq!(parsed.segments.len(), 2);
        assert_eq!(parsed.segments[0].sequence, 10);
        assert_eq!(parsed.segments[1].sequence, 11);
        assert_eq!(
            parsed.segments[0].key.as_ref().unwrap().uri,
            "https://cdn.test/v/high/key.bin"
        );
        assert_eq!(parsed.segments[0].key.as_ref().unwrap().iv.unwrap()[15], 10);
    }

    #[test]
    fn decrypts_aes_128_cbc_segment_roundtrip() {
        let key = *b"0123456789abcdef";
        let iv = seq_to_iv(42);
        let msg = b"PrismPlay offline TS segment payload!";
        let mut buf = vec![0u8; msg.len() + 16];
        buf[..msg.len()].copy_from_slice(msg);
        let enc_len = Aes128CbcEnc::new(&key.into(), &iv.into())
            .encrypt_padded_mut::<Pkcs7>(&mut buf, msg.len())
            .unwrap()
            .len();
        buf.truncate(enc_len);
        let dec = decrypt_aes_128_cbc(&mut buf, &key, &iv).unwrap();
        assert_eq!(dec, msg);
    }

    #[test]
    fn persists_and_queries_offline_download_tasks() {
        let db = Database::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file_path = dir.path().join("ep1.ts");
        std::fs::write(&file_path, b"video").unwrap();

        let rec = DownloadTaskRecord {
            id: "dl_test_1".into(),
            task_type: "m3u8".into(),
            session_id: "src+100".into(),
            title: "测试剧".into(),
            episode_index: 0,
            episode_name: "第1集".into(),
            url: "https://cdn.test/1.m3u8".into(),
            output_path: file_path.to_string_lossy().to_string(),
            status: "completed".into(),
            progress: 100.0,
            downloaded_bytes: 5,
            total_bytes: 5,
            created_at: 100,
            updated_at: 100,
            ..Default::default()
        };
        db.upsert_download_task(&rec).unwrap();
        assert_eq!(db.list_download_tasks().unwrap().len(), 1);
        let offline = db.list_offline_episodes("src+100").unwrap();
        assert_eq!(offline.len(), 1);
        assert_eq!(offline[0].episode_index, 0);
    }
}
