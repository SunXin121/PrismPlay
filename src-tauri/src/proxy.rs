use crate::ad_filter::AdFilterService;
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{MediaHttpHeaders, ProxyStats, QuarkPlayUrlItem};
use crate::quark::{QuarkService, QUARK_PC_UA, QUARK_REFERER};
use crate::ssrf::{parse_proxy_url, sanitize_header_value};
use crate::tvbox::resolve_endpoint as resolve_tvbox_endpoint;
use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use futures_util::future::BoxFuture;
use futures_util::stream;
use futures_util::StreamExt;
use lru::LruCache;
use parking_lot::Mutex;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::num::NonZeroUsize;
use std::path::{Path as FsPath, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};
use url::Url;

const FIRST_CHUNK_BYTES: u64 = 512 * 1024; // 512 KiB for snappy start
const MAX_CACHE_BYTES: usize = 4 * 1024 * 1024; // 4 MiB hot chunk LRU (libmpv maintains its own demuxer cache)
const MAX_EDGE_CACHE_BYTES: usize = 4 * 1024 * 1024; // 4 MiB head/tail MKV/MP4 index cache
const MAX_IMAGE_CACHE_BYTES: usize = 24 * 1024 * 1024; // 24 MiB hot proxied image RAM LRU
const MAX_IMAGE_CACHE_ENTRIES: usize = 384;
const MAX_SINGLE_IMAGE_CACHE_BYTES: usize = 2560 * 1024; // 2.5 MiB max single RAM-cached image
const MAX_DISK_IMAGE_CACHE_BYTES: u64 = 160 * 1024 * 1024; // 160 MiB persistent disk image cache
const MAX_SINGLE_DISK_IMAGE_CACHE_BYTES: usize = 4 * 1024 * 1024; // 4 MiB max single disk-cached image
const DISK_IMAGE_CACHE_TTL: Duration = Duration::from_secs(7 * 24 * 3600);
const DISK_IMAGE_MAGIC: &[u8; 4] = b"PPIC";
const MAX_IMAGE_RESPONSE_BYTES: u64 = 20 * 1024 * 1024; // 20 MiB image safety cap
const MAX_M3U8_BYTES: usize = 8 * 1024 * 1024; // 8 MiB playlist safety cap
const MAX_SLIDING_WINDOW_BYTES: u64 = 10 * 1024 * 1024; // 10 MiB total in-flight + reorder ahead budget
const MAX_UNEXPECTED_FULL_CHUNK_BYTES: usize = 16 * 1024 * 1024; // Reject multi-GB 200 OK when Range is ignored
const MAX_REDIRECT_HOPS: usize = 6;
const REDIRECT_CACHE_TTL: Duration = Duration::from_secs(300);
const DEFAULT_PROFILE_TTL: Duration = Duration::from_secs(6 * 3600);
const MAX_PROXY_PROFILES: usize = 256;
const DEFAULT_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";
const DEFAULT_LIVE_UA: &str = "AptvPlayer/1.4.10";
const HEAD_PIN_LIMIT: u64 = 1024 * 1024; // Pin first 1 MiB
const TAIL_PIN_LIMIT: u64 = 2 * 1024 * 1024; // Pin last 2 MiB
const CHUNK_MAX_RETRIES: usize = 3;

/// Optional dynamic URL renewal hook invoked by `/proxy/stream` when upstream returns 401/403/410.
pub trait StreamUrlRenewer: Send + Sync {
    fn renew<'a>(&'a self, stale_url: &'a str) -> BoxFuture<'a, AppResult<Option<String>>>;
}

struct ProxyProfile {
    headers: MediaHttpHeaders,
    allow_private: bool,
    renewer: Option<Arc<dyn StreamUrlRenewer>>,
    expires_at: Instant,
}

#[derive(Default)]
struct ProxyProfileStore {
    entries: HashMap<String, ProxyProfile>,
}

impl ProxyProfileStore {
    fn prune(&mut self) {
        let now = Instant::now();
        self.entries.retain(|_, p| p.expires_at > now);
        while self.entries.len() >= MAX_PROXY_PROFILES {
            if let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, p)| p.expires_at)
                .map(|(k, _)| k.clone())
            {
                self.entries.remove(&oldest_key);
            } else {
                break;
            }
        }
    }

    fn insert(&mut self, profile: ProxyProfile) -> String {
        self.prune();
        let token = uuid::Uuid::new_v4().simple().to_string();
        self.entries.insert(token.clone(), profile);
        token
    }

    fn get_snapshot(
        &mut self,
        token: &str,
    ) -> Option<(MediaHttpHeaders, bool, Option<Arc<dyn StreamUrlRenewer>>)> {
        let now = Instant::now();
        if let Some(p) = self.entries.get(token) {
            if p.expires_at > now {
                return Some((p.headers.clone(), p.allow_private, p.renewer.clone()));
            }
        }
        self.entries.remove(token);
        None
    }

    fn remove(&mut self, token: &str) {
        self.entries.remove(token);
    }
}

struct ImageLru {
    map: LruCache<String, (Bytes, String)>,
    total_bytes: usize,
    limit_bytes: usize,
}

impl ImageLru {
    fn new(limit_bytes: usize, max_entries: usize) -> Self {
        Self {
            map: LruCache::new(NonZeroUsize::new(max_entries.max(1)).unwrap()),
            total_bytes: 0,
            limit_bytes,
        }
    }

    fn get(&mut self, key: &str) -> Option<(Bytes, String)> {
        self.map.get(key).cloned()
    }

    fn put(&mut self, key: String, bytes: Bytes, content_type: String) {
        let len = bytes.len();
        if len == 0 || len > MAX_SINGLE_IMAGE_CACHE_BYTES || len > self.limit_bytes {
            return;
        }
        if let Some((old, _)) = self.map.pop(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        while self.total_bytes + len > self.limit_bytes {
            if let Some((_, (evicted, _))) = self.map.pop_lru() {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            } else {
                break;
            }
        }
        self.total_bytes += len;
        if let Some((_, (evicted, _))) = self.map.push(key, (bytes, content_type)) {
            self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
        }
    }

    fn clear(&mut self) {
        self.map.clear();
        self.total_bytes = 0;
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ImageProxyQuery {
    pub url: Option<String>,
    pub source: Option<String>,
    pub referer: Option<String>,
    pub ua: Option<String>,
    pub token: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct GenericProxyQuery {
    pub url: Option<String>,
    pub source: Option<String>,
    pub token: Option<String>,
    pub ua: Option<String>,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub cookie: Option<String>,
    /// Optional JSON-encoded object of extra HTTP headers: `{"X-Foo":"bar"}`
    pub headers: Option<String>,
    pub filename: Option<String>,
    /// Set to "1" to bypass VOD M3U8 ad filtering
    pub noad: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct TvBoxImageRelayQuery {
    pub u: Option<String>,
    pub r: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct TvBoxStreamRelayQuery {
    pub u: Option<String>,
    pub h: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct TvBoxLiveRelayQuery {
    pub index: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64, // inclusive
}

#[derive(Debug, Clone, Deserialize)]
pub struct StreamQuery {
    pub quality: Option<String>,
}

struct ByteLru {
    map: LruCache<(String, u64, u64), Bytes>,
    total_bytes: usize,
    limit_bytes: usize,
}

impl ByteLru {
    fn new(limit_bytes: usize, max_entries: usize) -> Self {
        Self {
            map: LruCache::new(NonZeroUsize::new(max_entries.max(1)).unwrap()),
            total_bytes: 0,
            limit_bytes,
        }
    }

    fn get(&mut self, key: &(String, u64, u64)) -> Option<Bytes> {
        self.map.get(key).cloned()
    }

    fn put(&mut self, key: (String, u64, u64), val: Bytes) {
        let len = val.len();
        if len > self.limit_bytes / 2 {
            return;
        }
        if let Some(old) = self.map.pop(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
        }
        while self.total_bytes + len > self.limit_bytes {
            if let Some((_, evicted)) = self.map.pop_lru() {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
            } else {
                break;
            }
        }
        self.total_bytes += len;
        if let Some((_, evicted)) = self.map.push(key, val) {
            self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
        }
    }

    fn clear(&mut self) {
        self.map.clear();
        self.total_bytes = 0;
    }
}

struct ChunkCache {
    hot: Mutex<ByteLru>,
    edge: Mutex<ByteLru>, // head/tail metadata chunks pinned separately so sequential playback won't evict them
}

impl ChunkCache {
    fn new() -> Self {
        Self {
            hot: Mutex::new(ByteLru::new(MAX_CACHE_BYTES, 128)),
            edge: Mutex::new(ByteLru::new(MAX_EDGE_CACHE_BYTES, 64)),
        }
    }

    fn is_edge(start: u64, end: u64, total: u64) -> bool {
        start < HEAD_PIN_LIMIT || end >= total.saturating_sub(TAIL_PIN_LIMIT)
    }

    fn get(&self, file_id: &str, start: u64, end: u64, total: u64) -> Option<Bytes> {
        let key = (file_id.to_string(), start, end);
        if Self::is_edge(start, end, total) {
            if let Some(b) = self.edge.lock().get(&key) {
                return Some(b);
            }
        }
        self.hot.lock().get(&key)
    }

    fn put(&self, file_id: &str, start: u64, end: u64, total: u64, data: Bytes) {
        let key = (file_id.to_string(), start, end);
        if Self::is_edge(start, end, total) {
            self.edge.lock().put(key, data);
        } else {
            self.hot.lock().put(key, data);
        }
    }

    fn total_bytes(&self) -> usize {
        self.hot.lock().total_bytes + self.edge.lock().total_bytes
    }

    fn clear(&self) {
        self.hot.lock().clear();
        self.edge.lock().clear();
    }
}

#[derive(Default)]
struct Metrics {
    total_bytes: AtomicU64,
    speed_bps: AtomicU64,
    active_streams: AtomicUsize,
    active_chunks: AtomicUsize,
    cache_hits: AtomicU64,
    cache_misses: AtomicU64,
    url_refreshes: AtomicU64,
}

#[derive(Clone, Copy)]
enum HeaderProfile {
    QuarkPcUa,
    QuarkNoUa,
    BrowserOrigin,
}

impl HeaderProfile {
    fn all() -> &'static [HeaderProfile] {
        &[
            HeaderProfile::QuarkPcUa,
            HeaderProfile::QuarkNoUa,
            HeaderProfile::BrowserOrigin,
        ]
    }

    fn apply(&self, mut req: reqwest::RequestBuilder, cookie: &str) -> reqwest::RequestBuilder {
        req = req
            .header(reqwest::header::COOKIE, cookie)
            .header(reqwest::header::REFERER, QUARK_REFERER);
        match self {
            HeaderProfile::QuarkPcUa => req.header(reqwest::header::USER_AGENT, QUARK_PC_UA),
            HeaderProfile::QuarkNoUa => req,
            HeaderProfile::BrowserOrigin => req
                .header(reqwest::header::ORIGIN, "https://pan.quark.cn")
                .header(
                    reqwest::header::USER_AGENT,
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",
                ),
        }
    }
}

struct FileMeta {
    total_size: u64,
    content_type: String,
    active_url: String,
    profile: HeaderProfile,
}

#[derive(Clone)]
enum InflightImageOutcome {
    Cached(Bytes, String),
    StreamDirectly,
    Failed(u16, String),
}

struct InflightImageGuard {
    state: Arc<ProxyState>,
    key: String,
    tx: Option<watch::Sender<Option<InflightImageOutcome>>>,
}

impl InflightImageGuard {
    fn finish(mut self, outcome: InflightImageOutcome) {
        self.state.image_inflight.lock().remove(&self.key);
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Some(outcome));
        }
    }
}

impl Drop for InflightImageGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            self.state.image_inflight.lock().remove(&self.key);
            let _ = tx.send(Some(InflightImageOutcome::Failed(
                StatusCode::BAD_GATEWAY.as_u16(),
                "上游图片请求已中断".to_string(),
            )));
        }
    }
}

fn disk_image_cache_path(dir: &FsPath, cache_key: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(cache_key.as_bytes());
    let digest = hex::encode(hasher.finalize());
    dir.join(format!("{digest}.img"))
}

async fn read_disk_image_cache(dir: &FsPath, cache_key: &str) -> Option<(Bytes, String)> {
    let path = disk_image_cache_path(dir, cache_key);
    let meta = tokio::fs::metadata(&path).await.ok()?;
    if let Ok(modified) = meta.modified() {
        if let Ok(age) = SystemTime::now().duration_since(modified) {
            if age > DISK_IMAGE_CACHE_TTL {
                let _ = tokio::fs::remove_file(&path).await;
                return None;
            }
        }
    }
    let raw = tokio::fs::read(&path).await.ok()?;
    if raw.len() < 6 || &raw[..4] != DISK_IMAGE_MAGIC {
        let _ = tokio::fs::remove_file(&path).await;
        return None;
    }
    let ct_len = u16::from_be_bytes([raw[4], raw[5]]) as usize;
    if ct_len == 0 || ct_len > 256 || raw.len() <= 6 + ct_len {
        let _ = tokio::fs::remove_file(&path).await;
        return None;
    }
    let ct = std::str::from_utf8(&raw[6..6 + ct_len]).ok()?.to_string();
    let payload = Bytes::copy_from_slice(&raw[6 + ct_len..]);
    Some((payload, ct))
}

fn spawn_write_disk_image_cache(
    state: &Arc<ProxyState>,
    cache_key: String,
    bytes: Bytes,
    content_type: String,
) {
    let Some(dir) = state.image_cache_dir.clone() else {
        return;
    };
    if bytes.is_empty()
        || bytes.len() > MAX_SINGLE_DISK_IMAGE_CACHE_BYTES
        || content_type.len() > 256
        || content_type.is_empty()
    {
        return;
    }
    let write_count = state.image_disk_writes.fetch_add(1, Ordering::Relaxed) + 1;
    let should_prune = write_count % 64 == 0;
    let pruning_flag = state.image_disk_pruning.clone();

    tokio::task::spawn_blocking(move || {
        let final_path = disk_image_cache_path(&dir, &cache_key);
        let nonce: u32 = rand::random();
        let tmp_path = dir.join(format!(".tmp-{}-{nonce:08x}", std::process::id()));
        let mut out = Vec::with_capacity(6 + content_type.len() + bytes.len());
        out.extend_from_slice(DISK_IMAGE_MAGIC);
        out.extend_from_slice(&(content_type.len() as u16).to_be_bytes());
        out.extend_from_slice(content_type.as_bytes());
        out.extend_from_slice(&bytes);
        if std::fs::write(&tmp_path, &out).is_ok() {
            if std::fs::rename(&tmp_path, &final_path).is_err() {
                let _ = std::fs::remove_file(&tmp_path);
            }
        } else {
            let _ = std::fs::remove_file(&tmp_path);
        }

        if should_prune && !pruning_flag.swap(true, Ordering::AcqRel) {
            prune_disk_image_cache_sync(&dir, MAX_DISK_IMAGE_CACHE_BYTES, DISK_IMAGE_CACHE_TTL);
            pruning_flag.store(false, Ordering::Release);
        }
    });
}

fn prune_disk_image_cache_sync(dir: &FsPath, max_bytes: u64, ttl: Duration) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total: u64 = 0;

