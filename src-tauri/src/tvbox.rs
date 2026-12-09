use crate::cms::is_category_allowed;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::filename::parse_video_filename;
use crate::models::{
    AppSettings, CmsCategoryNode, CmsPagedResult, CmsVideoItem, LiveSourceStub, MediaEpisodeItem,
    MediaPlayLine, TvBoxBridgeCompanion, TvBoxBridgeConfig, TvBoxBridgeConfigLoadResult,
    TvBoxBridgeCredentialStatus, TvBoxBridgeDepotEntry, TvBoxBridgeDepotInfo,
    TvBoxBridgeLoadedSite, TvBoxBridgePlayResult, TvBoxBridgeProbeItem, TvBoxBridgeProbeResult,
    TvBoxBridgeSiteConfig, TvBoxBridgeSiteInfo, TvBoxBridgeStatus, UnifiedPlaySession,
};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use futures_util::stream::{self, StreamExt};
use parking_lot::{Mutex, RwLock};
use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use url::Url;

pub const TVBOX_SOURCE_PREFIX: &str = "tvbox:";
pub const TVBOX_LIVE_SOURCE_PREFIX: &str = "tvbox-live:";
pub const TVBOX_HOME_CATEGORY_ID: &str = "__tvbox_home__";
pub const TVBOX_PROBE_BATCH_LIMIT: usize = 100;

#[derive(Debug, Clone)]
pub struct TvBoxEndpoint {
    pub base_url: String,
    pub token: String,
}

pub fn build_tvbox_source_value(site_key: &str) -> String {
    format!("{TVBOX_SOURCE_PREFIX}{}", site_key.trim())
}

pub fn is_tvbox_source(source: &str) -> bool {
    source.starts_with(TVBOX_SOURCE_PREFIX)
}

