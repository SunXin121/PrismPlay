use crate::cms::{apply_config_file, CmsService};
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::iptv::IptvService;
use crate::notifications::NotificationService;
use crate::models::{
    ConfigSubscriptionSettings, ScheduledTaskInfo, ScheduledTaskLogEntry,
    ScheduledTaskTriggerResult,
};
use crate::quark::QuarkService;
use crate::script_engine::ScriptEngineService;
use crate::tvbox::TvBoxService;
use crate::update_checker::run_favorite_update_check;
use chrono::Utc;
use futures_util::future::BoxFuture;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

const LOG_CAPACITY: usize = 200;
const KV_PREFIX: &str = "scheduler:task:";
const DEFAULT_TICK_SECS: u64 = 15;
const MIN_USER_INTERVAL_SECS: u64 = 60;
const MAX_USER_INTERVAL_SECS: u64 = 30 * 24 * 3600;

pub type EventEmitter = Arc<dyn Fn(&str, Value) + Send + Sync>;
pub type TaskHandler = Arc<dyn Fn(TaskRunContext) -> BoxFuture<'static, AppResult<String>> + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskTrigger {
    Auto,
    Manual,
}

impl TaskTrigger {
    pub fn as_str(&self) -> &'static str {
        match self {
            TaskTrigger::Auto => "auto",
            TaskTrigger::Manual => "manual",
        }
    }
}

#[derive(Debug, Clone)]
pub struct TaskSpec {
    pub id: String,
    pub name: String,
    pub description: String,
    pub default_enabled: bool,
    pub default_interval_secs: u64,
    pub cooldown_secs: u64,
    pub builtin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PersistedTaskState {
    enabled: bool,
    interval_secs: u64,
    last_run_at: Option<i64>,
    last_status: String,
    last_message: String,
    last_duration_ms: Option<u64>,
    run_count: u64,
}

impl Default for PersistedTaskState {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_secs: 3600,
            last_run_at: None,
            last_status: "idle".to_string(),
            last_message: String::new(),
            last_duration_ms: None,
            run_count: 0,
        }
    }
}

struct RegisteredTask {
    spec: TaskSpec,
    handler: TaskHandler,
    enabled: bool,
    interval_secs: u64,
    last_run_at: Option<i64>,
    last_status: String,
    last_message: String,
    last_duration_ms: Option<u64>,
    run_count: u64,
    running: bool,
    last_started_mono: Option<Instant>,
}

impl RegisteredTask {
    fn cooldown_remaining_secs(&self, now_unix: i64) -> u64 {
        let cd = self.spec.cooldown_secs;
        if cd == 0 {
            return 0;
        }
        let mono_rem = self
            .last_started_mono
            .map(|inst| {
                let elapsed = inst.elapsed().as_secs();
                cd.saturating_sub(elapsed)
            })
            .unwrap_or(0);
        let wall_rem = self
            .last_run_at
            .map(|ts| {
                let elapsed = now_unix.saturating_sub(ts).max(0) as u64;
                cd.saturating_sub(elapsed)
            })
            .unwrap_or(0);
        mono_rem.max(wall_rem)
    }

    fn is_due(&self, now_unix: i64) -> bool {
        if !self.enabled || self.running || self.interval_secs == 0 {
            return false;
        }
        if self.cooldown_remaining_secs(now_unix) > 0 {
            return false;
        }
        match self.last_run_at {
            None => true,
            Some(last) => now_unix.saturating_sub(last) >= self.interval_secs as i64,
        }
    }

    fn to_info(&self, now_unix: i64) -> ScheduledTaskInfo {
        let next_run_at = if self.enabled && self.interval_secs > 0 {
            Some(match self.last_run_at {
                Some(last) => last + self.interval_secs as i64,
                None => now_unix,
            })
        } else {
            None
        };
        ScheduledTaskInfo {
            id: self.spec.id.clone(),
            name: self.spec.name.clone(),
            description: self.spec.description.clone(),
            enabled: self.enabled,
            interval_secs: self.interval_secs,
            cooldown_secs: self.spec.cooldown_secs,
            last_run_at: self.last_run_at,
            next_run_at,
            last_status: if self.running {
                "running".to_string()
            } else {
                self.last_status.clone()
            },
            last_message: self.last_message.clone(),
            last_duration_ms: self.last_duration_ms,
            run_count: self.run_count,
            running: self.running,
            cooldown_remaining_secs: self.cooldown_remaining_secs(now_unix),
            builtin: self.spec.builtin,
        }
    }

