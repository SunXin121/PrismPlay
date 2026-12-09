use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::http_client::{ssrf_redirect_policy, DEFAULT_BROWSER_UA, DEFAULT_LIVE_UA};
use crate::ssrf::is_local_or_private_http_url;
use crate::m3u8::extract_m3u_attr;
use crate::media_util::beijing_offset;
use crate::models::{
    EpgChannelSchedule, EpgProgramItem, IptvAggregatedChannel, IptvChannelItem, IptvChannelLine,
    IptvChannelsPayload, IptvLineProbeResult, IptvRefreshSummary, IptvSourceRecord,
};
use chrono::{DateTime, FixedOffset, NaiveDateTime, TimeZone, Utc};
use flate2::read::GzDecoder;
use futures_util::stream::{self, StreamExt};
use parking_lot::RwLock;
use quick_xml::escape::unescape;
use quick_xml::events::Event;
use quick_xml::Reader;
use regex::Regex;
use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE, USER_AGENT};
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

const DEFAULT_IPTV_UA: &str = DEFAULT_LIVE_UA;
const BROWSER_UA: &str = DEFAULT_BROWSER_UA;
const EPG_CACHE_TTL_SECS: i64 = 6 * 3600;
const MAX_PLAYLIST_BYTES: usize = 24 * 1024 * 1024;
const MAX_EPG_BYTES: usize = 48 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ParsedPlaylist {
    pub tvg_url: String,
    pub channels: Vec<IptvChannelItem>,
}

type EpgMap = HashMap<String, Vec<EpgProgramItem>>;

pub struct IptvService {
    public_client: Client,
    private_client: Client,
    public_probe_client: Client,
    private_probe_client: Client,
    epg_mem: RwLock<HashMap<String, (i64, Arc<EpgMap>)>>,
}

