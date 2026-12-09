use crate::error::{AppError, AppResult};
use crate::models::{DeepLinkAction, VersionCheckResult};
use chrono::Utc;
use quick_xml::escape::unescape;
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::header::USER_AGENT;
use reqwest::Client;
use serde_json::Value;
use std::cmp::Ordering;
use std::time::Duration;
use url::Url;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const UPSTREAM_BASELINE: &str = "v227.2.0";
pub const DEFAULT_GITHUB_REPO: &str = "SunXin121/PrismPlay";

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Vec<String>,
}

impl Ord for ParsedSemver {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.prerelease.is_empty(), other.prerelease.is_empty()) {
                (true, true) => Ordering::Equal,
                // Stable release takes precedence over pre-release of the same version
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => {
                    for (a, b) in self.prerelease.iter().zip(other.prerelease.iter()) {
                        let ord = match (a.parse::<u64>(), b.parse::<u64>()) {
                            (Ok(na), Ok(nb)) => na.cmp(&nb),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => a.cmp(b),
                        };
                        if ord != Ordering::Equal {
                            return ord;
                        }
                    }
                    self.prerelease.len().cmp(&other.prerelease.len())
                }
            })
    }
}

impl PartialOrd for ParsedSemver {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_semver_full(raw: &str) -> Option<ParsedSemver> {
    let trimmed = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['+', ' '])
        .next()?
        .trim();
    if trimmed.is_empty() {
        return None;
    }

    let (core, pre_raw) = match trimmed.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (trimmed, None),
    };

    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let major = parts.first()?.parse::<u64>().ok()?;
    let minor = match parts.get(1) {
        Some(s) => s.parse::<u64>().ok()?,
        None => 0,
    };
    let patch = match parts.get(2) {
        Some(s) => s.parse::<u64>().ok()?,
        None => 0,
    };
    let prerelease = pre_raw
        .map(|p| {
            p.split('.')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();

    Some(ParsedSemver {
        major,
        minor,
        patch,
        prerelease,
    })
}

/// Parse semantic version tuple `(major, minor, patch)` ignoring leading `v`/`V` or pre-release suffix.
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    parse_semver_full(raw).map(|v| (v.major, v.minor, v.patch))
}

pub fn is_newer_version(current: &str, remote: &str) -> bool {
    match (parse_semver_full(current), parse_semver_full(remote)) {
        (Some(c), Some(r)) => r > c,
        _ => {
            let r = remote.trim().trim_start_matches(['v', 'V']);
            let c = current.trim().trim_start_matches(['v', 'V']);
            !r.is_empty() && r != c
        }
    }
}

fn is_same_version(current: &str, remote: &str) -> bool {
    match (parse_semver_full(current), parse_semver_full(remote)) {
        (Some(c), Some(r)) => r == c,
        _ => {
            let r = remote.trim().trim_start_matches(['v', 'V']);
            let c = current.trim().trim_start_matches(['v', 'V']);
            !r.is_empty() && r == c
        }
    }
}

/// Pick the latest tag from a list of GitHub tag names using semver precedence,
/// falling back to the first non-empty tag if none parse as semver.
pub fn select_latest_tag(tags: &[String]) -> Option<String> {
    let mut best_semver: Option<(ParsedSemver, &str)> = None;
    let mut first_non_empty: Option<&str> = None;

    for raw in tags {
        let tag = raw.trim();
        if tag.is_empty() {
            continue;
        }
        if first_non_empty.is_none() {
            first_non_empty = Some(tag);
        }
        if let Some(parsed) = parse_semver_full(tag) {
            let replace = match &best_semver {
                Some((cur, _)) => parsed > *cur,
                None => true,
            };
            if replace {
                best_semver = Some((parsed, tag));
            }
        }
    }

    best_semver
        .map(|(_, tag)| tag.to_string())
        .or_else(|| first_non_empty.map(ToString::to_string))
}