    fn to_persisted(&self) -> PersistedTaskState {
        PersistedTaskState {
            enabled: self.enabled,
            interval_secs: self.interval_secs,
            last_run_at: self.last_run_at,
            last_status: self.last_status.clone(),
            last_message: self.last_message.clone(),
            last_duration_ms: self.last_duration_ms,
            run_count: self.run_count,
        }
    }
}

#[derive(Clone)]
pub struct TaskRunContext {
    pub task_id: String,
    pub task_name: String,
    pub trigger: TaskTrigger,
    pub cancel: CancellationToken,
    inner: Arc<SchedulerInner>,
}

impl TaskRunContext {
    pub fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }

    pub fn report_progress(&self, progress: f32, message: impl Into<String>) {
        let msg = message.into();
        let entry = ScheduledTaskLogEntry {
            id: uuid::Uuid::new_v4().simple().to_string(),
            task_id: self.task_id.clone(),
            task_name: self.task_name.clone(),
            trigger: self.trigger.as_str().to_string(),
            status: "progress".to_string(),
            progress: Some(progress.clamp(0.0, 1.0)),
            message: msg,
            timestamp: Utc::now().timestamp(),
            duration_ms: None,
        };
        self.inner.record_log(entry);
    }
}

struct SchedulerInner {
    db: Arc<Database>,
    emitter: Option<EventEmitter>,
    order: Mutex<Vec<String>>,
    tasks: Mutex<HashMap<String, RegisteredTask>>,
    logs: Mutex<VecDeque<ScheduledTaskLogEntry>>,
    shutdown: CancellationToken,
}

impl SchedulerInner {
    fn emit(&self, event: &str, payload: Value) {
        if let Some(ref emitter) = self.emitter {
            emitter(event, payload);
        }
    }

    fn record_log(&self, entry: ScheduledTaskLogEntry) {
        {
            let mut logs = self.logs.lock();
            if logs.len() >= LOG_CAPACITY {
                logs.pop_front();
            }
            logs.push_back(entry.clone());
        }
        if let Ok(val) = serde_json::to_value(&entry) {
            self.emit("scheduler:event", val);
        }
    }

    fn list_tasks_snapshot(&self) -> Vec<ScheduledTaskInfo> {
        let now = Utc::now().timestamp();
        let order = self.order.lock().clone();
        let tasks = self.tasks.lock();
        order
            .iter()
            .filter_map(|id| tasks.get(id).map(|t| t.to_info(now)))
            .collect()
    }

    fn emit_tasks_snapshot(&self) {
        let snap = self.list_tasks_snapshot();
        if let Ok(val) = serde_json::to_value(&snap) {
            self.emit("scheduler:tasks", val);
        }
    }

    fn persist_task(&self, id: &str, state: &PersistedTaskState) {
        if let Ok(raw) = serde_json::to_string(state) {
            let kv_key = format!("{KV_PREFIX}{id}");
            if let Err(e) = self.db.set_global_kv(&kv_key, &raw) {
                warn!("[scheduler] failed to persist task state for {id}: {e}");
            }
        }
    }
}

#[derive(Clone)]
pub struct TaskScheduler {
    inner: Arc<SchedulerInner>,
}

impl TaskScheduler {
    pub fn new(db: Arc<Database>, emitter: Option<EventEmitter>) -> Self {
        Self {
            inner: Arc::new(SchedulerInner {
                db,
                emitter,
                order: Mutex::new(Vec::new()),
                tasks: Mutex::new(HashMap::new()),
                logs: Mutex::new(VecDeque::with_capacity(LOG_CAPACITY)),
                shutdown: CancellationToken::new(),
            }),
        }
    }

    /// Register a task in the registry, restoring any persisted enabled/interval/history from SQLite `global_kv`.
    pub fn register_task<F, Fut>(&self, spec: TaskSpec, handler: F)
    where
        F: Fn(TaskRunContext) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = AppResult<String>> + Send + 'static,
    {
        let kv_key = format!("{KV_PREFIX}{}", spec.id);
        let persisted = self
            .inner
            .db
            .get_global_kv(&kv_key)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<PersistedTaskState>(&s).ok());

