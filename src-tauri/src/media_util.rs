use crate::error::{AppError, AppResult};
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use chrono::{FixedOffset, Utc};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use url::Url;

type Aes128CbcEnc = cbc::Encryptor<aes::Aes128>;
type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

/// Current UTC Unix timestamp in seconds.
#[inline]
pub fn now_unix_secs() -> i64 {
    Utc::now().timestamp()
}

/// Current UTC Unix timestamp in milliseconds.
#[inline]
pub fn now_unix_millis() -> i64 {
    Utc::now().timestamp_millis()
}

/// Canonical UTC+08:00 timezone offset used for anime broadcast & EPG schedules.
#[inline]
pub fn beijing_offset() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("UTC+08:00 is a valid fixed offset")
}

/// Compute lowercase hexadecimal MD5 digest.
pub fn md5_hex(data: &[u8]) -> String {
    use md5::{Digest, Md5};
    let mut h = Md5::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// Compute lowercase hexadecimal SHA-1 digest.
pub fn sha1_hex(data: &[u8]) -> String {
    use sha1::{Digest, Sha1};
    let mut h = Sha1::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// Compute lowercase hexadecimal SHA-256 digest.
pub fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// Compute lowercase hexadecimal prefix of SHA-256 (`byte_len` raw digest bytes = `2 * byte_len` hex chars).
pub fn sha256_prefix_hex(data: &[u8], byte_len: usize) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(data);
    let digest = h.finalize();
    let take = byte_len.min(digest.len());
    hex::encode(&digest[..take])
}

/// Encrypt `data` with AES-128-CBC and PKCS#7 padding.
pub fn aes_128_cbc_encrypt(data: &[u8], key: &[u8; 16], iv: &[u8; 16]) -> Vec<u8> {
    let mut buf = vec![0u8; data.len() + 16];
    buf[..data.len()].copy_from_slice(data);
    let out = Aes128CbcEnc::new(key.into(), iv.into())
        .encrypt_padded_mut::<Pkcs7>(&mut buf, data.len())
        .expect("buffer allocated with 16-byte PKCS7 padding headroom");
    out.to_vec()
}

/// Decrypt `data` with AES-128-CBC and PKCS#7 unpadding.
pub fn aes_128_cbc_decrypt(data: &[u8], key: &[u8; 16], iv: &[u8; 16]) -> AppResult<Vec<u8>> {
    if data.is_empty() || !data.len().is_multiple_of(16) {
        return Err(AppError::msg(format!(
            "AES-128-CBC 密文长度不是 16 的倍数 ({})",
            data.len()
        )));
    }
    let mut buf = data.to_vec();
    let plain = Aes128CbcDec::new(key.into(), iv.into())
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| AppError::msg("AES-128-CBC PKCS7 去填充失败"))?;
    Ok(plain.to_vec())
}

/// Serialize a struct to JSON and encode it as a Base58 token.
pub fn encode_base58_json<T: Serialize>(value: &T) -> AppResult<String> {
    let bytes = serde_json::to_vec(value)?;
    Ok(bs58::encode(bytes).into_string())
}

/// Decode a Base58 token and deserialize its JSON payload.
pub fn decode_base58_json<T: DeserializeOwned>(token: &str) -> AppResult<T> {
    let bytes = bs58::decode(token.trim())
        .into_vec()
        .map_err(|e| AppError::msg(format!("无效的 Base58 会话令牌: {e}")))?;
    Ok(serde_json::from_slice(&bytes)?)
}

/// Upgrade `http://` URLs to `https://` and prepend `https:` to scheme-relative `//` URLs.
pub fn https_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("https://{rest}")
    } else if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else {
        trimmed.to_string()
    }
}

/// Resolve `raw` against an optional `base_url` (`Url::join`), returning `raw` trimmed if already absolute
/// or if `base_url` cannot be parsed.
pub fn resolve_relative_url(base_url: Option<&str>, raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() || t.starts_with("http://") || t.starts_with("https://") {
        return t.to_string();
    }
    if t.starts_with("//") {
        let scheme = base_url
            .and_then(|b| Url::parse(b).ok())
            .map(|u| u.scheme().to_string())
            .unwrap_or_else(|| "https".to_string());
        return format!("{scheme}:{t}");
    }
    if let Some(base) = base_url.and_then(|b| Url::parse(b).ok()) {
        if let Ok(joined) = base.join(t) {
            return joined.to_string();
        }
    }
    t.to_string()
}

const MAX_SAFE_JS_INTEGER: i128 = 9_007_199_254_740_991;