impl IptvService {
    pub fn new() -> AppResult<Self> {
        let public_client = Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(10))
            .redirect(ssrf_redirect_policy(false, 6))
            .build()?;
        let private_client = Client::builder()
            .timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(10))
            .redirect(ssrf_redirect_policy(true, 6))
            .build()?;
        let public_probe_client = Client::builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .redirect(ssrf_redirect_policy(false, 5))
            .build()?;
        let private_probe_client = Client::builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(4))
            .redirect(ssrf_redirect_policy(true, 5))
            .build()?;
        Ok(Self {
            public_client,
            private_client,
            public_probe_client,
            private_probe_client,
            epg_mem: RwLock::new(HashMap::new()),
        })
    }

    fn client_for(&self, url: &str) -> &Client {
        if is_local_or_private_http_url(url) {
            &self.private_client
        } else {
            &self.public_client
        }
    }

    fn probe_client_for(&self, url: &str) -> &Client {
        if is_local_or_private_http_url(url) {
            &self.private_probe_client
        } else {
            &self.public_probe_client
        }
    }

    /// Import any live stubs synced from MoonTV config.json or TVBox bridge (`KV_LIVE_CONFIG`).
    pub fn import_from_stubs(&self, db: &Database) -> AppResult<usize> {
        let stubs = db.list_live_source_stubs()?;
        let now = Utc::now().timestamp();
        let mut count = 0usize;
        for stub in stubs {
            if stub.key.trim().is_empty() {
                continue;
            }
            let existing = db.get_iptv_source(&stub.key)?;
            let from = if stub.key.starts_with("tvbox-live:") || stub.tvbox_config_url.is_some() {
                "tvbox".to_string()
            } else if stub.from.trim().is_empty() {
                "config".to_string()
            } else {
                stub.from.clone()
            };
            let proxy_mode = match stub.proxy_mode.trim() {
                "full" | "m3u8-only" | "direct" => stub.proxy_mode.clone(),
                _ => existing
                    .as_ref()
                    .map(|e| e.proxy_mode.clone())
                    .unwrap_or_else(|| "m3u8-only".into()),
            };
            let rec = IptvSourceRecord {
                key: stub.key.clone(),
                name: if stub.name.trim().is_empty() {
                    stub.key.clone()
                } else {
                    stub.name.clone()
                },
                url: stub.url.clone(),
                epg_url: stub.epg.clone(),
                ua: stub.ua.clone(),
                proxy_mode,
                allow_http: existing.as_ref().map(|e| e.allow_http).unwrap_or(true),
                cf_enhance: existing.as_ref().map(|e| e.cf_enhance).unwrap_or(false),
                enabled: !stub.disabled,
                from,
                channel_count: existing
                    .as_ref()
                    .map(|e| e.channel_count)
                    .unwrap_or(stub.channel_number),
                tvbox_channels_json: stub.tvbox_channels_json.clone(),
                last_refresh_at: existing.as_ref().and_then(|e| e.last_refresh_at),
                last_error: String::new(),
                updated_at: now,
            };
            db.upsert_iptv_source(&rec)?;
            count += 1;
        }
        Ok(count)
    }

    async fn fetch_text_with_cf_fallback(
        &self,
        url: &str,
        ua: &str,
        cf_enhance: bool,
    ) -> AppResult<(String, String)> {
        let effective_ua = if cf_enhance {
            BROWSER_UA
        } else if ua.trim().is_empty() {
            DEFAULT_IPTV_UA
        } else {
            ua.trim()
        };

        let client = self.client_for(url);
        let send_once = |use_ua: &str, browser_headers: bool| {
            let mut req = client.get(url).header(USER_AGENT, use_ua);
            if browser_headers {
                req = req
                    .header(
                        ACCEPT,
                        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    )
                    .header(ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8")
                    .header("Cache-Control", "no-cache");
            }
            req.send()
        };

        let mut resp = send_once(effective_ua, cf_enhance).await?;
        let status = resp.status();
        if (status.as_u16() == 403 || status.as_u16() == 503) && !cf_enhance {
            if let Ok(retry) = send_once(BROWSER_UA, true).await {
                if retry.status().is_success() {
                    resp = retry;
                }
            }
        }
        if !resp.status().is_success() {
            let cf = resp.headers().get("cf-mitigated").is_some();
            return Err(AppError::msg(format!(
                "拉取直播源失败: HTTP {}{}",
                resp.status().as_u16(),
                if cf { " (Cloudflare challenge)" } else { "" }
            )));
        }
        let final_url = resp.url().to_string();
        let bytes = resp.bytes().await?;
        if bytes.len() > MAX_PLAYLIST_BYTES {
            return Err(AppError::msg("直播源文件超过 24MB 限制"));
        }
        let text = String::from_utf8_lossy(&bytes).into_owned();
        Ok((text, final_url))
    }

    pub async fn refresh_source(&self, db: &Database, key: &str) -> AppResult<IptvChannelsPayload> {
        let mut src = db
            .get_iptv_source(key)?
            .ok_or_else(|| AppError::msg(format!("未找到 IPTV 直播源: {key}")))?;
        let settings = db.load_settings_arc()?;
        let default_ua = if src.ua.trim().is_empty() {
            settings.live.default_ua.as_str()
        } else {
            src.ua.as_str()
        };

        let parsed_res: AppResult<ParsedPlaylist> = async {
            if let Some(ref json_str) = src.tvbox_channels_json {
                if src.url.trim().is_empty() && !json_str.trim().is_empty() {
                    let val: Value = serde_json::from_str(json_str)
                        .map_err(|e| AppError::msg(format!("TVBox 直播分组 JSON 无效: {e}")))?;
                    return Ok(parse_tvbox_live_groups(&src.key, &val, None));
                }
            }
            let url = src.url.trim();
            if url.is_empty() {
                return Err(AppError::msg("直播源地址为空"));
            }
            if !src.allow_http && url.to_ascii_lowercase().starts_with("http://") {
                return Err(AppError::msg("当前直播源已禁用明文 HTTP，请改用 HTTPS 或开启允许 HTTP"));
            }
            // Local file support for desktop users
            if !url.starts_with("http://") && !url.starts_with("https://") {
                let text = std::fs::read_to_string(url)
                    .map_err(|e| AppError::msg(format!("读取本地直播源文件失败: {e}")))?;
                return Ok(parse_live_playlist(&src.key, &text, None));
            }
            let (text, final_url) = self
                .fetch_text_with_cf_fallback(url, default_ua, src.cf_enhance)
                .await?;
            Ok(parse_live_playlist(&src.key, &text, Some(&final_url)))
        }
        .await;

        let now = Utc::now().timestamp();
        match parsed_res {
            Ok(parsed) => {
                let epg_url = if !src.epg_url.trim().is_empty() {
                    src.epg_url.trim().to_string()
                } else {
                    parsed.tvg_url.clone()
                };
                let channels: Vec<IptvChannelItem> = if src.allow_http {
                    parsed.channels
                } else {
                    parsed
                        .channels
                        .into_iter()
                        .filter(|c| !c.url.to_ascii_lowercase().starts_with("http://"))
                        .collect()
                };
                let aggregated = aggregate_channels(&channels);
                let groups = collect_groups(&channels);
                let payload = IptvChannelsPayload {
                    source_key: src.key.clone(),
                    epg_url: epg_url.clone(),
                    channels,
                    aggregated,
                    groups,
                    updated_at: now,
                };
                let json = serde_json::to_string(&payload)?;
                db.save_iptv_channels_cache(&src.key, &json, now)?;
                src.channel_count = payload.channels.len();
                src.last_refresh_at = Some(now);
                src.last_error.clear();
                src.updated_at = now;
                db.upsert_iptv_source(&src)?;

                // Best-effort warm EPG cache in background
                if !epg_url.is_empty() {
                    let _ = self.load_epg_map(db, &epg_url, default_ua, true).await;
                }
                Ok(payload)
            }
            Err(err) => {
                src.last_error = err.to_string();
                src.updated_at = now;
                let _ = db.upsert_iptv_source(&src);
                Err(err)
            }
        }
    }

    pub async fn get_channels(
        &self,
        db: &Database,
        key: &str,
        force_refresh: bool,
    ) -> AppResult<IptvChannelsPayload> {
        if !force_refresh {
            if let Some((json, updated_at)) = db.get_iptv_channels_cache(key)? {
                let settings = db.load_settings_arc()?;
                let ttl = (settings.live.refresh_interval_hours.max(1) as i64) * 3600;
                if Utc::now().timestamp() - updated_at < ttl {
                    if let Ok(payload) = serde_json::from_str::<IptvChannelsPayload>(&json) {
                        return Ok(payload);
                    }
                }
            }
        }
        match self.refresh_source(db, key).await {
            Ok(p) => Ok(p),
            Err(e) => {
                // Fallback to stale cache if offline
                if !force_refresh {
                    if let Some((json, _)) = db.get_iptv_channels_cache(key)? {
                        if let Ok(payload) = serde_json::from_str::<IptvChannelsPayload>(&json) {
                            return Ok(payload);
                        }
                    }
                }
                Err(e)
            }
        }
    }

    pub async fn refresh_all_enabled(&self, db: &Database) -> AppResult<IptvRefreshSummary> {
        let _ = self.import_from_stubs(db);
        let sources: Vec<IptvSourceRecord> = db
            .list_iptv_sources()?
            .into_iter()
            .filter(|s| s.enabled)
            .collect();
        if sources.is_empty() {
            return Ok(IptvRefreshSummary {
                refreshed_count: 0,
                failed_count: 0,
                total_channels: 0,
                details: Vec::new(),
                message: "暂无已启用的 IPTV 直播源".into(),
            });
        }
        let mut refreshed = 0usize;
        let mut failed = 0usize;
        let mut total_channels = 0usize;
        let mut details = Vec::new();
        for src in sources {
            match self.refresh_source(db, &src.key).await {
                Ok(p) => {
                    refreshed += 1;
                    total_channels += p.channels.len();
                    details.push(format!("{}: {} 个频道", src.name, p.channels.len()));
                }
                Err(e) => {
                    failed += 1;
                    details.push(format!("{}: 失败 ({e})", src.name));
                }
            }
        }
        let message = format!(
            "刷新完成：成功 {refreshed} 个源（共 {total_channels} 频道），失败 {failed} 个"
        );
        Ok(IptvRefreshSummary {
            refreshed_count: refreshed,
            failed_count: failed,
            total_channels,
            details,
            message,
        })
    }

    async fn load_epg_map(
        &self,
        db: &Database,
        epg_url: &str,
        ua: &str,
        force: bool,
    ) -> AppResult<Arc<EpgMap>> {
        let url = epg_url.trim();
        if url.is_empty() {
            return Ok(Arc::new(HashMap::new()));
        }
        let now = Utc::now().timestamp();
        if !force {
            if let Some((ts, map)) = self.epg_mem.read().get(url) {
                if now - *ts < EPG_CACHE_TTL_SECS {
                    return Ok(Arc::clone(map));
                }
            }
            if let Some((json, ts)) = db.get_epg_cache(url)? {
                if now - ts < EPG_CACHE_TTL_SECS {
                    if let Ok(map) = serde_json::from_str::<EpgMap>(&json) {
                        let shared = Arc::new(map);
                        let mut guard = self.epg_mem.write();
                        while guard.len() >= 4 {
                            if let Some(oldest) = guard
                                .iter()
                                .min_by_key(|(_, (t, _))| *t)
                                .map(|(k, _)| k.clone())
                            {
                                guard.remove(&oldest);
                            } else {
                                break;
                            }
                        }
                        guard.insert(url.to_string(), (ts, Arc::clone(&shared)));
                        return Ok(shared);
                    }
                }
            }
        }

        let effective_ua = if ua.trim().is_empty() {
            DEFAULT_IPTV_UA
        } else {
            ua.trim()
        };
        let bytes = if !url.starts_with("http://") && !url.starts_with("https://") {
            std::fs::read(url).map_err(|e| AppError::msg(format!("读取本地 EPG 失败: {e}")))?
        } else {
            let resp = self
                .client_for(url)
                .get(url)
                .header(USER_AGENT, effective_ua)
                .send()
                .await?;
            if !resp.status().is_success() {
                return Err(AppError::msg(format!(
                    "EPG 下载失败: HTTP {}",
                    resp.status().as_u16()
                )));
            }
            resp.bytes().await?.to_vec()
        };
        if bytes.len() > MAX_EPG_BYTES {
            return Err(AppError::msg("EPG 文件超过 48MB 限制"));
        }

        let xml_text = decode_maybe_gzip(&bytes, url)?;
        let map = parse_xmltv_epg(&xml_text);
        if let Ok(json) = serde_json::to_string(&map) {
            let _ = db.save_epg_cache(url, &json, now);
        }
        let shared = Arc::new(map);
        {
            let mut guard = self.epg_mem.write();
            while guard.len() >= 4 {
                if let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, (t, _))| *t)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest);
                } else {
                    break;
                }
            }
            guard.insert(url.to_string(), (now, Arc::clone(&shared)));
        }
        Ok(shared)
    }

    pub async fn query_epg(
        &self,
        db: &Database,
        epg_url: &str,
        tvg_id: &str,
        channel_name: &str,
        date_ymd: Option<&str>,
        force: bool,
    ) -> AppResult<EpgChannelSchedule> {
        let settings = db.load_settings_arc()?;
        let map = match self
            .load_epg_map(db, epg_url, &settings.live.default_ua, force)
            .await
        {
            Ok(m) => m,
            Err(_) if !force => Arc::new(HashMap::new()),
            Err(e) => return Err(e),
        };

        let candidates = [
            normalize_channel_key(tvg_id),
            normalize_channel_key(channel_name),
            tvg_id.trim().to_ascii_lowercase(),
            channel_name.trim().to_ascii_lowercase(),
        ];

        let mut programs: Vec<EpgProgramItem> = Vec::new();
        for key in &candidates {
            if key.is_empty() {
                continue;
            }
            if let Some(list) = map.get(key) {
                programs = list.clone();
                break;
            }
        }
        // Fallback prefix/substring fuzzy lookup (e.g., CCTV-1 综合 vs CCTV1)
        if programs.is_empty() {
            let norm = normalize_channel_key(channel_name);
            if norm.len() >= 3 {
                if let Some((_, list)) = map
                    .iter()
                    .find(|(k, _)| k.as_str() == norm || k.contains(&norm) || norm.contains(k.as_str()))
                {
                    programs = list.clone();
                }
            }
        }

        if let Some(ymd) = date_ymd.filter(|s| !s.trim().is_empty()) {
            let clean = ymd.replace('-', "");
            if clean.len() == 8 {
                let c_bytes = clean.as_bytes();
                let dashed = format!(
                    "{}-{}-{}",
                    &clean[0..4],
                    &clean[4..6],
                    &clean[6..8]
                );
                programs.retain(|p| p.start.starts_with(&dashed) || p.start.as_bytes().starts_with(c_bytes));
            }
        }
        programs.sort_by_key(|p| p.start_ts);

        let now = Utc::now().timestamp();
        let now_index = programs
            .iter()
            .position(|p| p.start_ts <= now && now < p.end_ts);

        Ok(EpgChannelSchedule {
            channel: if channel_name.trim().is_empty() {
                tvg_id.to_string()
            } else {
                channel_name.to_string()
            },
            epg_url: epg_url.to_string(),
            programs,
            now_index,
        })
    }

    pub async fn probe_lines(
        &self,
        urls: Vec<String>,
        ua: Option<&str>,
    ) -> Vec<IptvLineProbeResult> {
        let effective_ua = ua
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_IPTV_UA)
            .to_string();

        stream::iter(urls.into_iter().take(24))
            .map(|url| {
                let client = self.probe_client_for(&url).clone();
                let ua = effective_ua.clone();
                async move {
                    let started = Instant::now();
                    let req = client
                        .get(&url)
                        .header(USER_AGENT, &ua)
                        .header("Range", "bytes=0-131071");
                    match req.send().await {
                        Ok(mut resp) => {
                            let status = resp.status();
                            let latency_ms = started.elapsed().as_millis() as u64;
                            let ct = resp
                                .headers()
                                .get(reqwest::header::CONTENT_TYPE)
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_string();
                            if !status.is_success() && status.as_u16() != 206 {
                                return IptvLineProbeResult {
                                    url,
                                    ok: false,
                                    status_code: Some(status.as_u16()),
                                    latency_ms,
                                    first_byte_ms: latency_ms,
                                    speed_bps: 0,
                                    content_type: ct,
                                    error: Some(format!("HTTP {}", status.as_u16())),
                                };
                            }
                            let mut total = 0usize;
                            let mut first_byte_ms = latency_ms;
                            let dl_start = Instant::now();
                            while let Ok(Some(chunk)) = resp.chunk().await {
                                if total == 0 {
                                    first_byte_ms = started.elapsed().as_millis() as u64;
                                }
                                total += chunk.len();
                                if total >= 128 * 1024 || dl_start.elapsed() > Duration::from_secs(2)
                                {
                                    break;
                                }
                            }
                            let secs = dl_start.elapsed().as_secs_f64().max(0.01);
                            let speed_bps = ((total as f64) / secs) as u64;
                            IptvLineProbeResult {
                                url,
                                ok: true,
                                status_code: Some(status.as_u16()),
                                latency_ms,
                                first_byte_ms,
                                speed_bps,
                                content_type: ct,
                                error: None,
                            }
                        }
                        Err(e) => IptvLineProbeResult {
                            url,
                            ok: false,
                            status_code: None,
                            latency_ms: started.elapsed().as_millis() as u64,
                            first_byte_ms: 0,
                            speed_bps: 0,
                            content_type: String::new(),
                            error: Some(if e.is_timeout() {
                                "连接超时".into()
                            } else {
                                e.to_string()
                            }),
                        },
                    }
                }
            })
            .buffer_unordered(6)
            .collect()
            .await
    }
}