    for item in rd.flatten() {
        let path = item.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with(".tmp-") {
            if let Ok(m) = item.metadata() {
                if m.modified()
                    .ok()
                    .and_then(|t| now.duration_since(t).ok())
                    .is_some_and(|age| age > Duration::from_secs(600))
                {
                    let _ = std::fs::remove_file(&path);
                }
            }
            continue;
        }
        if !name.ends_with(".img") {
            continue;
        }
        let Ok(meta) = item.metadata() else {
            continue;
        };
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if now.duration_since(modified).is_ok_and(|age| age > ttl) {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        let len = meta.len();
        total = total.saturating_add(len);
        entries.push((path, len, modified));
    }

    if total <= max_bytes {
        return;
    }
    let target = (max_bytes * 4) / 5;
    entries.sort_by_key(|(_, _, m)| *m);
    for (path, len, _) in entries {
        if total <= target {
            break;
        }
        if std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

struct ProxyState {
    port: u16,
    auth_token: String,
    http: Client,
    http_no_redirect: Client,
    http_image: Client,
    db: Arc<Database>,
    quark: Arc<QuarkService>,
    ad_filter: Arc<AdFilterService>,
    cache: Arc<ChunkCache>,
    image_cache: Mutex<ImageLru>,
    image_cache_dir: Option<PathBuf>,
    image_disk_writes: AtomicU64,
    image_disk_pruning: Arc<AtomicBool>,
    image_inflight: Mutex<HashMap<String, watch::Receiver<Option<InflightImageOutcome>>>>,
    redirect_cache: Mutex<LruCache<String, (String, Instant)>>,
    profiles: Mutex<ProxyProfileStore>,
    metrics: Arc<Metrics>,
    meta_cache: Mutex<LruCache<String, (u64, String)>>, // saved_fid:url_name -> (total, content_type)
}

#[derive(Clone)]
pub struct LocalProxyServer {
    state: Arc<ProxyState>,
    shutdown: CancellationToken,
}

impl LocalProxyServer {
    pub async fn start(
        db: Arc<Database>,
        quark: Arc<QuarkService>,
        ad_filter: Arc<AdFilterService>,
    ) -> AppResult<Self> {
        Self::start_with_image_cache(db, quark, ad_filter, None).await
    }

    pub async fn start_with_image_cache(
        db: Arc<Database>,
        quark: Arc<QuarkService>,
        ad_filter: Arc<AdFilterService>,
        image_cache_dir: Option<PathBuf>,
    ) -> AppResult<Self> {
        let http = Client::builder()
            .pool_max_idle_per_host(8)
            .pool_idle_timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(45))
            .tcp_keepalive(Duration::from_secs(30))
            .tcp_nodelay(true)
            .build()?;

        let http_no_redirect = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(8)
            .pool_idle_timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(45))
            .tcp_keepalive(Duration::from_secs(30))
            .tcp_nodelay(true)
            .build()?;

        // Dedicated connection pool for poster/banner images so 4K video chunks never starve thumbnails
        let http_image = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .pool_max_idle_per_host(24)
            .pool_idle_timeout(Duration::from_secs(90))
            .connect_timeout(Duration::from_secs(8))
            .read_timeout(Duration::from_secs(18))
            .tcp_keepalive(Duration::from_secs(45))
            .tcp_nodelay(true)
            .build()?;

        if let Some(ref dir) = image_cache_dir {
            let _ = std::fs::create_dir_all(dir);
        }

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();

        let metrics = Arc::new(Metrics::default());
        let auth_token = hex::encode(rand::random::<[u8; 16]>());
        let image_disk_pruning = Arc::new(AtomicBool::new(false));
        let state = Arc::new(ProxyState {
            port,
            auth_token,
            http,
            http_no_redirect,
            http_image,
            db,
            quark,
            ad_filter,
            cache: Arc::new(ChunkCache::new()),
            image_cache: Mutex::new(ImageLru::new(MAX_IMAGE_CACHE_BYTES, MAX_IMAGE_CACHE_ENTRIES)),
            image_cache_dir: image_cache_dir.clone(),
            image_disk_writes: AtomicU64::new(0),
            image_disk_pruning: image_disk_pruning.clone(),
            image_inflight: Mutex::new(HashMap::new()),
            redirect_cache: Mutex::new(LruCache::new(NonZeroUsize::new(128).unwrap())),
            profiles: Mutex::new(ProxyProfileStore::default()),
            metrics: metrics.clone(),
            meta_cache: Mutex::new(LruCache::new(NonZeroUsize::new(48).unwrap())),
        });

        let shutdown = CancellationToken::new();

        // Lazy background prune of persistent disk image cache shortly after startup
        if let Some(dir) = image_cache_dir {
            let prune_shutdown = shutdown.clone();
            tokio::spawn(async move {
                tokio::select! {
                    _ = prune_shutdown.cancelled() => return,
                    _ = tokio::time::sleep(Duration::from_secs(6)) => {}
                }
                if !image_disk_pruning.swap(true, Ordering::AcqRel) {
                    let flag = image_disk_pruning.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        prune_disk_image_cache_sync(
                            &dir,
                            MAX_DISK_IMAGE_CACHE_BYTES,
                            DISK_IMAGE_CACHE_TTL,
                        );
                        flag.store(false, Ordering::Release);
                    })
                    .await;
                }
            });
        }

        // Speed sampler task (1s EMA smoothing)
        let speed_shutdown = shutdown.clone();
        tokio::spawn(async move {
            let mut last_total = 0u64;
            let mut ema = 0.0f64;
            let mut interval = tokio::time::interval(Duration::from_secs(1));
            loop {
                tokio::select! {
                    _ = speed_shutdown.cancelled() => break,
                    _ = interval.tick() => {
                        let cur = metrics.total_bytes.load(Ordering::Relaxed);
                        let delta = cur.saturating_sub(last_total);
                        last_total = cur;
                        if delta == 0 && ema < 1024.0 {
                            ema = 0.0;
                        } else {
                            ema = ema * 0.35 + (delta as f64) * 0.65;
                        }
                        metrics.speed_bps.store(ema as u64, Ordering::Relaxed);
                    }
                }
            }
        });

        let app = Router::new()
            .route("/health", get(|| async { "ok" }))
            .route(
                "/stream/{session_id}/{episode_index}",
                get(handle_stream).head(handle_stream),
            )
            // General Axum Proxy Gateway (T0.4)
            .route(
                "/proxy/image",
                get(handle_proxy_image).head(handle_proxy_image),
            )
            .route(
                "/proxy/stream",
                get(handle_generic_stream).head(handle_generic_stream),
            )
            .route(
                "/proxy/vod/m3u8",
                get(handle_vod_m3u8).head(handle_vod_m3u8),
            )
            .route("/proxy/vod/key", get(handle_vod_key))
            .route(
                "/proxy/vod/segment",
                get(handle_vod_segment).head(handle_vod_segment),
            )
            .route(
                "/proxy/live/m3u8",
                get(handle_live_m3u8).head(handle_live_m3u8),
            )
            .route("/proxy/live/key", get(handle_live_key))
            .route(
                "/proxy/live/segment",
                get(handle_live_segment).head(handle_live_segment),
            )
            // TVBox bridge relay routes (T1.8 — keeps bridge Token strictly on backend)
            .route(
                "/proxy/tvbox/image",
                get(handle_tvbox_image_relay).head(handle_tvbox_image_relay),
            )
            .route(
                "/proxy/tvbox/stream",
                get(handle_tvbox_stream_relay).head(handle_tvbox_stream_relay),
            )
            .route(
                "/proxy/tvbox/live",
                get(handle_tvbox_live_relay).head(handle_tvbox_live_relay),
            )
            .layer(middleware::from_fn_with_state(
                state.clone(),
                guard_local_proxy,
            ))
            .with_state(state.clone());

        let srv_shutdown = shutdown.clone();
        tokio::spawn(async move {
            info!("[proxy] local gateway & multi-thread Range proxy listening on 127.0.0.1:{port}");
            let server = axum::serve(listener, app).with_graceful_shutdown(async move {
                srv_shutdown.cancelled().await;
            });
            if let Err(e) = server.await {
                warn!("[proxy] server stopped with error: {e}");
            }
        });

        Ok(Self { state, shutdown })
    }

    pub fn port(&self) -> u16 {
        self.state.port
    }

    pub fn auth_token(&self) -> &str {
        &self.state.auth_token
    }

    pub fn stream_url(&self, session_id: &str, episode_index: usize, quality: Option<&str>) -> String {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        if let Some(q) = quality.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("quality", q);
        }
        ser.append_pair("auth", &self.state.auth_token);
        format!(
            "http://127.0.0.1:{}/stream/{}/{}?{}",
            self.state.port,
            session_id,
            episode_index,
            ser.finish()
        )
    }

    /// Register custom upstream headers & optional dynamic URL renewal callback under an opaque token.
    pub fn register_profile(
        &self,
        headers: MediaHttpHeaders,
        allow_private: bool,
        renewer: Option<Arc<dyn StreamUrlRenewer>>,
        ttl: Option<Duration>,
    ) -> String {
        let expires_at = Instant::now() + ttl.unwrap_or(DEFAULT_PROFILE_TTL);
        self.state.profiles.lock().insert(ProxyProfile {
            headers,
            allow_private,
            renewer,
            expires_at,
        })
    }

    pub fn unregister_profile(&self, token: &str) {
        self.state.profiles.lock().remove(token);
    }

    pub fn build_image_proxy_url(
        &self,
        target_url: &str,
        source: Option<&str>,
        token: Option<&str>,
    ) -> String {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        ser.append_pair("url", target_url);
        if let Some(s) = source.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("source", s.trim());
        }
        if let Some(t) = token.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("token", t.trim());
        }
        ser.append_pair("auth", &self.state.auth_token);
        format!(
            "http://127.0.0.1:{}/proxy/image?{}",
            self.state.port,
            ser.finish()
        )
    }

    pub fn build_stream_proxy_url(
        &self,
        target_url: &str,
        token: Option<&str>,
        filename: Option<&str>,
    ) -> String {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        ser.append_pair("url", target_url);
        if let Some(t) = token.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("token", t.trim());
        }
        if let Some(f) = filename.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("filename", f.trim());
        }
        ser.append_pair("auth", &self.state.auth_token);
        format!(
            "http://127.0.0.1:{}/proxy/stream?{}",
            self.state.port,
            ser.finish()
        )
    }

    pub fn build_m3u8_proxy_url(
        &self,
        is_live: bool,
        target_url: &str,
        source: Option<&str>,
        token: Option<&str>,
    ) -> String {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        ser.append_pair("url", target_url);
        if let Some(s) = source.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("source", s.trim());
        }
        if let Some(t) = token.filter(|s| !s.trim().is_empty()) {
            ser.append_pair("token", t.trim());
        }
        ser.append_pair("auth", &self.state.auth_token);
        let kind = if is_live { "live" } else { "vod" };
        format!(
            "http://127.0.0.1:{}/proxy/{kind}/m3u8?{}",
            self.state.port,
            ser.finish()
        )
    }

    pub fn stats(&self) -> ProxyStats {
        let m = &self.state.metrics;
        ProxyStats {
            port: self.state.port,
            auth_token: self.state.auth_token.clone(),
            speed_bytes_per_sec: m.speed_bps.load(Ordering::Relaxed),
            total_bytes_downloaded: m.total_bytes.load(Ordering::Relaxed),
            active_streams: m.active_streams.load(Ordering::Relaxed),
            active_chunk_requests: m.active_chunks.load(Ordering::Relaxed),
            cache_hits: m.cache_hits.load(Ordering::Relaxed),
            cache_misses: m.cache_misses.load(Ordering::Relaxed),
            cache_bytes: self.state.cache.total_bytes() + self.state.image_cache.lock().total_bytes,
            url_refreshes: m.url_refreshes.load(Ordering::Relaxed),
        }
    }

    /// Release video stream chunk caches when playback stops while preserving small poster cache.
    pub fn clear_stream_cache(&self) {
        self.state.cache.clear();
        self.state.profiles.lock().prune();
    }

    pub fn clear_cache(&self) {
        self.state.cache.clear();
        self.state.image_cache.lock().clear();
        self.state.redirect_cache.lock().clear();
        self.state.meta_cache.lock().clear();
    }

    pub fn shutdown(&self) {
        self.shutdown.cancel();
    }
}

struct StreamGuard {
    cancel: CancellationToken,
    metrics: Arc<Metrics>,
}

impl Drop for StreamGuard {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.metrics.active_streams.fetch_sub(1, Ordering::Relaxed);
    }
}

struct ChunkFlightGuard(Arc<Metrics>);

impl ChunkFlightGuard {
    fn enter(metrics: Arc<Metrics>) -> Self {
        metrics.active_chunks.fetch_add(1, Ordering::Relaxed);
        Self(metrics)
    }
}

impl Drop for ChunkFlightGuard {
    fn drop(&mut self) {
        let mut cur = self.0.active_chunks.load(Ordering::Relaxed);
        while cur > 0 {
            match self.0.active_chunks.compare_exchange_weak(
                cur,
                cur - 1,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(next) => cur = next,
            }
        }
    }
}

async fn handle_stream(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Path((session_id, episode_index)): Path<(String, usize)>,
    Query(query): Query<StreamQuery>,
    req_headers: HeaderMap,
) -> Response {
    match handle_stream_inner(state, method, session_id, episode_index, query, req_headers).await {
        Ok(resp) => resp,
        Err((code, msg)) => {
            warn!("[proxy] stream error ({code}): {msg}");
            (code, msg).into_response()
        }
    }
}

