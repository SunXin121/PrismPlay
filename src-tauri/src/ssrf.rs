use crate::error::{AppError, AppResult};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use url::{Host, Url};

/// Normalize a base URL by trimming whitespace and stripping trailing slashes.
pub fn normalize_base_url(url: &str) -> String {
    url.trim().trim_end_matches('/').to_string()
}

/// Reject CR/LF/NUL characters before injecting user-supplied strings into HTTP headers.
pub fn sanitize_header_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
        return None;
    }
    Some(trimmed.to_string())
}

/// Returns true if an IPv4 address belongs to a private, loopback, link-local,
/// CGNAT, documentation, multicast, reserved, or unspecified range.
pub fn is_private_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_unspecified()
        || ip.is_documentation()
        || a == 0 // 0.0.0.0/8 ("this network")
        || (a == 100 && (64..=127).contains(&b)) // 100.64.0.0/10 (CGNAT / RFC 6598)
        || (a == 192 && b == 0 && c == 0) // 192.0.0.0/24 (IETF protocol assignments)
        || (a == 198 && (b == 18 || b == 19)) // 198.18.0.0/15 (benchmarking)
        || a >= 240 // 240.0.0.0/4 (reserved)
}

/// Returns true if an IPv6 address belongs to a loopback, unspecified, ULA (`fc00::/7`),
/// link-local (`fe80::/10`), multicast, documentation, or private IPv4-mapped/compatible range.
pub fn is_private_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_private_ipv4(v4);
    }
    if let Some(v4) = ip.to_ipv4() {
        // Handles legacy IPv4-compatible addresses such as ::127.0.0.1 and ::/128
        if !ip.is_loopback() && !ip.is_unspecified() {
            return is_private_ipv4(v4);
        }
    }
    let segs = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (segs[0] & 0xfe00) == 0xfc00 // fc00::/7 Unique Local Addresses
        || (segs[0] & 0xffc0) == 0xfe80 // fe80::/10 Link-Local
        || (segs[0] & 0xffc0) == 0xfec0 // fec0::/10 deprecated Site-Local
        || (segs[0] == 0x2001 && segs[1] == 0x0db8) // 2001:db8::/32 documentation
}

/// Unified IPv4/IPv6 private-network check for literal IP URLs.
pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_ipv4(v4),
        IpAddr::V6(v6) => is_private_ipv6(v6),
    }
}

fn is_blocked_hostname(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower.ends_with(".internal")
        || lower == "metadata.google.internal"
}

/// Statically validate an outbound proxy URL without performing local DNS lookups.
///
/// Desktop clients run behind arbitrary user-owned network stacks (TUN Fake-IP pools,
/// IPv6 Fake-IP, split DNS, Tailscale, remote HTTP/SOCKS5 DNS), so domain resolution is
/// delegated directly to the OS / proxy layer while the local gateway itself is guarded by
/// a per-process random auth token and strict WebView CORS allowlisting.
///
/// Rejects:
/// - non-`http`/`https` schemes (e.g. `file://`, `ftp://`, `javascript:`)
/// - URLs containing embedded username/password
/// - excessively long URLs (> 8192 bytes)
/// - unless `allow_private`: local hostnames (`localhost`, `*.local`, `*.internal`, etc.)
///   and literal private/loopback/link-local/CGNAT/reserved IPv4 & IPv6 addresses
pub fn parse_proxy_url(raw: &str, allow_private: bool) -> AppResult<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::msg("代理 URL 不能为空"));
    }
    if trimmed.len() > 8192 {
        return Err(AppError::msg("代理 URL 过长"));
    }

    let parsed = Url::parse(trimmed).map_err(|_| AppError::msg("无效的代理 URL"))?;
    validate_parsed_url(&parsed, allow_private)?;
    Ok(parsed)
}