// ─── Playlist Parsers (M3U / TXT / TVBox JSON) ───────────────────────────────

fn strip_bom(s: &str) -> &str {
    s.trim_start_matches('\u{FEFF}')
}

pub fn is_m3u_content(content: &str) -> bool {
    let norm = strip_bom(content).trim();
    norm.contains("#EXTM3U") || norm.contains("#EXTINF")
}

pub fn parse_live_playlist(
    source_key: &str,
    content: &str,
    base_url: Option<&str>,
) -> ParsedPlaylist {
    let norm = strip_bom(content).trim();
    if norm.starts_with('{') || norm.starts_with('[') {
        if let Ok(val) = serde_json::from_str::<Value>(norm) {
            return parse_tvbox_live_groups(source_key, &val, base_url);
        }
    }
    if is_m3u_content(norm) {
        parse_m3u(source_key, norm, base_url)
    } else {
        parse_txt_live(source_key, norm)
    }
}

fn attr_regex(name: &str, line: &str) -> String {
    extract_m3u_attr(line, name).unwrap_or_default()
}

fn resolve_url(raw: &str, base_url: Option<&str>) -> String {
    let t = raw.trim();
    if t.starts_with("http://")
        || t.starts_with("https://")
        || t.starts_with("rtmp://")
        || t.starts_with("rtsp://")
        || t.starts_with("udp://")
        || t.starts_with("rtp://")
    {
        return t.to_string();
    }
    if let Some(base) = base_url {
        if let Ok(b) = Url::parse(base) {
            if let Ok(joined) = b.join(t) {
                return joined.to_string();
            }
        }
    }
    t.to_string()
}