async fn handle_stream_inner(
    state: Arc<ProxyState>,
    method: Method,
    session_id: String,
    episode_index: usize,
    query: StreamQuery,
    req_headers: HeaderMap,
) -> Result<Response, (StatusCode, String)> {
    let settings = state
        .db
        .load_settings()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let quark_cfg = settings.quark;
    if !quark_cfg.enabled || quark_cfg.cookie.trim().is_empty() {
        return Err((StatusCode::BAD_REQUEST, "夸克网盘未配置或未启用".into()));
    }

    let (file, saved_fid) = state
        .quark
        .ensure_episode_saved(&session_id, episode_index, &quark_cfg)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;

    let play_urls = state
        .quark
        .get_or_refresh_play_urls(
            &session_id,
            &saved_fid,
            &quark_cfg.cookie,
            &quark_cfg.play_mode,
            None,
        )
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;

    let ordered = order_candidates(&play_urls, query.quality.as_deref());
    let effective_cookie = state
        .quark
        .get_effective_cookie(&quark_cfg.cookie)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;

    let selected_quality = ordered
        .first()
        .map(|c| c.name.clone())
        .unwrap_or_else(|| "原画".into());

    let meta = probe_candidates(
        &state,
        &saved_fid,
        &file.name,
        file.size,
        &ordered,
        &effective_cookie,
    )
    .await
    .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;

    let range_header = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());

    let (byte_range, is_partial) = match range_header {
        Some(raw) => match parse_http_range(raw, meta.total_size) {
            Some(r) => (r, true),
            None => {
                let mut resp = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                if let Ok(v) = HeaderValue::from_str(&format!("bytes */{}", meta.total_size)) {
                    resp.headers_mut().insert(header::CONTENT_RANGE, v);
                }
                return Ok(resp);
            }
        },
        None => (
            ByteRange {
                start: 0,
                end: meta.total_size.saturating_sub(1),
            },
            false,
        ),
    };

    let content_len = if meta.total_size == 0 {
        0
    } else {
        byte_range.end - byte_range.start + 1
    };

    let mut resp_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&meta.content_type) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    resp_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    if let Ok(v) = HeaderValue::from_str(&content_len.to_string()) {
        resp_headers.insert(header::CONTENT_LENGTH, v);
    }
    if is_partial {
        if let Ok(v) = HeaderValue::from_str(&format!(
            "bytes {}-{}/{}",
            byte_range.start, byte_range.end, meta.total_size
        )) {
            resp_headers.insert(header::CONTENT_RANGE, v);
        }
    }

    let status = if is_partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };

    if method == Method::HEAD || content_len == 0 {
        return Ok((status, resp_headers, Body::empty()).into_response());
    }

    let cancel = CancellationToken::new();
    state.metrics.active_streams.fetch_add(1, Ordering::Relaxed);
    let guard = Arc::new(StreamGuard {
        cancel: cancel.clone(),
        metrics: state.metrics.clone(),
    });

    let chunk_size = (quark_cfg.chunk_size_kb.clamp(256, 4096) as u64) * 1024;
    let concurrency = quark_cfg.concurrency.clamp(1, 12);

    // Small probes (<= 1 chunk) or single-thread mode: simple direct stream / single chunk fetch
    if !quark_cfg.multi_thread || concurrency <= 1 {
        let body = build_single_thread_body(
            state.clone(),
            session_id,
            saved_fid,
            selected_quality,
            quark_cfg.cookie,
            quark_cfg.play_mode,
            meta,
            byte_range,
            cancel,
            guard,
        );
        return Ok((status, resp_headers, body).into_response());
    }

    // Multi-thread sliding-window pipeline with backpressure & immediate head emission
    let body = build_sliding_window_body(
        state.clone(),
        session_id,
        saved_fid,
        selected_quality,
        quark_cfg.cookie,
        quark_cfg.play_mode,
        meta,
        byte_range,
        chunk_size,
        concurrency,
        cancel,
        guard,
    );

    Ok((status, resp_headers, body).into_response())
}

fn order_candidates(urls: &[QuarkPlayUrlItem], requested: Option<&str>) -> Vec<QuarkPlayUrlItem> {
    if let Some(q) = requested.filter(|s| !s.is_empty()) {
        if let Some(sel) = urls.iter().find(|u| u.name == q) {
            let mut out = vec![sel.clone()];
            out.extend(urls.iter().filter(|u| u.url != sel.url).cloned());
            return out;
        }
    }
    urls.to_vec()
}

fn guess_mime_from_filename(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".mkv") {
        "video/x-matroska"
    } else if lower.ends_with(".mp4") || lower.ends_with(".m4v") {
        "video/mp4"
    } else if lower.ends_with(".ts") || lower.ends_with(".m2ts") {
        "video/mp2t"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".mov") {
        "video/quicktime"
    } else if lower.ends_with(".avi") {
        "video/x-msvideo"
    } else if lower.ends_with(".flv") {
        "video/x-flv"
    } else {
        "application/octet-stream"
    }
}

async fn probe_candidates(
    state: &ProxyState,
    saved_fid: &str,
    file_name: &str,
    known_size: u64,
    candidates: &[QuarkPlayUrlItem],
    cookie: &str,
) -> AppResult<FileMeta> {
    if let Some(first) = candidates.first() {
        let meta_key = format!("{saved_fid}:{}", first.name);
        if let Some((total, ct)) = state.meta_cache.lock().get(&meta_key).cloned() {
            return Ok(FileMeta {
                total_size: total,
                content_type: ct,
                active_url: first.url.clone(),
                profile: HeaderProfile::QuarkPcUa,
            });
        }
        // For original file, if share metadata already tells us exact size, skip an extra roundtrip!
        if first.name == "原画" && known_size > 0 {
            let ct = guess_mime_from_filename(file_name).to_string();
            return Ok(FileMeta {
                total_size: known_size,
                content_type: ct,
                active_url: first.url.clone(),
                profile: HeaderProfile::QuarkPcUa,
            });
        }
    }

    let mut last_err = String::from("无可用上游地址");
    for cand in candidates {
        for &profile in HeaderProfile::all() {
            let req = profile
                .apply(state.http.get(&cand.url), cookie)
                .header(reqwest::header::RANGE, "bytes=0-0");
            match req.send().await {
                Ok(resp) if resp.status().is_success() || resp.status() == StatusCode::PARTIAL_CONTENT => {
                    let total = resp
                        .headers()
                        .get(reqwest::header::CONTENT_RANGE)
                        .and_then(|v| v.to_str().ok())
                        .and_then(parse_content_range_total)
                        .or_else(|| {
                            resp.headers()
                                .get(reqwest::header::CONTENT_LENGTH)
                                .and_then(|v| v.to_str().ok())
                                .and_then(|s| s.parse::<u64>().ok())
                        })
                        .unwrap_or(known_size);
                    let ct = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| guess_mime_from_filename(file_name).to_string());

                    if total > 0 {
                        let meta_key = format!("{saved_fid}:{}", cand.name);
                        state.meta_cache.lock().put(meta_key, (total, ct.clone()));
                        return Ok(FileMeta {
                            total_size: total,
                            content_type: ct,
                            active_url: cand.url.clone(),
                            profile,
                        });
                    }
                }
                Ok(resp) => {
                    last_err = format!("上游返回 HTTP {}", resp.status());
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
        }
    }

    Err(AppError::msg(format!("探测夸克视频流失败: {last_err}")))
}

#[allow(clippy::too_many_arguments)]
fn build_single_thread_body(
    state: Arc<ProxyState>,
    session_id: String,
    saved_fid: String,
    quality_name: String,
    raw_cookie: String,
    play_mode: String,
    meta: FileMeta,
    range: ByteRange,
    cancel: CancellationToken,
    guard: Arc<StreamGuard>,
) -> Body {
    let (tx, rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(8);

    tokio::spawn(async move {
        let _flight = ChunkFlightGuard::enter(state.metrics.clone());
        let mut active_url = meta.active_url;
        let mut profile = meta.profile;
        let mut offset = range.start;

        for attempt in 0..=CHUNK_MAX_RETRIES {
            if cancel.is_cancelled() || offset > range.end {
                break;
            }
            let cookie = match state.quark.get_effective_cookie(&raw_cookie) {
                Ok(c) => c,
                Err(e) => {
                    let _ = tx.send(Err(std::io::Error::other(e.to_string()))).await;
                    return;
                }
            };
            let range_val = format!("bytes={offset}-{}", range.end);
            let req = profile
                .apply(state.http.get(&active_url), &cookie)
                .header(reqwest::header::RANGE, range_val);

            let resp = tokio::select! {
                _ = cancel.cancelled() => return,
                r = req.send() => r,
            };

            match resp {
                Ok(r) if r.status().is_success() || r.status() == StatusCode::PARTIAL_CONTENT => {
                    let mut byte_stream = r.bytes_stream();
                    loop {
                        let next = tokio::select! {
                            _ = cancel.cancelled() => return,
                            item = byte_stream.next() => item,
                        };
                        match next {
                            Some(Ok(chunk)) => {
                                let len = chunk.len() as u64;
                                state.metrics.total_bytes.fetch_add(len, Ordering::Relaxed);
                                offset += len;
                                if tx.send(Ok(chunk)).await.is_err() {
                                    return;
                                }
                                if offset > range.end {
                                    return;
                                }
                            }
                            Some(Err(e)) => {
                                warn!("[proxy] single stream read err at {offset}: {e}");
                                break;
                            }
                            None => return,
                        }
                    }
                }
                Ok(r) if matches!(r.status(), StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED | StatusCode::GONE) => {
                    if let Some((new_url, new_prof)) = refresh_url_or_profile(
                        &state,
                        &session_id,
                        &saved_fid,
                        &quality_name,
                        &raw_cookie,
                        &play_mode,
                        &active_url,
                        profile,
                    )
                    .await
                    {
                        active_url = new_url;
                        profile = new_prof;
                        continue;
                    }
                    if attempt == CHUNK_MAX_RETRIES {
                        let _ = tx
                            .send(Err(std::io::Error::other(format!(
                                "上游拒绝访问 ({})",
                                r.status()
                            ))))
                            .await;
                        return;
                    }
                }
                Ok(r) => {
                    if attempt == CHUNK_MAX_RETRIES {
                        let _ = tx
                            .send(Err(std::io::Error::other(format!(
                                "上游返回异常 HTTP {}",
                                r.status()
                            ))))
                            .await;
                        return;
                    }
                }
                Err(e) => {
                    if attempt == CHUNK_MAX_RETRIES {
                        let _ = tx.send(Err(std::io::Error::other(e.to_string()))).await;
                        return;
                    }
                }
            }

            let delay = Duration::from_millis(200 * (1u64 << attempt));
            tokio::select! {
                _ = cancel.cancelled() => return,
                _ = tokio::time::sleep(delay) => {}
            }
        }
    });

    let out_stream = stream::unfold((rx, guard), |(mut rx, guard)| async move {
        rx.recv().await.map(|item| (item, (rx, guard)))
    });
    Body::from_stream(out_stream)
}

/// Sliding-window multi-thread Range pipeline:
/// - Smaller first chunk (512 KiB) for fast start
/// - Emits chunk `next_emit` immediately upon completion (zero whole-window stall)
/// - Bounded ahead window provides automatic backpressure when mpv pauses
/// - Head/Tail edge cache accelerates MKV/MP4 Cues/moov seeks
/// - Automatic singleflight URL rotation on HTTP 403 expiration
/// - Immediate abort on client disconnect / seek
#[allow(clippy::too_many_arguments)]
fn build_sliding_window_body(
    state: Arc<ProxyState>,
    session_id: String,
    saved_fid: String,
    quality_name: String,
    raw_cookie: String,
    play_mode: String,
    meta: FileMeta,
    range: ByteRange,
    chunk_size: u64,
    concurrency: usize,
    cancel: CancellationToken,
    guard: Arc<StreamGuard>,
) -> Body {
    let plan = ChunkPlan::new(range.start, range.end, chunk_size, FIRST_CHUNK_BYTES);
    let total_chunks = plan.len();
    // Byte-budgeted sliding window keeps throughput saturated without hoarding ~48 MiB on large chunks
    let eff_chunk = plan.chunk_size.max(64 * 1024);
    let min_ahead = concurrency.clamp(2, 3);
    let cap_ahead = (concurrency.saturating_mul(2)).clamp(min_ahead, 10);
    let budget_chunks = usize::try_from(MAX_SLIDING_WINDOW_BYTES / eff_chunk).unwrap_or(cap_ahead);
    let max_ahead = budget_chunks.clamp(min_ahead, cap_ahead);

    // Tight channel capacity creates backpressure directly into the scheduler loop
    let (out_tx, out_rx) = mpsc::channel::<Result<Bytes, std::io::Error>>(2);

    tokio::spawn(async move {
        let shared_url = Arc::new(tokio::sync::RwLock::new((meta.active_url, meta.profile)));
        let (done_tx, mut done_rx) =
            mpsc::channel::<(usize, Result<Bytes, String>)>(max_ahead.max(4));

        let mut next_spawn = 0usize;
        let mut next_emit = 0usize;
        let mut in_flight = 0usize;
        let mut ready: BTreeMap<usize, Bytes> = BTreeMap::new();

        while next_emit < total_chunks {
            if cancel.is_cancelled() {
                break;
            }

            // Fill concurrency window within max_ahead bound
            while next_spawn < total_chunks
                && in_flight < concurrency
                && next_spawn < next_emit + max_ahead
            {
                let idx = next_spawn;
                let Some((c_start, c_end)) = plan.get(idx) else {
                    break;
                };
                next_spawn += 1;

                // Fast path: cache hit
                if let Some(cached) = state
                    .cache
                    .get(&saved_fid, c_start, c_end, meta.total_size)
                {
                    state.metrics.cache_hits.fetch_add(1, Ordering::Relaxed);
                    ready.insert(idx, cached);
                    continue;
                }

                state.metrics.cache_misses.fetch_add(1, Ordering::Relaxed);
                in_flight += 1;

                let st = state.clone();
                let sid = session_id.clone();
                let sfid = saved_fid.clone();
                let qname = quality_name.clone();
                let rcookie = raw_cookie.clone();
                let pmode = play_mode.clone();
                let surl = shared_url.clone();
                let tok = cancel.clone();
                let dtx = done_tx.clone();
                let total_size = meta.total_size;

                tokio::spawn(async move {
                    let _fg = ChunkFlightGuard::enter(st.metrics.clone());
                    let res = fetch_chunk_with_retry(
                        &st, &sid, &sfid, &qname, &rcookie, &pmode, &surl, c_start, c_end, &tok,
                    )
                    .await;
                    if let Ok(ref data) = res {
                        st.cache.put(&sfid, c_start, c_end, total_size, data.clone());
                    }
                    let _ = dtx.send((idx, res)).await;
                });
            }

            // Emit all contiguous head chunks immediately!
            while let Some(data) = ready.remove(&next_emit) {
                next_emit += 1;
                let send_ok = tokio::select! {
                    _ = cancel.cancelled() => false,
                    res = out_tx.send(Ok(data)) => res.is_ok(),
                };
                if !send_ok {
                    cancel.cancel();
                    return;
                }
            }

            if next_emit >= total_chunks {
                break;
            }

            // Wait for any in-flight chunk completion (only if we can't emit next_emit yet)
            if in_flight > 0 {
                let completed = tokio::select! {
                    _ = cancel.cancelled() => return,
                    item = done_rx.recv() => item,
                };
                match completed {
                    Some((idx, Ok(data))) => {
                        in_flight = in_flight.saturating_sub(1);
                        ready.insert(idx, data);
                    }
                    Some((idx, Err(err))) => {
                        if !cancel.is_cancelled() {
                            warn!("[proxy] chunk {idx} failed permanently: {err}");
                            let _ = out_tx.send(Err(std::io::Error::other(err))).await;
                            cancel.cancel();
                        }
                        return;
                    }
                    None => break,
                }
            }
        }
    });

    let out_stream = stream::unfold((out_rx, guard), |(mut rx, guard)| async move {
        rx.recv().await.map(|item| (item, (rx, guard)))
    });
    Body::from_stream(out_stream)
}

#[allow(clippy::too_many_arguments)]
async fn fetch_chunk_with_retry(
    state: &ProxyState,
    session_id: &str,
    saved_fid: &str,
    quality_name: &str,
    raw_cookie: &str,
    play_mode: &str,
    shared_url: &tokio::sync::RwLock<(String, HeaderProfile)>,
    start: u64,
    end: u64,
    cancel: &CancellationToken,
) -> Result<Bytes, String> {
    let expected_len = (end - start + 1) as usize;
    let range_header = format!("bytes={start}-{end}");
    let mut last_err = String::from("chunk fetch failed");

    for attempt in 0..=CHUNK_MAX_RETRIES {
        if cancel.is_cancelled() {
            return Err("cancelled".into());
        }

        let (url, profile) = shared_url.read().await.clone();
        let cookie = state
            .quark
            .get_effective_cookie(raw_cookie)
            .map_err(|e| e.to_string())?;

        let req = profile
            .apply(state.http.get(&url), &cookie)
            .header(reqwest::header::RANGE, &range_header);

        let resp = tokio::select! {
            _ = cancel.cancelled() => return Err("cancelled".into()),
            r = req.send() => r,
        };

        match resp {
            Ok(r) if r.status() == StatusCode::PARTIAL_CONTENT || r.status() == StatusCode::OK => {
                let status = r.status();
                let content_len = r.content_length();
                if status == StatusCode::OK {
                    if let Some(cl) = content_len {
                        if cl > MAX_UNEXPECTED_FULL_CHUNK_BYTES as u64 {
                            last_err = format!("上游忽略 Range 返回完整 200 响应 ({cl} bytes)");
                            continue;
                        }
                    }
                    if start > 0 && end >= MAX_UNEXPECTED_FULL_CHUNK_BYTES as u64 {
                        last_err = format!("上游忽略 Range 返回 200 响应 (offset {start}-{end})");
                        continue;
                    }
                }

                let max_bytes = if status == StatusCode::OK {
                    MAX_UNEXPECTED_FULL_CHUNK_BYTES
                } else {
                    expected_len.saturating_add(256 * 1024)
                };
                let initial_cap = if status == StatusCode::OK {
                    content_len
                        .map(|cl| cl as usize)
                        .unwrap_or(expected_len)
                        .min(4 * 1024 * 1024)
                } else {
                    content_len
                        .map(|cl| (cl as usize).min(expected_len))
                        .unwrap_or(expected_len)
                        .min(4 * 1024 * 1024)
                };

                let mut buf = Vec::with_capacity(initial_cap);
                let mut stream = r.bytes_stream();
                let mut read_err: Option<String> = None;

                loop {
                    let next_piece = tokio::select! {
                        _ = cancel.cancelled() => return Err("cancelled".into()),
                        item = stream.next() => item,
                    };
                    match next_piece {
                        Some(Ok(piece)) => {
                            let next_len = buf.len().saturating_add(piece.len());
                            if next_len > max_bytes {
                                read_err = Some(format!(
                                    "分片响应超出安全上限: {next_len} > {max_bytes}"
                                ));
                                break;
                            }
                            state
                                .metrics
                                .total_bytes
                                .fetch_add(piece.len() as u64, Ordering::Relaxed);
                            buf.extend_from_slice(&piece);
                            // For chunked 200 OK with small offset, stop as soon as requested span arrives
                            if status == StatusCode::OK
                                && content_len.is_none()
                                && (buf.len() as u64) > end
                            {
                                break;
                            }
                        }
                        Some(Err(e)) => {
                            read_err = Some(e.to_string());
                            break;
                        }
                        None => break,
                    }
                }

                if let Some(err) = read_err {
                    last_err = err;
                } else {
                    let b = Bytes::from(buf);
                    if status == StatusCode::OK && b.len() > expected_len {
                        let s = start as usize;
                        let e = (end as usize + 1).min(b.len());
                        if s < e {
                            return Ok(b.slice(s..e));
                        }
                    }
                    if b.len() == expected_len
                        || (status == StatusCode::PARTIAL_CONTENT && !b.is_empty())
                    {
                        return Ok(b);
                    }
                    last_err = format!("分片长度异常: got {} expected {}", b.len(), expected_len);
                }
            }
            Ok(r) if matches!(r.status(), StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED | StatusCode::GONE) => {
                last_err = format!("HTTP {}", r.status());
                if let Some(next_pair) = refresh_url_or_profile(
                    state,
                    session_id,
                    saved_fid,
                    quality_name,
                    raw_cookie,
                    play_mode,
                    &url,
                    profile,
                )
                .await
                {
                    *shared_url.write().await = next_pair;
                    continue;
                }
            }
            Ok(r) => {
                last_err = format!("HTTP {}", r.status());
            }
            Err(e) => {
                last_err = e.to_string();
            }
        }

        if attempt < CHUNK_MAX_RETRIES {
            let delay = Duration::from_millis(200 * (1u64 << attempt));
            debug!("[proxy] retry chunk {start}-{end} (attempt {}) after {delay:?}: {last_err}", attempt + 1);
            tokio::select! {
                _ = cancel.cancelled() => return Err("cancelled".into()),
                _ = tokio::time::sleep(delay) => {}
            }
        }
    }

    Err(last_err)
}

#[allow(clippy::too_many_arguments)]
async fn refresh_url_or_profile(
    state: &ProxyState,
    session_id: &str,
    saved_fid: &str,
    quality_name: &str,
    raw_cookie: &str,
    play_mode: &str,
    stale_url: &str,
    current_profile: HeaderProfile,
) -> Option<(String, HeaderProfile)> {
    // 1. Try next header profile first if we're on the initial profile
    let next_profile = match current_profile {
        HeaderProfile::QuarkPcUa => Some(HeaderProfile::QuarkNoUa),
        HeaderProfile::QuarkNoUa => Some(HeaderProfile::BrowserOrigin),
        HeaderProfile::BrowserOrigin => None,
    };

    // 2. Refresh upstream direct URL via singleflight (handles 403 link expiration seamlessly)
    match state
        .quark
        .get_or_refresh_play_urls(session_id, saved_fid, raw_cookie, play_mode, Some(stale_url))
        .await
    {
        Ok(urls) => {
            let ordered = order_candidates(&urls, Some(quality_name));
            if let Some(first) = ordered.first() {
                if first.url != stale_url {
                    state.metrics.url_refreshes.fetch_add(1, Ordering::Relaxed);
                    info!("[proxy] seamlessly refreshed expired Quark direct URL for {saved_fid}");
                    return Some((first.url.clone(), HeaderProfile::QuarkPcUa));
                }
            }
            next_profile.map(|p| (stale_url.to_string(), p))
        }
        Err(e) => {
            warn!("[proxy] refresh expired URL failed: {e}");
            next_profile.map(|p| (stale_url.to_string(), p))
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct ChunkPlan {
    start: u64,
    end: u64,
    chunk_size: u64,
    first_chunk_len: u64,
    total_chunks: usize,
}

impl ChunkPlan {
    fn new(start: u64, end: u64, chunk_size: u64, first_chunk_size: u64) -> Self {
        let chunk_size = chunk_size.max(64 * 1024);
        if start > end {
            return Self {
                start,
                end,
                chunk_size,
                first_chunk_len: 0,
                total_chunks: 0,
            };
        }
        let total = (end as u128) - (start as u128) + 1;
        let first_chunk_len = if first_chunk_size > 0
            && total > first_chunk_size as u128
            && first_chunk_size < chunk_size
        {
            first_chunk_size
        } else {
            0
        };
        let rest = total - (first_chunk_len as u128);
        let cs = chunk_size as u128;
        let rest_chunks = if rest == 0 { 0 } else { (rest - 1) / cs + 1 };
        let total_chunks = usize::try_from(rest_chunks + u128::from(first_chunk_len > 0))
            .unwrap_or(usize::MAX);
        Self {
            start,
            end,
            chunk_size,
            first_chunk_len,
            total_chunks,
        }
    }

    fn len(&self) -> usize {
        self.total_chunks
    }

    fn get(&self, idx: usize) -> Option<(u64, u64)> {
        if idx >= self.total_chunks {
            return None;
        }
        if self.first_chunk_len > 0 {
            if idx == 0 {
                return Some((self.start, self.start + self.first_chunk_len - 1));
            }
            let rest_idx = (idx - 1) as u64;
            let c_start = self
                .start
                .saturating_add(self.first_chunk_len)
                .saturating_add(rest_idx.saturating_mul(self.chunk_size));
            let c_end = c_start.saturating_add(self.chunk_size - 1).min(self.end);
            Some((c_start, c_end))
        } else {
            let c_start = self
                .start
                .saturating_add((idx as u64).saturating_mul(self.chunk_size));
            let c_end = c_start.saturating_add(self.chunk_size - 1).min(self.end);
            Some((c_start, c_end))
        }
    }
}

pub fn plan_chunks(start: u64, end: u64, chunk_size: u64, first_chunk_size: u64) -> Vec<(u64, u64)> {
    if start > end {
        return Vec::new();
    }
    let chunk_size = chunk_size.max(64 * 1024);
    let mut out = Vec::new();
    let mut cursor = start;

    // Use a smaller first chunk for lower TTFB when total requested span exceeds it
    let total = end - start + 1;
    if first_chunk_size > 0 && total > first_chunk_size && first_chunk_size < chunk_size {
        let first_end = (cursor + first_chunk_size - 1).min(end);
        out.push((cursor, first_end));
        cursor = first_end + 1;
    }

    while cursor <= end {
        let c_end = cursor.saturating_add(chunk_size - 1).min(end);
        out.push((cursor, c_end));
        if c_end == u64::MAX {
            break;
        }
        cursor = c_end + 1;
    }
    out
}

pub fn parse_http_range(raw: &str, total: u64) -> Option<ByteRange> {
    if total == 0 {
        return None;
    }
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("bytes=")?;
    // Only single range
    let first = rest.split(',').next()?.trim();
    let (s_str, e_str) = first.split_once('-')?;

    if s_str.is_empty() {
        // Suffix range: bytes=-500
        let suffix: u64 = e_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some(ByteRange {
            start,
            end: total - 1,
        });
    }

    let start: u64 = s_str.parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if e_str.is_empty() {
        total - 1
    } else {
        e_str.parse::<u64>().ok()?.min(total - 1)
    };
    if start > end {
        return None;
    }
    Some(ByteRange { start, end })
}

pub fn parse_content_range_total(header: &str) -> Option<u64> {
    let (_, total_str) = header.trim().rsplit_once('/')?;
    if total_str == "*" {
        return None;
    }
    total_str.trim().parse::<u64>().ok()
}

// ─── Local Gateway Access Guard & Strict CORS ────────────────────────────────

fn is_allowed_cors_origin(origin: &str) -> bool {
    matches!(
        origin.trim(),
        "tauri://localhost"
            | "http://tauri.localhost"
            | "https://tauri.localhost"
            | "http://localhost:1420"
            | "http://127.0.0.1:1420"
    )
}

fn ct_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_auth_from_request(req: &Request) -> Option<String> {
    if let Some(hdr) = req
        .headers()
        .get("x-prismplay-proxy-auth")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(hdr.to_string());
    }
    let query = req.uri().query()?;
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(k, _)| k == "auth")
        .map(|(_, v)| v.into_owned())
}

fn apply_strict_cors_headers(headers: &mut HeaderMap, allowed_origin: Option<&str>) {
    if let Some(orig) = allowed_origin {
        if let Ok(hv) = HeaderValue::from_str(orig) {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, hv);
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, HEAD, OPTIONS"),
            );
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static(
                    "Content-Type, Range, Origin, Accept, X-PrismPlay-Proxy-Auth",
                ),
            );
            headers.insert(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                HeaderValue::from_static(
                    "Content-Length, Content-Range, Content-Type, Accept-Ranges",
                ),
            );
        }
    }
}

