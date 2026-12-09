use regex::Regex;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

pub const VIDEO_EXTENSIONS: &[&str] = &[
    ".mp4", ".mkv", ".avi", ".m3u8", ".flv", ".ts", ".m2ts", ".mov", ".wmv", ".webm", ".rmvb",
    ".rm", ".mpg", ".mpeg", ".3gp", ".f4v", ".m4v", ".vob",
];

/// Canonical subtitle extensions auto-detected in local folders and cloud-drive shares.
/// Keeps full parity with `subtitle::prepare_local_subtitle` (excluding generic `.xml` so
/// folder NFO/metadata XML files are never misclassified as subtitles).
pub const SUBTITLE_EXTENSIONS: &[&str] = &[
    ".ass", ".ssa", ".srt", ".vtt", ".sup", ".pgs", ".idx", ".mks", ".ttml", ".dfxp", ".sbv",
    ".lrc", ".sub",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFileName {
    pub season: Option<u32>,
    pub episode: Option<u32>,
    /// Inclusive end episode for merged multi-episode files (e.g. `S01E01-E02`, `第01-02集`).
    pub episode_end: Option<u32>,
    pub is_ova: bool,
    pub display_title: String,
    pub quality_tags: Vec<String>,
}

/// Candidate video metadata used when matching external subtitle files in a folder/share.
#[derive(Debug, Clone)]
pub struct VideoMatchCandidate {
    pub fid: String,
    pub name: String,
    pub pdir: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
}

/// Lightweight video descriptor shared by `quark`, `netdisk`, and `pancheck`
/// for batch-aware episode parsing, multi-quality line grouping, and completeness analysis.
#[derive(Debug, Clone)]
pub struct ShareVideoInput {
    pub name: String,
    pub folder_path: String,
    pub size: u64,
}

/// Enriched per-video parse result (folder season/OVA/quality inheritance + batch bare-number parsing).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnrichedShareVideo {
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub episode_end: Option<u32>,
    pub is_ova: bool,
    pub display_title: String,
    pub quality_tags: Vec<String>,
}

/// Grouped version/quality line referencing indices into the caller's input slice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareVideoLine {
    pub id: String,
    pub name: String,
    pub indices: Vec<usize>,
    pub is_extra_line: bool,
    pub regular_episode_count: usize,
    pub remarks: String,
}

/// Full grouping outcome for a cloud-drive share.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareGroupingOutcome {
    pub enriched: Vec<EnrichedShareVideo>,
    pub lines: Vec<ShareVideoLine>,
    /// Deduplicated logical regular episode count across the share (e.g. 7 for 7 eps × 4 qualities).
    pub unique_episode_count: usize,
    /// Number of non-extra quality/version lines (e.g. 4 for 7 eps × 4 qualities).
    pub version_count: usize,
    /// Total raw video files considered (excluding tiny decoy ad clips only in completeness stats).
    pub raw_video_count: usize,
}

/// Completeness analysis returned by `analyze_share_completeness` for `pancheck`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareCompletenessReport {
    /// "complete" | "incomplete" | "empty"
    pub content_status: String,
    pub episode_count: usize,
    pub video_file_count: usize,
    pub version_count: usize,
    pub episode_range: Option<String>,
    pub missing_episodes: Vec<u32>,
    pub missing_summary: Option<String>,
    pub truncated: bool,
}

pub fn is_video_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    VIDEO_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

pub fn is_subtitle_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    SUBTITLE_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

pub fn strip_extension(name: &str) -> String {
    let trimmed = name.trim();
    if let Some(dot) = trimmed.rfind('.') {
        let ext = trimmed[dot..].to_ascii_lowercase();
        if VIDEO_EXTENSIONS.contains(&ext.as_str()) || SUBTITLE_EXTENSIONS.contains(&ext.as_str()) {
            return trimmed[..dot].to_string();
        }
    }
    trimmed.to_string()
}

/// Sanitize an arbitrary media/episode title into a cross-platform filesystem-safe name.
pub fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' => '_',
            _ => c,
        })
        .collect();
    let trimmed = clean.trim_matches(|c| c == '.' || c == '_' || c == ' ');
    let out: String = trimmed.chars().take(80).collect();
    if out.is_empty() {
        fallback.to_string()
    } else {
        out
    }
}

pub fn extract_quality_tags(text: &str) -> Vec<String> {
    let upper = text.to_ascii_uppercase();
    let mut tags = Vec::new();
    let checks: &[(&[&str], &str)] = &[
        (&["REMUX", "BDMV", "原盘"], "Remux"),
        (&["2160P", "4K", "UHD"], "4K"),
        (&["1440P", "2K"], "2K"),
        (&["1080P", "1080I", "FHD"], "1080P"),
        (&["720P"], "720P"),
        (
            &["DOVI", "DOLBY VISION", "杜比视界", ".DV.", "[DV]", " DV ", "_DV_", "-DV-", "【DV】"],
            "杜比视界",
        ),
        (&["HDR10+", "HDR10PLUS"], "HDR10+"),
        (&["HDR VIVID", "HDRVIVID", "菁彩HDR", "菁彩"], "菁彩HDR"),
        (&["HDR10", "HDR"], "HDR"),
        (&["SDR"], "SDR"),
        (&["60FPS", "60帧", "高帧率", "120FPS", "120帧"], "高帧率"),
        (&["高码率", "高码", "HQ", "臻彩"], "高码"),
        (&["ATMOS", "全景声"], "全景声"),
        (&["TRUEHD", "DTS-HD", "DTSHD", "DTS:X"], "无损音轨"),
        (&["HEVC", "H265", "H.265", "X265"], "HEVC"),
        (&["AV1"], "AV1"),
        (&["10BIT", "10-BIT"], "10bit"),
    ];
    for (needles, label) in checks {
        if needles.iter().any(|n| contains_quality_needle(&upper, n)) {
            if *label == "HDR" && tags.iter().any(|t| t == "HDR10+" || t == "菁彩HDR") {
                continue;
            }
            tags.push((*label).to_string());
        }
    }
    tags
}

fn contains_quality_needle(upper: &str, needle: &str) -> bool {
    // Avoid false matches on short ASCII tokens embedded inside words (e.g. "2K" in hex IDs, "HQ" in words, "SDR" inside words)
    if matches!(needle, "2K" | "4K" | "HQ" | "SDR" | "AV1" | "FHD" | "UHD" | "HDR") {
        let bytes = upper.as_bytes();
        let nb = needle.as_bytes();
        let mut start = 0;
        while let Some(rel) = upper[start..].find(needle) {
            let idx = start + rel;
            let end = idx + nb.len();
            let before_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
            let after_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
            start = idx + 1;
        }
        false
    } else {
        upper.contains(needle)
    }
}

fn is_plausible_bracket_episode(n: u32) -> bool {
    if n == 0 || n >= 5000 {
        return false;
    }
    // Exclude common codec numbers, video heights, and 4-digit release years (1900..=2099)
    !matches!(n, 264 | 265 | 480 | 576 | 720 | 1080 | 1440 | 2160 | 4320)
        && !(1900..=2099).contains(&n)
}

fn parse_valid_episode_end(start: u32, raw_end: Option<&str>) -> Option<u32> {
    let end: u32 = raw_end?.parse().ok()?;
    if end > start && end - start <= 10 && end < 5000 {
        Some(end)
    } else {
        None
    }
}

fn parse_cn_small_number(s: &str) -> Option<u32> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(n) = trimmed.parse::<u32>() {
        return (1..=50).contains(&n).then_some(n);
    }
    let digit = |c: char| -> Option<u32> {
        match c {
            '一' => Some(1),
            '二' | '两' | '兩' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        }
    };
    let chars: Vec<char> = trimmed.chars().collect();
    match chars.as_slice() {
        ['十'] => Some(10),
        [c] => digit(*c),
        ['十', b] => digit(*b).map(|v| 10 + v),
        [a, '十'] => digit(*a).map(|v| v * 10),
        [a, '十', b] => Some(digit(*a)? * 10 + digit(*b)?),
        _ => None,
    }
    .filter(|n| (1..=50).contains(n))
}

fn extract_season_from_text(text: &str) -> Option<u32> {
    static RE_SEASON: OnceLock<Regex> = OnceLock::new();
    let re_season = RE_SEASON.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s.\-_\[【（(/\\]|[\u{4e00}-\u{9fff}])(?:S|Season[\s._\-]*)(\d{1,2})(?:$|[\s.\-_\]】）)/\\]|[\u{4e00}-\u{9fff}])|第\s*(\d{1,2}|[一二三四五六七八九十两兩]{1,3})\s*季",
        )
        .unwrap()
    });
    let cap = re_season.captures(text)?;
    if let Some(m) = cap.get(1) {
        return m.as_str().parse::<u32>().ok().filter(|n| (1..=50).contains(n));
    }
    if let Some(m) = cap.get(2) {
        return parse_cn_small_number(m.as_str());
    }
    None
}

fn is_ova_text(text: &str) -> bool {
    static RE_OVA: OnceLock<Regex> = OnceLock::new();
    let re_ova = RE_OVA.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s.\-_\[【（(/\\]|[\u{4e00}-\u{9fff}])(OVA\d*|OAD\d*|SP\d*|NCOP\d*|NCED\d*|PV\d*|CM\d*|OP\d+|ED\d+|TRAILER|SAMPLE|TEASER|PREVIEW|FEATURETTE|BONUS|EXTRAS?|SPECIALS?|MAKING)(?:$|[\s.\-_\]】）)/\\]|[\u{4e00}-\u{9fff}])|(预告|花絮|彩蛋|特典|番外|先导|宣传片|片花|幕后|防失联|公众号|二维码|扫码)",
        )
        .unwrap()
    });
    re_ova.is_match(text)
}

