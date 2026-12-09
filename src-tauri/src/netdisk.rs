use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::filename::{
    format_share_vod_remarks, group_share_video_lines, is_subtitle_file, is_video_file,
    match_subtitle_to_video, parse_video_filename, ShareVideoInput, VideoMatchCandidate,
};
use crate::media_util::{
    aes_128_cbc_decrypt, aes_128_cbc_encrypt, decode_base58_json, encode_base58_json, md5_hex,
    parse_json_bigint_safe, sha1_hex, sha256_hex,
};
use crate::models::{
    AppSettings, DetectedNetdiskLink, MediaEpisodeItem, MediaHttpHeaders, MediaPlayLine,
    MediaSubtitleItem, NetdiskPlayUrlResult, NetdiskQualityItem, NetdiskSavedFileRecord,
    NetdiskSettings, UnifiedPlaySession,
};
use crate::quark::QuarkService;
use base64::Engine;
use chrono::Utc;
use futures_util::future::BoxFuture;
use num_bigint::BigUint;
use parking_lot::Mutex;
use rand::RngCore;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, COOKIE, REFERER, USER_AGENT};
use reqwest::Client;
use rsa::pkcs8::DecodePublicKey;
use rsa::{Pkcs1v15Encrypt, RsaPublicKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tracing::{info, warn};

pub const ALL_NETDISK_PROVIDERS: &[&str] = &[
    "quark", "uc", "baidu", "tianyi", "pan123", "cmcc", "pan115",
];

pub fn enabled_netdisk_providers(settings: &AppSettings) -> Vec<&'static str> {
    let mut out = Vec::new();
    if settings.quark.enabled {
        out.push("quark");
    }
    if settings.netdisk.uc.enabled {
        out.push("uc");
    }
    if settings.netdisk.baidu.enabled {
        out.push("baidu");
    }
    if settings.netdisk.tianyi.enabled {
        out.push("tianyi");
    }
    if settings.netdisk.pan123.enabled {
        out.push("pan123");
    }
    if settings.netdisk.cmcc.enabled {
        out.push("cmcc");
    }
    if settings.netdisk.pan115.enabled {
        out.push("pan115");
    }
    out
}

pub fn provider_to_pansou_cloud_type(provider: &str) -> Option<&'static str> {
    match normalize_provider_alias(provider) {
        "quark" => Some("quark"),
        "uc" => Some("uc"),
        "baidu" => Some("baidu"),
        "tianyi" => Some("tianyi"),
        "pan123" => Some("123"),
        "cmcc" => Some("mobile"),
        "pan115" => Some("115"),
        _ => None,
    }
}

pub fn filter_enabled_pansou_cloud_types(
    enabled_providers: &[&str],
    requested: Option<&[String]>,
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(req) = requested.filter(|r| !r.is_empty()) {
        for raw in req {
            let canonical = normalize_provider_alias(raw);
            if enabled_providers.contains(&canonical) {
                if let Some(ct) = provider_to_pansou_cloud_type(canonical) {
                    if !out.iter().any(|x| x == ct) {
                        out.push(ct.to_string());
                    }
                }
            }
        }
    } else {
        for &p in enabled_providers {
            if let Some(ct) = provider_to_pansou_cloud_type(p) {
                if !out.iter().any(|x| x == ct) {
                    out.push(ct.to_string());
                }
            }
        }
    }
    out
}

pub fn provider_display_name(provider: &str) -> &'static str {
    match provider {
        "quark" => "夸克网盘",
        "uc" => "UC 网盘",
        "baidu" => "百度网盘",
        "tianyi" => "天翼云盘",
        "pan123" => "123 云盘",
        "cmcc" => "移动云盘",
        "pan115" => "115 网盘",
        "aliyun" => "阿里云盘",
        "xunlei" => "迅雷云盘",
        _ => "网盘",
    }
}

/// Normalize full-width Chinese punctuation often copied alongside Cookie/Token values.
pub fn assert_header_safe(raw: &str, label: &str) -> AppResult<String> {
    let norm = raw
        .replace('；', ";")
        .replace('：', ":")
        .replace('，', ",")
        .trim()
        .to_string();
    if norm.chars().any(|c| (c as u32) > 255 || matches!(c, '\r' | '\n')) {
        return Err(AppError::msg(format!(
            "{label} 含有非法字符，请确认没有中文标点、换行或说明文字"
        )));
    }
    Ok(norm)
}

/// Stateless Base58 session ID encoding for any netdisk provider (T4.1).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetdiskSessionToken {
    pub p: String, // provider
    pub u: String, // share_url
    #[serde(default)]
    pub k: String, // passcode
    #[serde(default)]
    pub t: String, // optional title
}

pub fn encode_netdisk_session_id(provider: &str, share_url: &str, passcode: &str, title: &str) -> String {
    let payload = NetdiskSessionToken {
        p: provider.to_string(),
        u: share_url.to_string(),
        k: passcode.to_string(),
        t: title.chars().take(60).collect(),
    };
    let encoded = encode_base58_json(&payload).unwrap_or_default();
    format!("nd_{provider}_{encoded}")
}

pub fn decode_netdisk_session_id(session_id: &str) -> Option<NetdiskSessionToken> {
    let rest = session_id.strip_prefix("nd_")?;
    let (_, encoded) = rest.split_once('_')?;
    decode_base58_json(encoded).ok()
}

/// Auto-detect any of the 7 playable netdisk share URLs + passcode from pasted share text (T4.8).
pub fn detect_netdisk_share(raw_text: &str, fallback_passcode: &str) -> Option<DetectedNetdiskLink> {
    let text = raw_text.trim();
    if text.is_empty() {
        return None;
    }
    static RE_PASS: OnceLock<Regex> = OnceLock::new();
    static RE_RULES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    let re_pass = RE_PASS.get_or_init(|| {
        Regex::new(r"(?i)(?:提取码|访问码|密码|pwd|password)\s*[:：=]?\s*([a-zA-Z0-9]{4,8})").unwrap()
    });
    let compiled_rules = RE_RULES.get_or_init(|| {
        [
            (
                "quark",
                r"https?://(?:pan\.quark\.cn|pan\.qoark\.cn)/s/[a-zA-Z0-9_-]+(?:\?[^\s#]*)?",
            ),
            ("uc", r"https?://drive\.uc\.cn/s/[a-zA-Z0-9_-]+(?:\?[^\s#]*)?"),
            (
                "baidu",
                r"https?://pan\.baidu\.com/(?:s/|wap/init\?surl=)[a-zA-Z0-9_-]+(?:\?[^\s#]*)?",
            ),
            (
                "tianyi",
                r"https?://(?:h5\.)?cloud\.189\.cn/(?:web/share\?code=|t/|share\.html#/t/)[a-zA-Z0-9]+(?:[?&][^\s#]*)?",
            ),
            (
                "pan123",
                r"https?://(?:www\.)?123(?:684|865|912|pan)\.(?:com|cn)/s/[a-zA-Z0-9_-]+(?:\?[^\s#]*)?",
            ),
            (
                "cmcc",
                r"https?://(?:yun|caiyun)\.139\.com/(?:shareweb/#/w/i/|sharewap/#/m/i\?|[mw]/i(?:/|\?))[a-zA-Z0-9_-]+(?:[&?][^\s#]*)?",
            ),
            (
                "pan115",
                r"https?://(?:115|anxia|115cdn)\.com/s/[a-zA-Z0-9]+(?:\?[^\s#]*)?",
            ),
        ]
        .into_iter()
        .map(|(provider, pat)| (provider, Regex::new(pat).expect("valid netdisk regex")))
        .collect()
    });

    for (provider, re) in compiled_rules {
        if let Some(m) = re.find(text) {
            let url = m
                .as_str()
                .trim_end_matches(|c: char| ".,，。;；!！)）]】".contains(c))
                .to_string();
            let mut passcode = fallback_passcode.trim().to_string();
            if passcode.is_empty() {
                if let Some(cap) = re_pass.captures(&url).or_else(|| re_pass.captures(text)) {
                    passcode = cap[1].trim().to_string();
                }
            }
            return Some(DetectedNetdiskLink {
                provider: (*provider).to_string(),
                display_name: provider_display_name(provider).to_string(),
                url,
                passcode,
            });
        }
    }
    None
}

/// Core provider trait unified across all 7 netdisks (T4.1).
pub trait NetDiskProvider: Send + Sync {
    fn provider_id(&self) -> &'static str;
    fn display_name(&self) -> &'static str {
        provider_display_name(self.provider_id())
    }
    fn validate_credentials<'a>(&'a self, settings: &'a AppSettings) -> BoxFuture<'a, AppResult<String>>;
    fn open_share_session<'a>(
        &'a self,
        settings: &'a AppSettings,
        share_url: &'a str,
        passcode: &'a str,
        title_hint: Option<&'a str>,
    ) -> BoxFuture<'a, AppResult<UnifiedPlaySession>>;
    fn resolve_episode_play_url<'a>(
        &'a self,
        settings: &'a AppSettings,
        session_id: &'a str,
        episode_index: usize,
        quality: Option<&'a str>,
    ) -> BoxFuture<'a, AppResult<NetdiskPlayUrlResult>>;
}

/// Adapter exposing existing 4K `QuarkService` via `NetDiskProvider` without changing any Quark code.
pub struct QuarkProviderAdapter {
    quark: Arc<QuarkService>,
}

impl NetDiskProvider for QuarkProviderAdapter {
    fn provider_id(&self) -> &'static str {
        "quark"
    }

    fn validate_credentials<'a>(&'a self, settings: &'a AppSettings) -> BoxFuture<'a, AppResult<String>> {
        Box::pin(async move { self.quark.validate_cookie(&settings.quark.cookie).await })
    }

    fn open_share_session<'a>(
        &'a self,
        settings: &'a AppSettings,
        share_url: &'a str,
        passcode: &'a str,
        title_hint: Option<&'a str>,
    ) -> BoxFuture<'a, AppResult<UnifiedPlaySession>> {
        Box::pin(async move {
            let info = self
                .quark
                .open_share_session(&settings.quark.cookie, share_url, passcode, title_hint)
                .await?;
            Ok(info.into_unified())
        })
    }

    fn resolve_episode_play_url<'a>(
        &'a self,
        settings: &'a AppSettings,
        session_id: &'a str,
        episode_index: usize,
        quality: Option<&'a str>,
    ) -> BoxFuture<'a, AppResult<NetdiskPlayUrlResult>> {
        Box::pin(async move {
            let (_, saved_fid) = self
                .quark
                .ensure_episode_saved(session_id, episode_index, &settings.quark)
                .await?;
            let urls = self
                .quark
                .get_or_refresh_play_urls(
                    session_id,
                    &saved_fid,
                    &settings.quark.cookie,
                    &settings.quark.play_mode,
                    None,
                )
                .await?;
            let picked = quality
                .and_then(|q| urls.iter().find(|u| u.name == q))
                .or_else(|| urls.first())
                .ok_or_else(|| AppError::msg("未获取到夸克播放地址"))?;
            Ok(NetdiskPlayUrlResult {
                provider: "quark".into(),
                url: picked.url.clone(),
                active_quality: picked.name.clone(),
                qualities: urls
                    .into_iter()
                    .map(|q| NetdiskQualityItem {
                        name: q.name,
                        url: q.url,
                        priority: q.priority,
                    })
                    .collect(),
                headers: None,
                saved_fid: Some(saved_fid),
                use_stream_proxy: false,
            })
        })
    }
}

// ─── Shared Cached Session Representation ────────────────────────────────────

#[derive(Debug, Clone)]
struct CachedNetdiskSession {
    provider: String,
    #[allow(dead_code)]
    share_url: String,
    #[allow(dead_code)]
    passcode: String,
    unified: UnifiedPlaySession,
    meta: Value,
    items: Vec<Value>,
    cached_at: Instant,
}

const SESSION_TTL: Duration = Duration::from_secs(45 * 60);

fn build_episode_item(
    id: String,
    name: String,
    size: u64,
    folder_path: String,
) -> MediaEpisodeItem {
    let parsed = parse_video_filename(&name);
    let display_title = if let Some(ep) = parsed.episode {
        if let Some(s) = parsed.season {
            format!("S{s:02}E{ep:02} · {}", name)
        } else if parsed.is_ova {
            format!("SP{ep:02} · {}", name)
        } else {
            format!("第 {ep} 集")
        }
    } else {
        name.rsplit_once('.').map(|(a, _)| a).unwrap_or(&name).to_string()
    };
    MediaEpisodeItem {
        raw_fid: Some(id.clone()),
        id,
        name,
        display_title,
        url: None,
        size: (size > 0).then_some(size),
        season: parsed.season,
        episode: parsed.episode,
        is_ova: parsed.is_ova,
        quality_tags: parsed.quality_tags,
        headers: None,
        proxy_mode: "stream".to_string(),
        need_resolve: true,
        folder_path: (!folder_path.is_empty()).then_some(folder_path),
    }
}

