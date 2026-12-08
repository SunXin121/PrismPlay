use crate::error::AppResult;
use crate::models::{MediaHttpHeaders, SourceProbeCandidate, SourceProbeResult};
use crate::ssrf::sanitize_header_value;
use futures_util::stream::{self, StreamExt};
use parking_lot::Mutex;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, RANGE, REFERER, USER_AGENT};
use reqwest::Client;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

const OK_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const FAIL_CACHE_TTL: Duration = Duration::from_secs(4 * 60);
const FAST_SAMPLE_BYTES: usize = 256 * 1024;
const ACCURATE_SAMPLE_BYTES: usize = 768 * 1024;
const DEFAULT_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

struct CachedProbe {
    result: SourceProbeResult,
    cached_at: Instant,
    ttl: Duration,
}

pub struct SpeedTestService {
    http: Client,
    cache: Arc<Mutex<HashMap<String, CachedProbe>>>,
}

impl SpeedTestService {
    pub fn new() -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::limited(6))
            .danger_accept_invalid_certs(true)
            .build()?;
        Ok(Self {
            http,
            cache: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    pub fn clear_cache(&self) {
        self.cache.lock().clear();
    }

    pub async fn probe_batch(
        &self,
        candidates: Vec<SourceProbeCandidate>,
        strategy: &str,
        mode: &str,
        timeout_ms: u64,
        force: bool,
        concurrency: usize,
    ) -> Vec<SourceProbeResult> {
        let timeout = Duration::from_millis(timeout_ms.clamp(1500, 20000));
        let accurate = mode.eq_ignore_ascii_case("accurate");
        let strategy = normalize_strategy(strategy).to_string();
        let conc = concurrency.clamp(1, 10);

        let results: Vec<SourceProbeResult> = stream::iter(candidates)
            .map(|cand| {
                let strat = strategy.clone();
                async move {
                    let mut res = self.probe_one(&cand, timeout, accurate, force).await;
                    res.score = compute_score(&res, &strat);
                    res
                }
            })
            .buffer_unordered(conc)
            .collect()
            .await;

        results
    }

    async fn probe_one(
        &self,
        cand: &SourceProbeCandidate,
        timeout: Duration,
        accurate: bool,
        force: bool,
    ) -> SourceProbeResult {
        let url = cand.url.trim().to_string();
        if url.is_empty() {
            return make_terminal_result(&cand.key, &url, "unsupported", "缺少可测速的播放地址");
        }
        if !url.starts_with("http://") && !url.starts_with("https://") {
            // Local file is always fastest
            if std::path::Path::new(&url).exists() {
                return SourceProbeResult {
                    key: cand.key.clone(),
                    url,
                    status: "ok".into(),
                    quality: "本地".into(),
                    width: None,
                    height: Some(1080),
                    bandwidth_bps: Some(50_000_000),
                    ping_time_ms: 1,
                    load_speed_bps: 100_000_000,
                    score: 1000.0,
                    from_cache: false,
                    error: None,
                };
            }
            return make_terminal_result(&cand.key, &url, "unsupported", "不支持的协议");
        }

        let cache_key = format!("{}|{}", url, if accurate { "acc" } else { "fast" });
        if !force {
            let guard = self.cache.lock();
            if let Some(entry) = guard.get(&cache_key) {
                if entry.cached_at.elapsed() < entry.ttl {
                    let mut res = entry.result.clone();
                    res.key = cand.key.clone();
                    res.from_cache = true;
                    return res;
                }
            }
        }

        let headers = build_headers(cand.headers.as_ref());
        let sample_limit = if accurate {
            ACCURATE_SAMPLE_BYTES
        } else {
            FAST_SAMPLE_BYTES
        };

        let result = match tokio::time::timeout(
            timeout,
            self.execute_probe(&cand.key, &url, &headers, sample_limit),
        )
        .await
        {
            Ok(res) => res,
            Err(_) => make_terminal_result(
                &cand.key,
                &url,
                "timeout",
                &format!("测速超时 (>{}ms)", timeout.as_millis()),
            ),
        };

        let ttl = if result.status == "ok" {
            OK_CACHE_TTL
        } else {
            FAIL_CACHE_TTL
        };
        {
            let mut guard = self.cache.lock();
            if guard.len() > 1000 {
                guard.retain(|_, v| v.cached_at.elapsed() < v.ttl);
            }
            guard.insert(
                cache_key,
                CachedProbe {
                    result: result.clone(),
                    cached_at: Instant::now(),
                    ttl,
                },
            );
        }

        result
    }

    async fn execute_probe(
        &self,
        key: &str,
        url: &str,
        headers: &HeaderMap,
        sample_limit: usize,
    ) -> SourceProbeResult {
        let lower = url.to_ascii_lowercase();
        let looks_m3u8 = lower.contains(".m3u8") || lower.contains(".m3u");

        if looks_m3u8 {
            return self.probe_m3u8(key, url, headers, sample_limit, 0).await;
        }

        // Probe direct media via partial Range GET
        let t0 = Instant::now();
        let req = self
            .http
            .get(url)
            .headers(headers.clone())
            .header(RANGE, format!("bytes=0-{}", sample_limit.saturating_sub(1)));

        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                let status = if e.is_timeout() { "timeout" } else { "unreachable" };
                return make_terminal_result(key, url, status, &e.to_string());
            }
        };
        let ping_ms = t0.elapsed().as_millis().max(1) as u64;

        let code = resp.status();
        if !code.is_success() && code.as_u16() != 206 {
            return make_terminal_result(
                key,
                url,
                if code.as_u16() == 415 { "unsupported" } else { "unreachable" },
                &format!("HTTP {}", code.as_u16()),
            );
        }

        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        // Some CMS endpoints redirect or return M3U8 without .m3u8 extension
        if ct.contains("mpegurl") || ct.contains("m3u") {
            let text = resp.text().await.unwrap_or_default();
            if text.trim_start().starts_with("#EXTM3U") {
                return self
                    .probe_m3u8_body(key, url, &text, headers, sample_limit, ping_ms, 0)
                    .await;
            }
            return make_terminal_result(key, url, "unsupported", "非有效 M3U8 响应");
        }
        if ct.contains("text/html") {
            return make_terminal_result(key, url, "unsupported", "返回 HTML 页面而非视频流");
        }

        let content_len = resp.content_length();
        let dl_start = Instant::now();
        let mut bytes_read = 0usize;
        let mut body = resp.bytes_stream();
        while let Some(chunk) = body.next().await {
            match chunk {
                Ok(b) => {
                    bytes_read += b.len();
                    if bytes_read >= sample_limit {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let elapsed = dl_start.elapsed().as_secs_f64().max(0.005);
        let speed_bps = ((bytes_read as f64) / elapsed).round() as u64;

        let (height, quality) = infer_quality_from_url_or_size(url, content_len);
        SourceProbeResult {
            key: key.to_string(),
            url: url.to_string(),
            status: "ok".into(),
            quality,
            width: height.map(|h| (h * 16) / 9),
            height,
            bandwidth_bps: None,
            ping_time_ms: ping_ms,
            load_speed_bps: speed_bps,
            score: 0.0,
            from_cache: false,
            error: None,
        }
    }

    fn probe_m3u8<'a>(
        &'a self,
        key: &'a str,
        url: &'a str,
        headers: &'a HeaderMap,
        sample_limit: usize,
        depth: u8,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = SourceProbeResult> + Send + 'a>> {
        Box::pin(async move {
            if depth > 3 {
                return make_terminal_result(key, url, "unsupported", "M3U8 嵌套层级过深");
            }
            let t0 = Instant::now();
            let resp = match self.http.get(url).headers(headers.clone()).send().await {
                Ok(r) => r,
                Err(e) => {
                    let status = if e.is_timeout() { "timeout" } else { "unreachable" };
                    return make_terminal_result(key, url, status, &e.to_string());
                }
            };
            let ping_ms = t0.elapsed().as_millis().max(1) as u64;
            let final_url = resp.url().to_string();
            if !resp.status().is_success() {
                return make_terminal_result(
                    key,
                    url,
                    "unreachable",
                    &format!("HTTP {}", resp.status().as_u16()),
                );
            }
            let text = match resp.text().await {
                Ok(t) => t,
                Err(e) => return make_terminal_result(key, url, "unreachable", &e.to_string()),
            };
            if !text.contains("#EXTM3U") && !text.contains("#EXTINF") && !text.contains("#EXT-X-STREAM-INF") {
                return make_terminal_result(key, url, "unsupported", "非有效 M3U8 索引");
            }
            self.probe_m3u8_body(key, &final_url, &text, headers, sample_limit, ping_ms, depth)
                .await
        })
    }

    #[allow(clippy::too_many_arguments)]
    async fn probe_m3u8_body(
        &self,
        key: &str,
        base_url: &str,
        text: &str,
        headers: &HeaderMap,
        sample_limit: usize,
        ping_ms: u64,
        depth: u8,
    ) -> SourceProbeResult {
        let variants = parse_m3u8_variants(text, base_url);
        if let Some(best) = variants.first() {
            let mut sub = self
                .probe_m3u8(key, &best.url, headers, sample_limit, depth + 1)
                .await;
            if sub.status == "ok" {
                sub.url = base_url.to_string();
                if sub.width.is_none() {
                    sub.width = best.width;
                }
                if sub.height.is_none() {
                    sub.height = best.height;
                }
                if sub.bandwidth_bps.is_none() {
                    sub.bandwidth_bps = best.bandwidth;
                }
                if let Some(h) = sub.height {
                    sub.quality = height_to_quality_label(h);
                } else if let Some(bw) = sub.bandwidth_bps {
                    sub.quality = bandwidth_to_quality_label(bw);
                }
                sub.ping_time_ms = ping_ms.min(sub.ping_time_ms.max(1));
            }
            return sub;
        }

        // Media playlist: find first segment and measure real download speed
        let seg_url = find_first_m3u8_segment(text, base_url);
        let seg_duration = find_first_extinf_duration(text);

        let mut speed_bps = 0u64;
        let mut est_bandwidth: Option<u64> = None;

        if let Some(seg) = seg_url {
            let dl_start = Instant::now();
            match self
                .http
                .get(&seg)
                .headers(headers.clone())
                .header(RANGE, format!("bytes=0-{}", sample_limit.saturating_sub(1)))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() || r.status().as_u16() == 206 => {
                    let full_len = parse_total_length_from_headers(r.headers())
                        .or_else(|| r.content_length());
                    let mut read_bytes = 0usize;
                    let mut stream = r.bytes_stream();
                    while let Some(chunk) = stream.next().await {
                        match chunk {
                            Ok(b) => {
                                read_bytes += b.len();
                                if read_bytes >= sample_limit {
                                    break;
                                }
                            }
                            Err(_) => break,
                        }
                    }
                    let elapsed = dl_start.elapsed().as_secs_f64().max(0.005);
                    if read_bytes > 0 {
                        speed_bps = ((read_bytes as f64) / elapsed).round() as u64;
                    }
                    if let (Some(total_b), Some(dur)) = (full_len, seg_duration) {
                        if dur > 0.2 {
                            est_bandwidth = Some((((total_b as f64) * 8.0) / dur).round() as u64);
                        }
                    }
                }
                Ok(r) => {
                    return make_terminal_result(
                        key,
                        base_url,
                        "unreachable",
                        &format!("分片 HTTP {}", r.status().as_u16()),
                    );
                }
                Err(e) => {
                    return make_terminal_result(
                        key,
                        base_url,
                        if e.is_timeout() { "timeout" } else { "unreachable" },
                        &format!("分片拉取失败: {e}"),
                    );
                }
            }
        }

        let (height, quality) = if let Some(bw) = est_bandwidth {
            let h = bandwidth_to_est_height(bw);
            (Some(h), bandwidth_to_quality_label(bw))
        } else {
            infer_quality_from_url_or_size(base_url, None)
        };

        SourceProbeResult {
            key: key.to_string(),
            url: base_url.to_string(),
            status: "ok".into(),
            quality,
            width: height.map(|h| (h * 16) / 9),
            height,
            bandwidth_bps: est_bandwidth,
            ping_time_ms: ping_ms,
            load_speed_bps: speed_bps,
            score: 0.0,
            from_cache: false,
            error: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct M3u8Variant {
    pub url: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bandwidth: Option<u64>,
}

pub fn parse_m3u8_variants(text: &str, base_url: &str) -> Vec<M3u8Variant> {
    static RE_RES: OnceLock<Regex> = OnceLock::new();
    static RE_BW: OnceLock<Regex> = OnceLock::new();
    let re_res = RE_RES.get_or_init(|| Regex::new(r"(?i)RESOLUTION=(\d+)x(\d+)").unwrap());
    let re_bw = RE_BW.get_or_init(|| Regex::new(r"(?i)BANDWIDTH=(\d+)").unwrap());

    let base = Url::parse(base_url).ok();
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let mut out = Vec::new();
    let mut pending: Option<(Option<u32>, Option<u32>, Option<u64>)> = None;

    for line in lines {
        if line.starts_with("#EXT-X-STREAM-INF:") {
            let (w, h) = re_res
                .captures(line)
                .map(|c| {
                    (
                        c.get(1).and_then(|m| m.as_str().parse::<u32>().ok()),
                        c.get(2).and_then(|m| m.as_str().parse::<u32>().ok()),
                    )
                })
                .unwrap_or((None, None));
            let bw = re_bw
                .captures(line)
                .and_then(|c| c.get(1))
                .and_then(|m| m.as_str().parse::<u64>().ok());
            pending = Some((w, h, bw));
        } else if !line.is_empty() && !line.starts_with('#') {
            if let Some((w, h, bw)) = pending.take() {
                let resolved = resolve_url(base.as_ref(), line);
                out.push(M3u8Variant {
                    url: resolved,
                    width: w,
                    height: h,
                    bandwidth: bw,
                });
            }
        }
    }

    out.sort_by(|a, b| {
        b.height
            .unwrap_or(0)
            .cmp(&a.height.unwrap_or(0))
            .then_with(|| b.bandwidth.unwrap_or(0).cmp(&a.bandwidth.unwrap_or(0)))
    });
    out
}

fn find_first_m3u8_segment(text: &str, base_url: &str) -> Option<String> {
    let base = Url::parse(base_url).ok();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        return Some(resolve_url(base.as_ref(), line));
    }
    None
}

fn find_first_extinf_duration(text: &str) -> Option<f64> {
    for line in text.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            let num = rest.split(',').next().unwrap_or("").trim();
            if let Ok(v) = num.parse::<f64>() {
                if v.is_finite() && v > 0.0 {
                    return Some(v);
                }
            }
        }
    }
    None
}

fn resolve_url(base: Option<&Url>, raw: &str) -> String {
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return raw.to_string();
    }
    base.and_then(|b| b.join(raw).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| raw.to_string())
}

