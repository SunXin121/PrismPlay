use crate::cms::CmsService;
use crate::db::Database;
use crate::error::AppResult;
use crate::models::{
    CmsVideoItem, SearchStreamEvent, SearchStreamStartResponse, SourceScriptRecord,
    TvBoxBridgeSiteConfig, VideoSourceConfig,
};
use crate::script_engine::{build_script_source_key, ScriptEngineService};
use crate::tvbox::{
    build_tvbox_source_value, is_local_site_api, is_searchable_site, resolve_endpoint,
    TvBoxEndpoint, TvBoxService,
};
use lru::LruCache;
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

const SEARCH_CACHE_TTL: Duration = Duration::from_secs(300); // 5 minutes
const SEARCH_CACHE_CAPACITY: usize = 64;
const MAX_CONCURRENT_SOURCES: usize = 8;
const PER_SOURCE_PAGE_TIMEOUT: Duration = Duration::from_secs(14);

#[derive(Clone)]
struct CachedSourceChunk {
    source_key: String,
    source_name: String,
    source_kind: String,
    weight: i32,
    page: usize,
    page_count: usize,
    items: Vec<CmsVideoItem>,
}

#[derive(Clone)]
struct CachedSearchEntry {
    total_sources: usize,
    failed_sources: usize,
    chunks: Vec<CachedSourceChunk>,
    expires_at: Instant,
}

enum StreamTarget {
    Cms(VideoSourceConfig),
    TvBox(TvBoxEndpoint, TvBoxBridgeSiteConfig),
    Script(SourceScriptRecord),
}

impl StreamTarget {
    fn key(&self) -> String {
        match self {
            Self::Cms(s) => s.key.clone(),
            Self::TvBox(_, s) => build_tvbox_source_value(&s.key),
            Self::Script(sc) => build_script_source_key(&sc.key),
        }
    }

    fn name(&self) -> String {
        match self {
            Self::Cms(s) => s.name.clone(),
            Self::TvBox(_, s) => {
                if s.name.trim().is_empty() {
                    s.key.clone()
                } else {
                    s.name.clone()
                }
            }
            Self::Script(sc) => sc.name.clone(),
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            Self::Cms(_) => "cms",
            Self::TvBox(_, _) => "tvbox",
            Self::Script(_) => "script",
        }
    }
}

pub struct SearchStreamManager {
    active_tokens: Mutex<HashMap<String, CancellationToken>>,
    cache: Mutex<LruCache<String, CachedSearchEntry>>,
}

impl Default for SearchStreamManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SearchStreamManager {
    pub fn new() -> Self {
        Self {
            active_tokens: Mutex::new(HashMap::new()),
            cache: Mutex::new(LruCache::new(
                NonZeroUsize::new(SEARCH_CACHE_CAPACITY).unwrap(),
            )),
        }
    }

    pub fn cancel(&self, search_id: Option<&str>) -> usize {
        let mut map = self.active_tokens.lock();
        if let Some(id) = search_id.filter(|s| !s.trim().is_empty()) {
            if let Some(tok) = map.remove(id) {
                tok.cancel();
                return 1;
            }
            return 0;
        }
        let count = map.len();
        for (_, tok) in map.drain() {
            tok.cancel();
        }
        count
    }

    pub fn clear_cache(&self) {
        self.cache.lock().clear();
    }

