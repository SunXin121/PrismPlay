use crate::error::{AppError, AppResult};
use crate::models::PreparedSubtitleInfo;
use encoding_rs::{BIG5, GB18030, UTF_16BE, UTF_16LE, UTF_8};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::OnceLock;

/// Detect text encoding for CJK/Western subtitle & XML files (UTF-8, UTF-16LE/BE, GB18030/GBK, Big5).
pub fn decode_bytes_auto(raw: &[u8]) -> (String, &'static str) {
    if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let (cow, _, _) = UTF_8.decode(&raw[3..]);
        return (cow.into_owned(), "utf-8-bom");
    }
    if raw.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = UTF_16LE.decode(&raw[2..]);
        return (cow.into_owned(), "utf-16le");
    }
    if raw.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = UTF_16BE.decode(&raw[2..]);
        return (cow.into_owned(), "utf-16be");
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        return (s.to_string(), "utf-8");
    }

    // Compare GB18030 (superset of GBK/GB2312) vs Big5 by replacement errors & common CJK density
    let (gb_text, _, gb_had_err) = GB18030.decode(raw);
    let (b5_text, _, b5_had_err) = BIG5.decode(raw);

    let gb_score = score_cjk_readability(&gb_text, gb_had_err);
    let b5_score = score_cjk_readability(&b5_text, b5_had_err);

    if b5_score > gb_score + 6 {
        (b5_text.into_owned(), "big5")
    } else {
        (gb_text.into_owned(), "gb18030")
    }
}

fn score_cjk_readability(text: &str, had_errors: bool) -> i64 {
    let mut score: i64 = if had_errors { -40 } else { 0 };
    let sample: String = text.chars().take(4000).collect();
    for ch in sample.chars() {
        if ch == '\u{FFFD}' {
            score -= 12;
        } else if ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
            score += 2;
            // Very frequent Simplified/Traditional punctuation/chars bonus
            if "的一是不了人在我有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从".contains(ch)
                || "這為來個們說國時會對裡過發當學種將還見沒從".contains(ch)
            {
                score += 3;
            }
        } else if ('\u{3000}'..='\u{303F}').contains(&ch) || ('\u{FF00}'..='\u{FFEF}').contains(&ch) {
            score += 2;
        } else if ch.is_control() && !matches!(ch, '\n' | '\r' | '\t') {
            score -= 8;
        }
    }
    score
}

/// Priority score for subtitle track/file sorting (higher = preferred).
/// Prefers ASS/SSA > SRT > VTT > SUP(PGS) and Chinese tracks (`chs`/`sc`/`zh`/`简`/`双语`).
pub fn subtitle_priority_score(name: &str) -> i32 {
    let lower = name.to_ascii_lowercase();
    let ext_score = if lower.ends_with(".ass") || lower.ends_with(".ssa") {
        400
    } else if lower.ends_with(".srt") {
        300
    } else if lower.ends_with(".vtt") {
        220
    } else if lower.ends_with(".sup") || lower.ends_with(".pgs") {
        160
    } else if lower.ends_with(".ttml") || lower.ends_with(".lrc") || lower.ends_with(".sbv") {
        120
    } else {
        50
    };

    let lang_score = if lower.contains("双语") || lower.contains("chs&") || lower.contains("sc&") {
        90
    } else if lower.contains("chs")
        || lower.contains(".sc.")
        || lower.contains("zh-cn")
        || lower.contains("zh-hans")
        || lower.contains("简")
        || lower.contains("gb")
    {
        80
    } else if lower.contains("cht")
        || lower.contains(".tc.")
        || lower.contains("zh-tw")
        || lower.contains("zh-hant")
        || lower.contains("繁")
        || lower.contains("big5")
    {
        65
    } else if lower.contains("zh") || lower.contains("chi") || lower.contains("中") {
        55
    } else {
        0
    };

    ext_score + lang_score
}