pub fn parse_tvbox_source_value(source: &str) -> Option<&str> {
    source
        .strip_prefix(TVBOX_SOURCE_PREFIX)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub fn encode_base64url(input: &str) -> String {
    URL_SAFE_NO_PAD.encode(input.as_bytes())
}

pub fn decode_base64url(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(trimmed.as_bytes()).ok()?;
    String::from_utf8(bytes).ok()
}

pub fn get_active_config_url(bridge: &TvBoxBridgeConfig) -> Option<String> {
    if !bridge.enabled {
        return None;
    }
    let config_url = bridge.config_url.trim();
    if config_url.is_empty() {
        return None;
    }
    let selected = bridge.selected_depot_url.trim();
    if bridge.depot.is_some() && selected.is_empty() {
        return None;
    }
    Some(if !selected.is_empty() {
        selected.to_string()
    } else {
        config_url.to_string()
    })
}

pub fn resolve_endpoint(
    bridge: &TvBoxBridgeConfig,
    require_subscription: bool,
) -> Option<TvBoxEndpoint> {
    if !bridge.enabled {
        return None;
    }
    if require_subscription && get_active_config_url(bridge).is_none() {
        return None;
    }
    let base_url = bridge.base_url.trim().trim_end_matches('/').to_string();
    if !base_url.starts_with("http://") && !base_url.starts_with("https://") {
        return None;
    }
    Some(TvBoxEndpoint {
        base_url,
        token: bridge.token.trim().to_string(),
    })
}

/// Detect whether a TVBox site `api` references a local file unreadable by a remote bridge.
/// Mirrors `isTVBoxBridgeLocalSite` in MoonTVPlus (does NOT treat `csp_xxx` spider names as local!).
pub fn is_local_site_api(api: &str) -> bool {
    let trimmed = api.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return false;
    }
    if lower.starts_with("file:")
        || trimmed.starts_with('/')
        || trimmed.starts_with("./")
        || trimmed.starts_with("../")
    {
        return true;
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    matches!(
        lower.rsplit_once('.').map(|(_, ext)| ext),
        Some("json" | "js" | "jar" | "py" | "txt")
    )
}

pub fn is_searchable_site(site: &TvBoxBridgeSiteConfig) -> bool {
    if site.key.trim().is_empty() || site.unsupported {
        return false;
    }
    site.searchable.map(|v| v != 0).unwrap_or(true)
}

pub fn parse_episode_count_from_remarks(remarks: &str) -> usize {
    static EP_CNT_RE: OnceLock<Regex> = OnceLock::new();
    let re = EP_CNT_RE.get_or_init(|| Regex::new(r"(\d{1,4})\s*(?:集|话|期)").unwrap());
    let mut max_cnt = 0usize;
    for cap in re.captures_iter(remarks) {
        if let Some(n) = cap.get(1).and_then(|m| m.as_str().parse::<usize>().ok()) {
            if n < 10_000 && n > max_cnt {
                max_cnt = n;
            }
        }
    }
    max_cnt
}

/// Build local Axum proxy URL for TVBox images so the bridge `Token` never leaks to frontend URLs.
pub fn build_local_tvbox_image_url(
    proxy_port: u16,
    image_url: &str,
    referer: Option<&str>,
    auth_token: &str,
) -> String {
    let trimmed = image_url.trim();
    if trimmed.is_empty() || proxy_port == 0 {
        return trimmed.to_string();
    }
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    ser.append_pair("u", &encode_base64url(trimmed));
    if let Some(r) = referer.map(str::trim).filter(|s| !s.is_empty()) {
        ser.append_pair("r", r);
    }
    if !auth_token.is_empty() {
        ser.append_pair("auth", auth_token);
    }
    format!("http://127.0.0.1:{proxy_port}/proxy/tvbox/image?{}", ser.finish())
}

/// Build local Axum stream relay URL for TVBox playback.
pub fn build_local_tvbox_stream_url(
    proxy_port: u16,
    media_url: &str,
    headers: &HashMap<String, String>,
    auth_token: &str,
) -> String {
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    ser.append_pair("u", &encode_base64url(media_url));
    if !headers.is_empty() {
        if let Ok(h_json) = serde_json::to_string(headers) {
            ser.append_pair("h", &encode_base64url(&h_json));
        }
    }
    if !auth_token.is_empty() {
        ser.append_pair("auth", auth_token);
    }
    format!("http://127.0.0.1:{proxy_port}/proxy/tvbox/stream?{}", ser.finish())
}

/// Merge newly discovered bridge sites with locally saved toggle/weight/order,
/// auto-blocking local file sites into `blocked_local_sites`.
pub fn build_site_catalog(
    discovered: &[TvBoxBridgeSiteInfo],
    local: &TvBoxBridgeConfig,
) -> (Vec<TvBoxBridgeSiteConfig>, Vec<String>, Vec<TvBoxBridgeSiteInfo>) {
    let prev_map: HashMap<&str, &TvBoxBridgeSiteConfig> =
        local.sites.iter().map(|s| (s.key.as_str(), s)).collect();
    let current_keys: HashSet<&str> = discovered.iter().map(|s| s.key.as_str()).collect();
    let mut blocked: HashSet<String> = local
        .blocked_local_sites
        .iter()
        .filter(|k| current_keys.contains(k.as_str()))
        .cloned()
        .collect();

    let mut site_configs = Vec::with_capacity(discovered.len());
    let mut enriched = Vec::with_capacity(discovered.len());

    for raw in discovered {
        let is_local = is_local_site_api(&raw.api);
        if is_local {
            blocked.insert(raw.key.clone());
        }
        let is_blocked = blocked.contains(&raw.key);
        let old = prev_map.get(raw.key.as_str()).copied();
        let enabled = if is_local || is_blocked {
            false
        } else {
            old.map(|o| o.enabled).unwrap_or(true)
        };
        let weight = old.map(|o| o.weight.clamp(0, 100)).unwrap_or(0);
        let name = if raw.name.trim().is_empty() {
            raw.key.clone()
        } else {
            raw.name.trim().to_string()
        };

        site_configs.push(TvBoxBridgeSiteConfig {
            key: raw.key.clone(),
            name: name.clone(),
            enabled,
            weight,
            api: Some(raw.api.clone()),
            unsupported: raw.unsupported.unwrap_or(false),
            searchable: raw.searchable,
            engine: raw.engine.clone(),
            site_type: Some(raw.site_type),
        });

        let mut info = raw.clone();
        info.name = name;
        info.is_local = is_local;
        info.blocked = is_blocked;
        info.enabled = enabled;
        info.weight = weight;
        enriched.push(info);
    }

    let order: HashMap<&str, usize> = local
        .sites
        .iter()
        .enumerate()
        .map(|(i, s)| (s.key.as_str(), i))
        .collect();
    site_configs.sort_by_key(|s| order.get(s.key.as_str()).copied().unwrap_or(usize::MAX));
    enriched.sort_by_key(|s| order.get(s.key.as_str()).copied().unwrap_or(usize::MAX));

    let mut blocked_list: Vec<String> = blocked.into_iter().collect();
    blocked_list.sort();

    (site_configs, blocked_list, enriched)
}

/// Remove ALL synced TVBox bridge video sources, order/special/pin references, and live sources.
/// Invoked automatically whenever TVBox bridge is disabled or `config_url` is cleared (T1.8).
pub fn clear_tvbox_associations(db: &Database, settings: &mut AppSettings) -> AppResult<usize> {
    let bridge = &mut settings.sources.tvbox_bridge;
    if bridge.config_url.trim().is_empty() {
        bridge.selected_depot_url.clear();
        bridge.depot = None;
    }
    bridge.sites.clear();
    bridge.blocked_local_sites.clear();

    settings
        .sources
        .video_source_order
        .retain(|k| !is_tvbox_source(k));
    settings
        .sources
        .pinned_sources
        .retain(|k| !is_tvbox_source(k));

    clear_tvbox_live_sources(db)
}

pub fn clear_tvbox_live_sources(db: &Database) -> AppResult<usize> {
    let existing = db.list_live_source_stubs()?;
    let before = existing.len();
    let remaining: Vec<LiveSourceStub> = existing
        .into_iter()
        .filter(|l| l.tvbox_config_url.is_none() && !l.key.starts_with(TVBOX_LIVE_SOURCE_PREFIX))
        .collect();
    let removed = before.saturating_sub(remaining.len());
    if removed > 0 {
        db.save_live_source_stubs(&remaining)?;
    }
    Ok(removed)
}

pub fn count_synced_tvbox_lives(db: &Database) -> usize {
    db.list_live_source_stubs()
        .map(|list| {
            list.into_iter()
                .filter(|l| l.tvbox_config_url.is_some() || l.key.starts_with(TVBOX_LIVE_SOURCE_PREFIX))
                .count()
        })
        .unwrap_or(0)
}

fn sha256_prefix20(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(20);
    for b in digest.iter().take(10) {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn is_local_live_proxy_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("proxy://")
}

fn strip_html_error_detail(status_code: u16, content_type: &str, body: &str) -> String {
    let is_html = content_type.to_ascii_lowercase().contains("text/html")
        || body.trim_start().to_ascii_lowercase().starts_with("<!doctype html")
        || body.trim_start().to_ascii_lowercase().starts_with("<html");

    let mut detail = if is_html {
        static TITLE_RE: OnceLock<Regex> = OnceLock::new();
        TITLE_RE
            .get_or_init(|| Regex::new(r"(?is)<title[^>]*>([\s\S]*?)</title>").unwrap())
            .captures(body)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
            .unwrap_or_default()
    } else if let Ok(v) = serde_json::from_str::<Value>(body) {
        v.get("error")
            .or_else(|| v.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    } else {
        body.trim().to_string()
    };

    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    static WS_RE: OnceLock<Regex> = OnceLock::new();
    detail = TAG_RE
        .get_or_init(|| Regex::new(r"<[^>]*>").unwrap())
        .replace_all(&detail, " ")
        .into_owned();
    detail = WS_RE
        .get_or_init(|| Regex::new(r"\s+").unwrap())
        .replace_all(detail.trim(), " ")
        .into_owned();

    let fallback = match status_code {
        401 => "桥接鉴权失败（请检查 Token）",
        403 => "桥接访问被拒绝",
        404 => "桥接接口不存在",
        500 => "桥接服务内部错误",
        502 => "上游服务响应异常",
        503 => "桥接服务暂不可用",
        504 => "桥接服务响应超时",
        530 => "桥接源站连接失败",
        _ => "桥接请求失败",
    };

    let snippet: String = detail.chars().take(200).collect();
    if snippet.is_empty() {
        format!("HTTP {status_code}：{fallback}")
    } else {
        format!("HTTP {status_code}：{snippet}")
    }
}

fn vstr(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn parse_site_info(v: &Value) -> Option<TvBoxBridgeSiteInfo> {
    let key = vstr(v.get("key"));
    if key.is_empty() {
        return None;
    }
    let name = {
        let n = vstr(v.get("name"));
        if n.is_empty() { key.clone() } else { n }
    };
    let api = vstr(v.get("api"));
    let is_local = is_local_site_api(&api);
    Some(TvBoxBridgeSiteInfo {
        key,
        name,
        site_type: v.get("type").and_then(Value::as_i64).unwrap_or(0) as i32,
        api,
        uses_companion: v.get("usesCompanion").and_then(Value::as_bool),
        engine: v.get("engine").and_then(Value::as_str).map(ToString::to_string),
        unsupported: v.get("unsupported").and_then(Value::as_bool),
        searchable: v.get("searchable").and_then(Value::as_i64).map(|n| n as i32),
        login_site_key: v
            .get("loginSiteKey")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        loaded: v.get("loaded").and_then(Value::as_bool),
        is_local,
        blocked: is_local,
        enabled: !is_local,
        weight: 0,
    })
}

fn normalize_bridge_vod_items(
    site_key: &str,
    site_name: &str,
    site_api: Option<&str>,
    list: &[Value],
    proxy_port: u16,
    proxy_auth: &str,
    disable_yellow_filter: bool,
) -> Vec<CmsVideoItem> {
    let referer = site_api
        .and_then(|a| Url::parse(a).ok())
        .map(|u| format!("{}://{}/", u.scheme(), u.host_str().unwrap_or("")));
    let full_source = build_tvbox_source_value(site_key);

    let mut out = Vec::new();
    for item in list {
        let id = vstr(item.get("id").or_else(|| item.get("vod_id")));
        let title = vstr(item.get("name").or_else(|| item.get("vod_name")));
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let type_name = vstr(item.get("typeName").or_else(|| item.get("type_name")));
        if !is_category_allowed(&type_name, disable_yellow_filter) {
            continue;
        }
        let raw_pic = vstr(item.get("pic").or_else(|| item.get("vod_pic")));
        let poster = if raw_pic.is_empty() {
            String::new()
        } else {
            build_local_tvbox_image_url(proxy_port, &raw_pic, referer.as_deref(), proxy_auth)
        };
        let remarks = vstr(item.get("remarks").or_else(|| item.get("vod_remarks")));
        let ep_count = parse_episode_count_from_remarks(&remarks);
        let rating = item
            .get("score")
            .and_then(|v| match v {
                Value::Number(n) => n.as_f64(),
                Value::String(s) => s.trim().parse::<f64>().ok(),
                _ => None,
            })
            .filter(|f| f.is_finite() && *f > 0.0);

        out.push(CmsVideoItem {
            id,
            title,
            poster,
            year: vstr(item.get("year")),
            desc: vstr(item.get("content")),
            type_name,
            vod_class: vstr(item.get("tag")),
            vod_remarks: remarks,
            vod_total: if ep_count > 0 { Some(ep_count as i64) } else { None },
            douban_id: None,
            rating,
            source: full_source.clone(),
            source_name: site_name.to_string(),
            source_kind: "tvbox".to_string(),
            proxy_mode: false,
            episode_count: ep_count,
            play_groups: Vec::new(),
            episodes: Vec::new(),
            episodes_titles: Vec::new(),
        });
    }
    out
}

pub struct TvBoxService {
    http: Client,
    inflight_plays: Mutex<HashMap<String, tokio::sync::broadcast::Sender<Result<TvBoxBridgePlayResult, String>>>>,
    proxy_auth: RwLock<String>,
}

struct InflightPlayGuard<'a> {
    map: &'a Mutex<HashMap<String, tokio::sync::broadcast::Sender<Result<TvBoxBridgePlayResult, String>>>>,
    key: Option<String>,
}

impl<'a> InflightPlayGuard<'a> {
    fn finish(mut self, outcome: &AppResult<TvBoxBridgePlayResult>) {
        if let Some(key) = self.key.take() {
            if let Some(tx) = self.map.lock().remove(&key) {
                let broadcast_val = outcome.as_ref().cloned().map_err(|e| e.to_string());
                let _ = tx.send(broadcast_val);
            }
        }
    }
}

impl Drop for InflightPlayGuard<'_> {
    fn drop(&mut self) {
        if let Some(key) = self.key.take() {
            // Removing and dropping the broadcast Sender immediately wakes any subscribers
            // with `RecvError::Closed` instead of stalling for 16s on a cancelled leader.
            let _ = self.map.lock().remove(&key);
        }
    }
}

impl TvBoxService {
    pub fn new() -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(16)
            .build()?;
        Ok(Self {
            http,
            inflight_plays: Mutex::new(HashMap::new()),
            proxy_auth: RwLock::new(String::new()),
        })
    }

    pub fn set_proxy_auth_token(&self, token: impl Into<String>) {
        *self.proxy_auth.write() = token.into();
    }

    fn proxy_auth_token(&self) -> String {
        self.proxy_auth.read().clone()
    }

    async fn request_json(
        &self,
        ep: &TvBoxEndpoint,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        timeout: Duration,
    ) -> AppResult<Value> {
        let url = format!("{}{path}", ep.base_url);
        let mut rb = self
            .http
            .request(method, &url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .header(reqwest::header::ACCEPT, "application/json")
            .timeout(timeout);
        if !ep.token.is_empty() {
            rb = rb.header(
                reqwest::header::AUTHORIZATION,
                format!("Bearer {}", ep.token),
            );
        }
        if let Some(b) = body {
            rb = rb.json(&b);
        }

        let resp = rb.send().await.map_err(|e| {
            if e.is_timeout() {
                AppError::msg(format!("TVBox 桥接请求超时 ({}s)", timeout.as_secs()))
            } else {
                AppError::msg(format!("TVBox 桥接连接失败: {e}"))
            }
        })?;

        let status = resp.status();
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let text = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::msg(strip_html_error_detail(
                status.as_u16(),
                &ct,
                &text,
            )));
        }
        serde_json::from_str::<Value>(&text)
            .map_err(|e| AppError::msg(format!("TVBox 桥接返回 JSON 无效: {e}")))
    }

    pub async fn get_status(&self, ep: &TvBoxEndpoint) -> AppResult<TvBoxBridgeStatus> {
        let val = self
            .request_json(ep, reqwest::Method::GET, "/api/status", None, Duration::from_secs(10))
            .await?;
        let loaded_sites = val
            .get("loadedSites")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|x| TvBoxBridgeLoadedSite {
                        key: vstr(x.get("key")),
                        ok: x.get("ok").and_then(Value::as_bool).unwrap_or(false),
                        error: x.get("error").and_then(Value::as_str).map(ToString::to_string),
                        at: x.get("at").and_then(Value::as_i64),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let companion = val.get("companion").and_then(Value::as_object).map(|c| {
            TvBoxBridgeCompanion {
                running: c.get("running").and_then(Value::as_bool).unwrap_or(false),
                port: c.get("port").and_then(Value::as_u64).unwrap_or(0) as u16,
                started_at: c.get("startedAt").and_then(Value::as_i64).unwrap_or(0),
                last_error: c
                    .get("lastError")
                    .and_then(Value::as_str)
                    .map(ToString::to_string),
            }
        });
        Ok(TvBoxBridgeStatus {
            version: vstr(val.get("version")),
            auth: val.get("auth").and_then(Value::as_bool).unwrap_or(false),
            config_loaded: val
                .get("configLoaded")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            config_url: val
                .get("configUrl")
                .and_then(Value::as_str)
                .map(ToString::to_string),
            sites: val.get("sites").and_then(Value::as_u64).unwrap_or(0) as usize,
            loaded_sites,
            companion,
        })
    }

    pub async fn list_sites(&self, ep: &TvBoxEndpoint) -> AppResult<Vec<TvBoxBridgeSiteInfo>> {
        let val = self
            .request_json(ep, reqwest::Method::GET, "/api/sites", None, Duration::from_secs(15))
            .await?;
        let sites = val
            .get("sites")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(parse_site_info).collect())
            .unwrap_or_default();
        Ok(sites)
    }

    pub async fn load_site(&self, ep: &TvBoxEndpoint, key: &str) -> AppResult<TvBoxBridgeLoadedSite> {
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/site/load",
                Some(json!({ "key": key })),
                Duration::from_secs(90),
            )
            .await?;
        Ok(TvBoxBridgeLoadedSite {
            key: key.to_string(),
            ok: val.get("ok").and_then(Value::as_bool).unwrap_or(true),
            error: val.get("error").and_then(Value::as_str).map(ToString::to_string),
            at: val.get("at").and_then(Value::as_i64),
        })
    }

    /// Load either a single TVBox config or a multi-repo depot via `POST /api/config`,
    /// persist discovered sites & sync live sources into SQLite.
    pub async fn load_or_pick_config(
        &self,
        db: &Database,
        ep: &TvBoxEndpoint,
        target_url: &str,
        is_depot_pick: bool,
    ) -> AppResult<TvBoxBridgeConfigLoadResult> {
        let clean_url = target_url.trim();
        if clean_url.is_empty() {
            return Err(AppError::msg("请填写配置地址"));
        }
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/config",
                Some(json!({ "url": clean_url })),
                Duration::from_secs(45),
            )
            .await?;

        let kind = vstr(val.get("kind"));
        let resp_url = {
            let u = vstr(val.get("configUrl"));
            if u.is_empty() { clean_url.to_string() } else { u }
        };

        let mut settings = db.load_settings()?;

        if kind == "depot" || val.get("entries").and_then(Value::as_array).is_some() {
            let entries: Vec<TvBoxBridgeDepotEntry> = val
                .get("entries")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|e| {
                            let url = vstr(e.get("url"));
                            if url.is_empty() {
                                return None;
                            }
                            let name = {
                                let n = vstr(e.get("name"));
                                if n.is_empty() { url.clone() } else { n }
                            };
                            Some(TvBoxBridgeDepotEntry { name, url })
                        })
                        .collect()
                })
                .unwrap_or_default();

            if !is_depot_pick {
                settings.sources.tvbox_bridge.config_url = clean_url.to_string();
            }
            settings.sources.tvbox_bridge.selected_depot_url.clear();
            settings.sources.tvbox_bridge.depot = Some(TvBoxBridgeDepotInfo {
                config_url: resp_url.clone(),
                entries: entries.clone(),
            });
            // Waiting for depot pick: clear live sources tied to previous active repo
            let _ = clear_tvbox_live_sources(db);
            db.save_settings(&settings)?;

            return Ok(TvBoxBridgeConfigLoadResult {
                kind: "depot".to_string(),
                config_url: resp_url,
                site_count: 0,
                parse_count: 0,
                live_count: 0,
                spider: String::new(),
                sites: Vec::new(),
                entries,
                synced_live_count: 0,
                live_sync_error: None,
                config: settings.sources.tvbox_bridge,
            });
        }

        let discovered: Vec<TvBoxBridgeSiteInfo> = val
            .get("sites")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(parse_site_info).collect())
            .unwrap_or_default();

        let (site_configs, blocked, enriched) =
            build_site_catalog(&discovered, &settings.sources.tvbox_bridge);

        if is_depot_pick {
            settings.sources.tvbox_bridge.selected_depot_url = clean_url.to_string();
        } else {
            settings.sources.tvbox_bridge.config_url = clean_url.to_string();
            settings.sources.tvbox_bridge.selected_depot_url.clear();
            settings.sources.tvbox_bridge.depot = None;
        }
        settings.sources.tvbox_bridge.sites = site_configs;
        settings.sources.tvbox_bridge.blocked_local_sites = blocked;
        db.save_settings(&settings)?;

        let (synced_live_count, live_sync_error) = match self.sync_live_sources(db, ep).await {
            Ok(n) => (n, None),
            Err(e) => (count_synced_tvbox_lives(db), Some(e.to_string())),
        };

        Ok(TvBoxBridgeConfigLoadResult {
            kind: "config".to_string(),
            config_url: resp_url,
            site_count: val
                .get("siteCount")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(enriched.len()),
            parse_count: val.get("parseCount").and_then(Value::as_u64).unwrap_or(0) as usize,
            live_count: val.get("liveCount").and_then(Value::as_u64).unwrap_or(0) as usize,
            spider: vstr(val.get("spider")),
            sites: enriched,
            entries: Vec::new(),
            synced_live_count,
            live_sync_error,
            config: settings.sources.tvbox_bridge,
        })
    }

    /// Fetch `GET /api/lives` from the bridge and sync TVBox-owned live sources cleanly.
    pub async fn sync_live_sources(&self, db: &Database, ep: &TvBoxEndpoint) -> AppResult<usize> {
        let val = self
            .request_json(ep, reqwest::Method::GET, "/api/lives", None, Duration::from_secs(15))
            .await?;
        let config_url = vstr(val.get("configUrl"));
        let Some(lives_arr) = val.get("lives").and_then(Value::as_array) else {
            return Ok(0);
        };
        if config_url.is_empty() && lives_arr.is_empty() {
            clear_tvbox_live_sources(db)?;
            return Ok(0);
        }

        let existing = db.list_live_source_stubs()?;
        let prev_map: HashMap<String, LiveSourceStub> = existing
            .iter()
            .cloned()
            .map(|l| (l.key.clone(), l))
            .collect();
        let base_parsed = Url::parse(&config_url).ok();
        let ep_hash = sha256_prefix20(&format!("{}\n{}", ep.base_url, ep.token));

        let mut occurrences: HashMap<String, usize> = HashMap::new();
        let mut discovered = Vec::new();
        for (idx, item) in lives_arr.iter().enumerate() {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let name = {
                let n = vstr(obj.get("name"));
                if n.is_empty() {
                    format!("TVBox 直播 {}", idx + 1)
                } else {
                    n
                }
            };
            let occ = occurrences.entry(name.clone()).or_insert(0);
            let occ_val = *occ;
            *occ += 1;
            let key = format!(
                "{TVBOX_LIVE_SOURCE_PREFIX}{}",
                sha256_prefix20(&format!("{config_url}\n{name}\n{occ_val}"))
            );

            let inline_channels = obj
                .get("channels")
                .or_else(|| obj.get("channel"))
                .filter(|v| v.is_array())
                .and_then(|v| serde_json::to_string(v).ok());

            let mut url = vstr(obj.get("url"));
            if !url.is_empty() && !is_local_live_proxy_url(&url) {
                if let Some(ref b) = base_parsed {
                    if let Ok(joined) = b.join(&url) {
                        url = joined.to_string();
                    }
                }
            }
            if url.is_empty() && inline_channels.is_none() {
                continue;
            }
            let epg = {
                let raw = vstr(obj.get("epg"));
                if raw.is_empty() {
                    String::new()
                } else if let Some(ref b) = base_parsed {
                    b.join(&raw).map(|u| u.to_string()).unwrap_or(raw)
                } else {
                    raw
                }
            };
            let revision = sha256_prefix20(&format!(
                "{ep_hash}:{}",
                serde_json::to_string(item).unwrap_or_default()
            ));
            let old = prev_map.get(&key);
            discovered.push(LiveSourceStub {
                key,
                name,
                url,
                ua: vstr(obj.get("ua")),
                epg,
                from: "config".to_string(),
                disabled: old.map(|o| o.disabled).unwrap_or(false),
                proxy_mode: old
                    .map(|o| o.proxy_mode.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "full".to_string()),
                channel_number: if old.and_then(|o| o.tvbox_revision.as_deref()) == Some(&revision) {
                    old.map(|o| o.channel_number).unwrap_or(0)
                } else {
                    0
                },
                tvbox_config_url: Some(config_url.clone()),
                tvbox_index: Some(idx),
                tvbox_revision: Some(revision),
                tvbox_channels_json: inline_channels,
            });
        }

        let count = discovered.len();
        let mut remaining: HashMap<String, LiveSourceStub> =
            discovered.into_iter().map(|s| (s.key.clone(), s)).collect();
        let mut merged = Vec::new();
        for old in existing {
            if old.tvbox_config_url.is_none() && !old.key.starts_with(TVBOX_LIVE_SOURCE_PREFIX) {
                merged.push(old);
            } else if let Some(cur) = remaining.remove(&old.key) {
                merged.push(cur);
            }
        }
        let mut extras: Vec<LiveSourceStub> = remaining.into_values().collect();
        extras.sort_by_key(|s| s.tvbox_index.unwrap_or(usize::MAX));
        merged.extend(extras);
        db.save_live_source_stubs(&merged)?;
        Ok(count)
    }

    pub async fn browse_home(
        &self,
        ep: &TvBoxEndpoint,
        site: &TvBoxBridgeSiteConfig,
        proxy_port: u16,
        disable_yellow_filter: bool,
    ) -> AppResult<CmsPagedResult> {
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/home",
                Some(json!({ "key": site.key, "filter": true })),
                Duration::from_secs(20),
            )
            .await?;
        let auth = self.proxy_auth_token();
        Ok(parse_bridge_page(
            &val,
            site,
            proxy_port,
            &auth,
            disable_yellow_filter,
            true,
            1,
        ))
    }

    pub async fn browse_category(
        &self,
        ep: &TvBoxEndpoint,
        site: &TvBoxBridgeSiteConfig,
        category_id: &str,
        page: usize,
        proxy_port: u16,
        disable_yellow_filter: bool,
    ) -> AppResult<CmsPagedResult> {
        if category_id == TVBOX_HOME_CATEGORY_ID {
            return self
                .browse_home(ep, site, proxy_port, disable_yellow_filter)
                .await;
        }
        let pg = page.max(1);
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/category",
                Some(json!({ "key": site.key, "tid": category_id, "pg": pg, "filter": true })),
                Duration::from_secs(20),
            )
            .await?;
        let auth = self.proxy_auth_token();
        Ok(parse_bridge_page(
            &val,
            site,
            proxy_port,
            &auth,
            disable_yellow_filter,
            false,
            pg,
        ))
    }

    pub async fn search_site(
        &self,
        ep: &TvBoxEndpoint,
        site: &TvBoxBridgeSiteConfig,
        keyword: &str,
        page: usize,
        proxy_port: u16,
        disable_yellow_filter: bool,
    ) -> AppResult<CmsPagedResult> {
        let pg = page.max(1);
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/search",
                Some(json!({ "key": site.key, "wd": keyword.trim(), "pg": pg, "quick": false })),
                Duration::from_secs(20),
            )
            .await?;
        let auth = self.proxy_auth_token();
        Ok(parse_bridge_page(
            &val,
            site,
            proxy_port,
            &auth,
            disable_yellow_filter,
            false,
            pg,
        ))
    }

    pub async fn get_detail_session(
        &self,
        ep: &TvBoxEndpoint,
        site: &TvBoxBridgeSiteConfig,
        vod_id: &str,
        proxy_port: u16,
    ) -> AppResult<UnifiedPlaySession> {
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/detail",
                Some(json!({ "key": site.key, "id": vod_id })),
                Duration::from_secs(25),
            )
            .await?;

        let item = val.get("item").unwrap_or(&Value::Null);
        let title = {
            let t = vstr(item.get("name").or_else(|| item.get("vod_name")));
            if t.is_empty() { vod_id.to_string() } else { t }
        };
        let referer = site
            .api
            .as_deref()
            .and_then(|a| Url::parse(a).ok())
            .map(|u| format!("{}://{}/", u.scheme(), u.host_str().unwrap_or("")));
        let raw_pic = vstr(item.get("pic").or_else(|| item.get("vod_pic")));
        let auth = self.proxy_auth_token();
        let poster = if raw_pic.is_empty() {
            String::new()
        } else {
            build_local_tvbox_image_url(proxy_port, &raw_pic, referer.as_deref(), &auth)
        };
        let full_source = build_tvbox_source_value(&site.key);

        let mut lines = Vec::new();
        if let Some(sources_arr) = val.get("sources").and_then(Value::as_array) {
            for (s_idx, src) in sources_arr.iter().enumerate() {
                let flag = {
                    let n = vstr(src.get("name"));
                    if n.is_empty() {
                        format!("线路{}", s_idx + 1)
                    } else {
                        n
                    }
                };
                let eps_arr = src
                    .get("episodes")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut episodes = Vec::new();
                for (e_idx, ep_val) in eps_arr.iter().enumerate() {
                    let ep_id = vstr(ep_val.get("url").or_else(|| ep_val.get("id")));
                    if ep_id.is_empty() {
                        continue;
                    }
                    let ep_name = {
                        let n = vstr(ep_val.get("name"));
                        if n.is_empty() {
                            format!("第{}集", e_idx + 1)
                        } else {
                            n
                        }
                    };
                    let parsed = parse_video_filename(&ep_name);
                    episodes.push(MediaEpisodeItem {
                        id: format!("l{s_idx}-ep{e_idx}"),
                        name: ep_name.clone(),
                        display_title: ep_name,
                        url: Some(ep_id.clone()),
                        size: None,
                        season: parsed.season,
                        episode: parsed.episode.or(Some((e_idx + 1) as u32)),
                        is_ova: parsed.is_ova,
                        quality_tags: parsed.quality_tags,
                        headers: None,
                        proxy_mode: "auto".to_string(),
                        need_resolve: true,
                        raw_fid: Some(ep_id),
                        folder_path: Some(flag.clone()),
                    });
                }
                if !episodes.is_empty() {
                    lines.push(MediaPlayLine {
                        id: format!("line-{s_idx}"),
                        name: flag.clone(),
                        source_key: Some(full_source.clone()),
                        episodes,
                        headers: None,
                        remarks: flag,
                    });
                }
            }
        }

        let active_line_id = lines
            .first()
            .map(|l| l.id.clone())
            .unwrap_or_else(|| "default".to_string());
        let total_eps = lines.first().map(|l| l.episodes.len()).unwrap_or(0);
        let type_name = vstr(item.get("typeName"));
        let is_anime = type_name.contains("动漫") || type_name.contains("番剧");
        let is_duanju = type_name.contains("短剧");
        let mut overview = vstr(item.get("content"));
        let director = vstr(item.get("director"));
        let actor = vstr(item.get("actor"));
        if !director.is_empty() || !actor.is_empty() {
            let mut meta_parts = Vec::new();
            if !director.is_empty() {
                meta_parts.push(format!("导演：{director}"));
            }
            if !actor.is_empty() {
                meta_parts.push(format!("主演：{actor}"));
            }
            if overview.is_empty() {
                overview = meta_parts.join(" · ");
            } else {
                overview = format!("{}\n{}", meta_parts.join(" · "), overview);
            }
        }

        Ok(UnifiedPlaySession {
            id: format!("{full_source}+{vod_id}"),
            source_kind: "tvbox".to_string(),
            source_key: full_source,
            source_name: site.name.clone(),
            origin: "vod".to_string(),
            title: title.clone(),
            poster,
            backdrop: String::new(),
            year: vstr(item.get("year")),
            overview,
            tmdb_id: None,
            media_type: Some(if total_eps > 1 { "tv" } else { "movie" }.to_string()),
            vote_average: item
                .get("score")
                .and_then(|v| match v {
                    Value::Number(n) => n.as_f64(),
                    Value::String(s) => s.trim().parse::<f64>().ok(),
                    _ => None,
                })
                .unwrap_or(0.0),
            search_title: title,
            vod_remarks: vstr(item.get("remarks")),
            is_anime,
            is_duanju,
            share_url: None,
            passcode: None,
            share_id: None,
            active_line_id,
            lines,
            subtitles: Vec::new(),
            headers: None,
            proxy_mode: "auto".to_string(),
        })
    }

    /// Resolve a playable stream via `POST /api/play` with in-flight deduplication (15s timeout).
    pub async fn resolve_play(
        &self,
        ep: &TvBoxEndpoint,
        site_key: &str,
        flag: &str,
        episode_id: &str,
        proxy_port: u16,
    ) -> AppResult<TvBoxBridgePlayResult> {
        let dedup_key = format!("{}|{}|{}|{}", ep.base_url, site_key, flag, episode_id);

        let maybe_rx = {
            let mut guard = self.inflight_plays.lock();
            if let Some(tx) = guard.get(&dedup_key) {
                Some(tx.subscribe())
            } else {
                let (tx, _) = tokio::sync::broadcast::channel(4);
                guard.insert(dedup_key.clone(), tx);
                None
            }
        };

        if let Some(mut rx) = maybe_rx {
            return match tokio::time::timeout(Duration::from_secs(16), rx.recv()).await {
                Ok(Ok(Ok(res))) => Ok(res),
                Ok(Ok(Err(msg))) => Err(AppError::msg(msg)),
                _ => Err(AppError::msg("TVBox 播放地址解析超时或被中断")),
            };
        }

        let inflight_guard = InflightPlayGuard {
            map: &self.inflight_plays,
            key: Some(dedup_key),
        };
        let outcome = self
            .resolve_play_uncached(ep, site_key, flag, episode_id, proxy_port)
            .await;
        inflight_guard.finish(&outcome);
        outcome
    }

    async fn resolve_play_uncached(
        &self,
        ep: &TvBoxEndpoint,
        site_key: &str,
        flag: &str,
        episode_id: &str,
        proxy_port: u16,
    ) -> AppResult<TvBoxBridgePlayResult> {
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/play",
                Some(json!({ "key": site_key, "flag": flag, "id": episode_id })),
                Duration::from_secs(15),
            )
            .await?;

        let url = vstr(val.get("url"));
        let media_type = {
            let t = vstr(val.get("type"));
            if t.is_empty() { "other".to_string() } else { t }
        };
        let needs_parse = val
            .get("needsParse")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let is_live = val.get("isLive").and_then(Value::as_bool).unwrap_or(false);
        let mut headers = HashMap::new();
        if let Some(hobj) = val.get("headers").and_then(Value::as_object) {
            for (k, v) in hobj {
                if let Some(s) = v.as_str() {
                    if !k.trim().is_empty() && !s.trim().is_empty() {
                        headers.insert(k.clone(), s.to_string());
                    }
                }
            }
        }

        let relay_url = if !url.is_empty() && proxy_port > 0 {
            let direct_ok = headers.is_empty() && matches!(media_type.as_str(), "hls" | "mp4");
            if direct_ok {
                None
            } else {
                let auth = self.proxy_auth_token();
                Some(build_local_tvbox_stream_url(proxy_port, &url, &headers, &auth))
            }
        } else {
            None
        };

        Ok(TvBoxBridgePlayResult {
            url,
            media_type,
            headers,
            needs_parse,
            is_live,
            relay_url,
        })
    }

    pub async fn probe_batch(
        &self,
        ep: &TvBoxEndpoint,
        permitted_sites: &HashSet<String>,
        items: Vec<TvBoxBridgeProbeItem>,
        proxy_port: u16,
    ) -> Vec<TvBoxBridgeProbeResult> {
        let capped: Vec<TvBoxBridgeProbeItem> =
            items.into_iter().take(TVBOX_PROBE_BATCH_LIMIT).collect();
        let mut results = vec![TvBoxBridgeProbeResult::default(); capped.len()];

        let futs = capped.into_iter().enumerate().map(|(idx, item)| {
            let allowed = permitted_sites.contains(&item.key);
            async move {
                let started = Instant::now();
                if !allowed {
                    return (
                        idx,
                        TvBoxBridgeProbeResult {
                            ok: false,
                            error: Some("该 TVBox 源不可用或已被停用".to_string()),
                            latency_ms: 0,
                            ..Default::default()
                        },
                    );
                }
                let decoded_id = decode_base64url(&item.id).unwrap_or_else(|| item.id.clone());
                match self
                    .resolve_play(ep, &item.key, &item.flag, &decoded_id, proxy_port)
                    .await
                {
                    Ok(play) if play.is_live => (
                        idx,
                        TvBoxBridgeProbeResult {
                            ok: false,
                            unsupported: true,
                            reason: Some("直播线路".to_string()),
                            latency_ms: started.elapsed().as_millis() as u64,
                            ..Default::default()
                        },
                    ),
                    Ok(play) if play.needs_parse => (
                        idx,
                        TvBoxBridgeProbeResult {
                            ok: false,
                            unsupported: true,
                            reason: Some("需要二次解析".to_string()),
                            latency_ms: started.elapsed().as_millis() as u64,
                            ..Default::default()
                        },
                    ),
                    Ok(play) if play.url.trim().is_empty() => (
                        idx,
                        TvBoxBridgeProbeResult {
                            ok: false,
                            error: Some("获取到的播放链接为空".to_string()),
                            latency_ms: started.elapsed().as_millis() as u64,
                            ..Default::default()
                        },
                    ),
                    Ok(play) => (
                        idx,
                        TvBoxBridgeProbeResult {
                            ok: true,
                            url: Some(play.relay_url.unwrap_or(play.url)),
                            media_type: Some(play.media_type),
                            unsupported: false,
                            reason: None,
                            error: None,
                            latency_ms: started.elapsed().as_millis() as u64,
                        },
                    ),
                    Err(e) => (
                        idx,
                        TvBoxBridgeProbeResult {
                            ok: false,
                            error: Some(e.to_string()),
                            latency_ms: started.elapsed().as_millis() as u64,
                            ..Default::default()
                        },
                    ),
                }
            }
        });

        let done: Vec<(usize, TvBoxBridgeProbeResult)> =
            stream::iter(futs).buffer_unordered(4).collect().await;
        for (idx, res) in done {
            if let Some(slot) = results.get_mut(idx) {
                *slot = res;
            }
        }
        results
    }

    /// Credential passthrough (credentials are forwarded directly to the bridge and never saved locally).
    pub async fn get_netdisk_credentials(
        &self,
        ep: &TvBoxEndpoint,
        site_key: &str,
    ) -> AppResult<HashMap<String, TvBoxBridgeCredentialStatus>> {
        let encoded: String = url::form_urlencoded::byte_serialize(site_key.as_bytes()).collect();
        let val = self
            .request_json(
                ep,
                reqwest::Method::GET,
                &format!("/api/credentials/netdisk?key={encoded}"),
                None,
                Duration::from_secs(10),
            )
            .await?;
        let mut out = HashMap::new();
        if let Some(obj) = val.get("providers").and_then(Value::as_object) {
            for (k, v) in obj {
                out.insert(
                    k.clone(),
                    TvBoxBridgeCredentialStatus {
                        ok: v.get("ok").and_then(Value::as_bool).unwrap_or(true),
                        configured: v.get("configured").and_then(Value::as_bool).unwrap_or(false),
                        updated_at: v
                            .get("updatedAt")
                            .and_then(Value::as_str)
                            .map(ToString::to_string),
                    },
                );
            }
        }
        Ok(out)
    }

    pub async fn set_netdisk_credential(
        &self,
        ep: &TvBoxEndpoint,
        site_key: &str,
        provider: &str,
        cookie: Option<&str>,
        token: Option<&str>,
    ) -> AppResult<Value> {
        let mut body = serde_json::Map::new();
        body.insert("key".into(), Value::String(site_key.to_string()));
        body.insert("provider".into(), Value::String(provider.to_string()));
        if let Some(c) = cookie {
            body.insert("cookie".into(), Value::String(c.to_string()));
        }
        if let Some(t) = token {
            body.insert("token".into(), Value::String(t.to_string()));
        }
        self.request_json(
            ep,
            reqwest::Method::POST,
            "/api/credentials/netdisk",
            Some(Value::Object(body)),
            Duration::from_secs(15),
        )
        .await
    }

    pub async fn get_bili_credential(
        &self,
        ep: &TvBoxEndpoint,
    ) -> AppResult<TvBoxBridgeCredentialStatus> {
        let val = self
            .request_json(
                ep,
                reqwest::Method::GET,
                "/api/credentials/bili",
                None,
                Duration::from_secs(10),
            )
            .await?;
        Ok(TvBoxBridgeCredentialStatus {
            ok: val.get("ok").and_then(Value::as_bool).unwrap_or(true),
            configured: val
                .get("configured")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            updated_at: val
                .get("updatedAt")
                .and_then(Value::as_str)
                .map(ToString::to_string),
        })
    }

    pub async fn set_bili_credential(
        &self,
        ep: &TvBoxEndpoint,
        cookie: &str,
    ) -> AppResult<TvBoxBridgeCredentialStatus> {
        let val = self
            .request_json(
                ep,
                reqwest::Method::POST,
                "/api/credentials/bili",
                Some(json!({ "cookie": cookie })),
                Duration::from_secs(15),
            )
            .await?;
        Ok(TvBoxBridgeCredentialStatus {
            ok: val.get("ok").and_then(Value::as_bool).unwrap_or(true),
            configured: val
                .get("configured")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            updated_at: val
                .get("updatedAt")
                .and_then(Value::as_str)
                .map(ToString::to_string),
        })
    }
}

