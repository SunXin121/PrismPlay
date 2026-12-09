use crate::error::AppResult;
use crate::models::MediaHttpHeaders;
use crate::ssrf::{sanitize_header_value, validate_parsed_url};
use parking_lot::RwLock;
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, COOKIE, ORIGIN, RANGE, REFERER, USER_AGENT,
};
use reqwest::{redirect, Client, Proxy};
use std::collections::VecDeque;
use std::time::Duration;

/// Canonical desktop browser User-Agent shared across HTTP clients and proxy streams.
pub const DEFAULT_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

/// Canonical IPTV / live player User-Agent.
pub const DEFAULT_LIVE_UA: &str = "AptvPlayer/1.4.10";

/// Canonical Quark PC client User-Agent required for direct download stream resolution.
pub const QUARK_PC_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.14.2 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch";

const MAX_CACHED_PROXY_CLIENTS: usize = 8;

/// Build a `reqwest::redirect::Policy` that limits redirect hops AND validates every
/// target redirect URL against `ssrf::validate_parsed_url(..., allow_private)`.
pub fn ssrf_redirect_policy(allow_private: bool, max_hops: usize) -> redirect::Policy {
    redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= max_hops {
            return attempt.error("上游重定向次数过多");
        }
        if let Err(err) = validate_parsed_url(attempt.url(), allow_private) {
            return attempt.error(err.to_string());
        }
        attempt.follow()
    })
}

/// Convert `MediaHttpHeaders` into a sanitized `reqwest::header::HeaderMap`, stripping
/// CR/LF/NUL characters and hop-by-hop / framing headers (`host`, `connection`,
/// `content-length`, `transfer-encoding`, `range`).
pub fn build_sanitized_headers(
    custom: &MediaHttpHeaders,
    default_ua: &str,
    default_referer: Option<&str>,
    range: Option<&str>,
) -> HeaderMap {
    let mut map = HeaderMap::new();

    let ua = custom
        .user_agent
        .as_deref()
        .and_then(sanitize_header_value)
        .unwrap_or_else(|| default_ua.to_string());
    if !ua.is_empty() {
        if let Ok(v) = HeaderValue::from_str(&ua) {
            map.insert(USER_AGENT, v);
        }
    }

    let referer = custom
        .referer
        .as_deref()
        .and_then(sanitize_header_value)
        .or_else(|| default_referer.and_then(sanitize_header_value));
    if let Some(r) = referer {
        if let Ok(v) = HeaderValue::from_str(&r) {
            map.insert(REFERER, v);
        }
    }

    if let Some(orig) = custom.origin.as_deref().and_then(sanitize_header_value) {
        if let Ok(v) = HeaderValue::from_str(&orig) {
            map.insert(ORIGIN, v);
        }
    }

    if let Some(cookie) = custom.cookie.as_deref().and_then(sanitize_header_value) {
        if let Ok(v) = HeaderValue::from_str(&cookie) {
            map.insert(COOKIE, v);
        }
    }

    for (k, v) in &custom.extra {
        let lower = k.trim().to_ascii_lowercase();
        if is_forbidden_override_header(&lower) {
            continue;
        }
        if let (Some(clean_val), Ok(name)) = (
            sanitize_header_value(v),
            HeaderName::from_bytes(lower.as_bytes()),
        ) {
            if let Ok(val) = HeaderValue::from_str(&clean_val) {
                map.insert(name, val);
            }
        }
    }

    if let Some(rng) = range.and_then(sanitize_header_value) {
        if let Ok(v) = HeaderValue::from_str(&rng) {
            map.insert(RANGE, v);
        }
    }

    map
}

/// Returns `true` if a header name is hop-by-hop or framing-sensitive and must not be
/// overridden by untrusted source metadata or scripts.
pub fn is_forbidden_override_header(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "" | "host" | "connection" | "content-length" | "transfer-encoding" | "range"
    )
}

/// Parse an optional JSON-serialized `MediaHttpHeaders` string into a sanitized `HeaderMap`.
pub fn parse_json_headers_map(raw_json: &str, default_ua: &str) -> HeaderMap {
    let parsed = if raw_json.trim().is_empty() {
        MediaHttpHeaders::default()
    } else {
        serde_json::from_str::<MediaHttpHeaders>(raw_json).unwrap_or_default()
    };
    build_sanitized_headers(&parsed, default_ua, None, None)
}

/// Thread-safe, bounded cache of per-proxy `reqwest::Client` pools shared by TMDB, Douban,
/// and AnimeSchedule services so changing proxy URLs never leaks unbounded connection pools.
pub struct BoundedProxyClientCache {
    default_client: Client,
    connect_timeout: Duration,
    request_timeout: Duration,
    redirect_hops: Option<usize>,
    entries: RwLock<VecDeque<(String, Client)>>,
}