/// Prepare a local subtitle file for mpv:
/// - Binary PGS `.sup` / `.pgs` / `.idx` passed straight through for native mpv rendering.
/// - Native ASS/SSA/SRT/VTT decoded with automatic GBK/Big5/UTF-16/UTF-8 detection and cached as UTF-8 if re-encoded.
/// - TTML/DFXP/SBV/LRC/SUB converted cleanly into WebVTT/SRT UTF-8 files so mpv renders them flawlessly.
pub fn prepare_local_subtitle(input_path: &Path, cache_dir: &Path) -> AppResult<PreparedSubtitleInfo> {
    if !input_path.exists() {
        return Err(AppError::msg(format!(
            "字幕文件不存在: {}",
            input_path.display()
        )));
    }
    let file_name = input_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "subtitle".into());
    let ext = input_path
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    // Native binary image subtitles (Blu-ray PGS / VobSub) — pass through directly to mpv
    if matches!(ext.as_str(), "sup" | "pgs" | "idx" | "mks") {
        return Ok(PreparedSubtitleInfo {
            original_path: input_path.to_string_lossy().to_string(),
            prepared_path: input_path.to_string_lossy().to_string(),
            title: file_name,
            format: ext,
            encoding: "binary".into(),
            converted: false,
        });
    }

    let raw = std::fs::read(input_path)
        .map_err(|e| AppError::msg(format!("读取字幕文件失败: {e}")))?;
    let (decoded, encoding) = decode_bytes_auto(&raw);
    let normalized = decoded.replace("\r\n", "\n").replace('\r', "\n");

    let needs_reencode = encoding != "utf-8" && encoding != "utf-8-bom";
    let (out_ext, out_text, converted) = match ext.as_str() {
        "ass" | "ssa" | "srt" | "vtt" => {
            if !needs_reencode {
                return Ok(PreparedSubtitleInfo {
                    original_path: input_path.to_string_lossy().to_string(),
                    prepared_path: input_path.to_string_lossy().to_string(),
                    title: file_name,
                    format: ext,
                    encoding: encoding.to_string(),
                    converted: false,
                });
            }
            (ext.clone(), normalized, true)
        }
        "ttml" | "dfxp" | "xml" => ("vtt".to_string(), convert_ttml_to_vtt(&normalized), true),
        "sbv" => ("vtt".to_string(), convert_sbv_to_vtt(&normalized), true),
        "lrc" => ("vtt".to_string(), convert_lrc_to_vtt(&normalized), true),
        "sub" => ("vtt".to_string(), convert_sub_to_vtt(&normalized), true),
        _ => {
            return Err(AppError::msg(format!(
                "不支持的字幕格式 .{ext}（支持 ass/ssa/srt/vtt/sup/pgs/ttml/sbv/lrc/sub）"
            )));
        }
    };

    std::fs::create_dir_all(cache_dir)?;
    let mut hasher = Sha256::new();
    hasher.update(input_path.to_string_lossy().as_bytes());
    hasher.update(&raw.len().to_le_bytes());
    let digest = hex::encode(&hasher.finalize()[..8]);
    let out_path = cache_dir.join(format!("sub_{digest}.{out_ext}"));
    std::fs::write(&out_path, out_text.as_bytes())
        .map_err(|e| AppError::msg(format!("写入转码字幕失败: {e}")))?;

    Ok(PreparedSubtitleInfo {
        original_path: input_path.to_string_lossy().to_string(),
        prepared_path: out_path.to_string_lossy().to_string(),
        title: file_name,
        format: out_ext,
        encoding: encoding.to_string(),
        converted,
    })
}