        let (enabled, interval_secs, last_run_at, last_status, last_message, last_duration_ms, run_count) =
            match persisted {
                Some(p) => (
                    p.enabled,
                    if p.interval_secs > 0 {
                        p.interval_secs
                    } else {
                        spec.default_interval_secs
                    },
                    p.last_run_at,
                    p.last_status,
                    p.last_message,
                    p.last_duration_ms,
                    p.run_count,
                ),
                None => (
                    spec.default_enabled,
                    spec.default_interval_secs,
                    None,
                    "idle".to_string(),
                    String::new(),
                    None,
                    0,
                ),
            };

        let id = spec.id.clone();
        let entry = RegisteredTask {
            spec,
            handler: Arc::new(move |ctx| Box::pin(handler(ctx))),
            enabled,
            interval_secs,
            last_run_at,
            last_status,
            last_message,
            last_duration_ms,
            run_count,
            running: false,
            last_started_mono: None,
        };

        let mut order = self.inner.order.lock();
        if !order.iter().any(|k| k == &id) {
            order.push(id.clone());
        }
        self.inner.tasks.lock().insert(id, entry);
    }

    /// Start the periodic background ticker loop (15s default interval).
    pub fn start(&self) -> tokio::task::JoinHandle<()> {
        self.start_with_tick(Duration::from_secs(DEFAULT_TICK_SECS))
    }

    pub fn start_with_tick(&self, tick_interval: Duration) -> tokio::task::JoinHandle<()> {
        let sched = self.clone();
        let cancel = self.inner.shutdown.clone();
        tokio::spawn(async move {
            info!("[scheduler] background task loop started (tick={tick_interval:?})");
            let mut ticker = tokio::time::interval(tick_interval);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = cancel.cancelled() => {
                        info!("[scheduler] background task loop cancelled cleanly");
                        break;
                    }
                    _ = ticker.tick() => {
                        sched.run_due_tasks_in_background();
                    }
                }
            }
        })
    }

    fn run_due_tasks_in_background(&self) {
        let now = Utc::now().timestamp();
        let due_ids: Vec<String> = {
            let order = self.inner.order.lock().clone();
            let tasks = self.inner.tasks.lock();
            order
                .into_iter()
                .filter(|id| tasks.get(id).is_some_and(|t| t.is_due(now)))
                .collect()
        };

        for id in due_ids {
            let sched = self.clone();
            tokio::spawn(async move {
                if let Err(e) = sched.execute_task(&id, TaskTrigger::Auto, false).await {
                    warn!("[scheduler] auto task {id} failed: {e}");
                }
            });
        }
    }

    pub fn list_tasks(&self) -> Vec<ScheduledTaskInfo> {
        self.inner.list_tasks_snapshot()
    }

    pub fn update_task(
        &self,
        task_id: &str,
        enabled: Option<bool>,
        interval_secs: Option<u64>,
    ) -> AppResult<ScheduledTaskInfo> {
        let now = Utc::now().timestamp();
        let (persisted, info) = {
            let mut tasks = self.inner.tasks.lock();
            let task = tasks
                .get_mut(task_id)
                .ok_or_else(|| AppError::msg(format!("未找到定时任务: {task_id}")))?;
            if let Some(en) = enabled {
                task.enabled = en;
            }
            if let Some(iv) = interval_secs {
                task.interval_secs = iv.clamp(MIN_USER_INTERVAL_SECS, MAX_USER_INTERVAL_SECS);
            }
            (task.to_persisted(), task.to_info(now))
        };
        self.inner.persist_task(task_id, &persisted);
        self.inner.emit_tasks_snapshot();
        Ok(info)
    }

    pub async fn trigger_task(
        &self,
        task_id: &str,
        force: bool,
    ) -> AppResult<ScheduledTaskTriggerResult> {
        self.execute_task(task_id, TaskTrigger::Manual, force).await
    }

    async fn execute_task(
        &self,
        task_id: &str,
        trigger: TaskTrigger,
        bypass_cooldown: bool,
    ) -> AppResult<ScheduledTaskTriggerResult> {
        if self.inner.shutdown.is_cancelled() {
            return Ok(ScheduledTaskTriggerResult {
                task_id: task_id.to_string(),
                executed: false,
                status: "skipped".to_string(),
                message: "调度器正在关闭".to_string(),
                duration_ms: None,
                cooldown_remaining_secs: 0,
            });
        }

        let now = Utc::now().timestamp();
        let (task_name, handler) = {
            let mut tasks = self.inner.tasks.lock();
            let task = tasks
                .get_mut(task_id)
                .ok_or_else(|| AppError::msg(format!("未找到定时任务: {task_id}")))?;

            if task.running {
                let msg = "任务正在执行中，已忽略重复触发".to_string();
                return Ok(ScheduledTaskTriggerResult {
                    task_id: task_id.to_string(),
                    executed: false,
                    status: "skipped".to_string(),
                    message: msg,
                    duration_ms: None,
                    cooldown_remaining_secs: task.cooldown_remaining_secs(now),
                });
            }

            let cd_rem = task.cooldown_remaining_secs(now);
            if cd_rem > 0 && !bypass_cooldown {
                let msg = format!("任务冷却中，请 {cd_rem} 秒后重试");
                let log = ScheduledTaskLogEntry {
                    id: uuid::Uuid::new_v4().simple().to_string(),
                    task_id: task_id.to_string(),
                    task_name: task.spec.name.clone(),
                    trigger: trigger.as_str().to_string(),
                    status: "skipped".to_string(),
                    progress: None,
                    message: msg.clone(),
                    timestamp: now,
                    duration_ms: None,
                };
                drop(tasks);
                self.inner.record_log(log);
                return Ok(ScheduledTaskTriggerResult {
                    task_id: task_id.to_string(),
                    executed: false,
                    status: "skipped".to_string(),
                    message: msg,
                    duration_ms: None,
                    cooldown_remaining_secs: cd_rem,
                });
            }

            task.running = true;
            task.last_started_mono = Some(Instant::now());
            (task.spec.name.clone(), task.handler.clone())
        };

        self.inner.record_log(ScheduledTaskLogEntry {
            id: uuid::Uuid::new_v4().simple().to_string(),
            task_id: task_id.to_string(),
            task_name: task_name.clone(),
            trigger: trigger.as_str().to_string(),
            status: "started".to_string(),
            progress: Some(0.0),
            message: format!(
                "开始执行（{}）",
                if trigger == TaskTrigger::Manual {
                    "手动触发"
                } else {
                    "定时触发"
                }
            ),
            timestamp: now,
            duration_ms: None,
        });
        self.inner.emit_tasks_snapshot();

        let started = Instant::now();
        let child_cancel = self.inner.shutdown.child_token();
        let ctx = TaskRunContext {
            task_id: task_id.to_string(),
            task_name: task_name.clone(),
            trigger,
            cancel: child_cancel.clone(),
            inner: self.inner.clone(),
        };

        let outcome = tokio::select! {
            biased;
            _ = child_cancel.cancelled() => Err(AppError::msg("任务因应用退出被取消")),
            res = handler(ctx) => {
                if child_cancel.is_cancelled() {
                    Err(AppError::msg("任务因应用退出被取消"))
                } else {
                    res
                }
            }
        };

        let duration_ms = started.elapsed().as_millis() as u64;
        let finished_unix = Utc::now().timestamp();
        let (status, message) = match outcome {
            Ok(msg) => ("success".to_string(), msg),
            Err(e) => {
                if child_cancel.is_cancelled() {
                    ("skipped".to_string(), e.to_string())
                } else {
                    ("error".to_string(), e.to_string())
                }
            }
        };

        let persisted = {
            let mut tasks = self.inner.tasks.lock();
            if let Some(task) = tasks.get_mut(task_id) {
                task.running = false;
                task.last_run_at = Some(finished_unix);
                task.last_status = status.clone();
                task.last_message = message.clone();
                task.last_duration_ms = Some(duration_ms);
                if status == "success" {
                    task.run_count = task.run_count.saturating_add(1);
                }
                Some(task.to_persisted())
            } else {
                None
            }
        };

        if let Some(p) = persisted {
            self.inner.persist_task(task_id, &p);
        }

        self.inner.record_log(ScheduledTaskLogEntry {
            id: uuid::Uuid::new_v4().simple().to_string(),
            task_id: task_id.to_string(),
            task_name,
            trigger: trigger.as_str().to_string(),
            status: status.clone(),
            progress: if status == "success" { Some(1.0) } else { None },
            message: message.clone(),
            timestamp: finished_unix,
            duration_ms: Some(duration_ms),
        });
        self.inner.emit_tasks_snapshot();

        Ok(ScheduledTaskTriggerResult {
            task_id: task_id.to_string(),
            executed: status != "skipped",
            status,
            message,
            duration_ms: Some(duration_ms),
            cooldown_remaining_secs: 0,
        })
    }

    pub fn list_logs(&self, task_id: Option<&str>, limit: usize) -> Vec<ScheduledTaskLogEntry> {
        let cap = limit.clamp(1, LOG_CAPACITY);
        let logs = self.inner.logs.lock();
        logs.iter()
            .rev()
            .filter(|e| task_id.map(|id| e.task_id == id).unwrap_or(true))
            .take(cap)
            .cloned()
            .collect()
    }

    pub fn clear_logs(&self) {
        self.inner.logs.lock().clear();
    }

    /// Gracefully cancel the scheduler loop and any in-flight tasks.
    pub fn shutdown(&self) {
        self.inner.shutdown.cancel();
    }
}