/// Validate an already-parsed `Url` against PrismPlay's outbound HTTP/SSRF rules.
pub fn validate_parsed_url(parsed: &Url, allow_private: bool) -> AppResult<()> {
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(AppError::msg(format!(
                "不允许的代理协议: {other}（仅支持 http / https）"
            )));
        }
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::msg("代理 URL 不允许包含认证凭据"));
    }

    let Some(host) = parsed.host() else {
        return Err(AppError::msg("代理 URL 缺少主机名"));
    };

    if !allow_private {
        match host {
            Host::Ipv4(v4) => {
                if is_private_ipv4(v4) {
                    return Err(AppError::msg(format!(
                        "安全校验：禁止代理访问内网或本地 IP ({v4})"
                    )));
                }
            }
            Host::Ipv6(v6) => {
                if is_private_ipv6(v6) {
                    return Err(AppError::msg(format!(
                        "安全校验：禁止代理访问内网或本地 IPv6 ({v6})"
                    )));
                }
            }
            Host::Domain(domain) => {
                if is_blocked_hostname(domain) {
                    return Err(AppError::msg(format!(
                        "安全校验：禁止代理访问本地主机 ({domain})"
                    )));
                }
            }
        }
    }

    Ok(())
}

/// Returns `true` when `raw` is a valid HTTP(S) URL whose host targets a local/private address.
/// Used to enforce privilege monotonicity (a public remote playlist cannot pivot sub-requests to LAN/loopback).
pub fn is_local_or_private_http_url(raw: &str) -> bool {
    parse_proxy_url(raw, true).is_ok() && parse_proxy_url(raw, false).is_err()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifies_private_and_public_ips() {
        for priv_ip in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "169.254.169.254",
            "0.0.0.0",
            "100.64.0.1",
            "198.18.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:192.168.0.10",
            "::ffff:169.254.169.254",
        ] {
            let ip: IpAddr = priv_ip.parse().unwrap();
            assert!(is_private_ip(ip), "expected {priv_ip} to be private");
        }

        for pub_ip in ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"] {
            let ip: IpAddr = pub_ip.parse().unwrap();
            assert!(!is_private_ip(ip), "expected {pub_ip} to be public");
        }
    }

    #[test]
    fn parse_proxy_url_blocks_static_ssrf_and_allows_domains_without_dns() {
        for bad in [
            "",
            "file:///etc/passwd",
            "ftp://example.com/a.mp4",
            "javascript:alert(1)",
            "http://user:pass@1.1.1.1/a.mp4",
            "http://127.0.0.1:8080/secret",
            "http://127.1/secret",
            "http://0x7f.0.0.1/secret",
            "http://[::1]/secret",
            "http://[::ffff:127.0.0.1]/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://192.168.1.100/cam.m3u8",
            "http://198.18.19.221/index.m3u8",
            "http://[::ffff:198.18.19.221]/index.m3u8",
            "http://localhost:3000/api",
            "http://foo.localhost/api",
            "http://printer.local/status",
            "http://service.internal/x",
            "http://metadata.google.internal/computeMetadata/v1/",
        ] {
            assert!(
                parse_proxy_url(bad, false).is_err(),
                "expected `{bad}` to be rejected"
            );
        }

        // Unresolvable/proxy-only domain passes without touching local DNS
        assert!(parse_proxy_url("https://nonexistent.invalid/video/index.m3u8", false).is_ok());
        assert!(parse_proxy_url("https://1.1.1.1/video.m3u8", false).is_ok());
        assert!(parse_proxy_url("http://127.0.0.1:9999/test.m3u8", true).is_ok());
    }

    #[test]
    fn rejects_crlf_in_headers() {
        assert_eq!(sanitize_header_value("  Mozilla/5.0  ").as_deref(), Some("Mozilla/5.0"));
        assert!(sanitize_header_value("foo\r\nX-Injected: 1").is_none());
        assert!(sanitize_header_value("foo\nbar").is_none());
        assert!(sanitize_header_value("   ").is_none());
    }
}