fn parse_bridge_page(
    val: &Value,
    site: &TvBoxBridgeSiteConfig,
    proxy_port: u16,
    proxy_auth: &str,
    disable_yellow_filter: bool,
    is_home: bool,
    requested_page: usize,
) -> CmsPagedResult {
    let raw_list = val
        .get("list")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let results = normalize_bridge_vod_items(
        &site.key,
        &site.name,
        site.api.as_deref(),
        &raw_list,
        proxy_port,
        proxy_auth,
        disable_yellow_filter,
    );
    let mut categories: Vec<CmsCategoryNode> = val
        .get("categories")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let id = vstr(c.get("id").or_else(|| c.get("type_id")));
                    let name = vstr(c.get("name").or_else(|| c.get("type_name")));
                    if id.is_empty() || name.is_empty() {
                        return None;
                    }
                    if !is_category_allowed(&name, disable_yellow_filter) {
                        return None;
                    }
                    let pid = {
                        let p = vstr(c.get("pid").or_else(|| c.get("type_pid")));
                        if p.is_empty() { "0".to_string() } else { p }
                    };
                    Some(CmsCategoryNode { id, name, pid })
                })
                .collect()
        })
        .unwrap_or_default();

    if is_home && categories.is_empty() && !results.is_empty() {
        categories.push(CmsCategoryNode {
            id: TVBOX_HOME_CATEGORY_ID.to_string(),
            name: "推荐".to_string(),
            pid: "0".to_string(),
        });
    }

    let total = val
        .get("total")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(results.len());
    let page = if is_home {
        1
    } else {
        val.get("page")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .filter(|n| *n > 0)
            .unwrap_or(requested_page)
    };
    let page_count = if is_home {
        1
    } else {
        val.get("pagecount")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .unwrap_or(if results.is_empty() { 0 } else { 1 })
    };

    CmsPagedResult {
        categories,
        results,
        total,
        page,
        page_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header;
    use axum::routing::{get, post};
    use axum::Router;
    use tokio::net::TcpListener;

    fn json_resp(v: Value) -> ([(header::HeaderName, &'static str); 1], String) {
        ([(header::CONTENT_TYPE, "application/json")], v.to_string())
    }

    #[test]
    fn detects_local_sites_without_blocking_csp_spiders() {
        assert!(is_local_site_api(""));
        assert!(is_local_site_api("file:///sdcard/tvbox/a.json"));
        assert!(is_local_site_api("./spider.js"));
        assert!(is_local_site_api("../local.jar"));
        assert!(is_local_site_api("C:\\tvbox\\site.py"));
        assert!(is_local_site_api("custom_list.txt"));

        assert!(!is_local_site_api("csp_Douban"));
        assert!(!is_local_site_api("csp_Kunyu77"));
        assert!(!is_local_site_api("https://api.example.com/vod"));
    }

    #[tokio::test]
    async fn depot_pick_site_catalog_live_sync_and_disable_cleanup() {
        let app = Router::new()
            .route(
                "/api/config",
                post(|raw: String| async move {
                    let body: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                    let url = body["url"].as_str().unwrap_or("");
                    if url.ends_with("depot.json") {
                        json_resp(json!({
                            "kind": "depot",
                            "configUrl": url,
                            "entries": [
                                { "name": "主仓库", "url": "https://tv.test/main.json" },
                                { "name": "备用仓", "url": "https://tv.test/bak.json" }
                            ]
                        }))
                    } else {
                        json_resp(json!({
                            "kind": "config",
                            "configUrl": url,
                            "siteCount": 2,
                            "parseCount": 1,
                            "liveCount": 1,
                            "spider": "https://tv.test/spider.jar",
                            "sites": [
                                { "key": "csp_a", "name": "站点A", "type": 3, "api": "csp_A", "searchable": 1 },
                                { "key": "local_f", "name": "本地文件", "type": 3, "api": "./local.js", "searchable": 1 }
                            ]
                        }))
                    }
                }),
            )
            .route(
                "/api/lives",
                get(|| async {
                    json_resp(json!({
                        "configUrl": "https://tv.test/main.json",
                        "lives": [
                            { "name": "央视卫视", "url": "https://tv.test/live.m3u", "ua": "AptvPlayer/1.4.10" }
                        ]
                    }))
                }),
            )
            .route(
                "/api/detail",
                post(|| async {
                    json_resp(json!({
                        "item": { "id": "42", "name": "沙丘2", "pic": "https://img.test/d2.jpg", "year": "2024" },
                        "sources": [
                            { "name": "线路1", "episodes": [{ "name": "正片", "url": "ep_raw_1" }] },
                            { "name": "线路2", "episodes": [{ "name": "正片", "url": "ep_raw_2" }] }
                        ],
                        "site": { "key": "csp_a", "name": "站点A" }
                    }))
                }),
            )
            .route(
                "/api/play",
                post(|raw: String| async move {
                    let body: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                    let flag = body["flag"].as_str().unwrap_or("");
                    json_resp(json!({
                        "url": format!("https://stream.test/{flag}/index.m3u8"),
                        "type": "hls",
                        "headers": { "Referer": "https://tv.test/" }
                    }))
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let db = Database::open_in_memory().unwrap();
        // Add a non-TVBox live source to ensure cleanup NEVER deletes user's own IPTV source
        db.save_live_source_stubs(&[LiveSourceStub {
            key: "my_iptv".into(),
            name: "我的直播".into(),
            url: "https://iptv.test/list.m3u".into(),
            from: "custom".into(),
            ..Default::default()
        }])
        .unwrap();

        let mut settings = db.load_settings().unwrap();
        settings.sources.tvbox_bridge.enabled = true;
        settings.sources.tvbox_bridge.base_url = format!("http://{addr}");
        settings.sources.tvbox_bridge.token = "secret".into();
        db.save_settings(&settings).unwrap();

        let svc = TvBoxService::new().unwrap();
        let ep = resolve_endpoint(&settings.sources.tvbox_bridge, false).unwrap();

        // 1. Load multi-repo depot
        let depot_res = svc
            .load_or_pick_config(&db, &ep, "https://tv.test/depot.json", false)
            .await
            .unwrap();
        assert_eq!(depot_res.kind, "depot");
        assert_eq!(depot_res.entries.len(), 2);
        assert!(get_active_config_url(&depot_res.config).is_none());

        // 2. Pick a concrete repo
        let cfg_res = svc
            .load_or_pick_config(&db, &ep, "https://tv.test/main.json", true)
            .await
            .unwrap();
        assert_eq!(cfg_res.kind, "config");
        assert_eq!(cfg_res.sites.len(), 2);
        assert!(cfg_res.config.blocked_local_sites.contains(&"local_f".to_string()));
        assert_eq!(cfg_res.synced_live_count, 1);
        assert_eq!(db.list_live_source_stubs().unwrap().len(), 2);

        // 3. Multi-line detail & lazy play resolution
        let site_a = cfg_res.config.sites.iter().find(|s| s.key == "csp_a").unwrap();
        let sess = svc.get_detail_session(&ep, site_a, "42", 18080).await.unwrap();
        assert_eq!(sess.lines.len(), 2);
        assert!(sess.lines[0].episodes[0].need_resolve);
        assert!(sess.poster.starts_with("http://127.0.0.1:18080/proxy/tvbox/image?"));

        let play = svc
            .resolve_play(&ep, "csp_a", "线路2", "ep_raw_2", 18080)
            .await
            .unwrap();
        assert_eq!(play.url, "https://stream.test/线路2/index.m3u8");
        assert!(play.relay_url.unwrap().contains("/proxy/tvbox/stream?"));

        // 4. Disable bridge -> zero residual sites / order / live entries
        let mut s2 = db.load_settings().unwrap();
        s2.sources.video_source_order.push("tvbox:csp_a".into());
        s2.sources.tvbox_bridge.enabled = false;
        let removed_lives = clear_tvbox_associations(&db, &mut s2).unwrap();
        assert_eq!(removed_lives, 1);
        assert!(s2.sources.tvbox_bridge.sites.is_empty());
        assert!(s2.sources.video_source_order.is_empty());
        assert_eq!(db.list_live_source_stubs().unwrap().len(), 1);
        assert_eq!(db.list_live_source_stubs().unwrap()[0].key, "my_iptv");
    }

    #[tokio::test]
    async fn cancelled_resolve_play_releases_inflight_slot_immediately() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_route = hits.clone();
        let app = Router::new().route(
            "/api/play",
            post(move || {
                let h = hits_route.clone();
                async move {
                    let n = h.fetch_add(1, Ordering::SeqCst);
                    if n == 0 {
                        tokio::time::sleep(Duration::from_millis(400)).await;
                    }
                    r#"{"url":"https://stream.test/recovered.m3u8","parse":0}"#
                }
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let svc = TvBoxService::new().unwrap();
        let ep = TvBoxEndpoint {
            base_url: format!("http://{addr}"),
            token: String::new(),
        };

        // Cancel first leader mid-flight
        let timed_out = tokio::time::timeout(
            Duration::from_millis(40),
            svc.resolve_play(&ep, "csp_a", "flag1", "ep1", 18080),
        )
        .await;
        assert!(timed_out.is_err());
        assert!(
            svc.inflight_plays.lock().is_empty(),
            "RAII guard must clean up cancelled inflight entry"
        );

        // Immediate retry must succeed cleanly without waiting 16s on a poisoned channel
        let retry = tokio::time::timeout(
            Duration::from_secs(2),
            svc.resolve_play(&ep, "csp_a", "flag1", "ep1", 18080),
        )
        .await
        .expect("retry should not hang")
        .unwrap();
        assert_eq!(retry.url, "https://stream.test/recovered.m3u8");
    }
}