/// Protect the loopback proxy against cross-origin browser requests and unauthenticated local callers:
/// - Rejects any `Origin` outside the app's Tauri WebView / dev origins (no wildcard `*`).
/// - Requires the per-process random `auth` token (`?auth=` or `X-PrismPlay-Proxy-Auth`) on all routes
///   except `/health` and authorized CORS preflight (`OPTIONS`).
async fn guard_local_proxy(
    State(state): State<Arc<ProxyState>>,
    req: Request,
    next: Next,
) -> Response {
    let origin_hdr = req
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let allowed_origin = match origin_hdr.as_deref() {
        Some(orig) if is_allowed_cors_origin(orig) => Some(orig.to_string()),
        Some(_) => {
            return (StatusCode::FORBIDDEN, "禁止跨域访问本地代理").into_response();
        }
        None => None,
    };

    if req.method() == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_strict_cors_headers(resp.headers_mut(), allowed_origin.as_deref());
        return resp;
    }

    if req.uri().path() != "/health" {
        let provided = extract_auth_from_request(&req);
        if !provided
            .as_deref()
            .is_some_and(|p| ct_eq(p, &state.auth_token))
        {
            return (StatusCode::UNAUTHORIZED, "缺少或无效的本地代理认证凭据").into_response();
        }
    }

    let mut resp = next.run(req).await;
    apply_strict_cors_headers(resp.headers_mut(), allowed_origin.as_deref());
    resp
}

fn build_upstream_headers(
    custom: &MediaHttpHeaders,
    default_ua: &str,
    default_referer: Option<&str>,
    range: Option<&str>,
) -> reqwest::header::HeaderMap {
    let mut map = reqwest::header::HeaderMap::new();

    let ua = custom
        .user_agent
        .as_deref()
        .and_then(sanitize_header_value)
        .unwrap_or_else(|| default_ua.to_string());
    if let Ok(v) = reqwest::header::HeaderValue::from_str(&ua) {
        map.insert(reqwest::header::USER_AGENT, v);
    }

    let referer = custom
        .referer
        .as_deref()
        .and_then(sanitize_header_value)
        .or_else(|| default_referer.and_then(sanitize_header_value));
    if let Some(r) = referer {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&r) {
            map.insert(reqwest::header::REFERER, v);
        }
    }

    if let Some(orig) = custom.origin.as_deref().and_then(sanitize_header_value) {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&orig) {
            map.insert(reqwest::header::ORIGIN, v);
        }
    }

    if let Some(cookie) = custom.cookie.as_deref().and_then(sanitize_header_value) {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&cookie) {
            map.insert(reqwest::header::COOKIE, v);
        }
    }

    for (k, v) in &custom.extra {
        let lower = k.trim().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "" | "host" | "connection" | "content-length" | "transfer-encoding" | "range"
        ) {
            continue;
        }
        if let (Some(clean_val), Ok(name)) = (
            sanitize_header_value(v),
            reqwest::header::HeaderName::from_bytes(lower.as_bytes()),
        ) {
            if let Ok(val) = reqwest::header::HeaderValue::from_str(&clean_val) {
                map.insert(name, val);
            }
        }
    }

    if let Some(rng) = range.and_then(sanitize_header_value) {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(&rng) {
            map.insert(reqwest::header::RANGE, v);
        }
    }

    map
}

fn resolve_query_headers(
    state: &ProxyState,
    query: &GenericProxyQuery,
) -> (MediaHttpHeaders, bool, Option<Arc<dyn StreamUrlRenewer>>) {
    let mut base = MediaHttpHeaders::default();
    let mut allow_private = false;
    let mut renewer = None;

    if let Some(tok) = query.token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((h, ap, r)) = state.profiles.lock().get_snapshot(tok) {
            base = h;
            allow_private = ap;
            renewer = r;
        }
    }

    let mut overlay = MediaHttpHeaders {
        user_agent: query.ua.clone(),
        referer: query.referer.clone(),
        origin: query.origin.clone(),
        cookie: query.cookie.clone(),
        extra: HashMap::new(),
    };
    if let Some(raw_json) = query.headers.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(parsed) = serde_json::from_str::<HashMap<String, String>>(raw_json) {
            overlay.extra = parsed;
        }
    }

    (base.merged_with(&overlay), allow_private, renewer)
}