pub fn parse_video_filename(name: &str) -> ParsedFileName {
    static RE_SXXEXX: OnceLock<Regex> = OnceLock::new();
    static RE_NXNN: OnceLock<Regex> = OnceLock::new();
    static RE_CN_EP: OnceLock<Regex> = OnceLock::new();
    static RE_CN_BARE_EP: OnceLock<Regex> = OnceLock::new();
    static RE_EP_PREFIX: OnceLock<Regex> = OnceLock::new();
    static RE_EPISODE_WORD: OnceLock<Regex> = OnceLock::new();
    static RE_BRACKET_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_DASH_NUM: OnceLock<Regex> = OnceLock::new();

    let stem = strip_extension(name);

    let re_sxxexx = RE_SXXEXX.get_or_init(|| {
        Regex::new(r"(?i)S(\d{1,2})\s*[.\-_ ]?\s*E(?:P)?(\d{1,4})(?:\s*[-~]\s*(?:E(?:P)?)?(\d{1,4})|E(?:P)?(\d{1,4}))?")
            .unwrap()
    });
    let re_nxnn = RE_NXNN.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s.\-_\[【（(])(\d{1,2})x(\d{1,3})(?:\s*[-~]\s*(?:\d{1,2}x)?(\d{1,3}))?(?:$|[\s.\-_\]】）)vV])")
            .unwrap()
    });
    let re_cn_ep = RE_CN_EP.get_or_init(|| {
        Regex::new(r"第\s*(\d{1,4})(?:\s*[-~至到]\s*第?\s*(\d{1,4}))?\s*[集话話期回]").unwrap()
    });
    let re_cn_bare_ep = RE_CN_BARE_EP.get_or_init(|| {
        Regex::new(r"(\d{1,4})(?:\s*[-~至到]\s*(\d{1,4}))?\s*[集话話期回]").unwrap()
    });
    let re_ep_prefix = RE_EP_PREFIX.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s.\-_\[【（(]|[\u{4e00}-\u{9fff}])(?:EP?|#)(\d{1,4})(?:\s*[-~]\s*(?:EP?)?(\d{1,4})|E(?:P)?(\d{1,4}))?(?:$|[\s.\-_\]】）)vV]|[\u{4e00}-\u{9fff}])",
        )
        .unwrap()
    });
    let re_episode_word = RE_EPISODE_WORD.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s.\-_\[【（(])Episode[\s._\-]*(\d{1,4})(?:\s*[-~]\s*(\d{1,4}))?(?:$|[\s.\-_\]】）)vV])")
            .unwrap()
    });
    let re_bracket_num = RE_BRACKET_NUM.get_or_init(|| {
        Regex::new(r"[\[\(【（]\s*(\d{1,4})(?:v\d)?\s*[\]\)】）]").unwrap()
    });
    let re_dash_num = RE_DASH_NUM.get_or_init(|| {
        Regex::new(r"\s-\s(\d{1,4})(?:v\d)?(?:\s|\[|\(|$)").unwrap()
    });

    let mut season: Option<u32> = None;
    let mut episode: Option<u32> = None;
    let mut episode_end: Option<u32> = None;

    if let Some(cap) = re_sxxexx.captures(&stem) {
        season = cap.get(1).and_then(|m| m.as_str().parse().ok());
        episode = cap
            .get(2)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .filter(|n| *n < 5000);
        if let Some(ep) = episode {
            episode_end = parse_valid_episode_end(
                ep,
                cap.get(3).or_else(|| cap.get(4)).map(|m| m.as_str()),
            );
        }
    } else if let Some(cap) = re_nxnn.captures(&stem) {
        let s_val = cap.get(1).and_then(|m| m.as_str().parse::<u32>().ok());
        let e_val = cap.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
        if let (Some(s), Some(e)) = (s_val, e_val) {
            if (1..=30).contains(&s) && e < 1000 {
                season = Some(s);
                episode = Some(e);
                episode_end = parse_valid_episode_end(e, cap.get(3).map(|m| m.as_str()));
            }
        }
    } else if let Some(cap) = re_cn_ep.captures(&stem) {
        episode = cap
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .filter(|n| *n < 5000);
        if let Some(ep) = episode {
            episode_end = parse_valid_episode_end(ep, cap.get(2).map(|m| m.as_str()));
        }
    } else if let Some(cap) = re_episode_word.captures(&stem) {
        episode = cap
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .filter(|n| *n < 5000);
        if let Some(ep) = episode {
            episode_end = parse_valid_episode_end(ep, cap.get(2).map(|m| m.as_str()));
        }
    } else if let Some(cap) = re_ep_prefix.captures(&stem) {
        episode = cap
            .get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .filter(|n| *n < 5000);
        if let Some(ep) = episode {
            episode_end = parse_valid_episode_end(
                ep,
                cap.get(2).or_else(|| cap.get(3)).map(|m| m.as_str()),
            );
        }
    } else {
        // Bare Chinese `01集` / `12话` (skip summary phrases like `全12集`, `共24集`, `更新至07集`)
        for cap in re_cn_bare_ep.captures_iter(&stem) {
            let Some(m1) = cap.get(1) else { continue };
            let prefix = stem[..m1.start()].trim_end();
            let prev_char = prefix.chars().next_back();
            let is_summary_word = prev_char.is_some_and(|c| {
                c.is_ascii_digit()
                    || matches!(
                        c,
                        '全' | '共' | '至' | '到' | '更' | '合' | '总' | '總' | '剩' | '缺' | '约' | '約' | '超' | '近' | '每'
                    )
            });
            if is_summary_word {
                continue;
            }
            if let Ok(ep) = m1.as_str().parse::<u32>() {
                if ep < 5000 {
                    episode = Some(ep);
                    episode_end = parse_valid_episode_end(ep, cap.get(2).map(|m| m.as_str()));
                    break;
                }
            }
        }
    }

    if episode.is_none() {
        if let Some(cap) = re_dash_num.captures(&stem) {
            if let Some(n) = cap.get(1).and_then(|m| m.as_str().parse::<u32>().ok()) {
                if is_plausible_bracket_episode(n) {
                    episode = Some(n);
                }
            }
        }
    }

    if episode.is_none() {
        for cap in re_bracket_num.captures_iter(&stem) {
            if let Some(n) = cap.get(1).and_then(|m| m.as_str().parse::<u32>().ok()) {
                if is_plausible_bracket_episode(n) {
                    episode = Some(n);
                    break;
                }
            }
        }
    }

    if season.is_none() {
        season = extract_season_from_text(&stem);
    }

    let is_ova = is_ova_text(&stem);
    let quality_tags = extract_quality_tags(&stem);

    ParsedFileName {
        season,
        episode,
        episode_end,
        is_ova,
        display_title: stem,
        quality_tags,
    }
}

fn split_folder_segments(folder_path: &str) -> Vec<&str> {
    folder_path
        .split(['/', '\\'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}

fn is_pure_season_segment(seg: &str) -> bool {
    static RE_PURE_SEASON: OnceLock<Regex> = OnceLock::new();
    let re = RE_PURE_SEASON.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:S\d{1,2}|Season[\s._\-]*\d{1,2}|第\s*(?:\d{1,2}|[一二三四五六七八九十两兩]{1,3})\s*季)(?:[\s._\-]*(?:全\d+[集话話]?|完结|连载))?$",
        )
        .unwrap()
    });
    re.is_match(seg.trim())
}

fn is_pure_range_segment(seg: &str) -> bool {
    static RE_PURE_RANGE: OnceLock<Regex> = OnceLock::new();
    let re = RE_PURE_RANGE.get_or_init(|| {
        Regex::new(r"(?i)^(?:第\s*)?(?:EP?)?\d{1,4}\s*[-~至到]\s*(?:EP?)?\d{1,4}\s*[集话話期回]?$")
            .unwrap()
    });
    re.is_match(seg.trim())
}

fn strip_tech_tail_for_prefix(stem: &str) -> String {
    static RE_BRACKETS: OnceLock<Regex> = OnceLock::new();
    static RE_TECH_TAIL: OnceLock<Regex> = OnceLock::new();
    let re_brackets =
        RE_BRACKETS.get_or_init(|| Regex::new(r"[\[\(【（][^\]\)】）]*[\]\)】）]").unwrap());
    let re_tech = RE_TECH_TAIL.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s._\-])(?:2160p|4k|uhd|1440p|2k|1080p|1080i|fhd|720p|480p|hdr10\+?|hdr\s*vivid|hdr|sdr|dv|dovi|dolby|remux|bdmv|bluray|blu-ray|bdrip|web-dl|webdl|webrip|hdtv|hevc|x265|h\.?265|x264|h\.?264|av1|10bit|8bit|60fps|120fps|atmos|truehd|dts(?:-hd|:x)?|ddp?\d(?:\.\d)?|ac3|aac|flac|hq|高码率?|杜比视界|杜比|全景声|菁彩|臻彩|高帧率|原盘|蓝光|全\d+[集话話]|更新至\d+[集话話]?|国粤双语|国语|粤语|双语|多音轨|原声|中英?双?字|特效字幕|简繁|简中|繁中|内封|内嵌|硬字幕|无删减|未删减|导演剪辑版|导剪版|加长版|院线版|重制版|imax)(?:[\s._\-].*)?$",
        )
        .unwrap()
    });
    let no_br = re_brackets.replace_all(stem, " ");
    let no_tech = re_tech.replace(&no_br, "");
    no_tech
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '.' | '_' | '-'))
        .to_string()
}

fn merge_unique_tags(base: &mut Vec<String>, extra: Vec<String>) {
    for t in extra {
        if t == "HDR" && base.iter().any(|x| x == "HDR10+" || x == "菁彩HDR") {
            continue;
        }
        if !base.contains(&t) {
            base.push(t);
        }
    }
}