impl BoundedProxyClientCache {
    pub fn new(
        connect_timeout: Duration,
        request_timeout: Duration,
        redirect_hops: Option<usize>,
    ) -> AppResult<Self> {
        let default_client = Self::build_single(connect_timeout, request_timeout, redirect_hops, None)?;
        Ok(Self {
            default_client,
            connect_timeout,
            request_timeout,
            redirect_hops,
            entries: RwLock::new(VecDeque::with_capacity(MAX_CACHED_PROXY_CLIENTS)),
        })
    }

    fn build_single(
        connect_timeout: Duration,
        request_timeout: Duration,
        redirect_hops: Option<usize>,
        proxy_url: Option<&str>,
    ) -> AppResult<Client> {
        let mut builder = Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(request_timeout);
        if let Some(hops) = redirect_hops {
            builder = builder.redirect(if hops == 0 {
                redirect::Policy::none()
            } else {
                redirect::Policy::limited(hops)
            });
        }
        if let Some(p) = proxy_url {
            builder = builder.proxy(Proxy::all(p)?);
        }
        Ok(builder.build()?)
    }

    pub fn client_for(&self, proxy_url: &str) -> AppResult<Client> {
        let trimmed = proxy_url.trim();
        if trimmed.is_empty() {
            return Ok(self.default_client.clone());
        }
        if let Some((_, client)) = self.entries.read().iter().find(|(k, _)| k == trimmed) {
            return Ok(client.clone());
        }
        let client = Self::build_single(
            self.connect_timeout,
            self.request_timeout,
            self.redirect_hops,
            Some(trimmed),
        )?;
        let mut guard = self.entries.write();
        if let Some((_, existing)) = guard.iter().find(|(k, _)| k == trimmed) {
            return Ok(existing.clone());
        }
        if guard.len() >= MAX_CACHED_PROXY_CLIENTS {
            guard.pop_front();
        }
        guard.push_back((trimmed.to_string(), client.clone()));
        Ok(client)
    }

    pub fn clear(&self) {
        self.entries.write().clear();
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.read().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::Redirect;
    use axum::routing::get;
    use axum::Router;
    use std::collections::HashMap;
    use tokio::net::TcpListener;

    #[test]
    fn sanitizes_headers_and_strips_forbidden_overrides() {
        let mut extra = HashMap::new();
        extra.insert("Host".into(), "evil.internal".into());
        extra.insert("Content-Length".into(), "999".into());
        extra.insert("X-Custom".into(), "  ok-val  ".into());
        extra.insert("X-Bad".into(), "bad\r\nInjected: 1".into());
        let custom = MediaHttpHeaders {
            user_agent: Some("CustomUA/1.0".into()),
            referer: Some("https://ref.example/".into()),
            origin: None,
            cookie: Some("sid=1\r\nEvil:2".into()),
            extra,
        };
        let map = build_sanitized_headers(&custom, DEFAULT_BROWSER_UA, None, Some("bytes=0-99"));
        assert_eq!(map.get(USER_AGENT).unwrap(), "CustomUA/1.0");
        assert_eq!(map.get(REFERER).unwrap(), "https://ref.example/");
        assert!(map.get(COOKIE).is_none());
        assert!(map.get("host").is_none());
        assert!(map.get("content-length").is_none());
        assert!(map.get("x-bad").is_none());
        assert_eq!(map.get("x-custom").unwrap(), "ok-val");
        assert_eq!(map.get(RANGE).unwrap(), "bytes=0-99");
    }

    #[test]
    fn bounded_proxy_client_cache_evicts_oldest() {
        let cache =
            BoundedProxyClientCache::new(Duration::from_secs(5), Duration::from_secs(10), None)
                .unwrap();
        for i in 0..12 {
            let _ = cache.client_for(&format!("http://127.0.0.1:{}", 18000 + i)).unwrap();
        }
        assert_eq!(cache.len(), MAX_CACHED_PROXY_CLIENTS);
        cache.clear();
        assert_eq!(cache.len(), 0);
    }

    #[tokio::test]
    async fn ssrf_redirect_policy_blocks_open_redirect_to_private_ip() {
        let app = Router::new().route(
            "/bounce",
            get(|| async { Redirect::temporary("http://169.254.169.254/latest/meta-data/") }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = Client::builder()
            .redirect(ssrf_redirect_policy(false, 5))
            .build()
            .unwrap();
        let res = client.get(format!("http://{addr}/bounce")).send().await;
        assert!(res.is_err(), "expected redirect to link-local metadata IP to fail");
    }
}
