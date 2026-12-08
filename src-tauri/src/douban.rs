use crate::error::{AppError, AppResult};
use crate::models::{
    BannerSlide, DoubanComment, DoubanCommentsResponse, DoubanDetail, DoubanItem,
    DoubanListResponse, DoubanPerson, DoubanRecommendationItem, DoubanSearchItem, DoubanSettings,
    DoubanTrailer,
};
use futures_util::{stream, StreamExt};
use parking_lot::RwLock;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use reqwest::{redirect, Client};
use scraper::{Html, Selector};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex as AsyncMutex;
use tracing::warn;

const DOUBAN_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DOUBAN_MOBILE_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1";
const DOUBAN_REFERER: &str = "https://movie.douban.com/";
const DOUBAN_MOBILE_REFERER: &str = "https://m.douban.com/";

const CDN_TENCENT_M_HOST: &str = "m.douban.cmliussss.net";
const CDN_TENCENT_MOVIE_HOST: &str = "movie.douban.cmliussss.net";
const CDN_ALI_M_HOST: &str = "m.douban.cmliussss.com";
const CDN_ALI_MOVIE_HOST: &str = "movie.douban.cmliussss.com";
const CORS_PROXY_ZWEI_PREFIX: &str = "https://ciao-cors.is-an.org/";

const TX_BANNER_API: &str = "https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage?video_appid=3000010&vversion_platform=2&vdevice_guid=a458b2024f8d6f14";

#[derive(Clone)]
struct CacheEntry<T> {
    value: T,
    expires_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DoubanProxyStrategy {
    pub proxy_type: String,
    pub proxy_url: String,
}

impl DoubanProxyStrategy {
    pub fn normalized(proxy_type: &str, proxy_url: &str) -> Self {
        let pt = proxy_type.trim().to_ascii_lowercase();
        let pu = proxy_url.trim().to_string();
        let effective = match pt.as_str() {
            "cmliussss-cdn-tencent" | "cmliussss-cdn-ali" | "cors-proxy-zwei" | "direct" => pt,
            "custom" if !pu.is_empty() => "custom".to_string(),
            _ => "direct".to_string(),
        };
        Self {
            proxy_type: effective,
            proxy_url: pu,
        }
    }

    pub fn label(&self) -> String {
        if self.proxy_type == "custom" {
            format!("custom({})", self.proxy_url)
        } else {
            self.proxy_type.clone()
        }
    }

    /// Distinguish between an HTTP/SOCKS transport proxy (`socks5://...`, `http://127.0.0.1:7890`)
    /// and a URL prefix / reverse proxy (`https://my-proxy.example.com/?url=` or `https://m.douban.mycdn.com`).
    fn is_transport_proxy(&self) -> bool {
        if self.proxy_type != "custom" {
            return false;
        }
        let lower = self.proxy_url.to_ascii_lowercase();
        if lower.starts_with("socks5://")
            || lower.starts_with("socks5h://")
            || lower.starts_with("socks4://")
        {
            return true;
        }
        if lower.contains("?url=") || lower.contains("{url}") {
            return false;
        }
        if let Ok(parsed) = url::Url::parse(&self.proxy_url) {
            let host = parsed.host_str().unwrap_or("");
            let is_local = host == "127.0.0.1"
                || host == "localhost"
                || host == "::1"
                || host.starts_with("192.168.")
                || host.starts_with("10.");
            let has_port = parsed.port().is_some();
            let empty_path = parsed.path().is_empty() || parsed.path() == "/";
            return is_local && has_port && empty_path && parsed.query().is_none();
        }
        false
    }
}

/// Rewrite a canonical `https://m.douban.com/...` or `https://movie.douban.com/...` URL
/// according to the selected proxy / CDN strategy.
pub fn rewrite_douban_url(target: &str, strategy: &DoubanProxyStrategy) -> String {
    match strategy.proxy_type.as_str() {
        "cmliussss-cdn-tencent" => target
            .replace("https://m.douban.com", &format!("https://{CDN_TENCENT_M_HOST}"))
            .replace(
                "https://movie.douban.com",
                &format!("https://{CDN_TENCENT_MOVIE_HOST}"),
            ),
        "cmliussss-cdn-ali" => target
            .replace("https://m.douban.com", &format!("https://{CDN_ALI_M_HOST}"))
            .replace(
                "https://movie.douban.com",
                &format!("https://{CDN_ALI_MOVIE_HOST}"),
            ),
        "cors-proxy-zwei" => format!(
            "{CORS_PROXY_ZWEI_PREFIX}{}",
            urlencoding_encode(target)
        ),
        "custom" if !strategy.is_transport_proxy() && !strategy.proxy_url.is_empty() => {
            let p = strategy.proxy_url.trim();
            if p.contains("{url}") {
                p.replace("{url}", &urlencoding_encode(target))
            } else if p.ends_with('=') || p.ends_with('/') && p.contains('?') {
                format!("{p}{}", urlencoding_encode(target))
            } else if p.ends_with('/') {
                format!("{p}{}", urlencoding_encode(target))
            } else if let (Ok(mut u), Ok(base)) = (url::Url::parse(target), url::Url::parse(p)) {
                let _ = u.set_scheme(base.scheme());
                let _ = u.set_host(base.host_str());
                let _ = u.set_port(base.port());
                let base_path = base.path().trim_end_matches('/');
                if !base_path.is_empty() {
                    let next_path = format!("{base_path}{}", u.path());
                    u.set_path(&next_path);
                }
                u.to_string()
            } else {
                format!("{p}{}", urlencoding_encode(target))
            }
        }
        _ => target.to_string(),
    }
}

fn urlencoding_encode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

fn year_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(19\d{2}|20\d{2})\b").unwrap())
}

fn extract_year_from_text(s: &str) -> String {
    year_regex()
        .captures(s)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_default()
}

pub struct DoubanService {
    default_client: Client,
    proxy_clients: RwLock<HashMap<String, Client>>,
    rate_gate: Arc<AsyncMutex<Option<Instant>>>,
    list_cache: RwLock<HashMap<String, CacheEntry<DoubanListResponse>>>,
    detail_cache: RwLock<HashMap<String, CacheEntry<DoubanDetail>>>,
    search_cache: RwLock<HashMap<String, CacheEntry<Vec<DoubanSearchItem>>>>,
    rec_cache: RwLock<HashMap<String, CacheEntry<Vec<DoubanRecommendationItem>>>>,
    comment_cache: RwLock<HashMap<String, CacheEntry<DoubanCommentsResponse>>>,
    banner_cache: RwLock<HashMap<String, CacheEntry<Vec<BannerSlide>>>>,
    backup_prefer_until: RwLock<Option<(String, Instant)>>,
}