fn default_image_referer(url: &Url, source: Option<&str>) -> String {
    let src = source.unwrap_or("").trim().to_ascii_lowercase();
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();

    if src == "bangumi"
        || host == "lain.bgm.tv"
        || host == "r.bgm.tv"
        || host == "bgm.lat"
        || host.ends_with(".bgm.tv")
        || host.ends_with(".bangumi.tv")
        || host.ends_with(".bgm.lat")
    {
        return "https://bgm.tv/".to_string();
    }
    if src == "douban" || host.ends_with(".doubanio.com") || host.ends_with(".douban.com") {
        return "https://movie.douban.com/".to_string();
    }
    if src == "bilibili" || host.ends_with(".hdslb.com") || host.ends_with(".bilibili.com") {
        return "https://www.bilibili.com/".to_string();
    }
    if host.ends_with(".sinaimg.cn") {
        return "https://weibo.com/".to_string();
    }
    if let Some(h) = url.host_str() {
        match url.port() {
            Some(p) => format!("{}://{}:{}/", url.scheme(), h, p),
            None => format!("{}://{}/", url.scheme(), h),
        }
    } else {
        "https://movie.douban.com/".to_string()
    }
}

/// Send an HTTP request following up to `MAX_REDIRECT_HOPS` redirects, re-running SSRF
/// validation on every single hop so an open redirect can never pivot into loopback/LAN.
async fn send_with_safe_redirects(
    state: &ProxyState,
    method: Method,
    initial_url: &str,
    headers: &reqwest::header::HeaderMap,
    allow_private: bool,
    timeout: Duration,
) -> Result<(reqwest::Response, Url), (StatusCode, String)> {
    let mut current_url = parse_proxy_url(initial_url, allow_private)
        .map_err(|e| (StatusCode::FORBIDDEN, e.to_string()))?;
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    for _hop in 0..=MAX_REDIRECT_HOPS {
        let resp = state
            .http_no_redirect
            .request(req_method.clone(), current_url.clone())
            .headers(headers.clone())
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| (StatusCode::BAD_GATEWAY, format!("上游请求失败: {e}")))?;

        let status = resp.status();
        if matches!(
            status,
            StatusCode::MOVED_PERMANENTLY
                | StatusCode::FOUND
                | StatusCode::SEE_OTHER
                | StatusCode::TEMPORARY_REDIRECT
                | StatusCode::PERMANENT_REDIRECT
        ) {
            let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) else {
                return Ok((resp, current_url));
            };
            let next = current_url
                .join(loc.trim())
                .map_err(|e| (StatusCode::BAD_GATEWAY, format!("无效重定向地址: {e}")))?;
            current_url = parse_proxy_url(next.as_str(), allow_private)
                .map_err(|e| (StatusCode::FORBIDDEN, e.to_string()))?;
            continue;
        }

        return Ok((resp, current_url));
    }

    Err((StatusCode::BAD_GATEWAY, "上游重定向次数过多".to_string()))
}

fn build_cached_image_response(method: &Method, bytes: Bytes, ct: &str) -> Response {
    let mut resp_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(ct) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&bytes.len().to_string()) {
        resp_headers.insert(header::CONTENT_LENGTH, v);
    }
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=604800, immutable"),
    );
    let body = if *method == Method::HEAD {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    (StatusCode::OK, resp_headers, body).into_response()
}

async fn send_image_with_safe_redirects(
    state: &ProxyState,
    method: Method,
    initial_url: &str,
    headers: &reqwest::header::HeaderMap,
    allow_private: bool,
    timeout: Duration,
) -> Result<(reqwest::Response, Url), (StatusCode, String)> {
    let start_url = {
        let mut rc = state.redirect_cache.lock();
        if let Some((target, exp)) = rc.get(initial_url) {
            if *exp > Instant::now() {
                target.clone()
            } else {
                rc.pop(initial_url);
                initial_url.to_string()
            }
        } else {
            initial_url.to_string()
        }
    };
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    let mut attempt_url = start_url;
    for attempt in 0..2 {
        let mut current_url = parse_proxy_url(&attempt_url, allow_private)
            .map_err(|e| (StatusCode::FORBIDDEN, e.to_string()))?;
        let mut hops_err: Option<(StatusCode, String)> = None;
        let mut result_ok: Option<(reqwest::Response, Url)> = None;

        for _hop in 0..=MAX_REDIRECT_HOPS {
            let send_res = state
                .http_image
                .request(req_method.clone(), current_url.clone())
                .headers(headers.clone())
                .timeout(timeout)
                .send()
                .await;
            let resp = match send_res {
                Ok(r) => r,
                Err(e) => {
                    hops_err = Some((StatusCode::BAD_GATEWAY, format!("上游请求失败: {e}")));
                    break;
                }
            };
            let status = resp.status();
            if matches!(
                status,
                StatusCode::MOVED_PERMANENTLY
                    | StatusCode::FOUND
                    | StatusCode::SEE_OTHER
                    | StatusCode::TEMPORARY_REDIRECT
                    | StatusCode::PERMANENT_REDIRECT
            ) {
                let Some(loc) = resp
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                else {
                    result_ok = Some((resp, current_url));
                    break;
                };
                let next = current_url
                    .join(loc.trim())
                    .map_err(|e| (StatusCode::BAD_GATEWAY, format!("无效重定向地址: {e}")))?;
                current_url = parse_proxy_url(next.as_str(), allow_private)
                    .map_err(|e| (StatusCode::FORBIDDEN, e.to_string()))?;
                continue;
            }
            if (status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS) && attempt == 0 {
                hops_err = Some((
                    StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
                    format!("图片上游返回 HTTP {status}"),
                ));
                break;
            }
            result_ok = Some((resp, current_url));
            break;
        }

        if let Some((resp, final_url)) = result_ok {
            if resp.status().is_success() && final_url.as_str() != initial_url {
                state.redirect_cache.lock().put(
                    initial_url.to_string(),
                    (final_url.to_string(), Instant::now() + REDIRECT_CACHE_TTL),
                );
            } else if !resp.status().is_success() && attempt_url != initial_url && attempt == 0 {
                state.redirect_cache.lock().pop(initial_url);
                attempt_url = initial_url.to_string();
                continue;
            }
            return Ok((resp, final_url));
        }

        if attempt == 0 {
            if attempt_url != initial_url {
                state.redirect_cache.lock().pop(initial_url);
                attempt_url = initial_url.to_string();
            }
            tokio::time::sleep(Duration::from_millis(140)).await;
            continue;
        }
        return Err(hops_err.unwrap_or_else(|| {
            (StatusCode::BAD_GATEWAY, "上游重定向次数过多".to_string())
        }));
    }

    Err((StatusCode::BAD_GATEWAY, "上游请求失败".to_string()))
}

fn copy_header_if_present(
    src: &reqwest::header::HeaderMap,
    dst: &mut HeaderMap,
    name: HeaderName,
) {
    if let Some(val) = src.get(name.as_str()) {
        if let Ok(hv) = HeaderValue::from_bytes(val.as_bytes()) {
            dst.insert(name, hv);
        }
    }
}

fn stream_reqwest_body(
    resp: reqwest::Response,
    metrics: Arc<Metrics>,
    track_stream: bool,
) -> Body {
    let guard = if track_stream {
        metrics.active_streams.fetch_add(1, Ordering::Relaxed);
        Some(Arc::new(StreamGuard {
            cancel: CancellationToken::new(),
            metrics: metrics.clone(),
        }))
    } else {
        None
    };

    let byte_stream = resp.bytes_stream();
    let out = stream::unfold((byte_stream, metrics, guard), |(mut s, m, g)| async move {
        match s.next().await {
            Some(Ok(chunk)) => {
                m.total_bytes.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                Some((Ok::<Bytes, std::io::Error>(chunk), (s, m, g)))
            }
            Some(Err(e)) => Some((Err(std::io::Error::other(e.to_string())), (s, m, g))),
            None => None,
        }
    });
    Body::from_stream(out)
}

// ── 1. General Image Proxy: GET|HEAD /proxy/image ────────────────────────────

async fn handle_proxy_image(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<ImageProxyQuery>,
) -> Response {
    match handle_proxy_image_inner(state, method, query).await {
        Ok(resp) => resp,
        Err((code, msg)) => {
            debug!("[proxy/image] error ({code}): {msg}");
            (code, msg).into_response()
        }
    }
}

async fn handle_proxy_image_inner(
    state: Arc<ProxyState>,
    method: Method,
    query: ImageProxyQuery,
) -> Result<Response, (StatusCode, String)> {
    let raw_url = query
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "缺少 url 参数".to_string()))?;

    let mut headers_cfg = MediaHttpHeaders::default();
    let mut allow_private = false;
    if let Some(tok) = query.token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((h, ap, _)) = state.profiles.lock().get_snapshot(tok) {
            headers_cfg = h;
            allow_private = ap;
        }
    }
    if let Some(ref ua) = query.ua {
        headers_cfg.user_agent = Some(ua.clone());
    }
    if let Some(ref referer) = query.referer {
        headers_cfg.referer = Some(referer.clone());
    }

    let parsed = parse_proxy_url(raw_url, allow_private)
        .map_err(|e| (StatusCode::FORBIDDEN, e.to_string()))?;

    let default_ref = default_image_referer(&parsed, query.source.as_deref());
    let effective_ref = headers_cfg
        .referer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_ref);
    let cache_key = format!("{}|{}", raw_url, effective_ref);

    // 1. Hot RAM LRU hit
    if let Some((cached, ct)) = state.image_cache.lock().get(&cache_key) {
        state.metrics.cache_hits.fetch_add(1, Ordering::Relaxed);
        return Ok(build_cached_image_response(&method, cached, &ct));
    }

    // 2. Persistent disk image cache hit (survives app restarts & WebKit clears)
    if let Some(ref dir) = state.image_cache_dir {
        if let Some((disk_bytes, ct)) = read_disk_image_cache(dir, &cache_key).await {
            state.metrics.cache_hits.fetch_add(1, Ordering::Relaxed);
            state
                .image_cache
                .lock()
                .put(cache_key, disk_bytes.clone(), ct.clone());
            return Ok(build_cached_image_response(&method, disk_bytes, &ct));
        }
    }

    // 3. In-flight singleflight deduplication for concurrent GET requests of the same URL
    let mut inflight_guard: Option<InflightImageGuard> = None;
    if method == Method::GET {
        let existing_rx = {
            let mut map = state.image_inflight.lock();
            if let Some(rx) = map.get(&cache_key) {
                Some(rx.clone())
            } else {
                let (tx, rx) = watch::channel(None);
                map.insert(cache_key.clone(), rx);
                inflight_guard = Some(InflightImageGuard {
                    state: state.clone(),
                    key: cache_key.clone(),
                    tx: Some(tx),
                });
                None
            }
        };
        if let Some(mut rx) = existing_rx {
            let outcome = rx.wait_for(|v| v.is_some()).await.ok().and_then(|v| v.clone());
            match outcome {
                Some(InflightImageOutcome::Cached(bytes, ct)) => {
                    state.metrics.cache_hits.fetch_add(1, Ordering::Relaxed);
                    return Ok(build_cached_image_response(&method, bytes, &ct));
                }
                Some(InflightImageOutcome::Failed(code, msg)) => {
                    return Err((
                        StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY),
                        msg,
                    ));
                }
                Some(InflightImageOutcome::StreamDirectly) | None => {
                    // Fall through to stream uncacheable huge image directly
                }
            }
        }
    }

    state.metrics.cache_misses.fetch_add(1, Ordering::Relaxed);

    let mut up_headers = build_upstream_headers(
        &headers_cfg,
        DEFAULT_BROWSER_UA,
        Some(&default_ref),
        None,
    );
    up_headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static(
            "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        ),
    );

    let (resp, _final_url) = match send_image_with_safe_redirects(
        &state,
        method.clone(),
        raw_url,
        &up_headers,
        allow_private,
        Duration::from_secs(12),
    )
    .await
    {
        Ok(v) => v,
        Err((st, msg)) => {
            if let Some(g) = inflight_guard {
                g.finish(InflightImageOutcome::Failed(st.as_u16(), msg.clone()));
            }
            return Err((st, msg));
        }
    };

    if !resp.status().is_success() {
        let st = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let msg = format!("图片上游返回 HTTP {}", resp.status());
        if let Some(g) = inflight_guard {
            g.finish(InflightImageOutcome::Failed(st.as_u16(), msg.clone()));
        }
        return Err((st, msg));
    }

    if let Some(cl) = resp.content_length() {
        if cl > MAX_IMAGE_RESPONSE_BYTES {
            let msg = "图片体积超出代理限制".to_string();
            if let Some(g) = inflight_guard {
                g.finish(InflightImageOutcome::Failed(
                    StatusCode::PAYLOAD_TOO_LARGE.as_u16(),
                    msg.clone(),
                ));
            }
            return Err((StatusCode::PAYLOAD_TOO_LARGE, msg));
        }
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string)
        .unwrap_or_else(|| "image/jpeg".to_string());

    let mut resp_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&content_type) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=604800, immutable"),
    );

    if method == Method::HEAD {
        copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_LENGTH);
        return Ok((StatusCode::OK, resp_headers, Body::empty()).into_response());
    }

    let max_buffer = MAX_SINGLE_DISK_IMAGE_CACHE_BYTES;
    if resp.content_length().is_some_and(|n| n <= max_buffer as u64)
        || resp.content_length().is_none()
    {
        let initial_cap = resp
            .content_length()
            .map(|n| (n as usize).min(max_buffer))
            .unwrap_or(32 * 1024);
        let mut buf = Vec::with_capacity(initial_cap);
        let mut stream = resp.bytes_stream();
        let mut exceeded_disk = false;
        while let Some(chunk_res) = stream.next().await {
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(e) => {
                    let msg = format!("读取图片流失败: {e}");
                    if let Some(g) = inflight_guard {
                        g.finish(InflightImageOutcome::Failed(
                            StatusCode::BAD_GATEWAY.as_u16(),
                            msg.clone(),
                        ));
                    }
                    return Err((StatusCode::BAD_GATEWAY, msg));
                }
            };
            if (buf.len() + chunk.len()) as u64 > MAX_IMAGE_RESPONSE_BYTES {
                let msg = "图片体积超出代理限制".to_string();
                if let Some(g) = inflight_guard {
                    g.finish(InflightImageOutcome::Failed(
                        StatusCode::PAYLOAD_TOO_LARGE.as_u16(),
                        msg.clone(),
                    ));
                }
                return Err((StatusCode::PAYLOAD_TOO_LARGE, msg));
            }
            buf.extend_from_slice(&chunk);
            if buf.len() > max_buffer {
                exceeded_disk = true;
            }
        }
        let bytes = Bytes::from(buf);
        state
            .metrics
            .total_bytes
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
        if bytes.len() <= MAX_SINGLE_IMAGE_CACHE_BYTES {
            state
                .image_cache
                .lock()
                .put(cache_key.clone(), bytes.clone(), content_type.clone());
        }
        if !exceeded_disk {
            spawn_write_disk_image_cache(&state, cache_key, bytes.clone(), content_type.clone());
        }
        if let Some(g) = inflight_guard {
            g.finish(InflightImageOutcome::Cached(bytes.clone(), content_type));
        }
        if let Ok(v) = HeaderValue::from_str(&bytes.len().to_string()) {
            resp_headers.insert(header::CONTENT_LENGTH, v);
        }
        return Ok((StatusCode::OK, resp_headers, Body::from(bytes)).into_response());
    }

    if let Some(g) = inflight_guard {
        g.finish(InflightImageOutcome::StreamDirectly);
    }
    copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_LENGTH);
    let body = stream_reqwest_body(resp, state.metrics.clone(), false);
    Ok((StatusCode::OK, resp_headers, body).into_response())
}