fn sort_episodes_with_meta(mut pairs: Vec<(MediaEpisodeItem, Value)>) -> (Vec<MediaEpisodeItem>, Vec<Value>) {
    pairs.sort_by(|(a, _), (b, _)| {
        a.is_ova
            .cmp(&b.is_ova)
            .then_with(|| a.season.unwrap_or(1).cmp(&b.season.unwrap_or(1)))
            .then_with(|| a.episode.unwrap_or(u32::MAX).cmp(&b.episode.unwrap_or(u32::MAX)))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    pairs.into_iter().unzip()
}

struct NetdiskSessionInit<'a> {
    provider: &'a str,
    session_id: String,
    share_url: &'a str,
    passcode: &'a str,
    share_id: String,
    title: String,
    episodes: Vec<MediaEpisodeItem>,
    subtitles: Vec<MediaSubtitleItem>,
}

fn make_unified_session(init: NetdiskSessionInit<'_>) -> UnifiedPlaySession {
    let NetdiskSessionInit {
        provider,
        session_id,
        share_url,
        passcode,
        share_id,
        title,
        episodes,
        subtitles,
    } = init;
    let default_name = provider_display_name(provider);
    let share_inputs: Vec<ShareVideoInput> = episodes
        .iter()
        .map(|ep| ShareVideoInput {
            name: ep.name.clone(),
            folder_path: ep.folder_path.clone().unwrap_or_default(),
            size: ep.size.unwrap_or(0),
        })
        .collect();
    let grouping = group_share_video_lines(&share_inputs, default_name);
    let vod_remarks = format_share_vod_remarks(&grouping);
    let media_type = Some(
        if grouping.unique_episode_count > 1 {
            "tv"
        } else {
            "movie"
        }
        .to_string(),
    );

    let enriched_episodes: Vec<MediaEpisodeItem> = episodes
        .into_iter()
        .zip(grouping.enriched.iter())
        .map(|(mut ep, en)| {
            ep.season = ep.season.or(en.season);
            if ep.episode.is_none() && en.episode.is_some() {
                ep.episode = en.episode;
                if let Some(num) = ep.episode {
                    ep.display_title = if let Some(s) = ep.season {
                        format!("S{s:02}E{num:02} · {}", ep.name)
                    } else if ep.is_ova || en.is_ova {
                        format!("SP{num:02} · {}", ep.name)
                    } else {
                        format!("第 {num} 集")
                    };
                }
            }
            ep.is_ova = ep.is_ova || en.is_ova;
            if en.quality_tags.len() >= ep.quality_tags.len() {
                ep.quality_tags = en.quality_tags.clone();
            }
            ep
        })
        .collect();

    let lines: Vec<MediaPlayLine> = if grouping.lines.is_empty() {
        vec![MediaPlayLine {
            id: "default".to_string(),
            name: default_name.to_string(),
            source_key: Some(format!("netdisk:{provider}")),
            episodes: enriched_episodes,
            headers: None,
            remarks: String::new(),
        }]
    } else {
        grouping
            .lines
            .into_iter()
            .map(|gl| MediaPlayLine {
                id: gl.id,
                name: gl.name,
                source_key: Some(format!("netdisk:{provider}")),
                episodes: gl
                    .indices
                    .into_iter()
                    .filter_map(|idx| enriched_episodes.get(idx).cloned())
                    .collect(),
                headers: None,
                remarks: gl.remarks,
            })
            .collect()
    };

    let active_line_id = lines
        .first()
        .map(|l| l.id.clone())
        .unwrap_or_else(|| "default".to_string());

    UnifiedPlaySession {
        id: session_id,
        source_kind: format!("netdisk:{provider}"),
        source_key: format!("netdisk:{provider}"),
        source_name: default_name.to_string(),
        origin: "vod".to_string(),
        title: title.clone(),
        poster: String::new(),
        backdrop: String::new(),
        year: String::new(),
        overview: String::new(),
        tmdb_id: None,
        media_type,
        vote_average: 0.0,
        search_title: title,
        vod_remarks,
        is_anime: false,
        is_duanju: false,
        share_url: Some(share_url.to_string()),
        passcode: Some(passcode.to_string()),
        share_id: Some(share_id),
        active_line_id,
        lines,
        subtitles,
        headers: None,
        proxy_mode: "stream".to_string(),
    }
}

fn item_matches_fid(item: &Value, target_fid: &str) -> bool {
    ["fid", "fileId", "contentId"].iter().any(|key| {
        item.get(*key)
            .and_then(|v| match v {
                Value::String(s) => Some(s.as_str() == target_fid),
                Value::Number(n) => Some(n.to_string() == target_fid),
                _ => None,
            })
            .unwrap_or(false)
    })
}

// ─── Unified NetDisk Manager (hosts all 7 providers) ─────────────────────────

pub struct NetDiskManager {
    http: Client,
    http_no_redirect: Client,
    db: Arc<Database>,
    quark: Arc<QuarkService>,
    sessions: Arc<Mutex<HashMap<String, CachedNetdiskSession>>>,
    uc_ut_cache: Arc<Mutex<HashMap<String, String>>>,
    tianyi_auth_cache: Arc<Mutex<HashMap<String, (String, Instant)>>>,
    pan123_auth_cache: Arc<Mutex<HashMap<String, (String, Instant)>>>,
}

impl NetDiskManager {
    pub fn new(db: Arc<Database>, quark: Arc<QuarkService>) -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(30))
            .build()?;
        let http_no_redirect = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            http,
            http_no_redirect,
            db,
            quark,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            uc_ut_cache: Arc::new(Mutex::new(HashMap::new())),
            tianyi_auth_cache: Arc::new(Mutex::new(HashMap::new())),
            pan123_auth_cache: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub fn clear_auth_caches(&self) {
        self.uc_ut_cache.lock().clear();
        self.tianyi_auth_cache.lock().clear();
        self.pan123_auth_cache.lock().clear();
    }

    pub fn quark_adapter(&self) -> QuarkProviderAdapter {
        QuarkProviderAdapter {
            quark: self.quark.clone(),
        }
    }

    pub async fn validate_provider(&self, provider: &str, settings: &AppSettings) -> AppResult<String> {
        let p = normalize_provider_alias(provider);
        match p {
            "quark" => self.quark.validate_cookie(&settings.quark.cookie).await,
            "uc" => self.uc_validate(&settings.netdisk.uc.cookie).await,
            "baidu" => self.baidu_validate(&settings.netdisk.baidu.cookie).await,
            "tianyi" => {
                self.tianyi_login(&settings.netdisk.tianyi.account, &settings.netdisk.tianyi.password)
                    .await?;
                Ok("天翼云盘账号登录校验成功".into())
            }
            "pan123" => {
                self.pan123_login(&settings.netdisk.pan123.account, &settings.netdisk.pan123.password)
                    .await?;
                Ok("123 云盘账号登录校验成功".into())
            }
            "cmcc" => {
                let auth = cmcc_normalize_auth(&settings.netdisk.cmcc.authorization)?;
                if cmcc_extract_account(&auth).is_empty() {
                    return Ok("移动云盘 Authorization 格式有效（基础头校验通过）".into());
                }
                Ok("移动云盘 Authorization 校验成功".into())
            }
            "pan115" => {
                let safe = assert_header_safe(&settings.netdisk.pan115.cookie, "115 Cookie")?;
                if !safe.contains("UID=") || !safe.contains("CID=") {
                    return Err(AppError::msg("115 Cookie 缺少必要字段 (UID / CID / SEID)"));
                }
                Ok("115 网盘 Cookie 格式校验通过".into())
            }
            other => Err(AppError::msg(format!("不支持的网盘类型: {other}"))),
        }
    }

    pub async fn open_share(
        &self,
        settings: &AppSettings,
        raw_url_or_text: &str,
        passcode: &str,
        provider_hint: Option<&str>,
        title_hint: Option<&str>,
    ) -> AppResult<UnifiedPlaySession> {
        let detected = detect_netdisk_share(raw_url_or_text, passcode);
        let (provider, share_url, effective_pwd) = match (provider_hint, detected) {
            (_, Some(d)) => (d.provider, d.url, d.passcode),
            (Some(hint), None) => (
                normalize_provider_alias(hint).to_string(),
                raw_url_or_text.trim().to_string(),
                passcode.trim().to_string(),
            ),
            (None, None) => {
                return Err(AppError::msg(
                    "无法识别该网盘分享链接（支持 夸克/UC/百度/天翼/123/移动/115）",
                ));
            }
        };

        if provider == "quark" {
            let info = self
                .quark
                .open_share_session(&settings.quark.cookie, &share_url, &effective_pwd, title_hint)
                .await?;
            return Ok(info.into_unified());
        }

        let cached = match provider.as_str() {
            "uc" => self.uc_open_share(&settings.netdisk, &share_url, &effective_pwd, title_hint).await?,
            "baidu" => self.baidu_open_share(&settings.netdisk, &share_url, &effective_pwd, title_hint).await?,
            "tianyi" => self.tianyi_open_share(&settings.netdisk, &share_url, &effective_pwd, title_hint).await?,
            "pan123" => self.pan123_open_share(&share_url, &effective_pwd, title_hint).await?,
            "cmcc" => self.cmcc_open_share(&settings.netdisk, &share_url, &effective_pwd, title_hint).await?,
            "pan115" => self.pan115_open_share(&share_url, &effective_pwd, title_hint).await?,
            other => return Err(AppError::msg(format!("暂不支持的网盘: {other}"))),
        };

        let unified = cached.unified.clone();
        self.put_session(cached);
        Ok(unified)
    }

    pub async fn get_or_restore_session(
        &self,
        settings: &AppSettings,
        session_id: &str,
    ) -> AppResult<UnifiedPlaySession> {
        if let Some(hit) = self.get_cached_session(session_id) {
            return Ok(hit.unified);
        }
        if let Some(tok) = decode_netdisk_session_id(session_id) {
            let title_opt = (!tok.t.is_empty()).then_some(tok.t.as_str());
            return self
                .open_share(settings, &tok.u, &tok.k, Some(&tok.p), title_opt)
                .await;
        }
        Err(AppError::msg("网盘播放会话已过期，请重新打开分享链接"))
    }

    pub async fn resolve_episode_play(
        &self,
        settings: &AppSettings,
        session_id: &str,
        episode_index: usize,
        file_fid: Option<&str>,
        quality: Option<&str>,
    ) -> AppResult<NetdiskPlayUrlResult> {
        if !session_id.starts_with("nd_") {
            let (_, _, saved_fid) = self
                .quark
                .ensure_episode_saved_with_fid(session_id, episode_index, file_fid, &settings.quark)
                .await?;
            let urls = self
                .quark
                .get_or_refresh_play_urls(
                    session_id,
                    &saved_fid,
                    &settings.quark.cookie,
                    &settings.quark.play_mode,
                    None,
                )
                .await?;
            let picked = quality
                .and_then(|q| urls.iter().find(|u| u.name == q))
                .or_else(|| urls.first())
                .ok_or_else(|| AppError::msg("未获取到夸克播放地址"))?;
            return Ok(NetdiskPlayUrlResult {
                provider: "quark".into(),
                url: picked.url.clone(),
                active_quality: picked.name.clone(),
                qualities: urls
                    .into_iter()
                    .map(|q| NetdiskQualityItem {
                        name: q.name,
                        url: q.url,
                        priority: q.priority,
                    })
                    .collect(),
                headers: None,
                saved_fid: Some(saved_fid),
                use_stream_proxy: false,
            });
        }
        let cached = match self.get_cached_session(session_id) {
            Some(c) => c,
            None => {
                let _ = self.get_or_restore_session(settings, session_id).await?;
                self.get_cached_session(session_id)
                    .ok_or_else(|| AppError::msg("恢复网盘会话失败"))?
            }
        };
        let target_fid = file_fid.map(str::trim).filter(|s| !s.is_empty());
        let item = if let Some(fid) = target_fid {
            cached
                .items
                .iter()
                .find(|it| item_matches_fid(it, fid))
                .or_else(|| cached.items.get(episode_index))
                .ok_or_else(|| AppError::msg(format!("分集索引越界: {episode_index}")))?
        } else {
            cached
                .items
                .get(episode_index)
                .ok_or_else(|| AppError::msg(format!("分集索引越界: {episode_index}")))?
        };

        match cached.provider.as_str() {
            "uc" => {
                self.uc_resolve_play(&settings.netdisk, &cached.meta, item, quality)
                    .await
            }
            "baidu" => {
                self.baidu_resolve_play(&settings.netdisk, &cached.meta, item)
                    .await
            }
            "tianyi" => {
                self.tianyi_resolve_play(&settings.netdisk, &cached.meta, item)
                    .await
            }
            "pan123" => {
                self.pan123_resolve_play(&settings.netdisk, item, quality)
                    .await
            }
            "cmcc" => self.cmcc_resolve_play(&settings.netdisk, item).await,
            "pan115" => self.pan115_resolve_play(&settings.netdisk, item).await,
            other => Err(AppError::msg(format!("不支持的网盘: {other}"))),
        }
    }

    fn cleanup_policy_for(settings: &AppSettings, provider: &str) -> Option<(bool, bool, usize, f64)> {
        match provider {
            "quark" => Some((
                settings.quark.enabled,
                settings.quark.auto_cleanup,
                settings.quark.max_temp_files,
                settings.quark.max_temp_size_gb,
            )),
            "uc" => Some((
                settings.netdisk.uc.enabled,
                settings.netdisk.uc.auto_cleanup,
                settings.netdisk.uc.max_temp_files,
                settings.netdisk.uc.max_temp_size_gb,
            )),
            "baidu" => Some((
                settings.netdisk.baidu.enabled,
                settings.netdisk.baidu.auto_cleanup,
                settings.netdisk.baidu.max_temp_files,
                settings.netdisk.baidu.max_temp_size_gb,
            )),
            "tianyi" => Some((
                settings.netdisk.tianyi.enabled,
                settings.netdisk.tianyi.auto_cleanup,
                settings.netdisk.tianyi.max_temp_files,
                settings.netdisk.tianyi.max_temp_size_gb,
            )),
            "pan123" => Some((
                settings.netdisk.pan123.enabled,
                settings.netdisk.pan123.auto_cleanup,
                settings.netdisk.pan123.max_temp_files,
                settings.netdisk.pan123.max_temp_size_gb,
            )),
            "cmcc" => Some((
                settings.netdisk.cmcc.enabled,
                settings.netdisk.cmcc.auto_cleanup,
                settings.netdisk.cmcc.max_temp_files,
                settings.netdisk.cmcc.max_temp_size_gb,
            )),
            "pan115" => Some((
                settings.netdisk.pan115.enabled,
                settings.netdisk.pan115.auto_cleanup,
                settings.netdisk.pan115.max_temp_files,
                settings.netdisk.pan115.max_temp_size_gb,
            )),
            _ => None,
        }
    }

    pub async fn run_lru_cleanup(
        &self,
        settings: &AppSettings,
        provider: &str,
        keep_saved_fid: Option<&str>,
        force: bool,
    ) -> AppResult<usize> {
        if provider.trim().eq_ignore_ascii_case("all") {
            let mut total = 0usize;
            for &p in ALL_NETDISK_PROVIDERS {
                if let Some((enabled, auto_cleanup, _, _)) = Self::cleanup_policy_for(settings, p) {
                    if !force && (!enabled || !auto_cleanup) {
                        continue;
                    }
                    total += self
                        .run_lru_cleanup_single(settings, p, keep_saved_fid, force)
                        .await
                        .unwrap_or(0);
                }
            }
            return Ok(total);
        }
        let canonical = normalize_provider_alias(provider);
        self.run_lru_cleanup_single(settings, canonical, keep_saved_fid, force)
            .await
    }

    async fn run_lru_cleanup_single(
        &self,
        settings: &AppSettings,
        canonical: &str,
        keep_saved_fid: Option<&str>,
        force: bool,
    ) -> AppResult<usize> {
        if canonical == "quark" {
            return self
                .quark
                .run_lru_cleanup_with_force(&settings.quark, keep_saved_fid, force)
                .await;
        }
        let Some((_, auto_cleanup, raw_max_files, raw_max_gb)) =
            Self::cleanup_policy_for(settings, canonical)
        else {
            return Ok(0);
        };
        if !force && !auto_cleanup {
            return Ok(0);
        }
        let records = self.db.list_netdisk_saved_files(Some(canonical))?;
        let max_files = raw_max_files.max(1);
        let max_bytes = (raw_max_gb.max(1.0) * 1024.0 * 1024.0 * 1024.0) as u64;
        let mut total_size: u64 = records.iter().map(|r| r.size).sum();
        let mut count = records.len();
        let mut to_delete = Vec::new();
        for rec in records {
            if count <= max_files && total_size <= max_bytes {
                break;
            }
            if keep_saved_fid == Some(rec.saved_fid.as_str()) {
                continue;
            }
            to_delete.push(rec.saved_fid);
            count = count.saturating_sub(1);
            total_size = total_size.saturating_sub(rec.size);
        }
        if to_delete.is_empty() {
            return Ok(0);
        }
        self.delete_temp_files(settings, canonical, &to_delete).await
    }

    pub async fn run_uc_lru_cleanup(
        &self,
        settings: &NetdiskSettings,
        keep_saved_fid: Option<&str>,
    ) -> AppResult<usize> {
        let cfg = &settings.uc;
        if !cfg.auto_cleanup || cfg.cookie.trim().is_empty() {
            return Ok(0);
        }
        let records = self.db.list_netdisk_saved_files(Some("uc"))?;
        let max_files = cfg.max_temp_files.max(1);
        let max_bytes = (cfg.max_temp_size_gb.max(1.0) * 1024.0 * 1024.0 * 1024.0) as u64;
        let mut total_size: u64 = records.iter().map(|r| r.size).sum();
        let mut count = records.len();
        let mut to_delete = Vec::new();
        for rec in records {
            if count <= max_files && total_size <= max_bytes {
                break;
            }
            if keep_saved_fid == Some(rec.saved_fid.as_str()) {
                continue;
            }
            to_delete.push(rec.saved_fid);
            count = count.saturating_sub(1);
            total_size = total_size.saturating_sub(rec.size);
        }
        if to_delete.is_empty() {
            return Ok(0);
        }
        self.uc_delete_drive_files(&cfg.cookie, &to_delete).await
    }

    pub async fn delete_temp_files(
        &self,
        settings: &AppSettings,
        provider: &str,
        saved_fids: &[String],
    ) -> AppResult<usize> {
        if saved_fids.is_empty() {
            return Ok(0);
        }
        match normalize_provider_alias(provider) {
            "quark" => self.quark.delete_drive_files(&settings.quark.cookie, saved_fids).await,
            "uc" => self.uc_delete_drive_files(&settings.netdisk.uc.cookie, saved_fids).await,
            "baidu" => self.baidu_delete_drive_files(&settings.netdisk.baidu.cookie, saved_fids).await,
            "tianyi" => {
                self.tianyi_delete_drive_files(
                    &settings.netdisk.tianyi.account,
                    &settings.netdisk.tianyi.password,
                    saved_fids,
                )
                .await
            }
            "pan123" => {
                self.pan123_delete_drive_files(
                    &settings.netdisk.pan123.account,
                    &settings.netdisk.pan123.password,
                    saved_fids,
                )
                .await
            }
            "cmcc" => {
                self.cmcc_delete_drive_files(&settings.netdisk.cmcc.authorization, saved_fids)
                    .await
            }
            "pan115" => {
                self.pan115_delete_drive_files(&settings.netdisk.pan115.cookie, saved_fids)
                    .await
            }
            other => {
                let mut n = 0;
                for fid in saved_fids {
                    if self.db.delete_netdisk_saved_file(other, fid).is_ok() {
                        n += 1;
                    }
                }
                Ok(n)
            }
        }
    }

    async fn baidu_delete_drive_files(&self, cookie: &str, fids: &[String]) -> AppResult<usize> {
        let safe = assert_header_safe(cookie, "百度网盘 Cookie").unwrap_or_default();
        if !safe.is_empty() {
            let records = self.db.list_netdisk_saved_files(Some("baidu")).unwrap_or_default();
            let by_fid: HashMap<&str, &NetdiskSavedFileRecord> = records
                .iter()
                .map(|r| (r.saved_fid.as_str(), r))
                .collect();
            let paths: Vec<String> = fids
                .iter()
                .filter_map(|fid| {
                    if fid.starts_with('/') {
                        return Some(fid.clone());
                    }
                    by_fid.get(fid.as_str()).and_then(|rec| {
                        let folder = rec.folder_path.trim().trim_end_matches('/');
                        let name = rec.file_name.trim().trim_start_matches('/');
                        if !folder.is_empty() && !name.is_empty() {
                            Some(format!("{folder}/{name}"))
                        } else {
                            None
                        }
                    })
                })
                .collect();
            if !paths.is_empty() {
                if let Ok(filelist_json) = serde_json::to_string(&paths) {
                    let _ = self
                        .http
                        .post("https://pan.baidu.com/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1&app_id=250528&clienttype=0")
                        .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
                        .header(REFERER, "https://pan.baidu.com/disk/main")
                        .header(COOKIE, &safe)
                        .form(&[("filelist", filelist_json.as_str())])
                        .send()
                        .await;
                }
            }
        }
        let mut removed = 0;
        for fid in fids {
            if self.db.delete_netdisk_saved_file("baidu", fid).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    async fn tianyi_delete_drive_files(
        &self,
        account: &str,
        password: &str,
        fids: &[String],
    ) -> AppResult<usize> {
        if !account.trim().is_empty() && !password.trim().is_empty() {
            if let Ok(cookie) = self.tianyi_login(account, password).await {
                let records = self.db.list_netdisk_saved_files(Some("tianyi")).unwrap_or_default();
                let by_fid: HashMap<&str, &NetdiskSavedFileRecord> = records
                    .iter()
                    .map(|r| (r.saved_fid.as_str(), r))
                    .collect();
                let task_infos: Vec<Value> = fids
                    .iter()
                    .map(|fid| {
                        let name = by_fid
                            .get(fid.as_str())
                            .map(|r| r.file_name.as_str())
                            .unwrap_or("");
                        json!({ "fileId": fid, "fileName": name, "isFolder": 0 })
                    })
                    .collect();
                if let Ok(infos_str) = serde_json::to_string(&task_infos) {
                    let _ = self
                        .http
                        .post("https://cloud.189.cn/api/open/batch/createBatchTask.action")
                        .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
                        .header(COOKIE, &cookie)
                        .form(&[
                            ("type", "DELETE"),
                            ("taskInfos", infos_str.as_str()),
                            ("targetFolderId", ""),
                        ])
                        .send()
                        .await;
                }
            }
        }
        let mut removed = 0;
        for fid in fids {
            if self.db.delete_netdisk_saved_file("tianyi", fid).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    async fn pan123_delete_drive_files(
        &self,
        account: &str,
        password: &str,
        fids: &[String],
    ) -> AppResult<usize> {
        if !account.trim().is_empty() && !password.trim().is_empty() {
            if let Ok(token) = self.pan123_login(account, password).await {
                let trash_list: Vec<Value> = fids
                    .iter()
                    .filter_map(|fid| fid.parse::<i64>().ok())
                    .map(|id| json!({ "FileId": id }))
                    .collect();
                if !trash_list.is_empty() {
                    let _ = self
                        .http
                        .post("https://www.123684.com/b/api/file/trash")
                        .bearer_auth(&token)
                        .header("platform", "android")
                        .json(&json!({
                            "driveId": 0,
                            "fileTrashInfoList": trash_list,
                            "operation": true,
                        }))
                        .send()
                        .await;
                }
            }
        }
        let mut removed = 0;
        for fid in fids {
            if self.db.delete_netdisk_saved_file("pan123", fid).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    async fn cmcc_delete_drive_files(&self, authorization: &str, fids: &[String]) -> AppResult<usize> {
        if !authorization.trim().is_empty() {
            if let Ok(auth) = cmcc_normalize_auth(authorization) {
                let _ = self
                    .http
                    .post("https://personal-kd-njs.yun.139.com/hcy/file/batchTrash")
                    .header(reqwest::header::AUTHORIZATION, &auth)
                    .header(reqwest::header::ORIGIN, "https://yun.139.com")
                    .header(REFERER, "https://yun.139.com/")
                    .json(&json!({ "fileIds": fids }))
                    .send()
                    .await;
            }
        }
        let mut removed = 0;
        for fid in fids {
            if self.db.delete_netdisk_saved_file("cmcc", fid).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    async fn pan115_delete_drive_files(&self, cookie: &str, fids: &[String]) -> AppResult<usize> {
        let safe = assert_header_safe(cookie, "115 Cookie").unwrap_or_default();
        if !safe.is_empty() {
            let form_fields: Vec<(String, String)> = fids
                .iter()
                .enumerate()
                .map(|(i, fid)| (format!("fid[{i}]"), fid.clone()))
                .collect();
            let _ = self
                .http
                .post("https://webapi.115.com/rb/delete")
                .header(COOKIE, &safe)
                .header(REFERER, "https://115.com/")
                .form(&form_fields)
                .send()
                .await;
        }
        let mut removed = 0;
        for fid in fids {
            if self.db.delete_netdisk_saved_file("pan115", fid).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    fn put_session(&self, sess: CachedNetdiskSession) {
        let mut guard = self.sessions.lock();
        if guard.len() > 64 {
            guard.retain(|_, v| v.cached_at.elapsed() < SESSION_TTL);
        }
        guard.insert(sess.unified.id.clone(), sess);
    }

    fn get_cached_session(&self, id: &str) -> Option<CachedNetdiskSession> {
        let guard = self.sessions.lock();
        guard
            .get(id)
            .filter(|s| s.cached_at.elapsed() < SESSION_TTL)
            .cloned()
    }

    // ═════════════════════════════════════════════════════════════════════════
    // T4.2: UC Netdisk (pc-api.uc.cn + open-api-drive.uc.cn)
    // ═════════════════════════════════════════════════════════════════════════

    fn uc_headers(cookie: &str) -> AppResult<HeaderMap> {
        let safe = assert_header_safe(cookie, "UC Cookie")?;
        let mut h = HeaderMap::new();
        h.insert(reqwest::header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        h.insert(COOKIE, HeaderValue::from_str(&safe).map_err(|e| AppError::msg(e.to_string()))?);
        h.insert(REFERER, HeaderValue::from_static("https://drive.uc.cn"));
        h.insert(
            USER_AGENT,
            HeaderValue::from_static("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch"),
        );
        Ok(h)
    }

    fn uc_play_headers(cookie: &str) -> MediaHttpHeaders {
        let keep = ["_UP_A4A_11_", "tfstk", "__uid", "__pus", "__kp", "__puus"];
        let filtered = cookie
            .split(';')
            .map(str::trim)
            .filter(|item| keep.iter().any(|k| item.contains(k)))
            .collect::<Vec<_>>()
            .join("; ");
        MediaHttpHeaders {
            user_agent: Some("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/1.8.6 Chrome/100.0.4896.160 Electron/18.3.5.16-b62cf9c50d Safari/537.36 Channel/ucpan_other_ch".into()),
            referer: Some("https://drive.uc.cn/".into()),
            origin: None,
            cookie: Some(if filtered.is_empty() { cookie.to_string() } else { filtered }),
            extra: HashMap::new(),
        }
    }

    fn uc_api_url(path: &str, ut: &str, extra_query: &str) -> String {
        let base = "https://pc-api.uc.cn/1/clouddrive";
        let prefix = if ut.is_empty() {
            "pr=UCBrowser&fr=pc&sys=darwin&ve=1.8.6".to_string()
        } else {
            let enc: String = url::form_urlencoded::byte_serialize(ut.as_bytes()).collect();
            format!("pr=UCBrowser&fr=pc&sys=darwin&ve=1.8.6&ut={enc}")
        };
        if extra_query.is_empty() {
            format!("{base}{path}?{prefix}")
        } else {
            format!("{base}{path}?{prefix}&{extra_query}")
        }
    }

    async fn uc_resolve_ut(&self, cookie: &str) -> String {
        if let Some(hit) = self.uc_ut_cache.lock().get(cookie).cloned() {
            return hit;
        }
        let mut ut = String::new();
        if let Ok(resp) = self.http.get("https://pc-api.uc.cn/1/clouddrive/file").send().await {
            if resp.status().is_success() {
                ut = resp.text().await.unwrap_or_default().trim().to_string();
            }
        }
        if ut.is_empty() {
            if let Ok(h) = Self::uc_headers(cookie) {
                if let Ok(resp) = self
                    .http
                    .get("https://pc-api.uc.cn/1/clouddrive/file")
                    .headers(h)
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        ut = resp.text().await.unwrap_or_default().trim().to_string();
                    }
                }
            }
        }
        if !ut.is_empty() {
            let mut guard = self.uc_ut_cache.lock();
            if guard.len() >= 16 {
                guard.clear();
            }
            guard.insert(cookie.to_string(), ut.clone());
        }
        ut
    }

    async fn uc_validate(&self, cookie: &str) -> AppResult<String> {
        let safe = assert_header_safe(cookie, "UC Cookie")?;
        if safe.is_empty() {
            return Err(AppError::msg("请先填写 UC 网盘 Cookie"));
        }
        let ut = self.uc_resolve_ut(&safe).await;
        let url = Self::uc_api_url("/file/sort", &ut, "pdir_fid=0&_page=1&_size=10&_fetch_total=1");
        let resp = self.http.get(&url).headers(Self::uc_headers(&safe)?).send().await?;
        let data: Value = resp.json().await.map_err(|_| AppError::msg("UC 接口返回异常"))?;
        uc_ensure_ok(&data, "UC Cookie 校验失败")?;
        Ok("UC 网盘 Cookie 有效".into())
    }

    async fn uc_open_share(
        &self,
        nd: &NetdiskSettings,
        share_url: &str,
        passcode: &str,
        title_hint: Option<&str>,
    ) -> AppResult<CachedNetdiskSession> {
        let cookie = assert_header_safe(&nd.uc.cookie, "UC Cookie")?;
        if cookie.is_empty() {
            return Err(AppError::msg("UC 网盘未配置 Cookie，请先在设置页填写"));
        }
        let pwd_id = parse_uc_share_id(share_url)?;
        let ut = self.uc_resolve_ut(&cookie).await;
        let headers = Self::uc_headers(&cookie)?;

        let tok_url = Self::uc_api_url("/share/sharepage/token", &ut, "");
        let tok_resp = self
            .http
            .post(&tok_url)
            .headers(headers.clone())
            .json(&json!({ "pwd_id": pwd_id, "passcode": passcode }))
            .send()
            .await?;
        let tok_data: Value = tok_resp.json().await.map_err(|_| AppError::msg("UC 分享口令解析失败"))?;
        uc_ensure_ok(&tok_data, "获取 UC 分享 token 失败")?;
        let stoken = tok_data
            .pointer("/data/stoken")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if stoken.is_empty() {
            return Err(AppError::msg("UC 分享 token 为空，请检查提取码或链接是否失效"));
        }
        let share_title = title_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                tok_data
                    .pointer("/data/title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| format!("UC 分享 {pwd_id}"));

        // Iterative DFS to list share videos & subtitles
        let mut stack = vec![("0".to_string(), String::new())];
        let mut pairs: Vec<(MediaEpisodeItem, Value)> = Vec::new();
        let mut subs: Vec<(String, MediaSubtitleItem)> = Vec::new();
        let mut visited = 0usize;

        while let Some((pdir, folder)) = stack.pop() {
            if visited > 150 {
                break;
            }
            visited += 1;
            let mut page = 1usize;
            loop {
                let enc_st: String = url::form_urlencoded::byte_serialize(stoken.as_bytes()).collect();
                let q = format!(
                    "pwd_id={pwd_id}&stoken={enc_st}&pdir_fid={pdir}&force=0&_page={page}&_size=100&_fetch_banner=0&_fetch_share=0&_fetch_total=1&_sort=file_type:asc,file_name:asc"
                );
                let url = Self::uc_api_url("/share/sharepage/detail", &ut, &q);
                let resp = self.http.get(&url).headers(headers.clone()).send().await?;
                let data: Value = resp.json().await.unwrap_or(Value::Null);
                let list = data
                    .pointer("/data/list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if list.is_empty() {
                    break;
                }
                for it in &list {
                    let is_dir = it.get("dir").and_then(Value::as_bool).unwrap_or(false);
                    let fid = it.get("fid").and_then(Value::as_str).unwrap_or("").to_string();
                    let name = it.get("file_name").and_then(Value::as_str).unwrap_or("").to_string();
                    let size = it.get("size").and_then(Value::as_u64).unwrap_or(0);
                    let ftok = it.get("share_fid_token").and_then(Value::as_str).unwrap_or("").to_string();
                    if fid.is_empty() || name.is_empty() {
                        continue;
                    }
                    if is_dir {
                        let next_path = if folder.is_empty() {
                            name
                        } else {
                            format!("{folder}/{name}")
                        };
                        stack.push((fid, next_path));
                    } else if is_video_file(&name) && (size == 0 || size >= 5 * 1024 * 1024) {
                        let ep = build_episode_item(fid.clone(), name.clone(), size, folder.clone());
                        pairs.push((
                            ep,
                            json!({
                                "fid": fid,
                                "name": name,
                                "size": size,
                                "shareFidToken": ftok,
                                "pdirFid": pdir,
                            }),
                        ));
                    } else if is_subtitle_file(&name) {
                        let fmt = name
                            .rsplit_once('.')
                            .map(|(_, e)| e.to_ascii_lowercase());
                        subs.push((
                            pdir.clone(),
                            MediaSubtitleItem {
                                id: fid.clone(),
                                name,
                                url_or_path: String::new(),
                                is_local: false,
                                lang: None,
                                format: fmt,
                                size: Some(size),
                                matched_episode_id: None,
                                share_fid: Some(fid),
                            },
                        ));
                    }
                }
                if list.len() < 100 || page >= 20 {
                    break;
                }
                page += 1;
            }
        }

        if pairs.is_empty() {
            return Err(AppError::msg("UC 网盘分享中没有可播放的视频文件"));
        }
        let (episodes, items) = sort_episodes_with_meta(pairs);
        let candidates: Vec<VideoMatchCandidate> = episodes
            .iter()
            .zip(items.iter())
            .map(|(ep, meta)| VideoMatchCandidate {
                fid: ep.id.clone(),
                name: ep.name.clone(),
                pdir: meta["pdirFid"].as_str().unwrap_or("").to_string(),
                season: ep.season,
                episode: ep.episode,
            })
            .collect();
        let matched_subs: Vec<MediaSubtitleItem> = subs
            .into_iter()
            .map(|(sub_pdir, mut item)| {
                item.matched_episode_id =
                    match_subtitle_to_video(&item.name, &sub_pdir, &candidates)
                        .map(ToString::to_string);
                item
            })
            .collect();
        let session_id = encode_netdisk_session_id("uc", share_url, passcode, &share_title);
        let unified = make_unified_session(NetdiskSessionInit {
            provider: "uc",
            session_id,
            share_url,
            passcode,
            share_id: pwd_id.clone(),
            title: share_title.clone(),
            episodes,
            subtitles: matched_subs,
        });
        Ok(CachedNetdiskSession {
            provider: "uc".into(),
            share_url: share_url.to_string(),
            passcode: passcode.to_string(),
            unified,
            meta: json!({ "pwdId": pwd_id, "stoken": stoken, "title": share_title }),
            items,
            cached_at: Instant::now(),
        })
    }

    async fn uc_ensure_dir(&self, cookie: &str, ut: &str, path: &str) -> AppResult<String> {
        let headers = Self::uc_headers(cookie)?;
        let mut cur_fid = "0".to_string();
        for seg in path.split('/').map(str::trim).filter(|s| !s.is_empty()) {
            let list_url = Self::uc_api_url(
                "/file/sort",
                ut,
                &format!("pdir_fid={cur_fid}&_page=1&_size=200&_fetch_total=1"),
            );
            let resp = self.http.get(&list_url).headers(headers.clone()).send().await?;
            let data: Value = resp.json().await.unwrap_or(Value::Null);
            let found = data
                .pointer("/data/list")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter().find(|it| {
                        it.get("dir").and_then(Value::as_bool).unwrap_or(false)
                            && it.get("file_name").and_then(Value::as_str) == Some(seg)
                    })
                })
                .and_then(|it| it.get("fid").and_then(Value::as_str))
                .map(ToString::to_string);
            if let Some(fid) = found {
                cur_fid = fid;
                continue;
            }
            let mk_url = Self::uc_api_url("/file", ut, "");
            let mk_resp = self
                .http
                .post(&mk_url)
                .headers(headers.clone())
                .json(&json!({
                    "pdir_fid": cur_fid,
                    "file_name": seg,
                    "dir_path": "",
                    "dir_init_lock": false
                }))
                .send()
                .await?;
            let mk_data: Value = mk_resp.json().await.unwrap_or(Value::Null);
            uc_ensure_ok(&mk_data, &format!("创建 UC 目录失败: {seg}"))?;
            cur_fid = mk_data
                .pointer("/data/fid")
                .and_then(Value::as_str)
                .ok_or_else(|| AppError::msg("UC 创建目录未返回 fid"))?
                .to_string();
        }
        Ok(cur_fid)
    }

    async fn uc_resolve_play(
        &self,
        nd: &NetdiskSettings,
        meta: &Value,
        item: &Value,
        quality: Option<&str>,
    ) -> AppResult<NetdiskPlayUrlResult> {
        let cookie = assert_header_safe(&nd.uc.cookie, "UC Cookie")?;
        let token = nd.uc.token.trim();
        let pwd_id = meta.get("pwdId").and_then(Value::as_str).unwrap_or("");
        let stoken = meta.get("stoken").and_then(Value::as_str).unwrap_or("");
        let orig_fid = item.get("fid").and_then(Value::as_str).unwrap_or("");
        let ftok = item.get("shareFidToken").and_then(Value::as_str).unwrap_or("");
        let file_name = item.get("name").and_then(Value::as_str).unwrap_or("");
        let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);

        let ut = self.uc_resolve_ut(&cookie).await;
        let headers = Self::uc_headers(&cookie)?;

        // Check existing ledger first (lazy transfer deduplication)
        let saved_fid = if let Some(existing) = self.db.find_netdisk_saved_file("uc", pwd_id, orig_fid)? {
            let _ = self.db.touch_netdisk_saved_file("uc", &existing.saved_fid);
            existing.saved_fid
        } else {
            let root = if nd.uc.save_path.trim().is_empty() {
                "/PrismPlay_Temp"
            } else {
                nd.uc.save_path.trim()
            };
            let folder_path = format!("{root}/uc_{pwd_id}");
            let folder_fid = self
                .uc_ensure_dir(&cookie, &ut, &folder_path)
                .await?;
            let save_url = Self::uc_api_url("/share/sharepage/save", &ut, "");
            let save_resp = self
                .http
                .post(&save_url)
                .headers(headers.clone())
                .json(&json!({
                    "pwd_id": pwd_id,
                    "stoken": stoken,
                    "pdir_fid": "0",
                    "to_pdir_fid": folder_fid,
                    "scene": "link",
                    "filelist": [orig_fid],
                    "fid_list": [orig_fid],
                    "fid_token_list": [ftok],
                    "share_fid_token_list": [ftok],
                }))
                .send()
                .await?;
            let save_data: Value = save_resp.json().await.map_err(|_| AppError::msg("UC 转存响应异常"))?;
            uc_ensure_ok(&save_data, "提交 UC 转存任务失败")?;
            let task_id = save_data
                .pointer("/data/task_id")
                .and_then(Value::as_str)
                .ok_or_else(|| AppError::msg("UC 转存未返回 task_id"))?;

            let mut resolved_fid = String::new();
            for retry_idx in 0..25usize {
                let q = format!("task_id={task_id}&retry_index={retry_idx}");
                let t_url = Self::uc_api_url("/task", &ut, &q);
                let t_resp = self.http.get(&t_url).headers(headers.clone()).send().await?;
                let t_data: Value = t_resp.json().await.unwrap_or(Value::Null);
                uc_ensure_ok(&t_data, "查询 UC 转存状态失败")?;
                if let Some(first) = t_data
                    .pointer("/data/save_as/save_as_top_fids/0")
                    .and_then(Value::as_str)
                {
                    resolved_fid = first.to_string();
                    break;
                }
                let st = t_data.pointer("/data/status").and_then(Value::as_i64).unwrap_or(0);
                if st == -1 {
                    return Err(AppError::msg("UC 转存任务失败"));
                }
                if st == 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(900)).await;
            }
            if resolved_fid.is_empty() {
                return Err(AppError::msg("UC 转存超时，未获取到文件 fid"));
            }
            let now = Utc::now().timestamp();
            let _ = self.db.upsert_netdisk_saved_file(&NetdiskSavedFileRecord {
                provider: "uc".into(),
                saved_fid: resolved_fid.clone(),
                share_id: pwd_id.to_string(),
                orig_fid: orig_fid.to_string(),
                file_name: file_name.to_string(),
                size,
                folder_fid,
                folder_path,
                last_accessed_at: now,
                created_at: now,
            });
            resolved_fid
        };

        let mut qualities: Vec<(NetdiskQualityItem, bool)> = Vec::new(); // (item, needs_cookie_headers)

        // Optional OpenAPI TV streaming token (fast unthrottled original quality)
        if !token.is_empty() {
            let ts = format!("{}000", Utc::now().timestamp());
            let dev_id = md5_hex(ts.as_bytes())[..16].to_string();
            let req_id = md5_hex(format!("{dev_id}{ts}").as_bytes())[..16].to_string();
            let x_pan_token = sha256_hex(
                format!("GET&/file&{ts}&l3srvtd7p42l0d0x1u8d7yc8ye9kki4d").as_bytes(),
            );
            let mut open_url = url::Url::parse("https://open-api-drive.uc.cn/file").unwrap();
            open_url
                .query_pairs_mut()
                .append_pair("req_id", &req_id)
                .append_pair("access_token", token)
                .append_pair("app_ver", "1.6.8")
                .append_pair("device_id", &dev_id)
                .append_pair("device_brand", "Xiaomi")
                .append_pair("platform", "tv")
                .append_pair("channel", "UCTVOFFICIALWEB")
                .append_pair("method", "streaming")
                .append_pair("group_by", "source")
                .append_pair("fid", &saved_fid)
                .append_pair("resolution", "low,normal,high,super,2k,4k")
                .append_pair("support", "dolby_vision");
            if let Ok(r) = self
                .http
                .get(open_url)
                .header(USER_AGENT, "Mozilla/5.0 (Linux; Android 9) AppleWebKit/533.1 Mobile Safari/533.1")
                .header("x-pan-tm", &ts)
                .header("x-pan-token", &x_pan_token)
                .header("x-pan-client-id", "5acf882d27b74502b7040b0c65519aa7")
                .send()
                .await
            {
                if let Ok(d) = r.json::<Value>().await {
                    if let Some(arr) = d.pointer("/data/video_info").and_then(Value::as_array) {
                        if let Some(u) = arr
                            .iter()
                            .find(|v| v.get("accessable").and_then(Value::as_bool).unwrap_or(false))
                            .and_then(|v| v.get("url").and_then(Value::as_str))
                        {
                            qualities.push((
                                NetdiskQualityItem {
                                    name: "原画 (TV)".into(),
                                    url: u.to_string(),
                                    priority: 10000,
                                },
                                false,
                            ));
                        }
                    }
                }
            }
        }

        // Direct download URL
        let dl_url = Self::uc_api_url("/file/download", &ut, "");
        if let Ok(r) = self
            .http
            .post(&dl_url)
            .headers(headers.clone())
            .json(&json!({ "fids": [&saved_fid] }))
            .send()
            .await
        {
            if let Ok(d) = r.json::<Value>().await {
                if let Some(u) = d.pointer("/data/0/download_url").and_then(Value::as_str) {
                    qualities.push((
                        NetdiskQualityItem {
                            name: "原画".into(),
                            url: u.to_string(),
                            priority: 9999,
                        },
                        true,
                    ));
                }
            }
        }

        // Transcode fallback qualities
        let play_url = Self::uc_api_url("/file/v2/play", &ut, "");
        if let Ok(r) = self
            .http
            .post(&play_url)
            .headers(headers)
            .json(&json!({
                "fid": &saved_fid,
                "resolutions": "normal,low,high,super,2k,4k",
                "supports": "fmp4",
            }))
            .send()
            .await
        {
            if let Ok(d) = r.json::<Value>().await {
                if let Some(arr) = d.pointer("/data/video_list").and_then(Value::as_array) {
                    for v in arr {
                        let res = v.pointer("/video_info/resoultion").and_then(Value::as_str).unwrap_or("");
                        let u = v.pointer("/video_info/url").and_then(Value::as_str).unwrap_or("");
                        let prio = v.pointer("/video_info/width").and_then(Value::as_i64).unwrap_or(0) as i32;
                        if !res.is_empty() && !u.is_empty() {
                            let label = match res {
                                "FOUR_K" => "4K",
                                "SUPER" => "超清",
                                "HIGH" => "高清",
                                "NORMAL" => "流畅",
                                "LOW" => "低清",
                                other => other,
                            };
                            qualities.push((
                                NetdiskQualityItem {
                                    name: label.to_string(),
                                    url: u.to_string(),
                                    priority: prio,
                                },
                                true,
                            ));
                        }
                    }
                }
            }
        }

        qualities.sort_by_key(|a| std::cmp::Reverse(a.0.priority));
        let (picked, needs_headers) = quality
            .and_then(|q| qualities.iter().find(|(it, _)| it.name == q))
            .or_else(|| qualities.first())
            .cloned()
            .ok_or_else(|| AppError::msg("未获取到 UC 网盘播放地址"))?;

        let _ = self.run_uc_lru_cleanup(nd, Some(&saved_fid)).await;

        Ok(NetdiskPlayUrlResult {
            provider: "uc".into(),
            url: picked.url,
            active_quality: picked.name,
            qualities: qualities.into_iter().map(|(q, _)| q).collect(),
            headers: needs_headers.then(|| Self::uc_play_headers(&cookie)),
            saved_fid: Some(saved_fid),
            use_stream_proxy: needs_headers,
        })
    }

    async fn uc_delete_drive_files(&self, cookie: &str, fids: &[String]) -> AppResult<usize> {
        if fids.is_empty() {
            return Ok(0);
        }
        let safe = assert_header_safe(cookie, "UC Cookie")?;
        if !safe.is_empty() {
            let ut = self.uc_resolve_ut(&safe).await;
            let url = Self::uc_api_url("/file/delete", &ut, "");
            let _ = self
                .http
                .post(&url)
                .headers(Self::uc_headers(&safe)?)
                .json(&json!({ "action_type": 2, "filelist": fids, "exclude_fids": [] }))
                .send()
                .await;
        }
        let mut removed = 0;
        for fid in fids {
            if self.db.delete_netdisk_saved_file("uc", fid).is_ok() {
                removed += 1;
            }
        }
        Ok(removed)
    }

    // ═════════════════════════════════════════════════════════════════════════
    // T4.3: Baidu Netdisk (pan.baidu.com DLNA SHA-1 direct link)
    // ═════════════════════════════════════════════════════════════════════════

    async fn baidu_get_uid(&self, cookie: &str) -> Option<String> {
        let resp = self
            .http
            .get("https://mbd.baidu.com/userx/v1/info/get?appname=baiduboxapp&fields=%5B%22uid%22%5D&lang=zh-cn")
            .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
            .header(COOKIE, cookie)
            .send()
            .await
            .ok()?;
        let data: Value = resp.json().await.ok()?;
        data.pointer("/data/fields/uid")
            .and_then(Value::as_str)
            .map(ToString::to_string)
    }

    async fn baidu_validate(&self, cookie: &str) -> AppResult<String> {
        let safe = assert_header_safe(cookie, "百度网盘 Cookie")?;
        if !safe.contains("BDUSS=") {
            return Err(AppError::msg("百度网盘 Cookie 缺少 BDUSS 字段"));
        }
        let uid = self
            .baidu_get_uid(&safe)
            .await
            .ok_or_else(|| AppError::msg("无法通过该 Cookie 获取百度账号 UID，请检查是否失效"))?;
        Ok(format!("百度网盘 Cookie 有效 (UID: {uid})"))
    }

    async fn baidu_open_share(
        &self,
        nd: &NetdiskSettings,
        share_url: &str,
        passcode: &str,
        title_hint: Option<&str>,
    ) -> AppResult<CachedNetdiskSession> {
        let safe_cookie = assert_header_safe(&nd.baidu.cookie, "百度网盘 Cookie")?;
        if safe_cookie.is_empty() {
            return Err(AppError::msg("百度网盘未配置 Cookie，请先在设置页填写"));
        }
        let (share_id, pwd) = parse_baidu_share_url(share_url, passcode)?;

        let verify_url = format!(
            "https://pan.baidu.com/share/verify?t={}&surl={}",
            Utc::now().timestamp_millis(),
            share_id
        );
        let v_resp = self
            .http
            .post(&verify_url)
            .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
            .header(REFERER, "https://pan.baidu.com")
            .header(COOKIE, &safe_cookie)
            .form(&[("pwd", pwd.as_str())])
            .send()
            .await?;
        let v_data: Value = v_resp.json().await.map_err(|_| AppError::msg("百度分享验证返回异常"))?;
        let randsk = v_data.get("randsk").and_then(Value::as_str).unwrap_or("").to_string();
        if v_data.get("errno").and_then(Value::as_i64).unwrap_or(-1) != 0 && !pwd.is_empty() {
            let msg = v_data
                .get("show_msg")
                .or_else(|| v_data.get("errmsg"))
                .and_then(Value::as_str)
                .unwrap_or("验证百度网盘分享失败");
            return Err(AppError::msg(msg));
        }
        let session_cookie = if randsk.is_empty() {
            safe_cookie.clone()
        } else {
            merge_cookie_field(&safe_cookie, "BDCLND", &randsk)
        };

        let root_resp = self
            .http
            .get("https://pan.baidu.com/share/list")
            .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
            .header(REFERER, "https://pan.baidu.com")
            .header(COOKIE, &session_cookie)
            .query(&[("shorturl", share_id.as_str()), ("root", "1"), ("page", "1"), ("num", "100")])
            .send()
            .await?;
        let root_data: Value = root_resp.json().await.map_err(|_| AppError::msg("获取百度分享列表失败"))?;
        if root_data.get("errno").and_then(Value::as_i64).unwrap_or(-1) != 0 {
            let msg = root_data
                .get("show_msg")
                .or_else(|| root_data.get("errmsg"))
                .and_then(Value::as_str)
                .unwrap_or("获取百度网盘文件列表失败");
            return Err(AppError::msg(msg));
        }
        let uk = value_to_id(root_data.get("uk").or_else(|| root_data.get("share_uk")));
        let shareid_num = value_to_id(root_data.get("share_id").or_else(|| v_data.get("share_id")));

        let mut pairs: Vec<(MediaEpisodeItem, Value)> = Vec::new();
        let mut stack: Vec<(Vec<Value>, String)> = vec![(
            root_data
                .get("list")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            String::new(),
        )];
        let mut visited_dirs = 0usize;

        while let Some((list, parent)) = stack.pop() {
            for it in list {
                let is_dir = it.get("isdir").and_then(Value::as_i64).unwrap_or(0) == 1
                    || it.get("isdir").and_then(Value::as_str) == Some("1");
                let name = it.get("server_filename").and_then(Value::as_str).unwrap_or("").to_string();
                let fs_id = value_to_id(it.get("fs_id"));
                let size = it.get("size").and_then(Value::as_u64).unwrap_or(0);
                if is_dir && visited_dirs < 80 {
                    visited_dirs += 1;
                    let dir_path = format!("{parent}/{name}");
                    let share_dir = format!("/sharelink{shareid_num}-{fs_id}{dir_path}");
                    if let Ok(r) = self
                        .http
                        .get("https://pan.baidu.com/share/list")
                        .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36")
                        .header(REFERER, "https://pan.baidu.com")
                        .header(COOKIE, &session_cookie)
                        .query(&[
                            ("sekey", randsk.as_str()),
                            ("uk", uk.as_str()),
                            ("shareid", shareid_num.as_str()),
                            ("page", "1"),
                            ("num", "100"),
                            ("dir", share_dir.as_str()),
                        ])
                        .send()
                        .await
                    {
                        if let Ok(d) = r.json::<Value>().await {
                            if let Some(sub) = d.get("list").and_then(Value::as_array) {
                                stack.push((sub.clone(), dir_path));
                            }
                        }
                    }
                } else if is_video_file(&name) && !fs_id.is_empty() {
                    let ep = build_episode_item(fs_id.clone(), name.clone(), size, parent.clone());
                    pairs.push((ep, json!({ "fid": fs_id, "name": name, "size": size })));
                }
            }
        }

        if pairs.is_empty() {
            return Err(AppError::msg("百度网盘分享中没有视频文件"));
        }
        let (episodes, items) = sort_episodes_with_meta(pairs);
        let title = title_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                if episodes.len() == 1 {
                    episodes[0].display_title.clone()
                } else {
                    format!("百度分享 {share_id}")
                }
            });
        let session_id = encode_netdisk_session_id("baidu", share_url, &pwd, &title);
        let unified = make_unified_session(NetdiskSessionInit {
            provider: "baidu",
            session_id,
            share_url,
            passcode: &pwd,
            share_id: share_id.clone(),
            title,
            episodes,
            subtitles: Vec::new(),
        });
        Ok(CachedNetdiskSession {
            provider: "baidu".into(),
            share_url: share_url.to_string(),
            passcode: pwd,
            unified,
            meta: json!({
                "uk": uk,
                "shareid": shareid_num,
                "randsk": randsk,
                "shareId": share_id,
                "cookie": session_cookie,
            }),
            items,
            cached_at: Instant::now(),
        })
    }

    async fn baidu_resolve_play(
        &self,
        nd: &NetdiskSettings,
        meta: &Value,
        item: &Value,
    ) -> AppResult<NetdiskPlayUrlResult> {
        let cookie = meta
            .get("cookie")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| nd.baidu.cookie.clone());
        let safe = assert_header_safe(&cookie, "百度网盘 Cookie")?;
        let bduss = extract_cookie_field(&safe, "BDUSS")
            .ok_or_else(|| AppError::msg("百度网盘 Cookie 缺少 BDUSS"))?;
        let uid = self
            .baidu_get_uid(&safe)
            .await
            .ok_or_else(|| AppError::msg("获取百度网盘 UID 失败"))?;

        let devuid = "73CED981D0F186D12BC18CAE1684FFD5|VSRCQTF6W";
        let time = Utc::now().timestamp_millis().to_string();
        let rand_sig = sha1_hex(
            format!(
                "{}{uid}ebrcUYiuxaZv2XGu7KIYKxUrqfnOfpDF{time}{devuid}11.30.2ae5821440fab5e1a61a025f014bd8972",
                sha1_hex(bduss.as_bytes())
            )
            .as_bytes(),
        );
        let shareid = meta.get("shareid").and_then(Value::as_str).unwrap_or("");
        let uk = meta.get("uk").and_then(Value::as_str).unwrap_or("");
        let randsk = meta.get("randsk").and_then(Value::as_str).unwrap_or("");
        let fid = item.get("fid").and_then(Value::as_str).unwrap_or("");

        let resp = self
            .http
            .get("https://pan.baidu.com/share/list")
            .header(USER_AGENT, "netdisk;P2SP;2.2.91.136;android-android;")
            .header(COOKIE, &safe)
            .query(&[
                ("shareid", shareid),
                ("uk", uk),
                ("fid", fid),
                ("sekey", randsk),
                ("origin", "dlna"),
                ("devuid", devuid),
                ("clienttype", "1"),
                ("channel", "android_12_zhao_bd-netdisk_1024266h"),
                ("version", "11.30.2"),
                ("time", time.as_str()),
                ("rand", rand_sig.as_str()),
            ])
            .send()
            .await?;
        let data: Value = resp.json().await.map_err(|_| AppError::msg("百度播放接口返回异常"))?;
        let dlink = data
            .pointer("/list/0/dlink")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                let msg = data
                    .get("show_msg")
                    .or_else(|| data.get("errmsg"))
                    .and_then(Value::as_str)
                    .unwrap_or("获取百度网盘播放地址失败");
                AppError::msg(msg)
            })?
            .to_string();

        Ok(NetdiskPlayUrlResult {
            provider: "baidu".into(),
            url: dlink.clone(),
            active_quality: "原画".into(),
            qualities: vec![NetdiskQualityItem {
                name: "原画".into(),
                url: dlink,
                priority: 9999,
            }],
            headers: Some(MediaHttpHeaders {
                user_agent: Some("netdisk;P2SP;2.2.91.136;android-android;".into()),
                referer: Some("https://pan.baidu.com".into()),
                origin: None,
                cookie: None,
                extra: HashMap::new(),
            }),
            saved_fid: None,
            use_stream_proxy: true,
        })
    }

    // ═════════════════════════════════════════════════════════════════════════
    // T4.4: Tianyi Cloud (cloud.189.cn RSA PKCS1v15 login + VLC play URL)
    // ═════════════════════════════════════════════════════════════════════════

    async fn tianyi_login(&self, account: &str, password: &str) -> AppResult<String> {
        let acc = assert_header_safe(account, "天翼云盘账号")?;
        let pwd = assert_header_safe(password, "天翼云盘密码")?;
        if acc.is_empty() || pwd.is_empty() {
            return Err(AppError::msg("请先在设置页填写天翼云盘账号与密码"));
        }
        let cache_key = format!("{acc}\n{pwd}");
        if let Some((cookie, exp)) = self.tianyi_auth_cache.lock().get(&cache_key).cloned() {
            if Instant::now() < exp {
                return Ok(cookie);
            }
        }

        let conf_resp = self
            .http
            .post("https://open.e.189.cn/api/logbox/config/encryptConf.do?appId=cloud")
            .send()
            .await?;
        let conf: Value = conf_resp.json().await.map_err(|_| AppError::msg("获取天翼登录公钥失败"))?;
        let pub_key_b64 = conf
            .pointer("/data/pubKey")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg("天翼登录公钥为空"))?;

        let login_url_resp = self
            .http
            .get("https://cloud.189.cn/api/portal/loginUrl.action?redirectURL=https://cloud.189.cn/web/redirect.html?returnURL=/main.action")
            .send()
            .await?;
        let final_url = login_url_resp.url().to_string();
        let req_id = Regex::new(r"reqId=(\w+)")
            .unwrap()
            .captures(&final_url)
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        let lt = Regex::new(r"lt=(\w+)")
            .unwrap()
            .captures(&final_url)
            .map(|c| c[1].to_string())
            .unwrap_or_default();
        if req_id.is_empty() || lt.is_empty() {
            return Err(AppError::msg("获取天翼云盘登录参数 (reqId/lt) 失败"));
        }

        let app_conf_resp = self
            .http
            .post("https://open.e.189.cn/api/logbox/oauth2/appConf.do")
            .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:74.0) Gecko/20100101 Firefox/76.0")
            .header(REFERER, "https://open.e.189.cn/")
            .header("Lt", &lt)
            .header("Reqid", &req_id)
            .form(&[("version", "2.0"), ("appKey", "cloud")])
            .send()
            .await?;
        let app_conf: Value = app_conf_resp.json().await.map_err(|_| AppError::msg("获取天翼登录配置失败"))?;
        let return_url = app_conf.pointer("/data/returnUrl").and_then(Value::as_str).unwrap_or("");
        let param_id = app_conf.pointer("/data/paramId").and_then(Value::as_str).unwrap_or("");
        if return_url.is_empty() || param_id.is_empty() {
            return Err(AppError::msg("天翼登录配置缺少 returnUrl/paramId"));
        }

        let enc_user = tianyi_rsa_encrypt(&acc, pub_key_b64)?;
        let enc_pass = tianyi_rsa_encrypt(&pwd, pub_key_b64)?;

        let submit_resp = self
            .http
            .post("https://open.e.189.cn/api/logbox/oauth2/loginSubmit.do")
            .header(USER_AGENT, "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:74.0) Gecko/20100101 Firefox/76.0")
            .header(REFERER, "https://open.e.189.cn/")
            .header("Lt", &lt)
            .header("Reqid", &req_id)
            .form(&[
                ("appKey", "cloud"),
                ("version", "2.0"),
                ("accountType", "01"),
                ("mailSuffix", "@189.cn"),
                ("validateCode", ""),
                ("returnUrl", return_url),
                ("paramId", param_id),
                ("captchaToken", ""),
                ("dynamicCheck", "FALSE"),
                ("clientType", "1"),
                ("cb_SaveName", "0"),
                ("isOauth2", "false"),
                ("userName", &enc_user),
                ("password", &enc_pass),
            ])
            .send()
            .await?;
        let first_cookies = collect_set_cookies(submit_resp.headers());
        let submit_json: Value = submit_resp.json().await.map_err(|_| AppError::msg("天翼登录提交响应异常"))?;
        let to_url = submit_json
            .get("toUrl")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::msg(
                    submit_json
                        .get("msg")
                        .or_else(|| submit_json.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("天翼云盘登录失败"),
                )
            })?
            .to_string();

        let redir_resp = self
            .http_no_redirect
            .get(&to_url)
            .header(COOKIE, &first_cookies)
            .header(REFERER, "https://m.cloud.189.cn/")
            .send()
            .await?;
        let second_cookies = collect_set_cookies(redir_resp.headers());
        let final_cookie = merge_cookie_strings(&first_cookies, &second_cookies);
        if final_cookie.is_empty() {
            return Err(AppError::msg("天翼云盘登录未获取到 Cookie"));
        }

        self.tianyi_auth_cache.lock().insert(
            cache_key,
            (final_cookie.clone(), Instant::now() + Duration::from_secs(30 * 60)),
        );
        Ok(final_cookie)
    }

    async fn tianyi_open_share(
        &self,
        _nd: &NetdiskSettings,
        share_url: &str,
        passcode: &str,
        title_hint: Option<&str>,
    ) -> AppResult<CachedNetdiskSession> {
        let (share_code, access_code) = parse_tianyi_share_url(share_url, passcode)?;
        if !access_code.is_empty() {
            let _ = self
                .http
                .get("https://cloud.189.cn/api/open/share/checkAccessCode.action")
                .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
                .query(&[("shareCode", share_code.as_str()), ("accessCode", access_code.as_str())])
                .send()
                .await;
        }
        let info_resp = self
            .http
            .get("https://cloud.189.cn/api/open/share/getShareInfoByCodeV2.action")
            .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
            .query(&[("key", "noCache"), ("shareCode", share_code.as_str())])
            .send()
            .await?;
        let info_text = info_resp.text().await.unwrap_or_default();
        let info = parse_json_bigint_safe(&info_text)?;
        let root_file_id = value_to_id(info.get("fileId"));
        let share_id = value_to_id(info.get("shareId"));
        let share_mode = value_to_id(info.get("shareMode"));
        let is_folder_str = match info.get("isFolder") {
            Some(Value::Bool(b)) => b.to_string(),
            Some(v) => value_to_id(Some(v)),
            None => "true".into(),
        };
        if root_file_id.is_empty() || share_id.is_empty() {
            return Err(AppError::msg("获取天翼云盘分享信息失败，可能链接已失效或访问码错误"));
        }

        let mut pairs: Vec<(MediaEpisodeItem, Value)> = Vec::new();
        let mut stack = vec![(root_file_id, String::new())];
        let mut visited = 0usize;

        while let Some((cur_id, folder)) = stack.pop() {
            if visited > 120 {
                break;
            }
            visited += 1;
            let mut page = 1usize;
            loop {
                let mut params: Vec<(&str, String)> = vec![
                    ("key", "noCache".into()),
                    ("pageNum", page.to_string()),
                    ("pageSize", "60".into()),
                    ("fileId", cur_id.clone()),
                    ("shareDirFileId", cur_id.clone()),
                    ("isFolder", is_folder_str.clone()),
                    ("shareId", share_id.clone()),
                    ("shareMode", share_mode.clone()),
                    ("iconOption", "5".into()),
                    ("orderBy", "filename".into()),
                    ("descending", "false".into()),
                ];
                if !access_code.is_empty() {
                    params.push(("accessCode", access_code.clone()));
                }
                let r = self
                    .http
                    .get("https://cloud.189.cn/api/open/share/listShareDir.action")
                    .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
                    .query(&params)
                    .send()
                    .await?;
                let body = r.text().await.unwrap_or_default();
                let data = parse_json_bigint_safe(&body).unwrap_or(Value::Null);
                let ao = data.get("fileListAO").unwrap_or(&Value::Null);
                if let Some(folders) = ao.get("folderList").and_then(Value::as_array) {
                    for f in folders {
                        let fid = value_to_id(f.get("id"));
                        let fname = f.get("name").and_then(Value::as_str).unwrap_or("");
                        if !fid.is_empty() {
                            let np = if folder.is_empty() {
                                fname.to_string()
                            } else {
                                format!("{folder}/{fname}")
                            };
                            stack.push((fid, np));
                        }
                    }
                }
                if let Some(files) = ao.get("fileList").and_then(Value::as_array) {
                    for f in files {
                        let name = f.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                        let fid = value_to_id(f.get("id"));
                        let size = f.get("size").and_then(Value::as_u64).unwrap_or(0);
                        let mt = f.get("mediaType").and_then(Value::as_i64).unwrap_or(0);
                        if !fid.is_empty() && (mt == 3 || is_video_file(&name)) {
                            let ep = build_episode_item(fid.clone(), name.clone(), size, folder.clone());
                            pairs.push((
                                ep,
                                json!({ "fileId": fid, "shareId": share_id, "name": name, "size": size }),
                            ));
                        }
                    }
                }
                let total = ao.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
                if total <= page * 60 || page >= 30 {
                    break;
                }
                page += 1;
            }
        }

        if pairs.is_empty() {
            return Err(AppError::msg("天翼云盘分享中没有视频文件"));
        }
        let (episodes, items) = sort_episodes_with_meta(pairs);
        let title = title_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                info.get("fileName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| format!("天翼分享 {share_code}"));
        let session_id = encode_netdisk_session_id("tianyi", share_url, &access_code, &title);
        let unified = make_unified_session(NetdiskSessionInit {
            provider: "tianyi",
            session_id,
            share_url,
            passcode: &access_code,
            share_id: share_id.clone(),
            title,
            episodes,
            subtitles: Vec::new(),
        });
        Ok(CachedNetdiskSession {
            provider: "tianyi".into(),
            share_url: share_url.to_string(),
            passcode: access_code,
            unified,
            meta: json!({ "shareId": share_id }),
            items,
            cached_at: Instant::now(),
        })
    }

    async fn tianyi_resolve_play(
        &self,
        nd: &NetdiskSettings,
        meta: &Value,
        item: &Value,
    ) -> AppResult<NetdiskPlayUrlResult> {
        let file_id = item.get("fileId").and_then(Value::as_str).unwrap_or("");
        let share_id = item
            .get("shareId")
            .and_then(Value::as_str)
            .or_else(|| meta.get("shareId").and_then(Value::as_str))
            .unwrap_or("");

        for attempt in 0..2 {
            let cookie = self
                .tianyi_login(&nd.tianyi.account, &nd.tianyi.password)
                .await?;
            let resp = self
                .http
                .get("https://cloud.189.cn/api/portal/getNewVlcVideoPlayUrl.action")
                .header(reqwest::header::ACCEPT, "application/json;charset=UTF-8")
                .header(COOKIE, &cookie)
                .query(&[
                    ("shareId", share_id),
                    ("dt", "1"),
                    ("fileId", file_id),
                    ("type", "4"),
                    ("key", "noCache"),
                ])
                .send()
                .await?;
            if resp.status().as_u16() == 400 && attempt == 0 {
                self.tianyi_auth_cache.lock().clear();
                continue;
            }
            if !resp.status().is_success() {
                return Err(AppError::msg(format!(
                    "获取天翼云盘播放地址失败 (HTTP {})",
                    resp.status().as_u16()
                )));
            }
            let body = resp.text().await.unwrap_or_default();
            let data = parse_json_bigint_safe(&body)?;
            let raw_url = data
                .pointer("/normal/url")
                .or_else(|| data.get("url"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::msg("未获取到天翼云盘播放地址"))?
                .to_string();
            let final_url = self
                .http_no_redirect
                .get(&raw_url)
                .send()
                .await
                .ok()
                .and_then(|r| {
                    r.headers()
                        .get(reqwest::header::LOCATION)
                        .and_then(|v| v.to_str().ok())
                        .map(ToString::to_string)
                })
                .unwrap_or(raw_url);
            return Ok(NetdiskPlayUrlResult {
                provider: "tianyi".into(),
                url: final_url.clone(),
                active_quality: "原画".into(),
                qualities: vec![NetdiskQualityItem {
                    name: "原画".into(),
                    url: final_url,
                    priority: 9999,
                }],
                headers: None,
                saved_fid: None,
                use_stream_proxy: false,
            });
        }
        Err(AppError::msg("获取天翼云盘播放地址失败"))
    }

    // ═════════════════════════════════════════════════════════════════════════
    // T4.5: 123 Cloud Pan (123684.com / login.123pan.com)
    // ═════════════════════════════════════════════════════════════════════════

    async fn pan123_login(&self, account: &str, password: &str) -> AppResult<String> {
        let acc = assert_header_safe(account, "123网盘账号")?;
        let pwd = assert_header_safe(password, "123网盘密码")?;
        if acc.is_empty() || pwd.is_empty() {
            return Err(AppError::msg("请先在设置页填写 123 云盘账号与密码"));
        }
        let cache_key = format!("{acc}\n{pwd}");
        if let Some((tok, exp)) = self.pan123_auth_cache.lock().get(&cache_key).cloned() {
            if Instant::now() < exp {
                return Ok(tok);
            }
        }
        let resp = self
            .http
            .post("https://login.123pan.com/api/user/sign_in")
            .header("App-Version", "43")
            .header(REFERER, "https://login.123pan.com/centerlogin?redirect_url=https%3A%2F%2Fwww.123684.com&source_page=website")
            .json(&json!({ "passport": acc, "password": pwd, "remember": true }))
            .send()
            .await?;
        let data: Value = resp.json().await.map_err(|_| AppError::msg("123 云盘登录响应异常"))?;
        let token = data
            .pointer("/data/token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::msg(
                    data.get("message")
                        .or_else(|| data.get("msg"))
                        .and_then(Value::as_str)
                        .unwrap_or("123 云盘登录失败"),
                )
            })?
            .to_string();
        self.pan123_auth_cache.lock().insert(
            cache_key,
            (token.clone(), Instant::now() + Duration::from_secs(30 * 60)),
        );
        Ok(token)
    }

    async fn pan123_open_share(
        &self,
        share_url: &str,
        passcode: &str,
        title_hint: Option<&str>,
    ) -> AppResult<CachedNetdiskSession> {
        let (share_key, share_pwd) = parse_pan123_share_url(share_url, passcode)?;
        let mut stack = vec![("0".to_string(), String::new(), 0usize)];
        let mut seen_folders: HashSet<String> = HashSet::new();
        let mut seen_files: HashSet<String> = HashSet::new();
        let mut first_name = String::new();
        let mut pairs: Vec<(MediaEpisodeItem, Value)> = Vec::new();
        let mut visited_nodes = 0usize;

        while let Some((parent_id, folder, depth)) = stack.pop() {
            if depth > 20 || visited_nodes > 2000 {
                break;
            }
            if depth > 0 && !seen_folders.insert(parent_id.clone()) {
                continue;
            }
            let mut next_cursor = "0".to_string();
            let mut seen_pages: HashSet<String> = HashSet::new();
            loop {
                if !seen_pages.insert(next_cursor.clone()) {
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
                        ("shareKey", share_key.as_str()),
                        ("SharePwd", share_pwd.as_str()),
                        ("ParentFileId", parent_id.as_str()),
                        ("Page", "1"),
                    ])
                    .send()
                    .await?;
                let data: Value = resp.json().await.map_err(|_| AppError::msg("123 分享目录返回异常"))?;
                let inner = data.get("data").unwrap_or(&Value::Null);
                let info_list = inner
                    .get("InfoList")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                visited_nodes += info_list.len();
                for it in &info_list {
                    let fname = it.get("FileName").and_then(Value::as_str).unwrap_or("").to_string();
                    let fid = value_to_id(it.get("FileId"));
                    let cat = it.get("Category").and_then(Value::as_i64).unwrap_or(-1);
                    if first_name.is_empty() && !fname.is_empty() {
                        first_name = fname.clone();
                    }
                    if fid.is_empty() {
                        continue;
                    }
                    if cat == 0 {
                        let np = if folder.is_empty() {
                            fname
                        } else {
                            format!("{folder}/{fname}")
                        };
                        stack.push((fid, np, depth + 1));
                    } else if (cat == 2 || is_video_file(&fname)) && seen_files.insert(fid.clone()) {
                        let size = it.get("Size").and_then(Value::as_u64).unwrap_or(0);
                        let s3_flag = it.get("S3KeyFlag").and_then(Value::as_str).unwrap_or("");
                        let etag = it.get("Etag").and_then(Value::as_str).unwrap_or("");
                        let ep = build_episode_item(fid.clone(), fname.clone(), size, folder.clone());
                        pairs.push((
                            ep,
                            json!({
                                "shareKey": share_key,
                                "fileId": fid,
                                "s3KeyFlag": s3_flag,
                                "size": size,
                                "etag": etag,
                                "fileName": fname,
                            }),
                        ));
                    }
                }
                let nc = value_to_id(inner.get("Next"));
                if nc.is_empty() || nc == "0" || nc == "-1" {
                    break;
                }
                next_cursor = nc;
            }
        }

        if pairs.is_empty() {
            return Err(AppError::msg("123 云盘分享中没有视频文件"));
        }
        let (episodes, items) = sort_episodes_with_meta(pairs);
        let title = title_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| (!first_name.is_empty()).then_some(first_name))
            .unwrap_or_else(|| format!("123 分享 {share_key}"));
        let session_id = encode_netdisk_session_id("pan123", share_url, &share_pwd, &title);
        let unified = make_unified_session(NetdiskSessionInit {
            provider: "pan123",
            session_id,
            share_url,
            passcode: &share_pwd,
            share_id: share_key,
            title,
            episodes,
            subtitles: Vec::new(),
        });
        Ok(CachedNetdiskSession {
            provider: "pan123".into(),
            share_url: share_url.to_string(),
            passcode: share_pwd,
            unified,
            meta: json!({}),
            items,
            cached_at: Instant::now(),
        })
    }

    async fn pan123_resolve_play(
        &self,
        nd: &NetdiskSettings,
        item: &Value,
        quality: Option<&str>,
    ) -> AppResult<NetdiskPlayUrlResult> {
        let share_key = item.get("shareKey").and_then(Value::as_str).unwrap_or("");
        let file_id = item.get("fileId").and_then(Value::as_str).unwrap_or("");
        let s3_flag = item.get("s3KeyFlag").and_then(Value::as_str).unwrap_or("");
        let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
        let etag = item.get("etag").and_then(Value::as_str).unwrap_or("");

        for attempt in 0..2 {
            let token = self
                .pan123_login(&nd.pan123.account, &nd.pan123.password)
                .await?;
            let dl_resp = self
                .http
                .post("https://www.123684.com/b/api/share/download/info")
                .bearer_auth(&token)
                .header("platform", "android")
                .json(&json!({
                    "ShareKey": share_key,
                    "FileID": file_id,
                    "S3KeyFlag": s3_flag,
                    "Size": size,
                    "Etag": etag,
                }))
                .send()
                .await?;
            if !dl_resp.status().is_success() && attempt == 0 {
                self.pan123_auth_cache.lock().clear();
                continue;
            }
            let dl_data: Value = dl_resp.json().await.unwrap_or(Value::Null);
            let mut qualities: Vec<NetdiskQualityItem> = Vec::new();
            if let Some(raw_dl) = dl_data.pointer("/data/DownloadURL").and_then(Value::as_str) {
                if !raw_dl.is_empty() {
                    let decoded = decode_pan123_download_url(raw_dl);
                    qualities.push(NetdiskQualityItem {
                        name: "原画".into(),
                        url: decoded,
                        priority: 9999,
                    });
                }
            }
            // Also query transcode resolutions
            if let Ok(tr_resp) = self
                .http
                .get("https://www.123684.com/b/api/video/play/info")
                .bearer_auth(&token)
                .header("platform", "android")
                .query(&[
                    ("etag", etag),
                    ("size", &size.to_string()),
                    ("from", "1"),
                    ("shareKey", share_key),
                ])
                .send()
                .await
            {
                if let Ok(tr_data) = tr_resp.json::<Value>().await {
                    if let Some(arr) = tr_data.pointer("/data/video_play_info").and_then(Value::as_array) {
                        for v in arr {
                            if let Some(u) = v.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                                let name = v.get("resolution").and_then(Value::as_str).unwrap_or("转码");
                                let h = v.get("height").and_then(Value::as_i64).unwrap_or(0) as i32;
                                qualities.push(NetdiskQualityItem {
                                    name: name.to_string(),
                                    url: u.to_string(),
                                    priority: h,
                                });
                            }
                        }
                    }
                }
            }
            qualities.sort_by_key(|a| std::cmp::Reverse(a.priority));
            if let Some(picked) = quality
                .and_then(|q| qualities.iter().find(|it| it.name == q))
                .or_else(|| qualities.first())
                .cloned()
            {
                return Ok(NetdiskPlayUrlResult {
                    provider: "pan123".into(),
                    url: picked.url,
                    active_quality: picked.name,
                    qualities,
                    headers: None,
                    saved_fid: None,
                    use_stream_proxy: false,
                });
            }
            self.pan123_auth_cache.lock().clear();
        }
        Err(AppError::msg("未获取到 123 云盘播放地址"))
    }

    // ═════════════════════════════════════════════════════════════════════════
    // T4.6: China Mobile Cloud / 139 / CMCC (AES-128-CBC)
    // ═════════════════════════════════════════════════════════════════════════

    async fn cmcc_fetch_share_info(
        &self,
        link_id: &str,
        p_ca_id: &str,
        passcode: &str,
        auth: Option<&str>,
    ) -> AppResult<Value> {
        let bases = [
            "https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/",
            "https://cloud.139.com/yun-share/richlifeApp/devapp/IOutLink/",
            "https://yun.139.com/yun-share/richlifeApp/devapp/IOutLink/",
            "https://share.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/",
        ];
        let payload = json!({
            "getOutLinkInfoReq": {
                "account": "",
                "linkID": link_id,
                "passwd": passcode,
                "caSrt": 1,
                "coSrt": 1,
                "srtDr": 0,
                "bNum": 1,
                "pCaID": p_ca_id,
                "eNum": 200,
            },
            "commonAccountInfo": { "account": "", "accountType": 1 },
        });
        let encrypted = cmcc_aes_encrypt(&payload.to_string())?;
        let mut last_err = "获取移动云盘分享信息失败".to_string();

        for base in bases {
            let mut req = self
                .http
                .post(format!("{base}getOutLinkInfoV6"))
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .header("hcy-cool-flag", "1")
                .header("x-deviceinfo", "||3|12.27.0|chrome|136.0.0.0|189f4426ca008b9cbe9bf9bd79723d77||windows 10|1536X695|zh-CN|||")
                .header(reqwest::header::ORIGIN, "https://yun.139.com")
                .header(REFERER, "https://yun.139.com/")
                .body(encrypted.clone());
            if let Some(a) = auth {
                req = req.header(reqwest::header::AUTHORIZATION, a);
            }
            match req.send().await {
                Ok(resp) if resp.status().is_success() => {
                    let raw = resp.text().await.unwrap_or_default();
                    let trimmed = raw.trim().trim_matches('"');
                    if trimmed.is_empty() || trimmed == "null" {
                        continue;
                    }
                    if let Ok(plain) = cmcc_aes_decrypt(trimmed) {
                        if let Ok(v) = serde_json::from_str::<Value>(&plain) {
                            if let Some(d) = v.get("data").filter(|x| !x.is_null()) {
                                return Ok(d.clone());
                            }
                        }
                    }
                }
                Ok(r) => last_err = format!("移动云盘接口 HTTP {}", r.status().as_u16()),
                Err(e) => last_err = e.to_string(),
            }
        }
        Err(AppError::msg(last_err))
    }

    async fn cmcc_open_share(
        &self,
        nd: &NetdiskSettings,
        share_url: &str,
        passcode: &str,
        title_hint: Option<&str>,
    ) -> AppResult<CachedNetdiskSession> {
        let link_id = parse_cmcc_share_id(share_url)?;
        let auth = if nd.cmcc.authorization.trim().is_empty() {
            None
        } else {
            Some(cmcc_normalize_auth(&nd.cmcc.authorization)?)
        };

        let mut stack = vec![("root".to_string(), String::new())];
        let mut pairs: Vec<(MediaEpisodeItem, Value)> = Vec::new();
        let mut visited = 0usize;

        while let Some((path, folder)) = stack.pop() {
            if visited > 100 {
                break;
            }
            visited += 1;
            let Ok(info) = self
                .cmcc_fetch_share_info(&link_id, &path, passcode, auth.as_deref())
                .await
            else {
                continue;
            };
            if let Some(files) = info.get("coLst").and_then(Value::as_array) {
                for f in files {
                    let co_type = f.get("coType").and_then(Value::as_i64).unwrap_or(0);
                    let name = f.get("coName").and_then(Value::as_str).unwrap_or("").to_string();
                    let cid = f.get("path").and_then(Value::as_str).unwrap_or("").to_string();
                    let size = f.get("coSize").and_then(Value::as_u64).unwrap_or(0);
                    if !cid.is_empty() && (co_type == 3 || is_video_file(&name)) {
                        let ep = build_episode_item(cid.clone(), name.clone(), size, folder.clone());
                        pairs.push((
                            ep,
                            json!({ "contentId": cid, "linkID": link_id, "name": name, "size": size }),
                        ));
                    }
                }
            }
            if let Some(dirs) = info.get("caLst").and_then(Value::as_array) {
                for d in dirs {
                    if let Some(dp) = d.get("path").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        let dn = d.get("caName").and_then(Value::as_str).unwrap_or("");
                        let np = if folder.is_empty() {
                            dn.to_string()
                        } else {
                            format!("{folder}/{dn}")
                        };
                        stack.push((dp.to_string(), np));
                    }
                }
            }
        }

        if pairs.is_empty() {
            return Err(AppError::msg("移动云盘分享中没有视频文件"));
        }
        let (episodes, items) = sort_episodes_with_meta(pairs);
        let title = title_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                if episodes.len() == 1 {
                    episodes[0].display_title.clone()
                } else {
                    format!("移动云盘分享 {link_id}")
                }
            });
        let session_id = encode_netdisk_session_id("cmcc", share_url, passcode, &title);
        let unified = make_unified_session(NetdiskSessionInit {
            provider: "cmcc",
            session_id,
            share_url,
            passcode,
            share_id: link_id,
            title,
            episodes,
            subtitles: Vec::new(),
        });
        Ok(CachedNetdiskSession {
            provider: "cmcc".into(),
            share_url: share_url.to_string(),
            passcode: passcode.to_string(),
            unified,
            meta: json!({}),
            items,
            cached_at: Instant::now(),
        })
    }

    async fn cmcc_resolve_play(
        &self,
        nd: &NetdiskSettings,
        item: &Value,
    ) -> AppResult<NetdiskPlayUrlResult> {
        let content_id = item.get("contentId").and_then(Value::as_str).unwrap_or("");
        let link_id = item.get("linkID").and_then(Value::as_str).unwrap_or("");
        let auth = if nd.cmcc.authorization.trim().is_empty() {
            None
        } else {
            Some(cmcc_normalize_auth(&nd.cmcc.authorization)?)
        };

        let mut qualities: Vec<NetdiskQualityItem> = Vec::new();
        // 1. Original download URL when Authorization is configured
        if let Some(ref a) = auth {
            let acc = cmcc_extract_account(a);
            if !acc.is_empty() {
                let body = json!({
                    "dlFromOutLinkReqV3": {
                        "linkID": link_id,
                        "account": acc,
                        "coIDLst": { "item": [content_id] },
                    },
                    "commonAccountInfo": { "account": acc, "accountType": 1 },
                });
                if let Ok(enc) = cmcc_aes_encrypt(&body.to_string()) {
                    if let Ok(r) = self
                        .http
                        .post("https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/dlFromOutLinkV3")
                        .header(reqwest::header::CONTENT_TYPE, "application/json")
                        .header(reqwest::header::AUTHORIZATION, a)
                        .header("hcy-cool-flag", "1")
                        .body(enc)
                        .send()
                        .await
                    {
                        if let Ok(raw) = r.text().await {
                            if let Ok(plain) = cmcc_aes_decrypt(raw.trim().trim_matches('"')) {
                                if let Ok(v) = serde_json::from_str::<Value>(&plain) {
                                    if let Some(u) = v
                                        .pointer("/data/redrUrl")
                                        .or_else(|| v.pointer("/data/downloadUrl"))
                                        .and_then(Value::as_str)
                                        .filter(|s| !s.is_empty())
                                    {
                                        qualities.push(NetdiskQualityItem {
                                            name: "原画".into(),
                                            url: u.to_string(),
                                            priority: 9999,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // 2. Out-link presentURL (works even without or alongside Authorization)
        let short_cid = content_id.split('/').nth(1).unwrap_or(content_id);
        let mut req = self
            .http
            .post("https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/getContentInfoFromOutLink")
            .json(&json!({
                "getContentInfoFromOutLinkReq": {
                    "contentId": short_cid,
                    "linkID": link_id,
                    "account": "",
                },
                "commonAccountInfo": { "account": "", "accountType": 1 },
            }));
        if let Some(ref a) = auth {
            req = req.header(reqwest::header::AUTHORIZATION, a);
        }
        if let Ok(r) = req.send().await {
            if let Ok(v) = r.json::<Value>().await {
                let u = v
                    .pointer("/data/contentInfo/presentURL")
                    .or_else(|| v.pointer("/data/contentInfo/presentUrl"))
                    .or_else(|| v.pointer("/data/contentInfo/playUrl"))
                    .or_else(|| v.pointer("/data/contentInfo/url"))
                    .or_else(|| v.pointer("/data/presentURL"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                if let Some(url) = u {
                    qualities.push(NetdiskQualityItem {
                        name: if qualities.is_empty() { "秒播".into() } else { "转码".into() },
                        url: url.to_string(),
                        priority: 5000,
                    });
                }
            }
        }

        let picked = qualities
            .first()
            .cloned()
            .ok_or_else(|| AppError::msg("未获取到移动云盘播放地址，请检查 Authorization 配置"))?;
        Ok(NetdiskPlayUrlResult {
            provider: "cmcc".into(),
            url: picked.url,
            active_quality: picked.name,
            qualities,
            headers: None,
            saved_fid: None,
            use_stream_proxy: false,
        })
    }

    // ═════════════════════════════════════════════════════════════════════════
    // T4.7: 115 Pan (webapi.115.com/share/snap + custom XOR/RSA-1024 downurl)
    // ═════════════════════════════════════════════════════════════════════════

    async fn pan115_open_share(
        &self,
        share_url: &str,
        passcode: &str,
        title_hint: Option<&str>,
    ) -> AppResult<CachedNetdiskSession> {
        let (share_code, receive_code) = parse_pan115_share_url(share_url, passcode)?;
        let mut stack = vec![(share_code.clone(), String::new())];
        let mut pairs: Vec<(MediaEpisodeItem, Value)> = Vec::new();
        let mut visited = 0usize;

        while let Some((cid, folder)) = stack.pop() {
            if visited > 120 {
                break;
            }
            visited += 1;
            let resp = self
                .http
                .get("https://webapi.115.com/share/snap")
                .query(&[
                    ("share_code", share_code.as_str()),
                    ("receive_code", receive_code.as_str()),
                    ("cid", cid.as_str()),
                    ("limit", "9999"),
                    ("offset", "0"),
                ])
                .send()
                .await?;
            let data: Value = resp.json().await.map_err(|_| AppError::msg("115 分享接口返回异常"))?;
            let inner = data.get("data").unwrap_or(&Value::Null);
            if inner.get("share_state").and_then(Value::as_i64) == Some(7) {
                let reason = inner
                    .pointer("/shareinfo/forbid_reason")
                    .and_then(Value::as_str)
                    .unwrap_or("115 分享链接已过期");
                return Err(AppError::msg(reason));
            }
            if let Some(list) = inner.get("list").and_then(Value::as_array) {
                for it in list {
                    let fc = it.get("fc").and_then(Value::as_i64).unwrap_or(-1);
                    let name = it.get("n").and_then(Value::as_str).unwrap_or("").to_string();
                    if fc == 0 {
                        let fcid = value_to_id(it.get("cid"));
                        if !fcid.is_empty() {
                            let np = if folder.is_empty() {
                                name
                            } else {
                                format!("{folder}/{name}")
                            };
                            stack.push((fcid, np));
                        }
                    } else if fc == 1 && is_video_file(&name) {
                        let fid = value_to_id(it.get("fid"));
                        let size = it.get("s").and_then(Value::as_u64).unwrap_or(0);
                        if !fid.is_empty() {
                            let ep = build_episode_item(fid.clone(), name.clone(), size, folder.clone());
                            pairs.push((
                                ep,
                                json!({
                                    "fileId": fid,
                                    "shareCode": share_code,
                                    "receiveCode": receive_code,
                                    "name": name,
                                    "size": size,
                                }),
                            ));
                        }
                    }
                }
            }
        }

        if pairs.is_empty() {
            return Err(AppError::msg("115 分享中没有可播放的视频文件"));
        }
        let (episodes, items) = sort_episodes_with_meta(pairs);
        let title = title_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                if episodes.len() == 1 {
                    episodes[0].display_title.clone()
                } else {
                    format!("115 分享 {share_code}")
                }
            });
        let session_id = encode_netdisk_session_id("pan115", share_url, &receive_code, &title);
        let unified = make_unified_session(NetdiskSessionInit {
            provider: "pan115",
            session_id,
            share_url,
            passcode: &receive_code,
            share_id: share_code,
            title,
            episodes,
            subtitles: Vec::new(),
        });
        Ok(CachedNetdiskSession {
            provider: "pan115".into(),
            share_url: share_url.to_string(),
            passcode: receive_code,
            unified,
            meta: json!({}),
            items,
            cached_at: Instant::now(),
        })
    }

    async fn pan115_resolve_play(
        &self,
        nd: &NetdiskSettings,
        item: &Value,
    ) -> AppResult<NetdiskPlayUrlResult> {
        let cookie = assert_header_safe(&nd.pan115.cookie, "115 Cookie")?;
        if cookie.is_empty() {
            return Err(AppError::msg("115 网盘未配置 Cookie，请先在设置页填写"));
        }
        let body_json = json!({
            "share_code": item.get("shareCode").and_then(Value::as_str).unwrap_or(""),
            "receive_code": item.get("receiveCode").and_then(Value::as_str).unwrap_or(""),
            "file_id": item.get("fileId").and_then(Value::as_str).unwrap_or(""),
        })
        .to_string();
        let encrypted = pan115_encrypt(&body_json);
        let resp = self
            .http
            .post("http://pro.api.115.com/app/share/downurl")
            .header(COOKIE, &cookie)
            .form(&[("data", encrypted.as_str())])
            .send()
            .await?;
        let data: Value = resp.json().await.map_err(|_| AppError::msg("115 播放接口返回异常"))?;
        if data.get("state").and_then(Value::as_bool) == Some(false) {
            let msg = data
                .get("msg")
                .or_else(|| data.get("error"))
                .and_then(Value::as_str)
                .unwrap_or("115 接口拒绝访问");
            return Err(AppError::msg(format!("115 网盘错误: {msg}")));
        }
        let cipher_b64 = data
            .get("data")
            .and_then(Value::as_str)
            .ok_or_else(|| AppError::msg("115 Cookie 无效或已过期，请重新填写"))?;
        let plain = pan115_decrypt(cipher_b64)?;
        let parsed: Value = serde_json::from_str(&plain)
            .map_err(|_| AppError::msg("115 播放响应解密后 JSON 无效"))?;
        let play_url = parsed
            .pointer("/url/url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg("未获取到 115 播放地址"))?
            .to_string();
        info!("[pan115] resolved play url");
        Ok(NetdiskPlayUrlResult {
            provider: "pan115".into(),
            url: play_url.clone(),
            active_quality: "原画".into(),
            qualities: vec![NetdiskQualityItem {
                name: "原画".into(),
                url: play_url,
                priority: 9999,
            }],
            headers: None,
            saved_fid: None,
            use_stream_proxy: false,
        })
    }
}

// ─── Crypto & URL Parsing Helpers ────────────────────────────────────────────

pub fn normalize_provider_alias(raw: &str) -> &str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "quark" | "netdisk:quark" => "quark",
        "uc" | "netdisk:uc" => "uc",
        "baidu" | "bd" | "netdisk:baidu" => "baidu",
        "tianyi" | "189" | "netdisk:tianyi" => "tianyi",
        "pan123" | "123" | "netdisk:pan123" => "pan123",
        "cmcc" | "mobile" | "139" | "netdisk:cmcc" | "netdisk:mobile" => "cmcc",
        "pan115" | "115" | "netdisk:pan115" => "pan115",
        other => {
            warn!("[netdisk] unknown provider alias: {other}");
            "unknown"
        }
    }
}

fn uc_ensure_ok(data: &Value, fallback: &str) -> AppResult<()> {
    let code = data.get("code").and_then(Value::as_i64);
    let status = data.get("status").and_then(Value::as_i64);
    if matches!(code, Some(0) | Some(200)) || status == Some(200) {
        return Ok(());
    }
    let msg = data
        .get("message")
        .or_else(|| data.get("msg"))
        .and_then(Value::as_str)
        .unwrap_or(fallback);
    Err(AppError::msg(msg))
}

fn parse_uc_share_id(url: &str) -> AppResult<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"drive\.uc\.cn/s/([a-zA-Z0-9_-]+)").unwrap());
    re.captures(url)
        .map(|c| c[1].to_string())
        .ok_or_else(|| AppError::msg("无法解析 UC 网盘分享链接"))
}

fn parse_baidu_share_url(url: &str, passcode: &str) -> AppResult<(String, String)> {
    static RE_URL: OnceLock<Regex> = OnceLock::new();
    static RE_PWD: OnceLock<Regex> = OnceLock::new();
    let re = RE_URL
        .get_or_init(|| Regex::new(r"pan\.baidu\.com/(?:s/|wap/init\?surl=)([a-zA-Z0-9_-]+)").unwrap());
    let caps = re
        .captures(url)
        .ok_or_else(|| AppError::msg("无法解析百度网盘分享链接"))?;
    let share_id = caps[1].trim_start_matches('1').to_string();
    let pwd = if !passcode.trim().is_empty() {
        passcode.trim().to_string()
    } else {
        RE_PWD
            .get_or_init(|| Regex::new(r"(?i)(?:pwd|提取码|密码)=([a-zA-Z0-9]{4})").unwrap())
            .captures(url)
            .map(|c| c[1].to_string())
            .unwrap_or_default()
    };
    Ok((share_id, pwd))
}

fn parse_tianyi_share_url(url: &str, passcode: &str) -> AppResult<(String, String)> {
    static RE_URL: OnceLock<Regex> = OnceLock::new();
    static RE_PWD: OnceLock<Regex> = OnceLock::new();
    let re = RE_URL.get_or_init(|| {
        Regex::new(r"(?i)(?:h5\.)?cloud\.189\.cn/(?:web/share\?code=|t/|share\.html#/t/)([a-zA-Z0-9]+)")
            .unwrap()
    });
    let code = re
        .captures(url)
        .map(|c| c[1].to_string())
        .ok_or_else(|| AppError::msg("无法解析天翼云盘分享链接"))?;
    let access = if !passcode.trim().is_empty() {
        passcode.trim().to_string()
    } else {
        RE_PWD
            .get_or_init(|| Regex::new(r"(?i)(?:[?&]pwd=|访问码[：:]\s*)([a-zA-Z0-9]{4,8})").unwrap())
            .captures(url)
            .map(|c| c[1].to_string())
            .unwrap_or_default()
    };
    Ok((code, access))
}

fn parse_pan123_share_url(url: &str, passcode: &str) -> AppResult<(String, String)> {
    static RE_URL: OnceLock<Regex> = OnceLock::new();
    static RE_PWD: OnceLock<Regex> = OnceLock::new();
    let re = RE_URL
        .get_or_init(|| Regex::new(r"(?i)123(?:684|865|912|pan)\.(?:com|cn)/s/([a-zA-Z0-9_-]+)").unwrap());
    let key = re
        .captures(url)
        .map(|c| c[1].to_string())
        .ok_or_else(|| AppError::msg("无法解析 123 云盘分享链接"))?;
    let pwd = if !passcode.trim().is_empty() {
        passcode.trim().to_string()
    } else {
        RE_PWD
            .get_or_init(|| {
                Regex::new(r"(?i)(?:[?&](?:pwd|password)=|提取码[：:]\s*)([a-zA-Z0-9]{4})").unwrap()
            })
            .captures(url)
            .map(|c| c[1].to_string())
            .unwrap_or_default()
    };
    Ok((key, pwd))
}

fn decode_pan123_download_url(raw: &str) -> String {
    if let Ok(u) = url::Url::parse(raw) {
        if let Some((_, encoded)) = u.query_pairs().find(|(k, _)| k == "params") {
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(encoded.as_bytes()) {
                if let Ok(s) = String::from_utf8(bytes) {
                    if s.starts_with("http://") || s.starts_with("https://") {
                        return s;
                    }
                }
            }
        }
    }
    raw.to_string()
}

fn parse_cmcc_share_id(url: &str) -> AppResult<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?:yun|caiyun)\.139\.com/(?:shareweb/#/w/i/|sharewap/#/m/i\?|[mw]/i(?:/|\?))([^&/\s#]+)")
            .unwrap()
    });
    re.captures(url)
        .map(|c| c[1].to_string())
        .ok_or_else(|| AppError::msg("无法解析移动云盘分享链接"))
}

fn parse_pan115_share_url(url: &str, passcode: &str) -> AppResult<(String, String)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(?:115|anxia|115cdn)\.com/s/([a-zA-Z0-9]+)(?:\?password=([^&#\s]+))?")
            .unwrap()
    });
    let caps = re
        .captures(url)
        .ok_or_else(|| AppError::msg("无法解析 115 分享链接"))?;
    let pwd = if !passcode.trim().is_empty() {
        passcode.trim().to_string()
    } else {
        caps.get(2).map(|m| m.as_str().to_string()).unwrap_or_default()
    };
    Ok((caps[1].to_string(), pwd))
}

fn cmcc_normalize_auth(raw: &str) -> AppResult<String> {
    let trimmed = assert_header_safe(raw, "移动云盘 Authorization")?;
    if trimmed.is_empty() {
        return Err(AppError::msg("移动云盘 Authorization 不能为空"));
    }
    if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("basic ") {
        Ok(format!("Basic {}", trimmed[6..].trim()))
    } else {
        Ok(format!("Basic {trimmed}"))
    }
}

fn cmcc_extract_account(auth: &str) -> String {
    let b64 = auth
        .strip_prefix("Basic ")
        .or_else(|| auth.strip_prefix("basic "))
        .unwrap_or(auth)
        .trim();
    base64::engine::general_purpose::STANDARD
        .decode(b64.as_bytes())
        .ok()
        .and_then(|b| String::from_utf8(b).ok())
        .and_then(|s| s.split(':').nth(1).map(|p| p.trim().to_string()))
        .unwrap_or_default()
}

pub fn cmcc_aes_encrypt(plain: &str) -> AppResult<String> {
    const KEY: &[u8; 16] = b"PVGDwmcvfs1uV3d1";
    let mut iv = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut iv);
    let encrypted = aes_128_cbc_encrypt(plain.as_bytes(), KEY, &iv);
    let mut combined = Vec::with_capacity(16 + encrypted.len());
    combined.extend_from_slice(&iv);
    combined.extend_from_slice(&encrypted);
    Ok(base64::engine::general_purpose::STANDARD.encode(combined))
}

pub fn cmcc_aes_decrypt(b64: &str) -> AppResult<String> {
    const KEY: &[u8; 16] = b"PVGDwmcvfs1uV3d1";
    let norm = b64.replace('-', "+").replace('_', "/");
    let padded = match norm.len() % 4 {
        2 => format!("{norm}=="),
        3 => format!("{norm}="),
        _ => norm,
    };
    let payload = base64::engine::general_purpose::STANDARD
        .decode(padded.as_bytes())
        .map_err(|e| AppError::msg(format!("移动云盘 Base64 解码失败: {e}")))?;
    if payload.len() < 32 {
        return Err(AppError::msg("移动云盘密文长度不足"));
    }
    let iv: [u8; 16] = payload[..16]
        .try_into()
        .map_err(|_| AppError::msg("移动云盘 IV 长度异常"))?;
    let plain = aes_128_cbc_decrypt(&payload[16..], KEY, &iv)
        .map_err(|_| AppError::msg("移动云盘 AES 解密失败"))?;
    String::from_utf8(plain).map_err(|_| AppError::msg("移动云盘明文 UTF-8 无效"))
}

fn tianyi_rsa_encrypt(value: &str, pub_key_b64: &str) -> AppResult<String> {
    let pem = format!("-----BEGIN PUBLIC KEY-----\n{pub_key_b64}\n-----END PUBLIC KEY-----");
    let pub_key = RsaPublicKey::from_public_key_pem(&pem)
        .map_err(|e| AppError::msg(format!("解析天翼 RSA 公钥失败: {e}")))?;
    let mut rng = rand::thread_rng();
    let enc = pub_key
        .encrypt(&mut rng, Pkcs1v15Encrypt, value.as_bytes())
        .map_err(|e| AppError::msg(format!("天翼 RSA 加密失败: {e}")))?;
    Ok(format!("{{NRP}}{}", hex::encode(enc)))
}

const PAN115_G_KTS: [u8; 144] = [
    0xf0, 0xe5, 0x69, 0xae, 0xbf, 0xdc, 0xbf, 0x8a, 0x1a, 0x45, 0xe8, 0xbe, 0x7d, 0xa6, 0x73, 0xb8,
    0xde, 0x8f, 0xe7, 0xc4, 0x45, 0xda, 0x86, 0xc4, 0x9b, 0x64, 0x8b, 0x14, 0x6a, 0xb4, 0xf1, 0xaa,
    0x38, 0x01, 0x35, 0x9e, 0x26, 0x69, 0x2c, 0x86, 0x00, 0x6b, 0x4f, 0xa5, 0x36, 0x34, 0x62, 0xa6,
    0x2a, 0x96, 0x68, 0x18, 0xf2, 0x4a, 0xfd, 0xbd, 0x6b, 0x97, 0x8f, 0x4d, 0x8f, 0x89, 0x13, 0xb7,
    0x6c, 0x8e, 0x93, 0xed, 0x0e, 0x0d, 0x48, 0x3e, 0xd7, 0x2f, 0x88, 0xd8, 0xfe, 0xfe, 0x7e, 0x86,
    0x50, 0x95, 0x4f, 0xd1, 0xeb, 0x83, 0x26, 0x34, 0xdb, 0x66, 0x7b, 0x9c, 0x7e, 0x9d, 0x7a, 0x81,
    0x32, 0xea, 0xb6, 0x33, 0xde, 0x3a, 0xa9, 0x59, 0x34, 0x66, 0x3b, 0xaa, 0xba, 0x81, 0x60, 0x48,
    0xb9, 0xd5, 0x81, 0x9c, 0xf8, 0x6c, 0x84, 0x77, 0xff, 0x54, 0x78, 0x26, 0x5f, 0xbe, 0xe8, 0x1e,
    0x36, 0x9f, 0x34, 0x80, 0x5c, 0x45, 0x2c, 0x9b, 0x76, 0xd5, 0x1b, 0x8f, 0xcc, 0xc3, 0xb8, 0xf5,
];
const PAN115_RSA_MOD_HEX: &str = "8686980c0f5a24c4b9d43020cd2c22703ff3f450756529058b1cf88f09b8602136477198a6e2683149659bd122c33592fdb5ad47944ad1ea4d36c6b172aad6338c3bb6ac6227502d010993ac967d1aef00f0c8e038de2e4d3bc2ec368af2e9f10a6f1eda4f7262f136420c07c331b871bf139f74f3010e3c4fe57df3afb71683";

fn pan115_xor(src: &[u8], key: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; src.len()];
    let offset = src.len() & 0b11;
    for i in 0..offset {
        out[i] = src[i] ^ key[i % key.len()];
    }
    let mut pos = offset;
    while pos < src.len() {
        let end = (pos + key.len()).min(src.len());
        for j in pos..end {
            out[j] = src[j] ^ key[j - pos];
        }
        pos = end;
    }
    out
}