pub fn parse_m3u(source_key: &str, content: &str, base_url: Option<&str>) -> ParsedPlaylist {
    static TVG_URL_RE: OnceLock<Regex> = OnceLock::new();
    let tvg_re = TVG_URL_RE
        .get_or_init(|| Regex::new(r#"(?i)(?:x-tvg-url|url-tvg)\s*=\s*"([^"]*)""#).unwrap());

    let lines: Vec<&str> = content
        .lines()
        .map(|l| strip_bom(l).trim())
        .filter(|l| !l.is_empty())
        .collect();

    let mut tvg_url = String::new();
    let mut channels = Vec::new();
    let mut i = 0usize;

    while i < lines.len() {
        let line = lines[i];
        if line.starts_with("#EXTM3U") {
            if let Some(caps) = tvg_re.captures(line) {
                if let Some(m) = caps.get(1) {
                    tvg_url = m
                        .as_str()
                        .split(',')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                }
            }
            i += 1;
            continue;
        }
        if line.starts_with("#EXTINF:") {
            let mut tvg_id = attr_regex("tvg-id", line);
            let tvg_name = attr_regex("tvg-name", line);
            let logo = attr_regex("tvg-logo", line);
            let group_raw = attr_regex("group-title", line);
            let group = if group_raw.is_empty() {
                "无分组".to_string()
            } else {
                group_raw
            };
            let title = line
                .rsplit_once(',')
                .map(|(_, t)| t.trim().to_string())
                .unwrap_or_default();
            let name = if !title.is_empty() {
                title
            } else {
                tvg_name.clone()
            };
            if tvg_id.is_empty() {
                tvg_id = if !tvg_name.is_empty() {
                    tvg_name
                } else {
                    name.clone()
                };
            }

            let mut next = i + 1;
            while next < lines.len()
                && lines[next].starts_with('#')
                && !lines[next].starts_with("#EXTINF:")
            {
                next += 1;
            }
            if next < lines.len() && !lines[next].starts_with('#') {
                let raw_url = lines[next];
                let url = resolve_url(raw_url, base_url);
                if !name.is_empty() && !url.is_empty() {
                    channels.push(IptvChannelItem {
                        id: format!("{source_key}-{}", channels.len()),
                        source_key: source_key.to_string(),
                        tvg_id,
                        name,
                        logo,
                        group,
                        url,
                    });
                }
                i = next + 1;
                continue;
            }
        }
        i += 1;
    }

    ParsedPlaylist { tvg_url, channels }
}

pub fn parse_txt_live(source_key: &str, content: &str) -> ParsedPlaylist {
    let mut channels = Vec::new();
    let mut current_group = "无分组".to_string();

    for raw in content.lines() {
        let line = strip_bom(raw).trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name_raw, val_raw)) = line.split_once(',') else {
            continue;
        };
        let name = name_raw.trim();
        let val = val_raw.trim();
        if name.is_empty() || val.is_empty() {
            continue;
        }
        if val.eq_ignore_ascii_case("#genre#") {
            current_group = name.to_string();
            continue;
        }
        // TXT format supports multiple candidate URLs separated by '#'
        for part in val.split('#') {
            let u = part.trim();
            let lower = u.to_ascii_lowercase();
            if lower.starts_with("http://")
                || lower.starts_with("https://")
                || lower.starts_with("rtmp://")
                || lower.starts_with("rtsp://")
            {
                channels.push(IptvChannelItem {
                    id: format!("{source_key}-{}", channels.len()),
                    source_key: source_key.to_string(),
                    tvg_id: name.to_string(),
                    name: name.to_string(),
                    logo: String::new(),
                    group: current_group.clone(),
                    url: u.to_string(),
                });
            }
        }
    }

    ParsedPlaylist {
        tvg_url: String::new(),
        channels,
    }
}

