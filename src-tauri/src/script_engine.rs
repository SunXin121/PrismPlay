use crate::error::{AppError, AppResult};
use crate::filename::parse_video_filename;
use crate::http_client::{is_forbidden_override_header, ssrf_redirect_policy, DEFAULT_BROWSER_UA};
use crate::models::{
    CmsPagedResult, CmsVideoItem, MediaEpisodeItem, MediaPlayLine, ScriptResolvedPlayUrl,
    ScriptSourceDescriptor, SourceScriptRecord, SourceScriptTestResult, UnifiedPlaySession,
};
use crate::ssrf::{parse_proxy_url, sanitize_header_value};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use parking_lot::Mutex;
use reqwest::Client;
use rquickjs::{CatchResultExt, CaughtError, Context, Function, Promise, Runtime, Value as JsValue};
use ego_tree::{NodeId, NodeRef};
use scraper::{ElementRef, Html, Node, Selector};
use serde_json::{json, Value as JsonValue};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;

pub const DEFAULT_SCRIPT_TIMEOUT_MS: u64 = 20_000;
const MAX_SCRIPT_MEMORY_BYTES: usize = 64 * 1024 * 1024;
const MAX_SCRIPT_STACK_BYTES: usize = 2 * 1024 * 1024;
const MAX_LOG_LINES: usize = 200;
const MAX_FETCH_RESPONSE_BYTES: usize = 10 * 1024 * 1024;
const DEFAULT_UA: &str = DEFAULT_BROWSER_UA;

pub const VALID_SCRIPT_HOOKS: &[&str] = &[
    "getSources",
    "search",
    "recommend",
    "detail",
    "resolvePlayUrl",
];

pub const DEFAULT_SOURCE_SCRIPT_TEMPLATE: &str = r#"return {
  meta: {
    name: '示例脚本',
    author: 'admin'
  },

  async getSources(ctx) {
    return [
      { id: 'main', name: '主站' },
      { id: 'backup', name: '备用站' }
    ];
  },

  async search(ctx, { keyword, page, sourceId }) {
    ctx.log.info('search', keyword, page, sourceId);
    return {
      sourceId,
      list: [],
      page: page || 1,
      pageCount: 1,
      total: 0
    };
  },

  async recommend(ctx, { page }) {
    ctx.log.info('recommend', page);
    return {
      list: [],
      page: page || 1,
      pageCount: 1,
      total: 0
    };
  },

  async detail(ctx, { id, sourceId }) {
    ctx.log.info('detail', id, sourceId);
    return {
      id,
      sourceId,
      title: '',
      poster: '',
      year: '',
      desc: '',
      playbacks: [
        {
          sourceId: sourceId || 'main',
          sourceName: '主站',
          episodes: [],
          episodes_titles: []
        }
      ]
    };
  },

  async resolvePlayUrl(ctx, { playUrl, sourceId, episodeIndex }) {
    ctx.log.info('resolvePlayUrl', sourceId, episodeIndex, playUrl);
    return {
      url: playUrl,
      type: 'auto',
      headers: {}
    };
  }
};"#;

pub fn build_script_source_key(script_key: &str) -> String {
    format!("script:{}", script_key.trim())
}

pub fn build_script_source_value(script_key: &str, source_id: Option<&str>) -> String {
    let sid = source_id.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("default");
    format!("script:{}:{sid}", script_key.trim())
}

pub fn parse_script_source_value(source: &str) -> Option<(String, String)> {
    let rest = source.strip_prefix("script:")?;
    if let Some((sk, sid)) = rest.split_once(':') {
        let sid_clean = if sid.trim().is_empty() { "default" } else { sid.trim() };
        Some((sk.trim().to_string(), sid_clean.to_string()))
    } else if !rest.trim().is_empty() {
        Some((rest.trim().to_string(), "default".to_string()))
    } else {
        None
    }
}

/// Shared TTL cache across script invocations (mirrors `_runtimeCache` in MoonTVPlus `source-script.ts`).
#[derive(Default)]
struct RuntimeCache {
    entries: HashMap<String, (String, Instant)>,
}

impl RuntimeCache {
    fn get(&mut self, full_key: &str) -> Option<String> {
        let now = Instant::now();
        if let Some((val, exp)) = self.entries.get(full_key) {
            if *exp > now {
                return Some(val.clone());
            }
        }
        self.entries.remove(full_key);
        None
    }

    fn set(&mut self, full_key: String, value: String, ttl_sec: u64) {
        if self.entries.len() > 2000 {
            let now = Instant::now();
            self.entries.retain(|_, (_, exp)| *exp > now);
        }
        let exp = Instant::now() + Duration::from_secs(ttl_sec.clamp(1, 7 * 24 * 3600));
        self.entries.insert(full_key, (value, exp));
    }

    fn del(&mut self, full_key: &str) {
        self.entries.remove(full_key);
    }

    fn clear_all(&mut self) {
        self.entries.clear();
    }

    fn clear_prefix(&mut self, prefix: &str) {
        self.entries.retain(|k, _| !k.starts_with(prefix));
    }
}

struct ParsedHtmlDoc {
    html: Html,
    handles: Vec<NodeId>,
    handle_of: HashMap<NodeId, usize>,
}

impl ParsedHtmlDoc {
    fn new(raw: &str) -> (Self, usize) {
        let html = Html::parse_document(raw);
        let root_id = html.root_element().id();
        let mut handle_of = HashMap::with_capacity(64);
        handle_of.insert(root_id, 0);
        (
            Self {
                html,
                handles: vec![root_id],
                handle_of,
            },
            0,
        )
    }

    #[inline]
    fn intern(&mut self, id: NodeId) -> usize {
        if let Some(&idx) = self.handle_of.get(&id) {
            return idx;
        }
        let idx = self.handles.len();
        self.handles.push(id);
        self.handle_of.insert(id, idx);
        idx
    }

    #[inline]
    fn node_at(&self, idx: usize) -> Option<NodeRef<'_, Node>> {
        let &id = self.handles.get(idx)?;
        self.html.tree.get(id)
    }

    #[inline]
    fn element_at(&self, idx: usize) -> Option<ElementRef<'_>> {
        ElementRef::wrap(self.node_at(idx)?)
    }
}

/// Per-execution HTML DOM arena backed by `scraper::Html` with O(1) `ego_tree::NodeId` handles
/// so JS `ctx.html.load(html)` (cheerio style) never scans the DOM tree linearly.
#[derive(Default)]
struct HtmlArena {
    docs: Vec<ParsedHtmlDoc>,
}

impl HtmlArena {
    fn load(&mut self, html: &str) -> (usize, usize) {
        let id = self.docs.len();
        let (doc, root_idx) = ParsedHtmlDoc::new(html);
        self.docs.push(doc);
        (id, root_idx)
    }