fn pan115_gen_key(rand_key: &[u8], sk_len: usize) -> Vec<u8> {
    let mut out = vec![0u8; sk_len];
    let mut length = sk_len * (sk_len - 1);
    let mut index = 0usize;
    for i in 0..sk_len {
        let x = rand_key[i].wrapping_add(PAN115_G_KTS[index]);
        out[i] = PAN115_G_KTS[length] ^ x;
        length = length.saturating_sub(sk_len);
        index += sk_len;
    }
    out
}

fn pan115_modulus() -> &'static BigUint {
    static MOD: OnceLock<BigUint> = OnceLock::new();
    MOD.get_or_init(|| {
        BigUint::parse_bytes(PAN115_RSA_MOD_HEX.as_bytes(), 16)
            .expect("PAN115_RSA_MOD_HEX is valid hex")
    })
}

pub fn pan115_encrypt(input: &str) -> String {
    let modulus = pan115_modulus();
    let exp = BigUint::from(0x10001u32);
    let mut tmp = pan115_xor(input.as_bytes(), &[0x8d, 0xa5, 0xa5, 0x8d]);
    tmp.reverse();
    let body = pan115_xor(
        &tmp,
        &[0x78, 0x06, 0xad, 0x4c, 0x33, 0x86, 0x5d, 0x18, 0x4c, 0x01, 0x3f, 0x46],
    );
    let mut xor_text = vec![0u8; 16 + body.len()];
    xor_text[16..].copy_from_slice(&body);

    let mut cipher_data = Vec::with_capacity(xor_text.len().div_ceil(117) * 128);
    for chunk in xor_text.chunks(117) {
        let mut block = [0u8; 128];
        for b in &mut block[1..(127 - chunk.len())] {
            *b = 0x02;
        }
        block[(128 - chunk.len())..].copy_from_slice(chunk);
        let m = BigUint::from_bytes_be(&block);
        let c = m.modpow(&exp, modulus).to_bytes_be();
        if c.len() < 128 {
            cipher_data.extend(std::iter::repeat_n(0u8, 128 - c.len()));
            cipher_data.extend_from_slice(&c);
        } else {
            cipher_data.extend_from_slice(&c[c.len() - 128..]);
        }
    }
    base64::engine::general_purpose::STANDARD.encode(cipher_data)
}

