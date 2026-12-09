use crate::error::AppResult;
use crate::models::{PancheckLinkInput, PancheckLinkResult, PancheckTaskStatus};
use crate::netdisk::cmcc_aes_encrypt;
use chrono::Utc;
use futures_util::stream::{self, StreamExt};
use parking_lot::Mutex;
use regex::Regex;
use reqwest::header::{COOKIE, ORIGIN, REFERER, USER_AGENT};
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio_util::sync::CancellationToken;

const CACHE_TTL: Duration = Duration::from_secs(15 * 60);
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

/// Async batch netdisk & HTTP link liveness checker supporting all 10 providers (T4.9):
/// quark, uc, baidu, aliyun, tianyi, cmcc, pan115, pan123, xunlei, http.
pub struct PancheckService {
    http: Client,
    cache: Arc<Mutex<HashMap<String, CachedResult>>>,
    tasks: Arc<Mutex<HashMap<String, TaskRecord>>>,
}

impl PancheckService {
    pub fn new() -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .redirect(crate::http_client::ssrf_redirect_policy(false, 5))
            .build()?;
        Ok(Self {
            http,
            cache: Arc::new(Mutex::new(HashMap::new())),
            tasks: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub fn start_task(self: &Arc<Self>, links: Vec<PancheckLinkInput>, force: bool) -> PancheckTaskStatus {
        let task_id = format!("pc_{}", uuid::Uuid::new_v4().simple());
        let now = Utc::now().timestamp();
        let total = links.len();
        let init = PancheckTaskStatus {
            task_id: task_id.clone(),
            state: if total == 0 { "completed".into() } else { "running".into() },
            total,
            completed: 0,
            valid_count: 0,
            invalid_count: 0,
            results: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        let cancel = CancellationToken::new();
        {
            let mut guard = self.tasks.lock();
            // Prune old tasks beyond 32 entries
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
                                res = me.check_single(&item.url, &item.password, item.cloud_type.as_deref(), force) => Some(res),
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

    pub async fn check_single(
        &self,
        url: &str,
        password: &str,
        cloud_hint: Option<&str>,
        force: bool,
    ) -> PancheckLinkResult {
        let clean_url = url.trim().to_string();
        let clean_pwd = password.trim().to_string();
        let kind = detect_checker_type(&clean_url, cloud_hint);
        let cache_key = format!("{kind}|{clean_url}|{clean_pwd}");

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

        let (valid, reason, rate_limited) = match kind.as_str() {
            "quark" => self.check_quark(&clean_url, &clean_pwd).await,
            "uc" => self.check_uc(&clean_url).await,
            "baidu" => self.check_baidu(&clean_url, &clean_pwd).await,
            "aliyun" => self.check_aliyun(&clean_url).await,
            "tianyi" => self.check_tianyi(&clean_url, &clean_pwd).await,
            "cmcc" => self.check_cmcc(&clean_url, &clean_pwd).await,
            "pan115" => self.check_pan115(&clean_url, &clean_pwd).await,
            "pan123" => self.check_pan123(&clean_url, &clean_pwd).await,
            "xunlei" => self.check_xunlei(&clean_url, &clean_pwd).await,
            _ => self.check_http(&clean_url).await,
        };

        let result = PancheckLinkResult {
            url: clean_url,
            cloud_type: kind,
            valid,
            reason,
            rate_limited,
            from_cache: false,
            checked_at: Utc::now().timestamp(),
        };

        if !rate_limited {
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

    async fn check_quark(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_QUARK: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(id) = RE_QUARK
            .get_or_init(|| {
                Regex::new(r"(?:pan\.quark\.cn|pan\.qoark\.cn)/s/([a-zA-Z0-9_-]+)").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效夸克分享链接".into(), false);
        };
        let resp = self
            .http
            .post("https://drive-pc.quark.cn/1/clouddrive/share/sharepage/token?pr=ucpro&fr=pc")
            .header(REFERER, "https://pan.quark.cn/")
            .json(&json!({ "pwd_id": id, "passcode": pwd }))
            .send()
            .await;
        match resp {
            Ok(r) if r.status().as_u16() == 429 => (false, "频率限制 (429)".into(), true),
            Ok(r) => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let code = v.get("code").and_then(Value::as_i64).unwrap_or(-1);
                if code == 0 || v.get("status").and_then(Value::as_i64) == Some(200) {
                    (true, String::new(), false)
                } else if code == 41008 {
                    (true, "需要提取码".into(), false)
                } else {
                    let msg = v.get("message").and_then(Value::as_str).unwrap_or("链接已失效");
                    (false, msg.to_string(), false)
                }
            }
            Err(e) => (false, format!("检测失败: {e}"), false),
        }
    }

    async fn check_uc(&self, url: &str) -> (bool, String, bool) {
        static RE_UC: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(id) = RE_UC
            .get_or_init(|| Regex::new(r"drive\.uc\.cn/s/([a-zA-Z0-9_-]+)").unwrap())
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效 UC 分享链接".into(), false);
        };
        match self
            .http
            .get(format!("https://drive.uc.cn/s/{id}"))
            .header(USER_AGENT, "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/110.0 Mobile Safari/537.36")
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let body = r.text().await.unwrap_or_default();
                for kw in ["失效", "不存在", "违规", "删除", "已过期", "被取消"] {
                    if body.contains(kw) {
                        return (false, "链接已失效".into(), false);
                    }
                }
                if body.contains("文件") || body.contains("分享") {
                    (true, String::new(), false)
                } else {
                    (false, "无法判断有效性".into(), false)
                }
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_baidu(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_BAIDU: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(surl) = RE_BAIDU
            .get_or_init(|| {
                Regex::new(r"pan\.baidu\.com/(?:s/|wap/init\?surl=)([a-zA-Z0-9_-]+)").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效百度分享链接".into(), false);
        };
        let short = surl.strip_prefix('1').unwrap_or(&surl);
        let eff_pwd = if !pwd.is_empty() {
            pwd.to_string()
        } else {
            url::Url::parse(url)
                .ok()
                .and_then(|u| u.query_pairs().find(|(k, _)| k == "pwd").map(|(_, v)| v.into_owned()))
                .unwrap_or_default()
        };
        let mut bdclnd = String::new();
        if !eff_pwd.is_empty() {
            if let Ok(r) = self
                .http
                .post(format!("https://pan.baidu.com/share/verify?surl={short}&pwd={eff_pwd}"))
                .header(REFERER, url)
                .form(&[("pwd", eff_pwd.as_str())])
                .send()
                .await
            {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                if v.get("errno").and_then(Value::as_i64) != Some(0) {
                    return (
                        false,
                        format!("提取码或链接失效 (errno={})", v.get("errno").and_then(Value::as_i64).unwrap_or(-1)),
                        false,
                    );
                }
                bdclnd = v.get("randsk").and_then(Value::as_str).unwrap_or("").to_string();
            }
        }
        let mut req = self
            .http
            .get(format!("https://pan.baidu.com/share/list?web=5&app_id=250528&page=1&num=5&shorturl={short}&root=1"))
            .header(REFERER, "https://pan.baidu.com/");
        if !bdclnd.is_empty() {
            req = req.header(COOKIE, format!("BDCLND={bdclnd}"));
        }
        match req.send().await {
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let errno = v.get("errno").and_then(Value::as_i64).unwrap_or(-1);
                if errno == 0 {
                    (true, String::new(), false)
                } else if errno == -9 || errno == 105 || errno == 117 || errno == 145 {
                    (false, format!("链接已失效 (errno={errno})"), false)
                } else if errno == -12 || errno == 115 {
                    (true, "需要提取码".into(), false)
                } else {
                    (false, format!("errno={errno}"), false)
                }
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_aliyun(&self, url: &str) -> (bool, String, bool) {
        let Some(share_id) = url::Url::parse(url).ok().and_then(|u| {
            u.path_segments()
                .and_then(|mut s| s.rfind(|p| !p.is_empty()).map(ToString::to_string))
        }) else {
            return (false, "无法提取阿里云盘 share_id".into(), false);
        };
        let api = format!(
            "https://api.aliyundrive.com/adrive/v3/share_link/get_share_by_anonymous?share_id={share_id}"
        );
        match self
            .http
            .post(api)
            .header(ORIGIN, "https://www.alipan.com")
            .header(REFERER, "https://www.alipan.com/")
            .header("X-Canary", "client=web,app=share,version=v2.3.1")
            .json(&json!({ "share_id": share_id }))
            .send()
            .await
        {
            Ok(r) if r.status().as_u16() == 429 => (false, "API 频率限制 (429)".into(), true),
            Ok(r) if r.status().is_success() => (true, String::new(), false),
            Ok(r) => (false, format!("链接已失效 (HTTP {})", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_tianyi(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_TIANYI: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(code) = RE_TIANYI
            .get_or_init(|| {
                Regex::new(r"(?i)cloud\.189\.cn/(?:web/share\?code=|t/|share\.html#/t/)([a-zA-Z0-9]+)")
                    .unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效天翼链接".into(), false);
        };
        if !pwd.is_empty() {
            let _ = self
                .http
                .get("https://cloud.189.cn/api/open/share/checkAccessCode.action")
                .query(&[("shareCode", code.as_str()), ("accessCode", pwd)])
                .send()
                .await;
        }
        match self
            .http
            .get("https://cloud.189.cn/api/open/share/getShareInfoByCodeV2.action")
            .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
            .header("Sign-Type", "1")
            .query(&[("shareCode", code.as_str())])
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let sid = v.get("shareId").and_then(Value::as_i64).unwrap_or(0);
                if sid > 0 {
                    (true, String::new(), false)
                } else {
                    (
                        false,
                        v.get("res_message")
                            .and_then(Value::as_str)
                            .unwrap_or("分享已失效")
                            .to_string(),
                        false,
                    )
                }
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_cmcc(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_CMCC: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(link_id) = RE_CMCC
            .get_or_init(|| {
                Regex::new(r"(?:yun|caiyun)\.139\.com/(?:shareweb/#/w/i/|sharewap/#/m/i\?|[mw]/i(?:/|\?))([^&/\s#]+)")
                    .unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效移动云盘链接".into(), false);
        };
        let payload = json!({
            "getOutLinkInfoReq": {
                "account": "", "linkID": link_id, "passwd": pwd,
                "caSrt": 1, "coSrt": 1, "srtDr": 0, "bNum": 1, "pCaID": "root", "eNum": 20
            },
            "commonAccountInfo": { "account": "", "accountType": 1 }
        });
        let Ok(enc) = cmcc_aes_encrypt(&payload.to_string()) else {
            return (false, "加密请求失败".into(), false);
        };
        match self
            .http
            .post("https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/getOutLinkInfoV6")
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header("hcy-cool-flag", "1")
            .body(enc)
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let raw = r.text().await.unwrap_or_default();
                let t = raw.trim().trim_matches('"');
                if let Ok(plain) = crate::netdisk::cmcc_aes_decrypt(t) {
                    if let Ok(v) = serde_json::from_str::<Value>(&plain) {
                        let code = v.get("result").and_then(|x| x.get("resultCode")).and_then(Value::as_str).unwrap_or("");
                        if code == "0" || v.get("data").is_some_and(|d| d.get("coLst").is_some() || d.get("caLst").is_some()) {
                            return (true, String::new(), false);
                        }
                        let desc = v.pointer("/result/resultDesc").and_then(Value::as_str).unwrap_or("分享已失效");
                        return (false, desc.to_string(), false);
                    }
                }
                (false, "响应解析失败".into(), false)
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_pan115(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_115: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(caps) = RE_115
            .get_or_init(|| {
                Regex::new(r"(?i)(?:115|anxia|115cdn)\.com/s/([a-zA-Z0-9]+)(?:\?password=([^&#\s]+))?")
                    .unwrap()
            })
            .captures(url)
        else {
            return (false, "无效 115 链接".into(), false);
        };
        let code = &caps[1];
        let recv = if !pwd.is_empty() {
            pwd
        } else {
            caps.get(2).map(|m| m.as_str()).unwrap_or("")
        };
        match self
            .http
            .get("https://webapi.115.com/share/snap")
            .query(&[("share_code", code), ("receive_code", recv), ("offset", "0"), ("limit", "5")])
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let state = v.get("state").and_then(Value::as_bool).unwrap_or(false);
                let share_state = v.pointer("/data/share_state").and_then(Value::as_i64).unwrap_or(0);
                if state && share_state != 7 {
                    (true, String::new(), false)
                } else {
                    let err = v.get("error").and_then(Value::as_str).unwrap_or("链接已失效");
                    if err.contains("访问码") {
                        (true, "需要访问码".into(), false)
                    } else {
                        (false, err.to_string(), false)
                    }
                }
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_pan123(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_123: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(key) = RE_123
            .get_or_init(|| {
                Regex::new(r"(?i)123(?:684|865|912|pan)\.(?:com|cn)/s/([a-zA-Z0-9_-]+)").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效 123 云盘链接".into(), false);
        };
        match self
            .http
            .get("https://www.123684.com/b/api/share/get")
            .query(&[
                ("limit", "10"),
                ("next", "0"),
                ("shareKey", key.as_str()),
                ("SharePwd", pwd),
                ("ParentFileId", "0"),
                ("Page", "1"),
            ])
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let code = v.get("code").and_then(Value::as_i64).unwrap_or(-1);
                if code == 0 {
                    (true, String::new(), false)
                } else {
                    let msg = v.get("message").and_then(Value::as_str).unwrap_or("链接已失效");
                    if msg.contains("提取码") {
                        (true, "需要提取码".into(), false)
                    } else {
                        (false, msg.to_string(), false)
                    }
                }
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_xunlei(&self, url: &str, pwd: &str) -> (bool, String, bool) {
        static RE_XL: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
        let Some(share_id) = RE_XL
            .get_or_init(|| Regex::new(r"pan\.xunlei\.com/s/([a-zA-Z0-9_-]+)").unwrap())
            .captures(url)
            .map(|c| c[1].to_string())
        else {
            return (false, "无效迅雷分享链接".into(), false);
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
                .and_then(|v| v.get("captcha_token").and_then(Value::as_str).map(ToString::to_string))
                .unwrap_or_default(),
            Err(_) => String::new(),
        };

        let mut req = self
            .http
            .get("https://api-pan.xunlei.com/drive/v1/share")
            .header(USER_AGENT, XUNLEI_UA)
            .header("X-Client-Id", XUNLEI_CLIENT_ID)
            .header("X-Device-Id", XUNLEI_DEVICE_ID)
            .query(&[("share_id", share_id.as_str()), ("pass_code", pwd), ("limit", "5")]);
        if !captcha_tok.is_empty() {
            req = req.header("X-Captcha-Token", captcha_tok);
        }
        match req.send().await {
            Ok(r) if r.status().as_u16() == 429 => (false, "迅雷频率限制 (429)".into(), true),
            Ok(r) if r.status().is_success() => {
                let v: Value = r.json().await.unwrap_or(Value::Null);
                let st = v.get("share_status").and_then(Value::as_str).unwrap_or("");
                if st == "OK" || v.get("files").is_some() {
                    (true, String::new(), false)
                } else if st == "PASS_CODE_EMPTY" {
                    (true, "需要提取码".into(), false)
                } else {
                    (false, format!("状态: {}", if st.is_empty() { "已失效" } else { st }), false)
                }
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
        }
    }

    async fn check_http(&self, url: &str) -> (bool, String, bool) {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return (false, "非 HTTP(S) 链接".into(), false);
        }
        match self.http.head(url).send().await {
            Ok(r) if r.status().is_success() || r.status().is_redirection() => {
                (true, String::new(), false)
            }
            Ok(r) if r.status().as_u16() == 405 => match self
                .http
                .get(url)
                .header(reqwest::header::RANGE, "bytes=0-1")
                .send()
                .await
            {
                Ok(g) if g.status().is_success() || g.status().as_u16() == 206 => {
                    (true, String::new(), false)
                }
                Ok(g) => (false, format!("HTTP {}", g.status().as_u16()), false),
                Err(e) => (false, e.to_string(), false),
            },
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16()), false),
            Err(e) => (false, e.to_string(), false),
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
    if lower.contains("123pan.") || lower.contains("123684.") || lower.contains("123865.") || lower.contains("123912.") {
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
}