impl DoubanService {
    pub fn new() -> AppResult<Self> {
        // Use manual redirect checking (limited policy) so we can detect sec.douban.com verification redirects cleanly
        let default_client = Client::builder()
            .pool_max_idle_per_host(4)
            .pool_idle_timeout(Duration::from_secs(25))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(16))
            .redirect(redirect::Policy::none())
            .build()?;
        Ok(Self {
            default_client,
            proxy_clients: RwLock::new(HashMap::new()),
            rate_gate: Arc::new(AsyncMutex::new(None)),
            list_cache: RwLock::new(HashMap::new()),
            detail_cache: RwLock::new(HashMap::new()),
            search_cache: RwLock::new(HashMap::new()),
            rec_cache: RwLock::new(HashMap::new()),
            comment_cache: RwLock::new(HashMap::new()),
            banner_cache: RwLock::new(HashMap::new()),
            backup_prefer_until: RwLock::new(None),
        })
    }

    pub fn clear_cache(&self) {
        self.list_cache.write().clear();
        self.detail_cache.write().clear();
        self.search_cache.write().clear();
        self.rec_cache.write().clear();
        self.comment_cache.write().clear();
        self.banner_cache.write().clear();
    }

    pub fn prune_expired(&self) {
        fn prune<T>(map: &mut HashMap<String, CacheEntry<T>>, max_len: usize) {
            let now = Instant::now();
            map.retain(|_, v| v.expires_at > now);
            while map.len() > max_len {
                if let Some(oldest) = map
                    .iter()
                    .min_by_key(|(_, v)| v.expires_at)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest);
                } else {
                    break;
                }
            }
            map.shrink_to_fit();
        }
        prune(&mut self.list_cache.write(), 48);
        prune(&mut self.detail_cache.write(), 48);
        prune(&mut self.search_cache.write(), 32);
        prune(&mut self.rec_cache.write(), 32);
        prune(&mut self.comment_cache.write(), 32);
        prune(&mut self.banner_cache.write(), 16);
    }

    fn client_for(&self, strategy: &DoubanProxyStrategy) -> AppResult<Client> {
        if !strategy.is_transport_proxy() {
            return Ok(self.default_client.clone());
        }
        let key = strategy.proxy_url.as_str();
        if let Some(c) = self.proxy_clients.read().get(key) {
            return Ok(c.clone());
        }
        let proxy = reqwest::Proxy::all(key)
            .map_err(|e| AppError::msg(format!("豆瓣代理地址无效: {e}")))?;
        let client = Client::builder()
            .proxy(proxy)
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(22))
            .redirect(redirect::Policy::none())
            .build()?;
        self.proxy_clients
            .write()
            .insert(key.to_string(), client.clone());
        Ok(client)
    }

    async fn throttle(&self, min_interval_ms: u64) {
        let interval_ms = min_interval_ms.clamp(0, 5000);
        if interval_ms == 0 {
            return;
        }
        let min_gap = Duration::from_millis(interval_ms);
        let mut last = self.rate_gate.lock().await;
        if let Some(prev) = *last {
            let elapsed = prev.elapsed();
            if elapsed < min_gap {
                tokio::time::sleep(min_gap - elapsed).await;
            }
        }
        *last = Some(Instant::now());
    }

    fn build_headers(cfg: &DoubanSettings, is_html: bool, is_mobile: bool) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            USER_AGENT,
            HeaderValue::from_static(if is_mobile { DOUBAN_MOBILE_UA } else { DOUBAN_UA }),
        );
        headers.insert(
            REFERER,
            HeaderValue::from_static(if is_mobile {
                DOUBAN_MOBILE_REFERER
            } else {
                DOUBAN_REFERER
            }),
        );
        if !is_html {
            headers.insert(
                ACCEPT,
                HeaderValue::from_static("application/json, text/plain, */*"),
            );
            headers.insert(
                ORIGIN,
                HeaderValue::from_static(if is_mobile {
                    "https://m.douban.com"
                } else {
                    "https://movie.douban.com"
                }),
            );
        } else {
            headers.insert(
                ACCEPT,
                HeaderValue::from_static(
                    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                ),
            );
        }
        headers.insert(
            ACCEPT_LANGUAGE,
            HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
        );
        let ck = cfg.cookie.trim();
        if !ck.is_empty() && !ck.contains('\r') && !ck.contains('\n') {
            if let Ok(val) = HeaderValue::from_str(ck) {
                headers.insert(COOKIE, val);
            }
        }
        headers
    }

    async fn fetch_text_single(
        &self,
        cfg: &DoubanSettings,
        target: &str,
        strategy: &DoubanProxyStrategy,
        is_html: bool,
    ) -> AppResult<String> {
        self.throttle(cfg.min_interval_ms).await;
        let client = self.client_for(strategy)?;
        let is_mobile = target.contains("m.douban.com/rexxar");
        let headers = Self::build_headers(cfg, is_html, is_mobile);
        let mut current = rewrite_douban_url(target, strategy);

        for _hop in 0..=4 {
            let resp = client.get(&current).headers(headers.clone()).send().await?;
            let status = resp.status();
            if status.is_redirection() {
                let loc = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                if loc.contains("sec.douban.com") || loc.contains("/misc/sorry") {
                    return Err(AppError::msg(
                        "豆瓣触发安全验证（sec.douban.com），请在设置中切换豆瓣 CDN/代理渠道或填写个人 Cookie",
                    ));
                }
                if loc.is_empty() {
                    return Err(AppError::msg(format!("豆瓣返回空重定向 (HTTP {status})")));
                }
                current = if loc.starts_with("http://") || loc.starts_with("https://") {
                    loc
                } else if let Ok(base) = url::Url::parse(&current) {
                    base.join(&loc)
                        .map(|u| u.to_string())
                        .unwrap_or_else(|_| loc.clone())
                } else {
                    loc
                };
                continue;
            }
            if status.as_u16() == 403 || status.as_u16() == 418 || status.as_u16() == 429 {
                return Err(AppError::msg(format!(
                    "豆瓣限流或拒绝访问 (HTTP {status})，建议切换备用 CDN/代理"
                )));
            }
            if !status.is_success() {
                return Err(AppError::msg(format!("豆瓣请求失败 (HTTP {status})")));
            }
            let text = resp.text().await?;
            if text.contains("sec.douban.com") && text.contains("验证") {
                return Err(AppError::msg(
                    "豆瓣返回安全验证页面，请切换备用 CDN/代理或配置 Cookie",
                ));
            }
            return Ok(text);
        }
        Err(AppError::msg("豆瓣重定向次数过多"))
    }

    /// Execute a request against the configured primary strategy, automatically falling back
    /// to the backup strategy (if distinct) on error. Returns `(payload, winning_channel_label)`.
    pub async fn request_with_fallback<T, F, Fut>(
        cfg: &DoubanSettings,
        mut runner: F,
    ) -> AppResult<(T, String)>
    where
        F: FnMut(DoubanProxyStrategy) -> Fut,
        Fut: std::future::Future<Output = AppResult<T>>,
    {
        let primary = DoubanProxyStrategy::normalized(&cfg.primary_proxy_type, &cfg.primary_proxy_url);
        let backup = DoubanProxyStrategy::normalized(&cfg.backup_proxy_type, &cfg.backup_proxy_url);

        match runner(primary.clone()).await {
            Ok(v) => Ok((v, primary.label())),
            Err(primary_err) => {
                if primary == backup {
                    return Err(primary_err);
                }
                warn!(
                    "[douban] primary channel '{}' failed ({}), switching to backup '{}'",
                    primary.label(),
                    primary_err,
                    backup.label()
                );
                match runner(backup.clone()).await {
                    Ok(v) => Ok((v, format!("{} (fallback)", backup.label()))),
                    Err(backup_err) => Err(AppError::msg(format!(
                        "豆瓣主通道({})与备用通道({})均失败：主={}；备={}",
                        primary.label(),
                        backup.label(),
                        primary_err,
                        backup_err
                    ))),
                }
            }
        }
    }

    async fn run_with_remembered_fallback<T, F, Fut>(
        &self,
        cfg: &DoubanSettings,
        mut runner: F,
    ) -> AppResult<(T, String)>
    where
        F: FnMut(DoubanProxyStrategy) -> Fut,
        Fut: std::future::Future<Output = AppResult<T>>,
    {
        let primary = DoubanProxyStrategy::normalized(&cfg.primary_proxy_type, &cfg.primary_proxy_url);
        let backup = DoubanProxyStrategy::normalized(&cfg.backup_proxy_type, &cfg.backup_proxy_url);
        let pair_key = format!("{}->{}", primary.label(), backup.label());
        let prefer_backup = primary != backup
            && self
                .backup_prefer_until
                .read()
                .as_ref()
                .is_some_and(|(k, exp)| k == &pair_key && *exp > Instant::now());

        if prefer_backup {
            if let Ok(v) = runner(backup.clone()).await {
                return Ok((v, format!("{} (cached-fallback)", backup.label())));
            }
            *self.backup_prefer_until.write() = None;
        }

        let res = Self::request_with_fallback(cfg, runner).await;
        if let Ok((_, ref ch)) = res {
            if ch.contains("(fallback)") {
                *self.backup_prefer_until.write() =
                    Some((pair_key, Instant::now() + Duration::from_secs(300)));
            }
        }
        res
    }

    async fn fetch_json_with_fallback(
        &self,
        cfg: &DoubanSettings,
        target: &str,
    ) -> AppResult<(Value, String)> {
        let target_owned = target.to_string();
        self.run_with_remembered_fallback(cfg, |strategy| {
            let t = target_owned.clone();
            async move {
                let text = self.fetch_text_single(cfg, &t, &strategy, false).await?;
                serde_json::from_str::<Value>(&text)
                    .map_err(|e| AppError::msg(format!("豆瓣 JSON 解析失败: {e}")))
            }
        })
        .await
    }

    async fn fetch_html_with_fallback(
        &self,
        cfg: &DoubanSettings,
        target: &str,
    ) -> AppResult<(String, String)> {
        let target_owned = target.to_string();
        self.run_with_remembered_fallback(cfg, |strategy| {
            let t = target_owned.clone();
            async move { self.fetch_text_single(cfg, &t, &strategy, true).await }
        })
        .await
    }

    pub async fn test_connection(&self, cfg: &DoubanSettings) -> AppResult<String> {
        let target = "https://m.douban.com/rexxar/api/v2/subject/recent_hot/movie?start=0&limit=3&category=%E7%83%AD%E9%97%A8&type=%E5%85%A8%E9%83%A8";
        let (data, channel) = self.fetch_json_with_fallback(cfg, target).await?;
        let count = data
            .get("items")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        if count == 0 {
            return Err(AppError::msg(format!("豆瓣通道 {channel} 返回空列表")));
        }
        Ok(format!("豆瓣连接正常（通道: {channel}，获取到 {count} 条样本）"))
    }

    pub async fn categories(
        &self,
        cfg: &DoubanSettings,
        kind: &str,
        category: &str,
        type_name: &str,
        limit: usize,
        start: usize,
    ) -> AppResult<DoubanListResponse> {
        let kind = if kind == "tv" { "tv" } else { "movie" };
        let limit = limit.clamp(1, 100);
        let cache_key = format!("cat:{kind}:{category}:{type_name}:{limit}:{start}");
        if let Some(hit) = self.list_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }

        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("start", &start.to_string())
            .append_pair("limit", &limit.to_string())
            .append_pair("category", category)
            .append_pair("type", type_name)
            .finish();
        let target = format!("https://m.douban.com/rexxar/api/v2/subject/recent_hot/{kind}?{query}");
        let (data, channel) = self.fetch_json_with_fallback(cfg, &target).await?;
        let total = data.get("total").and_then(Value::as_u64).unwrap_or(0) as usize;
        let list = parse_recent_hot_items(&data, kind);
        let has_more = if total > 0 {
            start + list.len() < total
        } else {
            list.len() >= limit
        };
        let res = DoubanListResponse {
            total: total.max(start + list.len()),
            start,
            limit,
            has_more,
            channel,
            list,
        };
        self.list_cache.write().insert(
            cache_key,
            CacheEntry {
                value: res.clone(),
                expires_at: Instant::now() + Duration::from_secs(900),
            },
        );
        Ok(res)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn recommends(
        &self,
        cfg: &DoubanSettings,
        kind: &str,
        category: &str,
        format: &str,
        label: &str,
        region: &str,
        year: &str,
        platform: &str,
        sort: &str,
        limit: usize,
        start: usize,
    ) -> AppResult<DoubanListResponse> {
        let kind = if kind == "tv" { "tv" } else { "movie" };
        let limit = limit.clamp(1, 100);
        let clean = |s: &str| -> String {
            let t = s.trim();
            if t.eq_ignore_ascii_case("all") || t == "全部" {
                String::new()
            } else {
                t.to_string()
            }
        };
        let cat = clean(category);
        let fmt = clean(format);
        let lbl = clean(label);
        let reg = clean(region);
        let yr = clean(year);
        let plat = clean(platform);
        let srt = {
            let t = sort.trim();
            if t == "T" || t.eq_ignore_ascii_case("all") {
                String::new()
            } else {
                t.to_string()
            }
        };

        let cache_key = format!(
            "rec:{kind}:{cat}:{fmt}:{lbl}:{reg}:{yr}:{plat}:{srt}:{limit}:{start}"
        );
        if let Some(hit) = self.list_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }

        let mut selected_map = serde_json::Map::new();
        selected_map.insert("类型".to_string(), Value::String(cat.clone()));
        if !fmt.is_empty() {
            selected_map.insert("形式".to_string(), Value::String(fmt.clone()));
        }
        if !reg.is_empty() {
            selected_map.insert("地区".to_string(), Value::String(reg.clone()));
        }

        let mut tags = Vec::new();
        if !cat.is_empty() {
            tags.push(cat.as_str());
        } else if !fmt.is_empty() {
            tags.push(fmt.as_str());
        }
        if !lbl.is_empty() {
            tags.push(lbl.as_str());
        }
        if !reg.is_empty() {
            tags.push(reg.as_str());
        }
        if !yr.is_empty() {
            tags.push(yr.as_str());
        }
        if !plat.is_empty() {
            tags.push(plat.as_str());
        }

        let query_str = {
            let mut qs = url::form_urlencoded::Serializer::new(String::new());
            qs.append_pair("refresh", "0");
            qs.append_pair("start", &start.to_string());
            qs.append_pair("count", &limit.to_string());
            qs.append_pair(
                "selected_categories",
                &Value::Object(selected_map).to_string(),
            );
            qs.append_pair("uncollect", "false");
            qs.append_pair("score_range", "0,10");
            qs.append_pair("tags", &tags.join(","));
            if !srt.is_empty() {
                qs.append_pair("sort", &srt);
            }
            qs.finish()
        };
        let target = format!(
            "https://m.douban.com/rexxar/api/v2/{kind}/recommend?{query_str}"
        );

        let (data, channel) = self.fetch_json_with_fallback(cfg, &target).await?;
        let total = data.get("total").and_then(Value::as_u64).unwrap_or(0) as usize;
        let list = parse_recommend_items(&data, kind);
        let has_more = if total > 0 {
            start + list.len() < total
        } else {
            list.len() >= limit
        };
        let res = DoubanListResponse {
            total: total.max(start + list.len()),
            start,
            limit,
            has_more,
            channel,
            list,
        };
        self.list_cache.write().insert(
            cache_key,
            CacheEntry {
                value: res.clone(),
                expires_at: Instant::now() + Duration::from_secs(900),
            },
        );
        Ok(res)
    }

    pub async fn list(
        &self,
        cfg: &DoubanSettings,
        media_type: &str,
        tag: &str,
        limit: usize,
        start: usize,
    ) -> AppResult<DoubanListResponse> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let limit = limit.clamp(1, 100);
        let tag_trimmed = tag.trim();
        let cache_key = format!("list:{mt}:{tag_trimmed}:{limit}:{start}");
        if let Some(hit) = self.list_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }

        if tag_trimmed.eq_ignore_ascii_case("top250") {
            let target = format!("https://movie.douban.com/top250?start={start}&filter=");
            let (html, channel) = self.fetch_html_with_fallback(cfg, &target).await?;
            let list = parse_top250_html(&html);
            let has_more = start + list.len() < 250 && !list.is_empty();
            let res = DoubanListResponse {
                total: 250,
                start,
                limit: 25,
                has_more,
                channel,
                list,
            };
            self.list_cache.write().insert(
                cache_key,
                CacheEntry {
                    value: res.clone(),
                    expires_at: Instant::now() + Duration::from_secs(1800),
                },
            );
            return Ok(res);
        }

        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("type", mt)
            .append_pair("tag", tag_trimmed)
            .append_pair("sort", "recommend")
            .append_pair("page_limit", &limit.to_string())
            .append_pair("page_start", &start.to_string())
            .finish();
        let target = format!("https://movie.douban.com/j/search_subjects?{query}");
        let (data, channel) = self.fetch_json_with_fallback(cfg, &target).await?;
        let list = parse_search_subjects(&data, mt);
        let has_more = list.len() >= limit;
        let res = DoubanListResponse {
            total: start + list.len() + if has_more { limit } else { 0 },
            start,
            limit,
            has_more,
            channel,
            list,
        };
        self.list_cache.write().insert(
            cache_key,
            CacheEntry {
                value: res.clone(),
                expires_at: Instant::now() + Duration::from_secs(900),
            },
        );
        Ok(res)
    }

    pub async fn detail(&self, cfg: &DoubanSettings, id: &str) -> AppResult<DoubanDetail> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Err(AppError::msg("豆瓣 ID 不能为空"));
        }
        if let Some(hit) = self.detail_cache.read().get(clean_id) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let target = format!("https://m.douban.com/rexxar/api/v2/subject/{clean_id}");
        let (data, channel) = self.fetch_json_with_fallback(cfg, &target).await?;
        let mut detail = parse_detail_json(&data, clean_id);
        detail.channel = channel;
        self.detail_cache.write().insert(
            clean_id.to_string(),
            CacheEntry {
                value: detail.clone(),
                expires_at: Instant::now() + Duration::from_secs(1800),
            },
        );
        Ok(detail)
    }

    pub async fn search(
        &self,
        cfg: &DoubanSettings,
        query: &str,
    ) -> AppResult<Vec<DoubanSearchItem>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let cache_key = q.to_lowercase();
        if let Some(hit) = self.search_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let encoded = urlencoding_encode(q);
        let target = format!("https://movie.douban.com/j/subject_suggest?q={encoded}");
        let (data, _) = self.fetch_json_with_fallback(cfg, &target).await?;
        let items = parse_suggest_json(&data);
        self.search_cache.write().insert(
            cache_key,
            CacheEntry {
                value: items.clone(),
                expires_at: Instant::now() + Duration::from_secs(600),
            },
        );
        Ok(items)
    }

    /// Related recommendations: prefers mobile rexxar JSON API (works through CDN proxies
    /// without verification walls), falling back to desktop subject HTML parsing.
    pub async fn recommendations(
        &self,
        cfg: &DoubanSettings,
        id: &str,
        media_type_hint: Option<&str>,
    ) -> AppResult<Vec<DoubanRecommendationItem>> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Ok(Vec::new());
        }
        if let Some(hit) = self.rec_cache.read().get(clean_id) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }

        let kinds = match media_type_hint {
            Some("tv") => ["tv", "movie"],
            _ => ["movie", "tv"],
        };
        for kind in kinds {
            let api_url =
                format!("https://m.douban.com/rexxar/api/v2/{kind}/{clean_id}/recommendations");
            if let Ok((val, _)) = self.fetch_json_with_fallback(cfg, &api_url).await {
                let items = parse_rexxar_recommendations(&val, kind);
                if !items.is_empty() {
                    self.rec_cache.write().insert(
                        clean_id.to_string(),
                        CacheEntry {
                            value: items.clone(),
                            expires_at: Instant::now() + Duration::from_secs(1800),
                        },
                    );
                    return Ok(items);
                }
            }
        }

        let html_url = format!("https://movie.douban.com/subject/{clean_id}/");
        let (html, _) = self.fetch_html_with_fallback(cfg, &html_url).await?;
        let mut items = parse_recommendations_html(&html);
        // Resolve truncated `...` titles via subject detail endpoint when feasible
        for item in &mut items {
            if item.title.ends_with("...") || item.title.ends_with('…') {
                if let Ok(d) = self.detail(cfg, &item.douban_id).await {
                    if !d.title.is_empty() {
                        item.title = d.title;
                    }
                    if item.year.is_empty() {
                        item.year = d.year;
                    }
                }
            }
        }
        self.rec_cache.write().insert(
            clean_id.to_string(),
            CacheEntry {
                value: items.clone(),
                expires_at: Instant::now() + Duration::from_secs(1800),
            },
        );
        Ok(items)
    }

    /// Paginated Douban short comments: tries mobile rexxar `interests` JSON API first,
    /// falling back to desktop `comments` HTML page (never attempting any PoW challenge bypass).
    pub async fn comments(
        &self,
        cfg: &DoubanSettings,
        id: &str,
        media_type_hint: Option<&str>,
        start: usize,
        limit: usize,
        sort: &str, // "hot" | "time"
    ) -> AppResult<DoubanCommentsResponse> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Err(AppError::msg("豆瓣 ID 不能为空"));
        }
        let limit = limit.clamp(1, 50);
        let order_by = if sort == "time" { "time" } else { "hot" };
        let html_sort = if sort == "time" { "time" } else { "new_score" };
        let cache_key = format!("cmt:{clean_id}:{start}:{limit}:{order_by}");
        if let Some(hit) = self.comment_cache.read().get(&cache_key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }

        let kinds = match media_type_hint {
            Some("tv") => ["tv", "movie"],
            _ => ["movie", "tv"],
        };
        let mut last_err: Option<AppError> = None;
        for kind in kinds {
            let api_url = format!(
                "https://m.douban.com/rexxar/api/v2/{kind}/{clean_id}/interests?start={start}&count={limit}&order_by={order_by}&status=done&for_mobile=1"
            );
            match self.fetch_json_with_fallback(cfg, &api_url).await {
                Ok((val, channel)) => {
                    if let Some(parsed) = parse_rexxar_interests(&val, start, limit, &channel) {
                        if !parsed.comments.is_empty() || parsed.total > 0 {
                            self.comment_cache.write().insert(
                                cache_key,
                                CacheEntry {
                                    value: parsed.clone(),
                                    expires_at: Instant::now() + Duration::from_secs(600),
                                },
                            );
                            return Ok(parsed);
                        }
                    }
                }
                Err(e) => {
                    last_err = Some(e);
                }
            }
        }

        let html_url = format!(
            "https://movie.douban.com/subject/{clean_id}/comments?start={start}&limit={limit}&status=P&sort={html_sort}"
        );
        match self.fetch_html_with_fallback(cfg, &html_url).await {
            Ok((html, channel)) => {
                let parsed = parse_comments_html(&html, start, limit, &channel);
                self.comment_cache.write().insert(
                    cache_key,
                    CacheEntry {
                        value: parsed.clone(),
                        expires_at: Instant::now() + Duration::from_secs(600),
                    },
                );
                Ok(parsed)
            }
            Err(html_err) => Err(last_err.unwrap_or(html_err)),
        }
    }

    pub async fn banner_douban(&self, cfg: &DoubanSettings) -> AppResult<Vec<BannerSlide>> {
        if let Some(hit) = self.banner_cache.read().get("douban") {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        // Request limit=20 so this shares the exact cache key with HomePage's hot movies row
        let hot = self.categories(cfg, "movie", "热门", "全部", 20, 0).await?;
        let top: Vec<DoubanItem> = hot.list.into_iter().take(6).collect();
        let enriched: Vec<(DoubanItem, Option<DoubanDetail>)> = stream::iter(top)
            .map(|item| async move {
                let detail = self.detail(cfg, &item.id).await.ok();
                (item, detail)
            })
            .buffered(3)
            .collect()
            .await;

        let mut slides = Vec::new();
        for (item, maybe_detail) in enriched {
            let mut tags = extract_subtitle_tags(&item.card_subtitle);
            let mut overview = String::new();
            let mut backdrop = item.poster.clone();
            let mut year = item.year.clone();
            let mut rating = item.rate.parse::<f64>().unwrap_or(0.0);
            if let Some(d) = maybe_detail {
                if !d.cover_url.is_empty() {
                    backdrop = d.cover_url;
                } else if !d.poster.is_empty() {
                    backdrop = d.poster;
                }
                if !d.intro.is_empty() {
                    overview = d.intro;
                }
                if !d.year.is_empty() {
                    year = d.year;
                }
                if d.rating > 0.0 {
                    rating = d.rating;
                }
                if tags.is_empty() && !d.genres.is_empty() {
                    tags = d.genres.into_iter().take(3).collect();
                }
            }
            if backdrop.is_empty() {
                continue;
            }
            slides.push(BannerSlide {
                id: format!("douban:{}", item.id),
                title: item.title,
                subtitle: item.card_subtitle,
                overview,
                backdrop,
                poster: item.poster,
                year,
                rating,
                media_type: "movie".to_string(),
                tags,
                source: "douban".to_string(),
                tmdb_id: None,
                douban_id: Some(item.id),
                trailer_key: None,
            });
        }
        if !slides.is_empty() {
            self.banner_cache.write().insert(
                "douban".to_string(),
                CacheEntry {
                    value: slides.clone(),
                    expires_at: Instant::now() + Duration::from_secs(3 * 3600),
                },
            );
        }
        Ok(slides)
    }

    pub async fn banner_tx(&self) -> AppResult<Vec<BannerSlide>> {
        if let Some(hit) = self.banner_cache.read().get("tx") {
            if hit.expires_at > Instant::now() {
                return Ok(hit.value.clone());
            }
        }
        let body = json!({
            "page_params": {
                "page_type": "channel",
                "page_id": "100101",
                "scene": "channel",
                "new_mark_label_enabled": "1",
                "vl_to_mvl": "",
                "free_watch_trans_info": "{\"ad_frequency_control_time_list\":{}}",
                "ad_exp_ids": "",
                "skip_privacy_types": "0",
                "support_click_scan": "1",
            },
            "page_bypass_params": {
                "params": {
                    "platform_id": "2",
                    "caller_id": "3000010",
                    "data_mode": "default",
                    "user_mode": "default",
                    "specified_strategy": "",
                    "page_type": "channel",
                    "page_id": "100101",
                    "scene": "channel",
                    "new_mark_label_enabled": "1",
                },
                "scene": "channel",
                "app_version": "",
                "abtest_bypass_id": "a458b2024f8d6f14",
            },
            "page_context": null,
        });
        let resp = self
            .default_client
            .post(TX_BANNER_API)
            .header(USER_AGENT, DOUBAN_UA)
            .header(REFERER, "https://v.qq.com/")
            .json(&body)
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "腾讯视频轮播接口失败 (HTTP {})",
                resp.status()
            )));
        }
        let data: Value = resp.json().await?;
        let slides = parse_tx_banner_json(&data);
        if !slides.is_empty() {
            self.banner_cache.write().insert(
                "tx".to_string(),
                CacheEntry {
                    value: slides.clone(),
                    expires_at: Instant::now() + Duration::from_secs(3 * 3600),
                },
            );
        }
        Ok(slides)
    }
}