// ── 2. General Direct Stream Range Proxy: GET|HEAD /proxy/stream ─────────────

async fn handle_generic_stream(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<GenericProxyQuery>,
    req_headers: HeaderMap,
) -> Response {
    match handle_generic_stream_inner(state, method, query, req_headers).await {
        Ok(resp) => resp,
        Err((code, msg)) => {
            warn!("[proxy/stream] error ({code}): {msg}");
            (code, msg).into_response()
        }
    }
}

async fn handle_generic_stream_inner(
    state: Arc<ProxyState>,
    method: Method,
    query: GenericProxyQuery,
    req_headers: HeaderMap,
) -> Result<Response, (StatusCode, String)> {
    let raw_url = query
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "缺少 url 参数".to_string()))?;

    let (headers_cfg, allow_private, renewer) = resolve_query_headers(&state, &query);
    let range_hdr = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);

    // Check redirect cache to avoid paying extra 302 hops on every Range seek
    let cached_target = {
        let mut guard = state.redirect_cache.lock();
        if let Some((dest, exp)) = guard.get(raw_url).cloned() {
            if exp > Instant::now() {
                Some(dest)
            } else {
                guard.pop(raw_url);
                None
            }
        } else {
            None
        }
    };

    let mut active_url = cached_target.clone().unwrap_or_else(|| raw_url.to_string());
    let up_headers = build_upstream_headers(
        &headers_cfg,
        DEFAULT_BROWSER_UA,
        None,
        range_hdr.as_deref(),
    );

    let (mut resp, mut final_url) = send_with_safe_redirects(
        &state,
        method.clone(),
        &active_url,
        &up_headers,
        allow_private,
        Duration::from_secs(45),
    )
    .await?;

    // If cached redirect returned 401/403/404/410, retry original URL first
    if cached_target.is_some()
        && matches!(
            resp.status(),
            StatusCode::UNAUTHORIZED
                | StatusCode::FORBIDDEN
                | StatusCode::NOT_FOUND
                | StatusCode::GONE
        )
    {
        state.redirect_cache.lock().pop(raw_url);
        active_url = raw_url.to_string();
        let retry = send_with_safe_redirects(
            &state,
            method.clone(),
            &active_url,
            &up_headers,
            allow_private,
            Duration::from_secs(45),
        )
        .await?;
        resp = retry.0;
        final_url = retry.1;
    }

    // Dynamic URL renewal callback on expired upstream links (401/403/410)
    if matches!(
        resp.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::GONE
    ) {
        if let Some(ref renew) = renewer {
            match renew.renew(&active_url).await {
                Ok(Some(renewed_url)) if !renewed_url.trim().is_empty() && renewed_url != active_url => {
                    state.metrics.url_refreshes.fetch_add(1, Ordering::Relaxed);
                    state.redirect_cache.lock().pop(raw_url);
                    let retry = send_with_safe_redirects(
                        &state,
                        method.clone(),
                        &renewed_url,
                        &up_headers,
                        allow_private,
                        Duration::from_secs(45),
                    )
                    .await?;
                    resp = retry.0;
                    final_url = retry.1;
                }
                Ok(_) => {}
                Err(e) => warn!("[proxy/stream] dynamic URL renew failed: {e}"),
            }
        }
    }

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if status.is_success() && final_url.as_str() != raw_url {
        state.redirect_cache.lock().put(
            raw_url.to_string(),
            (final_url.to_string(), Instant::now() + REDIRECT_CACHE_TTL),
        );
    }

    if !status.is_success() && status != StatusCode::RANGE_NOT_SATISFIABLE {
        return Err((status, format!("上游直链返回 HTTP {status}")));
    }

    let mut resp_headers = HeaderMap::new();
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            query
                .filename
                .as_deref()
                .map(guess_mime_from_filename)
                .unwrap_or_else(|| guess_mime_from_filename(final_url.path()))
                .to_string()
        });
    if let Ok(v) = HeaderValue::from_str(&ct) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_LENGTH);
    copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_RANGE);
    copy_header_if_present(resp.headers(), &mut resp_headers, header::ETAG);
    copy_header_if_present(resp.headers(), &mut resp_headers, header::LAST_MODIFIED);
    if let Some(ar) = resp.headers().get(reqwest::header::ACCEPT_RANGES) {
        if let Ok(v) = HeaderValue::from_bytes(ar.as_bytes()) {
            resp_headers.insert(header::ACCEPT_RANGES, v);
        }
    } else {
        resp_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );

    if method == Method::HEAD || status == StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok((status, resp_headers, Body::empty()).into_response());
    }

    let body = stream_reqwest_body(resp, state.metrics.clone(), true);
    Ok((status, resp_headers, body).into_response())
}

// ── 3. HLS / M3U8 Proxy: /proxy/{vod|live}/{m3u8|key|segment} ────────────────

async fn handle_vod_m3u8(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<GenericProxyQuery>,
) -> Response {
    handle_hls_m3u8(state, method, query, false).await
}

async fn handle_live_m3u8(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<GenericProxyQuery>,
) -> Response {
    handle_hls_m3u8(state, method, query, true).await
}

async fn handle_vod_key(
    State(state): State<Arc<ProxyState>>,
    Query(query): Query<GenericProxyQuery>,
) -> Response {
    handle_hls_key(state, query, false).await
}

async fn handle_live_key(
    State(state): State<Arc<ProxyState>>,
    Query(query): Query<GenericProxyQuery>,
) -> Response {
    handle_hls_key(state, query, true).await
}

async fn handle_vod_segment(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<GenericProxyQuery>,
    req_headers: HeaderMap,
) -> Response {
    handle_hls_segment(state, method, query, req_headers, false).await
}

async fn handle_live_segment(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<GenericProxyQuery>,
    req_headers: HeaderMap,
) -> Response {
    handle_hls_segment(state, method, query, req_headers, true).await
}

async fn handle_hls_m3u8(
    state: Arc<ProxyState>,
    method: Method,
    query: GenericProxyQuery,
    is_live: bool,
) -> Response {
    match handle_hls_m3u8_inner(state, method, query, is_live).await {
        Ok(resp) => resp,
        Err((code, msg)) => {
            warn!(
                "[proxy/{}/m3u8] error ({code}): {msg}",
                if is_live { "live" } else { "vod" }
            );
            (code, msg).into_response()
        }
    }
}

async fn handle_hls_m3u8_inner(
    state: Arc<ProxyState>,
    method: Method,
    query: GenericProxyQuery,
    is_live: bool,
) -> Result<Response, (StatusCode, String)> {
    let raw_url = query
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "缺少 url 参数".to_string()))?;

    let (headers_cfg, allow_private, _) = resolve_query_headers(&state, &query);
    let default_ua = if is_live {
        DEFAULT_LIVE_UA
    } else {
        DEFAULT_BROWSER_UA
    };
    let default_ref = if is_live { None } else { Some(raw_url) };
    let up_headers = build_upstream_headers(&headers_cfg, default_ua, default_ref, None);

    let (resp, final_url) = send_with_safe_redirects(
        &state,
        method.clone(),
        raw_url,
        &up_headers,
        allow_private,
        Duration::from_secs(20),
    )
    .await?;

    if !resp.status().is_success() {
        return Err((
            StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            format!("上游 M3U8 返回 HTTP {}", resp.status()),
        ));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let ct_lower = content_type.to_ascii_lowercase();
    let looks_like_m3u8 = ct_lower.contains("mpegurl")
        || ct_lower.contains("vnd.apple")
        || ct_lower.contains("text/plain")
        || ct_lower.contains("octet-stream")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u")
        || raw_url.to_ascii_lowercase().contains(".m3u8");

    if method == Method::HEAD {
        let mut resp_headers = HeaderMap::new();
        let out_ct = if looks_like_m3u8 {
            "application/vnd.apple.mpegurl; charset=utf-8"
        } else if !content_type.is_empty() {
            content_type.as_str()
        } else {
            "application/octet-stream"
        };
        if let Ok(v) = HeaderValue::from_str(out_ct) {
            resp_headers.insert(header::CONTENT_TYPE, v);
        }
        resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        return Ok((StatusCode::OK, resp_headers, Body::empty()).into_response());
    }

    if !looks_like_m3u8 {
        let mut resp_headers = HeaderMap::new();
        if let Ok(v) = HeaderValue::from_str(if content_type.is_empty() {
            "application/octet-stream"
        } else {
            &content_type
        }) {
            resp_headers.insert(header::CONTENT_TYPE, v);
        }
        resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        let body = stream_reqwest_body(resp, state.metrics.clone(), true);
        return Ok((StatusCode::OK, resp_headers, body).into_response());
    }

    let raw_bytes = resp
        .bytes()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("读取 M3U8 失败: {e}")))?;
    if raw_bytes.len() > MAX_M3U8_BYTES {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, "M3U8 清单超出大小限制".to_string()));
    }

    let text = String::from_utf8_lossy(&raw_bytes);
    // If content-type was octet-stream and payload doesn't start with #EXTM3U, pass through raw bytes
    if !text.trim_start_matches('\u{feff}').trim_start().starts_with("#EXTM3U") {
        let mut resp_headers = HeaderMap::new();
        if let Ok(v) = HeaderValue::from_str(if content_type.is_empty() {
            "application/octet-stream"
        } else {
            &content_type
        }) {
            resp_headers.insert(header::CONTENT_TYPE, v);
        }
        resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        return Ok((StatusCode::OK, resp_headers, Body::from(raw_bytes)).into_response());
    }

    let kind = if is_live { "live" } else { "vod" };
    let proxy_base = format!("http://127.0.0.1:{}/proxy/{kind}", state.port);
    let passthrough = encode_hls_passthrough_params(&query, &state.auth_token);
    let filtered_text = if !is_live && query.noad.as_deref() != Some("1") {
        let src_key = query.source.as_deref().unwrap_or("");
        state
            .ad_filter
            .filter_vod_m3u8(src_key, &text, Some(&final_url))
            .await
    } else {
        text.into_owned()
    };
    let rewritten = rewrite_m3u8_content(&filtered_text, &final_url, &proxy_base, &passthrough);

    let mut resp_headers = HeaderMap::new();
    resp_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.apple.mpegurl; charset=utf-8"),
    );
    resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if let Ok(v) = HeaderValue::from_str(&rewritten.len().to_string()) {
        resp_headers.insert(header::CONTENT_LENGTH, v);
    }
    Ok((StatusCode::OK, resp_headers, Body::from(rewritten)).into_response())
}

async fn handle_hls_key(
    state: Arc<ProxyState>,
    query: GenericProxyQuery,
    is_live: bool,
) -> Response {
    match handle_hls_key_inner(state, query, is_live).await {
        Ok(resp) => resp,
        Err((code, msg)) => {
            warn!(
                "[proxy/{}/key] error ({code}): {msg}",
                if is_live { "live" } else { "vod" }
            );
            (code, msg).into_response()
        }
    }
}

async fn handle_hls_key_inner(
    state: Arc<ProxyState>,
    query: GenericProxyQuery,
    is_live: bool,
) -> Result<Response, (StatusCode, String)> {
    let raw_url = query
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "缺少 url 参数".to_string()))?;

    let (headers_cfg, allow_private, _) = resolve_query_headers(&state, &query);
    let default_ua = if is_live {
        DEFAULT_LIVE_UA
    } else {
        DEFAULT_BROWSER_UA
    };
    let default_ref = if is_live { None } else { Some(raw_url) };
    let up_headers = build_upstream_headers(&headers_cfg, default_ua, default_ref, None);

    let (resp, _) = send_with_safe_redirects(
        &state,
        Method::GET,
        raw_url,
        &up_headers,
        allow_private,
        Duration::from_secs(15),
    )
    .await?;

    if !resp.status().is_success() {
        return Err((
            StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            format!("上游 AES Key 返回 HTTP {}", resp.status()),
        ));
    }

    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let key_bytes = resp
        .bytes()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("读取 AES Key 失败: {e}")))?;

    let mut resp_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&ct) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    if let Ok(v) = HeaderValue::from_str(&key_bytes.len().to_string()) {
        resp_headers.insert(header::CONTENT_LENGTH, v);
    }
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if is_live {
            "no-store"
        } else {
            "private, max-age=300"
        }),
    );
    Ok((StatusCode::OK, resp_headers, Body::from(key_bytes)).into_response())
}

async fn handle_hls_segment(
    state: Arc<ProxyState>,
    method: Method,
    query: GenericProxyQuery,
    req_headers: HeaderMap,
    is_live: bool,
) -> Response {
    match handle_hls_segment_inner(state, method, query, req_headers, is_live).await {
        Ok(resp) => resp,
        Err((code, msg)) => {
            debug!(
                "[proxy/{}/segment] error ({code}): {msg}",
                if is_live { "live" } else { "vod" }
            );
            (code, msg).into_response()
        }
    }
}

async fn handle_hls_segment_inner(
    state: Arc<ProxyState>,
    method: Method,
    query: GenericProxyQuery,
    req_headers: HeaderMap,
    is_live: bool,
) -> Result<Response, (StatusCode, String)> {
    let raw_url = query
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, "缺少 url 参数".to_string()))?;

    let (headers_cfg, allow_private, _) = resolve_query_headers(&state, &query);
    let default_ua = if is_live {
        DEFAULT_LIVE_UA
    } else {
        DEFAULT_BROWSER_UA
    };
    let default_ref = if is_live { None } else { Some(raw_url) };
    let range_hdr = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let up_headers = build_upstream_headers(&headers_cfg, default_ua, default_ref, range_hdr);

    let (resp, _) = send_with_safe_redirects(
        &state,
        method.clone(),
        raw_url,
        &up_headers,
        allow_private,
        Duration::from_secs(30),
    )
    .await?;

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() && status != StatusCode::RANGE_NOT_SATISFIABLE {
        return Err((status, format!("上游分片返回 HTTP {status}")));
    }

    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("video/mp2t")
        .to_string();

    let mut resp_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&ct) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_LENGTH);
    copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_RANGE);
    resp_headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if is_live {
            "no-store"
        } else {
            "private, max-age=300"
        }),
    );

    if method == Method::HEAD || status == StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok((status, resp_headers, Body::empty()).into_response());
    }

    let body = stream_reqwest_body(resp, state.metrics.clone(), true);
    Ok((status, resp_headers, body).into_response())
}