fn parse_total_length_from_headers(headers: &HeaderMap) -> Option<u64> {
    let cr = headers
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())?;
    let total = cr.rsplit('/').next()?.trim();
    if total == "*" {
        return None;
    }
    total.parse::<u64>().ok()
}

fn build_headers(custom: Option<&MediaHttpHeaders>) -> HeaderMap {
    let mut map = HeaderMap::new();
    let ua = custom
        .and_then(|h| h.user_agent.as_deref())
        .and_then(sanitize_header_value)
        .unwrap_or_else(|| DEFAULT_UA.to_string());
    if let Ok(v) = HeaderValue::from_str(&ua) {
        map.insert(USER_AGENT, v);
    }
    if let Some(h) = custom {
        if let Some(r) = h.referer.as_deref().and_then(sanitize_header_value) {
            if let Ok(v) = HeaderValue::from_str(&r) {
                map.insert(REFERER, v);
            }
        }
        if let Some(o) = h.origin.as_deref().and_then(sanitize_header_value) {
            if let Ok(v) = HeaderValue::from_str(&o) {
                map.insert(reqwest::header::ORIGIN, v);
            }
        }
        if let Some(c) = h.cookie.as_deref().and_then(sanitize_header_value) {
            if let Ok(v) = HeaderValue::from_str(&c) {
                map.insert(reqwest::header::COOKIE, v);
            }
        }
        for (k, v) in &h.extra {
            if let (Some(ck), Some(cv)) = (sanitize_header_value(k), sanitize_header_value(v)) {
                if let (Ok(hn), Ok(hv)) = (
                    HeaderName::from_bytes(ck.as_bytes()),
                    HeaderValue::from_str(&cv),
                ) {
                    map.insert(hn, hv);
                }
            }
        }
    }
    map
}