    fn build_cache_key(
        keyword: &str,
        max_pages: usize,
        source_keys: Option<&[String]>,
    ) -> String {
        let mut keys_part = String::from("*");
        if let Some(keys) = source_keys {
            if !keys.is_empty() {
                let mut sorted: Vec<&str> = keys.iter().map(String::as_str).collect();
                sorted.sort_unstable();
                keys_part = sorted.join(",");
            }
        }
        format!(
            "{}|p={}|s={}",
            keyword.trim().to_lowercase(),
            max_pages,
            keys_part
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start(
        self: &Arc<Self>,
        app: AppHandle,
        db: Arc<Database>,
        cms: Arc<CmsService>,
        tvbox: Arc<TvBoxService>,
        scripts: Arc<ScriptEngineService>,
        proxy_port: u16,
        keyword: String,
        search_id: Option<String>,
        max_pages: Option<usize>,
        source_keys: Option<Vec<String>>,
        force_refresh: bool,
    ) -> AppResult<SearchStreamStartResponse> {
        let kw = keyword.trim().to_string();

        let sid = search_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());

        // Immediately cancel any previous in-flight search so slow sources never block or leak
        self.cancel(None);

        if kw.is_empty() {
            let _ = app.emit(
                "search:event",
                SearchStreamEvent::Done {
                    search_id: sid.clone(),
                    keyword: kw,
                    total_sources: 0,
                    completed_sources: 0,
                    failed_sources: 0,
                    total_items: 0,
                    cancelled: false,
                    duration_ms: 0,
                },
            );
            return Ok(SearchStreamStartResponse {
                search_id: sid,
                total_sources: 0,
                cached: false,
            });
        }

        let settings = db.load_settings_arc()?;
        let configured_max = settings.sources.search_downstream_max_page.clamp(1, 10);
        let eff_max_pages = max_pages.unwrap_or(1).clamp(1, configured_max);
        let disable_yellow = settings.sources.disable_yellow_filter;
        let filter_set: Option<HashSet<String>> = source_keys
            .as_ref()
            .filter(|v| !v.is_empty())
            .map(|v| v.iter().cloned().collect());

        let cache_key = Self::build_cache_key(&kw, eff_max_pages, source_keys.as_deref());

        // Serve from TTL cache asynchronously so frontend can wire its listener immediately
        if !force_refresh {
            let cached_opt = {
                let mut guard = self.cache.lock();
                guard
                    .get(&cache_key)
                    .filter(|e| e.expires_at > Instant::now())
                    .cloned()
            };
            if let Some(cached) = cached_opt {
                let total_sources = cached.total_sources;
                let sid_clone = sid.clone();
                let kw_clone = kw.clone();
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = app_clone.emit(
                        "search:event",
                        SearchStreamEvent::Started {
                            search_id: sid_clone.clone(),
                            keyword: kw_clone.clone(),
                            total_sources,
                            from_cache: true,
                        },
                    );
                    let mut total_items = 0usize;
                    let mut seen_sources = HashSet::new();
                    for chunk in cached.chunks {
                        seen_sources.insert(chunk.source_key.clone());
                        total_items += chunk.items.len();
                        let _ = app_clone.emit(
                            "search:event",
                            SearchStreamEvent::SourceResult {
                                search_id: sid_clone.clone(),
                                source_key: chunk.source_key,
                                source_name: chunk.source_name,
                                source_kind: chunk.source_kind,
                                weight: chunk.weight,
                                page: chunk.page,
                                page_count: chunk.page_count,
                                items: chunk.items,
                                latency_ms: 0,
                                completed_sources: seen_sources.len().min(total_sources),
                                total_sources,
                                failed_sources: cached.failed_sources,
                            },
                        );
                    }
                    let _ = app_clone.emit(
                        "search:event",
                        SearchStreamEvent::Done {
                            search_id: sid_clone,
                            keyword: kw_clone,
                            total_sources,
                            completed_sources: total_sources,
                            failed_sources: cached.failed_sources,
                            total_items,
                            cancelled: false,
                            duration_ms: 0,
                        },
                    );
                });
                return Ok(SearchStreamStartResponse {
                    search_id: sid,
                    total_sources,
                    cached: true,
                });
            }
        }

        let mut targets: Vec<(i32, StreamTarget)> = Vec::new();
        for s in db.list_video_sources()? {
            if !s.disabled && filter_set.as_ref().is_none_or(|fs| fs.contains(&s.key)) {
                targets.push((s.weight, StreamTarget::Cms(s)));
            }
        }

        if let Some(ep) = resolve_endpoint(&settings.sources.tvbox_bridge, true) {
            let blocked: HashSet<&str> = settings
                .sources
                .tvbox_bridge
                .blocked_local_sites
                .iter()
                .map(String::as_str)
                .collect();
            for site in &settings.sources.tvbox_bridge.sites {
                let full_key = build_tvbox_source_value(&site.key);
                if site.enabled
                    && is_searchable_site(site)
                    && !blocked.contains(site.key.as_str())
                    && !site.api.as_deref().is_some_and(is_local_site_api)
                    && filter_set.as_ref().is_none_or(|fs| fs.contains(&full_key))
                {
                    targets.push((site.weight, StreamTarget::TvBox(ep.clone(), site.clone())));
                }
            }
        }