    fn element_at(&self, doc_id: usize, idx: usize) -> Option<ElementRef<'_>> {
        self.docs.get(doc_id)?.element_at(idx)
    }

    fn select(
        &mut self,
        doc_id: usize,
        scope: &[usize],
        selector_str: &str,
    ) -> Result<Vec<usize>, String> {
        let doc = self
            .docs
            .get_mut(doc_id)
            .ok_or_else(|| "HTML 文档句柄无效".to_string())?;
        let sel_clean = selector_str.trim();
        if sel_clean.is_empty() {
            return Ok(Vec::new());
        }
        let selector = Selector::parse(sel_clean)
            .map_err(|e| format!("无效的 CSS 选择器 `{sel_clean}`: {e:?}"))?;

        let mut matched_ids: Vec<NodeId> = Vec::new();
        let mut seen_ids: HashSet<NodeId> = HashSet::new();

        if scope.is_empty() {
            for el in doc.html.select(&selector) {
                let nid = el.id();
                if seen_ids.insert(nid) {
                    matched_ids.push(nid);
                }
            }
        } else {
            for &s_idx in scope {
                let Some(&scope_nid) = doc.handles.get(s_idx) else {
                    continue;
                };
                if let Some(parent) = doc.html.tree.get(scope_nid).and_then(ElementRef::wrap) {
                    for el in parent.select(&selector) {
                        let nid = el.id();
                        if nid != scope_nid && seen_ids.insert(nid) {
                            matched_ids.push(nid);
                        }
                    }
                }
            }
        }

        Ok(matched_ids.into_iter().map(|nid| doc.intern(nid)).collect())
    }

    fn dispatch(&mut self, req_json: &str) -> String {
        let req: JsonValue = match serde_json::from_str(req_json) {
            Ok(v) => v,
            Err(e) => return json!({ "error": format!("html op json error: {e}") }).to_string(),
        };
        let op = req.get("op").and_then(JsonValue::as_str).unwrap_or("");
        let doc_id = req.get("docId").and_then(JsonValue::as_u64).unwrap_or(0) as usize;
        let nodes: Vec<usize> = req
            .get("nodes")
            .and_then(JsonValue::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_u64().map(|n| n as usize))
                    .collect()
            })
            .unwrap_or_default();

        match op {
            "load" => {
                let html = req.get("html").and_then(JsonValue::as_str).unwrap_or("");
                let (id, root_idx) = self.load(html);
                json!({ "docId": id, "root": root_idx }).to_string()
            }
            "select" => {
                let sel = req.get("selector").and_then(JsonValue::as_str).unwrap_or("");
                match self.select(doc_id, &nodes, sel) {
                    Ok(found) => json!({ "nodes": found }).to_string(),
                    Err(e) => json!({ "error": e }).to_string(),
                }
            }
            "text" => {
                let mut acc = String::new();
                if nodes.is_empty() {
                    if let Some(doc) = self.docs.get(doc_id) {
                        for t in doc.html.root_element().text() {
                            acc.push_str(t);
                        }
                    }
                } else {
                    for &idx in &nodes {
                        if let Some(el) = self.element_at(doc_id, idx) {
                            for t in el.text() {
                                acc.push_str(t);
                            }
                        }
                    }
                }
                json!({ "value": acc }).to_string()
            }
            "html" => {
                let val = if let Some(&first) = nodes.first() {
                    self.element_at(doc_id, first).map(|el| el.inner_html())
                } else {
                    self.docs.get(doc_id).map(|d| d.html.root_element().html())
                };
                json!({ "value": val }).to_string()
            }
            "outerHtml" => {
                let val = if let Some(&first) = nodes.first() {
                    self.element_at(doc_id, first).map(|el| el.html())
                } else {
                    self.docs.get(doc_id).map(|d| d.html.root_element().html())
                };
                json!({ "value": val }).to_string()
            }
            "attr" => {
                let name = req.get("name").and_then(JsonValue::as_str).unwrap_or("");
                if name.is_empty() {
                    let all = nodes.first().and_then(|&idx| {
                        self.element_at(doc_id, idx).map(|el| {
                            let mut map = serde_json::Map::new();
                            for (k, v) in el.value().attrs() {
                                map.insert(k.to_string(), JsonValue::String(v.to_string()));
                            }
                            JsonValue::Object(map)
                        })
                    });
                    json!({ "value": all }).to_string()
                } else {
                    let val = nodes.first().and_then(|&idx| {
                        self.element_at(doc_id, idx)
                            .and_then(|el| el.value().attr(name).map(ToString::to_string))
                    });
                    json!({ "value": val }).to_string()
                }
            }
            "tagName" => {
                let val = nodes.first().and_then(|&idx| {
                    self.element_at(doc_id, idx)
                        .map(|el| el.value().name().to_string())
                });
                json!({ "value": val }).to_string()
            }
            "hasClass" => {
                let cls = req.get("name").and_then(JsonValue::as_str).unwrap_or("").trim();
                let found = !cls.is_empty()
                    && nodes.iter().any(|&idx| {
                        self.element_at(doc_id, idx).is_some_and(|el| {
                            el.value()
                                .attr("class")
                                .is_some_and(|c| c.split_whitespace().any(|w| w == cls))
                        })
                    });
                json!({ "value": found }).to_string()
            }
            "is" | "filter" => {
                let sel_str = req.get("selector").and_then(JsonValue::as_str).unwrap_or("");
                let selector = match Selector::parse(sel_str) {
                    Ok(s) => s,
                    Err(e) => return json!({ "error": format!("无效选择器: {e:?}") }).to_string(),
                };
                let matched: Vec<usize> = nodes
                    .into_iter()
                    .filter(|&idx| {
                        self.element_at(doc_id, idx)
                            .is_some_and(|el| selector.matches(&el))
                    })
                    .collect();
                if op == "is" {
                    json!({ "value": !matched.is_empty() }).to_string()
                } else {
                    json!({ "nodes": matched }).to_string()
                }
            }
            "children" => {
                let sel_str = req.get("selector").and_then(JsonValue::as_str).unwrap_or("").trim();
                let selector = if sel_str.is_empty() {
                    None
                } else {
                    match Selector::parse(sel_str) {
                        Ok(s) => Some(s),
                        Err(e) => return json!({ "error": format!("无效选择器: {e:?}") }).to_string(),
                    }
                };
                let Some(doc) = self.docs.get_mut(doc_id) else {
                    return json!({ "nodes": [] }).to_string();
                };
                let mut found_ids = Vec::new();
                let mut seen = HashSet::new();
                for &idx in &nodes {
                    if let Some(el) = doc.element_at(idx) {
                        for child in el.children() {
                            if let Some(cel) = ElementRef::wrap(child) {
                                if selector.as_ref().is_none_or(|s| s.matches(&cel)) {
                                    let nid = cel.id();
                                    if seen.insert(nid) {
                                        found_ids.push(nid);
                                    }
                                }
                            }
                        }
                    }
                }
                let out: Vec<usize> = found_ids.into_iter().map(|nid| doc.intern(nid)).collect();
                json!({ "nodes": out }).to_string()
            }
            "parent" => {
                let Some(doc) = self.docs.get_mut(doc_id) else {
                    return json!({ "nodes": [] }).to_string();
                };
                let mut found_ids = Vec::new();
                let mut seen = HashSet::new();
                for &idx in &nodes {
                    if let Some(el) = doc.element_at(idx) {
                        if let Some(p) = el.parent().and_then(ElementRef::wrap) {
                            let nid = p.id();
                            if seen.insert(nid) {
                                found_ids.push(nid);
                            }
                        }
                    }
                }
                let out: Vec<usize> = found_ids.into_iter().map(|nid| doc.intern(nid)).collect();
                json!({ "nodes": out }).to_string()
            }
            "closest" => {
                let sel_str = req.get("selector").and_then(JsonValue::as_str).unwrap_or("").trim();
                let selector = match Selector::parse(sel_str) {
                    Ok(s) => s,
                    Err(e) => return json!({ "error": format!("无效选择器: {e:?}") }).to_string(),
                };
                let Some(doc) = self.docs.get_mut(doc_id) else {
                    return json!({ "nodes": [] }).to_string();
                };
                let mut found_ids = Vec::new();
                let mut seen = HashSet::new();
                for &idx in &nodes {
                    let mut cur = doc.element_at(idx);
                    while let Some(el) = cur {
                        if selector.matches(&el) {
                            let nid = el.id();
                            if seen.insert(nid) {
                                found_ids.push(nid);
                            }
                            break;
                        }
                        cur = el.parent().and_then(ElementRef::wrap);
                    }
                }
                let out: Vec<usize> = found_ids.into_iter().map(|nid| doc.intern(nid)).collect();
                json!({ "nodes": out }).to_string()
            }
            "next" | "prev" => {
                let sel_str = req.get("selector").and_then(JsonValue::as_str).unwrap_or("").trim();
                let selector = if sel_str.is_empty() {
                    None
                } else {
                    match Selector::parse(sel_str) {
                        Ok(s) => Some(s),
                        Err(e) => return json!({ "error": format!("无效选择器: {e:?}") }).to_string(),
                    }
                };
                let Some(doc) = self.docs.get_mut(doc_id) else {
                    return json!({ "nodes": [] }).to_string();
                };
                let mut found_ids = Vec::new();
                let mut seen = HashSet::new();
                for &idx in &nodes {
                    if let Some(node) = doc.node_at(idx) {
                        let mut sib = if op == "next" {
                            node.next_sibling()
                        } else {
                            node.prev_sibling()
                        };
                        while let Some(s) = sib {
                            if matches!(s.value(), Node::Element(_)) {
                                if let Some(sel_el) = ElementRef::wrap(s) {
                                    if selector.as_ref().is_none_or(|se| se.matches(&sel_el)) {
                                        let nid = sel_el.id();
                                        if seen.insert(nid) {
                                            found_ids.push(nid);
                                        }
                                    }
                                }
                                break;
                            }
                            sib = if op == "next" {
                                s.next_sibling()
                            } else {
                                s.prev_sibling()
                            };
                        }
                    }
                }
                let out: Vec<usize> = found_ids.into_iter().map(|nid| doc.intern(nid)).collect();
                json!({ "nodes": out }).to_string()
            }
            "siblings" => {
                let sel_str = req.get("selector").and_then(JsonValue::as_str).unwrap_or("").trim();
                let selector = if sel_str.is_empty() {
                    None
                } else {
                    match Selector::parse(sel_str) {
                        Ok(s) => Some(s),
                        Err(e) => return json!({ "error": format!("无效选择器: {e:?}") }).to_string(),
                    }
                };
                let Some(doc) = self.docs.get_mut(doc_id) else {
                    return json!({ "nodes": [] }).to_string();
                };
                let mut found_ids = Vec::new();
                let mut seen = HashSet::new();
                for &idx in &nodes {
                    if let Some(el) = doc.element_at(idx) {
                        let self_id = el.id();
                        if let Some(parent) = el.parent() {
                            for child in parent.children() {
                                if child.id() == self_id {
                                    continue;
                                }
                                if let Some(cel) = ElementRef::wrap(child) {
                                    if selector.as_ref().is_none_or(|se| se.matches(&cel)) {
                                        let nid = cel.id();
                                        if seen.insert(nid) {
                                            found_ids.push(nid);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                let out: Vec<usize> = found_ids.into_iter().map(|nid| doc.intern(nid)).collect();
                json!({ "nodes": out }).to_string()
            }
            _ => json!({ "error": format!("未知 HTML 操作: {op}") }).to_string(),
        }
    }
}

/// JS bootstrap injecting cheerio-style `ctx.html.load`, `ctx.fetch`, `ctx.request`, `ctx.cache`,
/// `ctx.log`, `ctx.utils`, `ctx.config`, `ctx.json`, `ctx.runtime`, plus Web-like `URL` / `URLSearchParams` / `atob` / `btoa` / `console`.
const SCRIPT_BOOTSTRAP_JS: &str = include_str!("script_engine_bootstrap.js");

const SOURCES_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_HOOKS_CACHE_ENTRIES: usize = 512;

fn hash_script_code(code: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    code.hash(&mut hasher);
    hasher.finish()
}

type CachedSourcesEntry = (i64, u64, Vec<ScriptSourceDescriptor>, Instant);

pub struct ScriptEngineService {
    http: Client,
    allow_private_fetch: bool,
    cache: Arc<Mutex<RuntimeCache>>,
    hooks_cache: Mutex<HashMap<u64, Vec<String>>>,
    sources_cache: Mutex<HashMap<String, CachedSourcesEntry>>,
}

impl ScriptEngineService {
    pub fn new() -> AppResult<Self> {
        Self::build(false)
    }

    #[cfg(test)]
    fn new_allowing_private_for_test() -> AppResult<Self> {
        Self::build(true)
    }

    fn build(allow_private_fetch: bool) -> AppResult<Self> {
        let http = Client::builder()
            .user_agent(DEFAULT_UA)
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(12)
            .redirect(ssrf_redirect_policy(allow_private_fetch, 6))
            .build()?;
        Ok(Self {
            http,
            allow_private_fetch,
            cache: Arc::new(Mutex::new(RuntimeCache::default())),
            hooks_cache: Mutex::new(HashMap::new()),
            sources_cache: Mutex::new(HashMap::new()),
        })
    }

    pub fn clear_cache_all(&self) {
        self.cache.lock().clear_all();
        self.sources_cache.lock().clear();
    }

    pub fn clear_cache_for_script(&self, script_id: &str) {
        let prefix = format!("source-script-cache:{script_id}:");
        self.cache.lock().clear_prefix(&prefix);
        self.sources_cache.lock().remove(script_id);
    }

    /// Quickly inspect which of the 5 `SOURCE_SCRIPT.md` hooks a script defines (memoized by code hash).
    pub fn detect_hooks(&self, code: &str) -> Vec<String> {
        let code_hash = hash_script_code(code);
        if let Some(cached) = self.hooks_cache.lock().get(&code_hash).cloned() {
            return cached;
        }
        let detected = detect_script_hooks_sync(code);
        let mut guard = self.hooks_cache.lock();
        if guard.len() >= MAX_HOOKS_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(code_hash, detected.clone());
        detected
    }

    /// Execute a hook (`getSources` / `search` / `recommend` / `detail` / `resolvePlayUrl`) inside
    /// a sandboxed QuickJS runtime with hard wall-clock & CPU interrupt timeout protection.
    pub async fn execute_hook(
        &self,
        script: &SourceScriptRecord,
        hook: &str,
        payload: JsonValue,
        config_override: Option<HashMap<String, String>>,
        timeout_ms: Option<u64>,
    ) -> SourceScriptTestResult {
        if !VALID_SCRIPT_HOOKS.contains(&hook) {
            return SourceScriptTestResult {
                ok: false,
                error: Some(format!("不支持的 hook: {hook}")),
                ..Default::default()
            };
        }

        let mut config_map: HashMap<String, String> =
            serde_json::from_str::<HashMap<String, JsonValue>>(&script.config_json)
                .unwrap_or_default()
                .into_iter()
                .filter_map(|(k, v)| match v {
                    JsonValue::String(s) => Some((k, s)),
                    JsonValue::Number(n) => Some((k, n.to_string())),
                    JsonValue::Bool(b) => Some((k, b.to_string())),
                    _ => None,
                })
                .collect();
        if let Some(ov) = config_override {
            config_map.extend(ov);
        }

        let http = self.http.clone();
        let allow_private_fetch = self.allow_private_fetch;
        let cache = self.cache.clone();
        let handle = tokio::runtime::Handle::current();
        let script_owned = script.clone();
        let hook_owned = hook.to_string();
        let budget_ms = timeout_ms.unwrap_or(DEFAULT_SCRIPT_TIMEOUT_MS).clamp(100, 60_000);

        tokio::task::spawn_blocking(move || {
            execute_hook_sync(
                &script_owned,
                &hook_owned,
                payload,
                config_map,
                http,
                allow_private_fetch,
                cache,
                handle,
                budget_ms,
            )
        })
        .await
        .unwrap_or_else(|e| SourceScriptTestResult {
            ok: false,
            error: Some(format!("脚本执行线程异常: {e}")),
            ..Default::default()
        })
    }

    pub async fn get_sources(
        &self,
        script: &SourceScriptRecord,
    ) -> AppResult<Vec<ScriptSourceDescriptor>> {
        let code_hash = hash_script_code(&script.code);
        let now = Instant::now();
        if let Some((upd, h, list, exp)) = self.sources_cache.lock().get(&script.id) {
            if *upd == script.updated_at && *h == code_hash && *exp > now {
                return Ok(list.clone());
            }
        }
        let res = self.execute_hook(script, "getSources", json!({}), None, None).await;
        if !res.ok {
            return Err(AppError::msg(
                res.error.unwrap_or_else(|| "getSources 执行失败".to_string()),
            ));
        }
        let parsed = normalize_script_sources(res.result.as_ref());
        let mut guard = self.sources_cache.lock();
        if guard.len() > 256 {
            let cutoff = Instant::now();
            guard.retain(|_, (_, _, _, exp)| *exp > cutoff);
        }
        guard.insert(
            script.id.clone(),
            (
                script.updated_at,
                code_hash,
                parsed.clone(),
                Instant::now() + SOURCES_CACHE_TTL,
            ),
        );
        Ok(parsed)
    }

    pub async fn search(
        &self,
        script: &SourceScriptRecord,
        keyword: &str,
        page: usize,
        source_id: Option<&str>,
    ) -> AppResult<CmsPagedResult> {
        let sources = self
            .get_sources(script)
            .await
            .unwrap_or_else(|_| vec![ScriptSourceDescriptor {
                id: "default".to_string(),
                name: "默认源".to_string(),
            }]);
        let sid = source_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| sources.first().map(|s| s.id.as_str()))
            .unwrap_or("default");
        let sname = sources
            .iter()
            .find(|s| s.id == sid)
            .map(|s| s.name.as_str())
            .unwrap_or(sid);

        let res = self
            .execute_hook(
                script,
                "search",
                json!({
                    "keyword": keyword,
                    "page": page.max(1),
                    "sourceId": sid,
                }),
                None,
                None,
            )
            .await;
        if !res.ok {
            return Err(AppError::msg(
                res.error.unwrap_or_else(|| "脚本搜索失败".to_string()),
            ));
        }
        Ok(normalize_script_video_page(
            script,
            res.result.as_ref(),
            &sources,
            sid,
            Some(sname),
            page.max(1),
        ))
    }

    pub async fn recommend(
        &self,
        script: &SourceScriptRecord,
        page: usize,
    ) -> AppResult<CmsPagedResult> {
        let sources = self.get_sources(script).await.unwrap_or_default();
        let default_sid = sources
            .first()
            .map(|s| s.id.as_str())
            .unwrap_or("default");
        let res = self
            .execute_hook(
                script,
                "recommend",
                json!({ "page": page.max(1) }),
                None,
                None,
            )
            .await;
        if !res.ok {
            return Err(AppError::msg(
                res.error.unwrap_or_else(|| "获取脚本推荐失败".to_string()),
            ));
        }
        Ok(normalize_script_video_page(
            script,
            res.result.as_ref(),
            &sources,
            default_sid,
            None,
            page.max(1),
        ))
    }

    pub async fn get_detail_session(
        &self,
        script: &SourceScriptRecord,
        detail_id: &str,
        source_id: Option<&str>,
    ) -> AppResult<UnifiedPlaySession> {
        let sources = self.get_sources(script).await.unwrap_or_default();
        let sid = source_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| sources.first().map(|s| s.id.as_str()))
            .unwrap_or("default");
        let sname = sources
            .iter()
            .find(|s| s.id == sid)
            .map(|s| s.name.as_str())
            .unwrap_or(sid);

        let res = self
            .execute_hook(
                script,
                "detail",
                json!({ "id": detail_id, "sourceId": sid }),
                None,
                None,
            )
            .await;
        if !res.ok {
            return Err(AppError::msg(
                res.error.unwrap_or_else(|| "获取脚本详情失败".to_string()),
            ));
        }
        let val = res.result.unwrap_or_else(|| json!({}));
        Ok(script_detail_to_unified_session(
            script, sid, sname, detail_id, &val,
        ))
    }

    pub async fn resolve_play_url(
        &self,
        script: &SourceScriptRecord,
        play_url: &str,
        source_id: &str,
        episode_index: usize,
    ) -> AppResult<ScriptResolvedPlayUrl> {
        let hooks = self.detect_hooks(&script.code);
        if !hooks.iter().any(|h| h == "resolvePlayUrl") {
            return Ok(ScriptResolvedPlayUrl {
                url: play_url.to_string(),
                media_type: "auto".to_string(),
                headers: HashMap::new(),
            });
        }
        let res = self
            .execute_hook(
                script,
                "resolvePlayUrl",
                json!({
                    "playUrl": play_url,
                    "sourceId": source_id,
                    "episodeIndex": episode_index,
                }),
                None,
                None,
            )
            .await;
        if !res.ok {
            return Err(AppError::msg(
                res.error.unwrap_or_else(|| "解析脚本播放地址失败".to_string()),
            ));
        }
        let val = res.result.unwrap_or_else(|| json!({}));
        let resolved_url = val
            .get("url")
            .and_then(JsonValue::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(play_url)
            .to_string();
        let media_type = val
            .get("type")
            .and_then(JsonValue::as_str)
            .unwrap_or("auto")
            .to_string();
        let mut headers = HashMap::new();
        if let Some(obj) = val.get("headers").and_then(JsonValue::as_object) {
            for (k, v) in obj {
                if let Some(s) = v.as_str() {
                    headers.insert(k.clone(), s.to_string());
                }
            }
        }
        Ok(ScriptResolvedPlayUrl {
            url: resolved_url,
            media_type,
            headers,
        })
    }
}

/// Fast sandboxed inspection of defined hook names on a script factory output.
pub fn detect_script_hooks_sync(code: &str) -> Vec<String> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(rt) = Runtime::new() else {
        return Vec::new();
    };
    rt.set_memory_limit(16 * 1024 * 1024);
    rt.set_max_stack_size(1024 * 1024);
    let deadline = Instant::now() + Duration::from_millis(250);
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() >= deadline)));

    let Ok(ctx) = Context::full(&rt) else {
        return Vec::new();
    };
    ctx.with(|ctx| {
        let code_json = serde_json::to_string(trimmed).unwrap_or_else(|_| "\"\"".into());
        let probe = format!(
            r#"(function() {{
                var code = {code_json};
                var fn = new Function('"use strict";\n' + code);
                var obj = fn();
                if (!obj || typeof obj !== 'object') return '[]';
                var names = ['getSources','search','recommend','detail','resolvePlayUrl'];
                return JSON.stringify(names.filter(function(n) {{ return typeof obj[n] === 'function'; }}));
            }})()"#
        );
        match ctx.eval::<String, _>(probe) {
            Ok(s) => serde_json::from_str::<Vec<String>>(&s).unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    })
}

