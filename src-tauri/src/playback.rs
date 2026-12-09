use crate::error::{AppError, AppResult};
use crate::m3u8::looks_like_m3u8_url;
use crate::models::{MediaHttpHeaders, MpvPlayMediaResponse};
use crate::mpv::{LaunchOutcome, PlayLaunchOptions};
use crate::state::AppState;

/// Canonical proxy routing strategy for media playback launches.
pub enum ProxyRouting<'a> {
    /// Pass `stream_url` directly to `libmpv` (already proxied, local file, or direct).
    Direct {
        headers: Option<MediaHttpHeaders>,
    },
    /// Force local `/proxy/stream` Range proxy.
    ForceStream {
        headers: MediaHttpHeaders,
        allow_private: bool,
        filename_hint: Option<&'a str>,
    },
    /// Force local `/proxy/{vod,live}/m3u8` playlist rewriting proxy.
    ForceM3u8 {
        is_live: bool,
        source_key: Option<&'a str>,
        headers: MediaHttpHeaders,
        allow_private: bool,
    },
    /// Auto-route M3U8 through local proxy only when custom headers or VOD ad-filtering apply.
    AutoVodOrLive {
        is_live: bool,
        source_key: Option<&'a str>,
        headers: Option<MediaHttpHeaders>,
        allow_private: bool,
    },
}

pub struct MediaLaunchSpec<'a> {
    pub raw_url: &'a str,
    pub title: String,
    pub session_id: String,
    pub episode_index: usize,
    pub start_sec: f64,
    pub subtitle_paths: Vec<String>,
    pub danmaku_ass_path: Option<String>,
    pub is_live: bool,
    pub active_quality: String,
    pub routing: ProxyRouting<'a>,
}

/// Canonical playback launch pipeline shared by VOD, Quark, Multi-NetDisk, IPTV, and Web Live.
///
/// Guarantees:
/// 1. Consistent local proxy profile registration & header stripping (cookies never leak to loopback twice).
/// 2. Previous episode's sliding-window Range/stream cache is always cleared and Linux glibc heap pages trimmed.
/// 3. Uniform `MpvController::launch_or_load` invocation and `MpvPlayMediaResponse` assembly.
pub async fn launch_media_on_mpv(
    state: &AppState,
    spec: MediaLaunchSpec<'_>,
) -> AppResult<(MpvPlayMediaResponse, LaunchOutcome)> {
    let raw_url = spec.raw_url.trim();
    if raw_url.is_empty() {
        return Err(AppError::msg("播放地址不能为空"));
    }

    let is_http = raw_url.starts_with("http://") || raw_url.starts_with("https://");
    let local_proxy_prefix = format!("http://127.0.0.1:{}/", state.proxy.port());
    let is_already_local_proxy = raw_url
        .to_ascii_lowercase()
        .starts_with(&local_proxy_prefix);

    let (effective_url, proxied, proxy_token, mpv_headers) = match spec.routing {
        ProxyRouting::Direct { headers } => (raw_url.to_string(), false, None, headers),
        ProxyRouting::ForceStream {
            headers,
            allow_private,
            filename_hint,
        } if is_http && !is_already_local_proxy => {
            let token = state
                .proxy
                .register_profile(headers, allow_private, None, None);
            let built = state
                .proxy
                .build_stream_proxy_url(raw_url, Some(&token), filename_hint);
            (built, true, Some(token), None)
        }
        ProxyRouting::ForceM3u8 {
            is_live,
            source_key,
            headers,
            allow_private,
        } if is_http && !is_already_local_proxy => {
            let token = state
                .proxy
                .register_profile(headers, allow_private, None, None);
            let built =
                state
                    .proxy
                    .build_m3u8_proxy_url(is_live, raw_url, source_key, Some(&token));
            (built, true, Some(token), None)
        }
        ProxyRouting::AutoVodOrLive {
            is_live,
            source_key,
            headers,
            allow_private,
        } if is_http && !is_already_local_proxy && looks_like_m3u8_url(raw_url) => {
            let needs_headers_proxy = headers.as_ref().is_some_and(|h| !h.is_empty());
            let needs_ad_filter_proxy = !is_live && state.ad_filter.is_enabled();
            if needs_headers_proxy || needs_ad_filter_proxy {
                let token = state.proxy.register_profile(
                    headers.unwrap_or_default(),
                    allow_private,
                    None,
                    None,
                );
                let built =
                    state
                        .proxy
                        .build_m3u8_proxy_url(is_live, raw_url, source_key, Some(&token));
                (built, true, Some(token), None)
            } else {
                (raw_url.to_string(), false, None, headers)
            }
        }
        ProxyRouting::ForceStream { headers, .. }
        | ProxyRouting::ForceM3u8 { headers, .. } => {
            (raw_url.to_string(), false, None, Some(headers).filter(|h| !h.is_empty()))
        }
        ProxyRouting::AutoVodOrLive { headers, .. } => (raw_url.to_string(), false, None, headers),
    };

    // Release previous stream's chunk buffers and return freed glibc arenas before opening new stream
    state.proxy.clear_stream_cache();
    crate::trim_process_memory();

    let outcome = state
        .mpv
        .launch_or_load(PlayLaunchOptions {
            stream_url: effective_url.clone(),
            title: spec.title,
            session_id: spec.session_id,
            episode_index: spec.episode_index,
            start_sec: if spec.is_live {
                0.0
            } else {
                spec.start_sec.max(0.0)
            },
            subtitle_paths: spec.subtitle_paths,
            danmaku_ass_path: spec.danmaku_ass_path,
            headers: mpv_headers,
            is_live: spec.is_live,
        })
        .await?;

    let resp = MpvPlayMediaResponse {
        stream_url: effective_url,
        original_url: raw_url.to_string(),
        proxied,
        proxy_token,
        active_quality: spec.active_quality,
        embedded_active: outcome.embedded_active,
        backend_used: outcome.backend_used.clone(),
        fallback_notice: outcome.fallback_notice.clone(),
    };

    Ok((resp, outcome))
}