        for sc in db.list_source_scripts()? {
            let skey = build_script_source_key(&sc.key);
            if sc.enabled && filter_set.as_ref().is_none_or(|fs| fs.contains(&skey)) {
                let hooks = scripts.detect_hooks(&sc.code);
                if hooks.iter().any(|h| h == "search") {
                    targets.push((0, StreamTarget::Script(sc)));
                }
            }
        }

        // Respect custom VideoSourceOrder tie-broken by weight descending
        let order_pos: HashMap<&str, usize> = settings
            .sources
            .video_source_order
            .iter()
            .enumerate()
            .map(|(i, k)| (k.as_str(), i))
            .collect();
        targets.sort_by(|(wa, ta), (wb, tb)| {
            wb.cmp(wa).then_with(|| {
                let pa = order_pos.get(ta.key().as_str()).copied().unwrap_or(usize::MAX);
                let pb = order_pos.get(tb.key().as_str()).copied().unwrap_or(usize::MAX);
                pa.cmp(&pb)
            })
        });

        let total_sources = targets.len();
        let token = CancellationToken::new();
        self.active_tokens
            .lock()
            .insert(sid.clone(), token.clone());

        let manager = Arc::clone(self);
        let sid_clone = sid.clone();
        tauri::async_runtime::spawn(async move {
            let started = Instant::now();
            let _ = app.emit(
                "search:event",
                SearchStreamEvent::Started {
                    search_id: sid_clone.clone(),
                    keyword: kw.clone(),
                    total_sources,
                    from_cache: false,
                },
            );

            let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_SOURCES));
            let completed = Arc::new(AtomicUsize::new(0));
            let failed = Arc::new(AtomicUsize::new(0));
            let total_items = Arc::new(AtomicUsize::new(0));
            let recorded_chunks = Arc::new(Mutex::new(Vec::<CachedSourceChunk>::new()));
            let mut handles = Vec::with_capacity(total_sources);

            for (weight, target) in targets {
                let sem = sem.clone();
                let tok = token.clone();
                let app = app.clone();
                let cms = cms.clone();
                let tvbox = tvbox.clone();
                let scripts = scripts.clone();
                let kw = kw.clone();
                let sid = sid_clone.clone();
                let completed = completed.clone();
                let failed = failed.clone();
                let total_items = total_items.clone();
                let recorded_chunks = recorded_chunks.clone();

                handles.push(tokio::spawn(async move {
                    let permit = tokio::select! {
                        _ = tok.cancelled() => return,
                        p = sem.acquire_owned() => match p {
                            Ok(p) => p,
                            Err(_) => return,
                        }
                    };
                    let _permit = permit;
                    if tok.is_cancelled() {
                        return;
                    }

                    let src_key = target.key();
                    let src_name = target.name();
                    let src_kind = target.kind().to_string();
                    let t0 = Instant::now();
                    let mut source_had_ok = false;
                    let mut last_err = String::new();

                    let mut page = 1usize;
                    let mut known_page_count = 1usize;
                    while page <= eff_max_pages && page <= known_page_count {
                        if tok.is_cancelled() {
                            return;
                        }
                        let fut = async {
                            match &target {
                                StreamTarget::Cms(site) => {
                                    cms.search_page(site, &kw, page, disable_yellow).await
                                }
                                StreamTarget::TvBox(ep, site) => {
                                    tvbox
                                        .search_site(ep, site, &kw, page, proxy_port, disable_yellow)
                                        .await
                                }
                                StreamTarget::Script(sc) => {
                                    scripts.search(sc, &kw, page, None).await
                                }
                            }
                        };
                        let res = tokio::select! {
                            _ = tok.cancelled() => return,
                            r = tokio::time::timeout(PER_SOURCE_PAGE_TIMEOUT, fut) => r,
                        };
                        match res {
                            Ok(Ok(paged)) => {
                                source_had_ok = true;
                                known_page_count = paged.page_count.max(1);
                                let latency_ms = t0.elapsed().as_millis() as u64;
                                let is_last_page = page >= eff_max_pages
                                    || page >= known_page_count
                                    || paged.results.is_empty();
                                let cur_done = if is_last_page {
                                    completed.fetch_add(1, Ordering::SeqCst) + 1
                                } else {
                                    completed.load(Ordering::SeqCst)
                                };
                                let cur_fail = failed.load(Ordering::SeqCst);
                                if !paged.results.is_empty() {
                                    total_items.fetch_add(paged.results.len(), Ordering::SeqCst);
                                    recorded_chunks.lock().push(CachedSourceChunk {
                                        source_key: src_key.clone(),
                                        source_name: src_name.clone(),
                                        source_kind: src_kind.clone(),
                                        weight,
                                        page,
                                        page_count: known_page_count,
                                        items: paged.results.clone(),
                                    });
                                }
                                let _ = app.emit(
                                    "search:event",
                                    SearchStreamEvent::SourceResult {
                                        search_id: sid.clone(),
                                        source_key: src_key.clone(),
                                        source_name: src_name.clone(),
                                        source_kind: src_kind.clone(),
                                        weight,
                                        page,
                                        page_count: known_page_count,
                                        items: paged.results,
                                        latency_ms,
                                        completed_sources: cur_done,
                                        total_sources,
                                        failed_sources: cur_fail,
                                    },
                                );
                                if is_last_page {
                                    return;
                                }
                                page += 1;
                            }
                            Ok(Err(e)) => {
                                last_err = e.to_string();
                                break;
                            }
                            Err(_) => {
                                last_err = format!("请求超时 (>{}s)", PER_SOURCE_PAGE_TIMEOUT.as_secs());
                                break;
                            }
                        }
                    }

                    if !tok.is_cancelled() {
                        let cur_done = completed.fetch_add(1, Ordering::SeqCst) + 1;
                        if !source_had_ok {
                            let cur_fail = failed.fetch_add(1, Ordering::SeqCst) + 1;
                            let _ = app.emit(
                                "search:event",
                                SearchStreamEvent::SourceError {
                                    search_id: sid,
                                    source_key: src_key,
                                    source_name: src_name,
                                    source_kind: src_kind,
                                    error: last_err,
                                    latency_ms: t0.elapsed().as_millis() as u64,
                                    completed_sources: cur_done,
                                    total_sources,
                                    failed_sources: cur_fail,
                                },
                            );
                        }
                    }
                }));
            }