fn encode_hls_passthrough_params(query: &GenericProxyQuery, auth_token: &str) -> String {
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in [
        ("auth", Some(auth_token)),
        ("source", query.source.as_deref()),
        ("token", query.token.as_deref()),
        ("ua", query.ua.as_deref()),
        ("referer", query.referer.as_deref()),
        ("origin", query.origin.as_deref()),
        ("cookie", query.cookie.as_deref()),
        ("headers", query.headers.as_deref()),
        ("noad", query.noad.as_deref()),
    ] {
        if let Some(val) = v.map(str::trim).filter(|s| !s.is_empty()) {
            ser.append_pair(k, val);
        }
    }
    ser.finish()
}

fn build_rewritten_proxy_url(
    proxy_base: &str,
    endpoint: &str,
    resolved: &str,
    passthrough_qs: &str,
) -> String {
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    ser.append_pair("url", resolved);
    let url_part = ser.finish();
    if passthrough_qs.is_empty() {
        format!("{proxy_base}/{endpoint}?{url_part}")
    } else {
        format!("{proxy_base}/{endpoint}?{url_part}&{passthrough_qs}")
    }
}

fn rewrite_uri_attribute(
    line: &str,
    base_url: &Url,
    proxy_base: &str,
    endpoint: &str,
    passthrough_qs: &str,
) -> String {
    let Some(marker_pos) = line.find("URI=\"") else {
        return line.to_string();
    };
    let uri_start = marker_pos + 5;
    let Some(rel_end) = line[uri_start..].find('"') else {
        return line.to_string();
    };
    let raw_uri = &line[uri_start..uri_start + rel_end];
    if raw_uri.is_empty() || raw_uri.starts_with("data:") || raw_uri.starts_with("skd://") {
        return line.to_string();
    }
    let resolved = match base_url.join(raw_uri) {
        Ok(u) => u.to_string(),
        Err(_) => return line.to_string(),
    };
    let proxied = build_rewritten_proxy_url(proxy_base, endpoint, &resolved, passthrough_qs);
    format!(
        "{}URI=\"{}\"{}",
        &line[..marker_pos],
        proxied,
        &line[uri_start + rel_end + 1..]
    )
}

/// Rewrite all playlist/key/init-map/segment URIs inside an HLS M3U8 document
/// to pass through the local Axum proxy gateway while preserving custom header params.
pub fn rewrite_m3u8_content(
    content: &str,
    base_url: &Url,
    proxy_base: &str,
    passthrough_qs: &str,
) -> String {
    let clean = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut out = Vec::new();
    let mut expect_variant_uri = false;

    for raw_line in clean.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            out.push(String::new());
            continue;
        }

        if line.starts_with('#') {
            if line.starts_with("#EXT-X-STREAM-INF:") {
                expect_variant_uri = true;
                out.push(line.to_string());
            } else if line.starts_with("#EXT-X-KEY:") || line.starts_with("#EXT-X-SESSION-KEY:") {
                out.push(rewrite_uri_attribute(
                    line,
                    base_url,
                    proxy_base,
                    "key",
                    passthrough_qs,
                ));
            } else if line.starts_with("#EXT-X-MAP:")
                || line.starts_with("#EXT-X-PART:")
                || line.starts_with("#EXT-X-PRELOAD-HINT:")
            {
                out.push(rewrite_uri_attribute(
                    line,
                    base_url,
                    proxy_base,
                    "segment",
                    passthrough_qs,
                ));
            } else if line.starts_with("#EXT-X-MEDIA:")
                || line.starts_with("#EXT-X-I-FRAME-STREAM-INF:")
            {
                out.push(rewrite_uri_attribute(
                    line,
                    base_url,
                    proxy_base,
                    "m3u8",
                    passthrough_qs,
                ));
            } else {
                out.push(line.to_string());
            }
            continue;
        }

        let resolved = match base_url.join(line) {
            Ok(u) => u,
            Err(_) => {
                expect_variant_uri = false;
                out.push(line.to_string());
                continue;
            }
        };
        let path_lower = resolved.path().to_ascii_lowercase();
        let endpoint = if expect_variant_uri
            || path_lower.ends_with(".m3u8")
            || path_lower.ends_with(".m3u")
        {
            "m3u8"
        } else {
            "segment"
        };
        expect_variant_uri = false;
        out.push(build_rewritten_proxy_url(
            proxy_base,
            endpoint,
            resolved.as_str(),
            passthrough_qs,
        ));
    }

    out.join("\n")
}

// ── 4. TVBox Bridge Relay: /proxy/tvbox/{image|stream|live} (T1.8) ──────────

fn load_active_tvbox_endpoint(
    state: &ProxyState,
) -> Result<crate::tvbox::TvBoxEndpoint, (StatusCode, String)> {
    let settings = state
        .db
        .load_settings()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    resolve_tvbox_endpoint(&settings.sources.tvbox_bridge, false)
        .ok_or_else(|| (StatusCode::SERVICE_UNAVAILABLE, "TVBox 桥接未启用".to_string()))
}

async fn handle_tvbox_image_relay(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<TvBoxImageRelayQuery>,
) -> Response {
    let u = match query.u.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => v,
        None => return (StatusCode::BAD_REQUEST, "缺少 u 参数").into_response(),
    };
    let ep = match load_active_tvbox_endpoint(&state) {
        Ok(e) => e,
        Err((code, msg)) => return (code, msg).into_response(),
    };
    let cache_key = format!("tvbox-img|{}|{}|{}", ep.base_url, u, query.r.as_deref().unwrap_or(""));
    if let Some((cached, ct)) = state.image_cache.lock().get(&cache_key) {
        let mut resp_headers = HeaderMap::new();
        if let Ok(v) = HeaderValue::from_str(&ct) {
            resp_headers.insert(header::CONTENT_TYPE, v);
        }
        if let Ok(v) = HeaderValue::from_str(&cached.len().to_string()) {
            resp_headers.insert(header::CONTENT_LENGTH, v);
        }
        resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
        let body = if method == Method::HEAD { Body::empty() } else { Body::from(cached) };
        return (StatusCode::OK, resp_headers, body).into_response();
    }

    let qs = {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        ser.append_pair("u", u);
        if let Some(r) = query.r.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            ser.append_pair("r", r);
        }
        if !ep.token.is_empty() {
            ser.append_pair("token", &ep.token);
        }
        ser.finish()
    };
    let target = format!("{}/api/img?{qs}", ep.base_url);
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut rb = state.http.request(req_method, &target).timeout(Duration::from_secs(15));
    if !ep.token.is_empty() {
        rb = rb.header(reqwest::header::AUTHORIZATION, format!("Bearer {}", ep.token));
    }
    let resp = match rb.send().await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("TVBox 图片中转失败: {e}")).into_response(),
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() {
        return (status, format!("TVBox 图片返回 HTTP {status}")).into_response();
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    let mut resp_headers = HeaderMap::new();
    if let Ok(v) = HeaderValue::from_str(&ct) {
        resp_headers.insert(header::CONTENT_TYPE, v);
    }
    resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
    if method == Method::HEAD {
        copy_header_if_present(resp.headers(), &mut resp_headers, header::CONTENT_LENGTH);
        return (StatusCode::OK, resp_headers, Body::empty()).into_response();
    }
    match resp.bytes().await {
        Ok(bytes) => {
            if bytes.len() <= MAX_SINGLE_IMAGE_CACHE_BYTES {
                state.image_cache.lock().put(cache_key, bytes.clone(), ct);
            }
            if let Ok(v) = HeaderValue::from_str(&bytes.len().to_string()) {
                resp_headers.insert(header::CONTENT_LENGTH, v);
            }
            (StatusCode::OK, resp_headers, Body::from(bytes)).into_response()
        }
        Err(e) => (StatusCode::BAD_GATEWAY, format!("读取 TVBox 图片失败: {e}")).into_response(),
    }
}

async fn handle_tvbox_stream_relay(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<TvBoxStreamRelayQuery>,
    req_headers: HeaderMap,
) -> Response {
    let u = match query.u.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => v,
        None => return (StatusCode::BAD_REQUEST, "缺少 u 参数").into_response(),
    };
    let ep = match load_active_tvbox_endpoint(&state) {
        Ok(e) => e,
        Err((code, msg)) => return (code, msg).into_response(),
    };
    let qs = {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        ser.append_pair("u", u);
        if let Some(h) = query.h.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            ser.append_pair("h", h);
        }
        if !ep.token.is_empty() {
            ser.append_pair("token", &ep.token);
        }
        ser.finish()
    };
    let target = format!("{}/api/stream?{qs}", ep.base_url);
    relay_tvbox_media(&state, method, &target, &ep.token, &req_headers, Duration::from_secs(45)).await
}

async fn handle_tvbox_live_relay(
    State(state): State<Arc<ProxyState>>,
    method: Method,
    Query(query): Query<TvBoxLiveRelayQuery>,
    req_headers: HeaderMap,
) -> Response {
    let raw_url = match query.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => v,
        None => return (StatusCode::BAD_REQUEST, "缺少 url 参数").into_response(),
    };
    let ep = match load_active_tvbox_endpoint(&state) {
        Ok(e) => e,
        Err((code, msg)) => return (code, msg).into_response(),
    };
    let qs = {
        let mut ser = url::form_urlencoded::Serializer::new(String::new());
        if let Some(idx) = query.index.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            ser.append_pair("index", idx);
        }
        ser.append_pair("url", raw_url);
        ser.finish()
    };
    let target = format!("{}/api/live/proxy?{qs}", ep.base_url);
    relay_tvbox_media(&state, method, &target, &ep.token, &req_headers, Duration::from_secs(120)).await
}