fn make_terminal_result(key: &str, url: &str, status: &str, msg: &str) -> SourceProbeResult {
    SourceProbeResult {
        key: key.to_string(),
        url: url.to_string(),
        status: status.to_string(),
        quality: "未知".into(),
        width: None,
        height: None,
        bandwidth_bps: None,
        ping_time_ms: 0,
        load_speed_bps: 0,
        score: -1.0,
        from_cache: false,
        error: Some(msg.to_string()),
    }
}

pub fn height_to_quality_label(h: u32) -> String {
    if h >= 2000 {
        "4K".into()
    } else if h >= 1400 {
        "2K".into()
    } else if h >= 1000 {
        "1080P".into()
    } else if h >= 680 {
        "720P".into()
    } else if h >= 440 {
        "480P".into()
    } else {
        "SD".into()
    }
}

fn bandwidth_to_quality_label(bw_bps: u64) -> String {
    if bw_bps >= 10_000_000 {
        "4K".into()
    } else if bw_bps >= 5_500_000 {
        "2K".into()
    } else if bw_bps >= 2_500_000 {
        "1080P".into()
    } else if bw_bps >= 1_100_000 {
        "720P".into()
    } else {
        "SD".into()
    }
}

fn bandwidth_to_est_height(bw_bps: u64) -> u32 {
    if bw_bps >= 10_000_000 {
        2160
    } else if bw_bps >= 5_500_000 {
        1440
    } else if bw_bps >= 2_500_000 {
        1080
    } else if bw_bps >= 1_100_000 {
        720
    } else {
        480
    }
}

