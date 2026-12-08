use crate::error::{AppError, AppResult};
use crate::models::{DeepLinkAction, VersionCheckResult};
use chrono::Utc;
use reqwest::header::USER_AGENT;
use reqwest::Client;
use serde_json::Value;
use std::time::Duration;
use url::Url;

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const UPSTREAM_BASELINE: &str = "v227.2.0";
const DEFAULT_UPSTREAM_VERSION_URL: &str =
    "https://raw.githubusercontent.com/mtvpls/MoonTVPlus/main/VERSION.txt";
const DEFAULT_UPSTREAM_RELEASES_API: &str =
    "https://api.github.com/repos/mtvpls/MoonTVPlus/releases/latest";

/// Parse semantic version tuple `(major, minor, patch)` ignoring leading `v`/`V` or pre-release suffix.
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let clean = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+', ' '])
        .next()?;
    let parts: Vec<&str> = clean.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let major = parts.first()?.parse::<u64>().ok()?;
    let minor = parts.get(1).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let patch = parts.get(2).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    Some((major, minor, patch))
}

pub fn is_newer_version(current: &str, remote: &str) -> bool {
    match (parse_semver(current), parse_semver(remote)) {
        (Some(c), Some(r)) => r > c,
        _ => remote.trim() != current.trim() && !remote.trim().is_empty(),
    }
}

/// Phase 7 (T7.5): Check GitHub Releases or custom VERSION.txt URL + changelog excerpt.
pub async fn check_latest_version(custom_repo_or_url: &str) -> VersionCheckResult {
    let now = Utc::now().timestamp();
    let trimmed = custom_repo_or_url.trim();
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
                release_url: "https://github.com/mtvpls/MoonTVPlus/releases".into(),
                changelog: String::new(),
                checked_at: now,
                message: format!("创建 HTTP 客户端失败: {e}"),
            };
        }
    };

    // Determine target: custom raw URL, custom `owner/repo`, or default upstream MoonTVPlus baseline check
    let (is_upstream, release_api, fallback_txt, default_html_url) = if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
    {
        (false, None, Some(trimmed.to_string()), trimmed.to_string())
    } else if trimmed.contains('/') {
        let repo = trimmed.trim_matches('/');
        (
            false,
            Some(format!("https://api.github.com/repos/{repo}/releases/latest")),
            Some(format!(
                "https://raw.githubusercontent.com/{repo}/main/VERSION.txt"
            )),
            format!("https://github.com/{repo}/releases"),
        )
    } else {
        (
            true,
            Some(DEFAULT_UPSTREAM_RELEASES_API.to_string()),
            Some(DEFAULT_UPSTREAM_VERSION_URL.to_string()),
            "https://github.com/mtvpls/MoonTVPlus/releases".to_string(),
        )
    };

    let compare_base = if is_upstream {
        UPSTREAM_BASELINE
    } else {
        APP_VERSION
    };

    if let Some(api_url) = release_api {
        if let Ok(resp) = client
            .get(&api_url)
            .header(USER_AGENT, format!("PrismPlay/{APP_VERSION}"))
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(val) = resp.json::<Value>().await {
                    let tag = val["tag_name"]
                        .as_str()
                        .or_else(|| val["name"].as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !tag.is_empty() {
                        let has_update = is_newer_version(compare_base, &tag);
                        let html_url = val["html_url"]
                            .as_str()
                            .unwrap_or(&default_html_url)
                            .to_string();
                        let body = val["body"].as_str().unwrap_or("").trim().to_string();
                        let msg = if is_upstream {
                            if has_update {
                                format!("上游 MoonTVPlus 已发布 {tag}（当前基线 {UPSTREAM_BASELINE}）")
                            } else {
                                format!("已对齐上游 MoonTVPlus 最新基线 {tag}")
                            }
                        } else if has_update {
                            format!("发现新版本 {tag}（当前 v{APP_VERSION}）")
                        } else {
                            format!("当前已是最新版本 v{APP_VERSION}")
                        };
                        return VersionCheckResult {
                            current_version: APP_VERSION.into(),
                            upstream_baseline: UPSTREAM_BASELINE.into(),
                            latest_version: Some(tag),
                            status: if has_update {
                                "has_update".into()
                            } else {
                                "no_update".into()
                            },
                            has_update,
                            release_url: html_url,
                            changelog: body,
                            checked_at: now,
                            message: msg,
                        };
                    }
                }
            }
        }
    }

    if let Some(txt_url) = fallback_txt {
        if let Ok(resp) = client
            .get(&txt_url)
            .header(USER_AGENT, format!("PrismPlay/{APP_VERSION}"))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(txt) = resp.text().await {
                    let ver = txt.lines().next().unwrap_or("").trim().to_string();
                    if !ver.is_empty() && ver.len() < 32 {
                        let has_update = is_newer_version(compare_base, &ver);
                        return VersionCheckResult {
                            current_version: APP_VERSION.into(),
                            upstream_baseline: UPSTREAM_BASELINE.into(),
                            latest_version: Some(ver.clone()),
                            status: if has_update {
                                "has_update".into()
                            } else {
                                "no_update".into()
                            },
                            has_update,
                            release_url: default_html_url,
                            changelog: String::new(),
                            checked_at: now,
                            message: if has_update {
                                format!("检测到新版本 {ver}（基线 {compare_base}）")
                            } else {
                                format!("已是最新（{ver}）")
                            },
                        };
                    }
                }
            }
        }
    }

    VersionCheckResult {
        current_version: APP_VERSION.into(),
        upstream_baseline: UPSTREAM_BASELINE.into(),
        latest_version: None,
        status: "fetch_failed".into(),
        has_update: false,
        release_url: default_html_url,
        changelog: String::new(),
        checked_at: now,
        message: "检查更新失败（无法访问 GitHub 或自定义版本地址）".into(),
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
        assert!(is_newer_version("0.1.0", "0.2.0"));
        assert!(!is_newer_version("v227.2.0", "227.2.0"));
        assert!(!is_newer_version("v228.0.0", "v227.9.9"));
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
