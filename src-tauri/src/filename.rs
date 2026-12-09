use regex::Regex;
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
        (&["1080P", "FHD"], "1080P"),
        (
            &["DOVI", "DOLBY VISION", "杜比视界", ".DV.", "[DV]", " DV "],
            "杜比视界",
        ),
        (&["HDR10+", "HDR10PLUS"], "HDR10+"),
        (&["HDR10", "HDR"], "HDR"),
        (&["60FPS", "60帧", "高帧率", "120FPS"], "高帧率"),
        (&["ATMOS", "全景声"], "全景声"),
        (&["TRUEHD", "DTS-HD", "DTSHD"], "无损音轨"),
        (&["HEVC", "H265", "H.265", "X265"], "HEVC"),
        (&["AV1"], "AV1"),
        (&["10BIT", "10-BIT"], "10bit"),
    ];
    for (needles, label) in checks {
        if needles.iter().any(|n| upper.contains(n)) {
            if *label == "HDR" && tags.iter().any(|t| t == "HDR10+") {
                continue;
            }
            tags.push((*label).to_string());
        }
    }
    tags
}

fn is_plausible_bracket_episode(n: u32) -> bool {
    if n == 0 || n >= 5000 {
        return false;
    }
    // Exclude common codec numbers, video heights, and 4-digit release years (1900..=2099)
    !matches!(n, 264 | 265 | 480 | 576 | 720 | 1080 | 1440 | 2160 | 4320)
        && !(1900..=2099).contains(&n)
}

pub fn parse_video_filename(name: &str) -> ParsedFileName {
    static RE_SXXEXX: OnceLock<Regex> = OnceLock::new();
    static RE_CN_EP: OnceLock<Regex> = OnceLock::new();
    static RE_EP_PREFIX: OnceLock<Regex> = OnceLock::new();
    static RE_BRACKET_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_DASH_NUM: OnceLock<Regex> = OnceLock::new();
    static RE_SEASON: OnceLock<Regex> = OnceLock::new();
    static RE_OVA: OnceLock<Regex> = OnceLock::new();

    let stem = strip_extension(name);

    let re_sxxexx = RE_SXXEXX.get_or_init(|| {
        Regex::new(r"(?i)S(\d{1,2})\s*[.\-_ ]?\s*E(?:P)?(\d{1,4})").unwrap()
    });
    let re_cn_ep = RE_CN_EP.get_or_init(|| Regex::new(r"第\s*(\d{1,4})\s*[集话話期回]").unwrap());
    let re_ep_prefix = RE_EP_PREFIX.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s.\-_\[（(])(?:EP?|#)(\d{1,4})(?:$|[\s.\-_\]）)vV])").unwrap()
    });
    let re_bracket_num = RE_BRACKET_NUM.get_or_init(|| {
        Regex::new(r"[\[\(【（]\s*(\d{1,4})(?:v\d)?\s*[\]\)】）]").unwrap()
    });
    let re_dash_num = RE_DASH_NUM.get_or_init(|| {
        Regex::new(r"\s-\s(\d{1,4})(?:v\d)?(?:\s|\[|\(|$)").unwrap()
    });
    let re_season = RE_SEASON.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s.\-_\[])S(\d{1,2})(?:$|[\s.\-_\]])|第\s*(\d{1,2})\s*季").unwrap()
    });
    let re_ova = RE_OVA.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s.\-_\[【(])(OVA|OAD|SP\d*|NCOP|NCED|PV|CM|预告|花絮|彩蛋|特典|番外|先导)(?:$|[\s.\-_\]】)])")
            .unwrap()
    });

    let mut season: Option<u32> = None;
    let mut episode: Option<u32> = None;

    if let Some(cap) = re_sxxexx.captures(&stem) {
        season = cap.get(1).and_then(|m| m.as_str().parse().ok());
        episode = cap.get(2).and_then(|m| m.as_str().parse().ok());
    } else if let Some(cap) = re_cn_ep.captures(&stem) {
        episode = cap.get(1).and_then(|m| m.as_str().parse().ok());
    } else if let Some(cap) = re_ep_prefix.captures(&stem) {
        episode = cap.get(1).and_then(|m| m.as_str().parse().ok());
    } else if let Some(cap) = re_dash_num.captures(&stem) {
        episode = cap.get(1).and_then(|m| m.as_str().parse().ok());
    } else {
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
        if let Some(cap) = re_season.captures(&stem) {
            season = cap
                .get(1)
                .or_else(|| cap.get(2))
                .and_then(|m| m.as_str().parse().ok());
        }
    }

    let is_ova = re_ova.is_match(&stem);
    let quality_tags = extract_quality_tags(&stem);

    ParsedFileName {
        season,
        episode,
        is_ova,
        display_title: stem,
        quality_tags,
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
}