fn infer_quality_from_url_or_size(url: &str, content_len: Option<u64>) -> (Option<u32>, String) {
    let lower = url.to_ascii_lowercase();
    if lower.contains("2160") || lower.contains("4k") || lower.contains("uhd") {
        return (Some(2160), "4K".into());
    }
    if lower.contains("1440") || lower.contains("2k") {
        return (Some(1440), "2K".into());
    }
    if lower.contains("1080") || lower.contains("fhd") {
        return (Some(1080), "1080P".into());
    }
    if lower.contains("720") || lower.contains("hd") {
        return (Some(720), "720P".into());
    }
    if let Some(len) = content_len {
        if len > 4_000_000_000 {
            return (Some(2160), "4K".into());
        } else if len > 1_200_000_000 {
            return (Some(1080), "1080P".into());
        }
    }
    (None, "未知".into())
}

pub fn normalize_strategy(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "quality" => "quality",
        "speed" => "speed",
        _ => "balanced",
    }
}

pub fn compute_score(res: &SourceProbeResult, strategy: &str) -> f64 {
    if res.status != "ok" {
        return -1.0;
    }
    let quality_pts = match res.height.unwrap_or(0) {
        h if h >= 2000 => 100.0,
        h if h >= 1400 => 88.0,
        h if h >= 1000 => 76.0,
        h if h >= 680 => 56.0,
        h if h >= 440 => 36.0,
        _ => 42.0,
    };
    let speed_mbps = (res.load_speed_bps as f64) / (1024.0 * 1024.0);
    let speed_pts = (speed_mbps * 12.0).clamp(0.0, 100.0);
    let ping_pts = (100.0 - (res.ping_time_ms as f64) / 25.0).clamp(0.0, 100.0);

    let raw = match normalize_strategy(strategy) {
        "quality" => quality_pts * 0.65 + speed_pts * 0.25 + ping_pts * 0.10,
        "speed" => speed_pts * 0.65 + ping_pts * 0.25 + quality_pts * 0.10,
        _ => quality_pts * 0.42 + speed_pts * 0.40 + ping_pts * 0.18,
    };
    (raw * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_master_m3u8_variants_sorted_by_resolution() {
        let m3u8 = r#"#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
1080p/index.m3u8
"#;
        let list = parse_m3u8_variants(m3u8, "https://cdn.example.com/v/master.m3u8");
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].height, Some(1080));
        assert_eq!(list[0].url, "https://cdn.example.com/v/1080p/index.m3u8");
    }

    #[test]
    fn strategy_weights_favor_quality_vs_speed() {
        let hi_q = SourceProbeResult {
            key: "a".into(),
            url: "https://a".into(),
            status: "ok".into(),
            quality: "4K".into(),
            width: Some(3840),
            height: Some(2160),
            bandwidth_bps: Some(12_000_000),
            ping_time_ms: 400,
            load_speed_bps: 2 * 1024 * 1024,
            score: 0.0,
            from_cache: false,
            error: None,
        };
        let fast = SourceProbeResult {
            key: "b".into(),
            url: "https://b".into(),
            status: "ok".into(),
            quality: "720P".into(),
            width: Some(1280),
            height: Some(720),
            bandwidth_bps: Some(1_500_000),
            ping_time_ms: 60,
            load_speed_bps: 9 * 1024 * 1024,
            score: 0.0,
            from_cache: false,
            error: None,
        };
        assert!(compute_score(&hi_q, "quality") > compute_score(&fast, "quality"));
        assert!(compute_score(&fast, "speed") > compute_score(&hi_q, "speed"));
    }
}
