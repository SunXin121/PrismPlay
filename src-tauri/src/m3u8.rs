use crate::media_util::resolve_relative_url;
use regex::Regex;
use std::sync::OnceLock;

/// Canonical heuristic detecting whether a URL targets an HLS M3U8 playlist.
pub fn looks_like_m3u8_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    path.ends_with(".m3u8")
        || path.ends_with(".m3u")
        || lower.contains(".m3u8?")
        || lower.contains("m3u8?")
        || lower.contains("format=m3u8")
        || lower.contains("type=m3u8")
}

/// Extract an attribute value (`key="value"` or `key=value`) from an `#EXTINF` / `#EXT-X-*` tag line
/// in single-pass O(N) time without compiling or running regular expressions.
///
/// Case-insensitive on `attr_name` and respects boundary characters so `id` does not match `tvg-id`.
pub fn extract_m3u_attr(line: &str, attr_name: &str) -> Option<String> {
    if attr_name.is_empty() {
        return None;
    }
    let line_bytes = line.as_bytes();
    let needle = attr_name.as_bytes();
    if line_bytes.len() <= needle.len() {
        return None;
    }

    let mut pos = 0;
    let mut in_quotes = false;
    while pos < line_bytes.len() {
        let b = line_bytes[pos];
        if b == b'"' {
            in_quotes = !in_quotes;
            pos += 1;
            continue;
        }
        if !in_quotes && pos + needle.len() < line_bytes.len() {
            let boundary_ok = pos == 0 || {
                let prev = line_bytes[pos - 1];
                !prev.is_ascii_alphanumeric() && prev != b'-' && prev != b'_'
            };
            if boundary_ok && line_bytes[pos..pos + needle.len()].eq_ignore_ascii_case(needle) {
                let mut cursor = pos + needle.len();
                while cursor < line_bytes.len() && line_bytes[cursor] == b' ' {
                    cursor += 1;
                }
                if cursor < line_bytes.len() && line_bytes[cursor] == b'=' {
                    cursor += 1;
                    while cursor < line_bytes.len() && line_bytes[cursor] == b' ' {
                        cursor += 1;
                    }
                    if cursor >= line_bytes.len() {
                        return None;
                    }
                    if line_bytes[cursor] == b'"' {
                        let val_start = cursor + 1;
                        let mut val_end = val_start;
                        while val_end < line_bytes.len() && line_bytes[val_end] != b'"' {
                            val_end += 1;
                        }
                        let val = line[val_start..val_end].trim();
                        return if val.is_empty() {
                            None
                        } else {
                            Some(val.to_string())
                        };
                    } else {
                        let val_start = cursor;
                        let mut val_end = val_start;
                        while val_end < line_bytes.len()
                            && !matches!(line_bytes[val_end], b',' | b' ' | b'\t' | b'\r' | b'\n')
                        {
                            val_end += 1;
                        }
                        let val = line[val_start..val_end].trim();
                        return if val.is_empty() {
                            None
                        } else {
                            Some(val.to_string())
                        };
                    }
                }
            }
        }
        pos += 1;
    }
    None
}

/// Parse an `#EXT-X-KEY` / `#EXT-X-MAP` hexadecimal IV attribute (`IV=0x...`) into 16 bytes.
pub fn parse_m3u8_iv_hex(tag_line: &str) -> Option<[u8; 16]> {
    let raw = extract_m3u_attr(tag_line, "IV")?;
    let hex_str = raw
        .strip_prefix("0x")
        .or_else(|| raw.strip_prefix("0X"))?;
    let padded = format!("{hex_str:0>32}");
    let bytes = hex::decode(&padded[padded.len() - 32..]).ok()?;
    let mut out = [0u8; 16];
    out.copy_from_slice(&bytes);
    Some(out)
}

