use crate::db::Database;
use crate::error::AppResult;
use crate::models::{AdFilterConfig, AdFilterTestResult};
use crate::script_engine::run_custom_ad_filter_js;
use chrono::Utc;
use parking_lot::RwLock;
use regex::Regex;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tracing::warn;
use url::Url;

/// Default ad segment URL keywords mirrored from `mtvpls/MoonTVPlus/src/lib/hls-ad-filter.client.ts`.
pub const DEFAULT_AD_KEYWORDS: &[&str] = &[
    "sponsor",
    "/ad/",
    "/ads/",
    "advert",
    "advertisement",
    "/adjump",
    "redtraffic",
];

pub const DEFAULT_CUSTOM_AD_FILTER_TEMPLATE: &str = r#"// 兼容 MoonTVPlus CustomAdFilterCode 规范
// type: 视频源 key（例如 "bfzy"），m3u8Content: 原始 M3U8 清单文本
// 返回过滤后的 M3U8 文本；支持基础 TypeScript 类型注解
function filterAdsFromM3U8(type, m3u8Content) {
  if (!m3u8Content) return '';
  const adKeywords = [
    'sponsor',
    '/ad/',
    '/ads/',
    'advert',
    'advertisement',
    '/adjump',
    'redtraffic',
  ];
  const lines = m3u8Content.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('#EXT-X-DISCONTINUITY')) {
      continue;
    }
    if (line.includes('#EXTINF:') && i + 1 < lines.length) {
      const next = lines[i + 1].toLowerCase();
      if (adKeywords.some((kw) => next.includes(kw))) {
        i++;
        continue;
      }
    }
    out.push(line);
  }
  return out.join('\n');
}"#;

/// Hot-reloadable M3U8 ad filter service shared between Axum proxy & Tauri commands (T1.10).
pub struct AdFilterService {
    config: RwLock<AdFilterConfig>,
    db: Arc<Database>,
}

impl AdFilterService {
    pub fn new(db: Arc<Database>) -> Self {
        let initial = db
            .load_settings()
            .map(|s| s.sources.ad_filter)
            .unwrap_or_default();
        Self {
            config: RwLock::new(initial),
            db,
        }
    }

    pub fn get_config(&self) -> AdFilterConfig {
        self.config.read().clone()
    }

    pub fn is_enabled(&self) -> bool {
        self.config.read().enabled
    }

    /// Update in-memory snapshot immediately without writing to DB (called after `save_settings`).
    pub fn reload_from(&self, cfg: AdFilterConfig) {
        *self.config.write() = cfg;
    }

    /// Persist updated config, bump monotonic version timestamp when code/rules change, and hot-reload.
    pub fn save_config(&self, mut next: AdFilterConfig) -> AppResult<AdFilterConfig> {
        let prev = self.config.read().clone();
        next.custom_keywords = next
            .custom_keywords
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let trimmed_code = next.custom_code.trim();
        if trimmed_code.is_empty() {
            next.custom_code.clear();
            next.version = 0;
        } else if trimmed_code != prev.custom_code.trim() || next.version == 0 {
            next.version = Utc::now().timestamp_millis();
        } else {
            next.version = prev.version.max(Utc::now().timestamp_millis());
        }

        let mut settings = self.db.load_settings()?;
        settings.sources.ad_filter = next.clone();
        self.db.save_settings(&settings)?;
        *self.config.write() = next.clone();
        Ok(next)
    }

