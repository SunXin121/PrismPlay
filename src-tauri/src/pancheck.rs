use crate::db::Database;
use crate::error::AppResult;
use crate::filename::{
    analyze_share_completeness, extract_expected_episodes_from_note, is_video_file, ShareVideoInput,
};
use crate::media_util::parse_json_bigint_safe;
use crate::models::{PancheckLinkInput, PancheckLinkResult, PancheckTaskStatus};
use crate::netdisk::{cmcc_aes_decrypt, cmcc_aes_encrypt};
use crate::quark::QUARK_PC_UA;
use chrono::Utc;
use futures_util::stream::{self, StreamExt};
use parking_lot::Mutex;
use regex::Regex;
use reqwest::header::{AUTHORIZATION, COOKIE, ORIGIN, REFERER, USER_AGENT};
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_CHECK_DIRS: usize = 24;
const MAX_CHECK_DEPTH: usize = 6;
const MAX_CHECK_PAGES_PER_DIR: usize = 5;
const LISTING_BUDGET: Duration = Duration::from_secs(15);

const UC_PC_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch";
const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

const XUNLEI_DEVICE_ID: &str = "5505bd0cab8c9469b98e5891d9fb3e0d";
const XUNLEI_CLIENT_ID: &str = "ZUBzD9J_XPXfn7f7";
const XUNLEI_CLIENT_VER: &str = "1.10.0.2633";
const XUNLEI_PKG: &str = "com.xunlei.browser";
const XUNLEI_UA: &str = "ANDROID-com.xunlei.browser/1.10.0.2633 networkType/WIFI appid/22062 deviceName/Xiaomi_M2004j7ac deviceModel/M2004J7AC OSVersion/13 protocolVersion/301 platformVersion/10 sdkVersion/233100 Oauth2Client/0.9";
const XUNLEI_ALGOS: &[&str] = &[
    "uWRwO7gPfdPB/0NfPtfQO+71",
    "F93x+qPluYy6jdgNpq+lwdH1ap6WOM+nfz8/V",
    "0HbpxvpXFsBK5CoTKam",
    "dQhzbhzFRcawnsZqRETT9AuPAJ+wTQso82mRv",
    "SAH98AmLZLRa6DB2u68sGhyiDh15guJpXhBzI",
    "unqfo7Z64Rie9RNHMOB",
    "7yxUdFADp3DOBvXdz0DPuKNVT35wqa5z0DEyEvf",
    "RBG",
    "ThTWPG5eC0UBqlbQ+04nZAptqGCdpv9o55A",
];

struct CachedResult {
    result: PancheckLinkResult,
    cached_at: Instant,
}

struct TaskRecord {
    status: PancheckTaskStatus,
    cancel: CancellationToken,
}

struct ProviderCheckOutcome {
    valid: bool,
    reason: String,
    rate_limited: bool,
    /// `Some((videos, truncated))` when share files were enumerated; `None` when listing could not run.
    listing: Option<(Vec<ShareVideoInput>, bool)>,
}

impl ProviderCheckOutcome {
    fn invalid(reason: impl Into<String>) -> Self {
        Self {
            valid: false,
            reason: reason.into(),
            rate_limited: false,
            listing: None,
        }
    }

    fn rate_limited(reason: impl Into<String>) -> Self {
        Self {
            valid: false,
            reason: reason.into(),
            rate_limited: true,
            listing: None,
        }
    }

    fn valid_unchecked(reason: impl Into<String>) -> Self {
        Self {
            valid: true,
            reason: reason.into(),
            rate_limited: false,
            listing: None,
        }
    }

    fn valid_with_listing(videos: Vec<ShareVideoInput>, truncated: bool) -> Self {
        Self {
            valid: true,
            reason: String::new(),
            rate_limited: false,
            listing: Some((videos, truncated)),
        }
    }
}

