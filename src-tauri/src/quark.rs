use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::filename::{
    is_subtitle_file, is_video_file, match_subtitle_to_video, parse_video_filename,
    sanitize_filename as sanitize_safe_filename, VideoMatchCandidate,
};
use crate::media_util::{decode_base58_json, encode_base58_json};
use crate::models::{
    QuarkLinkCheckResult, QuarkPlayUrlItem, QuarkSessionInfo, QuarkSettings, QuarkShareFile,
    QuarkSubtitleFile, QuarkTransferResult, SavedQuarkFileRecord,
};
use chrono::Utc;
use parking_lot::RwLock;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use reqwest::{Client, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use tracing::{info, warn};
use url::Url;

pub const QUARK_SHARE_API_BASE: &str = "https://drive-h.quark.cn/1/clouddrive";
pub const QUARK_DRIVE_API_BASE: &str = "https://drive-pc.quark.cn/1/clouddrive";
pub const QUARK_QUERY: &str = "pr=ucpro&fr=pc";
pub const QUARK_PC_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch";
pub const QUARK_REFERER: &str = "https://pan.quark.cn/";

const SESSION_TTL: Duration = Duration::from_secs(30 * 60);
const PLAY_URL_TTL: Duration = Duration::from_secs(5 * 60);
const RENEWABLE_COOKIE_NAMES: &[&str] = &["__puus", "__pus"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedShareLink {
    pub normalized_url: String,
    pub pwd_id: String,
    pub passcode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SessionIdPayload {
    #[serde(rename = "shareUrl")]
    share_url: String,
    #[serde(default)]
    passcode: String,
}

#[derive(Debug, Clone)]
pub struct CachedPlayUrls {
    pub urls: Vec<QuarkPlayUrlItem>,
    pub expires_at: Instant,
}

#[derive(Debug, Clone)]
pub struct QuarkSession {
    pub id: String,
    pub title: String,
    pub share_url: String,
    pub passcode: String,
    pub share_id: String,
    pub share_token: String,
    pub files: Vec<QuarkShareFile>,
    pub subtitles: Vec<QuarkSubtitleFile>,
    pub saved_file_ids: HashMap<String, String>,
    pub play_url_caches: HashMap<String, CachedPlayUrls>,
    pub play_folder_fid: Option<String>,
    pub play_folder_path: Option<String>,
    pub expires_at: Instant,
}

impl QuarkSession {
    pub fn to_info(&self) -> QuarkSessionInfo {
        QuarkSessionInfo {
            id: self.id.clone(),
            title: self.title.clone(),
            share_url: self.share_url.clone(),
            passcode: self.passcode.clone(),
            share_id: self.share_id.clone(),
            files: self.files.clone(),
            subtitles: self.subtitles.clone(),
        }
    }
}

#[derive(Debug, Clone)]
struct RawShareItem {
    fid: String,
    file_name: String,
    dir: bool,
    share_fid_token: Option<String>,
    pdir_fid: String,
    folder_path: String,
    size: u64,
}

pub struct QuarkService {
    http: Client,
    db: Arc<Database>,
    runtime_cookies: RwLock<HashMap<String, String>>,
    persist_lock: Mutex<()>,
    sessions: RwLock<HashMap<String, QuarkSession>>,
    save_locks: RwLock<HashMap<String, Arc<Mutex<()>>>>,
    refresh_locks: RwLock<HashMap<String, Arc<Mutex<()>>>>,
}

impl QuarkService {
    pub fn new(db: Arc<Database>) -> AppResult<Self> {
        let http = Client::builder()
            .pool_max_idle_per_host(16)
            .pool_idle_timeout(Duration::from_secs(90))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(45))
            .tcp_keepalive(Duration::from_secs(30))
            .build()?;

        Ok(Self {
            http,
            db,
            runtime_cookies: RwLock::new(HashMap::new()),
            persist_lock: Mutex::new(()),
            sessions: RwLock::new(HashMap::new()),
            save_locks: RwLock::new(HashMap::new()),
            refresh_locks: RwLock::new(HashMap::new()),
        })
    }

    pub fn get_effective_cookie(&self, raw_cookie: &str) -> AppResult<String> {
        let safe = assert_cookie_safe(raw_cookie)?;
        let overrides = self.runtime_cookies.read();
        let mut updated = safe;
        for (k, v) in overrides.iter() {
            if !v.is_empty() {
                updated = set_cookie_field(&updated, k, v);
            }
        }
        Ok(updated)
    }

    pub fn clear_runtime_cookie_cache(&self) {
        self.runtime_cookies.write().clear();
        self.save_locks
            .write()
            .retain(|_, v| Arc::strong_count(v) > 1);
        self.refresh_locks
            .write()
            .retain(|_, v| Arc::strong_count(v) > 1);
    }

    fn build_api_url(base: &str, path: &str, extra_query: &str) -> String {
        let norm_path = if path.starts_with('/') {
            path.to_string()
        } else {
            format!("/{path}")
        };
        if extra_query.is_empty() {
            format!("{base}{norm_path}?{QUARK_QUERY}")
        } else {
            format!("{base}{norm_path}?{QUARK_QUERY}&{extra_query}")
        }
    }

    fn api_headers(&self, cookie: &str) -> AppResult<HeaderMap> {
        let effective = self.get_effective_cookie(cookie)?;
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(REFERER, HeaderValue::from_static(QUARK_REFERER));
        headers.insert(USER_AGENT, HeaderValue::from_static(QUARK_PC_UA));
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&effective)
                .map_err(|_| AppError::msg("夸克 Cookie 含非法 HTTP Header 字符"))?,
        );
        Ok(headers)
    }

    async fn renew_cookies_from_response(&self, resp: &Response, request_cookie: &str) {
        let mut renewed: Vec<(String, String)> = Vec::new();
        for val in resp.headers().get_all(reqwest::header::SET_COOKIE) {
            if let Ok(s) = val.to_str() {
                for name in RENEWABLE_COOKIE_NAMES {
                    if let Some(extracted) = extract_cookie_value_from_set_cookie(s, name) {
                        renewed.push(((*name).to_string(), extracted));
                    }
                }
            }
        }
        if renewed.is_empty() {
            return;
        }

        {
            let mut rt = self.runtime_cookies.write();
            for (k, v) in &renewed {
                rt.insert(k.clone(), v.clone());
            }
        }

        let _guard = self.persist_lock.lock().await;
        match self.db.load_settings() {
            Ok(mut settings) => {
                let current = if settings.quark.cookie.is_empty() {
                    request_cookie.to_string()
                } else {
                    settings.quark.cookie.clone()
                };
                let mut updated = normalize_cookie(&current);
                for (k, v) in &renewed {
                    updated = set_cookie_field(&updated, k, v);
                }
                if updated != normalize_cookie(&current) && !settings.quark.cookie.is_empty() {
                    settings.quark.cookie = updated;
                    if let Err(e) = self.db.save_settings(&settings) {
                        warn!("[quark] persist renewed cookie failed: {e}");
                    } else {
                        let keys: Vec<&str> = renewed.iter().map(|(k, _)| k.as_str()).collect();
                        info!("[quark] renewed and persisted cookie fields: {}", keys.join(", "));
                    }
                }
            }
            Err(e) => warn!("[quark] load settings for cookie renew failed: {e}"),
        }
    }

    async fn get_json(&self, url: &str, cookie: &str, fallback_err: &str) -> AppResult<Value> {
        let headers = self.api_headers(cookie)?;
        let resp = self.http.get(url).headers(headers).send().await?;
        self.renew_cookies_from_response(&resp, cookie).await;
        let text = resp.text().await?;
        parse_and_check_ok(&text, fallback_err)
    }

    async fn post_json(
        &self,
        url: &str,
        cookie: &str,
        body: &Value,
        fallback_err: &str,
    ) -> AppResult<Value> {
        let headers = self.api_headers(cookie)?;
        let resp = self.http.post(url).headers(headers).json(body).send().await?;
        self.renew_cookies_from_response(&resp, cookie).await;
        let text = resp.text().await?;
        parse_and_check_ok(&text, fallback_err)
    }

    pub async fn validate_cookie(&self, cookie: &str) -> AppResult<String> {
        let safe = assert_cookie_safe(cookie)?;
        if safe.is_empty() {
            return Err(AppError::msg("请先填写夸克 Cookie"));
        }
        let items = self.fetch_drive_folder_items(&safe, "0", 1, 20).await?;
        Ok(format!("Cookie 有效，根目录可读取（{} 项）", items.len()))
    }

    async fn fetch_share_token(
        &self,
        cookie: &str,
        share: &ParsedShareLink,
    ) -> AppResult<(String, String)> {
        let url = Self::build_api_url(QUARK_SHARE_API_BASE, "/share/sharepage/token", "");
        let data = self
            .post_json(
                &url,
                cookie,
                &json!({
                    "pwd_id": share.pwd_id,
                    "passcode": share.passcode,
                }),
                "获取夸克分享 token 失败",
            )
            .await?;

        let stoken = data
            .pointer("/data/stoken")
            .or_else(|| data.pointer("/data/share_token"))
            .or_else(|| data.pointer("/data/token"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg("夸克分享 token 缺失，请检查链接或提取码"))?
            .to_string();

        let title = data
            .pointer("/data/title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        Ok((stoken, title))
    }

    /// Full paginated fetch of a share folder (fixes MoonTVPlus 200-item single-page cap).
    async fn fetch_share_folder_items_all(
        &self,
        cookie: &str,
        pwd_id: &str,
        stoken: &str,
        pdir_fid: &str,
        folder_path: &str,
    ) -> AppResult<Vec<RawShareItem>> {
        let mut all = Vec::new();
        let page_size = 200usize;

        for page in 1..=50 {
            let query = {
                let mut qs = url::form_urlencoded::Serializer::new(String::new());
                qs.append_pair("pwd_id", pwd_id)
                    .append_pair("stoken", stoken)
                    .append_pair("pdir_fid", pdir_fid)
                    .append_pair("_page", &page.to_string())
                    .append_pair("_size", &page_size.to_string())
                    .append_pair("_fetch_banner", "0")
                    .append_pair("_fetch_share", "0")
                    .append_pair("_fetch_total", "1")
                    .append_pair("_sort", "file_type:asc,file_name:asc");
                qs.finish()
            };

            let url = Self::build_api_url(
                QUARK_SHARE_API_BASE,
                "/share/sharepage/detail",
                &query,
            );
            let data = self.get_json(&url, cookie, "获取夸克分享详情失败").await?;
            let list = data
                .pointer("/data/list")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();

            let count = list.len();
            for item in list {
                let fid = value_str_id(&item, &["fid", "file_id"]);
                let file_name = item
                    .get("file_name")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let is_dir = item.get("dir").and_then(Value::as_bool).unwrap_or(false)
                    || item.get("is_dir").and_then(Value::as_bool).unwrap_or(false)
                    || item.get("file_type").and_then(Value::as_i64) == Some(0);
                let share_fid_token = item
                    .get("share_fid_token")
                    .or_else(|| item.get("fid_token"))
                    .or_else(|| item.get("share_token"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                let item_pdir = item
                    .get("pdir_fid")
                    .and_then(Value::as_str)
                    .unwrap_or(pdir_fid)
                    .to_string();
                let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);

                if !fid.is_empty() && !file_name.is_empty() {
                    all.push(RawShareItem {
                        fid,
                        file_name,
                        dir: is_dir,
                        share_fid_token,
                        pdir_fid: item_pdir,
                        folder_path: folder_path.to_string(),
                        size,
                    });
                }
            }

            if count < page_size {
                break;
            }
        }
        Ok(all)
    }

    async fn collect_share_items_recursive(
        &self,
        cookie: &str,
        pwd_id: &str,
        stoken: &str,
    ) -> AppResult<Vec<RawShareItem>> {
        let mut stack = vec![("0".to_string(), "/".to_string(), 0usize)];
        let mut visited = HashSet::new();
        let mut files = Vec::new();

        while let Some((dir_fid, dir_path, depth)) = stack.pop() {
            if depth > 8 || !visited.insert(dir_fid.clone()) {
                continue;
            }
            let items = self
                .fetch_share_folder_items_all(cookie, pwd_id, stoken, &dir_fid, &dir_path)
                .await?;
            let mut subdirs = Vec::new();
            for item in items {
                if item.dir {
                    let child_path = if dir_path == "/" {
                        format!("/{}", item.file_name)
                    } else {
                        format!("{}/{}", dir_path, item.file_name)
                    };
                    subdirs.push((item.fid, child_path, depth + 1));
                } else {
                    files.push(item);
                }
            }
            // Push reversed to maintain ascending order
            for sub in subdirs.into_iter().rev() {
                stack.push(sub);
            }
        }

        Ok(files)
    }

    pub async fn open_share_session(
        &self,
        cookie: &str,
        raw_input: &str,
        passcode: &str,
        custom_title: Option<&str>,
    ) -> AppResult<QuarkSessionInfo> {
        let safe_cookie = assert_cookie_safe(cookie)?;
        if safe_cookie.is_empty() {
            return Err(AppError::msg("夸克网盘 Cookie 未配置，请先前往设置页填写"));
        }
        let share = parse_share_url(raw_input, passcode)?;
        let (stoken, share_title) = self.fetch_share_token(&safe_cookie, &share).await?;
        let raw_items = self
            .collect_share_items_recursive(&safe_cookie, &share.pwd_id, &stoken)
            .await?;

        let mut videos: Vec<QuarkShareFile> = raw_items
            .iter()
            .filter(|i| is_video_file(&i.file_name))
            .map(|i| {
                let parsed = parse_video_filename(&i.file_name);
                QuarkShareFile {
                    fid: i.fid.clone(),
                    name: i.file_name.clone(),
                    display_title: parsed.display_title,
                    size: i.size,
                    share_fid_token: i.share_fid_token.clone(),
                    pdir_fid: i.pdir_fid.clone(),
                    folder_path: i.folder_path.clone(),
                    season: parsed.season,
                    episode: parsed.episode,
                    is_ova: parsed.is_ova,
                    quality_tags: parsed.quality_tags,
                }
            })
            .collect();

        if videos.is_empty() {
            return Err(AppError::msg("该夸克分享链接中没有可播放的视频文件"));
        }

        // Sort: regular episodes first, then season, then episode, then filename
        videos.sort_by(|a, b| {
            a.is_ova
                .cmp(&b.is_ova)
                .then_with(|| a.season.unwrap_or(1).cmp(&b.season.unwrap_or(1)))
                .then_with(|| {
                    a.episode
                        .unwrap_or(u32::MAX)
                        .cmp(&b.episode.unwrap_or(u32::MAX))
                })
                .then_with(|| a.name.cmp(&b.name))
        });

        let video_match_candidates: Vec<VideoMatchCandidate> = videos
            .iter()
            .map(|v| VideoMatchCandidate {
                fid: v.fid.clone(),
                name: v.name.clone(),
                pdir: v.pdir_fid.clone(),
                season: v.season,
                episode: v.episode,
            })
            .collect();

        let subtitles: Vec<QuarkSubtitleFile> = raw_items
            .iter()
            .filter(|i| is_subtitle_file(&i.file_name))
            .map(|i| {
                let matched =
                    match_subtitle_to_video(&i.file_name, &i.pdir_fid, &video_match_candidates)
                        .map(ToString::to_string);
                QuarkSubtitleFile {
                    fid: i.fid.clone(),
                    name: i.file_name.clone(),
                    size: i.size,
                    share_fid_token: i.share_fid_token.clone(),
                    pdir_fid: i.pdir_fid.clone(),
                    folder_path: i.folder_path.clone(),
                    matched_video_fid: matched,
                }
            })
            .collect();

        let id = build_session_id(&share.normalized_url, &share.passcode);
        let final_title = custom_title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                let t = share_title.trim();
                if t.is_empty() { None } else { Some(t.to_string()) }
            })
            .unwrap_or_else(|| format!("夸克分享 {}", share.pwd_id));

        let session = QuarkSession {
            id: id.clone(),
            title: final_title,
            share_url: share.normalized_url,
            passcode: share.passcode,
            share_id: share.pwd_id,
            share_token: stoken,
            files: videos,
            subtitles,
            saved_file_ids: HashMap::new(),
            play_url_caches: HashMap::new(),
            play_folder_fid: None,
            play_folder_path: None,
            expires_at: Instant::now() + SESSION_TTL,
        };
        let info = session.to_info();

        {
            let mut map = self.sessions.write();
            let now = Instant::now();
            map.retain(|_, v| v.expires_at > now);
            map.insert(id, session);
        }

        Ok(info)
    }

    pub fn get_cached_session(&self, id: &str) -> Option<QuarkSession> {
        let mut map = self.sessions.write();
        let now = Instant::now();
        if let Some(s) = map.get_mut(id) {
            if s.expires_at > now {
                s.expires_at = now + SESSION_TTL;
                return Some(s.clone());
            }
            map.remove(id);
        }
        None
    }

    pub async fn resolve_session(&self, id: &str, cookie: &str) -> AppResult<QuarkSession> {
        if let Some(s) = self.get_cached_session(id) {
            return Ok(s);
        }
        let (share_url, passcode) = parse_session_id(id)?;
        let _ = self
            .open_share_session(cookie, &share_url, &passcode, None)
            .await?;
        self.get_cached_session(id)
            .ok_or_else(|| AppError::msg("夸克会话恢复失败"))
    }

    async fn fetch_drive_folder_items(
        &self,
        cookie: &str,
        pdir_fid: &str,
        page: usize,
        size: usize,
    ) -> AppResult<Vec<Value>> {
        let query = {
            let mut qs = url::form_urlencoded::Serializer::new(String::new());
            qs.append_pair("pdir_fid", pdir_fid)
                .append_pair("_page", &page.to_string())
                .append_pair("_size", &size.to_string())
                .append_pair("_sort", "file_type:asc,file_name:asc");
            qs.finish()
        };

        let url = Self::build_api_url(QUARK_DRIVE_API_BASE, "/file/sort", &query);
        let data = self.get_json(&url, cookie, "获取夸克目录列表失败").await?;
        Ok(data
            .pointer("/data/list")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default())
    }

    async fn fetch_all_drive_folder_items(&self, cookie: &str, pdir_fid: &str) -> AppResult<Vec<Value>> {
        let mut all = Vec::new();
        let page_size = 200usize;
        for page in 1..100 {
            let items = self
                .fetch_drive_folder_items(cookie, pdir_fid, page, page_size)
                .await?;
            let len = items.len();
            all.extend(items);
            if len < page_size {
                break;
            }
        }
        Ok(all)
    }

    async fn create_drive_folder(
        &self,
        cookie: &str,
        parent_fid: &str,
        folder_name: &str,
    ) -> AppResult<String> {
        let url = Self::build_api_url(QUARK_DRIVE_API_BASE, "/file", "");
        let data = self
            .post_json(
                &url,
                cookie,
                &json!({
                    "pdir_fid": parent_fid,
                    "file_name": folder_name,
                    "dir_path": "",
                    "dir_init_lock": false,
                }),
                &format!("创建夸克目录失败: {folder_name}"),
            )
            .await?;

        let fid = data
            .pointer("/data/fid")
            .or_else(|| data.pointer("/data/file_id"))
            .or_else(|| data.pointer("/metadata/fid"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg(format!("创建目录成功但未返回 fid: {folder_name}")))?;

        Ok(fid.to_string())
    }

    pub async fn ensure_drive_path(&self, cookie: &str, input_path: &str) -> AppResult<(String, String)> {
        let normalized = normalize_drive_path(input_path);
        if normalized == "/" {
            return Ok(("0".to_string(), "/".to_string()));
        }
        let mut current_fid = "0".to_string();
        let mut current_path = String::new();

        for seg in normalized.split('/').filter(|s| !s.is_empty()) {
            let items = self.fetch_all_drive_folder_items(cookie, &current_fid).await?;
            let existed = items.iter().find(|it| {
                let is_dir = it.get("dir").and_then(Value::as_bool).unwrap_or(false)
                    || it.get("is_dir").and_then(Value::as_bool).unwrap_or(false);
                is_dir && get_item_name(it) == seg
            });
            current_path = format!("{current_path}/{seg}");
            if let Some(dir) = existed {
                current_fid = value_str_id(dir, &["fid", "file_id"]);
            } else {
                current_fid = self.create_drive_folder(cookie, &current_fid, seg).await?;
            }
        }
        Ok((current_fid, current_path))
    }

    async fn find_file_in_folder(
        &self,
        cookie: &str,
        parent_fid: &str,
        file_name: &str,
        size: u64,
    ) -> AppResult<Option<String>> {
        let target = file_name.trim();
        if target.is_empty() {
            return Ok(None);
        }
        let items = self.fetch_all_drive_folder_items(cookie, parent_fid).await?;
        for it in items {
            let is_dir = it.get("dir").and_then(Value::as_bool).unwrap_or(false)
                || it.get("is_dir").and_then(Value::as_bool).unwrap_or(false)
                || it.get("file_type").and_then(Value::as_i64) == Some(0);
            if is_dir {
                continue;
            }
            if get_item_name(&it) != target {
                continue;
            }
            let item_size = it.get("size").and_then(Value::as_u64).unwrap_or(0);
            if size > 0 && item_size > 0 && item_size != size {
                continue;
            }
            let fid = value_str_id(&it, &["fid", "file_id"]);
            if !fid.is_empty() {
                return Ok(Some(fid));
            }
        }
        Ok(None)
    }

    async fn ensure_play_folder_for_session(
        &self,
        session_id: &str,
        cookie: &str,
        save_path: &str,
    ) -> AppResult<(String, String)> {
        if let Some(s) = self.get_cached_session(session_id) {
            if let (Some(fid), Some(path)) = (s.play_folder_fid, s.play_folder_path) {
                return Ok((fid, path));
            }
        }
        let session = self.resolve_session(session_id, cookie).await?;
        let (root_fid, root_path) = self.ensure_drive_path(cookie, save_path).await?;
        let folder_name = build_temp_folder_name(&session.share_id, &session.title);
        let items = self.fetch_all_drive_folder_items(cookie, &root_fid).await?;
        let existed = items.iter().find(|it| {
            let is_dir = it.get("dir").and_then(Value::as_bool).unwrap_or(false)
                || it.get("is_dir").and_then(Value::as_bool).unwrap_or(false);
            is_dir && get_item_name(it) == folder_name
        });

        let folder_fid = if let Some(dir) = existed {
            value_str_id(dir, &["fid", "file_id"])
        } else {
            self.create_drive_folder(cookie, &root_fid, &folder_name)
                .await?
        };
        let folder_path = if root_path == "/" {
            format!("/{folder_name}")
        } else {
            format!("{root_path}/{folder_name}")
        };

        if let Some(s) = self.sessions.write().get_mut(session_id) {
            s.play_folder_fid = Some(folder_fid.clone());
            s.play_folder_path = Some(folder_path.clone());
        }
        Ok((folder_fid, folder_path))
    }

    fn get_save_lock(&self, key: &str) -> Arc<Mutex<()>> {
        let mut locks = self.save_locks.write();
        if locks.len() >= 64 {
            locks.retain(|_, v| Arc::strong_count(v) > 1);
        }
        locks
            .entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    fn get_refresh_lock(&self, key: &str) -> Arc<Mutex<()>> {
        let mut locks = self.refresh_locks.write();
        if locks.len() >= 64 {
            locks.retain(|_, v| Arc::strong_count(v) > 1);
        }
        locks
            .entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    async fn submit_save_task(
        &self,
        cookie: &str,
        pwd_id: &str,
        stoken: &str,
        to_pdir_fid: &str,
        fids: &[String],
        tokens: &[String],
    ) -> AppResult<Option<String>> {
        if fids.is_empty() {
            return Err(AppError::msg("没有可保存的文件"));
        }
        let url = Self::build_api_url(QUARK_SHARE_API_BASE, "/share/sharepage/save", "");
        let data = self
            .post_json(
                &url,
                cookie,
                &json!({
                    "pwd_id": pwd_id,
                    "stoken": stoken,
                    "pdir_fid": "0",
                    "to_pdir_fid": to_pdir_fid,
                    "scene": "link",
                    "filelist": fids,
                    "fid_list": fids,
                    "fid_token_list": tokens,
                    "share_fid_token_list": tokens,
                }),
                "提交夸克转存任务失败",
            )
            .await?;

        Ok(data
            .pointer("/data/task_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string))
    }

    async fn poll_save_task(
        &self,
        cookie: &str,
        task_id: &str,
        folder_fid: Option<&str>,
        file_name: Option<&str>,
        file_size: u64,
    ) -> AppResult<Option<String>> {
        for i in 0..25 {
            let query = {
                let mut qs = url::form_urlencoded::Serializer::new(String::new());
                qs.append_pair("task_id", task_id)
                    .append_pair("retry_index", &i.to_string());
                qs.finish()
            };
            let url = Self::build_api_url(QUARK_SHARE_API_BASE, "/task", &query);
            let data = self.get_json(&url, cookie, "查询夸克任务状态失败").await?;

            if let Some(arr) = data
                .pointer("/data/save_as/save_as_top_fids")
                .and_then(Value::as_array)
            {
                if let Some(first) = arr.first().and_then(Value::as_str) {
                    if !first.is_empty() {
                        return Ok(Some(first.to_string()));
                    }
                }
            }

            if let (Some(ffid), Some(fname)) = (folder_fid, file_name) {
                if let Some(found) = self
                    .find_file_in_folder(cookie, ffid, fname, file_size)
                    .await?
                {
                    return Ok(Some(found));
                }
            }

            let task = data.get("data").unwrap_or(&Value::Null);
            let status_i = task.get("status").and_then(Value::as_i64);
            let status_s = task.get("status").and_then(Value::as_str);
            if status_i == Some(-1)
                || status_s == Some("failed")
                || task.get("err_code").and_then(Value::as_i64).unwrap_or(0) != 0
            {
                let msg = task
                    .get("message")
                    .or_else(|| task.get("err_msg"))
                    .and_then(Value::as_str)
                    .unwrap_or("夸克转存任务执行失败");
                return Err(AppError::msg(msg));
            }
            if status_i == Some(2)
                || status_s == Some("finished")
                || status_s == Some("success")
                || task.get("finished_at").and_then(Value::as_i64).is_some()
            {
                return Ok(None);
            }

            tokio::time::sleep(Duration::from_millis(1000)).await;
        }
        Err(AppError::msg("夸克转存任务超时"))
    }

    /// Lazy-save a single file (video or subtitle) from a share session and track it in SQLite.
    async fn ensure_saved_single_item(
        &self,
        session_id: &str,
        settings: &QuarkSettings,
        item_fid: &str,
        item_name: &str,
        item_size: u64,
        share_fid_token: Option<&str>,
    ) -> AppResult<String> {
        let lock = self.get_save_lock(&format!("{session_id}:{item_fid}"));
        let _guard = lock.lock().await;

        let cookie = assert_cookie_safe(&settings.cookie)?;
        let session = self.resolve_session(session_id, &cookie).await?;

        if let Some(saved) = session.saved_file_ids.get(item_fid) {
            let _ = self.db.touch_saved_quark_file(saved);
            return Ok(saved.clone());
        }

        let (folder_fid, folder_path) = self
            .ensure_play_folder_for_session(session_id, &cookie, &settings.save_path)
            .await?;

        let saved_fid = if let Some(existed) = self
            .find_file_in_folder(&cookie, &folder_fid, item_name, item_size)
            .await?
        {
            existed
        } else {
            let task_id = self
                .submit_save_task(
                    &cookie,
                    &session.share_id,
                    &session.share_token,
                    &folder_fid,
                    &[item_fid.to_string()],
                    &[share_fid_token.unwrap_or("").to_string()],
                )
                .await?
                .ok_or_else(|| AppError::msg("夸克转存任务创建失败"))?;

            let polled = self
                .poll_save_task(
                    &cookie,
                    &task_id,
                    Some(&folder_fid),
                    Some(item_name),
                    item_size,
                )
                .await?;

            match polled {
                Some(fid) => fid,
                None => self
                    .find_file_in_folder(&cookie, &folder_fid, item_name, item_size)
                    .await?
                    .ok_or_else(|| AppError::msg("夸克转存完成但未找到目标文件"))?,
            }
        };

        if let Some(s) = self.sessions.write().get_mut(session_id) {
            s.saved_file_ids
                .insert(item_fid.to_string(), saved_fid.clone());
        }

        let now = Utc::now().timestamp();
        let _ = self.db.upsert_saved_quark_file(&SavedQuarkFileRecord {
            saved_fid: saved_fid.clone(),
            share_id: session.share_id,
            share_file_fid: item_fid.to_string(),
            folder_fid,
            folder_path,
            file_name: item_name.to_string(),
            file_size: item_size,
            created_at: now,
            last_played_at: now,
        });

        Ok(saved_fid)
    }

    pub async fn ensure_episode_saved(
        &self,
        session_id: &str,
        episode_index: usize,
        settings: &QuarkSettings,
    ) -> AppResult<(QuarkShareFile, String)> {
        let cookie = assert_cookie_safe(&settings.cookie)?;
        let session = self.resolve_session(session_id, &cookie).await?;
        let file = session
            .files
            .get(episode_index)
            .cloned()
            .ok_or_else(|| AppError::msg("指定的剧集不存在"))?;

        let saved_fid = self
            .ensure_saved_single_item(
                session_id,
                settings,
                &file.fid,
                &file.name,
                file.size,
                file.share_fid_token.as_deref(),
            )
            .await?;

        Ok((file, saved_fid))
    }

    pub async fn fetch_play_urls_direct(
        &self,
        cookie: &str,
        saved_file_id: &str,
        play_mode: &str,
    ) -> AppResult<Vec<QuarkPlayUrlItem>> {
        let safe_cookie = assert_cookie_safe(cookie)?;
        let mut urls: Vec<QuarkPlayUrlItem> = Vec::new();

        // 1. Original download URL (4K Remux / original quality)
        let dl_url = Self::build_api_url(QUARK_DRIVE_API_BASE, "/file/download", "");
        match self
            .post_json(
                &dl_url,
                &safe_cookie,
                &json!({ "fids": [saved_file_id] }),
                "获取夸克原画下载地址失败",
            )
            .await
        {
            Ok(data) => {
                if let Some(u) = data
                    .pointer("/data/0/download_url")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    urls.push(QuarkPlayUrlItem {
                        name: "原画".to_string(),
                        url: u.to_string(),
                        priority: 9999,
                    });
                }
            }
            Err(e) => warn!("[quark] get original download url failed: {e}"),
        }

        // 2. Cloud transcoded fMP4 URLs
        let play_api = Self::build_api_url(QUARK_DRIVE_API_BASE, "/file/v2/play", "");
        match self
            .post_json(
                &play_api,
                &safe_cookie,
                &json!({
                    "fid": saved_file_id,
                    "resolutions": "normal,low,high,super,2k,4k",
                    "supports": "fmp4",
                }),
                "获取夸克转码地址失败",
            )
            .await
        {
            Ok(data) => {
                if let Some(list) = data.pointer("/data/video_list").and_then(Value::as_array) {
                    for video in list {
                        let vi = video.get("video_info").unwrap_or(&Value::Null);
                        // Quark's upstream API historically misspells "resolution" as "resoultion"
                        let res = vi
                            .get("resoultion")
                            .or_else(|| vi.get("resolution"))
                            .and_then(Value::as_str);
                        let play_url = vi.get("url").and_then(Value::as_str);
                        let width = vi.get("width").and_then(Value::as_i64).unwrap_or(0) as i32;
                        if let (Some(r), Some(u)) = (res, play_url) {
                            if !u.is_empty() {
                                let label = match r {
                                    "FOUR_K" => "4K转码",
                                    "TWO_K" => "2K转码",
                                    "SUPER" => "超清",
                                    "HIGH" => "高清",
                                    "NORMAL" => "流畅",
                                    "LOW" => "低清",
                                    other => other,
                                };
                                urls.push(QuarkPlayUrlItem {
                                    name: label.to_string(),
                                    url: u.to_string(),
                                    priority: width,
                                });
                            }
                        }
                    }
                }
            }
            Err(e) => warn!("[quark] get transcoding play url failed: {e}"),
        }

        // Deduplicate by URL
        let mut seen = HashSet::new();
        urls.retain(|u| seen.insert(u.url.clone()));

        urls.sort_by(|a, b| {
            if play_mode == "transcode_first" {
                match (a.name == "原画", b.name == "原画") {
                    (true, false) => return std::cmp::Ordering::Greater,
                    (false, true) => return std::cmp::Ordering::Less,
                    _ => {}
                }
            }
            b.priority.cmp(&a.priority)
        });

        if urls.is_empty() {
            return Err(AppError::msg("未获取到可用的夸克播放地址（请检查 Cookie 是否有效）"));
        }
        Ok(urls)
    }

    pub async fn get_or_refresh_play_urls(
        &self,
        session_id: &str,
        saved_file_id: &str,
        cookie: &str,
        play_mode: &str,
        force_refresh_if_matches: Option<&str>,
    ) -> AppResult<Vec<QuarkPlayUrlItem>> {
        let cache_key = format!("{saved_file_id}:{play_mode}");
        let now = Instant::now();

        if force_refresh_if_matches.is_none() {
            if let Some(s) = self.sessions.read().get(session_id) {
                if let Some(cached) = s.play_url_caches.get(&cache_key) {
                    if cached.expires_at > now && !cached.urls.is_empty() {
                        return Ok(cached.urls.clone());
                    }
                }
            }
        }

        // Singleflight lock so concurrent 403 chunks only trigger one refresh
        let lock = self.get_refresh_lock(&cache_key);
        let _guard = lock.lock().await;

        let now = Instant::now();
        if let Some(s) = self.sessions.read().get(session_id) {
            if let Some(cached) = s.play_url_caches.get(&cache_key) {
                if cached.expires_at > now && !cached.urls.is_empty() {
                    let already_rotated = match force_refresh_if_matches {
                        Some(stale) => !cached.urls.iter().any(|u| u.url == stale),
                        None => true,
                    };
                    if already_rotated {
                        return Ok(cached.urls.clone());
                    }
                }
            }
        }

        let urls = self
            .fetch_play_urls_direct(cookie, saved_file_id, play_mode)
            .await?;

        if let Some(s) = self.sessions.write().get_mut(session_id) {
            s.play_url_caches.insert(
                cache_key,
                CachedPlayUrls {
                    urls: urls.clone(),
                    expires_at: Instant::now() + PLAY_URL_TTL,
                },
            );
        }

        Ok(urls)
    }

    /// Save and download an external subtitle from the share to local cache dir for mpv `sub-add`.
    pub async fn download_subtitle_to_cache(
        &self,
        session_id: &str,
        subtitle_fid: &str,
        settings: &QuarkSettings,
        cache_dir: &PathBuf,
    ) -> AppResult<PathBuf> {
        let cookie = assert_cookie_safe(&settings.cookie)?;
        let session = self.resolve_session(session_id, &cookie).await?;
        let sub = session
            .subtitles
            .iter()
            .find(|s| s.fid == subtitle_fid)
            .cloned()
            .ok_or_else(|| AppError::msg("未找到指定的字幕文件"))?;

        tokio::fs::create_dir_all(cache_dir).await?;
        let safe_name = sanitize_filename(&sub.name);
        let dest = cache_dir.join(format!("{}_{safe_name}", session.share_id));
        if dest.exists() {
            return Ok(dest);
        }

        let saved_fid = self
            .ensure_saved_single_item(
                session_id,
                settings,
                &sub.fid,
                &sub.name,
                sub.size,
                sub.share_fid_token.as_deref(),
            )
            .await?;

        let dl_api = Self::build_api_url(QUARK_DRIVE_API_BASE, "/file/download", "");
        let data = self
            .post_json(
                &dl_api,
                &cookie,
                &json!({ "fids": [saved_fid] }),
                "获取字幕下载地址失败",
            )
            .await?;
        let dl_url = data
            .pointer("/data/0/download_url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg("未获取到字幕下载地址"))?;

        let effective = self.get_effective_cookie(&cookie)?;
        let resp = self
            .http
            .get(dl_url)
            .header(COOKIE, effective)
            .header(REFERER, QUARK_REFERER)
            .header(USER_AGENT, QUARK_PC_UA)
            .send()
            .await?;

        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "下载外挂字幕失败 (HTTP {})",
                resp.status()
            )));
        }
        let bytes = resp.bytes().await?;
        tokio::fs::write(&dest, &bytes).await?;
        Ok(dest)
    }

    pub async fn transfer_share(
        &self,
        cookie: &str,
        raw_input: &str,
        passcode: &str,
        save_path: &str,
    ) -> AppResult<QuarkTransferResult> {
        let safe_cookie = assert_cookie_safe(cookie)?;
        if safe_cookie.is_empty() {
            return Err(AppError::msg("请先配置夸克 Cookie"));
        }
        let share = parse_share_url(raw_input, passcode)?;
        let (stoken, _) = self.fetch_share_token(&safe_cookie, &share).await?;
        let top_items = self
            .fetch_share_folder_items_all(&safe_cookie, &share.pwd_id, &stoken, "0", "/")
            .await?;
        let (target_fid, target_path) = self.ensure_drive_path(&safe_cookie, save_path).await?;
        let existed = self.fetch_all_drive_folder_items(&safe_cookie, &target_fid).await?;
        let existed_names: HashSet<String> = existed.iter().map(get_item_name).collect();

        let pending: Vec<RawShareItem> = top_items
            .into_iter()
            .filter(|i| !existed_names.contains(&i.file_name))
            .collect();

        if pending.is_empty() {
            return Ok(QuarkTransferResult {
                task_id: None,
                file_count: 0,
                target_path,
                skipped: true,
            });
        }

        let fids: Vec<String> = pending.iter().map(|i| i.fid.clone()).collect();
        let tokens: Vec<String> = pending
            .iter()
            .map(|i| i.share_fid_token.clone().unwrap_or_default())
            .collect();

        let task_id = self
            .submit_save_task(&safe_cookie, &share.pwd_id, &stoken, &target_fid, &fids, &tokens)
            .await?;

        if let Some(ref tid) = task_id {
            let _ = self.poll_save_task(&safe_cookie, tid, None, None, 0).await?;
        }

        Ok(QuarkTransferResult {
            task_id,
            file_count: pending.len(),
            target_path,
            skipped: false,
        })
    }

    /// Delete temporary saved files from the user's Quark drive.
    pub async fn delete_drive_files(&self, cookie: &str, fids: &[String]) -> AppResult<usize> {
        if fids.is_empty() {
            return Ok(0);
        }
        let safe_cookie = assert_cookie_safe(cookie)?;
        if safe_cookie.is_empty() {
            return Err(AppError::msg("请先配置夸克 Cookie"));
        }

        let url = Self::build_api_url(QUARK_DRIVE_API_BASE, "/file/delete", "");
        let data = self
            .post_json(
                &url,
                &safe_cookie,
                &json!({
                    "action_type": 2,
                    "filelist": fids,
                    "exclude_fids": [],
                }),
                "删除夸克临时文件失败",
            )
            .await?;

        if let Some(tid) = data
            .pointer("/data/task_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            let _ = self.poll_save_task(&safe_cookie, tid, None, None, 0).await;
        }

        // Remove deleted fids from SQLite & in-memory session map
        self.db.delete_saved_quark_files(fids)?;
        let fid_set: HashSet<&str> = fids.iter().map(String::as_str).collect();
        for session in self.sessions.write().values_mut() {
            session
                .saved_file_ids
                .retain(|_, v| !fid_set.contains(v.as_str()));
        }
        Ok(fids.len())
    }

    /// Enforce LRU cleanup threshold on tracked temporary saved files (excluding currently playing fid).
    pub async fn run_lru_cleanup(
        &self,
        settings: &QuarkSettings,
        exclude_fid: Option<&str>,
    ) -> AppResult<usize> {
        if !settings.auto_cleanup || settings.cookie.trim().is_empty() {
            return Ok(0);
        }
        let mut records = self.db.list_saved_quark_files()?;
        // Ordered newest first in DB; sort oldest first for eviction
        records.sort_by_key(|r| r.last_played_at);

        let max_bytes = (settings.max_temp_size_gb.max(1.0) * 1024.0 * 1024.0 * 1024.0) as u64;
        let max_files = settings.max_temp_files.max(1);
        let mut total_bytes: u64 = records.iter().map(|r| r.file_size).sum();
        let mut total_count = records.len();
        let mut to_delete = Vec::new();

        for rec in &records {
            if total_count <= max_files && total_bytes <= max_bytes {
                break;
            }
            if exclude_fid == Some(rec.saved_fid.as_str()) {
                continue;
            }
            to_delete.push(rec.saved_fid.clone());
            total_count = total_count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(rec.file_size);
        }

        if to_delete.is_empty() {
            return Ok(0);
        }
        info!("[quark] LRU auto cleanup deleting {} temp files", to_delete.len());
        self.delete_drive_files(&settings.cookie, &to_delete).await
    }

    /// Cookie-less share link validity check (same approach as MoonTVPlus pancheck).
    pub async fn check_share_link_valid(&self, raw_url: &str, passcode: &str) -> QuarkLinkCheckResult {
        let share = match parse_share_url(raw_url, passcode) {
            Ok(s) => s,
            Err(e) => {
                return QuarkLinkCheckResult {
                    url: raw_url.to_string(),
                    valid: false,
                    title: None,
                    reason: Some(e.to_string()),
                };
            }
        };

        let token_url = format!("{QUARK_SHARE_API_BASE}/share/sharepage/token?{QUARK_QUERY}");
        let token_res = self
            .http
            .post(&token_url)
            .header(CONTENT_TYPE, "application/json")
            .header(ORIGIN, "https://pan.quark.cn")
            .header(REFERER, QUARK_REFERER)
            .header(USER_AGENT, QUARK_PC_UA)
            .json(&json!({ "pwd_id": share.pwd_id, "passcode": share.passcode }))
            .timeout(Duration::from_secs(12))
            .send()
            .await;

        let token_json: Value = match token_res {
            Ok(r) => match r.json().await {
                Ok(v) => v,
                Err(e) => {
                    return QuarkLinkCheckResult {
                        url: raw_url.to_string(),
                        valid: false,
                        title: None,
                        reason: Some(format!("解析响应失败: {e}")),
                    };
                }
            },
            Err(e) => {
                return QuarkLinkCheckResult {
                    url: raw_url.to_string(),
                    valid: false,
                    title: None,
                    reason: Some(format!("请求失败: {e}")),
                };
            }
        };

        let code = token_json.get("code").and_then(Value::as_i64).unwrap_or(-1);
        let status = token_json.get("status").and_then(Value::as_i64).unwrap_or(-1);
        if code != 0 && code != 200 && status != 200 {
            let reason = token_json
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("链接已失效或需要提取码")
                .to_string();
            return QuarkLinkCheckResult {
                url: raw_url.to_string(),
                valid: false,
                title: None,
                reason: Some(reason),
            };
        }

        let stoken = token_json
            .pointer("/data/stoken")
            .and_then(Value::as_str)
            .unwrap_or("");
        let title = token_json
            .pointer("/data/title")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        if stoken.is_empty() {
            return QuarkLinkCheckResult {
                url: raw_url.to_string(),
                valid: false,
                title,
                reason: Some("未返回 stoken".to_string()),
            };
        }

        let detail_query = {
            let mut qs = url::form_urlencoded::Serializer::new(String::new());
            qs.append_pair("pwd_id", &share.pwd_id)
                .append_pair("stoken", stoken)
                .append_pair("ver", "2")
                .append_pair("pr", "ucpro");
            qs.finish()
        };
        let detail_url = format!(
            "{QUARK_DRIVE_API_BASE}/share/sharepage/detail?{detail_query}"
        );
        match self
            .http
            .get(&detail_url)
            .header(ORIGIN, "https://pan.quark.cn")
            .header(REFERER, QUARK_REFERER)
            .timeout(Duration::from_secs(12))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => {
                if let Ok(v) = r.json::<Value>().await {
                    let ok = v.get("code").and_then(Value::as_i64) == Some(0)
                        || v.get("status").and_then(Value::as_i64) == Some(200);
                    let empty = v
                        .pointer("/data/list")
                        .and_then(Value::as_array)
                        .map(|a| a.is_empty())
                        .unwrap_or(false);
                    if ok && !empty {
                        return QuarkLinkCheckResult {
                            url: raw_url.to_string(),
                            valid: true,
                            title,
                            reason: None,
                        };
                    }
                    return QuarkLinkCheckResult {
                        url: raw_url.to_string(),
                        valid: false,
                        title,
                        reason: Some(if empty {
                            "分享目录为空".to_string()
                        } else {
                            v.get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("已失效")
                                .to_string()
                        }),
                    };
                }
                QuarkLinkCheckResult {
                    url: raw_url.to_string(),
                    valid: true,
                    title,
                    reason: None,
                }
            }
            Ok(r) => QuarkLinkCheckResult {
                url: raw_url.to_string(),
                valid: false,
                title,
                reason: Some(format!("HTTP {}", r.status())),
            },
            Err(e) => QuarkLinkCheckResult {
                url: raw_url.to_string(),
                valid: false,
                title,
                reason: Some(e.to_string()),
            },
        }
    }
}

// ─── Pure Helper Functions ───────────────────────────────────────────────────

pub fn normalize_cookie(cookie: &str) -> String {
    cookie
        .replace('；', ";")
        .replace('：', ":")
        .replace('，', ",")
        .replace(['\r', '\n'], "")
        .trim()
        .to_string()
}

pub fn assert_cookie_safe(cookie: &str) -> AppResult<String> {
    let norm = normalize_cookie(cookie);
    if norm.chars().any(|c| (c as u32) > 255) {
        return Err(AppError::msg(
            "夸克 Cookie 含有非法字符，请确认没有中文标点、中文空格或多余说明文字",
        ));
    }
    Ok(norm)
}

pub fn set_cookie_field(cookie: &str, name: &str, value: &str) -> String {
    let normalized = normalize_cookie(cookie);
    let mut parts: Vec<String> = normalized
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();

    let prefix = format!("{name}=");
    let mut replaced = false;
    for part in &mut parts {
        if part.starts_with(&prefix) {
            *part = format!("{name}={value}");
            replaced = true;
        }
    }
    if !replaced {
        parts.push(format!("{name}={value}"));
    }
    parts.join("; ")
}

pub fn extract_cookie_value_from_set_cookie(header: &str, name: &str) -> Option<String> {
    let first = header.split(';').next()?.trim();
    let prefix = format!("{name}=");
    if let Some(rest) = first.strip_prefix(&prefix) {
        let val = rest.trim();
        if !val.is_empty() {
            return Some(val.to_string());
        }
    }
    None
}

/// Parses either a raw URL or a full copied Quark share text containing link + passcode.
pub fn parse_share_url(input: &str, passcode_override: &str) -> AppResult<ParsedShareLink> {
    static RE_URL: OnceLock<Regex> = OnceLock::new();
    static RE_PWD_TEXT: OnceLock<Regex> = OnceLock::new();
    static RE_PWD_ID: OnceLock<Regex> = OnceLock::new();

    let re_url = RE_URL
        .get_or_init(|| Regex::new(r"https?://(?:pan\.quark\.cn|pan\.qoark\.cn)[^\s\u4e00-\u9fff]+").unwrap());
    let re_pwd_text = RE_PWD_TEXT
        .get_or_init(|| Regex::new(r"(?:提取码|密码|pwd|passcode)\s*[:：=]?\s*([A-Za-z0-9]{4,8})").unwrap());
    let re_pwd_id = RE_PWD_ID.get_or_init(|| Regex::new(r"/s/([A-Za-z0-9_-]+)").unwrap());

    let trimmed = input.trim();
    let extracted_url = re_url
        .find(trimmed)
        .map(|m| m.as_str().trim_end_matches(&['/', ')', ']', '】', '）', ',', '，', '。'][..]))
        .unwrap_or(trimmed);

    let parsed = Url::parse(extracted_url).map_err(|_| AppError::msg("无法识别有效的夸克分享链接"))?;

    let pwd_id = re_pwd_id
        .captures(parsed.path())
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .or_else(|| {
            parsed
                .query_pairs()
                .find(|(k, _)| k == "pwd_id")
                .map(|(_, v)| v.to_string())
        })
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::msg("无法从链接中解析夸克分享 ID (pwd_id)"))?;

    let passcode = if !passcode_override.trim().is_empty() {
        passcode_override.trim().to_string()
    } else if let Some((_, v)) = parsed
        .query_pairs()
        .find(|(k, _)| k == "pwd" || k == "passcode")
    {
        v.trim().to_string()
    } else if let Some(cap) = re_pwd_text.captures(trimmed) {
        cap.get(1)
            .map(|m| m.as_str().to_string())
            .unwrap_or_default()
    } else {
        String::new()
    };

    let normalized_url = format!("https://pan.quark.cn/s/{pwd_id}");

    Ok(ParsedShareLink {
        normalized_url,
        pwd_id,
        passcode,
    })
}