    /// Apply active ad filter rules to a VOD M3U8 playlist before proxy URL rewriting.
    /// Runs inside `tokio::task::spawn_blocking` when custom JS code is configured so the async
    /// runtime is never blocked.
    pub async fn filter_vod_m3u8(
        &self,
        source_key: &str,
        m3u8_content: &str,
        base_url: Option<&Url>,
    ) -> String {
        let cfg = self.config.read().clone();
        if !cfg.enabled || m3u8_content.trim().is_empty() {
            return m3u8_content.to_string();
        }
        // Only filter media playlists (containing #EXTINF); never alter master playlists (#EXT-X-STREAM-INF).
        if m3u8_content.contains("#EXT-X-STREAM-INF") && !m3u8_content.contains("#EXTINF:") {
            return m3u8_content.to_string();
        }

        let source_owned = source_key.to_string();
        let content_owned = m3u8_content.to_string();
        let base_str = base_url.map(|u| u.to_string());

        if !cfg.custom_code.trim().is_empty() {
            let res = tokio::task::spawn_blocking(move || {
                apply_ad_filter_sync(&source_owned, &content_owned, &cfg, base_str.as_deref())
            })
            .await;
            return match res {
                Ok(out) => {
                    if let Some(err) = out.error {
                        warn!("[ad_filter] custom script failed (fallback to builtin): {err}");
                    }
                    out.filtered
                }
                Err(e) => {
                    warn!("[ad_filter] worker join error: {e}");
                    m3u8_content.to_string()
                }
            };
        }

        apply_ad_filter_sync(source_key, m3u8_content, &cfg, base_str.as_deref()).filtered
    }

    /// Interactive test runner for the Settings UI preview workbench.
    pub async fn test_filter(
        &self,
        source_key: String,
        m3u8_content: String,
        override_cfg: Option<AdFilterConfig>,
    ) -> AdFilterTestResult {
        let cfg = override_cfg.unwrap_or_else(|| self.get_config());
        tokio::task::spawn_blocking(move || {
            apply_ad_filter_sync(&source_key, &m3u8_content, &cfg, None)
        })
        .await
        .unwrap_or_else(|e| AdFilterTestResult {
            filtered: String::new(),
            error: Some(format!("测试线程异常: {e}")),
            ..Default::default()
        })
    }
}

/// Strip simple TypeScript parameter / return / variable type annotations matching MoonTVPlus `hls-ad-filter.client.ts`.
pub fn strip_simple_ts_annotations(code: &str) -> String {
    static PARAM_RE: OnceLock<Regex> = OnceLock::new();
    static RET_RE: OnceLock<Regex> = OnceLock::new();
    static VAR_RE: OnceLock<Regex> = OnceLock::new();
    let param_re = PARAM_RE.get_or_init(|| {
        Regex::new(r"(\b\w+)\s*:\s*(?:string|number|boolean|any|void|never|unknown|object)(?:\[\])?\s*([,)])").unwrap()
    });
    let ret_re = RET_RE.get_or_init(|| {
        Regex::new(r"\)\s*:\s*(?:string|number|boolean|any|void|never|unknown|object)(?:\[\])?\s*\{").unwrap()
    });
    let var_re = VAR_RE.get_or_init(|| {
        Regex::new(r"\b(const|let|var)\s+(\w+)\s*:\s*(?:string|number|boolean|any|void|never|unknown|object)(?:\[\])?\s*=").unwrap()
    });

    let step1 = param_re.replace_all(code, "$1$2");
    let step2 = ret_re.replace_all(&step1, ") {");
    var_re.replace_all(&step2, "$1 $2 =").into_owned()
}

fn count_segments(m3u8: &str) -> usize {
    m3u8.lines()
        .filter(|l| l.trim_start().starts_with("#EXTINF:"))
        .count()
}

fn count_discontinuities(m3u8: &str) -> usize {
    m3u8.lines()
        .filter(|l| l.trim_start().starts_with("#EXT-X-DISCONTINUITY"))
        .count()
}