pub fn parse_tvbox_live_groups(
    source_key: &str,
    value: &Value,
    base_url: Option<&str>,
) -> ParsedPlaylist {
    let mut channels = Vec::new();
    fn visit(
        source_key: &str,
        val: &Value,
        group: &str,
        base_url: Option<&str>,
        out: &mut Vec<IptvChannelItem>,
    ) {
        if let Some(arr) = val.as_array() {
            for item in arr {
                visit(source_key, item, group, base_url, out);
            }
            return;
        }
        let Some(obj) = val.as_object() else {
            return;
        };
        if let Some(children) = obj.get("channels").or_else(|| obj.get("channel")) {
            if children.is_array() {
                let next_group = obj
                    .get("name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(group);
                visit(source_key, children, next_group, base_url, out);
                return;
            }
        }
        for container_key in ["groups", "data"] {
            if let Some(inner) = obj.get(container_key) {
                visit(source_key, inner, group, base_url, out);
                return;
            }
        }
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if name.is_empty() {
            return;
        }
        let mut urls: Vec<String> = Vec::new();
        if let Some(arr) = obj.get("urls").and_then(|v| v.as_array()) {
            for u in arr {
                if let Some(s) = u.as_str() {
                    if !s.trim().is_empty() {
                        urls.push(s.trim().to_string());
                    }
                }
            }
        } else if let Some(s) = obj
            .get("url")
            .or_else(|| obj.get("urls"))
            .and_then(|v| v.as_str())
        {
            if !s.trim().is_empty() {
                urls.push(s.trim().to_string());
            }
        }
        let tvg_id = obj
            .get("tvgId")
            .or_else(|| obj.get("tvg-id"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(name)
            .to_string();
        let logo = obj
            .get("logo")
            .or_else(|| obj.get("tvg-logo"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let ch_group = obj
            .get("group")
            .or_else(|| obj.get("group-title"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(group)
            .to_string();
        for u in urls {
            let resolved = resolve_url(&u, base_url);
            if resolved.is_empty() {
                continue;
            }
            out.push(IptvChannelItem {
                id: format!("{source_key}-{}", out.len()),
                source_key: source_key.to_string(),
                tvg_id: tvg_id.clone(),
                name: name.to_string(),
                logo: logo.clone(),
                group: ch_group.clone(),
                url: resolved,
            });
        }
    }
    visit(source_key, value, "无分组", base_url, &mut channels);
    ParsedPlaylist {
        tvg_url: String::new(),
        channels,
    }
}

pub fn normalize_channel_key(name: &str) -> String {
    name.trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| !matches!(c, ' ' | '-' | '_' | '·' | '[' | ']' | '(' | ')' | '（' | '）'))
        .collect()
}

pub fn aggregate_channels(channels: &[IptvChannelItem]) -> Vec<IptvAggregatedChannel> {
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, IptvAggregatedChannel> = HashMap::new();
    let mut seen_urls: HashMap<String, HashSet<String>> = HashMap::new();

    for ch in channels {
        let key = format!(
            "{}::{}",
            ch.group.trim(),
            normalize_channel_key(&ch.name)
        );
        let entry = map.entry(key.clone()).or_insert_with(|| {
            order.push(key.clone());
            IptvAggregatedChannel {
                key: key.clone(),
                name: ch.name.clone(),
                tvg_id: ch.tvg_id.clone(),
                logo: ch.logo.clone(),
                group: ch.group.clone(),
                lines: Vec::new(),
            }
        });
        if entry.logo.is_empty() && !ch.logo.is_empty() {
            entry.logo = ch.logo.clone();
        }
        let url_set = seen_urls.entry(key).or_default();
        if url_set.insert(ch.url.clone()) {
            let idx = entry.lines.len() + 1;
            let host_hint = Url::parse(&ch.url)
                .ok()
                .and_then(|u| u.host_str().map(str::to_string))
                .unwrap_or_default();
            let label = if host_hint.is_empty() {
                format!("线路 {idx}")
            } else {
                format!("线路 {idx} ({host_hint})")
            };
            entry.lines.push(IptvChannelLine {
                id: ch.id.clone(),
                source_key: ch.source_key.clone(),
                url: ch.url.clone(),
                label,
            });
        }
    }

    order
        .into_iter()
        .filter_map(|k| map.remove(&k))
        .collect()
}

fn collect_groups(channels: &[IptvChannelItem]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for ch in channels {
        if seen.insert(ch.group.clone()) {
            out.push(ch.group.clone());
        }
    }
    out
}

// ─── XMLTV EPG Parser (plain & .gz) ──────────────────────────────────────────

fn decode_maybe_gzip(bytes: &[u8], url: &str) -> AppResult<String> {
    let is_gz = (bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b)
        || url.to_ascii_lowercase().ends_with(".gz");
    if is_gz {
        let mut decoder = GzDecoder::new(bytes);
        let mut out = String::new();
        decoder
            .read_to_string(&mut out)
            .map_err(|e| AppError::msg(format!("解压 GZIP EPG 失败: {e}")))?;
        Ok(out)
    } else {
        Ok(String::from_utf8_lossy(bytes).into_owned())
    }
}

fn parse_xmltv_time(raw: &str) -> (String, i64) {
    let trimmed = raw.trim();
    if trimmed.len() < 14 {
        return (trimmed.to_string(), 0);
    }
    let dt_part = &trimmed[..14];
    let Ok(naive) = NaiveDateTime::parse_from_str(dt_part, "%Y%m%d%H%M%S") else {
        return (trimmed.to_string(), 0);
    };
    let tz_part = trimmed[14..].trim();
    let offset_secs = if tz_part.len() >= 5
        && (tz_part.starts_with('+') || tz_part.starts_with('-'))
    {
        let sign = if tz_part.starts_with('-') { -1 } else { 1 };
        let h: i32 = tz_part[1..3].parse().unwrap_or(8);
        let m: i32 = tz_part[3..5].parse().unwrap_or(0);
        sign * (h * 3600 + m * 60)
    } else {
        8 * 3600 // default CST (+0800) for Chinese IPTV XMLTV feeds
    };
    let offset = FixedOffset::east_opt(offset_secs).unwrap_or_else(beijing_offset);
    let dt: DateTime<FixedOffset> = offset
        .from_local_datetime(&naive)
        .single()
        .unwrap_or_else(|| offset.from_utc_datetime(&naive));
    let formatted = dt.format("%Y-%m-%d %H:%M").to_string();
    (formatted, dt.timestamp())
}

pub fn parse_xmltv_epg(xml: &str) -> EpgMap {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut id_to_names: HashMap<String, Vec<String>> = HashMap::new();
    let mut programs: EpgMap = HashMap::new();

    let mut cur_channel_id: Option<String> = None;
    let mut in_display_name = false;
    let mut cur_prog_channel = String::new();
    let mut cur_prog: Option<EpgProgramItem> = None;
    let mut in_title = false;
    let mut in_desc = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.name();
                match name.as_ref() {
                    "channel" => {
                        cur_channel_id = e
                            .attributes()
                            .flatten()
                            .find(|a| a.key.as_ref() == "id")
                            .and_then(|a| unescape(&a.value).ok().map(|s| s.into_owned()));
                    }
                    "display-name" if cur_channel_id.is_some() => {
                        in_display_name = true;
                    }
                    "programme" => {
                        let mut ch = String::new();
                        let mut start_raw = String::new();
                        let mut end_raw = String::new();
                        for attr in e.attributes().flatten() {
                            let val = unescape(&attr.value)
                                .map(|s| s.into_owned())
                                .unwrap_or_default();
                            match attr.key.as_ref() {
                                "channel" => ch = val,
                                "start" => start_raw = val,
                                "stop" | "end" => end_raw = val,
                                _ => {}
                            }
                        }
                        let (start, start_ts) = parse_xmltv_time(&start_raw);
                        let (end, end_ts) = parse_xmltv_time(&end_raw);
                        cur_prog_channel = ch;
                        cur_prog = Some(EpgProgramItem {
                            start,
                            end,
                            start_ts,
                            end_ts,
                            title: String::new(),
                            desc: String::new(),
                        });
                    }
                    "title" if cur_prog.is_some() => in_title = true,
                    "desc" if cur_prog.is_some() => in_desc = true,
                    _ => {}
                }
            }
            Ok(Event::Text(t)) => {
                let text = unescape(t.as_ref())
                    .map(|s| s.into_owned())
                    .unwrap_or_default();
                if text.is_empty() {
                    continue;
                }
                if in_display_name {
                    if let Some(ref cid) = cur_channel_id {
                        id_to_names.entry(cid.clone()).or_default().push(text);
                    }
                } else if in_title {
                    if let Some(ref mut p) = cur_prog {
                        if p.title.is_empty() {
                            p.title = text;
                        }
                    }
                } else if in_desc {
                    if let Some(ref mut p) = cur_prog {
                        if p.desc.is_empty() {
                            p.desc = text;
                        }
                    }
                }
            }
            Ok(Event::CData(t)) => {
                let text = t.as_ref().trim().to_string();
                if text.is_empty() {
                    continue;
                }
                if in_display_name {
                    if let Some(ref cid) = cur_channel_id {
                        id_to_names.entry(cid.clone()).or_default().push(text);
                    }
                } else if in_title {
                    if let Some(ref mut p) = cur_prog {
                        if p.title.is_empty() {
                            p.title = text;
                        }
                    }
                } else if in_desc {
                    if let Some(ref mut p) = cur_prog {
                        if p.desc.is_empty() {
                            p.desc = text;
                        }
                    }
                }
            }
            Ok(Event::End(e)) => match e.name().as_ref() {
                "channel" => cur_channel_id = None,
                "display-name" => in_display_name = false,
                "title" => in_title = false,
                "desc" => in_desc = false,
                "programme" => {
                    if let Some(prog) = cur_prog.take() {
                        if !prog.title.is_empty() && !cur_prog_channel.is_empty() {
                            let mut keys = HashSet::new();
                            keys.insert(normalize_channel_key(&cur_prog_channel));
                            if let Some(names) = id_to_names.get(&cur_prog_channel) {
                                for n in names {
                                    keys.insert(normalize_channel_key(n));
                                }
                            }
                            for k in keys {
                                if !k.is_empty() {
                                    programs.entry(k).or_default().push(prog.clone());
                                }
                            }
                        }
                    }
                    cur_prog_channel.clear();
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    programs
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    #[test]
    fn parses_m3u_with_tvg_and_extvlcopt() {
        let raw = "\u{FEFF}#EXTM3U x-tvg-url=\"https://epg.example.com/e.xml.gz\"\n\
                   #EXTINF:-1 tvg-id=\"CCTV1\" tvg-name=\"CCTV-1\" tvg-logo=\"https://img/1.png\" group-title=\"央视\",CCTV-1 综合\n\
                   #EXTVLCOPT:http-user-agent=TestUA\n\
                   https://cdn1.example.com/cctv1.m3u8\n\
                   #EXTINF:-1 group-title=\"央视\",CCTV-1 综合\n\
                   https://cdn2.example.com/cctv1.m3u8\n";
        let parsed = parse_live_playlist("demo", raw, None);
        assert_eq!(parsed.tvg_url, "https://epg.example.com/e.xml.gz");
        assert_eq!(parsed.channels.len(), 2);
        assert_eq!(parsed.channels[0].group, "央视");
        assert_eq!(parsed.channels[0].tvg_id, "CCTV1");

        let agg = aggregate_channels(&parsed.channels);
        assert_eq!(agg.len(), 1);
        assert_eq!(agg[0].lines.len(), 2);
    }

    #[test]
    fn parses_txt_genre_and_hash_multi_urls() {
        let raw = "央视频道,#genre#\nCCTV1,http://a.test/1.m3u8#http://b.test/1.m3u8\n卫视频道,#genre#\n湖南卫视,https://c.test/hn.m3u8\n";
        let parsed = parse_live_playlist("txt", raw, None);
        assert_eq!(parsed.channels.len(), 3);
        assert_eq!(parsed.channels[0].group, "央视频道");
        assert_eq!(parsed.channels[2].group, "卫视频道");
    }

    #[test]
    fn parses_xmltv_plain_and_gzip() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <tv>
          <channel id="1"><display-name>CCTV-1</display-name></channel>
          <programme start="20261207190000 +0800" stop="20261207193000 +0800" channel="1">
            <title>新闻联播</title>
            <desc>每日新闻</desc>
          </programme>
        </tv>"#;
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(xml.as_bytes()).unwrap();
        let gz = enc.finish().unwrap();
        let decoded = decode_maybe_gzip(&gz, "https://x.test/e.xml.gz").unwrap();
        let map = parse_xmltv_epg(&decoded);
        let list = map.get("cctv1").expect("mapped display-name cctv1");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "新闻联播");
        assert_eq!(list[0].start, "2026-12-07 19:00");
        assert!(list[0].end_ts > list[0].start_ts);
    }
}