pub fn build_session_id(share_url: &str, passcode: &str) -> String {
    let payload = SessionIdPayload {
        share_url: share_url.to_string(),
        passcode: passcode.to_string(),
    };
    encode_base58_json(&payload).unwrap_or_default()
}

pub fn parse_session_id(id: &str) -> AppResult<(String, String)> {
    let payload: SessionIdPayload =
        decode_base58_json(id).map_err(|_| AppError::msg("无效的夸克播放会话 ID"))?;
    if payload.share_url.trim().is_empty() {
        return Err(AppError::msg("会话 ID 缺少分享链接"));
    }
    Ok((payload.share_url, payload.passcode))
}

fn normalize_drive_path(path: &str) -> String {
    let t = path.trim().trim_matches('/');
    if t.is_empty() {
        "/".to_string()
    } else {
        format!("/{t}")
    }
}

fn sanitize_filename(name: &str) -> String {
    sanitize_safe_filename(name, "quark-temp")
}

fn build_temp_folder_name(pwd_id: &str, title: &str) -> String {
    let base = sanitize_filename(title);
    format!("{base}_{pwd_id}").chars().take(120).collect()
}

fn get_item_name(v: &Value) -> String {
    v.get("file_name")
        .or_else(|| v.get("name"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn value_str_id(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            if !s.is_empty() {
                return s.to_string();
            }
        }
        if let Some(n) = v.get(*k).and_then(Value::as_i64) {
            return n.to_string();
        }
    }
    String::new()
}

fn parse_and_check_ok(text: &str, fallback_err: &str) -> AppResult<Value> {
    let data: Value = serde_json::from_str(text).map_err(|_| {
        let preview: String = text.chars().take(180).collect();
        AppError::msg(format!("夸克接口返回异常: {preview}"))
    })?;

    let code = data.get("code").and_then(Value::as_i64);
    let status = data.get("status").and_then(Value::as_i64);
    if matches!(code, Some(0) | Some(200)) || status == Some(200) {
        return Ok(data);
    }

    let msg = data
        .get("message")
        .or_else(|| data.get("msg"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_err);
    Err(AppError::msg(msg))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_share_url_and_copied_text() {
        let s1 = parse_share_url("https://pan.quark.cn/s/abc123XYZ?pwd=a1b2", "").unwrap();
        assert_eq!(s1.pwd_id, "abc123XYZ");
        assert_eq!(s1.passcode, "a1b2");
        assert_eq!(s1.normalized_url, "https://pan.quark.cn/s/abc123XYZ");

        let copied = "我用夸克网盘分享了「沙丘2 4K」，点击链接即可保存。链接：https://pan.quark.cn/s/987654fedc 提取码：Q7mK";
        let s2 = parse_share_url(copied, "").unwrap();
        assert_eq!(s2.pwd_id, "987654fedc");
        assert_eq!(s2.passcode, "Q7mK");
    }

    #[test]
    fn session_id_roundtrip() {
        let id = build_session_id("https://pan.quark.cn/s/abc123", "9988");
        let (url, pwd) = parse_session_id(&id).unwrap();
        assert_eq!(url, "https://pan.quark.cn/s/abc123");
        assert_eq!(pwd, "9988");
    }

    #[test]
    fn renews_cookie_field_cleanly() {
        let updated = set_cookie_field("a=1; __puus=old; b=2", "__puus", "new_token");
        assert_eq!(updated, "a=1; __puus=new_token; b=2");

        let appended = set_cookie_field("a=1; b=2", "__pus", "xyz");
        assert_eq!(appended, "a=1; b=2; __pus=xyz");

        let extracted = extract_cookie_value_from_set_cookie(
            "__puus=abc123%3D%3D; Path=/; HttpOnly; Domain=.quark.cn",
            "__puus",
        );
        assert_eq!(extracted.as_deref(), Some("abc123%3D%3D"));
    }
}