/// Enrich all videos from a cloud-drive share with:
/// - folder-inherited `season`, `is_ova`, and `quality_tags`
/// - batch-aware parsing for bare numeric (`01.mp4`), leading numeric (`01 4K.mkv`),
///   and common-prefix trailing numeric (`三体01.mp4` .. `三体07.mp4`) filenames.
pub fn enrich_share_videos(videos: &[ShareVideoInput]) -> Vec<EnrichedShareVideo> {
    static RE_BARE_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_LEAD_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_TRAIL_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_BAD_PREFIX_END: OnceLock<Regex> = OnceLock::new();

    let re_bare = RE_BARE_NUM.get_or_init(|| Regex::new(r"(?i)^0*(\d{1,4})(?:v\d)?$").unwrap());
    let re_lead =
        RE_LEAD_NUM.get_or_init(|| Regex::new(r"(?i)^0*(\d{1,3})(?:v\d)?[\s._\-]").unwrap());
    let re_trail =
        RE_TRAIL_NUM.get_or_init(|| Regex::new(r"(?i)^(.*?)[\s._\-]*0*(\d{1,3})(?:v\d)?$").unwrap());
    let re_bad_end = RE_BAD_PREFIX_END.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s._\-])(?:part|pt|cd|disc|disk|dvd|vol|season|s|x|h|hdr|ddp|ac|dts|aac|mp|av|bit|fps)$|[全共第]$",
        )
        .unwrap()
    });

    let mut out: Vec<EnrichedShareVideo> = videos
        .iter()
        .map(|v| {
            let parsed = parse_video_filename(&v.name);
            let segs = split_folder_segments(&v.folder_path);
            let folder_season = segs.iter().rev().find_map(|s| extract_season_from_text(s));
            let folder_ova = segs.iter().any(|s| is_ova_text(s));
            let mut tags = parsed.quality_tags;
            for seg in &segs {
                merge_unique_tags(&mut tags, extract_quality_tags(seg));
            }
            EnrichedShareVideo {
                season: parsed.season.or(folder_season),
                episode: parsed.episode,
                episode_end: parsed.episode_end,
                is_ova: parsed.is_ova || folder_ova,
                display_title: parsed.display_title,
                quality_tags: tags,
            }
        })
        .collect();

    // Group unparsed regular videos by normalized folder path
    let mut by_folder: HashMap<String, Vec<usize>> = HashMap::new();
    let mut all_bare_count = 0usize;
    for (idx, item) in out.iter().enumerate() {
        if item.episode.is_none() && !item.is_ova {
            let stem = item.display_title.trim();
            if re_bare
                .captures(stem)
                .and_then(|c| c.get(1)?.as_str().parse::<u32>().ok())
                .is_some_and(is_plausible_bracket_episode)
            {
                all_bare_count += 1;
            }
            let key = split_folder_segments(&videos[idx].folder_path).join("/");
            by_folder.entry(key).or_default().push(idx);
        }
    }

    for indices in by_folder.values() {
        // Pattern A: bare numeric stems (`01.mp4`, `02.mkv`, ...)
        let bare_matches: Vec<(usize, u32)> = indices
            .iter()
            .filter_map(|&idx| {
                let stem = out[idx].display_title.trim();
                let n = re_bare.captures(stem)?.get(1)?.as_str().parse::<u32>().ok()?;
                is_plausible_bracket_episode(n).then_some((idx, n))
            })
            .collect();
        if bare_matches.len() >= 2 || (bare_matches.len() == 1 && all_bare_count >= 2) {
            for (idx, n) in bare_matches {
                out[idx].episode = Some(n);
            }
            continue;
        }

        if indices.len() < 2 {
            continue;
        }

        // Pattern B: leading numeric token (`01 4K HDR.mkv`, `02 - 标题.mp4`)
        let lead_matches: Vec<(usize, u32)> = indices
            .iter()
            .filter_map(|&idx| {
                let stem = out[idx].display_title.trim();
                let n = re_lead.captures(stem)?.get(1)?.as_str().parse::<u32>().ok()?;
                is_plausible_bracket_episode(n).then_some((idx, n))
            })
            .collect();
        let lead_distinct: HashSet<u32> = lead_matches.iter().map(|(_, n)| *n).collect();
        if lead_matches.len() >= 2 && lead_distinct.len() >= 2 {
            for (idx, n) in lead_matches {
                out[idx].episode = Some(n);
            }
            continue;
        }

        // Pattern C: common cleaned title prefix + trailing episode integer (`三体01 4K.mp4`, `Show 02 1080p.mkv`)
        let mut prefix_groups: HashMap<String, Vec<(usize, u32)>> = HashMap::new();
        for &idx in indices {
            let cleaned = strip_tech_tail_for_prefix(&out[idx].display_title);
            let Some(cap) = re_trail.captures(&cleaned) else {
                continue;
            };
            let raw_prefix = cap
                .get(1)
                .map(|m| m.as_str())
                .unwrap_or("")
                .trim_matches(|c: char| c.is_whitespace() || matches!(c, '.' | '_' | '-'));
            if raw_prefix.is_empty()
                || raw_prefix.chars().next_back().is_some_and(|c| c.is_ascii_digit())
                || re_bad_end.is_match(raw_prefix)
            {
                continue;
            }
            let Some(n) = cap.get(2).and_then(|m| m.as_str().parse::<u32>().ok()) else {
                continue;
            };
            if !is_plausible_bracket_episode(n) {
                continue;
            }
            let norm_prefix: String = raw_prefix
                .chars()
                .filter(|c| !c.is_whitespace() && !matches!(c, '.' | '_' | '-'))
                .flat_map(char::to_lowercase)
                .collect();
            if norm_prefix.chars().count() >= 1 {
                prefix_groups.entry(norm_prefix).or_default().push((idx, n));
            }
        }
        for group in prefix_groups.values() {
            let distinct: HashSet<u32> = group.iter().map(|(_, n)| *n).collect();
            if distinct.len() >= 2 {
                for &(idx, n) in group {
                    out[idx].episode = Some(n);
                }
            }
        }
    }

    out
}

fn extract_year_from_text(text: &str) -> Option<u32> {
    static RE_YEAR: OnceLock<Regex> = OnceLock::new();
    let re = RE_YEAR
        .get_or_init(|| Regex::new(r"(?:^|[^\d])((?:19|20)\d{2})(?:$|[^\d])").unwrap());
    let mut found = None;
    for cap in re.captures_iter(text) {
        if let Ok(y) = cap[1].parse::<u32>() {
            if (1920..=2035).contains(&y) {
                found = Some(y);
            }
        }
    }
    found
}

fn movie_base_key(name: &str) -> Option<(String, Option<u32>)> {
    static RE_YEAR_DROP: OnceLock<Regex> = OnceLock::new();
    let re_year = RE_YEAR_DROP
        .get_or_init(|| Regex::new(r"(?:^|[\s._\-])(?:19|20)\d{2}(?:$|[\s._\-])").unwrap());
    let stem = strip_extension(name);
    let year = extract_year_from_text(&stem);
    let stripped = strip_tech_tail_for_prefix(&stem);
    let without_year = re_year.replace_all(&stripped, " ");
    let to_norm = |s: &str| -> String {
        s.chars()
            .filter(|c| {
                !c.is_whitespace()
                    && !matches!(
                        c,
                        '.' | '_'
                            | '-'
                            | ':'
                            | '：'
                            | '·'
                            | '•'
                            | ','
                            | '，'
                            | '!'
                            | '！'
                            | '?'
                            | '？'
                            | '\''
                            | '"'
                            | '“'
                            | '”'
                            | '《'
                            | '》'
                            | '「'
                            | '」'
                            | '('
                            | ')'
                            | '（'
                            | '）'
                            | '['
                            | ']'
                            | '【'
                            | '】'
                    )
            })
            .flat_map(char::to_lowercase)
            .collect()
    };
    let norm = to_norm(&without_year);
    let final_norm = if norm.is_empty() {
        to_norm(&stripped)
    } else {
        norm
    };
    if final_norm.is_empty() {
        None
    } else {
        Some((final_norm, year))
    }
}

fn primary_resolution_tag(tags: &[String]) -> Option<&'static str> {
    if tags.iter().any(|t| t == "Remux") {
        Some("Remux")
    } else if tags.iter().any(|t| t == "4K") {
        Some("4K")
    } else if tags.iter().any(|t| t == "2K") {
        Some("2K")
    } else if tags.iter().any(|t| t == "1080P") {
        Some("1080P")
    } else if tags.iter().any(|t| t == "720P") {
        Some("720P")
    } else {
        None
    }
}

fn coarse_quality_label(tags: &[String], name: &str, folder_path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(res) = primary_resolution_tag(tags) {
        if res == "Remux" && tags.iter().any(|t| t == "4K") {
            parts.push("4K Remux");
        } else {
            parts.push(res);
        }
    }
    if tags.iter().any(|t| t == "杜比视界") {
        parts.push("杜比视界");
    }
    if tags.iter().any(|t| t == "HDR10+") {
        parts.push("HDR10+");
    } else if tags.iter().any(|t| t == "菁彩HDR") {
        parts.push("菁彩HDR");
    } else if tags.iter().any(|t| t == "HDR") {
        parts.push("HDR");
    } else if tags.iter().any(|t| t == "SDR") {
        parts.push("SDR");
    }
    if tags.iter().any(|t| t == "高帧率") {
        parts.push("高帧率");
    }
    if tags.iter().any(|t| t == "高码") {
        parts.push("高码");
    }
    if parts.is_empty() {
        let upper = format!("{folder_path} {name}").to_ascii_uppercase();
        if upper.contains("480P") {
            parts.push("480P");
        }
    }
    parts.join(" ")
}

fn detailed_quality_label(tags: &[String], name: &str, folder_path: &str) -> String {
    let base = coarse_quality_label(tags, name, folder_path);
    let combined = format!("{folder_path} {name}");
    let upper = combined.to_ascii_uppercase();
    let mut extra: Vec<&str> = Vec::new();

    if combined.contains("导演剪辑") || combined.contains("导剪") {
        extra.push("导剪版");
    } else if combined.contains("加长版") || upper.contains("EXTENDED") {
        extra.push("加长版");
    } else if upper.contains("IMAX") {
        extra.push("IMAX");
    }
    if upper.contains("BLURAY") || upper.contains("BLU-RAY") || combined.contains("蓝光") {
        extra.push("蓝光");
    } else if upper.contains("WEB-DL") || upper.contains("WEBDL") {
        extra.push("WEB-DL");
    } else if upper.contains("WEBRIP") {
        extra.push("WEBRip");
    } else if upper.contains("BDRIP") {
        extra.push("BDRip");
    }
    if combined.contains("国粤双语") || combined.contains("国粤") {
        extra.push("国粤双语");
    } else if combined.contains("双语") && !combined.contains("双语字幕") {
        extra.push("双语");
    } else if combined.contains("国语") || combined.contains("国配") {
        extra.push("国语");
    } else if combined.contains("粤语") || combined.contains("粤配") {
        extra.push("粤语");
    } else if combined.contains("原声") {
        extra.push("原声");
    }
    if tags.iter().any(|t| t == "全景声") {
        extra.push("全景声");
    } else if tags.iter().any(|t| t == "无损音轨") {
        extra.push("无损音轨");
    }
    if tags.iter().any(|t| t == "AV1") {
        extra.push("AV1");
    } else if tags.iter().any(|t| t == "HEVC") {
        extra.push("HEVC");
    } else if upper.contains("H264") || upper.contains("H.264") || upper.contains("X264") || upper.contains("AVC") {
        extra.push("H264");
    }
    if combined.contains("简繁") || combined.contains("双语字幕") || upper.contains("CHS&CHT") {
        extra.push("简繁");
    } else if combined.contains("简中") || combined.contains("简体") || contains_quality_needle(&upper, "CHS") {
        extra.push("简中");
    } else if combined.contains("繁中") || combined.contains("繁体") || contains_quality_needle(&upper, "CHT") {
        extra.push("繁中");
    }

    if base.is_empty() {
        extra.join(" ")
    } else if extra.is_empty() {
        base
    } else {
        format!("{base} · {}", extra.join(" "))
    }
}