// ─── Parsers ─────────────────────────────────────────────────────────────────

fn https_url(raw: &str) -> String {
    let t = raw.trim();
    if let Some(rest) = t.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        t.to_string()
    }
}

fn extract_subtitle_tags(subtitle: &str) -> Vec<String> {
    let parts: Vec<&str> = subtitle
        .split('/')
        .map(str::trim)
        .filter(|p| !p.is_empty() && !(p.len() == 4 && p.chars().all(|c| c.is_ascii_digit())))
        .collect();
    if parts.len() >= 2 {
        parts[1]
            .split_whitespace()
            .filter(|t| !t.is_empty())
            .take(4)
            .map(ToString::to_string)
            .collect()
    } else {
        Vec::new()
    }
}

pub fn parse_recent_hot_items(data: &Value, default_kind: &str) -> Vec<DoubanItem> {
    data.get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let id = it
                        .get("id")
                        .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))?;
                    let title = it.get("title").and_then(Value::as_str)?.trim().to_string();
                    if title.is_empty() {
                        return None;
                    }
                    let subtitle = it
                        .get("card_subtitle")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let poster = it
                        .pointer("/pic/large")
                        .or_else(|| it.pointer("/pic/normal"))
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    let rate_val = it
                        .pointer("/rating/value")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    let year = it
                        .get("year")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| extract_year_from_text(&subtitle));
                    let mt = it
                        .get("type")
                        .and_then(Value::as_str)
                        .filter(|s| *s == "movie" || *s == "tv")
                        .unwrap_or(default_kind)
                        .to_string();
                    Some(DoubanItem {
                        id,
                        title,
                        poster,
                        rate: if rate_val > 0.0 {
                            format!("{rate_val:.1}")
                        } else {
                            String::new()
                        },
                        year,
                        card_subtitle: subtitle,
                        media_type: mt,
                        episodes_info: it
                            .get("episodes_info")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_recommend_items(data: &Value, default_kind: &str) -> Vec<DoubanItem> {
    data.get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter(|it| {
                    matches!(
                        it.get("type").and_then(Value::as_str),
                        Some("movie") | Some("tv") | None
                    )
                })
                .filter_map(|it| {
                    let id = it
                        .get("id")
                        .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))?;
                    let title = it.get("title").and_then(Value::as_str)?.trim().to_string();
                    if title.is_empty() {
                        return None;
                    }
                    let subtitle = it
                        .get("card_subtitle")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let poster = it
                        .pointer("/pic/large")
                        .or_else(|| it.pointer("/pic/normal"))
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    let rate_val = it
                        .pointer("/rating/value")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    let year = it
                        .get("year")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| extract_year_from_text(&subtitle));
                    let mt = it
                        .get("type")
                        .and_then(Value::as_str)
                        .filter(|s| *s == "movie" || *s == "tv")
                        .unwrap_or(default_kind)
                        .to_string();
                    Some(DoubanItem {
                        id,
                        title,
                        poster,
                        rate: if rate_val > 0.0 {
                            format!("{rate_val:.1}")
                        } else {
                            String::new()
                        },
                        year,
                        card_subtitle: subtitle,
                        media_type: mt,
                        episodes_info: it
                            .get("episodes_info")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_search_subjects(data: &Value, media_type: &str) -> Vec<DoubanItem> {
    data.get("subjects")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let id = it
                        .get("id")
                        .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))?;
                    let title = it.get("title").and_then(Value::as_str)?.trim().to_string();
                    let subtitle = it
                        .get("card_subtitle")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let poster = it
                        .get("cover")
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    let rate = it
                        .get("rate")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let year = extract_year_from_text(&subtitle);
                    Some(DoubanItem {
                        id,
                        title,
                        poster,
                        rate,
                        year,
                        card_subtitle: subtitle,
                        media_type: media_type.to_string(),
                        episodes_info: it
                            .get("episodes_info")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_top250_html(html: &str) -> Vec<DoubanItem> {
    let doc = Html::parse_document(html);
    let item_sel = Selector::parse("div.item").unwrap();
    let link_sel = Selector::parse("a[href*='/subject/']").unwrap();
    let img_sel = Selector::parse("img").unwrap();
    let rate_sel = Selector::parse("span.rating_num").unwrap();
    let bd_sel = Selector::parse("div.bd p").unwrap();
    let id_re = Regex::new(r"/subject/(\d+)").unwrap();

    let mut out = Vec::new();
    for el in doc.select(&item_sel) {
        let href = el
            .select(&link_sel)
            .next()
            .and_then(|a| a.value().attr("href"))
            .unwrap_or("");
        let Some(id) = id_re
            .captures(href)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
        else {
            continue;
        };
        let img = el.select(&img_sel).next();
        let title = img
            .and_then(|i| i.value().attr("alt"))
            .unwrap_or("")
            .trim()
            .to_string();
        let poster = img
            .and_then(|i| i.value().attr("src"))
            .map(https_url)
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let rate = el
            .select(&rate_sel)
            .next()
            .map(|r| r.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        let bd_text = el
            .select(&bd_sel)
            .next()
            .map(|p| p.text().collect::<String>())
            .unwrap_or_default();
        let year = extract_year_from_text(&bd_text);
        out.push(DoubanItem {
            id,
            title,
            poster,
            rate,
            year,
            card_subtitle: String::new(),
            media_type: "movie".to_string(),
            episodes_info: String::new(),
        });
    }
    out
}

fn parse_people(arr: Option<&Vec<Value>>, default_role: &str) -> Vec<DoubanPerson> {
    arr.map(|list| {
        list.iter()
            .take(24)
            .filter_map(|p| {
                let name = p.get("name").and_then(Value::as_str)?.trim().to_string();
                if name.is_empty() {
                    return None;
                }
                let id = p
                    .get("id")
                    .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))
                    .unwrap_or_default();
                let avatar = p
                    .pointer("/avatar/large")
                    .or_else(|| p.pointer("/avatar/normal"))
                    .or_else(|| p.get("cover_url"))
                    .and_then(Value::as_str)
                    .map(https_url)
                    .unwrap_or_default();
                let roles = p
                    .get("roles")
                    .and_then(Value::as_array)
                    .map(|r| {
                        r.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join(" / ")
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| default_role.to_string());
                Some(DoubanPerson {
                    id,
                    name,
                    avatar,
                    role: roles,
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

fn str_array(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_detail_json(data: &Value, fallback_id: &str) -> DoubanDetail {
    let id = data
        .get("id")
        .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))
        .unwrap_or_else(|| fallback_id.to_string());
    let is_tv = data.get("is_tv").and_then(Value::as_bool).unwrap_or(false)
        || data.get("type").and_then(Value::as_str) == Some("tv")
        || data.get("subtype").and_then(Value::as_str) == Some("tv");
    let poster = data
        .pointer("/pic/large")
        .or_else(|| data.pointer("/pic/normal"))
        .or_else(|| data.get("cover_url"))
        .and_then(Value::as_str)
        .map(https_url)
        .unwrap_or_default();
    let cover_url = data
        .pointer("/cover/image/large/url")
        .or_else(|| data.get("cover_url"))
        .or_else(|| data.pointer("/pic/large"))
        .and_then(Value::as_str)
        .map(https_url)
        .unwrap_or_else(|| poster.clone());
    let card_subtitle = data
        .get("card_subtitle")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let year = data
        .get("year")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| extract_year_from_text(&card_subtitle));
    let trailers = data
        .get("trailers")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let video_url = t
                        .get("video_url")
                        .and_then(Value::as_str)
                        .map(https_url)
                        .unwrap_or_default();
                    if video_url.is_empty() {
                        return None;
                    }
                    Some(DoubanTrailer {
                        id: t
                            .get("id")
                            .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))
                            .unwrap_or_default(),
                        title: t
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("预告片")
                            .to_string(),
                        cover_url: t
                            .get("cover_url")
                            .and_then(Value::as_str)
                            .map(https_url)
                            .unwrap_or_default(),
                        video_url,
                        runtime: t
                            .get("runtime")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    DoubanDetail {
        id: id.clone(),
        title: data
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        original_title: data
            .get("original_title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        year,
        media_type: if is_tv { "tv" } else { "movie" }.to_string(),
        poster,
        cover_url,
        rating: data
            .pointer("/rating/value")
            .and_then(Value::as_f64)
            .unwrap_or(0.0),
        rating_count: data
            .pointer("/rating/count")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        card_subtitle,
        intro: data
            .get("intro")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        genres: str_array(data, "genres"),
        directors: parse_people(data.get("directors").and_then(Value::as_array), "导演"),
        actors: parse_people(data.get("actors").and_then(Value::as_array), "演员"),
        countries: str_array(data, "countries"),
        languages: str_array(data, "languages"),
        pubdate: str_array(data, "pubdate"),
        durations: str_array(data, "durations"),
        aka: str_array(data, "aka"),
        episodes_count: data
            .get("episodes_count")
            .and_then(Value::as_i64)
            .filter(|n| *n > 0)
            .map(|n| n as i32),
        episodes_info: data
            .get("episodes_info")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        url: data
            .get("url")
            .and_then(Value::as_str)
            .map(https_url)
            .unwrap_or_else(|| format!("https://movie.douban.com/subject/{id}/")),
        trailers,
        channel: String::new(),
    }
}

pub fn parse_suggest_json(data: &Value) -> Vec<DoubanSearchItem> {
    data.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let id = it.get("id").and_then(Value::as_str)?.trim().to_string();
                    let title = it.get("title").and_then(Value::as_str)?.trim().to_string();
                    if id.is_empty() || title.is_empty() {
                        return None;
                    }
                    let raw_type = it.get("type").and_then(Value::as_str).unwrap_or("movie");
                    if raw_type == "celebrity" {
                        return None;
                    }
                    let episode = it
                        .get("episode")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let media_type = if raw_type == "tv" || !episode.is_empty() {
                        "tv"
                    } else {
                        "movie"
                    };
                    Some(DoubanSearchItem {
                        id,
                        title,
                        sub_title: it
                            .get("sub_title")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        year: it
                            .get("year")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        media_type: media_type.to_string(),
                        episode,
                        img: it
                            .get("img")
                            .and_then(Value::as_str)
                            .map(https_url)
                            .unwrap_or_default(),
                        url: it
                            .get("url")
                            .and_then(Value::as_str)
                            .map(https_url)
                            .unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_rexxar_recommendations(data: &Value, default_kind: &str) -> Vec<DoubanRecommendationItem> {
    let arr = data
        .as_array()
        .or_else(|| data.get("items").and_then(Value::as_array));
    arr.map(|list| {
        list.iter()
            .filter_map(|it| {
                let id = it
                    .get("id")
                    .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))?;
                let title = it.get("title").and_then(Value::as_str)?.trim().to_string();
                if title.is_empty() {
                    return None;
                }
                let poster = it
                    .pointer("/pic/large")
                    .or_else(|| it.pointer("/pic/normal"))
                    .or_else(|| it.get("cover_url"))
                    .and_then(Value::as_str)
                    .map(https_url)
                    .unwrap_or_default();
                let rating_val = it
                    .pointer("/rating/value")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let year = it
                    .get("year")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let mt = it
                    .get("type")
                    .and_then(Value::as_str)
                    .filter(|s| *s == "movie" || *s == "tv")
                    .unwrap_or(default_kind)
                    .to_string();
                Some(DoubanRecommendationItem {
                    douban_id: id,
                    title,
                    poster,
                    rating: if rating_val > 0.0 {
                        format!("{rating_val:.1}")
                    } else {
                        String::new()
                    },
                    year,
                    media_type: mt,
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

pub fn parse_recommendations_html(html: &str) -> Vec<DoubanRecommendationItem> {
    let doc = Html::parse_document(html);
    let dl_sel = Selector::parse(".recommendations-bd dl").unwrap();
    let link_sel = Selector::parse("dt a").unwrap();
    let img_sel = Selector::parse("img").unwrap();
    let title_sel = Selector::parse("dd a").unwrap();
    let rate_sel = Selector::parse("dd .subject-rate").unwrap();
    let id_re = Regex::new(r"subject/(\d+)").unwrap();

    let mut out = Vec::new();
    for dl in doc.select(&dl_sel) {
        let Some(link) = dl.select(&link_sel).next() else {
            continue;
        };
        let href = link.value().attr("href").unwrap_or("");
        let Some(id) = id_re
            .captures(href)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
        else {
            continue;
        };
        let poster = link
            .select(&img_sel)
            .next()
            .and_then(|i| i.value().attr("src"))
            .map(https_url)
            .unwrap_or_default();
        let title = dl
            .select(&title_sel)
            .next()
            .map(|a| a.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        let rating = dl
            .select(&rate_sel)
            .next()
            .map(|r| r.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        if !title.is_empty() {
            out.push(DoubanRecommendationItem {
                douban_id: id,
                title,
                poster,
                rating,
                year: String::new(),
                media_type: "movie".to_string(),
            });
        }
    }
    out
}

pub fn parse_rexxar_interests(
    data: &Value,
    start: usize,
    limit: usize,
    channel: &str,
) -> Option<DoubanCommentsResponse> {
    let arr = data.get("interests").and_then(Value::as_array)?;
    let total = data.get("total").and_then(Value::as_u64).unwrap_or(0) as usize;
    let comments: Vec<DoubanComment> = arr
        .iter()
        .filter_map(|it| {
            let content = it.get("comment").and_then(Value::as_str)?.trim().to_string();
            if content.is_empty() {
                return None;
            }
            let id = it
                .get("id")
                .and_then(|v| v.as_str().map(ToString::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))
                .unwrap_or_default();
            let user = it.get("user");
            let user_name = user
                .and_then(|u| u.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("豆瓣用户")
                .to_string();
            let user_avatar = user
                .and_then(|u| u.get("avatar"))
                .and_then(Value::as_str)
                .map(https_url)
                .unwrap_or_default();
            let user_url = user
                .and_then(|u| u.get("url"))
                .and_then(Value::as_str)
                .map(https_url)
                .unwrap_or_default();
            let rating = it
                .pointer("/rating/value")
                .and_then(Value::as_f64)
                .map(|v| v.round().clamp(1.0, 5.0) as u8);
            let time = it
                .get("create_time")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let votes = it.get("vote_count").and_then(Value::as_i64).unwrap_or(0);
            Some(DoubanComment {
                id,
                user_name,
                user_avatar,
                user_url,
                rating,
                content,
                time,
                votes,
            })
        })
        .collect();
    let has_more = if total > 0 {
        start + comments.len() < total
    } else {
        comments.len() >= limit
    };
    Some(DoubanCommentsResponse {
        comments,
        total,
        start,
        limit,
        has_more,
        channel: format!("{channel}:rexxar"),
    })
}

pub fn parse_comments_html(
    html: &str,
    start: usize,
    limit: usize,
    channel: &str,
) -> DoubanCommentsResponse {
    let doc = Html::parse_document(html);
    let item_sel = Selector::parse(".comment-item").unwrap();
    let avatar_link_sel = Selector::parse(".avatar a").unwrap();
    let avatar_img_sel = Selector::parse(".avatar img").unwrap();
    let rating_sel = Selector::parse(".rating").unwrap();
    let short_sel = Selector::parse(".short").unwrap();
    let time_sel = Selector::parse(".comment-info .comment-time").unwrap();
    let votes_sel = Selector::parse(".votes.vote-count, .votes").unwrap();
    let star_re = Regex::new(r"allstar(\d)0").unwrap();
    let total_re = Regex::new(r"(?:全部\s*(\d+)\s*条|看过\s*\((\d+)\))").unwrap();

    let mut comments = Vec::new();
    for el in doc.select(&item_sel) {
        let id = el.value().attr("data-cid").unwrap_or("").to_string();
        let content = el
            .select(&short_sel)
            .next()
            .map(|s| s.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        if content.is_empty() {
            continue;
        }
        let avatar_a = el.select(&avatar_link_sel).next();
        let user_url = avatar_a
            .and_then(|a| a.value().attr("href"))
            .map(https_url)
            .unwrap_or_default();
        let user_name = avatar_a
            .and_then(|a| a.value().attr("title"))
            .unwrap_or("豆瓣用户")
            .trim()
            .to_string();
        let user_avatar = el
            .select(&avatar_img_sel)
            .next()
            .and_then(|i| i.value().attr("src"))
            .map(https_url)
            .unwrap_or_default();
        let rating = el
            .select(&rating_sel)
            .next()
            .and_then(|r| r.value().attr("class"))
            .and_then(|cls| star_re.captures(cls))
            .and_then(|c| c.get(1))
            .and_then(|m| m.as_str().parse::<u8>().ok())
            .filter(|n| (1..=5).contains(n));
        let time = el
            .select(&time_sel)
            .next()
            .and_then(|t| {
                t.value()
                    .attr("title")
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .or_else(|| Some(t.text().collect::<String>().trim().to_string()))
            })
            .unwrap_or_default();
        let votes = el
            .select(&votes_sel)
            .next()
            .and_then(|v| v.text().collect::<String>().trim().parse::<i64>().ok())
            .unwrap_or(0);
        comments.push(DoubanComment {
            id: if id.is_empty() {
                format!("html-{start}-{}", comments.len())
            } else {
                id
            },
            user_name,
            user_avatar,
            user_url,
            rating,
            content,
            time,
            votes,
        });
    }

    let body_text: String = doc.root_element().text().collect();
    let mut total = total_re
        .captures(&body_text)
        .and_then(|c| c.get(1).or_else(|| c.get(2)))
        .and_then(|m| m.as_str().parse::<usize>().ok())
        .unwrap_or(0);
    if total == 0 && !comments.is_empty() {
        total = start + comments.len() + if comments.len() >= limit { 1 } else { 0 };
    }
    let has_more = if total > 0 {
        start + comments.len() < total
    } else {
        comments.len() >= limit
    };
    DoubanCommentsResponse {
        comments,
        total,
        start,
        limit,
        has_more,
        channel: format!("{channel}:html"),
    }
}

pub fn parse_tx_banner_json(data: &Value) -> Vec<BannerSlide> {
    let Some(card_list) = data.pointer("/data/CardList").and_then(Value::as_array) else {
        return Vec::new();
    };
    for shelf in card_list
        .iter()
        .filter(|c| c.get("type").and_then(Value::as_str) == Some("pc_shelves"))
    {
        let Some(cards) = shelf
            .pointer("/children_list/list/cards")
            .and_then(Value::as_array)
        else {
            continue;
        };
        let mut slides = Vec::new();
        for (idx, card) in cards.iter().enumerate() {
            let Some(params) = card.get("params") else {
                continue;
            };
            let title = params
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let backdrop = params
                .get("priority_image_url")
                .and_then(Value::as_str)
                .map(https_url)
                .unwrap_or_default();
            if title.is_empty() || backdrop.is_empty() || title.contains("免费合集") {
                continue;
            }
            let subtitle = params
                .get("priority_sub_title")
                .or_else(|| params.get("rec_normal_reason"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let tags = params
                .get("topic_label")
                .and_then(Value::as_str)
                .unwrap_or("")
                .split('|')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect();
            let cid = params
                .get("cid")
                .and_then(Value::as_str)
                .map(|s| format!("tx:{s}"))
                .unwrap_or_else(|| format!("tx:{}", idx + 1));
            slides.push(BannerSlide {
                id: cid,
                title,
                subtitle: subtitle.clone(),
                overview: subtitle,
                backdrop: backdrop.clone(),
                poster: backdrop,
                year: String::new(),
                rating: 0.0,
                media_type: "tv".to_string(),
                tags,
                source: "tx".to_string(),
                tmdb_id: None,
                douban_id: None,
                trailer_key: None,
            });
        }
        if !slides.is_empty() {
            return slides;
        }
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn rewrites_douban_urls_across_strategies() {
        let m_url = "https://m.douban.com/rexxar/api/v2/subject/1292052";
        let tencent = DoubanProxyStrategy::normalized("cmliussss-cdn-tencent", "");
        assert_eq!(
            rewrite_douban_url(m_url, &tencent),
            "https://m.douban.cmliussss.net/rexxar/api/v2/subject/1292052"
        );
        let ali = DoubanProxyStrategy::normalized("cmliussss-cdn-ali", "");
        assert_eq!(
            rewrite_douban_url("https://movie.douban.com/j/subject_suggest?q=test", &ali),
            "https://movie.douban.cmliussss.com/j/subject_suggest?q=test"
        );
        let custom_prefix = DoubanProxyStrategy::normalized("custom", "https://proxy.example.com/?url=");
        assert!(rewrite_douban_url(m_url, &custom_prefix).starts_with("https://proxy.example.com/?url=https%3A%2F%2F"));
        let custom_host = DoubanProxyStrategy::normalized("custom", "https://db.mycdn.example");
        assert_eq!(
            rewrite_douban_url(m_url, &custom_host),
            "https://db.mycdn.example/rexxar/api/v2/subject/1292052"
        );
        let socks = DoubanProxyStrategy::normalized("custom", "socks5://127.0.0.1:1080");
        assert!(socks.is_transport_proxy());
        assert_eq!(rewrite_douban_url(m_url, &socks), m_url);
    }

    #[tokio::test]
    async fn primary_failure_falls_back_to_backup() {
        let cfg = DoubanSettings {
            primary_proxy_type: "direct".to_string(),
            backup_proxy_type: "cmliussss-cdn-tencent".to_string(),
            ..Default::default()
        };
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_ref = calls.clone();
        let (val, channel) = DoubanService::request_with_fallback(&cfg, move |strategy| {
            let c = calls_ref.clone();
            async move {
                c.fetch_add(1, Ordering::SeqCst);
                if strategy.proxy_type == "direct" {
                    Err(AppError::msg("primary timeout"))
                } else {
                    Ok(42usize)
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(val, 42);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(channel.contains("cmliussss-cdn-tencent"));
        assert!(channel.contains("fallback"));
    }

    #[test]
    fn parses_top250_comments_and_recommendations_html() {
        let top_html = r#"
        <div class="item">
          <div class="pic"><a href="https://movie.douban.com/subject/1292052/"><img alt="肖申克的救赎" src="http://img1.doubanio.com/p480747492.jpg"></a></div>
          <div class="bd"><p>1994 / 美国 / 犯罪 剧情</p><span class="rating_num">9.7</span></div>
        </div>"#;
        let top = parse_top250_html(top_html);
        assert_eq!(top.len(), 1);
        assert_eq!(top[0].id, "1292052");
        assert_eq!(top[0].title, "肖申克的救赎");
        assert_eq!(top[0].year, "1994");
        assert_eq!(top[0].rate, "9.7");
        assert!(top[0].poster.starts_with("https://"));

        let cmt_html = r#"
        <div class="mod-hd"><h2>全部 128 条</h2></div>
        <div class="comment-item" data-cid="9991">
          <div class="avatar"><a title="影迷甲" href="https://www.douban.com/people/abc/"><img src="https://img1.doubanio.com/u1.jpg"></a></div>
          <div class="comment-info"><span class="allstar50 rating"></span><span class="comment-time" title="2026-01-02 12:34:56">2026-01-02</span></div>
          <span class="votes vote-count">321</span>
          <span class="short">经典之作！</span>
        </div>"#;
        let cmts = parse_comments_html(cmt_html, 0, 20, "direct");
        assert_eq!(cmts.total, 128);
        assert!(cmts.has_more);
        assert_eq!(cmts.comments.len(), 1);
        assert_eq!(cmts.comments[0].rating, Some(5));
        assert_eq!(cmts.comments[0].votes, 321);
        assert_eq!(cmts.comments[0].content, "经典之作！");

        let rec_html = r#"
        <div class="recommendations-bd">
          <dl>
            <dt><a href="https://movie.douban.com/subject/1291546/"><img src="https://img1.doubanio.com/b.jpg"></a></dt>
            <dd><a href="https://movie.douban.com/subject/1291546/">霸王别姬</a><span class="subject-rate">9.6</span></dd>
          </dl>
        </div>"#;
        let recs = parse_recommendations_html(rec_html);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].douban_id, "1291546");
        assert_eq!(recs[0].title, "霸王别姬");
        assert_eq!(recs[0].rating, "9.6");
    }

    #[test]
    fn parses_rexxar_interests_and_tx_banner() {
        let interests = json!({
            "total": 45,
            "interests": [{
                "id": "1001",
                "comment": "节奏紧凑，画面震撼",
                "rating": { "value": 4 },
                "create_time": "2026-05-01 20:00:00",
                "vote_count": 88,
                "user": { "name": "阿明", "avatar": "http://img2.doubanio.com/a.jpg", "url": "https://www.douban.com/people/1/" }
            }]
        });
        let resp = parse_rexxar_interests(&interests, 0, 20, "direct").unwrap();
        assert_eq!(resp.total, 45);
        assert!(resp.has_more);
        assert_eq!(resp.comments[0].user_name, "阿明");
        assert_eq!(resp.comments[0].rating, Some(4));

        let tx = json!({
            "data": {
                "CardList": [{
                    "type": "pc_shelves",
                    "children_list": {
                        "list": {
                            "cards": [
                                { "params": { "title": "免费合集", "priority_image_url": "https://puui.qpic.cn/1.jpg" } },
                                { "params": { "cid": "mzc001", "title": "三体", "priority_sub_title": "科幻巨制", "topic_label": "科幻|悬疑", "priority_image_url": "http://puui.qpic.cn/2.jpg" } }
                            ]
                        }
                    }
                }]
            }
        });
        let slides = parse_tx_banner_json(&tx);
        assert_eq!(slides.len(), 1);
        assert_eq!(slides[0].title, "三体");
        assert_eq!(slides[0].tags, vec!["科幻", "悬疑"]);
        assert!(slides[0].backdrop.starts_with("https://"));
    }
}