pub struct BuiltinTaskDeps {
    pub db: Arc<Database>,
    pub quark: Arc<QuarkService>,
    pub cms: Arc<CmsService>,
    pub scripts: Option<Arc<ScriptEngineService>>,
    pub tvbox: Option<Arc<TvBoxService>>,
    pub iptv: Option<Arc<IptvService>>,
    pub notifications: Option<Arc<NotificationService>>,
}

/// Register the built-in background jobs.
pub fn register_builtin_tasks(scheduler: &TaskScheduler, deps: BuiltinTaskDeps) {
    let BuiltinTaskDeps {
        db,
        quark,
        cms,
        scripts,
        tvbox,
        iptv,
        notifications,
    } = deps;
    // 1. Cache & temp-file cleanup (active immediately in Phase 0)
    let db_clean = db.clone();
    let quark_clean = quark.clone();
    scheduler.register_task(
        TaskSpec {
            id: "cache_cleanup".into(),
            name: "缓存与临时转存清理".into(),
            description: "清理过期弹幕缓存、超限播放记录与临时转存文件".into(),
            default_enabled: true,
            default_interval_secs: 6 * 3600,
            cooldown_secs: 60,
            builtin: true,
        },
        move |ctx| {
            let db = db_clean.clone();
            let quark = quark_clean.clone();
            async move {
                ctx.report_progress(0.2, "正在清理过期弹幕缓存...");
                let dm_removed = db.clear_danmaku_cache(true)?;

                let settings = db.load_settings()?;
                let rec_removed = if settings.site.max_play_records > 0 {
                    db.cleanup_old_play_records(settings.site.max_play_records)?
                } else {
                    0
                };

                let mut quark_removed = 0usize;
                if !ctx.is_cancelled()
                    && settings.quark.enabled
                    && settings.quark.auto_cleanup
                    && !settings.quark.cookie.trim().is_empty()
                {
                    ctx.report_progress(0.65, "正在检查夸克临时转存 LRU 阈值...");
                    quark_removed = quark.run_lru_cleanup(&settings.quark, None).await.unwrap_or(0);
                }

                Ok(format!(
                    "完成：过期弹幕 {dm_removed} 条，超限播放记录 {rec_removed} 条，夸克临时文件 {quark_removed} 个"
                ))
            }
        },
    );

    // 2. Config subscription refresh (Phase 1 T1.3)
    let db_sub = db.clone();
    let cms_sub = cms.clone();
    scheduler.register_task(
        TaskSpec {
            id: "config_subscription".into(),
            name: "配置订阅自动拉取".into(),
            description: "定时同步远程 MoonTV config.json 订阅源并增量合并（保留本地 custom 源）".into(),
            default_enabled: false,
            default_interval_secs: 24 * 3600,
            cooldown_secs: 300,
            builtin: true,
        },
        move |ctx| {
            let db = db_sub.clone();
            let cms = cms_sub.clone();
            async move {
                let settings = db.load_settings()?;
                let sub = settings.sources.subscription;
                let url = sub.url.trim().to_string();
                if url.is_empty() {
                    return Ok("未配置订阅地址，已跳过拉取".into());
                }
                ctx.report_progress(0.25, format!("正在拉取订阅：{url}"));
                let proxy_opt = {
                    let p = sub.proxy.trim();
                    if p.is_empty() { None } else { Some(p) }
                };
                let raw = cms.fetch_subscription_raw(&url, proxy_opt).await?;
                if ctx.is_cancelled() {
                    return Err(AppError::msg("任务已取消"));
                }
                ctx.report_progress(0.75, "正在解析并增量合并视频源...");
                let next_sub = ConfigSubscriptionSettings {
                    url,
                    auto_update: sub.auto_update,
                    last_check: Utc::now().to_rfc3339(),
                    proxy: sub.proxy,
                };
                let summary = apply_config_file(&db, &raw, Some(next_sub), false)?;
                Ok(format!(
                    "同步完成（{}）：新增 {} 个、更新 {} 个、保留本地 custom {} 个、直播源 {} 个",
                    summary.decoded_from,
                    summary.added,
                    summary.updated,
                    summary.preserved_custom,
                    summary.live_added_or_updated
                ))
            }
        },
    );

    // 3. IPTV live channels refresh (Phase 5 T5.1)
    let db_live = db.clone();
    scheduler.register_task(
        TaskSpec {
            id: "live_refresh".into(),
            name: "IPTV 直播源刷新".into(),
            description: "按周期重新拉取 M3U/TXT 直播频道与 XMLTV EPG 节目单（默认 12 小时）".into(),
            default_enabled: false,
            default_interval_secs: 12 * 3600,
            cooldown_secs: 300,
            builtin: true,
        },
        move |ctx| {
            let db = db_live.clone();
            let iptv = iptv.clone();
            async move {
                let Some(svc) = iptv else {
                    return Ok("IPTV 服务未初始化".into());
                };
                ctx.report_progress(0.2, "正在刷新已启用的 IPTV 直播源与 EPG...");
                let summary = svc.refresh_all_enabled(&db).await?;
                Ok(summary.message)
            }
        },
    );

    // 4. Favorites & play records update detection (Phase 3 T3.9 + Phase 7 T7.2 notification hook)
    let db_upd = db.clone();
    let cms_upd = cms.clone();
    let ntf_upd = notifications.clone();
    scheduler.register_task(
        TaskSpec {
            id: "favorite_update_check".into(),
            name: "收藏与追更检测".into(),
            description: "检测在追剧集最新集数变更与源站失效状态，写入 new_episodes 并推送通知".into(),
            default_enabled: false,
            default_interval_secs: 6 * 3600,
            cooldown_secs: 300,
            builtin: true,
        },
        move |ctx| {
            let db = db_upd.clone();
            let cms = cms_upd.clone();
            let scripts = scripts.clone();
            let tvbox = tvbox.clone();
            let ntf = ntf_upd.clone();
            async move {
                ctx.report_progress(0.15, "正在检查收藏与历史剧集更新...");
                let summary = run_favorite_update_check(
                    &db,
                    &cms,
                    scripts.as_ref(),
                    tvbox.as_ref(),
                    60,
                )
                .await?;
                if summary.updated_count > 0 {
                    if let Some(ref svc) = ntf {
                        let preview: String = summary
                            .updated_items
                            .iter()
                            .take(3)
                            .map(|it| format!("《{}》+{}集", it.title, it.added_count))
                            .collect::<Vec<_>>()
                            .join("、");
                        let _ = svc.notify(
                            "favorite_update",
                            format!("发现 {} 部在追剧集更新", summary.updated_count),
                            if preview.is_empty() { summary.message.clone() } else { preview },
                            Some(r#"{"route":"library","tab":"favorites"}"#.into()),
                            true,
                        );
                    }
                }
                Ok(summary.message)
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn manual_trigger_progress_persistence_and_cooldown() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let events: Arc<Mutex<Vec<(String, Value)>>> = Arc::new(Mutex::new(Vec::new()));
        let ev_clone = events.clone();
        let emitter: EventEmitter = Arc::new(move |name, val| {
            ev_clone.lock().push((name.to_string(), val));
        });

        let sched = TaskScheduler::new(db.clone(), Some(emitter));
        let counter = Arc::new(AtomicUsize::new(0));
        let c = counter.clone();

        sched.register_task(
            TaskSpec {
                id: "demo".into(),
                name: "示例任务".into(),
                description: "测试".into(),
                default_enabled: false,
                default_interval_secs: 120,
                cooldown_secs: 30,
                builtin: false,
            },
            move |ctx| {
                let c = c.clone();
                async move {
                    ctx.report_progress(0.5, "执行到一半");
                    let n = c.fetch_add(1, Ordering::SeqCst) + 1;
                    Ok(format!("ok #{n}"))
                }
            },
        );

        // First trigger runs
        let r1 = sched.trigger_task("demo", false).await.unwrap();
        assert!(r1.executed);
        assert_eq!(r1.status, "success");
        assert_eq!(r1.message, "ok #1");
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        // Immediate duplicate trigger is blocked by cooldown
        let r2 = sched.trigger_task("demo", false).await.unwrap();
        assert!(!r2.executed);
        assert_eq!(r2.status, "skipped");
        assert!(r2.cooldown_remaining_secs > 0);
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        // Force trigger bypasses cooldown
        let r3 = sched.trigger_task("demo", true).await.unwrap();
        assert!(r3.executed);
        assert_eq!(counter.load(Ordering::SeqCst), 2);

        // Events & logs emitted
        let logs = sched.list_logs(Some("demo"), 20);
        assert!(logs.iter().any(|l| l.status == "progress" && l.message == "执行到一半"));
        assert!(logs.iter().any(|l| l.status == "skipped"));
        assert!(events.lock().iter().any(|(n, _)| n == "scheduler:event"));

        // Settings update & persistence across scheduler restart
        let updated = sched.update_task("demo", Some(true), Some(600)).unwrap();
        assert!(updated.enabled);
        assert_eq!(updated.interval_secs, 600);

        let sched2 = TaskScheduler::new(db, None);
        sched2.register_task(
            TaskSpec {
                id: "demo".into(),
                name: "示例任务".into(),
                description: "测试".into(),
                default_enabled: false,
                default_interval_secs: 120,
                cooldown_secs: 30,
                builtin: false,
            },
            |_| async { Ok("noop".into()) },
        );
        let restored = &sched2.list_tasks()[0];
        assert!(restored.enabled);
        assert_eq!(restored.interval_secs, 600);
        assert_eq!(restored.run_count, 2);
        assert!(restored.last_run_at.is_some());
    }

    #[tokio::test]
    async fn periodic_tick_runs_due_tasks_and_shutdown_cancels_cleanly() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let sched = TaskScheduler::new(db, None);
        let ran_enabled = Arc::new(AtomicUsize::new(0));
        let ran_disabled = Arc::new(AtomicUsize::new(0));

        let re = ran_enabled.clone();
        sched.register_task(
            TaskSpec {
                id: "auto_job".into(),
                name: "自动任务".into(),
                description: String::new(),
                default_enabled: true,
                default_interval_secs: 1,
                cooldown_secs: 0,
                builtin: false,
            },
            move |_| {
                let re = re.clone();
                async move {
                    re.fetch_add(1, Ordering::SeqCst);
                    Ok("done".into())
                }
            },
        );

        let rd = ran_disabled.clone();
        sched.register_task(
            TaskSpec {
                id: "disabled_job".into(),
                name: "禁用任务".into(),
                description: String::new(),
                default_enabled: false,
                default_interval_secs: 1,
                cooldown_secs: 0,
                builtin: false,
            },
            move |_| {
                let rd = rd.clone();
                async move {
                    rd.fetch_add(1, Ordering::SeqCst);
                    Ok("done".into())
                }
            },
        );

        let handle = sched.start_with_tick(Duration::from_millis(40));
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(ran_enabled.load(Ordering::SeqCst) >= 1);
        assert_eq!(ran_disabled.load(Ordering::SeqCst), 0);

        sched.shutdown();
        tokio::time::timeout(Duration::from_secs(1), handle)
            .await
            .expect("scheduler loop should stop promptly on shutdown")
            .unwrap();
    }

    #[tokio::test]
    async fn concurrent_trigger_guard_and_inflight_cancellation() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let sched = TaskScheduler::new(db, None);
        sched.register_task(
            TaskSpec {
                id: "slow".into(),
                name: "耗时任务".into(),
                description: String::new(),
                default_enabled: false,
                default_interval_secs: 3600,
                cooldown_secs: 0,
                builtin: false,
            },
            |ctx| async move {
                ctx.cancel.cancelled().await;
                Ok("unreachable".into())
            },
        );

        let s1 = sched.clone();
        let t1 = tokio::spawn(async move { s1.trigger_task("slow", true).await.unwrap() });
        tokio::time::sleep(Duration::from_millis(30)).await;

        let dup = sched.trigger_task("slow", true).await.unwrap();
        assert!(!dup.executed);
        assert!(dup.message.contains("正在执行中"));

        sched.shutdown();
        let res1 = tokio::time::timeout(Duration::from_secs(1), t1)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(res1.status, "skipped");
    }
}