async fn relay_tvbox_media(
    state: &Arc<ProxyState>,
    method: Method,
    target_url: &str,
    token: &str,
    req_headers: &HeaderMap,
    timeout: Duration,
) -> Response {
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut rb = state.http.request(req_method, target_url).timeout(timeout);
    if !token.is_empty() {
        rb = rb.header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"));
    }
    for name in [header::RANGE, header::IF_RANGE] {
        if let Some(v) = req_headers.get(&name).and_then(|hv| hv.to_str().ok()) {
            if let Some(clean) = sanitize_header_value(v) {
                rb = rb.header(name.as_str(), clean);
            }
        }
    }
    let resp = match rb.send().await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("TVBox 流中转失败: {e}")).into_response(),
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut resp_headers = HeaderMap::new();
    for h in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
    ] {
        copy_header_if_present(resp.headers(), &mut resp_headers, h);
    }
    resp_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if method == Method::HEAD || status == StatusCode::RANGE_NOT_SATISFIABLE {
        return (status, resp_headers, Body::empty()).into_response();
    }
    let body = stream_reqwest_body(resp, state.metrics.clone(), true);
    (status, resp_headers, body).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    struct MockRenewer {
        next_url: String,
        called: Arc<AtomicBool>,
    }

    impl StreamUrlRenewer for MockRenewer {
        fn renew<'a>(&'a self, _stale_url: &'a str) -> BoxFuture<'a, AppResult<Option<String>>> {
            self.called.store(true, Ordering::SeqCst);
            let u = self.next_url.clone();
            Box::pin(async move { Ok(Some(u)) })
        }
    }

    #[test]
    fn parses_ranges_accurately() {
        assert_eq!(
            parse_http_range("bytes=0-1023", 5000),
            Some(ByteRange { start: 0, end: 1023 })
        );
        assert_eq!(
            parse_http_range("bytes=1000-", 5000),
            Some(ByteRange { start: 1000, end: 4999 })
        );
        assert_eq!(
            parse_http_range("bytes=-500", 5000),
            Some(ByteRange { start: 4500, end: 4999 })
        );
        assert_eq!(parse_http_range("bytes=5000-", 5000), None);
        assert_eq!(parse_http_range("bytes=0-99999", 5000), Some(ByteRange { start: 0, end: 4999 }));
        assert_eq!(parse_content_range_total("bytes 0-0/4294967296"), Some(4294967296));
    }

    #[test]
    fn plans_chunks_with_fast_first_chunk() {
        let chunks = plan_chunks(0, 3 * 1024 * 1024 - 1, 1024 * 1024, 512 * 1024);
        assert_eq!(chunks[0], (0, 512 * 1024 - 1));
        assert_eq!(chunks[1], (512 * 1024, 1536 * 1024 - 1));
        assert_eq!(chunks[2], (1536 * 1024, 2560 * 1024 - 1));
        assert_eq!(chunks[3], (2560 * 1024, 3 * 1024 * 1024 - 1));
    }

    #[test]
    fn byte_lru_respects_budget() {
        let mut lru = ByteLru::new(10, 10);
        lru.put(("f".into(), 0, 3), Bytes::from_static(b"1234"));
        lru.put(("f".into(), 4, 7), Bytes::from_static(b"5678"));
        assert_eq!(lru.total_bytes, 8);
        lru.put(("f".into(), 8, 11), Bytes::from_static(b"90ab"));
        assert!(lru.total_bytes <= 10);
        assert!(lru.get(&("f".into(), 0, 3)).is_none());
        assert!(lru.get(&("f".into(), 8, 11)).is_some());
    }

    #[test]
    fn rewrites_master_and_aes128_media_m3u8() {
        let base = Url::parse("https://cdn.example.com/hls/v1/index.m3u8?auth=1").unwrap();
        let master = "\
#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a1\",NAME=\"zh\",URI=\"audio/zh.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=3000000
sub/1080p.m3u8?k=v
";
        let rw_master = rewrite_m3u8_content(
            master,
            &base,
            "http://127.0.0.1:9000/proxy/vod",
            "token=abc&source=cms1",
        );
        assert!(rw_master.contains("URI=\"http://127.0.0.1:9000/proxy/vod/m3u8?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fv1%2Faudio%2Fzh.m3u8&token=abc&source=cms1\""));
        assert!(rw_master.contains("http://127.0.0.1:9000/proxy/vod/m3u8?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fv1%2Fsub%2F1080p.m3u8%3Fk%3Dv&token=abc&source=cms1"));

        let media = "\
#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI=\"../init.mp4\"
#EXT-X-KEY:METHOD=AES-128,URI=\"/keys/enc.key\",IV=0x00000001
#EXTINF:6.0,
seg_0001.ts
";
        let rw_media = rewrite_m3u8_content(
            media,
            &base,
            "http://127.0.0.1:9000/proxy/vod",
            "token=abc",
        );
        assert!(rw_media.contains("URI=\"http://127.0.0.1:9000/proxy/vod/segment?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Finit.mp4&token=abc\""));
        assert!(rw_media.contains("URI=\"http://127.0.0.1:9000/proxy/vod/key?url=https%3A%2F%2Fcdn.example.com%2Fkeys%2Fenc.key&token=abc\""));
        assert!(rw_media.contains("http://127.0.0.1:9000/proxy/vod/segment?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fv1%2Fseg_0001.ts&token=abc"));
    }

    #[tokio::test]
    async fn gateway_end_to_end_image_stream_hls_and_ssrf() {
        let payload = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        let upstream = Router::new()
            .route(
                "/poster.jpg",
                get(|headers: HeaderMap| async move {
                    let ref_val = headers
                        .get(header::REFERER)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if ref_val != "https://movie.douban.com/" {
                        return (StatusCode::FORBIDDEN, "bad referer").into_response();
                    }
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "image/jpeg")],
                        Bytes::from_static(b"FAKEJPEGDATA"),
                    )
                        .into_response()
                }),
            )
            .route(
                "/redir",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "/video.mp4")],
                        Body::empty(),
                    )
                }),
            )
            .route("/expired.mp4", get(|| async { StatusCode::FORBIDDEN }))
            .route(
                "/video.mp4",
                get(move |headers: HeaderMap| async move {
                    if let Some(r) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
                        if let Some(br) = parse_http_range(r, payload.len() as u64) {
                            let slice = &payload[br.start as usize..=br.end as usize];
                            return (
                                StatusCode::PARTIAL_CONTENT,
                                [
                                    (header::CONTENT_TYPE, "video/mp4".to_string()),
                                    (
                                        header::CONTENT_RANGE,
                                        format!("bytes {}-{}/{}", br.start, br.end, payload.len()),
                                    ),
                                ],
                                Bytes::copy_from_slice(slice),
                            )
                                .into_response();
                        }
                    }
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "video/mp4")],
                        Bytes::from_static(payload),
                    )
                        .into_response()
                }),
            )
            .route(
                "/hls/index.m3u8",
                get(|| async {
                    let body = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"enc.key\"\n#EXTINF:4.0,\nseg0.ts\n";
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                        body,
                    )
                }),
            )
            .route(
                "/hls/enc.key",
                get(|| async {
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "application/octet-stream")],
                        Bytes::from_static(b"0123456789abcdef"),
                    )
                }),
            )
            .route(
                "/hls/seg0.ts",
                get(move |headers: HeaderMap| async move {
                    if let Some(r) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
                        if let Some(br) = parse_http_range(r, payload.len() as u64) {
                            let slice = &payload[br.start as usize..=br.end as usize];
                            return (
                                StatusCode::PARTIAL_CONTENT,
                                [
                                    (header::CONTENT_TYPE, "video/mp2t".to_string()),
                                    (
                                        header::CONTENT_RANGE,
                                        format!("bytes {}-{}/{}", br.start, br.end, payload.len()),
                                    ),
                                ],
                                Bytes::copy_from_slice(slice),
                            )
                                .into_response();
                        }
                    }
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "video/mp2t")],
                        Bytes::from_static(payload),
                    )
                        .into_response()
                }),
            );

        let up_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        let up_cancel = CancellationToken::new();
        let up_cancel_srv = up_cancel.clone();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, upstream)
                .with_graceful_shutdown(async move { up_cancel_srv.cancelled().await })
                .await;
        });

        let db = Arc::new(Database::open_in_memory().unwrap());
        let quark = Arc::new(QuarkService::new(db.clone()).unwrap());
        let ad_filter = Arc::new(AdFilterService::new(db.clone()));
        let proxy = LocalProxyServer::start(db, quark, ad_filter).await.unwrap();
        let client = Client::new();

        // 0. Per-process auth token & strict CORS allowlist
        let unauth = client
            .get(format!(
                "http://127.0.0.1:{}/proxy/image?url=https%3A%2F%2Fexample.com%2Fa.jpg",
                proxy.port()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        let wrong_auth = client
            .get(format!(
                "http://127.0.0.1:{}/proxy/image?url=https%3A%2F%2Fexample.com%2Fa.jpg&auth=bad",
                proxy.port()
            ))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_auth.status(), StatusCode::UNAUTHORIZED);

        let health = client
            .get(format!("http://127.0.0.1:{}/health", proxy.port()))
            .send()
            .await
            .unwrap();
        assert_eq!(health.status(), StatusCode::OK);

        let bad_origin = client
            .get(format!(
                "http://127.0.0.1:{}/proxy/image?url=https%3A%2F%2Fexample.com%2Fa.jpg&auth={}",
                proxy.port(),
                proxy.auth_token()
            ))
            .header(reqwest::header::ORIGIN, "https://evil.example")
            .send()
            .await
            .unwrap();
        assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);
        assert!(bad_origin
            .headers()
            .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());

        let preflight = client
            .request(
                reqwest::Method::OPTIONS,
                format!("http://127.0.0.1:{}/proxy/stream", proxy.port()),
            )
            .header(reqwest::header::ORIGIN, "tauri://localhost")
            .send()
            .await
            .unwrap();
        assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            preflight
                .headers()
                .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("tauri://localhost")
        );

        // 1. Static check blocks literal loopback IP without allow_private token
        let blocked_url = proxy.build_image_proxy_url(
            &format!("http://127.0.0.1:{up_port}/poster.jpg"),
            Some("douban"),
            None,
        );
        let blocked = client.get(&blocked_url).send().await.unwrap();
        assert_eq!(blocked.status(), StatusCode::FORBIDDEN);

        // Register test profile with allow_private=true and dynamic URL renewer
        let renewed_flag = Arc::new(AtomicBool::new(false));
        let token = proxy.register_profile(
            MediaHttpHeaders::default(),
            true,
            Some(Arc::new(MockRenewer {
                next_url: format!("http://127.0.0.1:{up_port}/video.mp4"),
                called: renewed_flag.clone(),
            })),
            None,
        );

        // 2. Anti-hotlink image proxy (douban referer)
        let img_url = proxy.build_image_proxy_url(
            &format!("http://127.0.0.1:{up_port}/poster.jpg"),
            Some("douban"),
            Some(&token),
        );
        let img_resp = client
            .get(&img_url)
            .header(reqwest::header::ORIGIN, "tauri://localhost")
            .send()
            .await
            .unwrap();
        assert_eq!(img_resp.status(), StatusCode::OK);
        assert_eq!(
            img_resp
                .headers()
                .get(reqwest::header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("tauri://localhost")
        );
        assert_eq!(img_resp.bytes().await.unwrap(), Bytes::from_static(b"FAKEJPEGDATA"));

        // 3. Direct Range stream proxy with 302 redirect & dynamic renewal on 403
        let redir_url = proxy.build_stream_proxy_url(
            &format!("http://127.0.0.1:{up_port}/redir"),
            Some(&token),
            None,
        );
        let range_resp = client
            .get(&redir_url)
            .header(reqwest::header::RANGE, "bytes=10-15")
            .send()
            .await
            .unwrap();
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(range_resp.bytes().await.unwrap(), Bytes::from_static(b"ABCDEF"));

        let exp_url = proxy.build_stream_proxy_url(
            &format!("http://127.0.0.1:{up_port}/expired.mp4"),
            Some(&token),
            None,
        );
        let renewed_resp = client
            .get(&exp_url)
            .header(reqwest::header::RANGE, "bytes=0-3")
            .send()
            .await
            .unwrap();
        assert_eq!(renewed_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(renewed_resp.bytes().await.unwrap(), Bytes::from_static(b"0123"));
        assert!(renewed_flag.load(Ordering::SeqCst));
        assert_eq!(proxy.stats().url_refreshes, 1);

        // 4. AES-128 M3U8 playlist + key + Range segment
        let m3u8_url = proxy.build_m3u8_proxy_url(
            false,
            &format!("http://127.0.0.1:{up_port}/hls/index.m3u8"),
            Some("direct"),
            Some(&token),
        );
        let m3u8_text = client.get(&m3u8_url).send().await.unwrap().text().await.unwrap();
        let key_line = m3u8_text
            .lines()
            .find(|l| l.starts_with("#EXT-X-KEY:"))
            .unwrap();
        let key_start = key_line.find("URI=\"").unwrap() + 5;
        let key_end = key_line[key_start..].find('"').unwrap() + key_start;
        let key_proxy_url = &key_line[key_start..key_end];
        let key_bytes = client.get(key_proxy_url).send().await.unwrap().bytes().await.unwrap();
        assert_eq!(key_bytes.len(), 16);
        assert_eq!(key_bytes, Bytes::from_static(b"0123456789abcdef"));

        let seg_proxy_url = m3u8_text
            .lines()
            .find(|l| l.starts_with("http://"))
            .unwrap();
        let seg_resp = client
            .get(seg_proxy_url)
            .header(reqwest::header::RANGE, "bytes=2-5")
            .send()
            .await
            .unwrap();
        assert_eq!(seg_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(seg_resp.bytes().await.unwrap(), Bytes::from_static(b"2345"));

        proxy.shutdown();
        up_cancel.cancel();
    }

    #[tokio::test]
    async fn vod_m3u8_proxy_applies_ad_filter_and_hot_reloads() {
        let upstream = Router::new().route(
            "/ad.m3u8",
            get(|| async {
                let body = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nmovie_1.ts\n#EXT-X-DISCONTINUITY\n#EXTINF:5.0,\nhttps://cdn.test/ads/promo.ts\n#EXTINF:5.0,\ncustom_bad_slice.ts\n#EXTINF:6.0,\nmovie_2.ts\n#EXT-X-ENDLIST\n";
                (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                    body,
                )
            }),
        );
        let up_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(up_listener, upstream).await;
        });

        let db = Arc::new(Database::open_in_memory().unwrap());
        let quark = Arc::new(QuarkService::new(db.clone()).unwrap());
        let ad_filter = Arc::new(AdFilterService::new(db.clone()));
        let proxy = LocalProxyServer::start(db, quark, ad_filter.clone()).await.unwrap();
        let tok = proxy.register_profile(MediaHttpHeaders::default(), true, None, None);
        let url = proxy.build_m3u8_proxy_url(
            false,
            &format!("http://127.0.0.1:{up_port}/ad.m3u8"),
            Some("bfzy"),
            Some(&tok),
        );

        let client = Client::new();
        // Default built-in filter strips /ads/ and #EXT-X-DISCONTINUITY
        let body1 = client.get(&url).send().await.unwrap().text().await.unwrap();
        assert!(!body1.contains("promo.ts"));
        assert!(!body1.contains("#EXT-X-DISCONTINUITY"));
        assert!(body1.contains("movie_1.ts"));
        assert!(body1.contains("custom_bad_slice.ts"));

        // Hot-reload custom JS code -> immediately strips `custom_bad_slice.ts`
        ad_filter
            .save_config(crate::models::AdFilterConfig {
                enabled: true,
                strip_discontinuity: true,
                filter_discontinuity_ads: true,
                custom_keywords: vec![],
                custom_code: r#"
                    function filterAdsFromM3U8(type, m3u8Content) {
                        const lines = m3u8Content.split('\n');
                        const out = [];
                        for (let i = 0; i < lines.length; i++) {
                            if (lines[i].startsWith('#EXTINF:') && lines[i+1] && (lines[i+1].includes('custom_bad_slice') || lines[i+1].includes('/ads/'))) {
                                i++;
                                continue;
                            }
                            out.push(lines[i]);
                        }
                        return out.join('\n');
                    }
                "#
                .into(),
                version: 0,
            })
            .unwrap();
        let body2 = client.get(&url).send().await.unwrap().text().await.unwrap();
        assert!(!body2.contains("custom_bad_slice.ts"));
        assert!(!body2.contains("promo.ts"));
        assert!(body2.contains("movie_1.ts"));
        assert!(body2.contains("movie_2.ts"));

        proxy.shutdown();
    }

    #[test]
    fn chunk_flight_guard_tracks_concurrency_without_underflow() {
        let metrics = Arc::new(Metrics::default());
        assert_eq!(metrics.active_chunks.load(Ordering::Relaxed), 0);
        {
            let _g1 = ChunkFlightGuard::enter(metrics.clone());
            assert_eq!(metrics.active_chunks.load(Ordering::Relaxed), 1);
            {
                let _g2 = ChunkFlightGuard::enter(metrics.clone());
                assert_eq!(metrics.active_chunks.load(Ordering::Relaxed), 2);
            }
            assert_eq!(metrics.active_chunks.load(Ordering::Relaxed), 1);
        }
        assert_eq!(metrics.active_chunks.load(Ordering::Relaxed), 0);

        // Defensive check: dropping at 0 saturates instead of wrapping to usize::MAX
        drop(ChunkFlightGuard(metrics.clone()));
        assert_eq!(metrics.active_chunks.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn lazy_chunk_plan_matches_plan_chunks() {
        let cases = [
            (0, 0, 1024 * 1024, FIRST_CHUNK_BYTES),
            (10, 5, 1024 * 1024, FIRST_CHUNK_BYTES),
            (0, 300 * 1024, 1024 * 1024, FIRST_CHUNK_BYTES),
            (0, 512 * 1024 - 1, 1024 * 1024, FIRST_CHUNK_BYTES),
            (0, 5 * 1024 * 1024 + 123, 1024 * 1024, FIRST_CHUNK_BYTES),
            (123_456, 9 * 1024 * 1024, 2 * 1024 * 1024, FIRST_CHUNK_BYTES),
            (0, 2 * 1024 * 1024, 256 * 1024, FIRST_CHUNK_BYTES),
            (0, 2 * 1024 * 1024, 1024 * 1024, 0),
        ];
        for (start, end, chunk_size, first_size) in cases {
            let expected = plan_chunks(start, end, chunk_size, first_size);
            let plan = ChunkPlan::new(start, end, chunk_size, first_size);
            assert_eq!(plan.len(), expected.len(), "case ({start},{end},{chunk_size},{first_size})");
            let actual: Vec<(u64, u64)> = (0..plan.len()).filter_map(|i| plan.get(i)).collect();
            assert_eq!(actual, expected, "case ({start},{end},{chunk_size},{first_size})");
            assert_eq!(plan.get(plan.len()), None);
        }
    }

    #[test]
    fn image_lru_tracks_bytes_on_count_eviction() {
        let mut lru = ImageLru::new(1024 * 1024, 2);
        lru.put("a".into(), Bytes::from_static(&[1u8; 100]), "image/jpeg".into());
        lru.put("b".into(), Bytes::from_static(&[2u8; 200]), "image/jpeg".into());
        assert_eq!(lru.total_bytes, 300);
        // Inserting "c" triggers capacity (2-entry) eviction of "a" (100 bytes)
        lru.put("c".into(), Bytes::from_static(&[3u8; 150]), "image/png".into());
        assert_eq!(lru.total_bytes, 350);
        assert!(lru.get("a").is_none());
        assert!(lru.get("b").is_some());
        assert!(lru.get("c").is_some());
    }

    #[tokio::test]
    async fn disk_image_cache_roundtrip_and_prune() {
        let dir = tempfile::tempdir().unwrap();
        let key = "https://img1.doubanio.com/view/photo/m_ratio_poster/public/p1.webp|https://movie.douban.com/";
        let path = disk_image_cache_path(dir.path(), key);
        let ct = "image/webp";
        let payload = vec![0xABu8; 2048];
        let mut raw = Vec::new();
        raw.extend_from_slice(DISK_IMAGE_MAGIC);
        raw.extend_from_slice(&(ct.len() as u16).to_be_bytes());
        raw.extend_from_slice(ct.as_bytes());
        raw.extend_from_slice(&payload);
        std::fs::write(&path, &raw).unwrap();

        let (got, got_ct) = read_disk_image_cache(dir.path(), key).await.unwrap();
        assert_eq!(got_ct, ct);
        assert_eq!(got.as_ref(), payload.as_slice());

        // Pruning below file size evicts oldest entry
        prune_disk_image_cache_sync(dir.path(), 512, DISK_IMAGE_CACHE_TTL);
        assert!(read_disk_image_cache(dir.path(), key).await.is_none());
    }
}