fn release_group_label(name: &str) -> String {
    static RE_FANSUB: OnceLock<Regex> = OnceLock::new();
    static RE_GROUP: OnceLock<Regex> = OnceLock::new();
    let stem = strip_extension(name);
    let re_fansub = RE_FANSUB.get_or_init(|| Regex::new(r"^[\[【]([^\]】]{1,24})[\]】]").unwrap());
    let re_group =
        RE_GROUP.get_or_init(|| Regex::new(r"-([A-Za-z0-9@._]{2,20})(?:[\s\[【(]|$)").unwrap());
    if let Some(cap) = re_fansub.captures(&stem) {
        let g = cap[1].trim();
        if !g.chars().all(|c| c.is_ascii_digit()) {
            return g.to_string();
        }
    }
    if let Some(cap) = re_group.captures(&stem) {
        let g = cap[1].trim();
        let up = g.to_ascii_uppercase();
        if !matches!(up.as_str(), "DL" | "RAY" | "HD" | "BIT" | "264" | "265")
            && !g.chars().all(|c| c.is_ascii_digit())
        {
            return g.to_string();
        }
    }
    if let Some((_, ext)) = name.rsplit_once('.') {
        return ext.to_ascii_uppercase();
    }
    String::new()
}

fn quality_rank_score(tags: &[String], label: &str) -> i32 {
    let mut score = 0;
    if tags.iter().any(|t| t == "Remux") {
        score += 500;
    }
    if tags.iter().any(|t| t == "4K") {
        score += 400;
    } else if tags.iter().any(|t| t == "2K") {
        score += 300;
    } else if tags.iter().any(|t| t == "1080P") {
        score += 200;
    } else if tags.iter().any(|t| t == "720P") {
        score += 100;
    }
    if tags.iter().any(|t| t == "杜比视界") {
        score += 80;
    }
    if tags.iter().any(|t| t == "HDR10+") {
        score += 65;
    } else if tags.iter().any(|t| t == "菁彩HDR") {
        score += 55;
    } else if tags.iter().any(|t| t == "HDR") {
        score += 50;
    } else if tags.iter().any(|t| t == "SDR") {
        score += 10;
    }
    if tags.iter().any(|t| t == "高码") {
        score += 30;
    }
    if tags.iter().any(|t| t == "高帧率") {
        score += 25;
    }
    if tags.iter().any(|t| t == "全景声") {
        score += 20;
    }
    if tags.iter().any(|t| t == "无损音轨") {
        score += 15;
    }
    if tags.iter().any(|t| t == "10bit") {
        score += 10;
    }
    if tags.iter().any(|t| t == "HEVC") || tags.iter().any(|t| t == "AV1") {
        score += 5;
    }
    let up = label.to_ascii_uppercase();
    if up.contains("4K") && score < 400 {
        score += 400;
    } else if up.contains("1080") && score < 200 {
        score += 200;
    } else if up.contains("720") && score < 100 {
        score += 100;
    }
    score
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum LogicalItemKey {
    Episode(u32, u32),
    Movie(String, Option<u32>),
}

fn bucket_has_duplicates(indices: &[usize], keys: &[Option<LogicalItemKey>]) -> bool {
    let mut seen: HashSet<&LogicalItemKey> = HashSet::new();
    for &idx in indices {
        if let Some(ref k) = keys[idx] {
            if !seen.insert(k) {
                return true;
            }
        }
    }
    false
}

fn bucket_overlap(a: &[usize], b: &[usize], keys: &[Option<LogicalItemKey>]) -> bool {
    let set_a: HashSet<&LogicalItemKey> = a.iter().filter_map(|&i| keys[i].as_ref()).collect();
    b.iter().any(|&i| keys[i].as_ref().is_some_and(|k| set_a.contains(k)))
}

fn split_bucket_by_fn<F>(
    base_label: &str,
    indices: Vec<usize>,
    mut label_fn: F,
) -> Vec<(String, Vec<usize>)>
where
    F: FnMut(usize) -> String,
{
    let mut map: HashMap<String, Vec<usize>> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for idx in indices {
        let sub = label_fn(idx);
        let combined = match (base_label.is_empty(), sub.is_empty()) {
            (true, true) => String::new(),
            (true, false) => sub,
            (false, true) => base_label.to_string(),
            (false, false) => {
                if base_label.to_ascii_lowercase().contains(&sub.to_ascii_lowercase()) {
                    base_label.to_string()
                } else {
                    format!("{base_label} · {sub}")
                }
            }
        };
        if !map.contains_key(&combined) {
            order.push(combined.clone());
        }
        map.entry(combined).or_default().push(idx);
    }
    order
        .into_iter()
        .filter_map(|k| map.remove(&k).map(|v| (k, v)))
        .collect()
}

fn split_remaining_by_size_slots(
    base_label: &str,
    indices: Vec<usize>,
    keys: &[Option<LogicalItemKey>],
    videos: &[ShareVideoInput],
) -> Vec<(String, Vec<usize>)> {
    let mut by_key: HashMap<LogicalItemKey, Vec<usize>> = HashMap::new();
    let mut unkeyed: Vec<usize> = Vec::new();
    for idx in indices {
        if let Some(ref k) = keys[idx] {
            by_key.entry(k.clone()).or_default().push(idx);
        } else {
            unkeyed.push(idx);
        }
    }
    let mut max_slots = 1usize;
    for group in by_key.values_mut() {
        group.sort_by(|&a, &b| {
            videos[b]
                .size
                .cmp(&videos[a].size)
                .then_with(|| videos[a].name.to_lowercase().cmp(&videos[b].name.to_lowercase()))
        });
        max_slots = max_slots.max(group.len());
    }
    let mut slots: Vec<Vec<usize>> = vec![Vec::new(); max_slots];
    for group in by_key.into_values() {
        for (slot_idx, file_idx) in group.into_iter().enumerate() {
            slots[slot_idx].push(file_idx);
        }
    }
    if let Some(first) = slots.first_mut() {
        first.extend(unkeyed);
    }
    slots
        .into_iter()
        .enumerate()
        .filter(|(_, v)| !v.is_empty())
        .map(|(i, v)| {
            let label = if base_label.is_empty() {
                format!("版本 {}", i + 1)
            } else {
                format!("{base_label} #{}", i + 1)
            };
            (label, v)
        })
        .collect()
}

fn refine_duplicate_bucket(
    base_label: &str,
    indices: Vec<usize>,
    keys: &[Option<LogicalItemKey>],
    videos: &[ShareVideoInput],
    enriched: &[EnrichedShareVideo],
) -> Vec<(String, Vec<usize>)> {
    if !bucket_has_duplicates(&indices, keys) {
        return vec![(base_label.to_string(), indices)];
    }

    // Track total copy counts per logical key inside this bucket for safe orphan merging
    let mut key_counts: HashMap<&LogicalItemKey, usize> = HashMap::new();
    for &idx in &indices {
        if let Some(ref k) = keys[idx] {
            *key_counts.entry(k).or_insert(0) += 1;
        }
    }

    // Level 1: coarse quality tier (Remux / 4K / 2K / 1080P / 720P + DV / HDR / SDR + 高帧率 + 高码)
    let mut stage1 = split_bucket_by_fn(base_label, indices.clone(), |idx| {
        coarse_quality_label(
            &enriched[idx].quality_tags,
            &videos[idx].name,
            &videos[idx].folder_path,
        )
    });

    // Conservative orphan merge: if a single episode forgot e.g. `HDR` while sharing the same resolution tier
    if stage1.len() >= 2 {
        let total_sub_buckets = stage1.len();
        stage1.sort_by_key(|a| std::cmp::Reverse(a.1.len()));
        let mut merged: Vec<(String, Vec<usize>)> = Vec::new();
        for (lbl, idxs) in stage1 {
            let can_be_orphan = !idxs.is_empty()
                && idxs.iter().all(|&i| {
                    keys[i]
                        .as_ref()
                        .is_some_and(|k| key_counts.get(k).copied().unwrap_or(0) < total_sub_buckets)
                });
            let small_res = idxs
                .first()
                .and_then(|&i| primary_resolution_tag(&enriched[i].quality_tags));
            let mut target_pos = None;
            if can_be_orphan {
                for (m_pos, (_, m_idxs)) in merged.iter().enumerate() {
                    if m_idxs.len() <= idxs.len() {
                        continue;
                    }
                    if bucket_overlap(&idxs, m_idxs, keys) {
                        continue;
                    }
                    let big_res = m_idxs
                        .first()
                        .and_then(|&i| primary_resolution_tag(&enriched[i].quality_tags));
                    if small_res.is_none() || small_res == big_res {
                        target_pos = Some(m_pos);
                        break;
                    }
                }
            }
            if let Some(pos) = target_pos {
                merged[pos].1.extend(idxs);
            } else {
                merged.push((lbl, idxs));
            }
        }
        stage1 = merged;
    }

    // Level 2: detailed source/audio/language/codec/subtitle/cut tags for any bucket still having duplicates
    let mut stage2 = Vec::new();
    for (lbl, idxs) in stage1 {
        if !bucket_has_duplicates(&idxs, keys) {
            stage2.push((lbl, idxs));
            continue;
        }
        let sub = split_bucket_by_fn(base_label, idxs, |idx| {
            detailed_quality_label(
                &enriched[idx].quality_tags,
                &videos[idx].name,
                &videos[idx].folder_path,
            )
        });
        stage2.extend(sub);
    }

    // Level 3: fansub / release group / extension for any bucket still having duplicates
    let mut stage3 = Vec::new();
    for (lbl, idxs) in stage2 {
        if !bucket_has_duplicates(&idxs, keys) {
            stage3.push((lbl, idxs));
            continue;
        }
        let sub = split_bucket_by_fn(&lbl, idxs, |idx| release_group_label(&videos[idx].name));
        stage3.extend(sub);
    }

    // Level 4: deterministic size-descending slot assignment so zero lines ever hold duplicate episodes
    let mut final_buckets = Vec::new();
    for (lbl, idxs) in stage3 {
        if !bucket_has_duplicates(&idxs, keys) {
            final_buckets.push((lbl, idxs));
        } else {
            final_buckets.extend(split_remaining_by_size_slots(&lbl, idxs, keys, videos));
        }
    }
    final_buckets
}

fn sort_video_indices(
    indices: &mut [usize],
    videos: &[ShareVideoInput],
    enriched: &[EnrichedShareVideo],
) {
    indices.sort_by(|&a, &b| {
        enriched[a]
            .is_ova
            .cmp(&enriched[b].is_ova)
            .then_with(|| {
                enriched[a]
                    .season
                    .unwrap_or(1)
                    .cmp(&enriched[b].season.unwrap_or(1))
            })
            .then_with(|| {
                enriched[a]
                    .episode
                    .unwrap_or(u32::MAX)
                    .cmp(&enriched[b].episode.unwrap_or(u32::MAX))
            })
            .then_with(|| videos[a].name.to_lowercase().cmp(&videos[b].name.to_lowercase()))
    });
}

fn compute_relative_version_folders(
    regular_indices: &[usize],
    videos: &[ShareVideoInput],
) -> HashMap<usize, String> {
    let seg_lists: Vec<(usize, Vec<&str>)> = regular_indices
        .iter()
        .map(|&idx| (idx, split_folder_segments(&videos[idx].folder_path)))
        .collect();
    let common_prefix_len = if let Some((_, first)) = seg_lists.first() {
        let mut len = first.len();
        for (_, segs) in &seg_lists[1..] {
            len = len.min(segs.len());
            for i in 0..len {
                if segs[i] != first[i] {
                    len = i;
                    break;
                }
            }
        }
        len
    } else {
        0
    };

    let mut out = HashMap::with_capacity(seg_lists.len());
    for (idx, segs) in seg_lists {
        let meaningful: Vec<&str> = segs[common_prefix_len..]
            .iter()
            .copied()
            .filter(|s| !is_pure_season_segment(s) && !is_pure_range_segment(s))
            .collect();
        out.insert(idx, meaningful.join(" / "));
    }
    out
}

fn count_unique_regular_episodes(
    indices: &[usize],
    enriched: &[EnrichedShareVideo],
    keys: &[Option<LogicalItemKey>],
) -> usize {
    let mut numbered_set: HashSet<(u32, u32)> = HashSet::new();
    let mut movie_set: HashSet<(&str, Option<u32>)> = HashSet::new();
    let mut unkeyed_count = 0usize;
    for &idx in indices {
        if enriched[idx].is_ova {
            continue;
        }
        if let Some(ep) = enriched[idx].episode {
            let s = enriched[idx].season.unwrap_or(1);
            if ep == 0 {
                numbered_set.insert((s, 0));
            } else {
                let end = enriched[idx].episode_end.unwrap_or(ep).min(ep + 10);
                for e in ep..=end {
                    numbered_set.insert((s, e));
                }
            }
        } else if let Some(LogicalItemKey::Movie(ref title, year)) = keys[idx] {
            movie_set.insert((title.as_str(), year));
        } else {
            unkeyed_count += 1;
        }
    }
    numbered_set.len() + movie_set.len() + unkeyed_count
}

/// Group cloud-drive share videos into deduplicated quality/version playback lines.
///
/// - When a share has 7 episodes × 4 qualities (= 28 files), produces 4 version lines of 7 episodes
///   each (`unique_episode_count = 7`, `version_count = 4`), whether organized in subfolders or flat.
/// - When a share has 1 movie × 4 qualities (= 4 files), produces 4 version lines of 1 video each
///   (`unique_episode_count = 1`, `version_count = 4`).
/// - When a share has NO duplicate episodes/movies (including multi-season shares like `/第一季` +
///   `/第二季` or movie trilogies like `指环王1/2/3`), keeps a single `default` line unchanged.
pub fn group_share_video_lines(
    videos: &[ShareVideoInput],
    default_line_name: &str,
) -> ShareGroupingOutcome {
    let enriched = enrich_share_videos(videos);
    let raw_video_count = videos.len();
    if videos.is_empty() {
        return ShareGroupingOutcome {
            enriched,
            lines: Vec::new(),
            unique_episode_count: 0,
            version_count: 0,
            raw_video_count: 0,
        };
    }

    let regular_indices: Vec<usize> = (0..videos.len()).filter(|&i| !enriched[i].is_ova).collect();
    let extra_indices: Vec<usize> = (0..videos.len()).filter(|&i| enriched[i].is_ova).collect();

    let numbered_regular_count = regular_indices
        .iter()
        .filter(|&&i| enriched[i].episode.is_some())
        .count();

    let mut keys: Vec<Option<LogicalItemKey>> = vec![None; videos.len()];
    for &idx in &regular_indices {
        if let Some(ep) = enriched[idx].episode {
            keys[idx] = Some(LogicalItemKey::Episode(
                enriched[idx].season.unwrap_or(1),
                ep,
            ));
        }
    }
    let has_numbered_dups = bucket_has_duplicates(&regular_indices, &keys);

    let mut has_movie_dups = false;
    if !has_numbered_dups && numbered_regular_count == 0 && regular_indices.len() >= 2 {
        for &idx in &regular_indices {
            if let Some((base, year)) = movie_base_key(&videos[idx].name) {
                keys[idx] = Some(LogicalItemKey::Movie(base, year));
            }
        }
        // Also collapse yearless copy into exact-same-title copy when only 1 distinct year exists for that title
        let mut title_years: HashMap<String, HashSet<u32>> = HashMap::new();
        for &idx in &regular_indices {
            if let Some(LogicalItemKey::Movie(ref t, Some(y))) = keys[idx] {
                title_years.entry(t.clone()).or_default().insert(y);
            }
        }
        for &idx in &regular_indices {
            if let Some(LogicalItemKey::Movie(ref t, None)) = keys[idx] {
                if let Some(ys) = title_years.get(t) {
                    if ys.len() == 1 {
                        let only_y = *ys.iter().next().unwrap();
                        keys[idx] = Some(LogicalItemKey::Movie(t.clone(), Some(only_y)));
                    }
                }
            }
        }
        has_movie_dups = bucket_has_duplicates(&regular_indices, &keys);
    }

    let unique_regular = count_unique_regular_episodes(&regular_indices, &enriched, &keys);

    if !has_numbered_dups && !has_movie_dups {
        let mut all: Vec<usize> = (0..videos.len()).collect();
        sort_video_indices(&mut all, videos, &enriched);
        let unique_ep_count = if unique_regular > 0 {
            unique_regular
        } else {
            videos.len()
        };
        return ShareGroupingOutcome {
            enriched,
            lines: vec![ShareVideoLine {
                id: "default".to_string(),
                name: default_line_name.to_string(),
                indices: all,
                is_extra_line: regular_indices.is_empty(),
                regular_episode_count: unique_regular,
                remarks: String::new(),
            }],
            unique_episode_count: unique_ep_count,
            version_count: 1,
            raw_video_count,
        };
    }

    // Decide whether non-season folders separate at least one duplicate pair
    let rel_folders = compute_relative_version_folders(&regular_indices, videos);
    let mut folders_by_key: HashMap<&LogicalItemKey, HashSet<&str>> = HashMap::new();
    for &idx in &regular_indices {
        if let Some(ref k) = keys[idx] {
            let f = rel_folders.get(&idx).map(String::as_str).unwrap_or("");
            folders_by_key.entry(k).or_default().insert(f);
        }
    }
    let split_by_folder = folders_by_key.values().any(|set| set.len() >= 2);

    let initial_buckets: Vec<(String, Vec<usize>)> = if split_by_folder {
        let mut map: HashMap<String, Vec<usize>> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        for &idx in &regular_indices {
            let folder = rel_folders.get(&idx).cloned().unwrap_or_default();
            if !map.contains_key(&folder) {
                order.push(folder.clone());
            }
            map.entry(folder).or_default().push(idx);
        }
        order
            .into_iter()
            .filter_map(|k| map.remove(&k).map(|v| (k, v)))
            .collect()
    } else {
        vec![(String::new(), regular_indices.clone())]
    };

    let mut raw_lines: Vec<(String, Vec<usize>)> = Vec::new();
    for (folder_lbl, idxs) in initial_buckets {
        raw_lines.extend(refine_duplicate_bucket(
            &folder_lbl,
            idxs,
            &keys,
            videos,
            &enriched,
        ));
    }

    // Fill empty labels cleanly using the bucket's dominant quality label (or fallback default)
    for (idx, (lbl, idxs)) in raw_lines.iter_mut().enumerate() {
        sort_video_indices(idxs, videos, &enriched);
        if lbl.trim().is_empty() {
            let inferred = idxs
                .first()
                .map(|&i| {
                    coarse_quality_label(
                        &enriched[i].quality_tags,
                        &videos[i].name,
                        &videos[i].folder_path,
                    )
                })
                .unwrap_or_default();
            *lbl = if !inferred.is_empty() {
                inferred
            } else {
                format!("版本 {}", idx + 1)
            };
        }
    }

    // Score & sort regular lines: most complete first, then highest quality, then largest average size
    struct ScoredLine {
        name: String,
        indices: Vec<usize>,
        reg_count: usize,
        q_score: i32,
        avg_size: u64,
    }
    let mut scored: Vec<ScoredLine> = raw_lines
        .into_iter()
        .map(|(name, indices)| {
            let reg_count = count_unique_regular_episodes(&indices, &enriched, &keys);
            let q_sum: i64 = indices
                .iter()
                .map(|&i| quality_rank_score(&enriched[i].quality_tags, &name) as i64)
                .sum();
            let q_score = if indices.is_empty() {
                0
            } else {
                (q_sum / indices.len() as i64) as i32
            };
            let s_sum: u128 = indices.iter().map(|&i| videos[i].size as u128).sum();
            let avg_size = if indices.is_empty() {
                0
            } else {
                (s_sum / indices.len() as u128) as u64
            };
            ScoredLine {
                name,
                indices,
                reg_count,
                q_score,
                avg_size,
            }
        })
        .collect();

    scored.sort_by(|a, b| {
        b.reg_count
            .cmp(&a.reg_count)
            .then_with(|| b.q_score.cmp(&a.q_score))
            .then_with(|| b.avg_size.cmp(&a.avg_size))
            .then_with(|| a.name.cmp(&b.name))
    });

    // Ensure unique display labels across lines
    let mut label_seen: HashMap<String, usize> = HashMap::new();
    let version_count = scored.len().max(1);
    let mut lines: Vec<ShareVideoLine> = Vec::with_capacity(scored.len() + 1);
    for (i, item) in scored.into_iter().enumerate() {
        let cnt = label_seen.entry(item.name.clone()).or_insert(0);
        *cnt += 1;
        let final_name = if *cnt > 1 {
            format!("{} #{}", item.name, *cnt)
        } else {
            item.name
        };
        lines.push(ShareVideoLine {
            id: if i == 0 {
                "default".to_string()
            } else {
                format!("line-{i}")
            },
            name: final_name,
            indices: item.indices,
            is_extra_line: false,
            regular_episode_count: item.reg_count,
            remarks: String::new(),
        });
    }

    if !extra_indices.is_empty() {
        let mut extras = extra_indices;
        sort_video_indices(&mut extras, videos, &enriched);
        lines.push(ShareVideoLine {
            id: "extras".to_string(),
            name: "特典/花絮".to_string(),
            indices: extras,
            is_extra_line: true,
            regular_episode_count: 0,
            remarks: "番外/特典".to_string(),
        });
    }

    ShareGroupingOutcome {
        enriched,
        lines,
        unique_episode_count: unique_regular.max(1),
        version_count,
        raw_video_count,
    }
}

/// Format `vod_remarks` concisely from a `ShareGroupingOutcome`.
pub fn format_share_vod_remarks(outcome: &ShareGroupingOutcome) -> String {
    if outcome.unique_episode_count <= 1 {
        if outcome.version_count > 1 {
            format!("{} 个版本", outcome.version_count)
        } else {
            "正片".to_string()
        }
    } else if outcome.version_count > 1 {
        format!("{} 集 · {} 版本", outcome.unique_episode_count, outcome.version_count)
    } else {
        format!("{} 集", outcome.unique_episode_count)
    }
}

/// Extract an explicit complete-series episode count from a PanSou share note (e.g. `全24集`),
/// conservatively returning `None` when the note indicates an ongoing upload (`更新至`/`更至`/`连载`).
pub fn extract_expected_episodes_from_note(note: &str) -> Option<u32> {
    static RE_ONGOING: OnceLock<Regex> = OnceLock::new();
    static RE_FULL: OnceLock<Regex> = OnceLock::new();
    let trimmed = note.trim();
    if trimmed.is_empty() {
        return None;
    }
    let re_ongoing = RE_ONGOING
        .get_or_init(|| Regex::new(r"(?i)(?:更新至|更至|更到|连载中?|連載中?|每周更新|追更)").unwrap());
    if re_ongoing.is_match(trimmed) {
        return None;
    }
    let re_full = RE_FULL.get_or_init(|| Regex::new(r"全\s*(\d{1,4})\s*[集话話期]").unwrap());
    let cap = re_full.captures(trimmed)?;
    let n = cap.get(1)?.as_str().parse::<u32>().ok()?;
    (2..=2000).contains(&n).then_some(n)
}

fn format_number_ranges(nums: &[u32], max_segments: usize) -> String {
    if nums.is_empty() {
        return String::new();
    }
    let mut ranges: Vec<(u32, u32)> = Vec::new();
    let mut start = nums[0];
    let mut end = nums[0];
    for &n in &nums[1..] {
        if n == end + 1 {
            end = n;
        } else if n > end {
            ranges.push((start, end));
            start = n;
            end = n;
        }
    }
    ranges.push((start, end));

    let shown: Vec<String> = ranges
        .iter()
        .take(max_segments)
        .map(|&(a, b)| {
            if a == b {
                format!("{a}")
            } else {
                format!("{a}-{b}")
            }
        })
        .collect();
    if ranges.len() > max_segments {
        format!("{} 等共{}集", shown.join("、"), nums.len())
    } else {
        shown.join("、")
    }
}

fn format_episode_set_range(eps: &BTreeSet<u32>) -> String {
    let vec: Vec<u32> = eps.iter().copied().collect();
    if vec.len() == 1 {
        return format!("仅第{}集", vec[0]);
    }
    format!("{}集", format_number_ranges(&vec, 4))
}

fn format_missing_range_tuple(a: u32, b: u32) -> String {
    if a == b {
        format!("{a}")
    } else {
        format!("{a}-{b}")
    }
}

/// Analyze video files inside a cloud-drive share for:
/// - empty share detection (`content_status = "empty"`)
/// - accurate deduplicated episode count (`7 eps × 4 qualities -> episode_count = 7, version_count = 4, video_file_count = 28`)
/// - missing leading episodes (not starting from episode 1), middle gaps, explicit `全N集` trailing gaps,
///   and cross-version fragmentation (`content_status = "incomplete"`).
pub fn analyze_share_completeness(
    videos: &[ShareVideoInput],
    expected_episodes: Option<u32>,
    truncated: bool,
) -> ShareCompletenessReport {
    if videos.is_empty() {
        return ShareCompletenessReport {
            content_status: "empty".to_string(),
            episode_count: 0,
            video_file_count: 0,
            version_count: 0,
            episode_range: None,
            missing_episodes: Vec::new(),
            missing_summary: Some("无视频文件".to_string()),
            truncated,
        };
    }

    // Ignore tiny unnumbered decoy/ad clips (< 2 MB) when the share contains real videos (>= 20 MB)
    let has_substantial = videos.iter().any(|v| v.size >= 20 * 1024 * 1024);
    let filtered: Vec<ShareVideoInput> = if has_substantial {
        let kept: Vec<ShareVideoInput> = videos
            .iter()
            .filter(|v| {
                !(v.size > 0
                    && v.size < 2 * 1024 * 1024
                    && parse_video_filename(&v.name).episode.is_none())
            })
            .cloned()
            .collect();
        if kept.is_empty() {
            videos.to_vec()
        } else {
            kept
        }
    } else {
        videos.to_vec()
    };

    let grouping = group_share_video_lines(&filtered, "默认");
    let raw_count = filtered.len();

    let regular_exists = grouping.enriched.iter().any(|e| !e.is_ova);
    if !regular_exists {
        return ShareCompletenessReport {
            content_status: "incomplete".to_string(),
            episode_count: 0,
            video_file_count: raw_count,
            version_count: 1,
            episode_range: None,
            missing_episodes: Vec::new(),
            missing_summary: Some("仅含预告/花絮/特典".to_string()),
            truncated,
        };
    }

    // Collect covered positive regular episodes per season (ep == 0 prologue does not shift min_ep)
    let mut season_eps: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();
    for item in &grouping.enriched {
        if item.is_ova {
            continue;
        }
        if let Some(ep) = item.episode {
            if ep == 0 {
                continue;
            }
            let s = item.season.unwrap_or(1);
            let end = item.episode_end.unwrap_or(ep).min(ep + 10);
            let set = season_eps.entry(s).or_default();
            for e in ep..=end {
                set.insert(e);
            }
        }
    }

    if season_eps.is_empty() {
        let ep_cnt = grouping.unique_episode_count;
        if !truncated {
            if let Some(exp) = expected_episodes {
                if exp > 1 && ep_cnt < exp as usize {
                    return ShareCompletenessReport {
                        content_status: "incomplete".to_string(),
                        episode_count: ep_cnt,
                        video_file_count: raw_count,
                        version_count: grouping.version_count,
                        episode_range: None,
                        missing_episodes: Vec::new(),
                        missing_summary: Some(format!("实有{ep_cnt}集，标称全{exp}集")),
                        truncated,
                    };
                }
            }
        }
        return ShareCompletenessReport {
            content_status: "complete".to_string(),
            episode_count: ep_cnt,
            video_file_count: raw_count,
            version_count: grouping.version_count,
            episode_range: None,
            missing_episodes: Vec::new(),
            missing_summary: None,
            truncated,
        };
    }

    let multi_season = season_eps.len() > 1;
    let total_covered: usize = season_eps.values().map(BTreeSet::len).sum();
    let episode_range = if multi_season {
        Some(
            season_eps
                .iter()
                .map(|(s, eps)| format!("S{s:02}: {}", format_episode_set_range(eps)))
                .collect::<Vec<_>>()
                .join(" · "),
        )
    } else {
        season_eps.values().next().map(format_episode_set_range)
    };

    const MAX_MISSING_LIST: usize = 50;
    let mut missing_episodes: Vec<u32> = Vec::new();
    let mut issue_parts: Vec<String> = Vec::new();

    if !truncated {
        for (&season, eps) in &season_eps {
            let Some(&min_ep) = eps.first() else {
                continue;
            };
            let Some(&max_ep) = eps.last() else {
                continue;
            };
            let prefix = if multi_season {
                format!("S{season:02} ")
            } else {
                String::new()
            };

            let mut large_lead_note: Option<String> = None;
            let mut gap_ranges: Vec<(u32, u32)> = Vec::new();
            let mut missing_count_in_season: usize = 0;

            if min_ep > 1 {
                missing_count_in_season += (min_ep - 1) as usize;
                if min_ep > 20 {
                    large_lead_note = Some(format!("从第{min_ep}集起"));
                } else {
                    gap_ranges.push((1, min_ep - 1));
                    for e in 1..min_ep {
                        if missing_episodes.len() < MAX_MISSING_LIST {
                            missing_episodes.push(e);
                        }
                    }
                }
            }

            let mut prev = min_ep;
            for &cur in eps.iter().skip(1) {
                if cur > prev + 1 {
                    gap_ranges.push((prev + 1, cur - 1));
                    missing_count_in_season += (cur - prev - 1) as usize;
                    for e in (prev + 1)..cur {
                        if missing_episodes.len() < MAX_MISSING_LIST {
                            missing_episodes.push(e);
                        }
                    }
                }
                prev = cur;
            }

            if !multi_season {
                if let Some(exp) = expected_episodes {
                    if max_ep < exp {
                        gap_ranges.push((max_ep + 1, exp));
                        missing_count_in_season += (exp - max_ep) as usize;
                        for e in (max_ep + 1)..=exp {
                            if missing_episodes.len() < MAX_MISSING_LIST {
                                missing_episodes.push(e);
                            }
                        }
                    }
                }
            }

            let gap_text = if !gap_ranges.is_empty() {
                let shown: Vec<String> = gap_ranges
                    .iter()
                    .take(3)
                    .map(|&(a, b)| format_missing_range_tuple(a, b))
                    .collect();
                let mut s = format!("缺第{}集", shown.join("、"));
                if gap_ranges.len() > 3 {
                    s.push_str(&format!("等共{missing_count_in_season}集"));
                }
                Some(s)
            } else {
                None
            };

            match (large_lead_note, gap_text) {
                (Some(lead), Some(gap)) => issue_parts.push(format!("{prefix}{lead}，{gap}")),
                (Some(lead), None) => issue_parts.push(format!("{prefix}{lead}")),
                (None, Some(gap)) => issue_parts.push(format!("{prefix}{gap}")),
                (None, None) => {}
            }
        }

        if multi_season {
            if let Some(exp) = expected_episodes {
                if total_covered < exp as usize {
                    issue_parts.push(format!("实有{total_covered}集，标称全{exp}集"));
                }
            }
        }

        // If the union across all quality versions is complete, ensure at least one single version line covers it
        if issue_parts.is_empty() && grouping.version_count > 1 {
            let has_complete_single_line = grouping
                .lines
                .iter()
                .filter(|l| !l.is_extra_line)
                .any(|line| {
                    let mut covered: HashSet<(u32, u32)> = HashSet::new();
                    for &idx in &line.indices {
                        let e = &grouping.enriched[idx];
                        if e.is_ova {
                            continue;
                        }
                        if let Some(ep) = e.episode {
                            if ep == 0 {
                                continue;
                            }
                            let s = e.season.unwrap_or(1);
                            let end = e.episode_end.unwrap_or(ep).min(ep + 10);
                            for k in ep..=end {
                                covered.insert((s, k));
                            }
                        }
                    }
                    covered.len() >= total_covered
                });
            if !has_complete_single_line {
                issue_parts.push("各画质版本均有缺集".to_string());
            }
        }
    }

    let is_incomplete = !issue_parts.is_empty();
    ShareCompletenessReport {
        content_status: if is_incomplete {
            "incomplete".to_string()
        } else {
            "complete".to_string()
        },
        episode_count: total_covered,
        video_file_count: raw_count,
        version_count: grouping.version_count,
        episode_range,
        missing_episodes,
        missing_summary: if is_incomplete {
            Some(issue_parts.join("；"))
        } else {
            None
        },
        truncated,
    }
}

/// Match an external subtitle file to the best video file in the same share.
pub fn match_subtitle_to_video<'a>(
    sub_name: &str,
    sub_pdir: &str,
    videos: &'a [VideoMatchCandidate],
) -> Option<&'a str> {
    let sub_stem = strip_extension(sub_name).to_ascii_lowercase();
    let sub_clean = strip_lang_suffix(&sub_stem);

    // 1. Exact stem match (prefer same folder)
    for prefer_same_dir in [true, false] {
        for v in videos {
            if prefer_same_dir && v.pdir != sub_pdir {
                continue;
            }
            let vstem = strip_extension(&v.name).to_ascii_lowercase();
            if sub_stem == vstem || sub_clean == vstem || sub_stem.starts_with(&format!("{vstem}."))
            {
                return Some(v.fid.as_str());
            }
        }
    }

    // 2. Match by parsed (season, episode)
    let parsed_sub = parse_video_filename(sub_name);
    if let Some(sub_ep) = parsed_sub.episode {
        for prefer_same_dir in [true, false] {
            for v in videos {
                if prefer_same_dir && v.pdir != sub_pdir {
                    continue;
                }
                if v.episode == Some(sub_ep)
                    && (parsed_sub.season.is_none()
                        || v.season.is_none()
                        || parsed_sub.season == v.season)
                {
                    return Some(v.fid.as_str());
                }
            }
        }
    }

    // 3. Single video share fallback
    if videos.len() == 1 {
        return Some(videos[0].fid.as_str());
    }

    None
}