fn value_to_id(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn join_folder_path(parent: &str, child: &str) -> String {
    let clean_child = child.trim();
    if clean_child.is_empty() {
        return parent.to_string();
    }
    if parent.is_empty() || parent == "/" {
        format!("/{clean_child}")
    } else {
        format!("{parent}/{clean_child}")
    }
}

fn sanitize_optional_header(raw: &str) -> Option<String> {
    let norm = raw
        .replace('；', ";")
        .replace('：', ":")
        .replace('，', ",")
        .trim()
        .to_string();
    if norm.is_empty() || norm.chars().any(|c| (c as u32) > 255 || matches!(c, '\r' | '\n')) {
        return None;
    }
    Some(norm)
}

fn merge_cookie_pair(base: Option<&str>, key: &str, value: &str) -> Option<String> {
    let v = value.trim();
    match (base.map(str::trim).filter(|s| !s.is_empty()), v.is_empty()) {
        (None, true) => None,
        (Some(b), true) => Some(b.to_string()),
        (None, false) => Some(format!("{key}={v}")),
        (Some(b), false) => {
            let mut parts: Vec<String> = b
                .split(';')
                .map(str::trim)
                .filter(|p| {
                    !p.is_empty()
                        && !p
                            .split_once('=')
                            .is_some_and(|(k, _)| k.trim().eq_ignore_ascii_case(key))
                })
                .map(ToString::to_string)
                .collect();
            parts.push(format!("{key}={v}"));
            Some(parts.join("; "))
        }
    }
}

fn build_pancheck_result(
    url: String,
    cloud_type: String,
    outcome: ProviderCheckOutcome,
    expected_episodes: Option<u32>,
) -> PancheckLinkResult {
    let now = Utc::now().timestamp();
    if !outcome.valid {
        return PancheckLinkResult {
            url,
            cloud_type,
            valid: false,
            reason: outcome.reason,
            rate_limited: outcome.rate_limited,
            from_cache: false,
            checked_at: now,
            content_status: "unchecked".into(),
            episode_count: None,
            video_file_count: None,
            version_count: None,
            episode_range: None,
            missing_episodes: Vec::new(),
            missing_summary: None,
            truncated: false,
        };
    }

    let Some((videos, truncated)) = outcome.listing else {
        return PancheckLinkResult {
            url,
            cloud_type,
            valid: true,
            reason: outcome.reason,
            rate_limited: false,
            from_cache: false,
            checked_at: now,
            content_status: "unchecked".into(),
            episode_count: None,
            video_file_count: None,
            version_count: None,
            episode_range: None,
            missing_episodes: Vec::new(),
            missing_summary: None,
            truncated: false,
        };
    };

    let report = analyze_share_completeness(&videos, expected_episodes, truncated);
    if report.content_status == "empty" && !report.truncated {
        return PancheckLinkResult {
            url,
            cloud_type,
            valid: false,
            reason: "无视频文件".into(),
            rate_limited: false,
            from_cache: false,
            checked_at: now,
            content_status: "empty".into(),
            episode_count: Some(0),
            video_file_count: Some(0),
            version_count: Some(0),
            episode_range: None,
            missing_episodes: Vec::new(),
            missing_summary: report.missing_summary,
            truncated: false,
        };
    }

    let reason = if !outcome.reason.is_empty() {
        outcome.reason
    } else if report.content_status == "incomplete" {
        report.missing_summary.clone().unwrap_or_default()
    } else {
        String::new()
    };

    PancheckLinkResult {
        url,
        cloud_type,
        valid: true,
        reason,
        rate_limited: false,
        from_cache: false,
        checked_at: now,
        content_status: report.content_status,
        episode_count: Some(report.episode_count),
        video_file_count: Some(report.video_file_count),
        version_count: Some(report.version_count),
        episode_range: report.episode_range,
        missing_episodes: report.missing_episodes,
        missing_summary: report.missing_summary,
        truncated: report.truncated,
    }
}

/// Async batch netdisk & HTTP link liveness + content completeness checker supporting all 10 providers (T4.9):
/// quark, uc, baidu, aliyun, tianyi, cmcc, pan115, pan123, xunlei, http.
pub struct PancheckService {
    http: Client,
    db: Option<Arc<Database>>,
    cache: Arc<Mutex<HashMap<String, CachedResult>>>,
    tasks: Arc<Mutex<HashMap<String, TaskRecord>>>,
}

impl PancheckService {
    pub fn new(db: Arc<Database>) -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .redirect(crate::http_client::ssrf_redirect_policy(false, 5))
            .build()?;
        Ok(Self {
            http,
            db: Some(db),
            cache: Arc::new(Mutex::new(HashMap::new())),
            tasks: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    fn load_provider_cookie(&self, provider: &str) -> Option<String> {
        let db = self.db.as_ref()?;
        let settings = db.load_settings().ok()?;
        let raw = match provider {
            "quark" => settings.quark.cookie.as_str(),
            "uc" => settings.netdisk.uc.cookie.as_str(),
            "baidu" => settings.netdisk.baidu.cookie.as_str(),
            "cmcc" => settings.netdisk.cmcc.authorization.as_str(),
            _ => return None,
        };
        sanitize_optional_header(raw)
    }

    pub fn start_task(
        self: &Arc<Self>,
        links: Vec<PancheckLinkInput>,
        force: bool,
    ) -> PancheckTaskStatus {
        let task_id = format!("pc_{}", uuid::Uuid::new_v4().simple());
        let now = Utc::now().timestamp();
        let total = links.len();
        let init = PancheckTaskStatus {
            task_id: task_id.clone(),
            state: if total == 0 {
                "completed".into()
            } else {
                "running".into()
            },
            total,
            completed: 0,
            valid_count: 0,
            invalid_count: 0,
            incomplete_count: 0,
            results: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        let cancel = CancellationToken::new();
        {
            let mut guard = self.tasks.lock();
            if guard.len() > 32 {
                let oldest_key = guard
                    .iter()
                    .filter(|(_, v)| v.status.state != "running")
                    .min_by_key(|(_, v)| v.status.updated_at)
                    .map(|(k, _)| k.clone());
                if let Some(k) = oldest_key {
                    guard.remove(&k);
                }
            }
            guard.insert(
                task_id.clone(),
                TaskRecord {
                    status: init.clone(),
                    cancel: cancel.clone(),
                },
            );
        }

        if total > 0 {
            let svc = self.clone();
            let tid = task_id.clone();
            tokio::spawn(async move {
                let mut s = stream::iter(links)
                    .map(|item| {
                        let me = svc.clone();
                        let tok = cancel.clone();
                        async move {
                            if tok.is_cancelled() {
                                return None;
                            }
                            tokio::select! {
                                _ = tok.cancelled() => None,
                                res = me.check_single_with_meta(
                                    &item.url,
                                    &item.password,
                                    item.cloud_type.as_deref(),
                                    force,
                                    item.note.as_deref(),
                                    item.expected_episodes,
                                ) => Some(res),
                            }
                        }
                    })
                    .buffer_unordered(5);

                while let Some(opt) = s.next().await {
                    if let Some(res) = opt {
                        let mut guard = svc.tasks.lock();
                        if let Some(rec) = guard.get_mut(&tid) {
                            rec.status.completed += 1;
                            if res.valid {
                                rec.status.valid_count += 1;
                                if res.content_status == "incomplete" {
                                    rec.status.incomplete_count += 1;
                                }
                            } else {
                                rec.status.invalid_count += 1;
                            }
                            rec.status.results.push(res);
                            rec.status.updated_at = Utc::now().timestamp();
                        }
                    }
                    if cancel.is_cancelled() {
                        break;
                    }
                }

                let mut guard = svc.tasks.lock();
                if let Some(rec) = guard.get_mut(&tid) {
                    rec.status.state = if cancel.is_cancelled() {
                        "cancelled".into()
                    } else {
                        "completed".into()
                    };
                    rec.status.updated_at = Utc::now().timestamp();
                }
            });
        }

        init
    }

    pub fn get_task_status(&self, task_id: &str) -> Option<PancheckTaskStatus> {
        self.tasks.lock().get(task_id).map(|r| r.status.clone())
    }

    pub fn cancel_task(&self, task_id: &str) -> bool {
        let mut guard = self.tasks.lock();
        if let Some(rec) = guard.get_mut(task_id) {
            rec.cancel.cancel();
            if rec.status.state == "running" {
                rec.status.state = "cancelled".into();
                rec.status.updated_at = Utc::now().timestamp();
            }
            return true;
        }
        false
    }

    pub fn clear_cache(&self) {
        self.cache.lock().clear();
    }

    pub async fn check_single_with_meta(
        &self,
        url: &str,
        password: &str,
        cloud_hint: Option<&str>,
        force: bool,
        note: Option<&str>,
        expected_episodes: Option<u32>,
    ) -> PancheckLinkResult {
        let clean_url = url.trim().to_string();
        let clean_pwd = password.trim().to_string();
        let kind = detect_checker_type(&clean_url, cloud_hint);
        let eff_expected = expected_episodes
            .filter(|&n| n >= 2)
            .or_else(|| note.and_then(extract_expected_episodes_from_note));
        let cache_key = format!(
            "{kind}|{clean_url}|{clean_pwd}|{}",
            eff_expected.unwrap_or(0)
        );

        if !force {
            let guard = self.cache.lock();
            if let Some(hit) = guard.get(&cache_key) {
                if hit.cached_at.elapsed() < CACHE_TTL {
                    let mut res = hit.result.clone();
                    res.from_cache = true;
                    return res;
                }
            }
        }

        let outcome = match kind.as_str() {
            "quark" => self.check_quark(&clean_url, &clean_pwd).await,
            "uc" => self.check_uc(&clean_url, &clean_pwd).await,
            "baidu" => self.check_baidu(&clean_url, &clean_pwd).await,
            "aliyun" => self.check_aliyun(&clean_url, &clean_pwd).await,
            "tianyi" => self.check_tianyi(&clean_url, &clean_pwd).await,
            "cmcc" => self.check_cmcc(&clean_url, &clean_pwd).await,
            "pan115" => self.check_pan115(&clean_url, &clean_pwd).await,
            "pan123" => self.check_pan123(&clean_url, &clean_pwd).await,
            "xunlei" => self.check_xunlei(&clean_url, &clean_pwd).await,
            _ => self.check_http(&clean_url).await,
        };

        let result = build_pancheck_result(clean_url, kind, outcome, eff_expected);

        if !result.rate_limited {
            let mut guard = self.cache.lock();
            if guard.len() > 2000 {
                guard.retain(|_, v| v.cached_at.elapsed() < CACHE_TTL);
            }
            guard.insert(
                cache_key,
                CachedResult {
                    result: result.clone(),
                    cached_at: Instant::now(),
                },
            );
        }
        result
    }

    async fn check_quark(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_QUARK: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(id) = RE_QUARK
            .get_or_init(|| {
                Regex::new(r"(?:pan\.quark\.cn|pan\.qoark\.cn)/s/([a-zA-Z0-9_-]+)").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效夸克分享链接");
        };
        let cookie = self.load_provider_cookie("quark");
        let mut req = self
            .http
            .post("https://drive-pc.quark.cn/1/clouddrive/share/sharepage/token?pr=ucpro&fr=pc")
            .header(REFERER, "https://pan.quark.cn/")
            .header(USER_AGENT, QUARK_PC_UA)
            .json(&json!({ "pwd_id": id, "passcode": pwd }));
        if let Some(ref c) = cookie {
            req = req.header(COOKIE, c);
        }
        let resp = req.send().await;
        let stoken = match resp {
            Ok(r) if r.status().as_u16() == 429 => {
                return ProviderCheckOutcome::rate_limited("频率限制 (429)");
            }
            Ok(r) => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let code = v.get("code").and_then(Value::as_i64).unwrap_or(-1);
                if code == 0 || v.get("status").and_then(Value::as_i64) == Some(200) {
                    v.pointer("/data/stoken")
                        .or_else(|| v.pointer("/data/share_token"))
                        .or_else(|| v.pointer("/data/token"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                } else if code == 41008 {
                    return ProviderCheckOutcome::valid_unchecked("需要提取码");
                } else {
                    let msg = v
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("链接已失效");
                    return ProviderCheckOutcome::invalid(msg);
                }
            }
            Err(e) => return ProviderCheckOutcome::invalid(format!("检测失败: {e}")),
        };

        if stoken.is_empty() {
            return ProviderCheckOutcome::valid_unchecked("");
        }

        // Recursively inspect share files for empty-share & episode-completeness detection
        let started = Instant::now();
        let mut stack = vec![("0".to_string(), "/".to_string(), 0usize)];
        let mut visited: HashSet<String> = HashSet::new();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;
        let mut root_listed = false;

        while let Some((dir_fid, dir_path, depth)) = stack.pop() {
            if !visited.insert(dir_fid.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH || dirs_scanned >= MAX_CHECK_DIRS || started.elapsed() >= LISTING_BUDGET {
                truncated = true;
                break;
            }
            dirs_scanned += 1;

            let mut subdirs: Vec<(String, String, usize)> = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let query = {
                    let mut qs = url::form_urlencoded::Serializer::new(String::new());
                    qs.append_pair("pr", "ucpro")
                        .append_pair("fr", "pc")
                        .append_pair("pwd_id", &id)
                        .append_pair("stoken", &stoken)
                        .append_pair("pdir_fid", &dir_fid)
                        .append_pair("_page", &page.to_string())
                        .append_pair("_size", "200")
                        .append_pair("_fetch_banner", "0")
                        .append_pair("_fetch_share", "0")
                        .append_pair("_fetch_total", "1")
                        .append_pair("_sort", "file_type:asc,file_name:asc");
                    qs.finish()
                };
                let detail_url = format!(
                    "https://drive-h.quark.cn/1/clouddrive/share/sharepage/detail?{query}"
                );
                let mut dreq = self
                    .http
                    .get(&detail_url)
                    .header(REFERER, "https://pan.quark.cn/")
                    .header(USER_AGENT, QUARK_PC_UA);
                if let Some(ref c) = cookie {
                    dreq = dreq.header(COOKIE, c);
                }
                let Ok(dr) = dreq.send().await else {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                };
                if !dr.status().is_success() {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                }
                let dv: Value = dr.json().await.unwrap_or(Value::Null);
                let code = dv.get("code").and_then(Value::as_i64).unwrap_or(-1);
                let ok = code == 0 || dv.get("status").and_then(Value::as_i64) == Some(200);
                if !ok {
                    if matches!(code, 41004 | 41006 | 41010 | 41011) {
                        let msg = dv
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("链接已失效");
                        return ProviderCheckOutcome::invalid(msg);
                    }
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                }
                root_listed = true;
                let list = dv
                    .pointer("/data/list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let count = list.len();
                for item in list {
                    let fid = value_to_id(item.get("fid").or_else(|| item.get("file_id")));
                    let name = item
                        .get("file_name")
                        .or_else(|| item.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let is_dir = item.get("dir").and_then(Value::as_bool).unwrap_or(false)
                        || item.get("is_dir").and_then(Value::as_bool).unwrap_or(false)
                        || item.get("file_type").and_then(Value::as_i64) == Some(0);
                    let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
                    if fid.is_empty() || name.is_empty() {
                        continue;
                    }
                    if is_dir {
                        subdirs.push((fid, join_folder_path(&dir_path, &name), depth + 1));
                    } else if is_video_file(&name) {
                        videos.push(ShareVideoInput {
                            name,
                            folder_path: dir_path.clone(),
                            size,
                        });
                    }
                }
                if count < 200 {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        if !root_listed {
            return ProviderCheckOutcome::valid_unchecked("");
        }
        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_uc(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_UC: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(id) = RE_UC
            .get_or_init(|| Regex::new(r"drive\.uc\.cn/s/([a-zA-Z0-9_-]+)").unwrap())
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效 UC 分享链接");
        };

        // First attempt official UC share API so we can inspect video files & completeness
        let cookie = self.load_provider_cookie("uc");
        let mut treq = self
            .http
            .post("https://pc-api.uc.cn/1/clouddrive/share/sharepage/token?pr=UCBrowser&fr=pc&sys=darwin&ve=1.8.6")
            .header(REFERER, "https://drive.uc.cn/")
            .header(USER_AGENT, UC_PC_UA)
            .json(&json!({ "pwd_id": id, "passcode": pwd }));
        if let Some(ref c) = cookie {
            treq = treq.header(COOKIE, c);
        }
        if let Ok(tr) = treq.send().await {
            if tr.status().as_u16() == 429 {
                return ProviderCheckOutcome::rate_limited("频率限制 (429)");
            }
            if let Ok(tv) = tr.json::<Value>().await {
                let code = tv.get("code").and_then(Value::as_i64).unwrap_or(-1);
                if code == 41008 {
                    return ProviderCheckOutcome::valid_unchecked("需要提取码");
                }
                if matches!(code, 41002 | 41004 | 41006 | 41010 | 41011) {
                    let msg = tv
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("链接已失效");
                    return ProviderCheckOutcome::invalid(msg);
                }
                if code == 0 || tv.get("status").and_then(Value::as_i64) == Some(200) {
                    let stoken = tv
                        .pointer("/data/stoken")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if stoken.is_empty() {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    let started = Instant::now();
                    let mut stack = vec![("0".to_string(), "/".to_string(), 0usize)];
                    let mut visited: HashSet<String> = HashSet::new();
                    let mut videos: Vec<ShareVideoInput> = Vec::new();
                    let mut dirs_scanned = 0usize;
                    let mut truncated = false;
                    let mut root_listed = false;

                    while let Some((dir_fid, dir_path, depth)) = stack.pop() {
                        if !visited.insert(dir_fid.clone()) {
                            continue;
                        }
                        if depth > MAX_CHECK_DEPTH
                            || dirs_scanned >= MAX_CHECK_DIRS
                            || started.elapsed() >= LISTING_BUDGET
                        {
                            truncated = true;
                            break;
                        }
                        dirs_scanned += 1;
                        let mut subdirs: Vec<(String, String, usize)> = Vec::new();
                        for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                            if started.elapsed() >= LISTING_BUDGET {
                                truncated = true;
                                break;
                            }
                            let query = {
                                let mut qs = url::form_urlencoded::Serializer::new(String::new());
                                qs.append_pair("pr", "UCBrowser")
                                    .append_pair("fr", "pc")
                                    .append_pair("sys", "darwin")
                                    .append_pair("ve", "1.8.6")
                                    .append_pair("pwd_id", &id)
                                    .append_pair("stoken", &stoken)
                                    .append_pair("pdir_fid", &dir_fid)
                                    .append_pair("force", "0")
                                    .append_pair("_page", &page.to_string())
                                    .append_pair("_size", "100")
                                    .append_pair("_fetch_banner", "0")
                                    .append_pair("_fetch_share", "0")
                                    .append_pair("_fetch_total", "1")
                                    .append_pair("_sort", "file_type:asc,file_name:asc");
                                qs.finish()
                            };
                            let detail_url = format!(
                                "https://pc-api.uc.cn/1/clouddrive/share/sharepage/detail?{query}"
                            );
                            let mut dreq = self
                                .http
                                .get(&detail_url)
                                .header(REFERER, "https://drive.uc.cn/")
                                .header(USER_AGENT, UC_PC_UA);
                            if let Some(ref c) = cookie {
                                dreq = dreq.header(COOKIE, c);
                            }
                            let Ok(dr) = dreq.send().await else {
                                if !root_listed {
                                    return ProviderCheckOutcome::valid_unchecked("");
                                }
                                truncated = true;
                                break;
                            };
                            let dv: Value = dr.json().await.unwrap_or(Value::Null);
                            let dcode = dv.get("code").and_then(Value::as_i64).unwrap_or(-1);
                            if dcode != 0 && dv.get("status").and_then(Value::as_i64) != Some(200) {
                                if !root_listed {
                                    return ProviderCheckOutcome::valid_unchecked("");
                                }
                                truncated = true;
                                break;
                            }
                            root_listed = true;
                            let list = dv
                                .pointer("/data/list")
                                .and_then(Value::as_array)
                                .cloned()
                                .unwrap_or_default();
                            let count = list.len();
                            for item in list {
                                let fid = value_to_id(item.get("fid"));
                                let name = item
                                    .get("file_name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string();
                                let is_dir =
                                    item.get("dir").and_then(Value::as_bool).unwrap_or(false)
                                        || item.get("file_type").and_then(Value::as_i64) == Some(0);
                                let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
                                if fid.is_empty() || name.is_empty() {
                                    continue;
                                }
                                if is_dir {
                                    subdirs.push((
                                        fid,
                                        join_folder_path(&dir_path, &name),
                                        depth + 1,
                                    ));
                                } else if is_video_file(&name) {
                                    videos.push(ShareVideoInput {
                                        name,
                                        folder_path: dir_path.clone(),
                                        size,
                                    });
                                }
                            }
                            if count < 100 {
                                break;
                            }
                            if page == MAX_CHECK_PAGES_PER_DIR {
                                truncated = true;
                            }
                        }
                        for sub in subdirs.into_iter().rev() {
                            stack.push(sub);
                        }
                    }
                    return if root_listed {
                        ProviderCheckOutcome::valid_with_listing(videos, truncated)
                    } else {
                        ProviderCheckOutcome::valid_unchecked("")
                    };
                }
            }
        }

        // Fallback: HTML keyword check (when API requires auth or changes behavior)
        match self
            .http
            .get(format!("https://drive.uc.cn/s/{id}"))
            .header(
                USER_AGENT,
                "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/110.0 Mobile Safari/537.36",
            )
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let body = r.text().await.unwrap_or_default();
                for kw in ["失效", "不存在", "违规", "删除", "已过期", "被取消"] {
                    if body.contains(kw) {
                        return ProviderCheckOutcome::invalid("链接已失效");
                    }
                }
                if body.contains("文件") || body.contains("分享") {
                    ProviderCheckOutcome::valid_unchecked("")
                } else {
                    ProviderCheckOutcome::invalid("无法判断有效性")
                }
            }
            Ok(r) => ProviderCheckOutcome::invalid(format!("HTTP {}", r.status().as_u16())),
            Err(e) => ProviderCheckOutcome::invalid(e.to_string()),
        }
    }

    async fn check_baidu(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_BAIDU: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(surl) = RE_BAIDU
            .get_or_init(|| {
                Regex::new(r"pan\.baidu\.com/(?:s/|wap/init\?surl=)([a-zA-Z0-9_-]+)").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效百度分享链接");
        };
        let short = surl.strip_prefix('1').unwrap_or(&surl);
        let eff_pwd = if !pwd.is_empty() {
            pwd.to_string()
        } else {
            url::Url::parse(url)
                .ok()
                .and_then(|u| {
                    u.query_pairs()
                        .find(|(k, _)| k == "pwd")
                        .map(|(_, v)| v.into_owned())
                })
                .unwrap_or_default()
        };
        let saved_cookie = self.load_provider_cookie("baidu");
        let mut bdclnd = String::new();
        if !eff_pwd.is_empty() {
            let mut vreq = self
                .http
                .post(format!(
                    "https://pan.baidu.com/share/verify?surl={short}&pwd={eff_pwd}"
                ))
                .header(USER_AGENT, BROWSER_UA)
                .header(REFERER, url)
                .form(&[("pwd", eff_pwd.as_str())]);
            if let Some(ref c) = saved_cookie {
                vreq = vreq.header(COOKIE, c);
            }
            if let Ok(r) = vreq.send().await {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                if v.get("errno").and_then(Value::as_i64) != Some(0) {
                    return ProviderCheckOutcome::invalid(format!(
                        "提取码或链接失效 (errno={})",
                        v.get("errno").and_then(Value::as_i64).unwrap_or(-1)
                    ));
                }
                bdclnd = v
                    .get("randsk")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
            }
        }
        let eff_cookie = merge_cookie_pair(saved_cookie.as_deref(), "BDCLND", &bdclnd);
        let mut req = self
            .http
            .get("https://pan.baidu.com/share/list")
            .header(USER_AGENT, BROWSER_UA)
            .header(REFERER, "https://pan.baidu.com/")
            .query(&[
                ("web", "5"),
                ("app_id", "250528"),
                ("page", "1"),
                ("num", "100"),
                ("shorturl", short),
                ("root", "1"),
            ]);
        if let Some(ref c) = eff_cookie {
            req = req.header(COOKIE, c);
        }
        let root_val = match req.send().await {
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let errno = v.get("errno").and_then(Value::as_i64).unwrap_or(-1);
                if errno == 0 {
                    v
                } else if matches!(errno, -9 | 105 | 117 | 145) {
                    return ProviderCheckOutcome::invalid(format!("链接已失效 (errno={errno})"));
                } else if matches!(errno, -12 | 115) {
                    return ProviderCheckOutcome::valid_unchecked("需要提取码");
                } else {
                    return ProviderCheckOutcome::invalid(format!("errno={errno}"));
                }
            }
            Ok(r) => return ProviderCheckOutcome::invalid(format!("HTTP {}", r.status().as_u16())),
            Err(e) => return ProviderCheckOutcome::invalid(e.to_string()),
        };

        let uk = value_to_id(root_val.get("uk").or_else(|| root_val.get("share_uk")));
        let shareid_num = value_to_id(root_val.get("share_id"));
        let root_list = root_val
            .get("list")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let started = Instant::now();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        // (api_dir_param, display_folder_path, depth)
        let mut stack: Vec<(String, String, usize)> = Vec::new();
        let mut visited: HashSet<String> = HashSet::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;

        let push_baidu_items = |items: &[Value],
                                folder: &str,
                                depth: usize,
                                videos: &mut Vec<ShareVideoInput>,
                                subdirs: &mut Vec<(String, String, usize)>| {
            for it in items {
                let is_dir = it.get("isdir").and_then(Value::as_i64).unwrap_or(0) == 1
                    || it.get("isdir").and_then(Value::as_str) == Some("1");
                let name = it
                    .get("server_filename")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let size = it.get("size").and_then(Value::as_u64).unwrap_or(0);
                if name.is_empty() {
                    continue;
                }
                if is_dir {
                    let child_folder = join_folder_path(folder, &name);
                    let api_dir = it
                        .get("path")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| {
                            let fs_id = value_to_id(it.get("fs_id"));
                            if !shareid_num.is_empty() && !fs_id.is_empty() {
                                format!("/sharelink{shareid_num}-{fs_id}{child_folder}")
                            } else {
                                child_folder.clone()
                            }
                        });
                    subdirs.push((api_dir, child_folder, depth + 1));
                } else if is_video_file(&name) {
                    videos.push(ShareVideoInput {
                        name,
                        folder_path: folder.to_string(),
                        size,
                    });
                }
            }
        };

        let mut root_subdirs = Vec::new();
        push_baidu_items(&root_list, "/", 0, &mut videos, &mut root_subdirs);
        if root_list.len() >= 100 {
            for page in 2..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let mut preq = self
                    .http
                    .get("https://pan.baidu.com/share/list")
                    .header(USER_AGENT, BROWSER_UA)
                    .header(REFERER, "https://pan.baidu.com/")
                    .query(&[
                        ("web", "5"),
                        ("app_id", "250528"),
                        ("page", &page.to_string()),
                        ("num", "100"),
                        ("shorturl", short),
                        ("root", "1"),
                    ]);
                if let Some(ref c) = eff_cookie {
                    preq = preq.header(COOKIE, c);
                }
                let Ok(pr) = preq.send().await else {
                    truncated = true;
                    break;
                };
                let pv: Value = pr.json().await.unwrap_or(Value::Null);
                if pv.get("errno").and_then(Value::as_i64) != Some(0) {
                    truncated = true;
                    break;
                }
                let plist = pv
                    .get("list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let cnt = plist.len();
                push_baidu_items(&plist, "/", 0, &mut videos, &mut root_subdirs);
                if cnt < 100 {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
            }
        }
        for sub in root_subdirs.into_iter().rev() {
            stack.push(sub);
        }

        while let Some((api_dir, folder, depth)) = stack.pop() {
            if !visited.insert(api_dir.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;

            let mut subdirs = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let page_str = page.to_string();
                let mut q: Vec<(&str, &str)> = vec![
                    ("web", "5"),
                    ("app_id", "250528"),
                    ("page", &page_str),
                    ("num", "100"),
                    ("shorturl", short),
                    ("dir", &api_dir),
                ];
                if !bdclnd.is_empty() {
                    q.push(("sekey", &bdclnd));
                }
                if !uk.is_empty() && !shareid_num.is_empty() {
                    q.push(("uk", &uk));
                    q.push(("shareid", &shareid_num));
                }
                let mut dreq = self
                    .http
                    .get("https://pan.baidu.com/share/list")
                    .header(USER_AGENT, BROWSER_UA)
                    .header(REFERER, "https://pan.baidu.com/")
                    .query(&q);
                if let Some(ref c) = eff_cookie {
                    dreq = dreq.header(COOKIE, c);
                }
                let Ok(dr) = dreq.send().await else {
                    truncated = true;
                    break;
                };
                let dv: Value = dr.json().await.unwrap_or(Value::Null);
                if dv.get("errno").and_then(Value::as_i64) != Some(0) {
                    truncated = true;
                    break;
                }
                let dlist = dv
                    .get("list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let cnt = dlist.len();
                push_baidu_items(&dlist, &folder, depth, &mut videos, &mut subdirs);
                if cnt < 100 {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_aliyun(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        let Some(share_id) = url::Url::parse(url).ok().and_then(|u| {
            u.path_segments()
                .and_then(|mut s| s.rfind(|p| !p.is_empty()).map(ToString::to_string))
        }) else {
            return ProviderCheckOutcome::invalid("无法提取阿里云盘 share_id");
        };
        let api = format!(
            "https://api.aliyundrive.com/adrive/v3/share_link/get_share_by_anonymous?share_id={share_id}"
        );
        let anon_val = match self
            .http
            .post(api)
            .header(ORIGIN, "https://www.alipan.com")
            .header(REFERER, "https://www.alipan.com/")
            .header("X-Canary", "client=web,app=share,version=v2.3.1")
            .json(&json!({ "share_id": share_id }))
            .send()
            .await
        {
            Ok(r) if r.status().as_u16() == 429 => {
                return ProviderCheckOutcome::rate_limited("API 频率限制 (429)");
            }
            Ok(r) if r.status().is_success() => r.json::<Value>().await.unwrap_or(Value::Null),
            Ok(r) => {
                return ProviderCheckOutcome::invalid(format!(
                    "链接已失效 (HTTP {})",
                    r.status().as_u16()
                ));
            }
            Err(e) => return ProviderCheckOutcome::invalid(e.to_string()),
        };

        let root_infos = anon_val
            .get("file_infos")
            .and_then(Value::as_array)
            .cloned();
        if let Some(ref infos) = root_infos {
            if infos.is_empty() {
                return ProviderCheckOutcome::valid_with_listing(Vec::new(), false);
            }
            let has_folders = infos
                .iter()
                .any(|i| i.get("type").and_then(Value::as_str) == Some("folder"));
            if !has_folders && infos.len() < 10 {
                let videos: Vec<ShareVideoInput> = infos
                    .iter()
                    .filter_map(|i| {
                        let name = i.get("file_name").and_then(Value::as_str)?.to_string();
                        let cat = i.get("category").and_then(Value::as_str).unwrap_or("");
                        if cat == "video" || is_video_file(&name) {
                            Some(ShareVideoInput {
                                name,
                                folder_path: "/".into(),
                                size: i.get("size").and_then(Value::as_u64).unwrap_or(0),
                            })
                        } else {
                            None
                        }
                    })
                    .collect();
                return ProviderCheckOutcome::valid_with_listing(videos, false);
            }
        }

        // Request anonymous share_token to enumerate subfolders
        let tok_resp = self
            .http
            .post("https://api.aliyundrive.com/v2/share_link/get_share_token")
            .header(ORIGIN, "https://www.alipan.com")
            .header(REFERER, "https://www.alipan.com/")
            .json(&json!({ "share_id": share_id, "share_pwd": pwd }))
            .send()
            .await;
        let share_token = match tok_resp {
            Ok(r) if r.status().is_success() => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| {
                    v.get("share_token")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                })
                .unwrap_or_default(),
            Ok(r) => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let code = v.get("code").and_then(Value::as_str).unwrap_or("");
                if code.contains("SharePwd") || code.contains("Password") {
                    return ProviderCheckOutcome::valid_unchecked("需要提取码");
                }
                return ProviderCheckOutcome::valid_unchecked("");
            }
            Err(_) => return ProviderCheckOutcome::valid_unchecked(""),
        };

        if share_token.is_empty() {
            return ProviderCheckOutcome::valid_unchecked("");
        }

        let started = Instant::now();
        let mut stack = vec![("root".to_string(), "/".to_string(), 0usize)];
        let mut visited: HashSet<String> = HashSet::new();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;
        let mut root_listed = false;

        while let Some((parent_id, dir_path, depth)) = stack.pop() {
            if !visited.insert(parent_id.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;
            let mut marker = String::new();
            let mut subdirs = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let Ok(lr) = self
                    .http
                    .post("https://api.aliyundrive.com/adrive/v2/file/list_by_share")
                    .header(ORIGIN, "https://www.alipan.com")
                    .header(REFERER, "https://www.alipan.com/")
                    .header("x-share-token", &share_token)
                    .json(&json!({
                        "share_id": share_id,
                        "parent_file_id": parent_id,
                        "limit": 100,
                        "marker": marker,
                        "order_by": "name",
                        "order_direction": "ASC",
                    }))
                    .send()
                    .await
                else {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                };
                if !lr.status().is_success() {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                }
                let lv: Value = lr.json().await.unwrap_or(Value::Null);
                root_listed = true;
                let items = lv
                    .get("items")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for it in items {
                    let fid = value_to_id(it.get("file_id"));
                    let name = it
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let kind = it.get("type").and_then(Value::as_str).unwrap_or("");
                    let cat = it.get("category").and_then(Value::as_str).unwrap_or("");
                    let size = it.get("size").and_then(Value::as_u64).unwrap_or(0);
                    if fid.is_empty() || name.is_empty() {
                        continue;
                    }
                    if kind == "folder" {
                        subdirs.push((fid, join_folder_path(&dir_path, &name), depth + 1));
                    } else if cat == "video" || is_video_file(&name) {
                        videos.push(ShareVideoInput {
                            name,
                            folder_path: dir_path.clone(),
                            size,
                        });
                    }
                }
                let next_marker = lv
                    .get("next_marker")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if next_marker.is_empty() {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
                marker = next_marker;
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        if !root_listed {
            return ProviderCheckOutcome::valid_unchecked("");
        }
        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_tianyi(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_TIANYI: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(code) = RE_TIANYI
            .get_or_init(|| {
                Regex::new(
                    r"(?i)cloud\.189\.cn/(?:web/share\?code=|t/|share\.html#/t/)([a-zA-Z0-9]+)",
                )
                .unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效天翼链接");
        };
        if !pwd.is_empty() {
            let _ = self
                .http
                .get("https://cloud.189.cn/api/open/share/checkAccessCode.action")
                .query(&[("shareCode", code.as_str()), ("accessCode", pwd)])
                .send()
                .await;
        }
        let info = match self
            .http
            .get("https://cloud.189.cn/api/open/share/getShareInfoByCodeV2.action")
            .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
            .header("Sign-Type", "1")
            .query(&[("shareCode", code.as_str())])
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let body = r.text().await.unwrap_or_default();
                let v = parse_json_bigint_safe(&body).unwrap_or(Value::Null);
                let sid = value_to_id(v.get("shareId"));
                if !sid.is_empty() && sid != "0" {
                    v
                } else {
                    return ProviderCheckOutcome::invalid(
                        v.get("res_message")
                            .and_then(Value::as_str)
                            .unwrap_or("分享已失效"),
                    );
                }
            }
            Ok(r) => return ProviderCheckOutcome::invalid(format!("HTTP {}", r.status().as_u16())),
            Err(e) => return ProviderCheckOutcome::invalid(e.to_string()),
        };

        let need_code = info.get("needAccessCode").and_then(Value::as_i64).unwrap_or(0) == 1;
        if need_code && pwd.is_empty() {
            return ProviderCheckOutcome::valid_unchecked("需要提取码");
        }
        let is_folder = info
            .get("isFolder")
            .and_then(|v| {
                v.as_bool()
                    .or_else(|| v.as_str().map(|s| s.eq_ignore_ascii_case("true")))
            })
            .unwrap_or(false);
        if !is_folder {
            let name = info
                .get("fileName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let size = info.get("fileSize").and_then(Value::as_u64).unwrap_or(0);
            let mt = info.get("mediaType").and_then(Value::as_i64).unwrap_or(0);
            if name.is_empty() {
                return ProviderCheckOutcome::valid_unchecked("");
            }
            let videos = if mt == 3 || is_video_file(&name) {
                vec![ShareVideoInput {
                    name,
                    folder_path: "/".into(),
                    size,
                }]
            } else {
                Vec::new()
            };
            return ProviderCheckOutcome::valid_with_listing(videos, false);
        }

        let share_id = value_to_id(info.get("shareId"));
        let root_file_id = value_to_id(info.get("fileId"));
        let share_mode = value_to_id(info.get("shareMode"));
        if share_id.is_empty() || root_file_id.is_empty() {
            return ProviderCheckOutcome::valid_unchecked("");
        }

        let started = Instant::now();
        let mut stack = vec![(root_file_id, "/".to_string(), 0usize)];
        let mut visited: HashSet<String> = HashSet::new();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;
        let mut root_listed = false;

        while let Some((cur_id, dir_path, depth)) = stack.pop() {
            if !visited.insert(cur_id.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;
            let mut subdirs = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let page_str = page.to_string();
                let mut params: Vec<(&str, &str)> = vec![
                    ("key", "noCache"),
                    ("pageNum", &page_str),
                    ("pageSize", "100"),
                    ("fileId", &cur_id),
                    ("shareDirFileId", &cur_id),
                    ("isFolder", "true"),
                    ("shareId", &share_id),
                    ("shareMode", if share_mode.is_empty() { "3" } else { &share_mode }),
                    ("iconOption", "5"),
                    ("orderBy", "filename"),
                    ("descending", "false"),
                ];
                if !pwd.is_empty() {
                    params.push(("accessCode", pwd));
                }
                let Ok(lr) = self
                    .http
                    .get("https://cloud.189.cn/api/open/share/listShareDir.action")
                    .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
                    .query(&params)
                    .send()
                    .await
                else {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                };
                if !lr.status().is_success() {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                }
                let body = lr.text().await.unwrap_or_default();
                let data = parse_json_bigint_safe(&body).unwrap_or(Value::Null);
                let Some(ao) = data.get("fileListAO").filter(|v| v.is_object()) else {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                };
                root_listed = true;
                if let Some(folders) = ao.get("folderList").and_then(Value::as_array) {
                    for f in folders {
                        let fid = value_to_id(f.get("id"));
                        let fname = f.get("name").and_then(Value::as_str).unwrap_or("");
                        if !fid.is_empty() {
                            subdirs.push((fid, join_folder_path(&dir_path, fname), depth + 1));
                        }
                    }
                }
                if let Some(files) = ao.get("fileList").and_then(Value::as_array) {
                    for f in files {
                        let name = f
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let size = f.get("size").and_then(Value::as_u64).unwrap_or(0);
                        let mt = f.get("mediaType").and_then(Value::as_i64).unwrap_or(0);
                        if !name.is_empty() && (mt == 3 || is_video_file(&name)) {
                            videos.push(ShareVideoInput {
                                name,
                                folder_path: dir_path.clone(),
                                size,
                            });
                        }
                    }
                }
                let total = ao.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
                if total <= page * 100 {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        if !root_listed {
            return ProviderCheckOutcome::valid_unchecked("");
        }
        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn fetch_cmcc_dir(
        &self,
        link_id: &str,
        p_ca_id: &str,
        pwd: &str,
        b_num: usize,
        e_num: usize,
        auth: Option<&str>,
    ) -> Result<Value, String> {
        let payload = json!({
            "getOutLinkInfoReq": {
                "account": "", "linkID": link_id, "passwd": pwd,
                "caSrt": 1, "coSrt": 1, "srtDr": 0, "bNum": b_num, "pCaID": p_ca_id, "eNum": e_num
            },
            "commonAccountInfo": { "account": "", "accountType": 1 }
        });
        let enc = cmcc_aes_encrypt(&payload.to_string()).map_err(|_| "加密请求失败".to_string())?;
        let mut req = self
            .http
            .post("https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/getOutLinkInfoV6")
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header("hcy-cool-flag", "1")
            .body(enc);
        if let Some(a) = auth {
            req = req.header(AUTHORIZATION, a);
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status().as_u16()));
        }
        let raw = resp.text().await.unwrap_or_default();
        let t = raw.trim().trim_matches('"');
        let plain = cmcc_aes_decrypt(t).map_err(|_| "响应解析失败".to_string())?;
        serde_json::from_str::<Value>(&plain).map_err(|_| "响应解析失败".to_string())
    }

    async fn check_cmcc(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_CMCC: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(link_id) = RE_CMCC
            .get_or_init(|| {
                Regex::new(r"(?:yun|caiyun)\.139\.com/(?:shareweb/#/w/i/|sharewap/#/m/i\?|[mw]/i(?:/|\?))([^&/\s#]+)")
                    .unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效移动云盘链接");
        };
        let auth = self.load_provider_cookie("cmcc");
        let root_val = match self
            .fetch_cmcc_dir(&link_id, "root", pwd, 1, 200, auth.as_deref())
            .await
        {
            Ok(v) => v,
            Err(e) => return ProviderCheckOutcome::invalid(e),
        };
        let code = root_val
            .pointer("/result/resultCode")
            .and_then(Value::as_str)
            .unwrap_or("");
        let has_data = root_val
            .get("data")
            .is_some_and(|d| d.get("coLst").is_some() || d.get("caLst").is_some());
        if code != "0" && !has_data {
            let desc = root_val
                .pointer("/result/resultDesc")
                .and_then(Value::as_str)
                .unwrap_or("分享已失效");
            if desc.contains("密码") || desc.contains("提取码") {
                return ProviderCheckOutcome::valid_unchecked("需要提取码");
            }
            return ProviderCheckOutcome::invalid(desc);
        }

        let started = Instant::now();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut stack: Vec<(String, String, usize)> = Vec::new();
        let mut visited: HashSet<String> = HashSet::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;

        let collect_cmcc = |data: &Value,
                            dir_path: &str,
                            depth: usize,
                            videos: &mut Vec<ShareVideoInput>,
                            subdirs: &mut Vec<(String, String, usize)>|
         -> usize {
            let mut count = 0usize;
            if let Some(files) = data.get("coLst").and_then(Value::as_array) {
                count += files.len();
                for f in files {
                    let co_type = f.get("coType").and_then(Value::as_i64).unwrap_or(0);
                    let name = f
                        .get("coName")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let size = f.get("coSize").and_then(Value::as_u64).unwrap_or(0);
                    if !name.is_empty() && (co_type == 3 || is_video_file(&name)) {
                        videos.push(ShareVideoInput {
                            name,
                            folder_path: dir_path.to_string(),
                            size,
                        });
                    }
                }
            }
            if let Some(dirs) = data.get("caLst").and_then(Value::as_array) {
                count += dirs.len();
                for d in dirs {
                    let dp = d
                        .get("path")
                        .or_else(|| d.get("caID"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if !dp.is_empty() {
                        let dn = d.get("caName").and_then(Value::as_str).unwrap_or("");
                        subdirs.push((dp.to_string(), join_folder_path(dir_path, dn), depth + 1));
                    }
                }
            }
            count
        };

        let mut root_subdirs = Vec::new();
        let root_count = root_val
            .get("data")
            .map(|d| collect_cmcc(d, "/", 0, &mut videos, &mut root_subdirs))
            .unwrap_or(0);
        if root_count >= 200 {
            truncated = true;
        }
        for sub in root_subdirs.into_iter().rev() {
            stack.push(sub);
        }

        while let Some((dp, dir_path, depth)) = stack.pop() {
            if !visited.insert(dp.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;
            let mut subdirs = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let b_num = (page - 1) * 200 + 1;
                let e_num = page * 200;
                let Ok(dv) = self
                    .fetch_cmcc_dir(&link_id, &dp, pwd, b_num, e_num, auth.as_deref())
                    .await
                else {
                    truncated = true;
                    break;
                };
                let Some(data) = dv.get("data").filter(|v| v.is_object()) else {
                    truncated = true;
                    break;
                };
                let cnt = collect_cmcc(data, &dir_path, depth, &mut videos, &mut subdirs);
                if cnt < 200 {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_pan115(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_115: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(caps) = RE_115
            .get_or_init(|| {
                Regex::new(
                    r"(?i)(?:115|anxia|115cdn)\.com/s/([a-zA-Z0-9]+)(?:\?password=([^&#\s]+))?",
                )
                .unwrap()
            })
            .captures(url)
        else {
            return ProviderCheckOutcome::invalid("无效 115 链接");
        };
        let code = &caps[1];
        let recv = if !pwd.is_empty() {
            pwd
        } else {
            caps.get(2).map(|m| m.as_str()).unwrap_or("")
        };
        let started = Instant::now();
        let mut stack = vec![("0".to_string(), "/".to_string(), 0usize)];
        let mut visited: HashSet<String> = HashSet::new();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;
        let mut root_listed = false;

        while let Some((cid, dir_path, depth)) = stack.pop() {
            if !visited.insert(cid.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;
            let mut subdirs = Vec::new();
            for page in 0..MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let offset = (page * 500).to_string();
                let resp = self
                    .http
                    .get("https://webapi.115.com/share/snap")
                    .query(&[
                        ("share_code", code),
                        ("receive_code", recv),
                        ("cid", cid.as_str()),
                        ("offset", offset.as_str()),
                        ("limit", "500"),
                    ])
                    .send()
                    .await;
                let v = match resp {
                    Ok(r) if r.status().is_success() => {
                        r.json::<Value>().await.unwrap_or(Value::Null)
                    }
                    Ok(r) => {
                        if !root_listed {
                            return ProviderCheckOutcome::invalid(format!(
                                "HTTP {}",
                                r.status().as_u16()
                            ));
                        }
                        truncated = true;
                        break;
                    }
                    Err(e) => {
                        if !root_listed {
                            return ProviderCheckOutcome::invalid(e.to_string());
                        }
                        truncated = true;
                        break;
                    }
                };
                let state = v.get("state").and_then(Value::as_bool).unwrap_or(false);
                let share_state = v
                    .pointer("/data/share_state")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                if !state || share_state == 7 {
                    if !root_listed {
                        let err = v
                            .get("error")
                            .and_then(Value::as_str)
                            .unwrap_or("链接已失效");
                        if err.contains("访问码") {
                            return ProviderCheckOutcome::valid_unchecked("需要访问码");
                        }
                        return ProviderCheckOutcome::invalid(err);
                    }
                    truncated = true;
                    break;
                }
                root_listed = true;
                let list = v
                    .pointer("/data/list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let cnt = list.len();
                for it in list {
                    let fc = it.get("fc").and_then(Value::as_i64).unwrap_or(-1);
                    let name = it
                        .get("n")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if name.is_empty() {
                        continue;
                    }
                    if fc == 0 {
                        let fcid = value_to_id(it.get("cid"));
                        if !fcid.is_empty() {
                            subdirs.push((fcid, join_folder_path(&dir_path, &name), depth + 1));
                        }
                    } else if fc == 1 && is_video_file(&name) {
                        let size = it.get("s").and_then(Value::as_u64).unwrap_or(0);
                        videos.push(ShareVideoInput {
                            name,
                            folder_path: dir_path.clone(),
                            size,
                        });
                    }
                }
                let total = v
                    .pointer("/data/count")
                    .and_then(Value::as_u64)
                    .unwrap_or(cnt as u64) as usize;
                if cnt < 500 || (page + 1) * 500 >= total {
                    break;
                }
                if page + 1 == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        if !root_listed {
            return ProviderCheckOutcome::valid_unchecked("");
        }
        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_pan123(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_123: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(key) = RE_123
            .get_or_init(|| {
                Regex::new(r"(?i)123(?:684|865|912|pan)\.(?:com|cn)/s/([a-zA-Z0-9_-]+)").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效 123 云盘链接");
        };

        let started = Instant::now();
        let mut stack = vec![("0".to_string(), "/".to_string(), 0usize)];
        let mut visited: HashSet<String> = HashSet::new();
        let mut seen_files: HashSet<String> = HashSet::new();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;
        let mut root_listed = false;

        while let Some((parent_id, dir_path, depth)) = stack.pop() {
            if !visited.insert(parent_id.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;
            let mut next_cursor = "0".to_string();
            let mut subdirs = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let resp = self
                    .http
                    .get("https://www.123684.com/b/api/share/get")
                    .query(&[
                        ("limit", "100"),
                        ("next", next_cursor.as_str()),
                        ("orderBy", "file_name"),
                        ("orderDirection", "asc"),
                        ("shareKey", key.as_str()),
                        ("SharePwd", pwd),
                        ("ParentFileId", parent_id.as_str()),
                        ("Page", "1"),
                    ])
                    .send()
                    .await;
                let v = match resp {
                    Ok(r) if r.status().is_success() => {
                        r.json::<Value>().await.unwrap_or(Value::Null)
                    }
                    Ok(r) => {
                        if !root_listed {
                            return ProviderCheckOutcome::invalid(format!(
                                "HTTP {}",
                                r.status().as_u16()
                            ));
                        }
                        truncated = true;
                        break;
                    }
                    Err(e) => {
                        if !root_listed {
                            return ProviderCheckOutcome::invalid(e.to_string());
                        }
                        truncated = true;
                        break;
                    }
                };
                let code = v.get("code").and_then(Value::as_i64).unwrap_or(-1);
                if code != 0 {
                    if !root_listed {
                        let msg = v
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("链接已失效");
                        if msg.contains("提取码") {
                            return ProviderCheckOutcome::valid_unchecked("需要提取码");
                        }
                        return ProviderCheckOutcome::invalid(msg);
                    }
                    truncated = true;
                    break;
                }
                root_listed = true;
                let inner = v.get("data").unwrap_or(&Value::Null);
                let info_list = inner
                    .get("InfoList")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for it in info_list {
                    let fname = it
                        .get("FileName")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let fid = value_to_id(it.get("FileId"));
                    let cat = it.get("Category").and_then(Value::as_i64).unwrap_or(-1);
                    if fid.is_empty() || fname.is_empty() {
                        continue;
                    }
                    if cat == 0 {
                        subdirs.push((fid, join_folder_path(&dir_path, &fname), depth + 1));
                    } else if (cat == 2 || is_video_file(&fname)) && seen_files.insert(fid) {
                        let size = it.get("Size").and_then(Value::as_u64).unwrap_or(0);
                        videos.push(ShareVideoInput {
                            name: fname,
                            folder_path: dir_path.clone(),
                            size,
                        });
                    }
                }
                let nc = value_to_id(inner.get("Next"));
                if nc.is_empty() || nc == "0" || nc == "-1" {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
                next_cursor = nc;
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        if !root_listed {
            return ProviderCheckOutcome::valid_unchecked("");
        }
        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_xunlei(&self, url: &str, pwd: &str) -> ProviderCheckOutcome {
        static RE_XL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(share_id) = RE_XL
            .get_or_init(|| Regex::new(r"pan\.xunlei\.com/s/([a-zA-Z0-9_-]+)").unwrap())
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return ProviderCheckOutcome::invalid("无效迅雷分享链接");
        };
        let ts = crate::media_util::now_unix_millis().to_string();
        let mut s = format!("{XUNLEI_CLIENT_ID}{XUNLEI_CLIENT_VER}{XUNLEI_PKG}{XUNLEI_DEVICE_ID}{ts}");
        for algo in XUNLEI_ALGOS {
            s = crate::media_util::md5_hex(format!("{s}{algo}").as_bytes());
        }
        let captcha_sign = format!("1.{s}");
        let captcha_tok = match self
            .http
            .post("https://xluser-ssl.xunlei.com/v1/shield/captcha/init")
            .header(USER_AGENT, XUNLEI_UA)
            .header("X-Device-Id", XUNLEI_DEVICE_ID)
            .json(&json!({
                "action": "GET:/drive/v1/share",
                "captcha_token": "",
                "client_id": XUNLEI_CLIENT_ID,
                "device_id": XUNLEI_DEVICE_ID,
                "meta": {
                    "timestamp": ts,
                    "captcha_sign": captcha_sign,
                    "client_version": XUNLEI_CLIENT_VER,
                    "package_name": XUNLEI_PKG,
                },
                "redirect_uri": "xlaccsdk01://xunlei.com/callback?state=harbor",
            }))
            .send()
            .await
        {
            Ok(r) => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| {
                    v.get("captcha_token")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                })
                .unwrap_or_default(),
            Err(_) => String::new(),
        };

        let started = Instant::now();
        let mut stack = vec![(String::new(), "/".to_string(), 0usize)];
        let mut visited: HashSet<String> = HashSet::new();
        let mut videos: Vec<ShareVideoInput> = Vec::new();
        let mut dirs_scanned = 0usize;
        let mut truncated = false;
        let mut root_listed = false;

        while let Some((parent_id, dir_path, depth)) = stack.pop() {
            if !visited.insert(parent_id.clone()) {
                continue;
            }
            if depth > MAX_CHECK_DEPTH
                || dirs_scanned >= MAX_CHECK_DIRS
                || started.elapsed() >= LISTING_BUDGET
            {
                truncated = true;
                break;
            }
            dirs_scanned += 1;
            let mut page_token = String::new();
            let mut subdirs = Vec::new();
            for page in 1..=MAX_CHECK_PAGES_PER_DIR {
                if started.elapsed() >= LISTING_BUDGET {
                    truncated = true;
                    break;
                }
                let mut q: Vec<(&str, &str)> = vec![
                    ("share_id", share_id.as_str()),
                    ("pass_code", pwd),
                    ("limit", "100"),
                ];
                if !parent_id.is_empty() {
                    q.push(("parent_id", parent_id.as_str()));
                }
                if !page_token.is_empty() {
                    q.push(("page_token", page_token.as_str()));
                }
                let mut req = self
                    .http
                    .get("https://api-pan.xunlei.com/drive/v1/share")
                    .header(USER_AGENT, XUNLEI_UA)
                    .header("X-Client-Id", XUNLEI_CLIENT_ID)
                    .header("X-Device-Id", XUNLEI_DEVICE_ID)
                    .query(&q);
                if !captcha_tok.is_empty() {
                    req = req.header("X-Captcha-Token", &captcha_tok);
                }
                let v = match req.send().await {
                    Ok(r) if r.status().as_u16() == 429 => {
                        if !root_listed {
                            return ProviderCheckOutcome::rate_limited("迅雷频率限制 (429)");
                        }
                        truncated = true;
                        break;
                    }
                    Ok(r) if r.status().is_success() => {
                        r.json::<Value>().await.unwrap_or(Value::Null)
                    }
                    Ok(r) => {
                        if !root_listed {
                            return ProviderCheckOutcome::invalid(format!(
                                "HTTP {}",
                                r.status().as_u16()
                            ));
                        }
                        truncated = true;
                        break;
                    }
                    Err(e) => {
                        if !root_listed {
                            return ProviderCheckOutcome::invalid(e.to_string());
                        }
                        truncated = true;
                        break;
                    }
                };
                let st = v.get("share_status").and_then(Value::as_str).unwrap_or("");
                if !root_listed && st != "OK" && v.get("files").is_none() {
                    if st == "PASS_CODE_EMPTY" {
                        return ProviderCheckOutcome::valid_unchecked("需要提取码");
                    }
                    return ProviderCheckOutcome::invalid(format!(
                        "状态: {}",
                        if st.is_empty() { "已失效" } else { st }
                    ));
                }
                let Some(files) = v.get("files").and_then(Value::as_array) else {
                    if !root_listed {
                        return ProviderCheckOutcome::valid_unchecked("");
                    }
                    truncated = true;
                    break;
                };
                root_listed = true;
                for f in files {
                    let fid = value_to_id(f.get("id"));
                    let name = f
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let kind = f.get("kind").and_then(Value::as_str).unwrap_or("");
                    let mime = f.get("mime_type").and_then(Value::as_str).unwrap_or("");
                    let size = f
                        .get("size")
                        .and_then(|s| s.as_u64().or_else(|| s.as_str()?.parse().ok()))
                        .unwrap_or(0);
                    if name.is_empty() {
                        continue;
                    }
                    if kind == "drive#folder" {
                        if !fid.is_empty() {
                            subdirs.push((fid, join_folder_path(&dir_path, &name), depth + 1));
                        }
                    } else if mime.starts_with("video/") || is_video_file(&name) {
                        videos.push(ShareVideoInput {
                            name,
                            folder_path: dir_path.clone(),
                            size,
                        });
                    }
                }
                let next = v
                    .get("next_page_token")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if next.is_empty() {
                    break;
                }
                if page == MAX_CHECK_PAGES_PER_DIR {
                    truncated = true;
                }
                page_token = next;
            }
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        if !root_listed {
            return ProviderCheckOutcome::valid_unchecked("");
        }
        ProviderCheckOutcome::valid_with_listing(videos, truncated)
    }

    async fn check_http(&self, url: &str) -> ProviderCheckOutcome {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return ProviderCheckOutcome::invalid("非 HTTP(S) 链接");
        }
        match self.http.head(url).send().await {
            Ok(r) if r.status().is_success() || r.status().is_redirection() => {
                ProviderCheckOutcome::valid_unchecked("")
            }
            Ok(r) if r.status().as_u16() == 405 => match self
                .http
                .get(url)
                .header(reqwest::header::RANGE, "bytes=0-1")
                .send()
                .await
            {
                Ok(g) if g.status().is_success() || g.status().as_u16() == 206 => {
                    ProviderCheckOutcome::valid_unchecked("")
                }
                Ok(g) => ProviderCheckOutcome::invalid(format!("HTTP {}", g.status().as_u16())),
                Err(e) => ProviderCheckOutcome::invalid(e.to_string()),
            },
            Ok(r) => ProviderCheckOutcome::invalid(format!("HTTP {}", r.status().as_u16())),
            Err(e) => ProviderCheckOutcome::invalid(e.to_string()),
        }
    }
}

pub fn detect_checker_type(url: &str, hint: Option<&str>) -> String {
    let lower = url.to_ascii_lowercase();
    if lower.contains("pan.quark.cn") || lower.contains("pan.qoark.cn") {
        return "quark".into();
    }
    if lower.contains("drive.uc.cn") {
        return "uc".into();
    }
    if lower.contains("pan.baidu.com") {
        return "baidu".into();
    }
    if lower.contains("alipan.com") || lower.contains("aliyundrive.com") {
        return "aliyun".into();
    }
    if lower.contains("cloud.189.cn") {
        return "tianyi".into();
    }
    if lower.contains("139.com") {
        return "cmcc".into();
    }
    if lower.contains("115.com") || lower.contains("115cdn.com") || lower.contains("anxia.com") {
        return "pan115".into();
    }
    if lower.contains("123pan.")
        || lower.contains("123684.")
        || lower.contains("123865.")
        || lower.contains("123912.")
    {
        return "pan123".into();
    }
    if lower.contains("pan.xunlei.com") {
        return "xunlei".into();
    }
    if let Some(h) = hint {
        match h.trim().to_ascii_lowercase().as_str() {
            "quark" => return "quark".into(),
            "uc" => return "uc".into(),
            "baidu" => return "baidu".into(),
            "aliyun" => return "aliyun".into(),
            "tianyi" | "189" => return "tianyi".into(),
            "cmcc" | "mobile" | "139" => return "cmcc".into(),
            "pan115" | "115" => return "pan115".into(),
            "pan123" | "123" => return "pan123".into(),
            "xunlei" => return "xunlei".into(),
            _ => {}
        }
    }
    "http".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_all_ten_pancheck_types() {
        assert_eq!(detect_checker_type("https://pan.quark.cn/s/1", None), "quark");
        assert_eq!(detect_checker_type("https://drive.uc.cn/s/1", None), "uc");
        assert_eq!(detect_checker_type("https://pan.baidu.com/s/1", None), "baidu");
        assert_eq!(detect_checker_type("https://www.alipan.com/s/1", None), "aliyun");
        assert_eq!(detect_checker_type("https://cloud.189.cn/t/1", None), "tianyi");
        assert_eq!(detect_checker_type("https://yun.139.com/w/i/1", None), "cmcc");
        assert_eq!(detect_checker_type("https://115.com/s/1", None), "pan115");
        assert_eq!(detect_checker_type("https://www.123684.com/s/1", None), "pan123");
        assert_eq!(detect_checker_type("https://pan.xunlei.com/s/1", None), "xunlei");
        assert_eq!(detect_checker_type("https://example.com/file.mp4", None), "http");
    }

    #[test]
    fn builds_empty_incomplete_and_deduplicated_complete_results() {
        let empty = build_pancheck_result(
            "https://pan.quark.cn/s/empty".into(),
            "quark".into(),
            ProviderCheckOutcome::valid_with_listing(vec![], false),
            None,
        );
        assert!(!empty.valid);
        assert_eq!(empty.content_status, "empty");
        assert_eq!(empty.reason, "无视频文件");

        // 7 episodes × 4 qualities = 28 files -> complete 7 episodes, 4 versions
        let mut videos = Vec::new();
        for q in ["4K DV", "4K HDR", "4K 高码", "1080P"] {
            for ep in 1..=7 {
                videos.push(ShareVideoInput {
                    name: format!("Show.S01E{ep:02}.mkv"),
                    folder_path: format!("/{q}"),
                    size: 2_000_000_000,
                });
            }
        }
        let full = build_pancheck_result(
            "https://pan.quark.cn/s/full".into(),
            "quark".into(),
            ProviderCheckOutcome::valid_with_listing(videos, false),
            None,
        );
        assert!(full.valid);
        assert_eq!(full.content_status, "complete");
        assert_eq!(full.episode_count, Some(7));
        assert_eq!(full.video_file_count, Some(28));
        assert_eq!(full.version_count, Some(4));
        assert_eq!(full.missing_summary, None);

        // Missing ep 1 and ep 4
        let partial_videos: Vec<ShareVideoInput> = [2, 3, 5, 6, 7]
            .into_iter()
            .map(|ep| ShareVideoInput {
                name: format!("Show.S01E{ep:02}.2160p.mkv"),
                folder_path: "/".into(),
                size: 2_000_000_000,
            })
            .collect();
        let partial = build_pancheck_result(
            "https://pan.quark.cn/s/partial".into(),
            "quark".into(),
            ProviderCheckOutcome::valid_with_listing(partial_videos, false),
            None,
        );
        assert!(partial.valid);
        assert_eq!(partial.content_status, "incomplete");
        assert_eq!(partial.episode_count, Some(5));
        assert_eq!(partial.missing_episodes, vec![1, 4]);
        assert_eq!(partial.missing_summary.as_deref(), Some("缺第1、4集"));
        assert_eq!(partial.reason, "缺第1、4集");
    }
}
