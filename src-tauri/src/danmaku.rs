use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{
    DanmakuAnime, DanmakuComment, DanmakuEpisode, DanmakuFilterRule, DanmakuHeatmapData,
    DanmakuLoadedInfo, DanmakuMatchItem, DanmakuRenderItem, DanmakuSettings,
    BUILTIN_DANMAKU_API_BASE, BUILTIN_DANMAKU_API_TOKEN,
};
use crate::subtitle::decode_bytes_auto;
use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tracing::{info, warn};

const CACHE_TTL_SECS: i64 = 24 * 60 * 60;
const PLAY_RES_X: f64 = 1920.0;
const PLAY_RES_Y: f64 = 1080.0;
const FIXED_DURATION_SEC: f64 = 4.2;

pub struct DanmakuService {
    http: Client,
    db: Arc<Database>,
    ass_dir: PathBuf,
}

impl DanmakuService {
    pub fn new(db: Arc<Database>, ass_dir: PathBuf) -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(60))
            .build()?;
        Ok(Self { http, db, ass_dir })
    }

    pub fn resolve_base_url(cfg: &DanmakuSettings) -> String {
        if cfg.source_type == "builtin" {
            return BUILTIN_DANMAKU_API_BASE.to_string();
        }
        let base = cfg.api_base.trim().trim_end_matches('/');
        let base = if base.is_empty() {
            "http://localhost:9321"
        } else {
            base
        };
        let token = cfg.api_token.trim();
        if token.is_empty() || token == BUILTIN_DANMAKU_API_TOKEN {
            base.to_string()
        } else if base.ends_with(&format!("/{token}")) {
            base.to_string()
        } else {
            format!("{base}/{token}")
        }
    }

    pub async fn search_anime(
        &self,
        cfg: &DanmakuSettings,
        keyword: &str,
    ) -> AppResult<Vec<DanmakuAnime>> {
        let kw = keyword.trim();
        if kw.is_empty() {
            return Ok(Vec::new());
        }
        let base = Self::resolve_base_url(cfg);
        let encoded: String = url::form_urlencoded::byte_serialize(kw.as_bytes()).collect();
        let url = format!("{base}/api/v2/search/anime?keyword={encoded}");
        let resp = self.http.get(&url).send().await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "弹幕搜索失败 (HTTP {})",
                resp.status()
            )));
        }
        let data: Value = resp.json().await?;
        let arr = data
            .get("animes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut list = Vec::with_capacity(arr.len());
        for a in arr {
            let anime_id = a.get("animeId").and_then(Value::as_i64).unwrap_or(0);
            let anime_title = a
                .get("animeTitle")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if anime_id == 0 || anime_title.is_empty() {
                continue;
            }
            list.push(DanmakuAnime {
                anime_id,
                bangumi_id: a.get("bangumiId").and_then(Value::as_str).map(ToString::to_string),
                anime_title,
                anime_type: a.get("type").and_then(Value::as_str).unwrap_or("").to_string(),
                type_description: a
                    .get("typeDescription")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                image_url: a.get("imageUrl").and_then(Value::as_str).map(ToString::to_string),
                start_date: a.get("startDate").and_then(Value::as_str).map(ToString::to_string),
                episode_count: a.get("episodeCount").and_then(Value::as_i64),
                rating: a.get("rating").and_then(Value::as_f64),
                source: a.get("source").and_then(Value::as_str).unwrap_or("").to_string(),
            });
        }
        Ok(list)
    }

    pub async fn match_anime(
        &self,
        cfg: &DanmakuSettings,
        file_name: &str,
    ) -> AppResult<Vec<DanmakuMatchItem>> {
        let name = file_name.trim();
        if name.is_empty() {
            return Ok(Vec::new());
        }
        let base = Self::resolve_base_url(cfg);
        let url = format!("{base}/api/v2/match");
        let resp = self
            .http
            .post(&url)
            .json(&json!({ "fileName": name }))
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "弹幕自动匹配失败 (HTTP {})",
                resp.status()
            )));
        }
        let data: Value = resp.json().await?;
        let arr = data
            .get("matches")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut list = Vec::with_capacity(arr.len());
        for m in arr {
            let episode_id = m.get("episodeId").and_then(Value::as_i64).unwrap_or(0);
            let anime_id = m.get("animeId").and_then(Value::as_i64).unwrap_or(0);
            if episode_id == 0 {
                continue;
            }
            list.push(DanmakuMatchItem {
                episode_id,
                anime_id,
                anime_title: m
                    .get("animeTitle")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                episode_title: m
                    .get("episodeTitle")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                anime_type: m.get("type").and_then(Value::as_str).unwrap_or("").to_string(),
                type_description: m
                    .get("typeDescription")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                shift: m.get("shift").and_then(Value::as_f64).unwrap_or(0.0),
                image_url: m.get("imageUrl").and_then(Value::as_str).map(ToString::to_string),
            });
        }
        Ok(list)
    }

    pub async fn get_episodes(
        &self,
        cfg: &DanmakuSettings,
        anime_id: i64,
    ) -> AppResult<(String, Vec<DanmakuEpisode>)> {
        let base = Self::resolve_base_url(cfg);
        let url = format!("{base}/api/v2/bangumi/{anime_id}");
        let resp = self.http.get(&url).send().await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "获取弹幕剧集列表失败 (HTTP {})",
                resp.status()
            )));
        }
        let data: Value = resp.json().await?;
        let bangumi = data.get("bangumi").unwrap_or(&data);
        let anime_title = bangumi
            .get("animeTitle")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let arr = bangumi
            .get("episodes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let episodes = arr
            .into_iter()
            .filter_map(|e| {
                let episode_id = e.get("episodeId").and_then(Value::as_i64)?;
                let episode_title = e
                    .get("episodeTitle")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(DanmakuEpisode {
                    episode_id,
                    episode_title,
                })
            })
            .collect();

        Ok((anime_title, episodes))
    }

    /// Fetch comments (with local SQLite 24h cache), filter, and compile to an ASS file for mpv.
    #[allow(clippy::too_many_arguments)]
    pub async fn load_and_compile_ass(
        &self,
        cfg: &DanmakuSettings,
        episode_id: i64,
        anime_id: Option<i64>,
        anime_title: &str,
        episode_title: &str,
        force_refresh: bool,
    ) -> AppResult<DanmakuLoadedInfo> {
        let (comments, from_cache) = if !force_refresh {
            if let Some(cached) = self.db.get_danmaku_cache(episode_id)? {
                (cached, true)
            } else {
                let fetched = self.fetch_comments_remote(cfg, episode_id).await?;
                if !fetched.is_empty() {
                    let _ = self.db.put_danmaku_cache(episode_id, &fetched, CACHE_TTL_SECS);
                }
                (fetched, false)
            }
        } else {
            let fetched = self.fetch_comments_remote(cfg, episode_id).await?;
            if !fetched.is_empty() {
                let _ = self.db.put_danmaku_cache(episode_id, &fetched, CACHE_TTL_SECS);
            }
            (fetched, false)
        };

        let rules = self.db.list_danmaku_filters()?;
        let (ass_text, total, filtered, rendered) = compile_danmaku_to_ass(&comments, cfg, &rules);
        let heatmap = compute_heatmap_buckets(&comments, cfg.time_shift_sec, None, 120);

        tokio::fs::create_dir_all(&self.ass_dir).await?;
        let ass_path = self.ass_dir.join(format!("danmaku_{episode_id}.ass"));
        tokio::fs::write(&ass_path, ass_text.as_bytes()).await?;

        if rendered == 0 {
            warn!(
                "[danmaku] ep={episode_id} ({anime_title} - {episode_title}) produced 0 rendered lines (total={total}, filtered={filtered}, from_cache={from_cache})"
            );
        } else {
            info!(
                "[danmaku] compiled ep={episode_id} ({anime_title} - {episode_title}): total={total}, filtered={filtered}, rendered={rendered}, from_cache={from_cache}, path={:?}",
                ass_path
            );
        }

        Ok(DanmakuLoadedInfo {
            episode_id,
            anime_id,
            anime_title: anime_title.to_string(),
            episode_title: episode_title.to_string(),
            total_count: total,
            filtered_count: filtered,
            rendered_count: rendered,
            ass_path: ass_path.to_string_lossy().to_string(),
            from_cache,
            heatmap: Some(heatmap),
        })
    }

    /// Background-preload an episode's danmaku comments into SQLite cache (T3.7).
    pub async fn preload_episode(&self, cfg: &DanmakuSettings, episode_id: i64) -> AppResult<usize> {
        if let Some(cached) = self.db.get_danmaku_cache(episode_id)? {
            return Ok(cached.len());
        }
        let fetched = self.fetch_comments_remote(cfg, episode_id).await?;
        let count = fetched.len();
        if count > 0 {
            let _ = self.db.put_danmaku_cache(episode_id, &fetched, CACHE_TTL_SECS);
        }
        Ok(count)
    }

    /// Compute heatmap buckets from cached comments for a specific video duration.
    pub fn get_cached_heatmap(
        &self,
        episode_id: i64,
        time_shift_sec: f64,
        duration_sec: Option<f64>,
        bucket_count: usize,
    ) -> AppResult<Option<DanmakuHeatmapData>> {
        let Some(comments) = self.db.get_danmaku_cache(episode_id)? else {
            return Ok(None);
        };
        Ok(Some(compute_heatmap_buckets(
            &comments,
            time_shift_sec,
            duration_sec,
            bucket_count,
        )))
    }

    /// Return filtered, parsed comments from SQLite cache for smooth display-rate Canvas rendering.
    /// `time_shift_sec` and mode/color toggles are applied on the frontend for instant live tuning.
    pub fn get_cached_render_items(
        &self,
        episode_id: i64,
        to_simplified: bool,
        max_count: usize,
    ) -> AppResult<Vec<DanmakuRenderItem>> {
        let Some(comments) = self.db.get_danmaku_cache(episode_id)? else {
            return Ok(Vec::new());
        };
        let rules = self.db.list_danmaku_filters()?;
        Ok(build_render_items(&comments, &rules, to_simplified, max_count))
    }

    /// Import a local Bilibili / DanDanPlay `.xml` danmaku file or raw XML string (T3.7).
    pub async fn import_local_xml(
        &self,
        cfg: &DanmakuSettings,
        file_path: Option<&Path>,
        raw_xml: Option<&str>,
        title: Option<&str>,
    ) -> AppResult<DanmakuLoadedInfo> {
        let (xml_text, label) = if let Some(p) = file_path {
            let bytes = tokio::fs::read(p)
                .await
                .map_err(|e| AppError::msg(format!("读取 XML 弹幕文件失败: {e}")))?;
            let (decoded, _) = decode_bytes_auto(&bytes);
            let name = p
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "本地弹幕".into());
            (decoded, name)
        } else if let Some(raw) = raw_xml {
            (raw.to_string(), "本地导入弹幕".into())
        } else {
            return Err(AppError::msg("请提供 XML 文件路径或弹幕内容"));
        };

        let comments = parse_xml_danmaku(&xml_text);
        if comments.is_empty() {
            return Err(AppError::msg("未在 XML 文件中解析到有效 <d p=\"...\"> 弹幕"));
        }

        // Negative synthetic episode id so local XML caches cleanly without colliding with DanDanPlay IDs
        let mut h: u64 = 1469598103934665603;
        for b in label.as_bytes().iter().chain(xml_text.len().to_le_bytes().iter()) {
            h ^= *b as u64;
            h = h.wrapping_mul(1099511628211);
        }
        let ep_id = -((h % 899_999_999 + 100_000_000) as i64);
        let _ = self.db.put_danmaku_cache(ep_id, &comments, CACHE_TTL_SECS);

        let rules = self.db.list_danmaku_filters()?;
        let (ass_text, total, filtered, rendered) = compile_danmaku_to_ass(&comments, cfg, &rules);
        let heatmap = compute_heatmap_buckets(&comments, cfg.time_shift_sec, None, 120);

        tokio::fs::create_dir_all(&self.ass_dir).await?;
        let ass_path = self.ass_dir.join(format!("danmaku_local_{}.ass", ep_id.unsigned_abs()));
        tokio::fs::write(&ass_path, ass_text.as_bytes()).await?;

        let ep_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&label)
            .to_string();

        Ok(DanmakuLoadedInfo {
            episode_id: ep_id,
            anime_id: None,
            anime_title: "本地 XML".into(),
            episode_title: ep_title,
            total_count: total,
            filtered_count: filtered,
            rendered_count: rendered,
            ass_path: ass_path.to_string_lossy().to_string(),
            from_cache: false,
            heatmap: Some(heatmap),
        })
    }

    async fn fetch_comments_remote(
        &self,
        cfg: &DanmakuSettings,
        episode_id: i64,
    ) -> AppResult<Vec<DanmakuComment>> {
        let base = Self::resolve_base_url(cfg);
        let url = format!("{base}/api/v2/comment/{episode_id}?format=xml");
        let resp = self
            .http
            .get(&url)
            .header(reqwest::header::ACCEPT, "application/xml, text/xml, application/json")
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(AppError::msg(format!(
                "拉取弹幕失败 (HTTP {})",
                resp.status()
            )));
        }
        let text = resp.text().await?;
        let trimmed = text.trim_start();
        if trimmed.starts_with('{') {
            let v: Value = serde_json::from_str(trimmed)?;
            let comments = v
                .get("comments")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| {
                            let p = c.get("p").and_then(Value::as_str)?.to_string();
                            let m = c.get("m").and_then(Value::as_str)?.to_string();
                            let cid = c.get("cid").and_then(Value::as_i64).unwrap_or(0);
                            Some(DanmakuComment { p, m, cid })
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(comments)
        } else {
            Ok(parse_xml_danmaku(&text))
        }
    }

    pub async fn test_connection(&self, cfg: &DanmakuSettings) -> AppResult<String> {
        let list = self.search_anime(cfg, "三体").await?;
        Ok(format!("弹幕源连接正常（测试搜索返回 {} 条结果）", list.len()))
    }
}