fn format_caught_error<'js>(
    err: CaughtError<'js>,
    timed_out: bool,
    timeout_ms: u64,
) -> (String, Option<String>) {
    if timed_out {
        return (format!("执行超时 ({timeout_ms}ms)"), None);
    }
    match err {
        CaughtError::Exception(ex) => {
            let msg = ex
                .message()
                .unwrap_or_else(|| format!("{ex:?}"));
            let stack = ex.stack().filter(|s| !s.trim().is_empty());
            if msg.contains("interrupted") {
                (format!("执行超时 ({timeout_ms}ms)"), stack)
            } else {
                (msg, stack)
            }
        }
        CaughtError::Value(v) => {
            let s = v
                .as_string()
                .and_then(|st| st.to_string().ok())
                .unwrap_or_else(|| format!("{v:?}"));
            (s, None)
        }
        CaughtError::Error(e) => {
            let s = e.to_string();
            if s.contains("interrupted") {
                (format!("执行超时 ({timeout_ms}ms)"), None)
            } else {
                (s, None)
            }
        }
    }
}

type ScriptExecOutcome = Result<(Option<JsonValue>, Option<JsonValue>), (String, Option<String>)>;

#[allow(clippy::too_many_arguments)]
fn execute_hook_sync(
    script: &SourceScriptRecord,
    hook_name: &str,
    payload: JsonValue,
    config_map: HashMap<String, String>,
    http: Client,
    allow_private_fetch: bool,
    cache: Arc<Mutex<RuntimeCache>>,
    tokio_handle: tokio::runtime::Handle,
    timeout_ms: u64,
) -> SourceScriptTestResult {
    let started = Instant::now();
    let deadline = started + Duration::from_millis(timeout_ms);
    let timed_out = Arc::new(AtomicBool::new(false));
    let logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let arena = Rc::new(RefCell::new(HtmlArena::default()));

    let rt = match Runtime::new() {
        Ok(r) => r,
        Err(e) => {
            return SourceScriptTestResult {
                ok: false,
                duration_ms: started.elapsed().as_millis() as u64,
                error: Some(format!("初始化 JS 引擎失败: {e}")),
                ..Default::default()
            };
        }
    };
    rt.set_memory_limit(MAX_SCRIPT_MEMORY_BYTES);
    rt.set_max_stack_size(MAX_SCRIPT_STACK_BYTES);
    let to_flag = timed_out.clone();
    rt.set_interrupt_handler(Some(Box::new(move || {
        if Instant::now() >= deadline {
            to_flag.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    })));

    let context = match Context::full(&rt) {
        Ok(c) => c,
        Err(e) => {
            return SourceScriptTestResult {
                ok: false,
                duration_ms: started.elapsed().as_millis() as u64,
                error: Some(format!("创建 JS 上下文失败: {e}")),
                ..Default::default()
            };
        }
    };

    let cache_prefix = format!("source-script-cache:{}:", script.id);
    let exec_res: ScriptExecOutcome =
        context.with(|ctx| {
            let globals = ctx.globals();

            // __host_log(level, text)
            let logs_ref = logs.clone();
            let log_fn = Function::new(ctx.clone(), move |level: String, text: String| {
                let mut g = logs_ref.lock();
                g.push(format!("[{level}] {text}"));
                if g.len() > MAX_LOG_LINES {
                    g.remove(0);
                }
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_log", log_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            // __host_b64_encode / __host_b64_decode / __host_b64_to_bytes
            let b64_enc = Function::new(ctx.clone(), |s: String| BASE64_STD.encode(s.as_bytes()))
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_b64_encode", b64_enc)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let b64_dec = Function::new(ctx.clone(), |s: String| {
                let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
                BASE64_STD
                    .decode(clean.as_bytes())
                    .map(|b| String::from_utf8_lossy(&b).into_owned())
                    .unwrap_or_default()
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_b64_decode", b64_dec)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let b64_bytes = Function::new(ctx.clone(), |s: String| {
                BASE64_STD
                    .decode(s.as_bytes())
                    .unwrap_or_default()
                    .into_iter()
                    .map(|b| b as u32)
                    .collect::<Vec<u32>>()
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_b64_to_bytes", b64_bytes)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            // URL helpers
            let parse_url_fn = Function::new(ctx.clone(), |input: String, base: String| {
                let parsed = if base.trim().is_empty() {
                    Url::parse(&input)
                } else {
                    Url::parse(&base).and_then(|b| b.join(&input))
                };
                match parsed {
                    Ok(u) => {
                        let port = u.port().map(|p| p.to_string()).unwrap_or_default();
                        let hostname = u.host_str().unwrap_or("").to_string();
                        let host = if port.is_empty() {
                            hostname.clone()
                        } else {
                            format!("{hostname}:{port}")
                        };
                        let origin = format!("{}://{host}", u.scheme());
                        json!({
                            "protocol": format!("{}:", u.scheme()),
                            "hostname": hostname,
                            "host": host,
                            "port": port,
                            "origin": origin,
                            "pathname": u.path(),
                            "search": u.query().map(|q| format!("?{q}")).unwrap_or_default(),
                            "hash": u.fragment().map(|f| format!("#{f}")).unwrap_or_default(),
                        })
                        .to_string()
                    }
                    Err(e) => json!({ "error": format!("Invalid URL: {e}") }).to_string(),
                }
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_parse_url", parse_url_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let build_url_fn = Function::new(ctx.clone(), |base: String, query_json: String| {
                let mut u = match Url::parse(&base) {
                    Ok(u) => u,
                    Err(e) => return json!({ "error": format!("无效 URL: {e}") }).to_string(),
                };
                if let Ok(JsonValue::Object(map)) = serde_json::from_str::<JsonValue>(&query_json) {
                    // Replace matching keys preserving order
                    let mut existing: Vec<(String, String)> = u
                        .query_pairs()
                        .map(|(k, v)| (k.into_owned(), v.into_owned()))
                        .collect();
                    for (k, v) in map {
                        if v.is_null() {
                            continue;
                        }
                        let vs = match v {
                            JsonValue::String(s) => s,
                            JsonValue::Number(n) => n.to_string(),
                            JsonValue::Bool(b) => b.to_string(),
                            other => other.to_string(),
                        };
                        if let Some(pair) = existing.iter_mut().find(|(ek, _)| ek == &k) {
                            pair.1 = vs;
                        } else {
                            existing.push((k, vs));
                        }
                    }
                    u.query_pairs_mut().clear().extend_pairs(existing);
                }
                json!({ "url": u.to_string() }).to_string()
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_build_url", build_url_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let join_url_fn = Function::new(ctx.clone(), |base: String, path: String| {
                match Url::parse(&base).and_then(|b| b.join(&path)) {
                    Ok(u) => json!({ "url": u.to_string() }).to_string(),
                    Err(e) => json!({ "error": format!("拼接 URL 失败: {e}") }).to_string(),
                }
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_join_url", join_url_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let ua_fn = Function::new(ctx.clone(), || DEFAULT_UA.to_string())
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_random_ua", ua_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let to_sleep = timed_out.clone();
            let sleep_fn = Function::new(ctx.clone(), move |ms: f64| -> String {
                let req_ms = ms.max(0.0).min(timeout_ms as f64) as u64;
                let rem = deadline.saturating_duration_since(Instant::now());
                if rem.is_zero() {
                    to_sleep.store(true, Ordering::SeqCst);
                    return format!("执行超时 ({timeout_ms}ms)");
                }
                let actual = Duration::from_millis(req_ms).min(rem);
                std::thread::sleep(actual);
                if Instant::now() >= deadline {
                    to_sleep.store(true, Ordering::SeqCst);
                    return format!("执行超时 ({timeout_ms}ms)");
                }
                String::new()
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_sleep", sleep_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            // Cache helpers
            let c_get = cache.clone();
            let p_get = cache_prefix.clone();
            let cache_get_fn = Function::new(ctx.clone(), move |key: String| {
                match c_get.lock().get(&format!("{p_get}{key}")) {
                    Some(v) => json!({ "found": true, "value": v }).to_string(),
                    None => json!({ "found": false }).to_string(),
                }
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_cache_get", cache_get_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let c_set = cache.clone();
            let p_set = cache_prefix.clone();
            let cache_set_fn = Function::new(ctx.clone(), move |key: String, val: String, ttl: f64| {
                let sec = if ttl.is_finite() && ttl > 0.0 {
                    ttl as u64
                } else {
                    300
                };
                c_set.lock().set(format!("{p_set}{key}"), val, sec);
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_cache_set", cache_set_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            let c_del = cache.clone();
            let p_del = cache_prefix.clone();
            let cache_del_fn = Function::new(ctx.clone(), move |key: String| {
                c_del.lock().del(&format!("{p_del}{key}"));
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_cache_del", cache_del_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            // HTML DOM arena (cheerio backend)
            let arena_ref = arena.clone();
            let html_fn = Function::new(ctx.clone(), move |req_json: String| {
                arena_ref.borrow_mut().dispatch(&req_json)
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_html", html_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            // HTTP fetch bridge (runs on Tokio runtime with remaining deadline budget + SSRF guard)
            let http_ref = http.clone();
            let handle_ref = tokio_handle.clone();
            let to_fetch = timed_out.clone();
            let fetch_fn = Function::new(ctx.clone(), move |req_json: String| -> String {
                let rem = deadline.saturating_duration_since(Instant::now());
                if rem.is_zero() {
                    to_fetch.store(true, Ordering::SeqCst);
                    return json!({ "error": format!("执行超时 ({timeout_ms}ms)") }).to_string();
                }
                let opts: JsonValue = match serde_json::from_str(&req_json) {
                    Ok(v) => v,
                    Err(e) => return json!({ "error": format!("fetch 参数错误: {e}") }).to_string(),
                };
                let raw_url = opts.get("url").and_then(JsonValue::as_str).unwrap_or("").trim();
                let mut url = match parse_proxy_url(raw_url, allow_private_fetch) {
                    Ok(u) => u,
                    Err(e) => return json!({ "error": e.to_string() }).to_string(),
                };
                if let Some(qobj) = opts.get("query").and_then(JsonValue::as_object) {
                    let mut pairs: Vec<(String, String)> = url
                        .query_pairs()
                        .map(|(k, v)| (k.into_owned(), v.into_owned()))
                        .collect();
                    for (k, v) in qobj {
                        if v.is_null() {
                            continue;
                        }
                        let vs = match v {
                            JsonValue::String(s) => s.clone(),
                            JsonValue::Number(n) => n.to_string(),
                            JsonValue::Bool(b) => b.to_string(),
                            other => other.to_string(),
                        };
                        if let Some(ex) = pairs.iter_mut().find(|(ek, _)| ek == k) {
                            ex.1 = vs;
                        } else {
                            pairs.push((k.clone(), vs));
                        }
                    }
                    url.query_pairs_mut().clear().extend_pairs(pairs);
                }

                let method_str = opts
                    .get("method")
                    .and_then(JsonValue::as_str)
                    .unwrap_or("GET")
                    .to_ascii_uppercase();
                let method = match reqwest::Method::from_bytes(method_str.as_bytes()) {
                    Ok(m) => m,
                    Err(_) => return json!({ "error": format!("无效 HTTP 方法: {method_str}") }).to_string(),
                };
                let req_timeout = opts
                    .get("timeoutMs")
                    .and_then(JsonValue::as_u64)
                    .map(Duration::from_millis)
                    .map(|d| d.min(rem))
                    .unwrap_or(rem);

                let mut rb = http_ref.request(method, url.clone()).timeout(req_timeout);
                let mut has_content_type = false;
                if let Some(hobj) = opts.get("headers").and_then(JsonValue::as_object) {
                    for (k, v) in hobj {
                        let lower = k.trim().to_ascii_lowercase();
                        if is_forbidden_override_header(&lower) {
                            continue;
                        }
                        if let Some(clean_val) = v.as_str().and_then(sanitize_header_value) {
                            if lower == "content-type" {
                                has_content_type = true;
                            }
                            rb = rb.header(k.trim(), clean_val);
                        }
                    }
                }
                if let Some(jbody) = opts.get("json") {
                    if !jbody.is_null() {
                        if !has_content_type {
                            rb = rb.header(reqwest::header::CONTENT_TYPE, "application/json");
                        }
                        if let Ok(s) = serde_json::to_string(jbody) {
                            rb = rb.body(s);
                        }
                    }
                } else if let Some(bstr) = opts.get("body").and_then(JsonValue::as_str) {
                    rb = rb.body(bstr.to_string());
                }

                let result = handle_ref.block_on(async move {
                    let resp = rb.send().await.map_err(|e| e.to_string())?;
                    let status = resp.status();
                    let final_url = resp.url().to_string();
                    let mut resp_headers = serde_json::Map::new();
                    for (k, v) in resp.headers() {
                        if let Ok(s) = v.to_str() {
                            resp_headers.insert(
                                k.as_str().to_ascii_lowercase(),
                                JsonValue::String(s.to_string()),
                            );
                        }
                    }
                    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
                    if bytes.len() > MAX_FETCH_RESPONSE_BYTES {
                        return Err(format!("响应体超过 {} MiB 限制", MAX_FETCH_RESPONSE_BYTES / 1024 / 1024));
                    }
                    let text = String::from_utf8_lossy(&bytes).into_owned();
                    let b64 = BASE64_STD.encode(&bytes);
                    Ok::<JsonValue, String>(json!({
                        "status": status.as_u16(),
                        "ok": status.is_success(),
                        "url": final_url,
                        "headers": resp_headers,
                        "bodyText": text,
                        "bodyBase64": b64,
                    }))
                });

                match result {
                    Ok(v) => v.to_string(),
                    Err(e) => json!({ "error": format!("网络请求失败: {e}") }).to_string(),
                }
            })
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms))?;
            globals
                .set("__host_fetch", fetch_fn)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, false, timeout_ms))?;

            // Load JS bootstrap
            ctx.eval::<(), _>(SCRIPT_BOOTSTRAP_JS)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, timed_out.load(Ordering::SeqCst), timeout_ms))?;

            // Compile & invoke target hook inside an async IIFE returning a JSON-serialized envelope
            let code_json = serde_json::to_string(&script.code).unwrap_or_else(|_| "\"\"".into());
            let hook_json = serde_json::to_string(hook_name).unwrap_or_else(|_| "\"\"".into());
            let payload_json = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into());
            let cfg_json = serde_json::to_string(&config_map).unwrap_or_else(|_| "{}".into());
            let runtime_json = serde_json::to_string(&json!({
                "scriptId": script.id,
                "sourceKey": script.key,
                "sourceName": script.name,
                "version": script.version,
            }))
            .unwrap_or_else(|_| "{}".into());

            let runner = format!(
                r#"(async function() {{
                    var __code = {code_json};
                    var __hookName = {hook_json};
                    var __payload = {payload_json};
                    var __cfg = {cfg_json};
                    var __runtime = {runtime_json};
                    var __factory = new Function('"use strict";\n' + __code);
                    var __compiled = __factory();
                    if (!__compiled || typeof __compiled !== 'object') {{
                        throw new Error('脚本必须返回对象');
                    }}
                    var __hook = __compiled[__hookName];
                    if (typeof __hook !== 'function') {{
                        throw new Error('脚本未实现 ' + __hookName + ' hook');
                    }}
                    var __ctx = globalThis.__buildScriptCtx(__cfg, __runtime);
                    var __out = await __hook(__ctx, __payload);
                    return JSON.stringify({{
                        meta: __compiled.meta !== undefined ? __compiled.meta : null,
                        result: __out !== undefined ? __out : null
                    }});
                }})()"#
            );

            let promise: Promise<'_> = ctx
                .eval(runner)
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, timed_out.load(Ordering::SeqCst), timeout_ms))?;

            let envelope_str: String = promise
                .finish()
                .catch(&ctx)
                .map_err(|e| format_caught_error(e, timed_out.load(Ordering::SeqCst), timeout_ms))?;

            let parsed: JsonValue = serde_json::from_str(&envelope_str)
                .map_err(|e| (format!("脚本返回值无法序列化为 JSON: {e}"), None))?;
            let meta = parsed.get("meta").filter(|v| !v.is_null()).cloned();
            let result = parsed.get("result").cloned();
            Ok((meta, result))
        });

    let collected_logs = logs.lock().clone();
    let duration_ms = started.elapsed().as_millis() as u64;

    match exec_res {
        Ok((meta, result)) => SourceScriptTestResult {
            ok: true,
            duration_ms,
            logs: collected_logs,
            meta,
            result,
            error: None,
            stack: None,
        },
        Err((err_msg, stack)) => SourceScriptTestResult {
            ok: false,
            duration_ms,
            logs: collected_logs,
            meta: None,
            result: None,
            error: Some(err_msg),
            stack,
        },
    }
}

/// Execute user-provided `CustomAdFilterCode` (`filterAdsFromM3U8(type, m3u8Content)`) inside an
/// isolated QuickJS sandbox with no network access and strict CPU/memory limits (T1.10).
pub fn run_custom_ad_filter_js(
    js_code: &str,
    source_key: &str,
    m3u8_content: &str,
    timeout_ms: u64,
) -> Result<(String, Vec<String>), (String, Vec<String>)> {
    let logs: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let rt = Runtime::new().map_err(|e| (format!("JS 引擎初始化失败: {e}"), vec![]))?;
    rt.set_memory_limit(32 * 1024 * 1024);
    rt.set_max_stack_size(1024 * 1024);
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(100, 10_000));
    let timed_out = Arc::new(AtomicBool::new(false));
    let to_flag = timed_out.clone();
    rt.set_interrupt_handler(Some(Box::new(move || {
        if Instant::now() >= deadline {
            to_flag.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    })));

    let context = Context::full(&rt).map_err(|e| (format!("JS 上下文创建失败: {e}"), vec![]))?;
    let res = context.with(|ctx| {
        let globals = ctx.globals();
        let logs_ref = logs.clone();
        let log_fn = Function::new(ctx.clone(), move |level: String, text: String| {
            let mut g = logs_ref.lock();
            if g.len() < 100 {
                g.push(format!("[{level}] {text}"));
            }
        })
        .catch(&ctx)
        .map_err(|e| format_caught_error(e, false, timeout_ms).0)?;
        globals
            .set("__ad_log", log_fn)
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, false, timeout_ms).0)?;

        let code_json = serde_json::to_string(js_code).unwrap_or_else(|_| "\"\"".into());
        let type_json = serde_json::to_string(source_key).unwrap_or_else(|_| "\"\"".into());
        let content_json = serde_json::to_string(m3u8_content).unwrap_or_else(|_| "\"\"".into());
        let runner = format!(
            r#"(function() {{
                globalThis.console = {{
                    log: function() {{ __ad_log('info', Array.prototype.slice.call(arguments).join(' ')); }},
                    info: function() {{ __ad_log('info', Array.prototype.slice.call(arguments).join(' ')); }},
                    warn: function() {{ __ad_log('warn', Array.prototype.slice.call(arguments).join(' ')); }},
                    error: function() {{ __ad_log('error', Array.prototype.slice.call(arguments).join(' ')); }},
                }};
                var __fn = new Function('type', 'm3u8Content', {code_json} + '\nif (typeof filterAdsFromM3U8 !== "function") throw new Error("必须定义 filterAdsFromM3U8(type, m3u8Content) 函数");\nreturn filterAdsFromM3U8(type, m3u8Content);');
                var __out = __fn({type_json}, {content_json});
                if (typeof __out !== 'string') {{
                    throw new Error('filterAdsFromM3U8 必须返回字符串');
                }}
                return __out;
            }})()"#
        );

        let val: JsValue<'_> = ctx
            .eval(runner)
            .catch(&ctx)
            .map_err(|e| format_caught_error(e, timed_out.load(Ordering::SeqCst), timeout_ms).0)?;
        val.as_string()
            .and_then(|s| s.to_string().ok())
            .ok_or_else(|| "filterAdsFromM3U8 返回值不是字符串".to_string())
    });

    let collected = logs.lock().clone();
    match res {
        Ok(filtered) => Ok((filtered, collected)),
        Err(msg) => Err((msg, collected)),
    }
}