/// Convert subtitle text between `srt`, `vtt`, and `ass` formats.
pub fn convert_subtitle_text(text: &str, from_format: &str, to_format: &str) -> AppResult<String> {
    let from = from_format.trim().trim_start_matches('.').to_ascii_lowercase();
    let to = to_format.trim().trim_start_matches('.').to_ascii_lowercase();
    let clean = text
        .trim_start_matches('\u{FEFF}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");

    if from == to {
        return Ok(clean);
    }

    let vtt = match from.as_str() {
        "vtt" => normalize_vtt(&clean),
        "srt" => convert_srt_to_vtt(&clean),
        "ass" | "ssa" => convert_ass_to_vtt(&clean),
        "ttml" | "dfxp" | "xml" => convert_ttml_to_vtt(&clean),
        "sbv" => convert_sbv_to_vtt(&clean),
        "lrc" => convert_lrc_to_vtt(&clean),
        "sub" => convert_sub_to_vtt(&clean),
        other => return Err(AppError::msg(format!("不支持的源字幕格式: {other}"))),
    };

    match to.as_str() {
        "vtt" => Ok(vtt),
        "srt" => Ok(convert_vtt_to_srt(&vtt)),
        "ass" => Ok(convert_vtt_to_ass(&vtt)),
        other => Err(AppError::msg(format!("不支持的目标字幕格式: {other}"))),
    }
}

fn normalize_vtt(text: &str) -> String {
    static RE_HDR: OnceLock<Regex> = OnceLock::new();
    let re = RE_HDR.get_or_init(|| Regex::new(r"(?i)^WEBVTT[^\n]*(\n|$)").unwrap());
    let body = re.replace(text, "").trim().to_string();
    format!("WEBVTT\n\n{body}\n")
}

pub fn convert_srt_to_vtt(text: &str) -> String {
    static RE_TS: OnceLock<Regex> = OnceLock::new();
    let re = RE_TS.get_or_init(|| Regex::new(r"(\d{1,2}:\d{2}:\d{2}),(\d{1,3})").unwrap());
    let replaced = re.replace_all(text, |caps: &regex::Captures| {
        let ms = format!("{:0<3}", &caps[2]);
        format!("{}.{}", &caps[1], &ms[..3])
    });
    format!("WEBVTT\n\n{}\n", replaced.trim())
}

pub fn convert_vtt_to_srt(text: &str) -> String {
    static RE_TS: OnceLock<Regex> = OnceLock::new();
    let re = RE_TS.get_or_init(|| {
        Regex::new(r"((?:\d{1,2}:)?\d{2}:\d{2})\.(\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2})\.(\d{1,3})").unwrap()
    });
    let mut out = String::new();
    let mut idx = 1usize;
    let body = normalize_vtt(text);
    for block in body.split("\n\n") {
        let lines: Vec<&str> = block.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if lines.is_empty() || lines[0].starts_with("WEBVTT") || lines[0].starts_with("NOTE") {
            continue;
        }
        let ts_pos = lines.iter().position(|l| re.is_match(l));
        let Some(pos) = ts_pos else { continue };
        let Some(caps) = re.captures(lines[pos]) else { continue };
        let start = pad_hms(&caps[1]);
        let start_ms = format!("{:0<3}", &caps[2]);
        let end = pad_hms(&caps[3]);
        let end_ms = format!("{:0<3}", &caps[4]);
        let content = lines[pos + 1..].join("\n");
        if content.is_empty() {
            continue;
        }
        out.push_str(&format!(
            "{idx}\n{start},{s_ms} --> {end},{e_ms}\n{content}\n\n",
            s_ms = &start_ms[..3],
            e_ms = &end_ms[..3]
        ));
        idx += 1;
    }
    out
}

pub fn convert_vtt_to_ass(text: &str) -> String {
    static RE_TS: OnceLock<Regex> = OnceLock::new();
    let re = RE_TS.get_or_init(|| {
        Regex::new(r"((?:\d{1,2}:)?\d{2}:\d{2})\.(\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2})\.(\d{1,3})").unwrap()
    });
    let mut out = String::from(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\n\n\
         [V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n\
         Style: Default,Noto Sans CJK SC,58,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2.2,1.0,2,40,40,42,1\n\n\
         [Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
    );
    let body = normalize_vtt(text);
    for block in body.split("\n\n") {
        let lines: Vec<&str> = block.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let Some(pos) = lines.iter().position(|l| re.is_match(l)) else { continue };
        let Some(caps) = re.captures(lines[pos]) else { continue };
        let start = vtt_ts_to_ass(&caps[1], &caps[2]);
        let end = vtt_ts_to_ass(&caps[3], &caps[4]);
        let txt = lines[pos + 1..].join("\\N");
        if txt.is_empty() {
            continue;
        }
        out.push_str(&format!("Dialogue: 0,{start},{end},Default,,0,0,0,,{txt}\n"));
    }
    out
}

fn pad_hms(ts: &str) -> String {
    let parts: Vec<&str> = ts.split(':').collect();
    if parts.len() == 2 {
        format!("00:{:0>2}:{:0>2}", parts[0], parts[1])
    } else if parts.len() == 3 {
        format!("{:0>2}:{:0>2}:{:0>2}", parts[0], parts[1], parts[2])
    } else {
        ts.to_string()
    }
}

fn vtt_ts_to_ass(hms: &str, ms: &str) -> String {
    let full = pad_hms(hms);
    let parts: Vec<&str> = full.split(':').collect();
    let h: u32 = parts.first().and_then(|s| s.parse().ok()).unwrap_or(0);
    let m = parts.get(1).copied().unwrap_or("00");
    let s = parts.get(2).copied().unwrap_or("00");
    let ms3 = format!("{ms:0<3}");
    let cs = &ms3[..2];
    format!("{h}:{m}:{s}.{cs}")
}

fn convert_ass_to_vtt(text: &str) -> String {
    static RE_TAG: OnceLock<Regex> = OnceLock::new();
    let re_tag = RE_TAG.get_or_init(|| Regex::new(r"\{[^}]*\}").unwrap());

    let mut start_idx = 1usize;
    let mut end_idx = 2usize;
    let mut text_idx = 9usize;
    let mut field_len = 10usize;
    let mut in_events = false;
    let mut out = String::from("WEBVTT\n\n");

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.eq_ignore_ascii_case("[Events]") {
            in_events = true;
            continue;
        }
        if in_events && line.len() >= 7 && line[..7].eq_ignore_ascii_case("Format:") {
            let fields: Vec<String> = line[7..]
                .split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .collect();
            field_len = fields.len().max(1);
            if let Some(i) = fields.iter().position(|f| f == "start") {
                start_idx = i;
            }
            if let Some(i) = fields.iter().position(|f| f == "end") {
                end_idx = i;
            }
            if let Some(i) = fields.iter().position(|f| f == "text") {
                text_idx = i;
            }
            continue;
        }
        if line.len() >= 9 && line[..9].eq_ignore_ascii_case("Dialogue:") {
            let payload = &line[9..];
            let parts: Vec<&str> = payload.splitn(field_len, ',').collect();
            if parts.len() <= text_idx.max(start_idx.max(end_idx)) {
                continue;
            }
            let Some(st) = ass_time_to_vtt(parts[start_idx].trim()) else { continue };
            let Some(ed) = ass_time_to_vtt(parts[end_idx].trim()) else { continue };
            let clean = re_tag
                .replace_all(parts[text_idx], "")
                .replace("\\N", "\n")
                .replace("\\n", "\n")
                .replace("\\h", " ")
                .trim()
                .to_string();
            if !clean.is_empty() {
                out.push_str(&format!("{st} --> {ed}\n{clean}\n\n"));
            }
        }
    }
    out
}

fn ass_time_to_vtt(val: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^(\d+):(\d{2}):(\d{2})\.(\d{1,2})$").unwrap());
    let caps = re.captures(val)?;
    let ms = format!("{:0<3}", &caps[4]);
    Some(format!(
        "{:0>2}:{}:{}.{}",
        &caps[1],
        &caps[2],
        &caps[3],
        &ms[..3]
    ))
}

fn convert_ttml_to_vtt(text: &str) -> String {
    static RE_P: OnceLock<Regex> = OnceLock::new();
    static RE_BEGIN: OnceLock<Regex> = OnceLock::new();
    static RE_END: OnceLock<Regex> = OnceLock::new();
    static RE_TAG: OnceLock<Regex> = OnceLock::new();
    let re_p = RE_P.get_or_init(|| Regex::new(r"(?is)<p\b([^>]*)>(.*?)</p>").unwrap());
    let re_begin = RE_BEGIN.get_or_init(|| Regex::new(r#"(?i)\b(?:begin|start)=["']([^"']+)["']"#).unwrap());
    let re_end = RE_END.get_or_init(|| Regex::new(r#"(?i)\bend=["']([^"']+)["']"#).unwrap());
    let re_tag = RE_TAG.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());

    let mut out = String::from("WEBVTT\n\n");
    for caps in re_p.captures_iter(text) {
        let attrs = &caps[1];
        let Some(begin) = re_begin.captures(attrs).and_then(|c| parse_sec_or_ts(&c[1])) else { continue };
        let end = re_end
            .captures(attrs)
            .and_then(|c| parse_sec_or_ts(&c[1]))
            .unwrap_or(begin + 3.0);
        let inner = caps[2].replace("<br/>", "\n").replace("<br />", "\n").replace("<br>", "\n");
        let clean = re_tag
            .replace_all(&inner, "")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .trim()
            .to_string();
        if !clean.is_empty() {
            out.push_str(&format!(
                "{} --> {}\n{clean}\n\n",
                format_vtt_time(begin),
                format_vtt_time(end)
            ));
        }
    }
    out
}

fn convert_sbv_to_vtt(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^(\d+:\d{2}:\d{2}\.\d{1,3})\s*,\s*(\d+:\d{2}:\d{2}\.\d{1,3})$").unwrap()
    });
    let mut out = String::from("WEBVTT\n\n");
    for line in text.lines() {
        let t = line.trim();
        if let Some(caps) = re.captures(t) {
            out.push_str(&format!(
                "{} --> {}\n",
                pad_vtt_hms_ms(&caps[1]),
                pad_vtt_hms_ms(&caps[2])
            ));
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

fn convert_lrc_to_vtt(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]").unwrap());
    let mut entries: Vec<(f64, String)> = Vec::new();
    for line in text.lines() {
        let lyric = re.replace_all(line, "").trim().to_string();
        if lyric.is_empty() {
            continue;
        }
        for caps in re.captures_iter(line) {
            let m: f64 = caps[1].parse().unwrap_or(0.0);
            let s: f64 = caps[2].parse().unwrap_or(0.0);
            let frac = caps
                .get(3)
                .map(|m| {
                    let st = m.as_str();
                    let div = if st.len() == 3 { 1000.0 } else if st.len() == 2 { 100.0 } else { 10.0 };
                    st.parse::<f64>().unwrap_or(0.0) / div
                })
                .unwrap_or(0.0);
            entries.push((m * 60.0 + s + frac, lyric.clone()));
        }
    }
    entries.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out = String::from("WEBVTT\n\n");
    for (i, (st, lyric)) in entries.iter().enumerate() {
        let ed = entries.get(i + 1).map(|x| x.0).unwrap_or(st + 4.0).max(st + 0.3);
        out.push_str(&format!(
            "{} --> {}\n{lyric}\n\n",
            format_vtt_time(*st),
            format_vtt_time(ed)
        ));
    }
    out
}

fn convert_sub_to_vtt(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"^\{(\d+)\}\{(\d+)\}(.+)$").unwrap());
    let fps = 23.976_f64;
    let mut out = String::from("WEBVTT\n\n");
    for line in text.lines().map(str::trim) {
        if let Some(caps) = re.captures(line) {
            let f0: f64 = caps[1].parse().unwrap_or(0.0);
            let f1: f64 = caps[2].parse().unwrap_or(f0 + 48.0);
            let txt = caps[3].replace('|', "\n").trim().to_string();
            if !txt.is_empty() {
                out.push_str(&format!(
                    "{} --> {}\n{txt}\n\n",
                    format_vtt_time(f0 / fps),
                    format_vtt_time(f1 / fps)
                ));
            }
        }
    }
    out
}

fn pad_vtt_hms_ms(raw: &str) -> String {
    let (hms, ms) = raw.split_once('.').unwrap_or((raw, "000"));
    let ms3 = format!("{ms:0<3}");
    format!("{}.{}", pad_hms(hms), &ms3[..3])
}

fn parse_sec_or_ts(raw: &str) -> Option<f64> {
    let t = raw.trim();
    if let Some(s) = t.strip_suffix('s') {
        return s.parse::<f64>().ok();
    }
    let parts: Vec<&str> = t.split(':').collect();
    if parts.len() == 3 {
        let h: f64 = parts[0].parse().ok()?;
        let m: f64 = parts[1].parse().ok()?;
        let s: f64 = parts[2].replace(',', ".").parse().ok()?;
        Some(h * 3600.0 + m * 60.0 + s)
    } else if parts.len() == 2 {
        let m: f64 = parts[0].parse().ok()?;
        let s: f64 = parts[1].replace(',', ".").parse().ok()?;
        Some(m * 60.0 + s)
    } else {
        None
    }
}

fn format_vtt_time(sec: f64) -> String {
    let ms_total = (sec.max(0.0) * 1000.0).round() as u64;
    let ms = ms_total % 1000;
    let s_total = ms_total / 1000;
    let s = s_total % 60;
    let m = (s_total / 60) % 60;
    let h = s_total / 3600;
    format!("{h:02}:{m:02}:{s:02}.{ms:03}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn decodes_gbk_srt_and_converts_to_utf8() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("movie.chs.srt");
        let sample = "1\r\n00:00:01,200 --> 00:00:03,500\r\n你好，这是一个简体中文字幕测试！\r\n";
        let (encoded, _, _) = GB18030.encode(sample);
        std::fs::write(&src, encoded.as_ref()).unwrap();

        let prepared = prepare_local_subtitle(&src, dir.path()).unwrap();
        assert_eq!(prepared.encoding, "gb18030");
        assert!(prepared.converted);
        let content = std::fs::read_to_string(&prepared.prepared_path).unwrap();
        assert!(content.contains("你好，这是一个简体中文字幕测试！"));
    }

    #[test]
    fn converts_ass_to_vtt_and_srt() {
        let ass = "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:02.50,0:00:05.00,Default,,0,0,0,,{\\b1}第一行\\N第二行\n";
        let vtt = convert_subtitle_text(ass, "ass", "vtt").unwrap();
        assert!(vtt.contains("00:00:02.500 --> 00:00:05.000"));
        assert!(vtt.contains("第一行\n第二行"));
        let srt = convert_subtitle_text(&vtt, "vtt", "srt").unwrap();
        assert!(srt.contains("00:00:02,500 --> 00:00:05,000"));
    }

    #[test]
    fn passes_pgs_sup_directly() {
        let dir = tempdir().unwrap();
        let sup = dir.path().join("bluray.sup");
        std::fs::write(&sup, b"PG\x00\x01\x02").unwrap();
        let res = prepare_local_subtitle(&sup, dir.path()).unwrap();
        assert!(!res.converted);
        assert_eq!(res.encoding, "binary");
        assert_eq!(res.prepared_path, res.original_path);
    }

    #[test]
    fn prioritizes_chinese_ass_over_srt_and_pgs() {
        assert!(subtitle_priority_score("ep01.chs.ass") > subtitle_priority_score("ep01.chs.srt"));
        assert!(subtitle_priority_score("ep01.chs.srt") > subtitle_priority_score("ep01.en.srt"));
        assert!(subtitle_priority_score("ep01.en.vtt") > subtitle_priority_score("ep01.en.sup"));
    }
}