pub fn parse_xml_danmaku(xml: &str) -> Vec<DanmakuComment> {
    static RE_D: OnceLock<Regex> = OnceLock::new();
    let re = RE_D.get_or_init(|| {
        Regex::new(
            r#"(?s)<d\s+[^>]*p=(?:"([^"]+)"|'([^']+)')[^>]*>(?:<!\[CDATA\[(.*?)\]\]>|([^<]*))</d>"#,
        )
        .unwrap()
    });

    let mut out = Vec::new();
    for cap in re.captures_iter(xml) {
        let Some(p_match) = cap.get(1).or_else(|| cap.get(2)) else {
            continue;
        };
        let p = p_match.as_str().to_string();
        let m = if let Some(cdata) = cap.get(3) {
            cdata.as_str().trim().to_string()
        } else if let Some(raw_m) = cap.get(4) {
            unescape_xml(raw_m.as_str()).trim().to_string()
        } else {
            continue;
        };
        if m.is_empty() {
            continue;
        }
        let cid = p
            .split(',')
            .nth(7)
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        out.push(DanmakuComment { p, m, cid });
    }
    out
}

fn unescape_xml(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

#[derive(Debug, Clone)]
struct ParsedComment {
    time: f64,
    mode: u8, // 1/2/3=scroll, 4=bottom, 5=top
    color_rgb: u32,
    text: String,
}

fn parse_p_attr(comment: &DanmakuComment, shift_sec: f64) -> Option<ParsedComment> {
    let parts: Vec<&str> = comment.p.split(',').collect();
    if parts.len() < 4 {
        return None;
    }
    let time = parts[0].trim().parse::<f64>().ok()? + shift_sec;
    if !time.is_finite() || time < 0.0 {
        return None;
    }
    let mode = parts[1].trim().parse::<u8>().unwrap_or(1);

    // Handle both Bilibili XML 8-field format ("time,mode,size,color,...")
    // and DanDanPlay JSON 4-field format ("time,mode,color,userId")
    let color_rgb = if parts.len() >= 5 {
        parts[3].trim().parse::<u32>().unwrap_or(0xFFFFFF)
    } else {
        // 4-field: field[2] could be color (large int) or font size (12..64)
        let f2 = parts[2].trim().parse::<u32>().ok();
        let f3 = parts[3].trim().parse::<u32>().ok();
        match (f2, f3) {
            (Some(v2), _) if v2 > 100 => v2,
            (_, Some(v3)) => v3,
            _ => 0xFFFFFF,
        }
    };

    Some(ParsedComment {
        time,
        mode,
        color_rgb: color_rgb & 0x00FF_FFFF,
        text: comment.m.clone(),
    })
}

/// Convert RGB (0xRRGGBB) to ASS BGR color string (e.g. `00FF80`).
pub fn rgb_to_ass_bgr(rgb: u32) -> String {
    let r = (rgb >> 16) & 0xFF;
    let g = (rgb >> 8) & 0xFF;
    let b = rgb & 0xFF;
    format!("{b:02X}{g:02X}{r:02X}")
}

fn format_ass_time(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_cs = (clamped * 100.0).round() as u64;
    let cs = total_cs % 100;
    let total_s = total_cs / 100;
    let s = total_s % 60;
    let m = (total_s / 60) % 60;
    let h = total_s / 3600;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

fn escape_ass_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\r' | '\n' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
}

fn estimate_text_width(text: &str, font_size: f64) -> f64 {
    let mut units = 0.0f64;
    for ch in text.chars() {
        if ch.is_ascii() {
            units += if ch.is_ascii_uppercase() { 0.62 } else { 0.52 };
        } else {
            units += 1.02;
        }
    }
    (units * font_size).max(font_size)
}

#[derive(Clone, Copy, Default)]
struct ScrollTrack {
    /// Time when the previous comment's right tail finishes entering the screen (x <= PLAY_RES_X).
    tail_entered_at: f64,
    /// Time when the previous comment completely exits the left edge (x + w <= 0).
    exits_left_at: f64,
}

enum CompiledFilter {
    Substring(String),
    Regex(Regex),
}

impl CompiledFilter {
    fn matches(&self, text: &str, lower: &str) -> bool {
        match self {
            CompiledFilter::Substring(sub) => lower.contains(sub),
            CompiledFilter::Regex(re) => re.is_match(text),
        }
    }
}

fn compile_filter_rules(rules: &[DanmakuFilterRule]) -> Vec<CompiledFilter> {
    rules
        .iter()
        .filter(|r| r.enabled && !r.pattern.trim().is_empty())
        .filter_map(|r| {
            let pat = r.pattern.trim();
            if r.is_regex {
                Regex::new(pat).ok().map(CompiledFilter::Regex)
            } else {
                Some(CompiledFilter::Substring(pat.to_lowercase()))
            }
        })
        .collect()
}

pub fn build_render_items(
    comments: &[DanmakuComment],
    rules: &[DanmakuFilterRule],
    to_simplified: bool,
    max_count: usize,
) -> Vec<DanmakuRenderItem> {
    let filters = compile_filter_rules(rules);
    let mut parsed: Vec<DanmakuRenderItem> = comments
        .iter()
        .filter_map(|c| {
            let mut pc = parse_p_attr(c, 0.0)?;
            if to_simplified {
                pc.text = traditional_to_simplified(&pc.text);
            }
            let text = pc.text.replace(['\r', '\n'], " ");
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            if !filters.is_empty() {
                let lower = trimmed.to_lowercase();
                if filters.iter().any(|f| f.matches(trimmed, &lower)) {
                    return None;
                }
            }
            Some(DanmakuRenderItem {
                t: pc.time,
                m: pc.mode,
                c: pc.color_rgb,
                s: trimmed.to_string(),
            })
        })
        .collect();

    parsed.sort_by(|a, b| a.t.total_cmp(&b.t));
    let limit = max_count.clamp(100, 30000);
    if parsed.len() > limit {
        let step = parsed.len() as f64 / limit as f64;
        let mut sampled = Vec::with_capacity(limit);
        for i in 0..limit {
            let idx = ((i as f64) * step) as usize;
            if let Some(item) = parsed.get(idx) {
                sampled.push(item.clone());
            }
        }
        parsed = sampled;
    }
    parsed
}

fn compute_scroll_region(
    display_area: f64,
    display_position: &str,
    line_height: f64,
) -> (f64, usize) {
    let top_margin = 16.0;
    let bottom_margin = 48.0;
    let full_h = PLAY_RES_Y - top_margin - bottom_margin;
    let usable_h = full_h * display_area.clamp(0.15, 1.0);
    let rows = ((usable_h / line_height).floor() as usize).max(2);
    let block_h = (rows as f64) * line_height;
    let start_y = match display_position.trim().to_ascii_lowercase().as_str() {
        "middle" | "center" => top_margin + ((full_h - block_h) / 2.0).max(0.0),
        "bottom" => (PLAY_RES_Y - bottom_margin - block_h).max(top_margin),
        _ => top_margin,
    };
    (start_y, rows)
}

/// Compiles DanDanPlay/Bilibili comments into a crisp vector ASS subtitle file for mpv `libass`.
/// Returns `(ass_content, total_count, after_filter_count, rendered_count)`.
pub fn compile_danmaku_to_ass(
    comments: &[DanmakuComment],
    cfg: &DanmakuSettings,
    rules: &[DanmakuFilterRule],
) -> (String, usize, usize, usize) {
    let total = comments.len();
    let filters = compile_filter_rules(rules);

    let mut parsed: Vec<ParsedComment> = comments
        .iter()
        .filter_map(|c| {
            let mut pc = parse_p_attr(c, cfg.time_shift_sec)?;
            if cfg.traditional_to_simplified {
                pc.text = traditional_to_simplified(&pc.text);
            }
            Some(pc)
        })
        .filter(|c| {
            match c.mode {
                4 if cfg.block_bottom => return false,
                5 if cfg.block_top => return false,
                1 | 2 | 3 if cfg.block_scroll => return false,
                _ => {}
            }
            if cfg.block_color && c.color_rgb != 0xFFFFFF {
                return false;
            }
            if !filters.is_empty() {
                let lower = c.text.to_lowercase();
                if filters.iter().any(|f| f.matches(&c.text, &lower)) {
                    return false;
                }
            }
            true
        })
        .collect();

    parsed.sort_by(|a, b| a.time.total_cmp(&b.time));
    let after_filter = parsed.len();

    // Uniform downsample if comment count exceeds max_count
    let max_count = cfg.max_count.clamp(100, 30000);
    if parsed.len() > max_count {
        let step = parsed.len() as f64 / max_count as f64;
        let mut sampled = Vec::with_capacity(max_count);
        for i in 0..max_count {
            let idx = ((i as f64) * step) as usize;
            if let Some(item) = parsed.get(idx) {
                sampled.push(item.clone());
            }
        }
        parsed = sampled;
    }

    let font_size = (cfg.font_size.clamp(18, 96)) as f64;
    let line_height = (font_size * 1.24).round();
    let opacity = cfg.opacity.clamp(0.05, 1.0);
    // ASS alpha: 00 = opaque, FF = transparent
    let alpha = ((1.0 - opacity) * 255.0).round() as u8;
    let outline_alpha = ((1.0 - opacity * 0.9) * 255.0).round() as u8;
    let shadow_alpha = ((1.0 - opacity * 0.55) * 255.0).round() as u8;
    let bold_flag = if cfg.bold { -1 } else { 0 };
    let outline = cfg.outline.clamp(0.0, 5.0);
    let scroll_dur = cfg.duration_sec.clamp(4.0, 24.0);
    let display_area = cfg.display_area.clamp(0.15, 1.0);
    let font_name = if cfg.font_name.trim().is_empty() {
        "Noto Sans CJK SC"
    } else {
        cfg.font_name.trim()
    };

    let shadow = if outline > 0.05 { 0.0 } else { 0.6 };
    let top_margin = 16.0;
    let bottom_margin = 48.0;
    let (scroll_start_y, scroll_rows) =
        compute_scroll_region(display_area, &cfg.display_position, line_height);
    let fixed_rows = (((PLAY_RES_Y * 0.42) / line_height).floor() as usize).max(2);

    let mut scroll_tracks = vec![ScrollTrack::default(); scroll_rows];
    let mut top_tracks = vec![0.0f64; fixed_rows];
    let mut bottom_tracks = vec![0.0f64; fixed_rows];

    let mut out = String::with_capacity(parsed.len().saturating_mul(110) + 1024);
    let _ = writeln!(out, "[Script Info]");
    let _ = writeln!(out, "Title: PrismPlay Danmaku");
    let _ = writeln!(out, "ScriptType: v4.00+");
    let _ = writeln!(out, "Collisions: Normal");
    let _ = writeln!(out, "PlayResX: {}", PLAY_RES_X as u32);
    let _ = writeln!(out, "PlayResY: {}", PLAY_RES_Y as u32);
    let _ = writeln!(out, "WrapStyle: 2");
    let _ = writeln!(out, "ScaledBorderAndShadow: yes");
    let _ = writeln!(out, "Timer: 100.0000");
    let _ = writeln!(out);
    let _ = writeln!(out, "[V4+ Styles]");
    let _ = writeln!(
        out,
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding"
    );
    let _ = writeln!(
        out,
        "Style: R2L,{font_name},{fs},&H{alpha:02X}FFFFFF,&H{alpha:02X}FFFFFF,&H{outline_alpha:02X}000000,&H{shadow_alpha:02X}000000,{bold_flag},0,0,0,100,100,0,0,1,{outline:.1},{shadow:.1},7,0,0,0,1",
        fs = font_size as u32
    );
    let _ = writeln!(
        out,
        "Style: TOP,{font_name},{fs},&H{alpha:02X}FFFFFF,&H{alpha:02X}FFFFFF,&H{outline_alpha:02X}000000,&H{shadow_alpha:02X}000000,{bold_flag},0,0,0,100,100,0,0,1,{outline:.1},{shadow:.1},8,0,0,0,1",
        fs = font_size as u32
    );
    let _ = writeln!(
        out,
        "Style: BTM,{font_name},{fs},&H{alpha:02X}FFFFFF,&H{alpha:02X}FFFFFF,&H{outline_alpha:02X}000000,&H{shadow_alpha:02X}000000,{bold_flag},0,0,0,100,100,0,0,1,{outline:.1},{shadow:.1},2,0,0,0,1",
        fs = font_size as u32
    );
    let _ = writeln!(out);
    let _ = writeln!(out, "[Events]");
    let _ = writeln!(
        out,
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
    );

    let mut rendered = 0usize;
    let gap_px = font_size * 0.9;

    for c in &parsed {
        let escaped = escape_ass_text(&c.text);
        if escaped.is_empty() {
            continue;
        }
        let color_tag = if c.color_rgb != 0xFFFFFF {
            format!("\\c&H{}&", rgb_to_ass_bgr(c.color_rgb))
        } else {
            String::new()
        };

        match c.mode {
            5 => {
                // Top fixed
                if let Some(row) = top_tracks.iter().position(|&free_at| c.time >= free_at) {
                    let end = c.time + FIXED_DURATION_SEC;
                    top_tracks[row] = end;
                    let y = (top_margin + (row as f64) * line_height).round() as i32;
                    let _ = writeln!(
                        out,
                        "Dialogue: 2,{},{},TOP,,0,0,0,,{{\\pos({},{y}){color_tag}}}{escaped}",
                        format_ass_time(c.time),
                        format_ass_time(end),
                        (PLAY_RES_X / 2.0) as i32,
                    );
                    rendered += 1;
                }
            }
            4 => {
                // Bottom fixed
                if let Some(row) = bottom_tracks.iter().position(|&free_at| c.time >= free_at) {
                    let end = c.time + FIXED_DURATION_SEC;
                    bottom_tracks[row] = end;
                    let y = (PLAY_RES_Y - bottom_margin - (row as f64) * line_height).round() as i32;
                    let _ = writeln!(
                        out,
                        "Dialogue: 2,{},{},BTM,,0,0,0,,{{\\pos({},{y}){color_tag}}}{escaped}",
                        format_ass_time(c.time),
                        format_ass_time(end),
                        (PLAY_RES_X / 2.0) as i32,
                    );
                    rendered += 1;
                }
            }
            _ => {
                // Right-to-left scrolling at uniform pixel velocity so adjacent comments glide smoothly together
                let width = estimate_text_width(&c.text, font_size);
                let total_dist = PLAY_RES_X + width;
                let ref_span = PLAY_RES_X + font_size * 6.0;
                let speed = ref_span / scroll_dur;
                let item_dur = total_dist / speed;
                let time_to_reach_left = PLAY_RES_X / speed;
                let tail_enter_dur = (width + gap_px) / speed;

                let chosen = scroll_tracks.iter().position(|tr| {
                    c.time >= tr.tail_entered_at && (c.time + time_to_reach_left) >= tr.exits_left_at
                });

                if let Some(row) = chosen {
                    let end = c.time + item_dur;
                    scroll_tracks[row] = ScrollTrack {
                        tail_entered_at: c.time + tail_enter_dur,
                        exits_left_at: end,
                    };
                    let y = (scroll_start_y + (row as f64) * line_height).round() as i32;
                    let x_start = PLAY_RES_X.round() as i32;
                    let x_end = -(width.ceil() as i32);
                    let _ = writeln!(
                        out,
                        "Dialogue: 1,{},{},R2L,,0,0,0,,{{\\move({x_start},{y},{x_end},{y}){color_tag}}}{escaped}",
                        format_ass_time(c.time),
                        format_ass_time(end),
                    );
                    rendered += 1;
                }
            }
        }
    }

    (out, total, after_filter, rendered)
}

/// Compute normalized density buckets (`0.0..=1.0`) for SVG danmaku heatmap rendering (T3.7).
pub fn compute_heatmap_buckets(
    comments: &[DanmakuComment],
    time_shift_sec: f64,
    duration_hint: Option<f64>,
    bucket_count: usize,
) -> DanmakuHeatmapData {
    let n = bucket_count.clamp(24, 360);
    let mut times: Vec<f64> = Vec::with_capacity(comments.len());
    let mut max_time = 0.0f64;
    for c in comments {
        if let Some(first) = c.p.split(',').next() {
            if let Ok(t) = first.trim().parse::<f64>() {
                let shifted = t + time_shift_sec;
                if shifted.is_finite() && shifted >= 0.0 {
                    if shifted > max_time {
                        max_time = shifted;
                    }
                    times.push(shifted);
                }
            }
        }
    }
    let duration = duration_hint
        .filter(|d| d.is_finite() && *d > 1.0)
        .unwrap_or_else(|| max_time.max(1.0));
    if times.is_empty() {
        return DanmakuHeatmapData {
            buckets: vec![0.0; n],
            raw_counts: vec![0; n],
            max_count: 0,
            duration_sec: duration,
        };
    }

    let mut counts = vec![0u32; n];
    for t in times {
        if t > duration {
            continue;
        }
        let idx = (((t / duration) * (n as f64)).floor() as usize).min(n - 1);
        counts[idx] = counts[idx].saturating_add(1);
    }

    // Mild 3-tap smoothing so SVG curve reflects sustained high-energy moments cleanly
    let max_count = counts.iter().copied().max().unwrap_or(0);
    let denom = (max_count.max(1)) as f32;
    let mut buckets = vec![0.0f32; n];
    for i in 0..n {
        let prev = if i > 0 { counts[i - 1] as f32 } else { counts[i] as f32 };
        let cur = counts[i] as f32;
        let next = if i + 1 < n { counts[i + 1] as f32 } else { counts[i] as f32 };
        let smooth = (prev * 0.2 + cur * 0.6 + next * 0.2) / denom;
        buckets[i] = (smooth * 1000.0).round() / 1000.0;
    }

    DanmakuHeatmapData {
        buckets,
        raw_counts: counts,
        max_count,
        duration_sec: duration,
    }
}

/// Fast built-in Traditional-to-Simplified Chinese converter for anime/drama danmaku (T3.7).
pub fn traditional_to_simplified(input: &str) -> String {
    static MAP: OnceLock<HashMap<char, char>> = OnceLock::new();
    let map = MAP.get_or_init(|| {
        const TRAD: &str = "萬與專業叢東絲丟兩嚴喪個丬豐臨為麗舉麼義烏樂喬習鄉書買亂爭於虧雲亙亞產畝親褻嚲億僅從侖倉儀們價眾優夥會伛傘偉傳傷倀倫傖偽佇體餘佛作傭僉俠侶僥偵側僑儈儕儂俁儔儼倆儷儉債傾傴僂償儲儺兒兌兗黨蘭關興茲養獸囅內岡冊寫軍農冢馮沖決況凍凈凄涼凌減湊凜幾鳳憑凱擊函鑿芻劃劉則剛創刪別剄剎劊劑剮劍剝劇勸辦務勵勁勞勢勳猛勱勻匭匯匱區協南單賣盧衛卻廳廁壓厭厙厲叄參對雙發變敘疊台號葉嘆聽啟吳吶嘔員咼嗆嗚詠呵啞噠曉嗶噦嘩嘰嘲嘴嘶嘸嘹嘻嘿噅噥嚌嚕嚙嚥嚳嚴囉囈蘇囑國圖團圓圍園國圇圈聖壓壘壙壞壟壩壯壺壽夠夢夥夾奪奮獎奧妝婦媽姍婭娛婁嬰嬸孫學孿寧寶實寵審憲宮寬賓寢對尋導壽將專尊層屆屬岡岩嶺嶽岸峽島峰嶠崢嶧嶺嶼嶽巋巒巔巰帥師帳帶幀幫幬幣幹並廣莊慶廬庫應廟龐廢廩開異棄張彌彎彈強歸當錄彥徹徑復從憶應懷態慍慘慚慟慢慣慼慮慰慶慷憂憊憐憑憲憶懇懈應懊懍懲懶懷懸懺懼懾戀戔戲戶拋挾捨掃授掉掌排掛採探接控推掩措揀揚換揮援損搖搜搞搬搭搶攜攝擺攤攪攢敵數斂斃斕斬斷無時晉晝暈暉暫暢曆曉曖曠書會朧東機殺雜權條來楊傑極構槍楓櫃檸柵標棧棟欄樹棲樣檢橢樓樂樞樣樸樹橋機橫櫻欄權次歡歐欲歎歸歲歷殘殞殤殺毀畢斃氣漢沒沖沙溝沒淪滬瀝瀟灑灘灣滅燈靈災爐爛爭為爺爾牆片版牘牽犧犛狀猶狂獨狹獅獄獎獸獵獻現理瑣瑤環璽瓊電畫暢疇疊療癒癡發皚監蓋盤盧睜瞞矚矯磚磯礙礦碼礎禮社視禍禦禪禱離種稱穀積穎穩競筆筍筑策籌簽簡算管節範築篋籃籩籟籠籤籌續繼纖細終組結絕絞絡給統絲經綁綜綠維綱網綴綸綻綺緊緒線締編緩緯練縛縣縫縮縱總績繁繃繆織繞繪繩繪繳繹繼繽續纏紅約級紀純綱納縱紛紙紋紡紐紓線紺紇練組紳細織終縐絆紼絀紹繹經給絢絨結絝繞絎繪給綻綜綠綴緇緬纜緹緲緝縕繅總縱繁繃織繕繚繞繡繒繳繹繼繽罌罰罵罷羅羈羊義群羨義羽習翹翻老聖聞聯聰聲職聽肅脅脈腳脫臉臘膩騰臥臨興舉舊艙艦艱艷藝節範薦草莊莖華萬落葉著葛葦蒼蘇蘋果蕩榮藥蘭蘿處虛號虧蟲蝦蝕蝸螞螢融蟲蟻蠅蠍衛衝補裝裡製複褲襲見觀規視覽覺親觸言訂計訊討訓託記訛訝訟訣訥訪設許訴診註證評詛識詐訴詞詢試詩話該詳誇認誕誘語誠誤說誦請諸諾讀課誰調諒論諺諱謀諜謊諧諤謂諷諭諮諳諺諦謎謝謠謗謙講謊謝謹證識譚譜警譯議護譽讀變讓讒讚谷豈豎豐貝貞負財貢貧貨販貪貫責貯貰貴貶買貸費貼賀貽貿賀賃賄資賈賊賑賓賜賞賠賢賣賤賦質賬賭賴賺購賽贊贈贏贛趙趕趨躍躒躑踴踐踏蹤躍車軌軒轉輪軟轟輕載較輔輛輩輝輟輥輜輸入辭農運近這進遠違連遲還適選遺遙遞邊邏鄧鄭鄰醫醬釀釋裡重野量金針釣鈍鈔鐘鋼欽鈞鉤鈕錢鉗鑽鐵鈴鉛鉚銘銳銷鋁鋅鋒鋤鋪鎖鋰鍋銹錯錦錫錮錄錐鍵鋸錳錢鍛鍍鎮鎳鎮鏡鐘鐵鑄鑒礦長門閃閉問闖閏閑間悶閘鬧閨聞閩閥閣閱閹閻闡闊隊陽陰陣階際陸陳險隨隱隸隻雄雅集雇雙雜雞離難雲電霧靈靜響頁頂頃項順須頑顧頓頒頌預顱領頗頸頡頰頭頻顆題額顏願類顧顯風飄飛食飢飯飲飾飽飼餅養餌餓餘館饒馬馭駝駐駕驗騎騙騷驅驕驗驚骨體高髮鬆鬥鬧鬱鬼魅魔魚魯鮮鯉鯨鳥鳴鴉鴨鴻鵝鶴鷹鹿麥麻黃點黨齊齋齒齡龍龜";
        const SIMP: &str = "万与专业丛东丝丢两严丧个丬丰临为丽举么义乌乐乔习乡书买乱争于亏云亘亚产亩亲亵亸亿仅从仑仓仪们价众优伙会伛伞伟传伤伥伦伧伪伫体余佛作佣佥侠侣侥侦侧侨侩侪侬俣俦俨俩俪俭债倾伛偻偿储傩儿兑兖党兰关兴兹养兽冁内冈册写军农冢冯冲决况冻净凄凉凌减凑凛几凤凭凯击函凿刍划刘则刚创删别刭刹刽剂剐剑剥剧劝办务励劲劳势勋猛劢匀匦汇匮区协南单卖卢卫却厅厕压厌厍厉叁参对双发变叙叠台号叶叹听启吴呐呕员呙呛呜咏呵哑哒哓哔哕哗叽嘲嘴嘶呒嘹嘻嘿噅哝哜噜啮咽喾严啰呓苏嘱国图团圆围园国囵圈圣压垒圹坏垄坝壮壶寿够梦伙夹夺奋奖奥妆妇妈姗娅娱娄婴婶孙学孪宁宝实宠审宪宫宽宾寝对寻导寿将专尊层届属冈岩岭岳岸峡岛峰峤峥峄岭屿岳岿峦巅巯帅师帐带帧帮帱币干并广庄庆庐库应庙庞废廪开异弃张弥弯弹强归当录彦彻径复从忆应怀态愠惨惭恸慢惯戚虑慰庆慷忧惫怜凭宪忆恳懈应懊懔惩懒怀悬忏惧慑恋戋戏户抛挟舍扫授掉掌排挂采探接控推掩措拣扬换挥援损摇搜搞搬搭抢携摄摆摊搅攒敌数敛毙斓斩断无时晋昼晕晖暂畅历晓暧旷书会胧东机杀杂权条来杨杰极构枪枫柜柠栅标栈栋栏树栖样检椭楼乐枢样朴树桥机横樱栏权次欢欧欲叹归岁历残陨殇杀毁毕毙气汉没冲沙沟没沦沪沥潇洒滩湾灭灯灵灾炉烂争为爷尔墙片版牍牵牺牦状犹狂独狭狮狱奖兽猎献现理琐瑶环玺琼电画畅畴叠疗愈痴发皑监盖盘卢睁瞒瞩矫砖矶碍矿码础礼社视祸御禅祷离种称谷积颖稳竞笔笋筑策筹签简算管节范筑箧篮笾籁笼签筹续继纤细终组结绝绞络给统丝经绑综绿维纲网缀纶绽绮紧绪线缔编缓纬练缚县缝缩纵总绩繁绷缪织绕绘绳绘缴绎继缤续缠红约级纪纯纲纳纵纷纸纹纺纽纾线绀纥练组绅细织终皱绊绋绌绍绎经给绚绒结绔绕绗绘给绽综绿缀缁缅缆缇缈缉缊缫总纵繁绷织缮缭绕绣缯缴绎继缤罂罚骂罢罗羁羊义群羡义羽习翘翻老圣闻联聪声职听肃胁脉脚脱脸腊腻腾卧临兴举旧舱舰艰艳艺节范荐草庄茎华万落叶著葛苇苍苏苹果荡荣药兰萝处虚号亏虫虾蚀蜗蚂萤融虫蚁蝇蝎卫冲补装里制复裤袭见观规视览觉亲触言订计讯讨训托记讹讶讼诀讷访设许诉诊注证评诅识诈诉词询试诗话该详夸认诞诱语诚误说诵请诸诺读课谁调谅论谚讳谋谍谎谐谔谓讽谕咨谙谚谛谜谢谣谤谦讲谎谢谨证识谭谱警译议护誉读变让谗赞谷岂竖丰贝贞负财贡贫货贩贪贯责贮贳贵贬买贷费贴贺贻贸贺赁贿资贾贼赈宾赐赏赔贤卖贱赋质账赌赖赚购赛赞赠赢赣赵赶趋跃跞踯踊践踏踪跃车轨轩转轮软轰轻载较辅辆辈辉辍辊辎输入辞农运近这进远违连迟还适选遗遥递边逻邓郑邻医酱酿释里重野量金针钓钝钞钟钢钦钧钩钮钱钳钻铁铃铅铆铭锐销铝锌锋锄铺锁锂锅锈错锦锡锢录锥键锯锰钱锻镀镇镍镇镜钟铁铸鉴矿长门闪闭问闯闰闲间闷闸闹闺闻闽阀阁阅阉阎阐阔队阳阴阵阶际陆陈险随隐隶只雄雅集雇双杂鸡离难云电雾灵静响页顶顷项顺须顽顾顿颁颂预颅领颇颈颉颊头频颗题额颜愿类顾显风飘飞食饥饭饮饰饱饲饼养饵饿余馆饶马驭驼驻驾验骑骗骚驱骄验惊骨体高发松斗闹郁鬼魅魔鱼鲁鲜鲤鲸鸟鸣鸦鸭鸿鹅鹤鹰鹿麦麻黄点党齐斋齿龄龙龟";
        let mut m = HashMap::with_capacity(1024);
        for (t, s) in TRAD.chars().zip(SIMP.chars()) {
            if t != s {
                m.insert(t, s);
            }
        }
        // Extra frequent anime/Bilibili/Bahamut danmaku characters
        for (t, s) in [
            ('麼', '么'), ('嗎', '吗'), ('吧', '吧'), ('喔', '哦'), ('欸', '诶'),
            ('這', '这'), ('裡', '里'), ('裏', '里'), ('邊', '边'), ('過', '过'),
            ('還', '还'), ('沒', '没'), ('點', '点'), ('開', '开'), ('關', '关'),
            ('發', '发'), ('後', '后'), ('麵', '面'), ('乾', '干'), ('幹', '干'),
            ('復', '复'), ('複', '复'), ('製', '制'), ('準', '准'), ('劃', '划'),
            ('畫', '画'), ('話', '话'), ('說', '说'), ('覺', '觉'), ('誰', '谁'),
            ('為', '为'), ('與', '与'), ('無', '无'), ('從', '从'), ('對', '对'),
            ('時', '时'), ('會', '会'), ('來', '来'), ('國', '国'), ('個', '个'),
            ('們', '们'), ('經', '经'), ('動', '动'), ('學', '学'), ('種', '种'),
            ('實', '实'), ('當', '当'), ('頭', '头'), ('現', '现'), ('機', '机'),
            ('體', '体'), ('點', '点'), ('給', '给'), ('樣', '样'), ('讓', '让'),
            ('進', '进'), ('應', '应'), ('該', '该'), ('條', '条'), ('長', '长'),
            ('問', '问'), ('題', '题'), ('間', '间'), ('聲', '声'), ('彈', '弹'),
            ('幕', '幕'), ('番', '番'), ('劇', '剧'), ('場', '场'), ('淚', '泪'),
            ('帥', '帅'), ('顏', '颜'), ('值', '值'), ('愛', '爱'), ('氣', '气'),
            ('戰', '战'), ('鬥', '斗'), ('殺', '杀'), ('斬', '斩'), ('劍', '剑'),
            ('魔', '魔'), ('龍', '龙'), ('鳳', '凤'), ('靈', '灵'), ('夢', '梦'),
            ('櫻', '樱'), ('貓', '猫'), ('狗', '狗'), ('龜', '龟'), ('鳥', '鸟'),
            ('魚', '鱼'), ('蟲', '虫'), ('馬', '马'), ('車', '车'), ('門', '门'),
            ('飛', '飞'), ('風', '风'), ('電', '电'), ('雲', '云'), ('霧', '雾'),
            ('雙', '双'), ('歡', '欢'), ('樂', '乐'), ('慘', '惨'), ('驚', '惊'),
            ('嚇', '吓'), ('笑', '笑'), ('哭', '哭'), ('戲', '戏'), ('演', '演'),
            ('員', '员'), ('導', '导'), ('編', '编'), ('畫', '画'), ('質', '质'),
            ('優', '优'), ('壞', '坏'), ('錯', '错'), ('爛', '烂'), ('強', '强'),
            ('弱', '弱'), ('難', '难'), ('輕', '轻'), ('鬆', '松'), ('緊', '紧'),
            ('張', '张'), ('絕', '绝'), ('對', '对'), ('真', '真'), ('假', '假'),
            ('總', '总'), ('結', '结'), ('局', '局'), ('續', '续'), ('集', '集'),
            ('預', '预'), ('告', '告'), ('片', '片'), ('尾', '尾'), ('曲', '曲'),
            ('歌', '歌'), ('詞', '词'), ('譯', '译'), ('組', '组'), ('謝', '谢'),
            ('感', '感'), ('恩', '恩'), ('報', '报'), ('數', '数'), ('據', '据'),
            ('網', '网'), ('絡', '络'), ('線', '线'), ('視', '视'), ('頻', '频'),
            ('圖', '图'), ('書', '书'), ('館', '馆'), ('醫', '医'), ('院', '院'),
            ('師', '师'), ('爺', '爷'), ('媽', '妈'), ('爸', '爸'), ('姊', '姐'),
            ('妹', '妹'), ('弟', '弟'), ('兄', '兄'), ('寶', '宝'), ('貝', '贝'),
            ('錢', '钱'), ('買', '买'), ('賣', '卖'), ('貴', '贵'), ('窮', '穷'),
            ('號', '号'), ('碼', '码'), ('證', '证'), ('認', '认'), ('識', '识'),
            ('記', '记'), ('憶', '忆'), ('忘', '忘'), ('懷', '怀'), ('念', '念'),
            ('變', '变'), ('態', '态'), ('瘋', '疯'), ('狂', '狂'), ('傻', '傻'),
            ('厲', '厉'), ('害', '害'), ('誇', '夸'), ('張', '张'), ('離', '离'),
            ('譜', '谱'), ('無', '无'), ('語', '语'), ('救', '救'), ('命', '命'),
            ('完', '完'), ('蛋', '蛋'), ('討', '讨'), ('厭', '厌'), ('煩', '烦'),
            ('惱', '恼'), ('開', '开'), ('心', '心'), ('滿', '满'), ('意', '意'),
            ('願', '愿'), ('望', '望'), ('運', '运'), ('轉', '转'), ('輪', '轮'),
            ('迴', '回'), ('歸', '归'), ('還', '还'), ('護', '护'), ('衛', '卫'),
            ('舉', '举'), ('報', '报'), ('違', '违'), ('規', '规'), ('劇', '剧'),
            ('透', '透'), ('黨', '党'), ('滾', '滚'), ('閉', '闭'), ('嘴', '嘴'),
            ('聽', '听'), ('見', '见'), ('觀', '观'), ('眾', '众'), ('評', '评'),
            ('論', '论'), ('區', '区'), ('贊', '赞'), ('讚', '赞'), ('賞', '赏'),
            ('幣', '币'), ('轉', '转'), ('發', '发'), ('訂', '订'), ('閱', '阅'),
            ('關', '关'), ('注', '注'), ('粉', '粉'), ('絲', '丝'), ('鐵', '铁'),
            ('桿', '杆'), ('壓', '压'), ('力', '力'), ('歲', '岁'), ('歷', '历'),
            ('史', '史'), ('紀', '纪'), ('錄', '录'), ('創', '创'), ('造', '造'),
            ('藝', '艺'), ('術', '术'), ('設', '设'), ('計', '计'), ('節', '节'),
            ('奏', '奏'), ('響', '响'), ('應', '应'), ('確', '确'), ('實', '实'),
            ('簡', '简'), ('單', '单'), ('嚴', '严'), ('肅', '肃'), ('謹', '谨'),
            ('慎', '慎'), ('專', '专'), ('業', '业'), ('殘', '残'), ('酷', '酷'),
            ('溫', '温'), ('暖', '暖'), ('溫', '温'), ('柔', '柔'), ('療', '疗'),
            ('癒', '愈'), ('致', '致'), ('鬱', '郁'), ('淚', '泪'), ('目', '目'),
            ('燃', '燃'), ('爆', '爆'), ('炸', '炸'), ('裂', '裂'), ('碎', '碎'),
            ('壞', '坏'), ('掉', '掉'), ('飛', '飞'), ('起', '起'), ('來', '来'),
            ('臺', '台'), ('灣', '湾'), ('香', '香'), ('港', '港'), ('東', '东'),
            ('京', '京'), ('亞', '亚'), ('歐', '欧'), ('華', '华'), ('萬', '万'),
            ('億', '亿'), ('兩', '两'), ('參', '参'), ('貳', '贰'), ('陸', '陆'),
            ('點', '点'), ('鐘', '钟'), ('秒', '秒'), ('準', '准'), ('備', '备'),
            ('搶', '抢'), ('熱', '热'), ('鬧', '闹'), ('紅', '红'), ('綠', '绿'),
            ('藍', '蓝'), ('黃', '黄'), ('黑', '黑'), ('銀', '银'), ('鐵', '铁'),
            ('銅', '铜'), ('鋼', '钢'), ('鑽', '钻'), ('礦', '矿'), ('寶', '宝'),
            ('聖', '圣'), ('賢', '贤'), ('神', '神'), ('仙', '仙'), ('俠', '侠'),
            ('盜', '盗'), ('賊', '贼'), ('獵', '猎'), ('獸', '兽'), ('狼', '狼'),
            ('獅', '狮'), ('虎', '虎'), ('豬', '猪'), ('雞', '鸡'), ('鴨', '鸭'),
            ('鵝', '鹅'), ('鶴', '鹤'), ('鷹', '鹰'), ('鴉', '鸦'), ('蟻', '蚁'),
            ('蠅', '蝇'), ('螢', '萤'), ('蝦', '虾'), ('蟹', '蟹'), ('鯨', '鲸'),
            ('鯉', '鲤'), ('鮮', '鲜'), ('飯', '饭'), ('飲', '饮'), ('餓', '饿'),
            ('飽', '饱'), ('餅', '饼'), ('館', '馆'), ('麵', '面'), ('湯', '汤'),
            ('燒', '烧'), ('烤', '烤'), ('鍋', '锅'), ('盤', '盘'), ('碗', '碗'),
            ('筷', '筷'), ('酒', '酒'), ('釀', '酿'), ('醬', '酱'), ('鹽', '盐'),
            ('糖', '糖'), ('藥', '药'), ('針', '针'), ('線', '线'), ('繩', '绳'),
            ('鎖', '锁'), ('鑰', '钥'), ('匙', '匙'), ('鏡', '镜'), ('燈', '灯'),
            ('爐', '炉'), ('牆', '墙'), ('窗', '窗'), ('樓', '楼'), ('閣', '阁'),
            ('橋', '桥'), ('島', '岛'), ('峽', '峡'), ('嶺', '岭'), ('嶽', '岳'),
            ('峰', '峰'), ('巖', '岩'), ('溝', '沟'), ('灘', '滩'), ('灑', '洒'),
            ('滅', '灭'), ('災', '灾'), ('爛', '烂'), ('煙', '烟'), ('霧', '雾'),
            ('雷', '雷'), ('閃', '闪'), ('靜', '静'), ('寧', '宁'), ('寬', '宽'),
            ('闊', '阔'), ('狹', '狭'), ('淺', '浅'), ('濁', '浊'), ('清', '清'),
            ('淨', '净'), ('涼', '凉'), ('凍', '冻'), ('淒', '凄'), ('凜', '凛'),
            ('葉', '叶'), ('樹', '树'), ('權', '权'), ('極', '极'), ('標', '标'),
            ('欄', '栏'), ('橫', '横'), ('檢', '检'), ('檔', '档'), ('案', '案'),
            ('樣', '样'), ('機', '机'), ('構', '构'), ('槍', '枪'), ('楓', '枫'),
            ('櫃', '柜'), ('檸', '柠'), ('樸', '朴'), ('雜', '杂'), ('條', '条'),
            ('來', '来'), ('傑', '杰'), ('獨', '独'), ('猶', '犹'), ('獄', '狱'),
            ('獻', '献'), ('環', '环'), ('瓊', '琼'), ('璽', '玺'), ('瑤', '瑶'),
            ('瑣', '琐'), ('疇', '畴'), ('疊', '叠'), ('監', '监'), ('蓋', '盖'),
            ('睜', '睁'), ('瞞', '瞒'), ('矚', '瞩'), ('矯', '矫'), ('磚', '砖'),
            ('礙', '碍'), ('礎', '础'), ('禮', '礼'), ('禍', '祸'), ('禦', '御'),
            ('禪', '禅'), ('禱', '祷'), ('稱', '称'), ('穀', '谷'), ('積', '积'),
            ('穎', '颖'), ('穩', '稳'), ('競', '竞'), ('筆', '笔'), ('筍', '笋'),
            ('築', '筑'), ('籌', '筹'), ('簽', '签'), ('籤', '签'), ('範', '范'),
            ('籃', '篮'), ('籠', '笼'), ('細', '细'), ('終', '终'), ('組', '组'),
            ('絞', '绞'), ('絡', '络'), ('統', '统'), ('綁', '绑'), ('綜', '综'),
            ('維', '维'), ('綱', '纲'), ('綴', '缀'), ('綸', '纶'), ('綻', '绽'),
            ('綺', '绮'), ('緒', '绪'), ('締', '缔'), ('緩', '缓'), ('緯', '纬'),
            ('練', '练'), ('縛', '缚'), ('縣', '县'), ('縫', '缝'), ('縮', '缩'),
            ('縱', '纵'), ('績', '绩'), ('繁', '繁'), ('繃', '绷'), ('織', '织'),
            ('繞', '绕'), ('繪', '绘'), ('繳', '缴'), ('繹', '绎'), ('繼', '继'),
            ('繽', '缤'), ('纏', '缠'), ('繡', '绣'), ('纜', '缆'), ('罰', '罚'),
            ('罵', '骂'), ('罷', '罢'), ('羅', '罗'), ('羈', '羁'), ('義', '义'),
            ('羨', '羡'), ('習', '习'), ('翹', '翘'), ('聞', '闻'), ('聯', '联'),
            ('聰', '聪'), ('職', '职'), ('肅', '肃'), ('脅', '胁'), ('脈', '脉'),
            ('腳', '脚'), ('脫', '脱'), ('臉', '脸'), ('臘', '腊'), ('膩', '腻'),
            ('騰', '腾'), ('臨', '临'), ('舊', '旧'), ('艙', '舱'), ('艦', '舰'),
            ('艱', '艰'), ('艷', '艳'), ('豔', '艳'), ('薦', '荐'), ('莊', '庄'),
            ('莖', '茎'), ('蕩', '荡'), ('榮', '荣'), ('蘭', '兰'), ('蘿', '萝'),
            ('處', '处'), ('虛', '虚'), ('虧', '亏'), ('蝕', '蚀'), ('蝸', '蜗'),
            ('螞', '蚂'), ('蠍', '蝎'), ('衝', '冲'), ('補', '补'), ('裝', '装'),
            ('褲', '裤'), ('襲', '袭'), ('觸', '触'), ('訊', '讯'), ('討', '讨'),
            ('訓', '训'), ('託', '托'), ('訛', '讹'), ('訝', '讶'), ('訟', '讼'),
            ('訣', '诀'), ('訪', '访'), ('許', '许'), ('訴', '诉'), ('診', '诊'),
            ('註', '注'), ('詛', '诅'), ('詐', '诈'), ('詢', '询'), ('試', '试'),
            ('詩', '诗'), ('詳', '详'), ('誕', '诞'), ('誘', '诱'), ('誠', '诚'),
            ('誤', '误'), ('誦', '诵'), ('請', '请'), ('諸', '诸'), ('諾', '诺'),
            ('讀', '读'), ('課', '课'), ('調', '调'), ('諒', '谅'), ('諺', '谚'),
            ('諱', '讳'), ('謀', '谋'), ('諜', '谍'), ('謊', '谎'), ('諧', '谐'),
            ('謂', '谓'), ('諷', '讽'), ('諭', '谕'), ('諮', '咨'), ('諳', '谙'),
            ('諦', '谛'), ('謎', '谜'), ('謠', '谣'), ('謗', '谤'), ('謙', '谦'),
            ('講', '讲'), ('譚', '谭'), ('議', '议'), ('譽', '誉'), ('讒', '谗'),
            ('豈', '岂'), ('豎', '竖'), ('豐', '丰'), ('貞', '贞'), ('負', '负'),
            ('財', '财'), ('貢', '贡'), ('貧', '贫'), ('貨', '货'), ('販', '贩'),
            ('貪', '贪'), ('貫', '贯'), ('責', '责'), ('貯', '贮'), ('貶', '贬'),
            ('貸', '贷'), ('費', '费'), ('貼', '贴'), ('賀', '贺'), ('貿', '贸'),
            ('賃', '赁'), ('賄', '贿'), ('資', '资'), ('賈', '贾'), ('賑', '赈'),
            ('賓', '宾'), ('賜', '赐'), ('賠', '赔'), ('賤', '贱'), ('賦', '赋'),
            ('賬', '账'), ('賭', '赌'), ('賴', '赖'), ('賺', '赚'), ('購', '购'),
            ('賽', '赛'), ('贈', '赠'), ('贏', '赢'), ('趙', '赵'), ('趕', '赶'),
            ('趨', '趋'), ('躍', '跃'), ('踴', '踊'), ('踐', '践'), ('蹤', '踪'),
            ('軌', '轨'), ('軒', '轩'), ('軟', '软'), ('轟', '轰'), ('載', '载'),
            ('較', '较'), ('輔', '辅'), ('輛', '辆'), ('輩', '辈'), ('輝', '辉'),
            ('輟', '辍'), ('輸', '输'), ('辭', '辞'), ('農', '农'), ('遠', '远'),
            ('連', '连'), ('遲', '迟'), ('適', '适'), ('選', '选'), ('遺', '遗'),
            ('遙', '遥'), ('遞', '递'), ('邏', '逻'), ('鄧', '邓'), ('鄭', '郑'),
            ('鄰', '邻'), ('釋', '释'), ('釣', '钓'), ('鈍', '钝'), ('鈔', '钞'),
            ('欽', '钦'), ('鈞', '钧'), ('鉤', '钩'), ('鈕', '钮'), ('鉗', '钳'),
            ('鈴', '铃'), ('鉛', '铅'), ('鉚', '铆'), ('銘', '铭'), ('銳', '锐'),
            ('銷', '销'), ('鋁', '铝'), ('鋅', '锌'), ('鋒', '锋'), ('鋤', '锄'),
            ('鋪', '铺'), ('鋰', '锂'), ('銹', '锈'), ('錦', '锦'), ('錫', '锡'),
            ('錮', '锢'), ('錐', '锥'), ('鍵', '键'), ('鋸', '锯'), ('錳', '锰'),
            ('鍛', '锻'), ('鍍', '镀'), ('鎮', '镇'), ('鎳', '镍'), ('鑄', '铸'),
            ('鑒', '鉴'), ('闖', '闯'), ('閏', '闰'), ('閑', '闲'), ('閒', '闲'),
            ('悶', '闷'), ('閘', '闸'), ('閨', '闺'), ('閩', '闽'), ('閥', '阀'),
            ('閱', '阅'), ('闡', '阐'), ('隊', '队'), ('陽', '阳'), ('陰', '阴'),
            ('陣', '阵'), ('階', '阶'), ('際', '际'), ('陸', '陆'), ('陳', '陈'),
            ('險', '险'), ('隨', '随'), ('隱', '隐'), ('隸', '隶'), ('隻', '只'),
            ('雇', '雇'), ('頁', '页'), ('頂', '顶'), ('頃', '顷'), ('項', '项'),
            ('順', '顺'), ('須', '须'), ('頑', '顽'), ('顧', '顾'), ('頓', '顿'),
            ('頒', '颁'), ('頌', '颂'), ('顱', '颅'), ('領', '领'), ('頗', '颇'),
            ('頸', '颈'), ('頰', '颊'), ('顆', '颗'), ('額', '额'), ('類', '类'),
            ('顯', '显'), ('飄', '飘'), ('飢', '饥'), ('飾', '饰'), ('飼', '饲'),
            ('養', '养'), ('餌', '饵'), ('餘', '余'), ('饒', '饶'), ('馭', '驭'),
            ('駝', '驼'), ('駐', '驻'), ('駕', '驾'), ('驗', '验'), ('騎', '骑'),
            ('騙', '骗'), ('騷', '骚'), ('驅', '驱'), ('驕', '骄'), ('髮', '发'),
            ('鬧', '闹'), ('魯', '鲁'), ('鳴', '鸣'), ('鴻', '鸿'), ('麥', '麦'),
            ('齊', '齐'), ('齋', '斋'), ('齒', '齿'), ('齡', '龄'),
        ] {
            if t != s {
                m.insert(t, s);
            }
        }
        m
    });
    input
        .chars()
        .map(|c| map.get(&c).copied().unwrap_or(c))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_xml_and_unescapes_entities() {
        let xml = r#"<i><d p="12.34,1,25,16711680,1700000000,0,abc,9001">A &amp; B &lt;3</d><d p="20.0,5,25,16777215,1700000001,0,def,9002">顶部字幕</d></i>"#;
        let comments = parse_xml_danmaku(xml);
        assert_eq!(comments.len(), 2);
        assert_eq!(comments[0].m, "A & B <3");
        assert_eq!(comments[0].cid, 9001);
        assert_eq!(comments[1].m, "顶部字幕");
    }

    #[test]
    fn parses_single_quote_and_cdata_xml_danmaku() {
        let xml = r#"<i><d p='5.5,1,25,16777215,0,0,0,42'><![CDATA[测试<CDATA>弹幕]]></d></i>"#;
        let comments = parse_xml_danmaku(xml);
        assert_eq!(comments.len(), 1);
        assert_eq!(comments[0].m, "测试<CDATA>弹幕");
        assert_eq!(comments[0].cid, 42);
    }

    #[test]
    fn converts_rgb_to_ass_bgr() {
        assert_eq!(rgb_to_ass_bgr(0xFF0000), "0000FF"); // red
        assert_eq!(rgb_to_ass_bgr(0x10B981), "81B910"); // emerald
    }

    #[test]
    fn compiles_ass_with_filtering_and_collision_avoidance() {
        let comments = vec![
            DanmakuComment { p: "1.0,1,25,16711680,0,0,u,1".into(), m: "第一条{测试}".into(), cid: 1 },
            DanmakuComment { p: "1.1,1,25,16777215,0,0,u,2".into(), m: "第二条紧跟".into(), cid: 2 },
            DanmakuComment { p: "2.0,1,25,16777215,0,0,u,3".into(), m: "这是剧透内容".into(), cid: 3 },
            DanmakuComment { p: "3.0,5,25,65280,0,0,u,4".into(), m: "高能预警".into(), cid: 4 },
        ];
        let rules = vec![DanmakuFilterRule {
            id: 1,
            pattern: "剧透".into(),
            is_regex: false,
            enabled: true,
            note: "".into(),
        }];
        let cfg = DanmakuSettings::default();
        let (ass, total, filtered, rendered) = compile_danmaku_to_ass(&comments, &cfg, &rules);
        assert_eq!(total, 4);
        assert_eq!(filtered, 3);
        assert_eq!(rendered, 3);
        assert!(ass.contains("WrapStyle: 2"));
        assert!(ass.contains(r"第一条\{测试\}"));
        assert!(ass.contains(r"\c&H0000FF&"));
        assert!(!ass.contains("剧透"));
        // Two simultaneous scroll comments should be placed on distinct Y tracks
        let move_lines: Vec<&str> = ass.lines().filter(|l| l.contains("\\move(")).collect();
        assert_eq!(move_lines.len(), 2);
        assert_ne!(
            move_lines[0].split(',').nth(10),
            move_lines[1].split(',').nth(10)
        );
    }

    #[test]
    fn supports_display_position_and_render_items() {
        let (top_y, rows) = compute_scroll_region(0.3, "top", 50.0);
        let (mid_y, mid_rows) = compute_scroll_region(0.3, "middle", 50.0);
        let (btm_y, btm_rows) = compute_scroll_region(0.3, "bottom", 50.0);
        assert_eq!(rows, mid_rows);
        assert_eq!(rows, btm_rows);
        assert!(top_y < mid_y && mid_y < btm_y);

        let comments = vec![
            DanmakuComment { p: "5.0,1,25,16777215,0,0,u,1".into(), m: "劇透彈幕".into(), cid: 1 },
            DanmakuComment { p: "1.5,5,25,65280,0,0,u,2".into(), m: "畫面好美".into(), cid: 2 },
        ];
        let rules = vec![DanmakuFilterRule {
            id: 1,
            pattern: "剧透".into(),
            is_regex: false,
            enabled: true,
            note: String::new(),
        }];
        let items = build_render_items(&comments, &rules, true, 100);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].s, "画面好美");
        assert_eq!(items[0].m, 5);
        assert_eq!(items[0].c, 65280);
    }
}