#[derive(Debug, Clone)]
pub struct M3u8Variant {
    pub url: String,
    pub bandwidth: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// Parse all `#EXT-X-STREAM-INF` variants from a Master M3U8 playlist, sorted descending by
/// pixel count (`width * height`) and then `BANDWIDTH`.
pub fn parse_master_m3u8_variants(content: &str, base_url: Option<&str>) -> Vec<M3u8Variant> {
    static RE_BW: OnceLock<Regex> = OnceLock::new();
    static RE_RES: OnceLock<Regex> = OnceLock::new();
    let re_bw = RE_BW.get_or_init(|| Regex::new(r"(?i)(?:^|,)BANDWIDTH=(\d+)").unwrap());
    let re_res = RE_RES.get_or_init(|| Regex::new(r"(?i)RESOLUTION=(\d+)x(\d+)").unwrap());

    let mut variants = Vec::new();
    let mut pending_inf: Option<(Option<u64>, Option<u32>, Option<u32>)> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bw = re_bw
                .captures(rest)
                .and_then(|c| c.get(1))
                .and_then(|m| m.as_str().parse::<u64>().ok());
            let (w, h) = re_res
                .captures(rest)
                .map(|c| {
                    let w = c.get(1).and_then(|m| m.as_str().parse::<u32>().ok());
                    let h = c.get(2).and_then(|m| m.as_str().parse::<u32>().ok());
                    (w, h)
                })
                .unwrap_or((None, None));
            pending_inf = Some((bw, w, h));
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Some((bandwidth, width, height)) = pending_inf.take() {
            let resolved = resolve_relative_url(base_url, line);
            variants.push(M3u8Variant {
                url: resolved,
                bandwidth,
                width,
                height,
            });
        }
    }

    variants.sort_by_key(|v| {
        let pixels = v.width.unwrap_or(0) as u64 * v.height.unwrap_or(0) as u64;
        std::cmp::Reverse((pixels, v.bandwidth.unwrap_or(0)))
    });
    variants
}

/// Pick the highest-quality variant URL from a Master M3U8 playlist (`None` if not a master playlist).
pub fn pick_best_master_m3u8_variant(content: &str, base_url: &str) -> Option<String> {
    parse_master_m3u8_variants(content, Some(base_url))
        .into_iter()
        .next()
        .map(|v| v.url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_m3u_attributes_accurately_without_substring_collision() {
        let line = r#"#EXTINF:-1 tvg-id="cctv1" id="raw-id" tvg-logo="https://a.test/1,2.png" group-title="央视",CCTV-1 综合"#;
        assert_eq!(extract_m3u_attr(line, "tvg-id").as_deref(), Some("cctv1"));
        assert_eq!(extract_m3u_attr(line, "id").as_deref(), Some("raw-id"));
        assert_eq!(
            extract_m3u_attr(line, "tvg-logo").as_deref(),
            Some("https://a.test/1,2.png")
        );
        assert_eq!(extract_m3u_attr(line, "group-title").as_deref(), Some("央视"));
        assert_eq!(extract_m3u_attr(line, "missing"), None);

        let key_line =
            r#"#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x0000000000000000000000000000000A"#;
        assert_eq!(extract_m3u_attr(key_line, "METHOD").as_deref(), Some("AES-128"));
        assert_eq!(extract_m3u_attr(key_line, "URI").as_deref(), Some("key.bin"));
        assert_eq!(parse_m3u8_iv_hex(key_line).unwrap()[15], 10);
    }

    #[test]
    fn parses_master_variants_sorted_by_resolution_then_bandwidth() {
        let m3u8 = "#EXTM3U\n\
            #EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=900000,BANDWIDTH=1500000,RESOLUTION=1280x720\n720p.m3u8\n\
            #EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3000000,BANDWIDTH=4500000,RESOLUTION=1920x1080\nsub/1080p.m3u8\n";
        let variants = parse_master_m3u8_variants(m3u8, Some("https://cdn.test/live/master.m3u8"));
        assert_eq!(variants.len(), 2);
        assert_eq!(variants[0].bandwidth, Some(4_500_000));
        assert_eq!(variants[0].height, Some(1080));
        let best = pick_best_master_m3u8_variant(m3u8, "https://cdn.test/live/master.m3u8");
        assert_eq!(best.as_deref(), Some("https://cdn.test/live/sub/1080p.m3u8"));
    }
}
