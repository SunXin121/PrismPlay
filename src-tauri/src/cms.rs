use crate::db::{Database, KV_CONFIG_FILE};
use crate::error::{AppError, AppResult};
use crate::filename::parse_video_filename;
use crate::http_client::{ssrf_redirect_policy, DEFAULT_BROWSER_UA};
pub use crate::media_util::quote_unsafe_json_integers;
use crate::models::{
    CmsCategoryNode, CmsEpisode, CmsPagedResult, CmsPlayGroup, CmsVideoItem, ConfigMergeSummary,
    ConfigSubscriptionSettings, CustomCategoryItem, LiveSourceStub, MediaEpisodeItem,
    MediaPlayLine, SourceValidationResult, UnifiedPlaySession, VideoSourceConfig,
};
use chrono::Utc;
use quick_xml::events::Event;
use quick_xml::Reader;
use regex::Regex;
use reqwest::{Client, Proxy};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use url::Url;

const CMS_USER_AGENT: &str = DEFAULT_BROWSER_UA;
const MAX_CMS_BODY_BYTES: usize = 12 * 1024 * 1024;
const MAX_CONFIG_BODY_BYTES: usize = 8 * 1024 * 1024;

/// Exact sensitive / adult category keywords mirrored from `mtvpls/MoonTVPlus/src/lib/yellow.ts`.
pub const YELLOW_WORDS: &[&str] = &[
    "伦理片",
    "福利",
    "里番动漫",
    "门事件",
    "萝莉少女",
    "制服诱惑",
    "国产传媒",
    "cosplay",
    "黑丝诱惑",
    "无码",
    "日本无码",
    "有码",
    "日本有码",
    "SWAG",
    "网红主播",
    "色情片",
    "同性片",
    "福利视频",
    "福利片",
    "写真热舞",
    "倫理片",
    "理论片",
    "韩国伦理",
    "港台三级",
    "电影解说",
    "伦理",
    "日本伦理",
];

pub fn is_yellow_category(type_name: &str) -> bool {
    let trimmed = type_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    YELLOW_WORDS.iter().any(|word| {
        if word.is_ascii() {
            lower.contains(&word.to_ascii_lowercase())
        } else {
            trimmed.contains(word)
        }
    })
}

pub fn is_category_allowed(type_name: &str, disable_yellow_filter: bool) -> bool {
    disable_yellow_filter || !is_yellow_category(type_name)
}

pub fn clean_html_tags(input: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    static WS_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]*>").unwrap());
    let ws_re = WS_RE.get_or_init(|| Regex::new(r"\s+").unwrap());

    let no_tags = tag_re.replace_all(input, " ");
    let decoded = no_tags
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&mdash;", "—")
        .replace("&hellip;", "…");
    ws_re.replace_all(decoded.trim(), " ").to_string()
}

fn extract_year_4(raw: &str) -> String {
    static YEAR_RE: OnceLock<Regex> = OnceLock::new();
    let re = YEAR_RE.get_or_init(|| Regex::new(r"(?:^|[^0-9])((?:19|20)\d{2})(?:[^0-9]|$)").unwrap());
    re.captures(raw)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .unwrap_or_default()
}

fn looks_like_m3u8(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let path_part = lower.split(['?', '#']).next().unwrap_or(&lower);
    path_part.ends_with(".m3u8") || path_part.ends_with(".m3u")
}

fn looks_like_direct_video(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let path_part = lower.split(['?', '#']).next().unwrap_or(&lower);
    looks_like_m3u8(url)
        || path_part.ends_with(".mp4")
        || path_part.ends_with(".mkv")
        || path_part.ends_with(".flv")
        || path_part.ends_with(".webm")
        || path_part.ends_with(".ts")
        || path_part.ends_with(".mov")
}

/// Score a play group so HLS (.m3u8) groups rank first, then direct video, then episode count.
fn play_group_score(group: &CmsPlayGroup) -> (u8, usize) {
    if group.episodes.is_empty() {
        return (0, 0);
    }
    let m3u8_cnt = group
        .episodes
        .iter()
        .filter(|e| looks_like_m3u8(&e.url))
        .count();
    let direct_cnt = group
        .episodes
        .iter()
        .filter(|e| looks_like_direct_video(&e.url))
        .count();
    let name_lower = group.name.to_ascii_lowercase();
    let tier = if m3u8_cnt > 0 {
        if m3u8_cnt == group.episodes.len() {
            4
        } else {
            3
        }
    } else if direct_cnt > 0 || name_lower.contains("m3u8") {
        2
    } else {
        1
    };
    (tier, group.episodes.len())
}

/// Parse MacCMS `vod_play_from` & `vod_play_url` multi-play-group format (`$$$` / `#` / `$`).
pub fn parse_play_groups(play_from: &str, play_url: &str) -> Vec<CmsPlayGroup> {
    let url_trimmed = play_url.trim();
    if url_trimmed.is_empty() {
        return Vec::new();
    }
    let from_parts: Vec<&str> = if play_from.trim().is_empty() {
        Vec::new()
    } else {
        play_from.split("$$$").map(str::trim).collect()
    };
    let url_parts: Vec<&str> = url_trimmed.split("$$$").collect();

    let mut groups = Vec::new();
    let mut seen_names: HashMap<String, usize> = HashMap::new();

    for (g_idx, raw_group) in url_parts.iter().enumerate() {
        let mut episodes = Vec::new();
        for (e_idx, entry) in raw_group.split('#').enumerate() {
            let entry = entry.trim();
            if entry.is_empty() {
                continue;
            }
            let (ep_name, ep_url) = if let Some((left, right)) = entry.split_once('$') {
                let u = right.trim();
                let n = left.trim();
                if u.is_empty() {
                    continue;
                }
                let final_name = if n.is_empty() {
                    format!("第{}集", e_idx + 1)
                } else {
                    n.to_string()
                };
                (final_name, u.to_string())
            } else if entry.starts_with("http://") || entry.starts_with("https://") {
                (format!("第{}集", e_idx + 1), entry.to_string())
            } else {
                continue;
            };

            if ep_url.starts_with("http://") || ep_url.starts_with("https://") {
                episodes.push(CmsEpisode {
                    name: ep_name,
                    url: ep_url,
                });
            }
        }

        if episodes.is_empty() {
            continue;
        }

        let base_name = from_parts
            .get(g_idx)
            .copied()
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("线路{}", g_idx + 1));
        let count = seen_names.entry(base_name.clone()).or_insert(0);
        *count += 1;
        let name = if *count == 1 {
            base_name
        } else {
            format!("{base_name} ({count})")
        };

        groups.push(CmsPlayGroup { name, episodes });
    }

    // Put best playable (M3U8 / direct video / most episodes) group first while preserving all groups
    groups.sort_by_key(|g| std::cmp::Reverse(play_group_score(g)));
    groups
}