pub fn pan115_decrypt(cipher_b64: &str) -> AppResult<String> {
    let modulus = pan115_modulus();
    let exp = BigUint::from(0x10001u32);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(cipher_b64.trim().as_bytes())
        .map_err(|e| AppError::msg(format!("115 Base64 解码失败: {e}")))?;
    let mut plain = Vec::new();
    for chunk in bytes.chunks(128) {
        let c = BigUint::from_bytes_be(chunk);
        let p = c.modpow(&exp, modulus).to_bytes_be();
        if let Some(pos) = p.iter().position(|&b| b == 0) {
            plain.extend_from_slice(&p[pos + 1..]);
        }
    }
    if plain.len() < 16 {
        return Err(AppError::msg("115 解密数据长度不足"));
    }
    let key_l = pan115_gen_key(&plain[..16], 12);
    let mut tmp = pan115_xor(&plain[16..], &key_l);
    tmp.reverse();
    let out = pan115_xor(&tmp, &[0x8d, 0xa5, 0xa5, 0x8d]);
    String::from_utf8(out).map_err(|_| AppError::msg("115 解密明文非有效 UTF-8"))
}

fn value_to_id(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn merge_cookie_field(cookie: &str, key: &str, value: &str) -> String {
    let mut parts: Vec<String> = cookie
        .split(';')
        .map(str::trim)
        .filter(|p| !p.is_empty() && !p.starts_with(&format!("{key}=")))
        .map(ToString::to_string)
        .collect();
    parts.push(format!("{key}={value}"));
    parts.join("; ")
}

fn extract_cookie_field(cookie: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}=");
    cookie
        .split(';')
        .map(str::trim)
        .find_map(|p| p.strip_prefix(&prefix).map(ToString::to_string))
}