/// Run custom JS code (if configured) with graceful fallback to the built-in heuristic M3U8 filter.
pub fn apply_ad_filter_sync(
    source_key: &str,
    m3u8_content: &str,
    cfg: &AdFilterConfig,
    base_url: Option<&str>,
) -> AdFilterTestResult {
    let started = Instant::now();
    let normalized_in = m3u8_content.replace("\r\n", "\n");
    let orig_lines = normalized_in.lines().count();
    let orig_segs = count_segments(&normalized_in);
    let orig_disc = count_discontinuities(&normalized_in);

    if !cfg.custom_code.trim().is_empty() {
        let js_code = strip_simple_ts_annotations(&cfg.custom_code);
        match run_custom_ad_filter_js(&js_code, source_key, &normalized_in, 2000) {
            Ok((filtered, logs)) => {
                let f_lines = filtered.lines().count();
                let f_segs = count_segments(&filtered);
                let f_disc = count_discontinuities(&filtered);
                return AdFilterTestResult {
                    filtered,
                    original_lines: orig_lines,
                    filtered_lines: f_lines,
                    removed_segments: orig_segs.saturating_sub(f_segs),
                    removed_discontinuities: orig_disc.saturating_sub(f_disc),
                    used_custom_code: true,
                    duration_ms: started.elapsed().as_millis() as u64,
                    error: None,
                    logs,
                };
            }
            Err((err_msg, logs)) => {
                // Fall back to built-in rules so playback is never broken by a buggy script
                let filtered = filter_ads_builtin(
                    &normalized_in,
                    cfg.strip_discontinuity,
                    cfg.filter_discontinuity_ads,
                    &cfg.custom_keywords,
                    base_url,
                );
                let f_lines = filtered.lines().count();
                let f_segs = count_segments(&filtered);
                let f_disc = count_discontinuities(&filtered);
                return AdFilterTestResult {
                    filtered,
                    original_lines: orig_lines,
                    filtered_lines: f_lines,
                    removed_segments: orig_segs.saturating_sub(f_segs),
                    removed_discontinuities: orig_disc.saturating_sub(f_disc),
                    used_custom_code: false,
                    duration_ms: started.elapsed().as_millis() as u64,
                    error: Some(err_msg),
                    logs,
                };
            }
        }
    }

    let filtered = filter_ads_builtin(
        &normalized_in,
        cfg.strip_discontinuity,
        cfg.filter_discontinuity_ads,
        &cfg.custom_keywords,
        base_url,
    );
    let f_lines = filtered.lines().count();
    let f_segs = count_segments(&filtered);
    let f_disc = count_discontinuities(&filtered);

    AdFilterTestResult {
        filtered,
        original_lines: orig_lines,
        filtered_lines: f_lines,
        removed_segments: orig_segs.saturating_sub(f_segs),
        removed_discontinuities: orig_disc.saturating_sub(f_disc),
        used_custom_code: false,
        duration_ms: started.elapsed().as_millis() as u64,
        error: None,
        logs: Vec::new(),
    }
}

#[derive(Clone)]
struct SegmentUnit {
    tags: Vec<String>, // #EXT-X-BYTERANGE, #EXTINF, etc.
    uri: String,
    duration: f64,
    signature: String,
    key_line: Option<String>,
}

fn parse_extinf_duration(line: &str) -> f64 {
    let rest = line.trim_start().strip_prefix("#EXTINF:").unwrap_or("");
    let num = rest.split(',').next().unwrap_or("").trim();
    num.parse::<f64>().ok().filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(0.0)
}

/// Extract a coarse structural signature `(host + directory + filename alpha prefix)` for a segment URI.
/// Inserted CMS ad slices typically come from a different CDN host, subdirectory, or filename pattern.
fn segment_signature(uri: &str, base: Option<&Url>) -> String {
    let resolved = if let Some(b) = base {
        b.join(uri).map(|u| u.to_string()).unwrap_or_else(|_| uri.to_string())
    } else {
        uri.to_string()
    };
    if let Ok(u) = Url::parse(&resolved) {
        let host = u.host_str().unwrap_or("").to_ascii_lowercase();
        let path = u.path();
        let (dir, file) = match path.rfind('/') {
            Some(pos) => (&path[..=pos], &path[pos + 1..]),
            None => ("/", path),
        };
        let stem = file.rsplit_once('.').map(|(s, _)| s).unwrap_or(file);
        let prefix: String = stem
            .chars()
            .take_while(|c| !c.is_ascii_digit())
            .collect::<String>()
            .to_ascii_lowercase();
        let dir_norm = dir.to_ascii_lowercase();
        return format!("{host}|{dir_norm}|{prefix}");
    }
    let clean = uri.split(['?', '#']).next().unwrap_or(uri);
    let (dir, file) = match clean.rfind('/') {
        Some(pos) => (&clean[..=pos], &clean[pos + 1..]),
        None => ("", clean),
    };
    let stem = file.rsplit_once('.').map(|(s, _)| s).unwrap_or(file);
    let prefix: String = stem
        .chars()
        .take_while(|c| !c.is_ascii_digit())
        .collect::<String>()
        .to_ascii_lowercase();
    format!("rel|{}|{}", dir.to_ascii_lowercase(), prefix)
}