fn extract_tags_from_github_api_json(val: &Value) -> Vec<String> {
    val.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item["name"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn extract_tags_from_atom(xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut tags = Vec::new();
    let mut in_entry = false;
    let mut in_id = false;
    let mut entry_tag: Option<String> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => match e.name().as_ref() {
                "entry" => {
                    in_entry = true;
                    in_id = false;
                    entry_tag = None;
                }
                "id" if in_entry => {
                    in_id = true;
                }
                "link" if in_entry && entry_tag.is_none() => {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == "href" {
                            if let Ok(href) = unescape(&attr.value) {
                                if let Some((_, suffix)) = href.rsplit_once("/releases/tag/") {
                                    let t = suffix.trim().trim_end_matches('/');
                                    if !t.is_empty() {
                                        entry_tag = Some(t.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => {
                if in_entry && e.name().as_ref() == "link" && entry_tag.is_none() {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == "href" {
                            if let Ok(href) = unescape(&attr.value) {
                                if let Some((_, suffix)) = href.rsplit_once("/releases/tag/") {
                                    let t = suffix.trim().trim_end_matches('/');
                                    if !t.is_empty() {
                                        entry_tag = Some(t.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if in_entry && in_id && entry_tag.is_none() {
                    if let Ok(text) = unescape(e.as_ref()) {
                        if let Some((_, suffix)) = text.trim().rsplit_once('/') {
                            let t = suffix.trim();
                            if !t.is_empty() {
                                entry_tag = Some(t.to_string());
                            }
                        }
                    }
                }
            }
            Ok(Event::End(e)) => match e.name().as_ref() {
                "id" => in_id = false,
                "entry" => {
                    if let Some(tag) = entry_tag.take() {
                        tags.push(tag);
                    }
                    in_entry = false;
                    in_id = false;
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    tags
}

fn build_tag_release_url(repo: &str, tag: &str) -> String {
    let mut url = match Url::parse(&format!("https://github.com/{repo}/releases/tag/")) {
        Ok(u) => u,
        Err(_) => return format!("https://github.com/{repo}/releases"),
    };
    if let Ok(mut segs) = url.path_segments_mut() {
        segs.pop_if_empty().push(tag);
    }
    url.to_string()
}

fn build_release_by_tag_api_url(repo: &str, tag: &str) -> Option<String> {
    let mut url = Url::parse(&format!("https://api.github.com/repos/{repo}/releases/tags/")).ok()?;
    {
        let mut segs = url.path_segments_mut().ok()?;
        segs.pop_if_empty().push(tag);
    }
    Some(url.to_string())
}

/// Check the latest tag on the default PrismPlay GitHub repository (`SunXin121/PrismPlay`).
pub async fn check_latest_version() -> VersionCheckResult {
    let now = Utc::now().timestamp();
    let repo = DEFAULT_GITHUB_REPO;
    let default_releases_url = format!("https://github.com/{repo}/releases");

    let client = match Client::builder()
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return VersionCheckResult {
                current_version: APP_VERSION.into(),
                upstream_baseline: UPSTREAM_BASELINE.into(),
                latest_version: None,
                status: "fetch_failed".into(),
                has_update: false,
                release_url: default_releases_url,
                changelog: String::new(),
                checked_at: now,
                message: format!("创建 HTTP 客户端失败: {e}"),
            };
        }
    };

    let tags_api_url = format!("https://api.github.com/repos/{repo}/tags?per_page=100");
    let tags_atom_url = format!("https://github.com/{repo}/tags.atom");

    let mut fetched_tags: Option<Vec<String>> = None;
    let mut from_github_api = false;

    if let Ok(resp) = client
        .get(&tags_api_url)
        .header(USER_AGENT, format!("PrismPlay/{APP_VERSION}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                if val.is_array() {
                    fetched_tags = Some(extract_tags_from_github_api_json(&val));
                    from_github_api = true;
                }
            }
        }
    }

    // Fallback to GitHub's public Atom tags feed when REST API fails (e.g., 403 unauthenticated rate limit)
    if fetched_tags.is_none() {
        if let Ok(resp) = client
            .get(&tags_atom_url)
            .header(USER_AGENT, format!("PrismPlay/{APP_VERSION}"))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(xml) = resp.text().await {
                    let atom_tags = extract_tags_from_atom(&xml);
                    if !atom_tags.is_empty() {
                        fetched_tags = Some(atom_tags);
                    }
                }
            }
        }
    }

    let Some(tags) = fetched_tags else {
        return VersionCheckResult {
            current_version: APP_VERSION.into(),
            upstream_baseline: UPSTREAM_BASELINE.into(),
            latest_version: None,
            status: "fetch_failed".into(),
            has_update: false,
            release_url: default_releases_url,
            changelog: String::new(),
            checked_at: now,
            message: "检查更新失败（无法连接 GitHub 获取最新标签）".into(),
        };
    };

    let Some(latest_tag) = select_latest_tag(&tags) else {
        return VersionCheckResult {
            current_version: APP_VERSION.into(),
            upstream_baseline: UPSTREAM_BASELINE.into(),
            latest_version: None,
            status: "no_update".into(),
            has_update: false,
            release_url: default_releases_url,
            changelog: String::new(),
            checked_at: now,
            message: format!("当前版本 v{APP_VERSION}（仓库暂无发布标签）"),
        };
    };

    let has_update = is_newer_version(APP_VERSION, &latest_tag);
    let mut release_url = build_tag_release_url(repo, &latest_tag);
    let mut changelog = String::new();

    // Best-effort release notes enrichment when an update is available and GitHub REST API is reachable
    if has_update && from_github_api {
        if let Some(rel_api) = build_release_by_tag_api_url(repo, &latest_tag) {
            if let Ok(resp) = client
                .get(&rel_api)
                .timeout(Duration::from_secs(5))
                .header(USER_AGENT, format!("PrismPlay/{APP_VERSION}"))
                .header("Accept", "application/vnd.github+json")
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<Value>().await {
                        if let Some(html) = val["html_url"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                            release_url = html.to_string();
                        }
                        if let Some(body) = val["body"].as_str() {
                            changelog = body.trim().to_string();
                        }
                    }
                }
            }
        }
    }

    let message = if has_update {
        format!("发现新版本 {latest_tag}（当前 v{APP_VERSION}）")
    } else if is_same_version(APP_VERSION, &latest_tag) {
        format!("当前已是最新版本 v{APP_VERSION}")
    } else {
        format!("当前版本 v{APP_VERSION} 已不低于仓库最新标签 {latest_tag}")
    };

    VersionCheckResult {
        current_version: APP_VERSION.into(),
        upstream_baseline: UPSTREAM_BASELINE.into(),
        latest_version: Some(latest_tag),
        status: if has_update {
            "has_update".into()
        } else {
            "no_update".into()
        },
        has_update,
        release_url,
        changelog,
        checked_at: now,
        message,
    }
}

/// Parse `prismplay://` custom URL scheme links.
/// Supported forms:
/// - `prismplay://play?url=<encoded>&title=<optional>`
/// - `prismplay://search?q=<keyword>`
/// - `prismplay://open?route=<hash_or_path>`
pub fn parse_deep_link(raw: &str) -> Option<DeepLinkAction> {
    let trimmed = raw.trim();
    if !trimmed.to_ascii_lowercase().starts_with("prismplay://") {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let params: std::collections::HashMap<String, String> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    match host.as_str() {
        "play" => {
            let url = params.get("url").cloned().filter(|s| !s.trim().is_empty())?;
            Some(DeepLinkAction {
                raw_url: trimmed.to_string(),
                action: "play".into(),
                url: Some(url),
                query: None,
                route: None,
                title: params.get("title").cloned().filter(|s| !s.trim().is_empty()),
            })
        }
        "search" => {
            let q = params
                .get("q")
                .or_else(|| params.get("keyword"))
                .cloned()
                .filter(|s| !s.trim().is_empty())?;
            Some(DeepLinkAction {
                raw_url: trimmed.to_string(),
                action: "search".into(),
                url: None,
                query: Some(q),
                route: None,
                title: None,
            })
        }
        "open" | "" => {
            let route = params
                .get("route")
                .cloned()
                .or_else(|| {
                    let p = parsed.path().trim();
                    if p.is_empty() || p == "/" {
                        None
                    } else {
                        Some(p.to_string())
                    }
                })
                .unwrap_or_else(|| "/".into());
            Some(DeepLinkAction {
                raw_url: trimmed.to_string(),
                action: "open".into(),
                url: None,
                query: None,
                route: Some(route),
                title: None,
            })
        }
        other => Some(DeepLinkAction {
            raw_url: trimmed.to_string(),
            action: "open".into(),
            url: None,
            query: None,
            route: Some(format!("/{other}")),
            title: None,
        }),
    }
}

/// Register `prismplay://` user-level URL scheme handler (Linux `.desktop` + `xdg-mime`).
pub fn register_url_scheme_handler() -> AppResult<String> {
    let exe = std::env::current_exe()
        .map_err(|e| AppError::msg(format!("无法获取当前可执行文件路径: {e}")))?;
    let exe_str = exe.to_string_lossy().to_string();

    #[cfg(target_os = "linux")]
    {
        let home = std::env::var("HOME")
            .map_err(|_| AppError::msg("未找到 HOME 环境变量"))?;
        let apps_dir = std::path::PathBuf::from(home).join(".local/share/applications");
        std::fs::create_dir_all(&apps_dir)?;
        let desktop_file = apps_dir.join("prismplay-desktop.desktop");
        let content = format!(
            "[Desktop Entry]\nType=Application\nName=PrismPlay\nComment=PrismPlay Media Player\nExec=\"{exe_str}\" %u\nTerminal=false\nCategories=AudioVideo;Video;Player;\nMimeType=x-scheme-handler/prismplay;\nNoDisplay=false\n"
        );
        std::fs::write(&desktop_file, content)?;
        let _ = std::process::Command::new("xdg-mime")
            .args([
                "default",
                "prismplay-desktop.desktop",
                "x-scheme-handler/prismplay",
            ])
            .status();
        let _ = std::process::Command::new("update-desktop-database")
            .arg(&apps_dir)
            .status();
        Ok(format!(
            "已注册 prismplay:// 协议处理器：{}",
            desktop_file.display()
        ))
    }

    #[cfg(not(target_os = "linux"))]
    {
        Ok(format!(
            "当前系统请在打包安装后自动注册 prismplay:// 协议（可执行文件：{exe_str}）"
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_strings_accurately() {
        assert!(is_newer_version("v227.2.0", "v227.3.0"));
        assert!(is_newer_version("0.1.0", "v1.2.0"));
        assert!(is_newer_version("1.9.0", "v1.10.0"));
        assert!(is_newer_version("1.2.0-beta.1", "v1.2.0"));
        assert!(is_newer_version("1.2.0-beta.2", "v1.2.0-beta.10"));
        assert!(!is_newer_version("v1.2.0", "1.2.0"));
        assert!(!is_newer_version("v1.2.0", "v1.2.0-rc.1"));
        assert!(!is_newer_version("v228.0.0", "v227.9.9"));
    }

    #[test]
    fn selects_latest_tag_by_semver_precedence() {
        let tags: Vec<String> = vec![
            "v1.9.0".into(),
            "v1.10.0-beta.1".into(),
            "v1.2.0".into(),
            "v1.10.0".into(),
            "nightly".into(),
        ];
        assert_eq!(select_latest_tag(&tags).as_deref(), Some("v1.10.0"));

        let pre_only: Vec<String> = vec!["v1.2.0-beta.2".into(), "v1.2.0-beta.10".into()];
        assert_eq!(select_latest_tag(&pre_only).as_deref(), Some("v1.2.0-beta.10"));

        let non_semver: Vec<String> = vec!["release-2026".into(), "nightly".into()];
        assert_eq!(select_latest_tag(&non_semver).as_deref(), Some("release-2026"));

        assert_eq!(select_latest_tag(&[]), None);
    }

    #[test]
    fn extracts_tags_from_github_api_and_atom() {
        let api_json = serde_json::json!([
            { "name": "v1.2.0" },
            { "name": "v1.1.0" },
            { "name": "v1.0.0" }
        ]);
        assert_eq!(
            extract_tags_from_github_api_json(&api_json),
            vec!["v1.2.0", "v1.1.0", "v1.0.0"]
        );

        let atom = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Tags from PrismPlay</title>
  <entry>
    <id>tag:github.com,2008:Repository/1488580258/v1.2.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/SunXin121/PrismPlay/releases/tag/v1.2.0"/>
    <title>v1.2.0</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1488580258/v1.1.0</id>
    <link rel="alternate" type="text/html" href="https://github.com/SunXin121/PrismPlay/releases/tag/v1.1.0"/>
    <title>PrismPlay v1.1.0</title>
  </entry>
</feed>"#;
        assert_eq!(extract_tags_from_atom(atom), vec!["v1.2.0", "v1.1.0"]);
    }

    #[test]
    fn parses_protocol_urls() {
        let p = parse_deep_link(
            "prismplay://play?url=https%3A%2F%2Fpan.quark.cn%2Fs%2Fabc123&title=%E6%B5%8B%E8%AF%95",
        )
        .unwrap();
        assert_eq!(p.action, "play");
        assert_eq!(p.url.as_deref(), Some("https://pan.quark.cn/s/abc123"));
        assert_eq!(p.title.as_deref(), Some("测试"));

        let s = parse_deep_link("prismplay://search?q=%E4%B8%89%E4%BD%93").unwrap();
        assert_eq!(s.action, "search");
        assert_eq!(s.query.as_deref(), Some("三体"));

        let o = parse_deep_link("prismplay://open?route=/live").unwrap();
        assert_eq!(o.action, "open");
        assert_eq!(o.route.as_deref(), Some("/live"));

        assert!(parse_deep_link("https://example.com").is_none());
        assert!(parse_deep_link("moontv://open?route=/live").is_none());
    }
}