fn extract_m3u8_from_content(content: &str) -> Vec<CmsEpisode> {
    static M3U8_RE: OnceLock<Regex> = OnceLock::new();
    let re = M3U8_RE.get_or_init(|| Regex::new(r#"https?://[^"'\s<>()]+?\.m3u8(?:\?[^"'\s<>()]*)?"#).unwrap());
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in re.find_iter(content) {
        let url = m.as_str().trim().to_string();
        if seen.insert(url.clone()) {
            out.push(CmsEpisode {
                name: format!("第{}集", out.len() + 1),
                url,
            });
        }
    }
    out
}

fn val_as_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn val_as_usize(v: Option<&Value>) -> usize {
    match v {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as usize,
        Some(Value::String(s)) => s.trim().parse::<usize>().unwrap_or(0),
        _ => 0,
    }
}

fn val_as_i64(v: Option<&Value>) -> Option<i64> {
    match v {
        Some(Value::Number(n)) => n.as_i64(),
        Some(Value::String(s)) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn val_as_f64(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64().filter(|f| f.is_finite() && *f > 0.0),
        Some(Value::String(s)) => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite() && *f > 0.0),
        _ => None,
    }
}

#[derive(Default)]
struct RawCmsVideoFields {
    id: String,
    title: String,
    poster: String,
    year_raw: String,
    content_raw: String,
    type_name: String,
    vod_class: String,
    vod_remarks: String,
    vod_total: Option<i64>,
    douban_id: Option<i64>,
    rating: Option<f64>,
    play_groups: Vec<CmsPlayGroup>,
}

fn build_cms_video_item(site: &VideoSourceConfig, raw: RawCmsVideoFields) -> CmsVideoItem {
    let RawCmsVideoFields {
        id,
        title,
        poster,
        year_raw,
        content_raw,
        type_name,
        vod_class,
        vod_remarks,
        vod_total,
        douban_id,
        rating,
        play_groups,
    } = raw;
    let mut groups = play_groups;
    if groups.is_empty() && !content_raw.is_empty() {
        let fallback = extract_m3u8_from_content(&content_raw);
        if !fallback.is_empty() {
            groups.push(CmsPlayGroup {
                name: "默认线路".to_string(),
                episodes: fallback,
            });
        }
    }

    let (episodes, episodes_titles) = if let Some(primary) = groups.first() {
        (
            primary.episodes.iter().map(|e| e.url.clone()).collect(),
            primary.episodes.iter().map(|e| e.name.clone()).collect(),
        )
    } else {
        (Vec::new(), Vec::new())
    };
    let episode_count = episodes.len();

    static WS_RE: OnceLock<Regex> = OnceLock::new();
    let ws_re = WS_RE.get_or_init(|| Regex::new(r"\s+").unwrap());
    let clean_title = ws_re.replace_all(title.trim(), " ").to_string();

    CmsVideoItem {
        id,
        title: clean_title,
        poster: poster.trim().to_string(),
        year: extract_year_4(&year_raw),
        desc: clean_html_tags(&content_raw),
        type_name: type_name.trim().to_string(),
        vod_class: vod_class.trim().to_string(),
        vod_remarks: vod_remarks.trim().to_string(),
        vod_total,
        douban_id: douban_id.filter(|d| *d > 0),
        rating,
        source: site.key.clone(),
        source_name: site.name.clone(),
        source_kind: "cms".to_string(),
        proxy_mode: site.proxy_mode,
        episode_count,
        play_groups: groups,
        episodes,
        episodes_titles,
    }
}

/// Auto-detect and parse either MacCMS JSON or XML responses into `CmsPagedResult`.
/// Returns `(result, "json" | "xml")`.
pub fn parse_cms_response(
    raw_body: &str,
    site: &VideoSourceConfig,
    requested_page: usize,
    disable_yellow_filter: bool,
) -> AppResult<(CmsPagedResult, &'static str)> {
    let cleaned = raw_body.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return Err(AppError::msg("采集站返回空响应"));
    }
    if cleaned.starts_with('<') {
        let lower_head: String = cleaned.chars().take(128).collect::<String>().to_ascii_lowercase();
        if lower_head.contains("<!doctype html") || lower_head.starts_with("<html") {
            return Err(AppError::msg("采集站返回了 HTML 页面而非 JSON/XML 数据"));
        }
        let parsed = parse_cms_xml(cleaned, site, requested_page, disable_yellow_filter)?;
        Ok((parsed, "xml"))
    } else {
        let parsed = parse_cms_json(cleaned, site, requested_page, disable_yellow_filter)?;
        Ok((parsed, "json"))
    }
}

fn parse_cms_json(
    raw_json: &str,
    site: &VideoSourceConfig,
    requested_page: usize,
    disable_yellow_filter: bool,
) -> AppResult<CmsPagedResult> {
    let safe_json = quote_unsafe_json_integers(raw_json);
    let root: Value = serde_json::from_str(&safe_json)
        .map_err(|e| AppError::msg(format!("CMS JSON 解析失败: {e}")))?;

    let mut categories = Vec::new();
    if let Some(arr) = root.get("class").and_then(Value::as_array) {
        for item in arr {
            let id = val_as_string(item.get("type_id"));
            let name = val_as_string(item.get("type_name"));
            if id.is_empty() || name.is_empty() {
                continue;
            }
            if !is_category_allowed(&name, disable_yellow_filter) {
                continue;
            }
            let pid_raw = val_as_string(item.get("type_pid"));
            let pid = if pid_raw.is_empty() {
                "0".to_string()
            } else {
                pid_raw
            };
            categories.push(CmsCategoryNode { id, name, pid });
        }
    }

    let mut results = Vec::new();
    if let Some(list) = root.get("list").and_then(Value::as_array) {
        for item in list {
            let id = val_as_string(item.get("vod_id"));
            let title = val_as_string(item.get("vod_name"));
            if id.is_empty() || title.is_empty() {
                continue;
            }
            let type_name = val_as_string(item.get("type_name"));
            if !is_category_allowed(&type_name, disable_yellow_filter) {
                continue;
            }
            let play_from = val_as_string(item.get("vod_play_from"));
            let play_url = val_as_string(item.get("vod_play_url"));
            let groups = parse_play_groups(&play_from, &play_url);
            let rating = val_as_f64(item.get("vod_douban_score"))
                .or_else(|| val_as_f64(item.get("vod_score")));

            results.push(build_cms_video_item(
                site,
                RawCmsVideoFields {
                    id,
                    title,
                    poster: val_as_string(item.get("vod_pic")),
                    year_raw: val_as_string(item.get("vod_year")),
                    content_raw: val_as_string(item.get("vod_content")),
                    type_name,
                    vod_class: val_as_string(item.get("vod_class")),
                    vod_remarks: val_as_string(item.get("vod_remarks")),
                    vod_total: val_as_i64(item.get("vod_total")),
                    douban_id: val_as_i64(item.get("vod_douban_id")),
                    rating,
                    play_groups: groups,
                },
            ));
        }
    }

    let page = {
        let p = val_as_usize(root.get("page"));
        if p > 0 { p } else { requested_page.max(1) }
    };
    let page_count = {
        let pc = val_as_usize(root.get("pagecount"));
        if pc > 0 {
            pc
        } else if results.is_empty() {
            0
        } else {
            1
        }
    };
    let total = {
        let t = val_as_usize(root.get("total"));
        if t > 0 { t } else { results.len() }
    };

    Ok(CmsPagedResult {
        categories,
        results,
        total,
        page,
        page_count,
    })
}

fn parse_cms_xml(
    raw_xml: &str,
    site: &VideoSourceConfig,
    requested_page: usize,
    disable_yellow_filter: bool,
) -> AppResult<CmsPagedResult> {
    let mut reader = Reader::from_str(raw_xml);
    reader.config_mut().trim_text(false);
    reader.config_mut().check_end_names = false;

    let mut categories = Vec::new();
    let mut results = Vec::new();
    let mut page = requested_page.max(1);
    let mut page_count = 0usize;
    let mut total = 0usize;

    let mut in_class = false;
    let mut in_ty = false;
    let mut ty_id = String::new();
    let mut ty_pid = String::from("0");
    let mut ty_name = String::new();

    #[derive(Default)]
    struct XmlVideoAcc {
        id: String,
        name: String,
        pic: String,
        year: String,
        type_name: String,
        note: String,
        des: String,
        score: String,
        douban_id: String,
        play_froms: Vec<String>,
        play_urls: Vec<String>,
    }

    let mut current_video: Option<XmlVideoAcc> = None;
    let mut current_tag = String::new();
    let mut current_dd_flag = String::new();
    let mut text_buf = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "class" => in_class = true,
                    "ty" if in_class => {
                        in_ty = true;
                        ty_id.clear();
                        ty_pid = "0".to_string();
                        ty_name.clear();
                        for attr in e.attributes().flatten() {
                            let k = attr.key.as_ref().to_ascii_lowercase();
                            let v = attr.normalized_value(Default::default()).map(|c| c.into_owned()).unwrap_or_default();
                            if k == "id" {
                                ty_id = v.trim().to_string();
                            } else if k == "pid" && !v.trim().is_empty() {
                                ty_pid = v.trim().to_string();
                            }
                        }
                    }
                    "list" => {
                        for attr in e.attributes().flatten() {
                            let k = attr.key.as_ref().to_ascii_lowercase();
                            let v = attr.normalized_value(Default::default()).map(|c| c.into_owned()).unwrap_or_default();
                            match k.as_str() {
                                "page" => {
                                    if let Ok(n) = v.trim().parse::<usize>() {
                                        if n > 0 {
                                            page = n;
                                        }
                                    }
                                }
                                "pagecount" => {
                                    if let Ok(n) = v.trim().parse::<usize>() {
                                        page_count = n;
                                    }
                                }
                                "recordcount" | "total" => {
                                    if let Ok(n) = v.trim().parse::<usize>() {
                                        total = n;
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    "video" => {
                        current_video = Some(XmlVideoAcc::default());
                        current_tag.clear();
                        text_buf.clear();
                    }
                    "dd" if current_video.is_some() => {
                        current_tag = "dd".to_string();
                        current_dd_flag.clear();
                        text_buf.clear();
                        for attr in e.attributes().flatten() {
                            let k = attr.key.as_ref().to_ascii_lowercase();
                            if k == "flag" {
                                current_dd_flag = attr
                                    .normalized_value(Default::default())
                                    .map(|c| c.into_owned())
                                    .unwrap_or_default()
                                    .trim()
                                    .to_string();
                            }
                        }
                    }
                    other if current_video.is_some() => {
                        current_tag = other.to_string();
                        text_buf.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(e)) => {
                let raw_t: &str = e.as_ref();
                let unescaped = quick_xml::escape::unescape(raw_t)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| raw_t.to_string());
                if in_ty {
                    ty_name.push_str(&unescaped);
                } else if current_video.is_some() && !current_tag.is_empty() {
                    text_buf.push_str(&unescaped);
                }
            }
            Ok(Event::CData(e)) => {
                let s: &str = e.as_ref();
                if in_ty {
                    ty_name.push_str(s);
                } else if current_video.is_some() && !current_tag.is_empty() {
                    text_buf.push_str(s);
                }
            }
            Ok(Event::End(e)) => {
                let tag = e.local_name().as_ref().to_ascii_lowercase();
                match tag.as_str() {
                    "class" => in_class = false,
                    "ty" if in_ty => {
                        in_ty = false;
                        let name = ty_name.trim().to_string();
                        if !ty_id.is_empty()
                            && !name.is_empty()
                            && is_category_allowed(&name, disable_yellow_filter)
                        {
                            categories.push(CmsCategoryNode {
                                id: ty_id.clone(),
                                name,
                                pid: ty_pid.clone(),
                            });
                        }
                    }
                    "video" => {
                        if let Some(acc) = current_video.take() {
                            if !acc.id.is_empty()
                                && !acc.name.is_empty()
                                && is_category_allowed(&acc.type_name, disable_yellow_filter)
                            {
                                let joined_from = acc.play_froms.join("$$$");
                                let joined_url = acc.play_urls.join("$$$");
                                let groups = parse_play_groups(&joined_from, &joined_url);
                                let douban_id = acc.douban_id.trim().parse::<i64>().ok();
                                let rating = acc
                                    .score
                                    .trim()
                                    .parse::<f64>()
                                    .ok()
                                    .filter(|f| f.is_finite() && *f > 0.0);
                                results.push(build_cms_video_item(
                                    site,
                                    RawCmsVideoFields {
                                        id: acc.id,
                                        title: acc.name,
                                        poster: acc.pic,
                                        year_raw: acc.year,
                                        content_raw: acc.des,
                                        type_name: acc.type_name,
                                        vod_remarks: acc.note,
                                        douban_id,
                                        rating,
                                        play_groups: groups,
                                        ..Default::default()
                                    },
                                ));
                            }
                        }
                        current_tag.clear();
                        text_buf.clear();
                    }
                    other if current_video.is_some() && current_tag == other => {
                        if let Some(ref mut acc) = current_video {
                            let val = text_buf.trim().to_string();
                            match other {
                                "id" => acc.id = val,
                                "name" => acc.name = val,
                                "pic" => acc.pic = val,
                                "year" => acc.year = val,
                                "type" => acc.type_name = val,
                                "note" => acc.note = val,
                                "des" | "content" => acc.des = val,
                                "score" | "douban_score" => acc.score = val,
                                "douban_id" => acc.douban_id = val,
                                "dd" if !val.is_empty() => {
                                    acc.play_froms.push(if current_dd_flag.is_empty() {
                                        format!("线路{}", acc.play_froms.len() + 1)
                                    } else {
                                        current_dd_flag.clone()
                                    });
                                    acc.play_urls.push(val);
                                }
                                _ => {}
                            }
                        }
                        current_tag.clear();
                        text_buf.clear();
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(AppError::msg(format!("CMS XML 解析失败: {e}")));
            }
            _ => {}
        }
    }

    if total == 0 {
        total = results.len();
    }
    if page_count == 0 && !results.is_empty() {
        page_count = 1;
    }

    Ok(CmsPagedResult {
        categories,
        results,
        total,
        page,
        page_count,
    })
}

fn append_query_params(base_api: &str, pairs: &[(&str, &str)]) -> AppResult<String> {
    let mut url = Url::parse(base_api.trim())
        .map_err(|e| AppError::msg(format!("无效的采集源 API 地址: {e}")))?;
    match url.scheme() {
        "http" | "https" => {}
        other => return Err(AppError::msg(format!("不支持的协议: {other}"))),
    }
    {
        let mut qp = url.query_pairs_mut();
        for (k, v) in pairs {
            qp.append_pair(k, v);
        }
    }
    Ok(url.to_string())
}

/// Convert a parsed `CmsVideoItem` into a `UnifiedPlaySession` with all play groups as selectable `lines`.
pub fn cms_video_to_unified_session(
    site: &VideoSourceConfig,
    item: &CmsVideoItem,
) -> UnifiedPlaySession {
    let proxy_mode = if site.proxy_mode { "vod_m3u8" } else { "auto" };
    let mut lines: Vec<MediaPlayLine> = item
        .play_groups
        .iter()
        .enumerate()
        .map(|(g_idx, group)| {
            let episodes: Vec<MediaEpisodeItem> = group
                .episodes
                .iter()
                .enumerate()
                .map(|(e_idx, ep)| {
                    let parsed = parse_video_filename(&ep.name);
                    let mut tags = parsed.quality_tags;
                    if looks_like_m3u8(&ep.url) && !tags.iter().any(|t| t == "M3U8") {
                        tags.push("M3U8".to_string());
                    }
                    MediaEpisodeItem {
                        id: format!("g{g_idx}-ep{e_idx}"),
                        name: ep.name.clone(),
                        display_title: ep.name.clone(),
                        url: Some(ep.url.clone()),
                        size: None,
                        season: parsed.season,
                        episode: parsed.episode.or(Some((e_idx + 1) as u32)),
                        is_ova: parsed.is_ova,
                        quality_tags: tags,
                        headers: None,
                        proxy_mode: proxy_mode.to_string(),
                        need_resolve: false,
                        raw_fid: None,
                        folder_path: None,
                    }
                })
                .collect();
            MediaPlayLine {
                id: if g_idx == 0 {
                    "default".to_string()
                } else {
                    format!("line-{g_idx}")
                },
                name: group.name.clone(),
                source_key: Some(site.key.clone()),
                episodes,
                headers: None,
                remarks: String::new(),
            }
        })
        .collect();

    if lines.is_empty() && !item.episodes.is_empty() {
        let episodes = item
            .episodes
            .iter()
            .enumerate()
            .map(|(e_idx, url)| {
                let title = item
                    .episodes_titles
                    .get(e_idx)
                    .cloned()
                    .unwrap_or_else(|| format!("第{}集", e_idx + 1));
                MediaEpisodeItem {
                    id: format!("ep-{e_idx}"),
                    name: title.clone(),
                    display_title: title,
                    url: Some(url.clone()),
                    size: None,
                    season: None,
                    episode: Some((e_idx + 1) as u32),
                    is_ova: false,
                    quality_tags: if looks_like_m3u8(url) {
                        vec!["M3U8".to_string()]
                    } else {
                        vec![]
                    },
                    headers: None,
                    proxy_mode: proxy_mode.to_string(),
                    need_resolve: false,
                    raw_fid: None,
                    folder_path: None,
                }
            })
            .collect();
        lines.push(MediaPlayLine {
            id: "default".to_string(),
            name: site.name.clone(),
            source_key: Some(site.key.clone()),
            episodes,
            headers: None,
            remarks: String::new(),
        });
    }

    let type_lower = format!("{} {}", item.type_name, item.vod_class).to_ascii_lowercase();
    let is_anime = type_lower.contains("动漫")
        || type_lower.contains("动画")
        || type_lower.contains("番剧")
        || type_lower.contains("anime");
    let is_duanju = type_lower.contains("短剧") || type_lower.contains("爽剧");

    let active_line_id = lines
        .first()
        .map(|l| l.id.clone())
        .unwrap_or_else(|| "default".to_string());

    UnifiedPlaySession {
        id: format!("{}+{}", site.key, item.id),
        source_kind: "cms".to_string(),
        source_key: site.key.clone(),
        source_name: site.name.clone(),
        origin: "vod".to_string(),
        title: item.title.clone(),
        poster: item.poster.clone(),
        backdrop: String::new(),
        year: item.year.clone(),
        overview: item.desc.clone(),
        tmdb_id: None,
        media_type: Some(
            if lines.first().map(|l| l.episodes.len()).unwrap_or(0) > 1 {
                "tv".to_string()
            } else {
                "movie".to_string()
            },
        ),
        vote_average: item.rating.unwrap_or(0.0),
        search_title: item.title.clone(),
        vod_remarks: item.vod_remarks.clone(),
        is_anime,
        is_duanju,
        share_url: None,
        passcode: None,
        share_id: None,
        active_line_id,
        lines,
        subtitles: Vec::new(),
        headers: None,
        proxy_mode: proxy_mode.to_string(),
    }
}

pub struct CmsService {
    http: Client,
}

impl CmsService {
    pub fn new() -> AppResult<Self> {
        let http = Client::builder()
            .user_agent(CMS_USER_AGENT)
            .connect_timeout(Duration::from_secs(8))
            .read_timeout(Duration::from_secs(15))
            .pool_max_idle_per_host(16)
            .build()?;
        Ok(Self { http })
    }

    async fn fetch_text(&self, url: &str, timeout: Duration) -> AppResult<String> {
        let resp = self
            .http
            .get(url)
            .header(
                reqwest::header::ACCEPT,
                "application/json, application/xml, text/xml, text/plain, */*",
            )
            .timeout(timeout)
            .send()
            .await?;

        let status = resp.status();
        if !status.is_success() {
            return Err(AppError::msg(format!("采集站返回 HTTP {status}")));
        }
        if let Some(cl) = resp.content_length() {
            if cl as usize > MAX_CMS_BODY_BYTES {
                return Err(AppError::msg("采集站响应体过大"));
            }
        }
        let bytes = resp.bytes().await?;
        if bytes.len() > MAX_CMS_BODY_BYTES {
            return Err(AppError::msg("采集站响应体过大"));
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub async fn get_categories(
        &self,
        site: &VideoSourceConfig,
        disable_yellow_filter: bool,
    ) -> AppResult<Vec<CmsCategoryNode>> {
        let url = append_query_params(&site.api, &[("ac", "list")])?;
        let text = self.fetch_text(&url, Duration::from_secs(10)).await?;
        let (parsed, _) = parse_cms_response(&text, site, 1, disable_yellow_filter)?;
        Ok(parsed.categories)
    }

    pub async fn get_videos(
        &self,
        site: &VideoSourceConfig,
        category_id: &str,
        page: usize,
        disable_yellow_filter: bool,
    ) -> AppResult<CmsPagedResult> {
        let pg = page.max(1).to_string();
        let url = if category_id.trim().is_empty() || category_id == "all" {
            append_query_params(&site.api, &[("ac", "videolist"), ("pg", &pg)])?
        } else {
            append_query_params(
                &site.api,
                &[("ac", "videolist"), ("t", category_id.trim()), ("pg", &pg)],
            )?
        };
        let text = self.fetch_text(&url, Duration::from_secs(12)).await?;
        let (parsed, _) = parse_cms_response(&text, site, page.max(1), disable_yellow_filter)?;
        Ok(parsed)
    }

    pub async fn search_page(
        &self,
        site: &VideoSourceConfig,
        keyword: &str,
        page: usize,
        disable_yellow_filter: bool,
    ) -> AppResult<CmsPagedResult> {
        let kw = keyword.trim();
        if kw.is_empty() {
            return Ok(CmsPagedResult {
                page: page.max(1),
                ..Default::default()
            });
        }
        let pg = page.max(1).to_string();
        let url = append_query_params(
            &site.api,
            &[("ac", "videolist"), ("wd", kw), ("pg", &pg)],
        )?;
        let text = self.fetch_text(&url, Duration::from_secs(10)).await?;
        let (parsed, _) = parse_cms_response(&text, site, page.max(1), disable_yellow_filter)?;
        Ok(parsed)
    }

    pub async fn get_detail(&self, site: &VideoSourceConfig, id: &str) -> AppResult<CmsVideoItem> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Err(AppError::msg("影片 ID 不能为空"));
        }

        // First try `site.detail` HTML scrape only when configured AND standard API has no detail or matches MoonTVPlus behavior.
        // We try standard `ac=detail` first (falling back to `ac=videolist`), and if episodes are empty and `site.detail` is set, scrape HTML.
        let mut last_err: Option<AppError> = None;
        for ac in ["detail", "videolist"] {
            let url = append_query_params(&site.api, &[("ac", ac), ("ids", clean_id)])?;
            match self.fetch_text(&url, Duration::from_secs(12)).await {
                Ok(text) => {
                    // Always pass `disable_yellow_filter = true` here because user explicitly opened this item
                    // (special-source isolation is enforced separately by `assert_source_matches_context`).
                    match parse_cms_response(&text, site, 1, true) {
                        Ok((mut parsed, _)) if !parsed.results.is_empty() => {
                            let item = parsed.results.remove(0);
                            if !item.play_groups.is_empty() || site.detail.trim().is_empty() {
                                return Ok(item);
                            }
                            if let Ok(scraped) = self.scrape_html_detail(site, clean_id).await {
                                if !scraped.play_groups.is_empty() {
                                    return Ok(scraped);
                                }
                            }
                            return Ok(item);
                        }
                        Ok(_) => last_err = Some(AppError::msg("未获取到有效的影片详情")),
                        Err(e) => last_err = Some(e),
                    }
                }
                Err(e) => last_err = Some(e),
            }
        }

        if !site.detail.trim().is_empty() {
            if let Ok(scraped) = self.scrape_html_detail(site, clean_id).await {
                return Ok(scraped);
            }
        }

        Err(last_err.unwrap_or_else(|| AppError::msg("获取影片详情失败")))
    }

    /// Fallback HTML detail scraper mirroring `handleSpecialSourceDetail` in MoonTVPlus `downstream.ts`.
    async fn scrape_html_detail(
        &self,
        site: &VideoSourceConfig,
        id: &str,
    ) -> AppResult<CmsVideoItem> {
        let base = site.detail.trim().trim_end_matches('/');
        let detail_url = format!("{base}/index.php/vod/detail/id/{id}.html");
        let html = self.fetch_text(&detail_url, Duration::from_secs(10)).await?;

        static DOLLAR_M3U8_RE: OnceLock<Regex> = OnceLock::new();
        static TITLE_RE: OnceLock<Regex> = OnceLock::new();
        static DESC_RE: OnceLock<Regex> = OnceLock::new();
        static COVER_RE: OnceLock<Regex> = OnceLock::new();
        static YEAR_TAG_RE: OnceLock<Regex> = OnceLock::new();

        let re = DOLLAR_M3U8_RE
            .get_or_init(|| Regex::new(r#"\$(https?://[^"'\s<>()]+?\.m3u8(?:\?[^"'\s<>()]*)?)"#).unwrap());
        let mut seen = HashSet::new();
        let mut eps = Vec::new();
        for cap in re.captures_iter(&html) {
            if let Some(m) = cap.get(1) {
                let u = m.as_str().to_string();
                if seen.insert(u.clone()) {
                    eps.push(CmsEpisode {
                        name: format!("第{}集", eps.len() + 1),
                        url: u,
                    });
                }
            }
        }
        if eps.is_empty() {
            return Err(AppError::msg("详情页未提取到 M3U8 链接"));
        }

        let title = TITLE_RE
            .get_or_init(|| Regex::new(r"(?is)<h1[^>]*>([^<]+)</h1>").unwrap())
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim().to_string())
            .unwrap_or_default();
        let desc = DESC_RE
            .get_or_init(|| {
                Regex::new(r#"(?is)<div[^>]*class=["']sketch["'][^>]*>([\s\S]*?)</div>"#).unwrap()
            })
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
            .unwrap_or_default();
        let poster = COVER_RE
            .get_or_init(|| Regex::new(r#"https?://[^"'\s<>]+?\.(?:jpg|jpeg|png|webp)"#).unwrap())
            .find(&html)
            .map(|m| m.as_str().to_string())
            .unwrap_or_default();
        let year = YEAR_TAG_RE
            .get_or_init(|| Regex::new(r">((?:19|20)\d{2})<").unwrap())
            .captures(&html)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
            .unwrap_or_default();

        Ok(build_cms_video_item(
            site,
            RawCmsVideoFields {
                id: id.to_string(),
                title,
                poster,
                year_raw: year,
                content_raw: desc,
                play_groups: vec![CmsPlayGroup {
                    name: "详情提取".to_string(),
                    episodes: eps,
                }],
                ..Default::default()
            },
        ))
    }

    /// Health-check a single CMS source, distinguishing `searchable` / `accessible` / `timeout` / `failed`.
    pub async fn validate_source(
        &self,
        site: &VideoSourceConfig,
        keyword: &str,
        timeout_ms: u64,
    ) -> SourceValidationResult {
        let kw = if keyword.trim().is_empty() {
            "斗罗"
        } else {
            keyword.trim()
        };
        let timeout = Duration::from_millis(timeout_ms.clamp(2000, 30000));
        let started = Instant::now();

        let search_url = match append_query_params(
            &site.api,
            &[("ac", "videolist"), ("wd", kw), ("pg", "1")],
        ) {
            Ok(u) => u,
            Err(e) => {
                return SourceValidationResult {
                    key: site.key.clone(),
                    name: site.name.clone(),
                    status: "failed".to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    match_count: 0,
                    total_count: 0,
                    format: String::new(),
                    message: e.to_string(),
                };
            }
        };

        let resp = match self
            .http
            .get(&search_url)
            .header(
                reqwest::header::ACCEPT,
                "application/json, application/xml, text/xml, text/plain, */*",
            )
            .timeout(timeout)
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                let status = if e.is_timeout() { "timeout" } else { "failed" };
                let msg = if e.is_timeout() {
                    format!("请求超时 ({}ms)", timeout.as_millis())
                } else {
                    format!("连接失败: {e}")
                };
                return SourceValidationResult {
                    key: site.key.clone(),
                    name: site.name.clone(),
                    status: status.to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    match_count: 0,
                    total_count: 0,
                    format: String::new(),
                    message: msg,
                };
            }
        };

        let http_status = resp.status();
        if !http_status.is_success() {
            return SourceValidationResult {
                key: site.key.clone(),
                name: site.name.clone(),
                status: "failed".to_string(),
                latency_ms: started.elapsed().as_millis() as u64,
                match_count: 0,
                total_count: 0,
                format: String::new(),
                message: format!("HTTP {http_status}"),
            };
        }

        let body = match resp.bytes().await {
            Ok(b) => String::from_utf8_lossy(&b).into_owned(),
            Err(e) => {
                let status = if e.is_timeout() { "timeout" } else { "failed" };
                return SourceValidationResult {
                    key: site.key.clone(),
                    name: site.name.clone(),
                    status: status.to_string(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    match_count: 0,
                    total_count: 0,
                    format: String::new(),
                    message: format!("读取响应失败: {e}"),
                };
            }
        };

        let latency_ms = started.elapsed().as_millis() as u64;
        match parse_cms_response(&body, site, 1, true) {
            Ok((parsed, fmt)) => {
                let kw_lower = kw.to_lowercase();
                let total_count = parsed.results.len();
                let match_count = parsed
                    .results
                    .iter()
                    .filter(|item| item.title.to_lowercase().contains(&kw_lower))
                    .count();

                if match_count > 0 {
                    SourceValidationResult {
                        key: site.key.clone(),
                        name: site.name.clone(),
                        status: "searchable".to_string(),
                        latency_ms,
                        match_count,
                        total_count,
                        format: fmt.to_string(),
                        message: format!(
                            "可搜索 · 命中 {match_count}/{total_count} 条 ({})",
                            fmt.to_uppercase()
                        ),
                    }
                } else {
                    SourceValidationResult {
                        key: site.key.clone(),
                        name: site.name.clone(),
                        status: "accessible".to_string(),
                        latency_ms,
                        match_count: 0,
                        total_count,
                        format: fmt.to_string(),
                        message: if total_count > 0 {
                            format!(
                                "可访问 · 返回 {total_count} 条但未命中关键词 ({})",
                                fmt.to_uppercase()
                            )
                        } else {
                            format!("可访问 · 搜索无结果 ({})", fmt.to_uppercase())
                        },
                    }
                }
            }
            Err(parse_err) => {
                // Search endpoint might be disabled while `ac=list` works -> probe `ac=list`
                if let Ok(list_url) = append_query_params(&site.api, &[("ac", "list")]) {
                    if let Ok(list_text) = self.fetch_text(&list_url, Duration::from_secs(6)).await {
                        if let Ok((lp, fmt)) = parse_cms_response(&list_text, site, 1, true) {
                            if !lp.categories.is_empty() || !lp.results.is_empty() {
                                return SourceValidationResult {
                                    key: site.key.clone(),
                                    name: site.name.clone(),
                                    status: "accessible".to_string(),
                                    latency_ms: started.elapsed().as_millis() as u64,
                                    match_count: 0,
                                    total_count: 0,
                                    format: fmt.to_string(),
                                    message: format!(
                                        "可访问（分类 {} 个），但搜索接口异常",
                                        lp.categories.len()
                                    ),
                                };
                            }
                        }
                    }
                }
                SourceValidationResult {
                    key: site.key.clone(),
                    name: site.name.clone(),
                    status: "failed".to_string(),
                    latency_ms,
                    match_count: 0,
                    total_count: 0,
                    format: String::new(),
                    message: parse_err.to_string(),
                }
            }
        }
    }

    /// Fetch remote MoonTV config subscription with optional HTTP / HTTPS / SOCKS5 proxy.
    pub async fn fetch_subscription_raw(
        &self,
        url: &str,
        proxy_url: Option<&str>,
    ) -> AppResult<String> {
        let trimmed = url.trim();
        let parsed = Url::parse(trimmed)
            .map_err(|_| AppError::msg("订阅 URL 格式无效"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(AppError::msg("订阅 URL 仅支持 http / https 协议"));
        }

        let proxy_clean = proxy_url.map(str::trim).filter(|s| !s.is_empty());
        let client = if let Some(p) = proxy_clean {
            crate::ssrf::parse_proxy_url(p, true)?;
            let proxy = Proxy::all(p)
                .map_err(|e| AppError::msg(format!("拉取代理地址无效 ({p}): {e}")))?;
            Client::builder()
                .user_agent(CMS_USER_AGENT)
                .proxy(proxy)
                .redirect(ssrf_redirect_policy(false, 6))
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(30))
                .build()?
        } else {
            self.http.clone()
        };

        let timeout = if proxy_clean.is_some() {
            Duration::from_secs(30)
        } else {
            Duration::from_secs(15)
        };
        let resp = client.get(trimmed).timeout(timeout).send().await?;
        let status = resp.status();
        if !status.is_success() {
            return Err(AppError::msg(format!("拉取订阅失败: HTTP {status}")));
        }
        let bytes = resp.bytes().await?;
        if bytes.len() > MAX_CONFIG_BODY_BYTES {
            return Err(AppError::msg("订阅配置文件超出大小限制 (8 MiB)"));
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
}

/// Decode a MoonTV `config.json` payload supporting both plain UTF-8 JSON and Base58-encoded JSON.
pub fn decode_config_payload(raw: &str) -> AppResult<(String, &'static str)> {
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err(AppError::msg("配置文件内容不能为空"));
    }

    if trimmed.starts_with('{') {
        let val: Value = serde_json::from_str(trimmed)
            .map_err(|e| AppError::msg(format!("配置文件 JSON 语法错误: {e}")))?;
        if !val.is_object() {
            return Err(AppError::msg("配置文件根节点必须是 JSON 对象"));
        }
        let pretty = serde_json::to_string_pretty(&val)?;
        return Ok((pretty, "json"));
    }

    // Remove accidental whitespace/newlines in Base58 subscription text
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    let decoded_bytes = bs58::decode(&compact)
        .into_vec()
        .map_err(|e| AppError::msg(format!("既不是合法 JSON，也无法按 Base58 解码: {e}")))?;
    let decoded_str = String::from_utf8(decoded_bytes)
        .map_err(|e| AppError::msg(format!("Base58 解码结果不是有效 UTF-8: {e}")))?;
    let val: Value = serde_json::from_str(decoded_str.trim())
        .map_err(|e| AppError::msg(format!("Base58 解码后的 JSON 语法错误: {e}")))?;
    if !val.is_object() {
        return Err(AppError::msg("配置文件根节点必须是 JSON 对象"));
    }
    let pretty = serde_json::to_string_pretty(&val)?;
    Ok((pretty, "base58"))
}

/// Apply a MoonTV-compatible `config.json` with incremental merge (mirrors `refineConfig` in MoonTVPlus):
/// - Updates `name`, `api`, `detail`, `from = "config"` for keys present in `api_site` while preserving
///   user's `disabled`, `weight`, `proxy_mode`, and `sort_order`.
/// - Never overwrites local `custom` sources absent from `api_site`.
/// - Optionally prunes previously `from = "config"` sources removed from the new config (`prune_removed_config = false`
///   matches MoonTVPlus default by marking them `from = "custom"`).
/// - Also merges `lives` (without touching TVBox-synced live sources) and saves `custom_category`.
pub fn apply_config_file(
    db: &Database,
    raw_content: &str,
    sub_update: Option<ConfigSubscriptionSettings>,
    prune_removed_config: bool,
) -> AppResult<ConfigMergeSummary> {
    let (pretty_json, decoded_from) = decode_config_payload(raw_content)?;
    let root: Value = serde_json::from_str(&pretty_json)?;

    db.in_savepoint("apply_config_file", || {
        apply_config_file_inner(db, pretty_json, decoded_from, &root, sub_update, prune_removed_config)
    })
}

fn apply_config_file_inner(
    db: &Database,
    pretty_json: String,
    decoded_from: &'static str,
    root: &Value,
    sub_update: Option<ConfigSubscriptionSettings>,
    prune_removed_config: bool,
) -> AppResult<ConfigMergeSummary> {
    let existing_sources = db.list_video_sources()?;
    let existing_map: HashMap<String, VideoSourceConfig> = existing_sources
        .iter()
        .cloned()
        .map(|s| (s.key.clone(), s))
        .collect();

    let mut file_keys = HashSet::new();
    let mut added = 0usize;
    let mut updated = 0usize;
    let mut next_order = existing_sources
        .iter()
        .map(|s| s.sort_order)
        .max()
        .unwrap_or(-1)
        + 1;

    if let Some(api_sites) = root.get("api_site").and_then(Value::as_object) {
        for (raw_key, site_val) in api_sites {
            let key = raw_key.trim();
            if key.is_empty() {
                continue;
            }
            let api = site_val
                .get("api")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !api.starts_with("http://") && !api.starts_with("https://") {
                continue;
            }
            let name = site_val
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(key);
            let detail = site_val
                .get("detail")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");

            file_keys.insert(key.to_string());

            if let Some(old) = existing_map.get(key) {
                let mut merged = old.clone();
                merged.name = name.to_string();
                merged.api = api.trim_end_matches('/').to_string();
                merged.detail = detail.trim_end_matches('/').to_string();
                merged.from = "config".to_string();
                merged.updated_at = Utc::now().timestamp();
                db.upsert_video_source(&merged)?;
                updated += 1;
            } else {
                let new_src = VideoSourceConfig {
                    key: key.to_string(),
                    name: name.to_string(),
                    api: api.trim_end_matches('/').to_string(),
                    detail: detail.trim_end_matches('/').to_string(),
                    from: "config".to_string(),
                    disabled: site_val
                        .get("disabled")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    proxy_mode: site_val
                        .get("proxyMode")
                        .or_else(|| site_val.get("proxy_mode"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    weight: site_val
                        .get("weight")
                        .and_then(Value::as_i64)
                        .map(|w| w.clamp(0, 100) as i32)
                        .unwrap_or(0),
                    sort_order: next_order,
                    updated_at: Utc::now().timestamp(),
                };
                if db.upsert_video_source(&new_src).is_ok() {
                    next_order += 1;
                    added += 1;
                }
            }
        }
    }

    let mut preserved_custom = 0usize;
    let mut demoted_to_custom = 0usize;
    let mut removed_config = 0usize;

    for old in &existing_sources {
        if file_keys.contains(&old.key) {
            continue;
        }
        if old.from == "custom" {
            preserved_custom += 1;
        } else if prune_removed_config {
            db.delete_video_source(&old.key)?;
            removed_config += 1;
        } else {
            let mut demoted = old.clone();
            demoted.from = "custom".to_string();
            demoted.updated_at = Utc::now().timestamp();
            db.upsert_video_source(&demoted)?;
            demoted_to_custom += 1;
        }
    }

    // Merge `lives` while preserving TVBox live sources and existing custom entries
    let mut live_added_or_updated = 0usize;
    if let Some(lives_obj) = root.get("lives").and_then(Value::as_object) {
        let existing_lives = db.list_live_source_stubs()?;
        let mut live_map: HashMap<String, LiveSourceStub> = existing_lives
            .iter()
            .cloned()
            .map(|l| (l.key.clone(), l))
            .collect();
        let mut live_order: Vec<String> = existing_lives.iter().map(|l| l.key.clone()).collect();
        let mut file_live_keys = HashSet::new();

        for (raw_key, lv) in lives_obj {
            let key = raw_key.trim();
            let url = lv.get("url").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if key.is_empty() || url.is_empty() {
                continue;
            }
            let name = lv
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(key);
            let ua = lv.get("ua").and_then(Value::as_str).unwrap_or("").trim();
            let epg = lv.get("epg").and_then(Value::as_str).unwrap_or("").trim();
            file_live_keys.insert(key.to_string());
            if let Some(ex) = live_map.get_mut(key) {
                if ex.tvbox_config_url.is_none() {
                    ex.name = name.to_string();
                    ex.url = url.to_string();
                    ex.ua = ua.to_string();
                    ex.epg = epg.to_string();
                    ex.from = "config".to_string();
                    live_added_or_updated += 1;
                }
            } else {
                live_order.push(key.to_string());
                live_map.insert(
                    key.to_string(),
                    LiveSourceStub {
                        key: key.to_string(),
                        name: name.to_string(),
                        url: url.to_string(),
                        ua: ua.to_string(),
                        epg: epg.to_string(),
                        from: "config".to_string(),
                        disabled: false,
                        proxy_mode: "direct".to_string(),
                        channel_number: 0,
                        tvbox_config_url: None,
                        tvbox_index: None,
                        tvbox_revision: None,
                        tvbox_channels_json: None,
                    },
                );
                live_added_or_updated += 1;
            }
        }

        let merged_lives: Vec<LiveSourceStub> = live_order
            .into_iter()
            .filter_map(|k| live_map.remove(&k))
            .map(|mut l| {
                if l.tvbox_config_url.is_none() && !file_live_keys.contains(&l.key) {
                    l.from = "custom".to_string();
                }
                l
            })
            .collect();
        db.save_live_source_stubs(&merged_lives)?;
    }

    // Persist raw config file text
    db.set_global_kv(KV_CONFIG_FILE, &pretty_json)?;

    // Update subscription settings & merge `custom_category` directly into `AppSettings.custom_categories`
    // (Single Source of Truth: preserves user `"custom"` categories while replacing `"config"` entries,
    // and retires legacy `KV_CUSTOM_CATEGORIES` so user deletions in Settings never resurrect).
    let mut settings = db.load_settings()?;
    let custom_categories_count =
        if let Some(cats) = root.get("custom_category").and_then(Value::as_array) {
            let mut merged_cats: Vec<CustomCategoryItem> = settings
                .custom_categories
                .into_iter()
                .filter(|c| c.from != "config")
                .collect();
            let mut seen_keys: HashSet<String> = merged_cats
                .iter()
                .map(|c| {
                    let mt = if c.media_type == "tv" { "tv" } else { "movie" };
                    format!("{mt}:{}", c.query.trim())
                })
                .collect();
            let mut imported = 0usize;
            for v in cats {
                let name = v.get("name").and_then(Value::as_str).unwrap_or("").trim();
                let query = v.get("query").and_then(Value::as_str).unwrap_or("").trim();
                let mt = if v.get("type").and_then(Value::as_str) == Some("tv") {
                    "tv"
                } else {
                    "movie"
                };
                if name.is_empty() || query.is_empty() {
                    continue;
                }
                imported += 1;
                if seen_keys.insert(format!("{mt}:{query}")) {
                    merged_cats.push(CustomCategoryItem {
                        name: name.to_string(),
                        media_type: mt.to_string(),
                        query: query.to_string(),
                        from: "config".to_string(),
                    });
                }
            }
            settings.custom_categories = merged_cats;
            imported
        } else {
            0
        };

    let last_check = if let Some(sub) = sub_update {
        settings.sources.subscription = sub;
        settings.sources.subscription.last_check.clone()
    } else {
        settings.sources.subscription.last_check.clone()
    };

    db.save_settings(&settings)?;

    Ok(ConfigMergeSummary {
        added,
        updated,
        preserved_custom,
        demoted_to_custom,
        removed_config,
        live_added_or_updated,
        custom_categories_count,
        decoded_from: decoded_from.to_string(),
        last_check,
        config_file: pretty_json,
    })
}

/// Build a MoonTV-compatible `config.json` snapshot from current persisted sources & settings.
pub fn export_current_config_json(db: &Database) -> AppResult<String> {
    if let Some(existing) = db.get_global_kv(KV_CONFIG_FILE)? {
        if !existing.trim().is_empty() {
            return Ok(existing);
        }
    }
    let sources = db.list_video_sources()?;
    let mut api_site = serde_json::Map::new();
    for s in sources {
        let mut obj = serde_json::Map::new();
        obj.insert("api".into(), Value::String(s.api));
        obj.insert("name".into(), Value::String(s.name));
        if !s.detail.is_empty() {
            obj.insert("detail".into(), Value::String(s.detail));
        }
        api_site.insert(s.key, Value::Object(obj));
    }
    let mut root = serde_json::Map::new();
    root.insert("cache_time".into(), Value::Number(7200.into()));
    root.insert("api_site".into(), Value::Object(api_site));
    Ok(serde_json::to_string_pretty(&Value::Object(root))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::extract::Query;
    use axum::routing::get;
    use axum::Router;
    use tokio::net::TcpListener;

    fn sample_site(api: &str) -> VideoSourceConfig {
        VideoSourceConfig {
            key: "demo".into(),
            name: "演示源".into(),
            api: api.into(),
            detail: String::new(),
            from: "custom".into(),
            disabled: false,
            proxy_mode: false,
            weight: 50,
            sort_order: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn preserves_huge_integer_vod_ids_without_precision_loss() {
        let raw = r#"{
            "page": 1,
            "pagecount": 2,
            "total": 40,
            "class": [
                {"type_id": 1, "type_pid": 0, "type_name": "电影"},
                {"type_id": 6, "type_pid": 1, "type_name": "动作片"},
                {"type_id": 99, "type_pid": 0, "type_name": "伦理片"},
                {"type_id": 100, "type_pid": 0, "type_name": "Cosplay精选"}
            ],
            "list": [
                {
                    "vod_id": 641923321063014840,
                    "vod_name": "星际穿越",
                    "vod_pic": "https://img.example.com/a.jpg",
                    "vod_year": "2014年",
                    "vod_score": "9.4",
                    "type_name": "动作片",
                    "vod_content": "<p>一段&nbsp;<b>太空</b>&amp;时间之旅</p>",
                    "vod_play_from": "webplay$$$bfzym3u8",
                    "vod_play_url": "第1集$https://site.example.com/play/1$$$HD中字$https://cdn.example.com/1/index.m3u8?token=abc#花絮$https://cdn.example.com/2/index.m3u8"
                },
                {
                    "vod_id": 999,
                    "vod_name": "被过滤内容",
                    "type_name": "韩国伦理"
                }
            ]
        }"#;

        let site = sample_site("https://demo.example.com/api.php/provide/vod");
        let (parsed, fmt) = parse_cms_response(raw, &site, 1, false).unwrap();
        assert_eq!(fmt, "json");
        assert_eq!(parsed.categories.len(), 2);
        assert_eq!(parsed.categories[1].pid, "1");
        assert_eq!(parsed.results.len(), 1);
        assert_eq!(parsed.results[0].id, "641923321063014840");
        assert_eq!(parsed.results[0].year, "2014");
        assert_eq!(parsed.results[0].desc, "一段 太空 &时间之旅");
        // M3U8 play group ranked first
        assert_eq!(parsed.results[0].play_groups.len(), 2);
        assert_eq!(parsed.results[0].play_groups[0].name, "bfzym3u8");
        assert_eq!(parsed.results[0].play_groups[0].episodes.len(), 2);

        // With yellow filter disabled, all 4 categories and 2 videos appear
        let (unfiltered, _) = parse_cms_response(raw, &site, 1, true).unwrap();
        assert_eq!(unfiltered.categories.len(), 4);
        assert_eq!(unfiltered.results.len(), 2);

        // Unified session exposes all play groups as lines
        let sess = cms_video_to_unified_session(&site, &parsed.results[0]);
        assert_eq!(sess.id, "demo+641923321063014840");
        assert_eq!(sess.lines.len(), 2);
        assert_eq!(sess.lines[0].name, "bfzym3u8");
        assert_eq!(sess.lines[0].episodes.len(), 2);
    }

    #[test]
    fn parses_maccms_xml_with_cdata_and_categories() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <rss version="5.1">
          <class>
            <ty id="2" pid="0">电视剧</ty>
            <ty id="13" pid="2">国产剧</ty>
            <ty id="88" pid="0">福利视频</ty>
          </class>
          <list page="1" pagecount="5" pagesize="20" recordcount="95">
            <video>
              <id>1234567890123456789</id>
              <name><![CDATA[三体]]></name>
              <type>国产剧</type>
              <pic>https://img.example.com/3body.jpg</pic>
              <year>2023</year>
              <note><![CDATA[全30集]]></note>
              <des><![CDATA[<p>不要回答！</p>]]></des>
              <dl>
                <dd flag="kkm3u8"><![CDATA[第01集$https://cdn.example.com/ep1.m3u8#第02集$https://cdn.example.com/ep2.m3u8]]></dd>
                <dd flag="kkmp4"><![CDATA[第01集$https://cdn.example.com/ep1.mp4]]></dd>
              </dl>
            </video>
          </list>
        </rss>"#;

        let site = sample_site("https://xml.example.com/api.php/provide/vod/at/xml");
        let (parsed, fmt) = parse_cms_response(xml, &site, 1, false).unwrap();
        assert_eq!(fmt, "xml");
        assert_eq!(parsed.page, 1);
        assert_eq!(parsed.page_count, 5);
        assert_eq!(parsed.total, 95);
        assert_eq!(parsed.categories.len(), 2);
        assert_eq!(parsed.categories[1].pid, "2");
        assert_eq!(parsed.results.len(), 1);
        assert_eq!(parsed.results[0].id, "1234567890123456789");
        assert_eq!(parsed.results[0].title, "三体");
        assert_eq!(parsed.results[0].desc, "不要回答！");
        assert_eq!(parsed.results[0].play_groups.len(), 2);
        assert_eq!(parsed.results[0].play_groups[0].name, "kkm3u8");
        assert_eq!(parsed.results[0].play_groups[0].episodes.len(), 2);
    }

    #[test]
    fn incremental_config_merge_preserves_custom_and_supports_base58() {
        let db = Database::open_in_memory().unwrap();
        db.upsert_video_source(&VideoSourceConfig {
            key: "my_local".into(),
            name: "我的手动源".into(),
            api: "https://local.example.com/api".into(),
            detail: String::new(),
            from: "custom".into(),
            disabled: false,
            proxy_mode: true,
            weight: 99,
            sort_order: 0,
            updated_at: 0,
        })
        .unwrap();
        db.upsert_video_source(&VideoSourceConfig {
            key: "sub_a".into(),
            name: "旧名 A".into(),
            api: "https://old-a.example.com/api".into(),
            detail: String::new(),
            from: "config".into(),
            disabled: true, // user disabled this subscribed source — must preserve!
            proxy_mode: true,
            weight: 77,
            sort_order: 1,
            updated_at: 0,
        })
        .unwrap();

        let cfg_json = r#"{
            "cache_time": 7200,
            "api_site": {
                "sub_a": { "name": "新名 A", "api": "https://new-a.example.com/api/" },
                "sub_b": { "name": "订阅 B", "api": "https://b.example.com/api" }
            }
        }"#;
        let encoded = bs58::encode(cfg_json.as_bytes()).into_string();

        let summary = apply_config_file(&db, &encoded, None, false).unwrap();
        assert_eq!(summary.decoded_from, "base58");
        assert_eq!(summary.added, 1);
        assert_eq!(summary.updated, 1);
        assert_eq!(summary.preserved_custom, 1);

        let local = db.get_video_source("my_local").unwrap().unwrap();
        assert_eq!(local.from, "custom");
        assert_eq!(local.name, "我的手动源");
        assert_eq!(local.weight, 99);

        let sub_a = db.get_video_source("sub_a").unwrap().unwrap();
        assert_eq!(sub_a.name, "新名 A");
        assert_eq!(sub_a.api, "https://new-a.example.com/api");
        assert!(sub_a.disabled); // preserved
        assert_eq!(sub_a.weight, 77); // preserved
        assert!(sub_a.proxy_mode); // preserved
    }

    #[test]
    fn config_import_merges_custom_categories_into_settings_ssot_without_resurrection() {
        use crate::db::KV_CUSTOM_CATEGORIES;
        let db = Database::open_in_memory().unwrap();
        // Seed a legacy KV row as pre-Batch-3 clients wrote (`from = "custom"` user entry or legacy config entry).
        db.set_global_kv(
            KV_CUSTOM_CATEGORIES,
            r#"[{"name":"旧专题","type":"movie","query":"科幻"}]"#,
        )
        .unwrap();
        // Also seed a user-created custom category in AppSettings (`from = "custom"`).
        let mut init_settings = db.load_settings().unwrap();
        // Legacy KV was transparently migrated into AppSettings on load_settings() and purged from global_kv!
        assert!(db.get_global_kv(KV_CUSTOM_CATEGORIES).unwrap().is_none());
        assert_eq!(init_settings.custom_categories.len(), 1);
        assert_eq!(init_settings.custom_categories[0].name, "旧专题");
        init_settings.custom_categories.push(CustomCategoryItem {
            name: "我的片单".into(),
            media_type: "tv".into(),
            query: "悬疑".into(),
            from: "custom".into(),
        });
        db.save_settings(&init_settings).unwrap();

        let cfg_json = r#"{
            "api_site": {
                "s1": { "name": "源1", "api": "https://s1.example.com/api" }
            },
            "custom_category": [
                { "name": "4K专区", "type": "movie", "query": "4K" }
            ]
        }"#;
        let summary = apply_config_file(&db, cfg_json, None, false).unwrap();
        assert_eq!(summary.custom_categories_count, 1);
        assert!(db.get_global_kv(KV_CUSTOM_CATEGORIES).unwrap().is_none());

        // Re-importing a config replaces `from = "config"` entries while preserving `from = "custom"` entries.
        let mut settings = db.load_settings().unwrap();
        assert_eq!(settings.custom_categories.len(), 2);
        assert!(settings.custom_categories.iter().any(|c| c.name == "我的片单"));
        assert!(settings.custom_categories.iter().any(|c| c.name == "4K专区"));

        // User deletes all custom categories in Settings — they must stay deleted.
        settings.custom_categories.clear();
        db.save_settings(&settings).unwrap();
        assert!(db.load_settings().unwrap().custom_categories.is_empty());
        assert!(db.get_global_kv(KV_CUSTOM_CATEGORIES).unwrap().is_none());
    }

    #[tokio::test]
    async fn live_mock_cms_endpoints_and_validation() {
        let app = Router::new().route(
            "/vod",
            get(|Query(q): Query<HashMap<String, String>>| async move {
                match q.get("ac").map(String::as_str) {
                    Some("list") => r#"{"class":[{"type_id":1,"type_pid":0,"type_name":"电影"}]}"#.to_string(),
                    Some("videolist") => {
                        let wd = q.get("wd").cloned().unwrap_or_default();
                        if wd == "凡人" {
                            r#"{"page":1,"pagecount":1,"total":1,"list":[{"vod_id":101,"vod_name":"凡人修仙传","vod_play_from":"m3u8","vod_play_url":"第1集$https://cdn.test/1.m3u8"}]}"#.to_string()
                        } else {
                            r#"{"page":1,"pagecount":0,"total":0,"list":[]}"#.to_string()
                        }
                    }
                    Some("detail") => r#"{"list":[{"vod_id":101,"vod_name":"凡人修仙传","vod_play_from":"m3u8","vod_play_url":"第1集$https://cdn.test/1.m3u8#第2集$https://cdn.test/2.m3u8"}]}"#.to_string(),
                    _ => "{}".to_string(),
                }
            }),
        );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let svc = CmsService::new().unwrap();
        let site = sample_site(&format!("http://{addr}/vod"));

        let cats = svc.get_categories(&site, false).await.unwrap();
        assert_eq!(cats.len(), 1);
        assert_eq!(cats[0].name, "电影");

        let v_ok = svc.validate_source(&site, "凡人", 5000).await;
        assert_eq!(v_ok.status, "searchable");
        assert_eq!(v_ok.match_count, 1);

        let v_empty = svc.validate_source(&site, "不存在的片", 5000).await;
        assert_eq!(v_empty.status, "accessible");

        let detail = svc.get_detail(&site, "101").await.unwrap();
        assert_eq!(detail.episode_count, 2);
    }
}