fn collect_set_cookies(headers: &HeaderMap) -> String {
    headers
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|s| s.split(';').next().map(str::trim))
        .filter(|s| s.contains('='))
        .collect::<Vec<_>>()
        .join("; ")
}

fn merge_cookie_strings(a: &str, b: &str) -> String {
    let mut map: HashMap<String, String> = HashMap::new();
    for src in [a, b] {
        for pair in src.split(';').map(str::trim) {
            if let Some((k, v)) = pair.split_once('=') {
                map.insert(k.trim().to_string(), v.trim().to_string());
            }
        }
    }
    map.into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_all_seven_netdisk_share_formats_and_passcodes() {
        let samples = [
            ("夸克 https://pan.quark.cn/s/abc123def456 提取码：q1w2", "quark", "q1w2"),
            ("https://drive.uc.cn/s/9a8b7c6d5e4f?public=1", "uc", ""),
            ("链接: https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=xyzw", "baidu", "xyzw"),
            ("https://cloud.189.cn/t/6vY7b8N9m0 (访问码: 4321)", "tianyi", "4321"),
            ("https://www.123684.com/s/ABCD-1234 提取码: 9k8j", "pan123", "9k8j"),
            ("https://yun.139.com/shareweb/#/w/i/2qW3e4R5t6Y", "cmcc", ""),
            ("https://115cdn.com/s/sw3abcd1234?password=abcd", "pan115", "abcd"),
        ];
        for (txt, expected_provider, expected_pwd) in samples {
            let d = detect_netdisk_share(txt, "").unwrap_or_else(|| panic!("failed on {txt}"));
            assert_eq!(d.provider, expected_provider);
            assert_eq!(d.passcode, expected_pwd);
        }
    }

    #[test]
    fn roundtrips_cmcc_aes_128_cbc_and_session_id() {
        let plain = r#"{"hello":"移动云盘139","num":42}"#;
        let enc = cmcc_aes_encrypt(plain).unwrap();
        let dec = cmcc_aes_decrypt(&enc).unwrap();
        assert_eq!(dec, plain);

        let sid = encode_netdisk_session_id("pan123", "https://www.123684.com/s/test", "1234", "测试片名");
        let tok = decode_netdisk_session_id(&sid).unwrap();
        assert_eq!(tok.p, "pan123");
        assert_eq!(tok.k, "1234");
        assert_eq!(tok.t, "测试片名");
    }

    #[test]
    fn encodes_pan115_rsa_payload_non_empty() {
        let plain = r#"{"share_code":"abc","receive_code":"1234","file_id":"999"}"#;
        let b64 = pan115_encrypt(plain);
        assert!(!b64.is_empty());
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&b64)
                .unwrap()
                .len(),
            128
        );
        // Asymmetric RSA public exponent (e=65537): deterministic block & rejects invalid short ciphertexts
        assert_eq!(pan115_encrypt(plain), b64);
        assert!(pan115_decrypt("invalid-base64!").is_err());
    }

    #[test]
    fn filters_enabled_netdisk_providers_and_pansou_cloud_types() {
        let mut settings = AppSettings::default();
        settings.quark.enabled = false;
        settings.netdisk.baidu.enabled = true;
        settings.netdisk.pan123.enabled = true;
        settings.netdisk.cmcc.enabled = true;
        settings.netdisk.pan115.enabled = true;

        let enabled = enabled_netdisk_providers(&settings);
        assert_eq!(enabled, vec!["baidu", "pan123", "cmcc", "pan115"]);

        let default_types = filter_enabled_pansou_cloud_types(&enabled, None);
        assert_eq!(default_types, vec!["baidu", "123", "mobile", "115"]);

        let requested = vec!["quark".into(), "baidu".into(), "139".into(), "aliyun".into()];
        let filtered = filter_enabled_pansou_cloud_types(&enabled, Some(&requested));
        assert_eq!(filtered, vec!["baidu", "mobile"]);
    }

    #[tokio::test]
    async fn runs_lru_temp_cleanup_across_all_netdisk_providers() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let quark = Arc::new(QuarkService::new(db.clone()).unwrap());
        let mgr = NetDiskManager::new(db.clone(), quark).unwrap();

        for (i, ts) in [100i64, 200, 300].into_iter().enumerate() {
            db.upsert_netdisk_saved_file(&NetdiskSavedFileRecord {
                provider: "baidu".into(),
                saved_fid: format!("bd_fid_{i}"),
                share_id: "s1".into(),
                orig_fid: format!("orig_{i}"),
                file_name: format!("ep{i}.mp4"),
                size: 1024,
                folder_fid: String::new(),
                folder_path: "/PrismPlay_Temp".into(),
                last_accessed_at: ts,
                created_at: ts,
            })
            .unwrap();
        }
        for (i, ts) in [150i64, 250].into_iter().enumerate() {
            db.upsert_netdisk_saved_file(&NetdiskSavedFileRecord {
                provider: "pan115".into(),
                saved_fid: format!("p115_fid_{i}"),
                share_id: "s2".into(),
                orig_fid: format!("orig_{i}"),
                file_name: format!("m{i}.mkv"),
                size: 2048,
                folder_fid: String::new(),
                folder_path: "/PrismPlay_Temp".into(),
                last_accessed_at: ts,
                created_at: ts,
            })
            .unwrap();
        }

        let mut settings = AppSettings::default();
        settings.netdisk.baidu.enabled = true;
        settings.netdisk.baidu.auto_cleanup = true;
        settings.netdisk.baidu.max_temp_files = 1;
        settings.netdisk.pan115.enabled = true;
        settings.netdisk.pan115.auto_cleanup = true;
        settings.netdisk.pan115.max_temp_files = 1;

        let removed = mgr.run_lru_cleanup(&settings, "all", None, false).await.unwrap();
        assert_eq!(removed, 3);

        let baidu_left = db.list_netdisk_saved_files(Some("baidu")).unwrap();
        assert_eq!(baidu_left.len(), 1);
        assert_eq!(baidu_left[0].saved_fid, "bd_fid_2");

        let pan115_left = db.list_netdisk_saved_files(Some("pan115")).unwrap();
        assert_eq!(pan115_left.len(), 1);
        assert_eq!(pan115_left[0].saved_fid, "p115_fid_1");
    }
}