/// Built-in M3U8 ad filter combining:
/// 1. Heuristic detection & removal of short inserted `#EXT-X-DISCONTINUITY` ad blocks whose
///    segment directory/host/prefix diverges from the playlist's dominant main content signature.
/// 2. Keyword-based removal of individual `#EXTINF` + URI pairs matching default or custom keywords.
/// 3. Removal of `#EXT-X-DISCONTINUITY` tags (matching MoonTVPlus default filter).
pub fn filter_ads_builtin(
    m3u8_content: &str,
    strip_discontinuity: bool,
    filter_discontinuity_ads: bool,
    custom_keywords: &[String],
    base_url: Option<&str>,
) -> String {
    if m3u8_content.trim().is_empty() {
        return String::new();
    }

    let base_parsed = base_url.and_then(|s| Url::parse(s).ok());
    let mut keywords: Vec<String> = DEFAULT_AD_KEYWORDS
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    for kw in custom_keywords {
        let low = kw.trim().to_ascii_lowercase();
        if !low.is_empty() && !keywords.contains(&low) {
            keywords.push(low);
        }
    }

    let lines: Vec<&str> = m3u8_content.lines().collect();

    // Step 1: Parse into header, discontinuity-separated blocks of segments, and trailing tags
    let mut header_lines: Vec<String> = Vec::new();
    let mut blocks: Vec<(bool /* preceded_by_disc */, Vec<SegmentUnit>)> = Vec::new();
    let mut footer_lines: Vec<String> = Vec::new();

    let mut seen_first_segment_or_disc = false;
    let mut cur_block_disc = false;
    let mut cur_block: Vec<SegmentUnit> = Vec::new();
    let mut pending_tags: Vec<String> = Vec::new();
    let mut active_key: Option<String> = None;

    for raw in &lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("#EXT-X-ENDLIST") {
            footer_lines.push(trimmed.to_string());
            continue;
        }
        if trimmed.starts_with("#EXT-X-DISCONTINUITY") && !trimmed.starts_with("#EXT-X-DISCONTINUITY-SEQUENCE") {
            if !cur_block.is_empty() {
                blocks.push((cur_block_disc, std::mem::take(&mut cur_block)));
            }
            cur_block_disc = true;
            seen_first_segment_or_disc = true;
            continue;
        }
        if trimmed.starts_with("#EXT-X-KEY:") {
            active_key = Some(trimmed.to_string());
            if !seen_first_segment_or_disc {
                header_lines.push(trimmed.to_string());
            } else {
                pending_tags.push(trimmed.to_string());
            }
            continue;
        }
        if trimmed.starts_with('#') {
            if !seen_first_segment_or_disc
                && !trimmed.starts_with("#EXTINF:")
                && !trimmed.starts_with("#EXT-X-BYTERANGE:")
                && !trimmed.starts_with("#EXT-X-PROGRAM-DATE-TIME:")
            {
                header_lines.push(trimmed.to_string());
            } else {
                seen_first_segment_or_disc = true;
                pending_tags.push(trimmed.to_string());
            }
            continue;
        }

        // Media segment URI line
        seen_first_segment_or_disc = true;
        let duration = pending_tags
            .iter()
            .rev()
            .find(|t| t.starts_with("#EXTINF:"))
            .map(|t| parse_extinf_duration(t))
            .unwrap_or(0.0);
        let sig = segment_signature(trimmed, base_parsed.as_ref());
        cur_block.push(SegmentUnit {
            tags: std::mem::take(&mut pending_tags),
            uri: trimmed.to_string(),
            duration,
            signature: sig,
            key_line: active_key.clone(),
        });
    }
    if !cur_block.is_empty() {
        blocks.push((cur_block_disc, cur_block));
    }
    if !pending_tags.is_empty() {
        footer_lines.splice(0..0, pending_tags);
    }

    // If playlist has no #EXTINF segments at all, simply return filtered lines (keyword/disc only)
    let total_segments: usize = blocks.iter().map(|(_, b)| b.len()).sum();
    if total_segments == 0 {
        return lines
            .into_iter()
            .filter(|l| {
                !(strip_discontinuity
                    && l.trim_start().starts_with("#EXT-X-DISCONTINUITY")
                    && !l.trim_start().starts_with("#EXT-X-DISCONTINUITY-SEQUENCE"))
            })
            .collect::<Vec<_>>()
            .join("\n");
    }

    // Determine dominant segment signature across the entire playlist (by total duration)
    let mut sig_durations: HashMap<String, f64> = HashMap::new();
    let mut total_duration = 0.0f64;
    for (_, segs) in &blocks {
        for seg in segs {
            let d = if seg.duration > 0.0 { seg.duration } else { 1.0 };
            *sig_durations.entry(seg.signature.clone()).or_insert(0.0) += d;
            total_duration += d;
        }
    }
    let dominant = sig_durations
        .into_iter()
        .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let dominant_sig = dominant
        .as_ref()
        .filter(|(_, dur)| total_duration > 0.0 && (*dur / total_duration) >= 0.65)
        .map(|(s, _)| s.as_str());

    let block_count = blocks.len();
    let mut out: Vec<String> = header_lines;
    let mut last_emitted_key: Option<String> = out
        .iter()
        .rev()
        .find(|l| l.starts_with("#EXT-X-KEY:"))
        .cloned();
    let mut emitted_any_segment = false;

    for (b_idx, (preceded_by_disc, segs)) in blocks.into_iter().enumerate() {
        // Heuristic: drop inserted discontinuity ad blocks (either flanked by discontinuity or short divergent tail/mid block)
        if filter_discontinuity_ads && block_count >= 2 && (preceded_by_disc || b_idx == 0) {
            if let Some(dom) = dominant_sig {
                let block_dur: f64 = segs.iter().map(|s| s.duration).sum();
                let all_divergent = !segs.is_empty() && segs.iter().all(|s| s.signature != dom);
                let is_short_ad_block = segs.len() <= 20 && block_dur <= 65.0;
                // Only drop pre-roll (b_idx==0) or post-roll if clearly separated by a discontinuity
                let bounded_by_disc = preceded_by_disc || (b_idx == 0 && block_count >= 2);
                if all_divergent && is_short_ad_block && bounded_by_disc {
                    continue;
                }
            }
        }

        // Filter individual segments by ad URL keyword
        let kept: Vec<SegmentUnit> = segs
            .into_iter()
            .filter(|seg| {
                let lower = seg.uri.to_ascii_lowercase();
                !keywords.iter().any(|kw| lower.contains(kw))
            })
            .collect();

        if kept.is_empty() {
            continue;
        }

        if preceded_by_disc && !strip_discontinuity && emitted_any_segment {
            out.push("#EXT-X-DISCONTINUITY".to_string());
        }

        for seg in kept {
            // Re-emit active #EXT-X-KEY if an intermediate dropped block switched keys
            let seg_has_own_key = seg.tags.iter().any(|t| t.starts_with("#EXT-X-KEY:"));
            if !seg_has_own_key && seg.key_line != last_emitted_key {
                if let Some(ref key_line) = seg.key_line {
                    out.push(key_line.clone());
                    last_emitted_key = Some(key_line.clone());
                }
            }
            for tag in seg.tags {
                if tag.starts_with("#EXT-X-KEY:") {
                    if last_emitted_key.as_deref() == Some(tag.as_str()) {
                        continue;
                    }
                    last_emitted_key = Some(tag.clone());
                }
                out.push(tag);
            }
            out.push(seg.uri);
            emitted_any_segment = true;
        }
    }

    out.extend(footer_lines);
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_filter_removes_keyword_and_divergent_discontinuity_ad_block() {
        let m3u8 = r#"#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
https://cdn.example.com/movie/seg001.ts
#EXTINF:10.0,
https://cdn.example.com/movie/seg002.ts
#EXTINF:10.0,
https://cdn.example.com/movie/seg003.ts
#EXTINF:10.0,
https://cdn.example.com/movie/seg004.ts
#EXTINF:10.0,
https://cdn.example.com/movie/seg005.ts
#EXTINF:10.0,
https://cdn.example.com/movie/seg006.ts
#EXT-X-DISCONTINUITY
#EXTINF:5.0,
https://promo.other.com/slot/ad_01.ts
#EXTINF:5.0,
https://promo.other.com/slot/ad_02.ts
#EXT-X-DISCONTINUITY
#EXTINF:10.0,
https://cdn.example.com/movie/seg007.ts
#EXTINF:4.0,
https://cdn.example.com/ads/banner.ts
#EXTINF:10.0,
https://cdn.example.com/movie/seg008.ts
#EXT-X-ENDLIST"#;

        let out = filter_ads_builtin(m3u8, true, true, &[], None);
        assert!(!out.contains("#EXT-X-DISCONTINUITY"));
        assert!(!out.contains("promo.other.com"));
        assert!(!out.contains("/ads/banner.ts"));
        assert!(out.contains("seg001.ts"));
        assert!(out.contains("seg007.ts"));
        assert!(out.contains("seg008.ts"));
    }

    #[test]
    fn builtin_filter_preserves_legitimate_same_prefix_discontinuity_segments() {
        let m3u8 = r#"#EXTM3U
#EXT-X-TARGETDURATION:10
#EXTINF:10.0,
seg001.ts
#EXTINF:10.0,
seg002.ts
#EXT-X-DISCONTINUITY
#EXTINF:10.0,
seg003.ts
#EXT-X-ENDLIST"#;

        let out = filter_ads_builtin(m3u8, true, true, &[], Some("https://cdn.example.com/v/index.m3u8"));
        assert!(out.contains("seg001.ts"));
        assert!(out.contains("seg002.ts"));
        assert!(out.contains("seg003.ts"));
        assert!(!out.contains("#EXT-X-DISCONTINUITY"));
    }

    #[test]
    fn custom_js_ad_filter_supports_ts_annotations_and_hot_reload() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let svc = AdFilterService::new(db);

        let sample = "#EXTM3U\n#EXTINF:5,\nkeep1.ts\n#EXTINF:5,\nmacau_casino_01.ts\n#EXTINF:5,\nkeep2.ts\n#EXT-X-ENDLIST";
        let cfg = AdFilterConfig {
            enabled: true,
            strip_discontinuity: true,
            filter_discontinuity_ads: true,
            custom_keywords: vec![],
            custom_code: r#"
                function filterAdsFromM3U8(type: string, m3u8Content: string): string {
                    const lines = m3u8Content.split('\n');
                    const res = [];
                    for (let i = 0; i < lines.length; i++) {
                        if (lines[i].startsWith('#EXTINF:') && lines[i + 1] && lines[i + 1].includes('macau_casino')) {
                            i++;
                            continue;
                        }
                        res.push(lines[i]);
                    }
                    return res.join('\n');
                }
            "#.into(),
            version: 0,
        };
        let saved = svc.save_config(cfg).unwrap();
        assert!(saved.version > 0);

        let rt = tokio::runtime::Runtime::new().unwrap();
        let filtered = rt.block_on(svc.filter_vod_m3u8("demo", sample, None));
        assert!(filtered.contains("keep1.ts"));
        assert!(filtered.contains("keep2.ts"));
        assert!(!filtered.contains("macau_casino_01.ts"));
    }
}