fn strip_lang_suffix(stem: &str) -> String {
    let suffixes = [
        ".zh-hans", ".zh-hant", ".zh-cn", ".zh-tw", ".chs&eng", ".cht&eng", ".chs&jpn", ".sc&jp",
        ".tc&jp", ".chs", ".cht", ".chi", ".zho", ".zh", ".sc", ".tc", ".cn", ".en", ".eng",
        ".jp", ".jpn", ".ja", ".default", ".forced", ".ass",
    ];
    let mut cur = stem.to_string();
    for _ in 0..3 {
        let mut changed = false;
        for s in suffixes {
            if cur.ends_with(s) {
                cur.truncate(cur.len() - s.len());
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    cur
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_sxxexx_and_tags() {
        let p = parse_video_filename(
            "Severance.S02E05.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-GROUP.mkv",
        );
        assert_eq!(p.season, Some(2));
        assert_eq!(p.episode, Some(5));
        assert!(!p.is_ova);
        assert!(p.quality_tags.contains(&"4K".to_string()));
        assert!(p.quality_tags.contains(&"杜比视界".to_string()));
        assert!(p.quality_tags.contains(&"HDR".to_string()));
        assert!(p.quality_tags.contains(&"全景声".to_string()));
        assert!(p.quality_tags.contains(&"HEVC".to_string()));
    }

    #[test]
    fn parses_chinese_and_anime_episodes_including_four_digit() {
        let p1 = parse_video_filename("三体 第12集 4K 60fps.mp4");
        assert_eq!(p1.episode, Some(12));
        assert!(p1.quality_tags.contains(&"4K".to_string()));
        assert!(p1.quality_tags.contains(&"高帧率".to_string()));

        let p2 = parse_video_filename("[ANi] 葬送的芙莉莲 - 08 [1080P][Baha].mp4");
        assert_eq!(p2.episode, Some(8));

        let p3 = parse_video_filename("进击的巨人 OVA 无悔的选择.mkv");
        assert!(p3.is_ova);

        let p4 = parse_video_filename("[GM-Team][海贼王][One Piece][1122][1080p][HEVC].mkv");
        assert_eq!(p4.episode, Some(1122));

        let p5 = parse_video_filename("Dune.Part.Two.(2024).[1080].mkv");
        assert_eq!(p5.episode, None);
    }

    #[test]
    fn recognizes_all_subtitle_extensions_and_matches_videos() {
        for name in [
            "a.ass", "a.ssa", "a.srt", "a.vtt", "a.sup", "a.pgs", "a.idx", "a.ttml", "a.sbv",
            "a.lrc", "a.sub",
        ] {
            assert!(is_subtitle_file(name), "expected {name} to be recognized");
        }
        assert!(!is_subtitle_file("movie.nfo.xml"));

        let videos = vec![
            VideoMatchCandidate {
                fid: "v1".into(),
                name: "Dune.2021.2160p.Remux.mkv".into(),
                pdir: "dir1".into(),
                season: None,
                episode: None,
            },
            VideoMatchCandidate {
                fid: "v2".into(),
                name: "Show.S01E03.2160p.mkv".into(),
                pdir: "dir2".into(),
                season: Some(1),
                episode: Some(3),
            },
        ];
        assert_eq!(
            match_subtitle_to_video("Dune.2021.2160p.Remux.zh-hans.forced.ass", "dir1", &videos),
            Some("v1")
        );
        assert_eq!(
            match_subtitle_to_video("Show.S01E03.chs.ttml", "dir2", &videos),
            Some("v2")
        );
    }

    #[test]
    fn groups_seven_episodes_by_four_qualities_in_subfolders_and_flat() {
        // Subfolder layout: 7 eps × 4 qualities = 28 videos
        let mut folder_videos = Vec::new();
        for (folder, size) in [
            ("/怪奇物语/4K 杜比视界", 6_000_000_000),
            ("/怪奇物语/4K HDR", 4_500_000_000),
            ("/怪奇物语/4K SDR 高码", 3_500_000_000),
            ("/怪奇物语/1080P", 1_500_000_000),
        ] {
            for ep in 1..=7 {
                folder_videos.push(ShareVideoInput {
                    name: format!("{ep:02}.mkv"),
                    folder_path: folder.into(),
                    size,
                });
            }
        }
        let g = group_share_video_lines(&folder_videos, "夸克原画");
        assert_eq!(g.unique_episode_count, 7);
        assert_eq!(g.version_count, 4);
        assert_eq!(g.raw_video_count, 28);
        assert_eq!(g.lines.len(), 4);
        assert_eq!(g.lines[0].id, "default");
        assert_eq!(g.lines[0].name, "4K 杜比视界");
        assert!(g.lines.iter().all(|l| l.indices.len() == 7));
        assert_eq!(format_share_vod_remarks(&g), "7 集 · 4 版本");

        // Flat folder layout: 28 videos in root directory
        let mut flat_videos = Vec::new();
        for ep in 1..=7 {
            flat_videos.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.2160p.DV.HDR.H265.mkv"),
                folder_path: "/".into(),
                size: 5_000_000_000,
            });
            flat_videos.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.2160p.HDR.H265.mkv"),
                folder_path: "/".into(),
                size: 4_000_000_000,
            });
            flat_videos.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.2160p.60fps.H265.mkv"),
                folder_path: "/".into(),
                size: 3_500_000_000,
            });
            flat_videos.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.1080p.H264.mp4"),
                folder_path: "/".into(),
                size: 1_200_000_000,
            });
        }
        let fg = group_share_video_lines(&flat_videos, "夸克原画");
        assert_eq!(fg.unique_episode_count, 7);
        assert_eq!(fg.version_count, 4);
        assert_eq!(fg.lines.len(), 4);
        assert!(fg.lines.iter().all(|l| l.indices.len() == 7));

        // Flat folder with same coarse resolution (requires level 2/3/4 disambiguation)
        let mut same_res = Vec::new();
        for ep in 1..=7 {
            same_res.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.1080p.BluRay.HEVC-GRP1.mkv"),
                folder_path: "/".into(),
                size: 2_500_000_000,
            });
            same_res.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.1080p.WEB-DL.H264-GRP2.mp4"),
                folder_path: "/".into(),
                size: 1_500_000_000,
            });
            same_res.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.2160p.WEB-DL.HEVC-GRP1.mkv"),
                folder_path: "/".into(),
                size: 4_500_000_000,
            });
            same_res.push(ShareVideoInput {
                name: format!("Show.S01E{ep:02}.2160p.WEB-DL.HEVC-GRP2.mkv"),
                folder_path: "/".into(),
                size: 4_100_000_000,
            });
        }
        let sg = group_share_video_lines(&same_res, "夸克原画");
        assert_eq!(sg.unique_episode_count, 7);
        assert_eq!(sg.version_count, 4);
        assert!(sg.lines.iter().all(|l| l.indices.len() == 7));
    }

    #[test]
    fn preserves_multi_season_shares_and_splits_quality_across_seasons() {
        // Multi-season without duplicates must remain 1 line of 14 episodes
        let mut multi_season = Vec::new();
        for ep in 1..=7 {
            multi_season.push(ShareVideoInput {
                name: format!("第{ep:02}集.mkv"),
                folder_path: "/第一季".into(),
                size: 2_000_000_000,
            });
            multi_season.push(ShareVideoInput {
                name: format!("第{ep:02}集.mkv"),
                folder_path: "/第二季".into(),
                size: 2_000_000_000,
            });
        }
        let g = group_share_video_lines(&multi_season, "夸克原画");
        assert_eq!(g.lines.len(), 1);
        assert_eq!(g.unique_episode_count, 14);
        assert_eq!(g.version_count, 1);

        // Multi-season + multi-quality: season folders stripped from version key -> 2 lines of 14 eps
        let mut ms_mq = Vec::new();
        for s in ["第一季", "第二季"] {
            for (q, sz) in [("4K HDR", 4_000_000_000), ("1080P", 1_500_000_000)] {
                for ep in 1..=7 {
                    ms_mq.push(ShareVideoInput {
                        name: format!("{ep:02}.mkv"),
                        folder_path: format!("/{s}/{q}"),
                        size: sz,
                    });
                }
            }
        }
        let g2 = group_share_video_lines(&ms_mq, "夸克原画");
        assert_eq!(g2.unique_episode_count, 14);
        assert_eq!(g2.version_count, 2);
        assert_eq!(g2.lines.len(), 2);
        assert!(g2.lines.iter().all(|l| l.indices.len() == 14));
    }

    #[test]
    fn groups_multi_quality_movies_without_collapsing_trilogies_or_split_parts() {
        let movie_versions = vec![
            ShareVideoInput {
                name: "Dune.Part.Two.2024.2160p.REMUX.mkv".into(),
                folder_path: "/".into(),
                size: 65_000_000_000,
            },
            ShareVideoInput {
                name: "Dune.Part.Two.2024.2160p.DV.HDR.mkv".into(),
                folder_path: "/".into(),
                size: 25_000_000_000,
            },
            ShareVideoInput {
                name: "Dune.Part.Two.2024.1080p.WEB-DL.mkv".into(),
                folder_path: "/".into(),
                size: 8_000_000_000,
            },
        ];
        let mg = group_share_video_lines(&movie_versions, "夸克原画");
        assert_eq!(mg.unique_episode_count, 1);
        assert_eq!(mg.version_count, 3);
        assert_eq!(mg.lines.len(), 3);
        assert_eq!(format_share_vod_remarks(&mg), "3 个版本");

        // Split parts CD1/CD2 must NOT collapse
        let split_parts = vec![
            ShareVideoInput {
                name: "Movie.2020.CD1.1080p.mkv".into(),
                folder_path: "/".into(),
                size: 4_000_000_000,
            },
            ShareVideoInput {
                name: "Movie.2020.CD2.1080p.mkv".into(),
                folder_path: "/".into(),
                size: 4_000_000_000,
            },
        ];
        let sp = group_share_video_lines(&split_parts, "夸克原画");
        assert_eq!(sp.lines.len(), 1);
        assert_eq!(sp.unique_episode_count, 2);

        // Distinct release years of remakes must NOT collapse
        let remakes = vec![
            ShareVideoInput {
                name: "Dune.1984.2160p.mkv".into(),
                folder_path: "/".into(),
                size: 20_000_000_000,
            },
            ShareVideoInput {
                name: "Dune.2021.2160p.mkv".into(),
                folder_path: "/".into(),
                size: 25_000_000_000,
            },
        ];
        let rm = group_share_video_lines(&remakes, "夸克原画");
        assert_eq!(rm.lines.len(), 1);
        assert_eq!(rm.unique_episode_count, 2);

        // Movie + sequel ("沙丘" + "沙丘2") must NOT collapse or trigger missing ep 1
        let duo = vec![
            ShareVideoInput {
                name: "沙丘.2021.4K.mkv".into(),
                folder_path: "/".into(),
                size: 20_000_000_000,
            },
            ShareVideoInput {
                name: "沙丘2.2024.4K.mkv".into(),
                folder_path: "/".into(),
                size: 25_000_000_000,
            },
        ];
        let duo_rep = analyze_share_completeness(&duo, None, false);
        assert_eq!(duo_rep.content_status, "complete");
        assert_eq!(duo_rep.episode_count, 2);
    }

    #[test]
    fn detects_leading_middle_trailing_and_cross_version_gaps_accurately() {
        // Empty
        let empty = analyze_share_completeness(&[], None, false);
        assert_eq!(empty.content_status, "empty");

        // Not starting from ep 1 (2..7)
        let no_ep1: Vec<ShareVideoInput> = (2..=7)
            .map(|ep| ShareVideoInput {
                name: format!("三体E{ep:02}.4K.mp4"),
                folder_path: "/".into(),
                size: 2_000_000_000,
            })
            .collect();
        let r1 = analyze_share_completeness(&no_ep1, None, false);
        assert_eq!(r1.content_status, "incomplete");
        assert_eq!(r1.missing_episodes, vec![1]);
        assert_eq!(r1.missing_summary.as_deref(), Some("缺第1集"));
        assert_eq!(r1.episode_range.as_deref(), Some("2-7集"));

        // Middle gaps (1, 2, 4, 5, 7)
        let gaps: Vec<ShareVideoInput> = [1, 2, 4, 5, 7]
            .into_iter()
            .map(|ep| ShareVideoInput {
                name: format!("Show.S01E{ep:02}.mkv"),
                folder_path: "/".into(),
                size: 1_500_000_000,
            })
            .collect();
        let r2 = analyze_share_completeness(&gaps, None, false);
        assert_eq!(r2.content_status, "incomplete");
        assert_eq!(r2.missing_episodes, vec![3, 6]);
        assert_eq!(r2.missing_summary.as_deref(), Some("缺第3、6集"));

        // Long-running anime starting at ep 1100
        let long_run: Vec<ShareVideoInput> = (1100..=1105)
            .map(|ep| ShareVideoInput {
                name: format!("[ANi] One Piece - {ep} [1080P].mp4"),
                folder_path: "/".into(),
                size: 800_000_000,
            })
            .collect();
        let r3 = analyze_share_completeness(&long_run, None, false);
        assert_eq!(r3.content_status, "incomplete");
        assert_eq!(r3.missing_summary.as_deref(), Some("从第1100集起"));

        // Merged double episode S01E01-E02 + S01E03 + ep 0 prologue -> complete!
        let merged = vec![
            ShareVideoInput {
                name: "Show.S01E00.Prologue.mkv".into(),
                folder_path: "/".into(),
                size: 500_000_000,
            },
            ShareVideoInput {
                name: "Show.S01E01-E02.2160p.mkv".into(),
                folder_path: "/".into(),
                size: 5_000_000_000,
            },
            ShareVideoInput {
                name: "Show.S01E03.2160p.mkv".into(),
                folder_path: "/".into(),
                size: 2_500_000_000,
            },
            ShareVideoInput {
                name: "加群防失联.mp4".into(),
                folder_path: "/".into(),
                size: 400_000,
            },
        ];
        let r4 = analyze_share_completeness(&merged, None, false);
        assert_eq!(r4.content_status, "complete");
        assert_eq!(r4.episode_count, 3);

        // Explicit `全12集` trailing gap vs ongoing `更新至7集/全24集`
        assert_eq!(extract_expected_episodes_from_note("【完结】三体 全12集 4K"), Some(12));
        assert_eq!(extract_expected_episodes_from_note("三体 更新至7集/全24集"), None);
        let first_seven: Vec<ShareVideoInput> = (1..=7)
            .map(|ep| ShareVideoInput {
                name: format!("三体{ep:02}.4K.mp4"),
                folder_path: "/".into(),
                size: 2_000_000_000,
            })
            .collect();
        let r5 = analyze_share_completeness(&first_seven, Some(12), false);
        assert_eq!(r5.content_status, "incomplete");
        assert_eq!(r5.missing_summary.as_deref(), Some("缺第8-12集"));
        let r6 = analyze_share_completeness(&first_seven, None, false);
        assert_eq!(r6.content_status, "complete");
        assert_eq!(r6.episode_count, 7);

        // Cross-version fragmentation: 4K misses ep 3, 1080P misses ep 2 (neither single line complete)
        let fragmented = vec![
            ShareVideoInput { name: "Show.S01E01.2160p.mkv".into(), folder_path: "/4K".into(), size: 4_000_000_000 },
            ShareVideoInput { name: "Show.S01E02.2160p.mkv".into(), folder_path: "/4K".into(), size: 4_000_000_000 },
            ShareVideoInput { name: "Show.S01E04.2160p.mkv".into(), folder_path: "/4K".into(), size: 4_000_000_000 },
            ShareVideoInput { name: "Show.S01E01.1080p.mkv".into(), folder_path: "/1080P".into(), size: 1_500_000_000 },
            ShareVideoInput { name: "Show.S01E03.1080p.mkv".into(), folder_path: "/1080P".into(), size: 1_500_000_000 },
            ShareVideoInput { name: "Show.S01E04.1080p.mkv".into(), folder_path: "/1080P".into(), size: 1_500_000_000 },
        ];
        let r7 = analyze_share_completeness(&fragmented, None, false);
        assert_eq!(r7.content_status, "incomplete");
        assert_eq!(r7.missing_summary.as_deref(), Some("各画质版本均有缺集"));

        // Prefer complete line as default when one version is complete and another is partial
        let mixed = vec![
            ShareVideoInput { name: "Show.S01E01.2160p.mkv".into(), folder_path: "/4K".into(), size: 4_000_000_000 },
            ShareVideoInput { name: "Show.S01E02.2160p.mkv".into(), folder_path: "/4K".into(), size: 4_000_000_000 },
            ShareVideoInput { name: "Show.S01E01.1080p.mkv".into(), folder_path: "/1080P".into(), size: 1_500_000_000 },
            ShareVideoInput { name: "Show.S01E02.1080p.mkv".into(), folder_path: "/1080P".into(), size: 1_500_000_000 },
            ShareVideoInput { name: "Show.S01E03.1080p.mkv".into(), folder_path: "/1080P".into(), size: 1_500_000_000 },
        ];
        let mg = group_share_video_lines(&mixed, "夸克原画");
        assert_eq!(mg.lines[0].name, "1080P");
        assert_eq!(mg.lines[0].indices.len(), 3);
        let r8 = analyze_share_completeness(&mixed, None, false);
        assert_eq!(r8.content_status, "complete");
        assert_eq!(r8.episode_count, 3);
    }

    #[test]
    fn quark_session_into_unified_groups_28_files_into_4_lines_of_7() {
        let mut files = Vec::new();
        for (q_idx, q) in ["4K 杜比视界", "4K HDR", "4K 高码", "1080P"].iter().enumerate() {
            for ep in 1..=7u32 {
                let name = format!("Severance.S02E{ep:02}.mkv");
                let parsed = parse_video_filename(&name);
                files.push(crate::models::QuarkShareFile {
                    fid: format!("fid_{q_idx}_{ep}"),
                    name,
                    display_title: parsed.display_title,
                    size: (4 - q_idx as u64) * 1_500_000_000,
                    share_fid_token: None,
                    pdir_fid: format!("dir_{q_idx}"),
                    folder_path: format!("/{q}"),
                    season: parsed.season,
                    episode: parsed.episode,
                    is_ova: false,
                    quality_tags: parsed.quality_tags,
                });
            }
        }
        let info = crate::models::QuarkSessionInfo {
            id: "qk_test".into(),
            title: "人生切割术".into(),
            share_url: "https://pan.quark.cn/s/demo".into(),
            passcode: String::new(),
            share_id: "demo".into(),
            files,
            subtitles: Vec::new(),
        };
        let unified = info.into_unified();
        assert_eq!(unified.lines.len(), 4);
        assert_eq!(unified.active_line_id, "default");
        assert_eq!(unified.lines[0].episodes.len(), 7);
        assert_eq!(unified.vod_remarks, "7 集 · 4 版本");
        assert_eq!(unified.media_type.as_deref(), Some("tv"));
    }

    #[test]
    fn guards_against_year_and_summary_phrase_false_episodes() {
        assert_eq!(parse_video_filename("三体 全30集.mkv").episode, None);
        assert_eq!(parse_video_filename("更新至07集.mkv").episode, None);
        assert_eq!(parse_video_filename("三体07集.mkv").episode, Some(7));
        assert!(!parse_video_filename("Ed.Wood.1994.1080p.mkv").is_ova);
        let years = vec![
            ShareVideoInput {
                name: "Blade Runner 2049.mkv".into(),
                folder_path: "/".into(),
                size: 10_000_000_000,
            },
            ShareVideoInput {
                name: "Blade Runner 2022.mkv".into(),
                folder_path: "/".into(),
                size: 8_000_000_000,
            },
        ];
        let en = enrich_share_videos(&years);
        assert_eq!(en[0].episode, None);
        assert_eq!(en[1].episode, None);
    }
}