            for h in handles {
                let _ = h.await;
            }

            let cancelled = token.is_cancelled();
            manager.active_tokens.lock().remove(&sid_clone);

            let final_done = completed.load(Ordering::SeqCst);
            let final_fail = failed.load(Ordering::SeqCst);
            let final_items = total_items.load(Ordering::SeqCst);

            if !cancelled && total_sources > 0 {
                let chunks = recorded_chunks.lock().clone();
                manager.cache.lock().put(
                    cache_key,
                    CachedSearchEntry {
                        total_sources,
                        failed_sources: final_fail,
                        chunks,
                        expires_at: Instant::now() + SEARCH_CACHE_TTL,
                    },
                );
            }

            let _ = app.emit(
                "search:event",
                SearchStreamEvent::Done {
                    search_id: sid_clone,
                    keyword: kw,
                    total_sources,
                    completed_sources: final_done,
                    failed_sources: final_fail,
                    total_items: final_items,
                    cancelled,
                    duration_ms: started.elapsed().as_millis() as u64,
                },
            );
        });

        Ok(SearchStreamStartResponse {
            search_id: sid,
            total_sources,
            cached: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_cancels_matching_or_all_tokens() {
        let mgr = SearchStreamManager::new();
        let t1 = CancellationToken::new();
        let t2 = CancellationToken::new();
        mgr.active_tokens.lock().insert("s1".into(), t1.clone());
        mgr.active_tokens.lock().insert("s2".into(), t2.clone());
        assert_eq!(mgr.cancel(Some("s1")), 1);
        assert!(t1.is_cancelled());
        assert!(!t2.is_cancelled());
        assert_eq!(mgr.cancel(None), 1);
        assert!(t2.is_cancelled());
    }

    #[test]
    fn cache_key_normalizes_case_and_source_order() {
        let k1 = SearchStreamManager::build_cache_key(
            " 三体 ",
            2,
            Some(&["b".into(), "a".into()]),
        );
        let k2 = SearchStreamManager::build_cache_key(
            "三体",
            2,
            Some(&["a".into(), "b".into()]),
        );
        assert_eq!(k1, k2);
        let k3 = SearchStreamManager::build_cache_key("三体", 2, None);
        assert_ne!(k1, k3);
    }
}