/// Wrap bare JSON integer literals exceeding JavaScript `Number.MAX_SAFE_INTEGER` (`2^53 - 1`)
/// in double quotes while leaving string literals completely untouched.
///
/// Shared by MacCMS (`vod_id`) and NetDisk (`fs_id` / `fid`) JSON parsers.
pub fn quote_unsafe_json_integers(text: &str) -> String {
    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len + 64);
    let mut i = 0usize;
    let mut in_string = false;

    while i < len {
        let b = bytes[i];
        if in_string {
            if b == b'\\' && i + 1 < len {
                let start = i;
                i += 1;
                let ch_len = text[i..].chars().next().map_or(1, char::len_utf8);
                let end = (i + ch_len).min(len);
                out.push_str(&text[start..end]);
                i = end;
                continue;
            }
            if b == b'"' {
                in_string = false;
                out.push('"');
                i += 1;
                continue;
            }
            let ch_len = text[i..].chars().next().map_or(1, char::len_utf8);
            let end = (i + ch_len).min(len);
            out.push_str(&text[i..end]);
            i = end;
            continue;
        }

        if b == b'"' {
            in_string = true;
            out.push('"');
            i += 1;
            continue;
        }

        if b == b'-' || b.is_ascii_digit() {
            let mut j = i + 1;
            while j < len
                && (bytes[j].is_ascii_digit()
                    || matches!(bytes[j], b'.' | b'e' | b'E' | b'+' | b'-'))
            {
                j += 1;
            }
            let token = &text[i..j];
            let is_plain_int = {
                let digits = token.strip_prefix('-').unwrap_or(token);
                !digits.is_empty() && digits.bytes().all(|d| d.is_ascii_digit())
            };
            let is_unsafe = if is_plain_int {
                match token.parse::<i128>() {
                    Ok(v) => v.abs() > MAX_SAFE_JS_INTEGER,
                    Err(_) => true,
                }
            } else {
                false
            };
            if is_unsafe {
                out.push('"');
                out.push_str(token);
                out.push('"');
            } else {
                out.push_str(token);
            }
            i = j;
            continue;
        }

        let ch_len = text[i..].chars().next().map_or(1, char::len_utf8);
        let end = (i + ch_len).min(len);
        out.push_str(&text[i..end]);
        i = end;
    }

    out
}

/// Parse JSON text safely when responses may contain 64-bit integer IDs (`>= 10^15`)
/// that would otherwise lose precision or fail downstream string/number coercions.
pub fn parse_json_bigint_safe(raw: &str) -> AppResult<Value> {
    let safe = quote_unsafe_json_integers(raw);
    serde_json::from_str(&safe).map_err(|e| AppError::msg(format!("JSON 解析失败: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::{Deserialize, Serialize};

    #[test]
    fn quote_unsafe_json_integers_preserves_strings_and_floats() {
        let raw = r#"{"id":641923321063014840,"neg":-12345678901234567,"small":42,"flt":1234567890123456.5,"note":"keep: 999999999999999999, ok"}"#;
        let v = parse_json_bigint_safe(raw).unwrap();
        assert_eq!(v["id"].as_str(), Some("641923321063014840"));
        assert_eq!(v["neg"].as_str(), Some("-12345678901234567"));
        assert_eq!(v["small"].as_i64(), Some(42));
        assert!(v["flt"].is_f64());
        assert_eq!(v["note"].as_str(), Some("keep: 999999999999999999, ok"));
    }

    #[test]
    fn aes_128_cbc_and_base58_json_roundtrip() {
        let key = *b"0123456789abcdef";
        let iv = *b"fedcba9876543210";
        let plain = b"PrismPlay canonical crypto test";
        let enc = aes_128_cbc_encrypt(plain, &key, &iv);
        let dec = aes_128_cbc_decrypt(&enc, &key, &iv).unwrap();
        assert_eq!(dec, plain);

        #[derive(Debug, PartialEq, Serialize, Deserialize)]
        struct Token {
            p: String,
            n: u32,
        }
        let t = Token {
            p: "quark".into(),
            n: 7,
        };
        let encoded = encode_base58_json(&t).unwrap();
        let decoded: Token = decode_base58_json(&encoded).unwrap();
        assert_eq!(decoded, t);
    }

    #[test]
    fn resolves_relative_and_https_urls() {
        assert_eq!(https_url("http://img.test/a.jpg"), "https://img.test/a.jpg");
        assert_eq!(https_url("//img.test/a.jpg"), "https://img.test/a.jpg");
        assert_eq!(
            resolve_relative_url(Some("https://cdn.test/hls/sub/index.m3u8"), "../seg0.ts"),
            "https://cdn.test/hls/seg0.ts"
        );
        assert_eq!(
            resolve_relative_url(Some("http://iptv.test/live.m3u"), "//epg.test/a.xml"),
            "http://epg.test/a.xml"
        );
    }
}