pub fn normalize_script_sources(val: Option<&JsonValue>) -> Vec<ScriptSourceDescriptor> {
    let Some(arr) = val.and_then(JsonValue::as_array) else {
        return vec![ScriptSourceDescriptor {
            id: "default".to_string(),
            name: "默认源".to_string(),
        }];
    };
    let out: Vec<ScriptSourceDescriptor> = arr
        .iter()
        .filter_map(|item| {
            let id = match item.get("id") {
                Some(JsonValue::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
                Some(JsonValue::Number(n)) => n.to_string(),
                _ => return None,
            };
            let name = item
                .get("name")
                .and_then(JsonValue::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| id.clone());
            Some(ScriptSourceDescriptor { id, name })
        })
        .collect();
    if out.is_empty() {
        vec![ScriptSourceDescriptor {
            id: "default".to_string(),
            name: "默认源".to_string(),
        }]
    } else {
        out
    }
}

fn jstr(v: Option<&JsonValue>) -> String {
    match v {
        Some(JsonValue::String(s)) => s.trim().to_string(),
        Some(JsonValue::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn normalize_script_video_page(
    script: &SourceScriptRecord,
    result: Option<&JsonValue>,
    sources: &[ScriptSourceDescriptor],
    fallback_source_id: &str,
    forced_source_name: Option<&str>,
    requested_page: usize,
) -> CmsPagedResult {
    let source_map: HashMap<&str, &str> = sources
        .iter()
        .map(|s| (s.id.as_str(), s.name.as_str()))
        .collect();
    let list = result
        .and_then(|r| r.get("list"))
        .and_then(JsonValue::as_array)
        .cloned()
        .unwrap_or_default();

    let mut results = Vec::new();
    for item in list {
        let id = jstr(item.get("id"));
        let title = jstr(item.get("title"));
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let sid = {
            let raw = jstr(
                item.get("sourceId")
                    .or_else(|| item.get("source_id"))
                    .or_else(|| item.get("source")),
            );
            if raw.is_empty() {
                fallback_source_id.to_string()
            } else {
                raw
            }
        };
        let sname = forced_source_name.map(ToString::to_string).unwrap_or_else(|| {
            let raw = jstr(item.get("sourceName").or_else(|| item.get("source_name")));
            if !raw.is_empty() {
                raw
            } else {
                source_map
                    .get(sid.as_str())
                    .copied()
                    .unwrap_or(sid.as_str())
                    .to_string()
            }
        });
        let ep_count = item
            .get("episodes")
            .and_then(JsonValue::as_array)
            .map(Vec::len)
            .unwrap_or(0);
        let rating = item
            .get("rating")
            .and_then(|v| match v {
                JsonValue::Number(n) => n.as_f64(),
                JsonValue::String(s) => s.trim().parse::<f64>().ok(),
                _ => None,
            })
            .filter(|f| f.is_finite() && *f > 0.0);

        results.push(CmsVideoItem {
            id,
            title,
            poster: jstr(item.get("poster").or_else(|| item.get("pic"))),
            year: jstr(item.get("year")),
            desc: jstr(item.get("desc")),
            type_name: jstr(item.get("type_name").or_else(|| item.get("typeName"))),
            vod_class: jstr(item.get("class")),
            vod_remarks: jstr(item.get("vod_remarks").or_else(|| item.get("remarks"))),
            vod_total: item.get("vod_total").and_then(JsonValue::as_i64),
            douban_id: item
                .get("douban_id")
                .and_then(JsonValue::as_i64)
                .filter(|d| *d > 0),
            rating,
            source: build_script_source_value(&script.key, Some(&sid)),
            source_name: if sname == script.name || sname == "default" {
                script.name.clone()
            } else {
                format!("{} / {sname}", script.name)
            },
            source_kind: "script".to_string(),
            proxy_mode: false,
            episode_count: ep_count,
            play_groups: Vec::new(),
            episodes: Vec::new(),
            episodes_titles: Vec::new(),
        });
    }

    let page = result
        .and_then(|r| r.get("page"))
        .and_then(JsonValue::as_u64)
        .map(|n| n as usize)
        .filter(|n| *n > 0)
        .unwrap_or(requested_page);
    let page_count = result
        .and_then(|r| r.get("pageCount").or_else(|| r.get("pagecount")))
        .and_then(JsonValue::as_u64)
        .map(|n| n as usize)
        .unwrap_or(if results.is_empty() { 0 } else { 1 });
    let total = result
        .and_then(|r| r.get("total"))
        .and_then(JsonValue::as_u64)
        .map(|n| n as usize)
        .unwrap_or(results.len());

    CmsPagedResult {
        categories: Vec::new(),
        results,
        total,
        page,
        page_count,
    }
}

/// Convert `detail` hook result into `UnifiedPlaySession`, preserving `playbacks` as multi-line
/// `MediaPlayLine`s and exact `needResolve` semantics (`needResolve: false` plays URL directly!).
pub fn script_detail_to_unified_session(
    script: &SourceScriptRecord,
    default_source_id: &str,
    default_source_name: &str,
    detail_id: &str,
    result: &JsonValue,
) -> UnifiedPlaySession {
    let playbacks: Vec<JsonValue> = result
        .get("playbacks")
        .and_then(JsonValue::as_array)
        .cloned()
        .unwrap_or_else(|| {
            vec![json!({
                "sourceId": default_source_id,
                "sourceName": default_source_name,
                "episodes": result.get("episodes").cloned().unwrap_or_else(|| json!([])),
                "episodes_titles": result.get("episodes_titles").cloned().unwrap_or_else(|| json!([])),
            })]
        });

    let mut lines = Vec::new();
    for (p_idx, pb) in playbacks.iter().enumerate() {
        let pb_sid = {
            let s = jstr(pb.get("sourceId").or_else(|| pb.get("source_id")));
            if s.is_empty() {
                default_source_id.to_string()
            } else {
                s
            }
        };
        let pb_name = {
            let s = jstr(pb.get("sourceName").or_else(|| pb.get("source_name")));
            if s.is_empty() {
                if pb_sid == default_source_id {
                    default_source_name.to_string()
                } else {
                    pb_sid.clone()
                }
            } else {
                s
            }
        };
        let titles: Vec<String> = pb
            .get("episodes_titles")
            .and_then(JsonValue::as_array)
            .map(|a| a.iter().map(|v| jstr(Some(v))).collect())
            .unwrap_or_default();
        let raw_eps = pb
            .get("episodes")
            .and_then(JsonValue::as_array)
            .cloned()
            .unwrap_or_default();

        let mut episodes = Vec::new();
        for (e_idx, ep) in raw_eps.iter().enumerate() {
            let (raw_play_url, need_resolve, obj_title) = match ep {
                JsonValue::String(s) => (s.trim().to_string(), true, None),
                JsonValue::Object(map) => {
                    let u = jstr(map.get("playUrl").or_else(|| map.get("url")));
                    let nr = map
                        .get("needResolve")
                        .and_then(JsonValue::as_bool)
                        .unwrap_or(true);
                    let t = map
                        .get("title")
                        .or_else(|| map.get("name"))
                        .and_then(JsonValue::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    (u, nr, t)
                }
                _ => continue,
            };
            if raw_play_url.is_empty() {
                continue;
            }
            let ep_title = obj_title
                .or_else(|| titles.get(e_idx).filter(|s| !s.is_empty()).cloned())
                .unwrap_or_else(|| format!("第{}集", e_idx + 1));
            let parsed = parse_video_filename(&ep_title);
            let mut tags = parsed.quality_tags;
            if !need_resolve {
                tags.push("直出".to_string());
            }
            episodes.push(MediaEpisodeItem {
                id: format!("p{p_idx}-ep{e_idx}"),
                name: ep_title.clone(),
                display_title: ep_title,
                url: Some(raw_play_url.clone()),
                size: None,
                season: parsed.season,
                episode: parsed.episode.or(Some((e_idx + 1) as u32)),
                is_ova: parsed.is_ova,
                quality_tags: tags,
                headers: None,
                proxy_mode: "auto".to_string(),
                need_resolve,
                raw_fid: Some(raw_play_url),
                folder_path: Some(pb_sid.clone()),
            });
        }

        if !episodes.is_empty() {
            lines.push(MediaPlayLine {
                id: if p_idx == 0 {
                    format!("pb:{pb_sid}")
                } else {
                    format!("pb:{pb_sid}:{p_idx}")
                },
                name: pb_name,
                source_key: Some(build_script_source_value(&script.key, Some(&pb_sid))),
                episodes,
                headers: None,
                remarks: pb_sid,
            });
        }
    }

    let source_val = build_script_source_value(&script.key, Some(default_source_id));
    let title = {
        let t = jstr(result.get("title"));
        if t.is_empty() {
            detail_id.to_string()
        } else {
            t
        }
    };
    let active_line_id = lines
        .first()
        .map(|l| l.id.clone())
        .unwrap_or_else(|| "default".to_string());
    let total_eps = lines.first().map(|l| l.episodes.len()).unwrap_or(0);
    let type_name = jstr(result.get("type_name").or_else(|| result.get("typeName")));
    let is_anime = type_name.contains("动漫") || type_name.contains("番剧");
    let is_duanju = type_name.contains("短剧");

    UnifiedPlaySession {
        id: format!("{source_val}+{detail_id}"),
        source_kind: "script".to_string(),
        source_key: source_val,
        source_name: if default_source_name == "default" || default_source_name == script.name {
            script.name.clone()
        } else {
            format!("{} / {default_source_name}", script.name)
        },
        origin: "vod".to_string(),
        title: title.clone(),
        poster: jstr(result.get("poster").or_else(|| result.get("pic"))),
        backdrop: String::new(),
        year: jstr(result.get("year")),
        overview: jstr(result.get("desc")),
        tmdb_id: result.get("tmdb_id").and_then(JsonValue::as_i64),
        media_type: Some(if total_eps > 1 { "tv" } else { "movie" }.to_string()),
        vote_average: result
            .get("rating")
            .and_then(JsonValue::as_f64)
            .unwrap_or(0.0),
        search_title: title,
        vod_remarks: jstr(result.get("vod_remarks")),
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
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Router;
    use tokio::net::TcpListener;

    fn make_script(code: &str, config_json: &str) -> SourceScriptRecord {
        SourceScriptRecord {
            id: "scr-1".into(),
            key: "demo".into(),
            name: "演示脚本".into(),
            description: "test".into(),
            enabled: true,
            version: "1".into(),
            code: code.into(),
            config_json: config_json.into(),
            created_at: 1,
            updated_at: 1,
            hooks: vec![],
        }
    }

    #[tokio::test]
    async fn executes_all_hooks_ctx_html_cache_utils_config_and_fetch() {
        let app = Router::new()
            .route(
                "/api/search",
                get(|| async {
                    r#"{"list":[{"id":123,"title":"凡人修仙传","pic":"https://img.test/1.jpg","year":"2025"}],"pagecount":2,"total":15}"#
                }),
            )
            .route(
                "/page/rec",
                get(|| async {
                    r#"<html><body><ul class="cards"><li class="card" data-id="88"><a href="/v/88" title="灵笼">灵笼</a><span class="yr">2024</span></li><li class="card" data-id="89"><a href="/v/89">沧元图</a><span class="yr">2023</span></li></ul></body></html>"#
                }),
            );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let code = r#"
        return {
          meta: { name: '完整测试脚本', author: 'moontv' },
          async getSources(ctx) {
            return [{ id: 'main', name: '主线路' }];
          },
          async search(ctx, { keyword, page, sourceId }) {
            const base = ctx.config.require('baseUrl');
            ctx.log.info('searching', keyword, page, sourceId);
            const data = await ctx.request.getJson(base + '/api/search', {
              query: { wd: keyword, pg: page }
            });
            await ctx.cache.set('last_kw', ctx.utils.base64Encode(keyword), 60);
            return {
              list: data.list.map((x) => ({
                id: String(x.id),
                title: x.title,
                poster: x.pic,
                year: x.year,
              })),
              page,
              pageCount: data.pagecount,
              total: data.total,
            };
          },
          async recommend(ctx, { page }) {
            const base = ctx.config.get('baseUrl');
            const $ = await ctx.request.getHtml(base + '/page/rec');
            const list = $('ul.cards li.card').map((i, el) => {
              const $el = $(el);
              return {
                id: $el.data('id'),
                title: $el.find('a').text().trim(),
                year: $el.find('.yr').text().trim(),
                poster: ctx.utils.joinUrl(base, $el.find('a').attr('href')),
              };
            }).get();
            const cached = await ctx.cache.get('last_kw');
            ctx.log.warn('cached', cached ? ctx.utils.base64Decode(cached) : 'none');
            return { list, page: page || 1, pageCount: 1, total: list.length };
          },
          async detail(ctx, { id, sourceId }) {
            return {
              id,
              title: '凡人修仙传',
              year: '2025',
              type_name: '动漫',
              playbacks: [{
                sourceId,
                sourceName: '主线路',
                episodes: [
                  'https://site.test/play/1',
                  { playUrl: 'https://cdn.test/direct/2.m3u8', needResolve: false, title: '第2集直链' }
                ],
                episodes_titles: ['第1集', '第2集']
              }]
            };
          },
          async resolvePlayUrl(ctx, { playUrl, sourceId, episodeIndex }) {
            return {
              url: playUrl + '?resolved=1&ep=' + episodeIndex + '&src=' + sourceId,
              type: 'hls',
              headers: { Referer: 'https://site.test/' }
            };
          }
        };
        "#;

        let script = make_script(code, &format!(r#"{{"baseUrl":"http://{addr}"}}"#));
        let engine = ScriptEngineService::new_allowing_private_for_test().unwrap();

        let hooks = engine.detect_hooks(&script.code);
        assert_eq!(hooks.len(), 5);
        assert!(hooks.contains(&"recommend".to_string()));

        let search_res = engine.search(&script, "凡人", 1, Some("main")).await.unwrap();
        assert_eq!(search_res.results.len(), 1);
        assert_eq!(search_res.results[0].id, "123");
        assert_eq!(search_res.page_count, 2);

        let rec_res = engine
            .execute_hook(&script, "recommend", json!({ "page": 1 }), None, None)
            .await;
        assert!(rec_res.ok, "err={:?}", rec_res.error);
        assert!(rec_res.logs.iter().any(|l| l.contains("[warn] cached 凡人")));
        let rec_list = rec_res.result.unwrap()["list"].as_array().unwrap().clone();
        assert_eq!(rec_list.len(), 2);
        assert_eq!(rec_list[0]["id"], "88");
        assert_eq!(rec_list[0]["title"], "灵笼");
        assert_eq!(rec_list[1]["title"], "沧元图");

        // Verify `needResolve: false` semantics in UnifiedPlaySession
        let sess = engine
            .get_detail_session(&script, "123", Some("main"))
            .await
            .unwrap();
        assert!(sess.is_anime);
        assert_eq!(sess.lines.len(), 1);
        assert!(sess.lines[0].episodes[0].need_resolve);
        assert!(!sess.lines[0].episodes[1].need_resolve);
        assert_eq!(
            sess.lines[0].episodes[1].url.as_deref(),
            Some("https://cdn.test/direct/2.m3u8")
        );

        let resolved = engine
            .resolve_play_url(&script, "https://site.test/play/1", "main", 0)
            .await
            .unwrap();
        assert_eq!(resolved.url, "https://site.test/play/1?resolved=1&ep=0&src=main");
        assert_eq!(
            resolved.headers.get("Referer").map(String::as_str),
            Some("https://site.test/")
        );
    }

    #[tokio::test]
    async fn enforces_hard_timeout_on_infinite_loop() {
        let code = r#"
        return {
          async getSources() {
            while (true) {}
          }
        };
        "#;
        let script = make_script(code, "{}");
        let engine = ScriptEngineService::new().unwrap();
        let res = engine
            .execute_hook(&script, "getSources", json!({}), None, Some(200))
            .await;
        assert!(!res.ok);
        assert!(
            res.error.as_deref().unwrap_or("").contains("超时"),
            "got error: {:?}",
            res.error
        );
    }

    #[tokio::test]
    async fn supports_official_template_from_source_script_md() {
        let script = make_script(DEFAULT_SOURCE_SCRIPT_TEMPLATE, "{}");
        let engine = ScriptEngineService::new().unwrap();
        let sources = engine.get_sources(&script).await.unwrap();
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0].id, "main");
    }

    #[tokio::test]
    async fn blocks_ssrf_to_loopback_and_link_local_in_production_sandbox() {
        let code = r#"
        return {
          async search(ctx) {
            await ctx.request.get('http://127.0.0.1:8080/secret');
            return { list: [] };
          }
        };
        "#;
        let script = make_script(code, "{}");
        let engine = ScriptEngineService::new().unwrap();
        let res = engine.search(&script, "test", 1, None).await;
        assert!(res.is_err());
        assert!(
            res.unwrap_err().to_string().contains("禁止代理访问内网或本地"),
            "expected SSRF guard rejection"
        );
    }
}
