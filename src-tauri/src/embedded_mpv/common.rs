#![allow(dead_code)]

use super::{
    RECOMMENDED_VOD_BACK_MIB, RECOMMENDED_VOD_CACHE_MIB, RECOMMENDED_VOD_READAHEAD_SECS,
};
use crate::error::{AppError, AppResult};
use crate::models::EmbeddedViewportRect;
use libloading::Library;
use parking_lot::Mutex as SyncMutex;
use std::ffi::{c_char, c_double, c_int, c_ulong, c_void, CStr, CString};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use tracing::debug;

// ─── libmpv C ABI definitions (include/mpv/client.h, render.h, render_gl.h, render_d3d11.h) ──

pub enum MpvHandle {}
pub enum MpvRenderContext {}

pub const MPV_EVENT_SHUTDOWN: c_int = 1;

pub const MPV_ERROR_INVALID_PARAMETER: c_int = -4;
pub const MPV_ERROR_UNSUPPORTED: c_int = -18;
pub const MPV_ERROR_NOT_IMPLEMENTED: c_int = -19;

pub const MPV_RENDER_PARAM_INVALID: c_int = 0;
pub const MPV_RENDER_PARAM_API_TYPE: c_int = 1;
pub const MPV_RENDER_PARAM_OPENGL_INIT_PARAMS: c_int = 2;
pub const MPV_RENDER_PARAM_OPENGL_FBO: c_int = 3;
pub const MPV_RENDER_PARAM_FLIP_Y: c_int = 4;
pub const MPV_RENDER_PARAM_X11_DISPLAY: c_int = 8;
pub const MPV_RENDER_PARAM_WL_DISPLAY: c_int = 9;
pub const MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME: c_int = 12;
pub const MPV_RENDER_PARAM_SKIP_RENDERING: c_int = 13;
pub const MPV_RENDER_PARAM_D3D11_INIT_PARAMS: c_int = 21;
pub const MPV_RENDER_PARAM_D3D11_FBO: c_int = 22;

pub const MPV_RENDER_UPDATE_FRAME: u64 = 1 << 0;

/// Minimum `mpv_client_api_version()` where `MPV_RENDER_API_TYPE_D3D11` was officially added (mpv 0.42.0).
pub const MPV_D3D11_API_MIN_MAJOR: u32 = 2;
pub const MPV_D3D11_API_MIN_MINOR: u32 = 6;

/// Upper bound for offscreen/composition video backing textures to prevent VRAM spikes on layout glitches.
pub const MAX_VIDEO_SURFACE_DIM: i32 = 4096;

#[repr(C)]
pub struct MpvEvent {
    pub event_id: c_int,
    pub error: c_int,
    pub reply_userdata: u64,
    pub data: *mut c_void,
}

#[repr(C)]
pub struct MpvRenderParam {
    pub param_type: c_int,
    pub data: *mut c_void,
}

pub type GetProcAddrFn = unsafe extern "C" fn(ctx: *mut c_void, name: *const c_char) -> *mut c_void;
pub type RenderUpdateFn = unsafe extern "C" fn(cb_ctx: *mut c_void);

#[repr(C)]
pub struct MpvOpenGlInitParams {
    pub get_proc_address: Option<GetProcAddrFn>,
    pub get_proc_address_ctx: *mut c_void,
}

#[repr(C)]
pub struct MpvOpenGlFbo {
    pub fbo: c_int,
    pub w: c_int,
    pub h: c_int,
    pub internal_format: c_int,
}

#[repr(C)]
pub struct MpvD3d11InitParams {
    pub device: *mut c_void,
}

#[repr(C)]
pub struct MpvD3d11Fbo {
    pub tex: *mut c_void,
}

pub struct LibMpv {
    _lib: Library,
    pub loaded_from: String,
    pub api_version: String,
    pub api_version_pair: Option<(u32, u32)>,
    pub mpv_create: unsafe extern "C" fn() -> *mut MpvHandle,
    pub mpv_set_option_string:
        unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int,
    pub mpv_initialize: unsafe extern "C" fn(*mut MpvHandle) -> c_int,
    pub mpv_wait_event: unsafe extern "C" fn(*mut MpvHandle, c_double) -> *mut MpvEvent,
    pub mpv_wakeup: unsafe extern "C" fn(*mut MpvHandle),
    pub mpv_terminate_destroy: unsafe extern "C" fn(*mut MpvHandle),
    pub mpv_error_string: unsafe extern "C" fn(c_int) -> *const c_char,
    pub mpv_render_context_create: unsafe extern "C" fn(
        *mut *mut MpvRenderContext,
        *mut MpvHandle,
        *mut MpvRenderParam,
    ) -> c_int,
    pub mpv_render_context_set_update_callback:
        unsafe extern "C" fn(*mut MpvRenderContext, Option<RenderUpdateFn>, *mut c_void),
    pub mpv_render_context_update: unsafe extern "C" fn(*mut MpvRenderContext) -> u64,
    pub mpv_render_context_render:
        unsafe extern "C" fn(*mut MpvRenderContext, *mut MpvRenderParam) -> c_int,
    pub mpv_render_context_report_swap: unsafe extern "C" fn(*mut MpvRenderContext),
    pub mpv_render_context_free: unsafe extern "C" fn(*mut MpvRenderContext),
}

// SAFETY: libmpv function pointers live as long as `_lib` and are thread-safe to invoke per libmpv docs.
unsafe impl Send for LibMpv {}
unsafe impl Sync for LibMpv {}

impl LibMpv {
    pub fn from_library(lib: Library, loaded_from: String) -> Result<Self, String> {
        unsafe {
            macro_rules! sym {
                ($name:literal) => {
                    *lib.get($name).map_err(|e| {
                        format!(
                            "libmpv 缺少符号 {}: {e}",
                            String::from_utf8_lossy($name).trim_end_matches('\0')
                        )
                    })?
                };
            }
            let api_version_pair = lib
                .get::<unsafe extern "C" fn() -> c_ulong>(b"mpv_client_api_version\0")
                .ok()
                .map(|f| {
                    #[allow(clippy::useless_conversion)]
                    let v = u64::from((*f)());
                    ((v >> 16) as u32, (v & 0xffff) as u32)
                });
            let api_version = api_version_pair
                .map(|(maj, min)| format!("内置 libmpv (API {maj}.{min})"))
                .unwrap_or_else(|| "内置 libmpv".to_string());

            Ok(Self {
                loaded_from,
                api_version,
                api_version_pair,
                mpv_create: sym!(b"mpv_create\0"),
                mpv_set_option_string: sym!(b"mpv_set_option_string\0"),
                mpv_initialize: sym!(b"mpv_initialize\0"),
                mpv_wait_event: sym!(b"mpv_wait_event\0"),
                mpv_wakeup: sym!(b"mpv_wakeup\0"),
                mpv_terminate_destroy: sym!(b"mpv_terminate_destroy\0"),
                mpv_error_string: sym!(b"mpv_error_string\0"),
                mpv_render_context_create: sym!(b"mpv_render_context_create\0"),
                mpv_render_context_set_update_callback: sym!(
                    b"mpv_render_context_set_update_callback\0"
                ),
                mpv_render_context_update: sym!(b"mpv_render_context_update\0"),
                mpv_render_context_render: sym!(b"mpv_render_context_render\0"),
                mpv_render_context_report_swap: sym!(b"mpv_render_context_report_swap\0"),
                mpv_render_context_free: sym!(b"mpv_render_context_free\0"),
                _lib: lib,
            })
        }
    }

    pub fn supports_d3d11_api_hint(&self) -> bool {
        self.api_version_pair
            .map(|(maj, min)| {
                maj > MPV_D3D11_API_MIN_MAJOR
                    || (maj == MPV_D3D11_API_MIN_MAJOR && min >= MPV_D3D11_API_MIN_MINOR)
            })
            .unwrap_or(false)
    }

    pub fn err_str(&self, code: c_int) -> String {
        unsafe {
            let p = (self.mpv_error_string)(code);
            if p.is_null() {
                format!("mpv error {code}")
            } else {
                CStr::from_ptr(p).to_string_lossy().into_owned()
            }
        }
    }

    pub fn set_opt(
        &self,
        handle: *mut MpvHandle,
        k: &str,
        v: &str,
        critical: bool,
    ) -> AppResult<()> {
        let ck = CString::new(k).map_err(|_| AppError::msg(format!("无效 mpv 选项名: {k}")))?;
        let cv =
            CString::new(v).map_err(|_| AppError::msg(format!("无效 mpv 选项值: {k}={v}")))?;
        let rc = unsafe { (self.mpv_set_option_string)(handle, ck.as_ptr(), cv.as_ptr()) };
        if rc < 0 {
            let msg = format!("设置 libmpv 选项 {k}={v} 失败: {}", self.err_str(rc));
            if critical {
                return Err(AppError::msg(msg));
            }
            debug!("[embedded-mpv] {msg}");
        }
        Ok(())
    }

    /// Apply shared low-memory, high-compatibility 4K streaming defaults used by all embedded hosts.
    pub fn apply_common_options(&self, handle: *mut MpvHandle, ipc_path: &str) -> AppResult<()> {
        self.set_opt(handle, "input-ipc-server", ipc_path, true)?;
        self.set_opt(handle, "idle", "yes", true)?;
        self.set_opt(handle, "keep-open", "yes", false)?;
        self.set_opt(handle, "config", "no", false)?;
        self.set_opt(handle, "terminal", "no", false)?;
        self.set_opt(handle, "load-scripts", "no", false)?;
        self.set_opt(handle, "ytdl", "no", false)?;
        self.set_opt(handle, "osc", "no", false)?;
        self.set_opt(handle, "video-timing-offset", "0", false)?;

        // Low-VRAM hardware decode & scaling defaults
        self.set_opt(handle, "hwdec-threads", "1", false)?;
        self.set_opt(handle, "hwdec-extra-frames", "1", false)?;
        self.set_opt(handle, "vd-lavc-threads", "4", false)?;
        self.set_opt(handle, "vd-lavc-dr", "yes", false)?;
        self.set_opt(handle, "swapchain-depth", "1", false)?;
        self.set_opt(handle, "fbo-format", "rgb10_a2", false)?;
        self.set_opt(handle, "scale", "bilinear", false)?;
        self.set_opt(handle, "cscale", "bilinear", false)?;
        self.set_opt(handle, "dscale", "bilinear", false)?;
        self.set_opt(handle, "correct-downscaling", "no", false)?;
        self.set_opt(handle, "linear-downscaling", "no", false)?;
        self.set_opt(handle, "sigmoid-upscaling", "no", false)?;
        self.set_opt(handle, "deband", "no", false)?;
        self.set_opt(handle, "hdr-compute-peak", "no", false)?;
        self.set_opt(handle, "tone-mapping", "auto", false)?;
        self.set_opt(handle, "icc-profile-auto", "no", false)?;
        self.set_opt(handle, "gpu-shader-cache", "yes", false)?;

        // Recommended balanced network cache (backed by local multi-thread Range proxy)
        self.set_opt(handle, "cache", "yes", false)?;
        self.set_opt(handle, "stream-buffer-size", "64KiB", false)?;
        self.set_opt(
            handle,
            "demuxer-max-bytes",
            &format!("{RECOMMENDED_VOD_CACHE_MIB}MiB"),
            false,
        )?;
        self.set_opt(
            handle,
            "demuxer-max-back-bytes",
            &format!("{RECOMMENDED_VOD_BACK_MIB}MiB"),
            false,
        )?;
        self.set_opt(
            handle,
            "demuxer-readahead-secs",
            &RECOMMENDED_VOD_READAHEAD_SECS.to_string(),
            false,
        )?;
        self.set_opt(handle, "demuxer-donate-buffer", "no", false)?;
        self.set_opt(
            handle,
            "stream-lavf-o",
            "reconnect=1,reconnect_streamed=1,reconnect_delay_max=3",
            false,
        )?;

        // Restrict volume to standard 0–100% range matching UI slider & `MpvController::set_volume`
        self.set_opt(handle, "volume-max", "100", false)?;

        // Subtitle & OSD defaults (danmaku rendered by display-refresh WebView Canvas)
        self.set_opt(handle, "sub-auto", "fuzzy", false)?;
        self.set_opt(handle, "blend-subtitles", "no", false)?;
        self.set_opt(handle, "sub-ass-override", "no", false)?;
        self.set_opt(handle, "osd-level", "0", false)?;
        self.set_opt(handle, "osd-bar", "no", false)?;
        Ok(())
    }
}

/// Returns `true` when `mpv_render_context_create` failed because the requested render API
/// backend is not compiled or supported by the loaded `libmpv` binary.
pub fn is_render_api_unsupported_error(code: c_int) -> bool {
    matches!(
        code,
        MPV_ERROR_NOT_IMPLEMENTED | MPV_ERROR_UNSUPPORTED | MPV_ERROR_INVALID_PARAMETER
    )
}

/// Ensure C numeric locale as required by `libmpv` (`mpv_initialize` rejects non-C `LC_NUMERIC`).
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn ensure_c_numeric_locale() {
    unsafe {
        libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
    }
}

/// Drain libmpv's client event queue so its internal ring buffer never overflows.
pub fn spawn_event_drain_thread(
    lib: Arc<LibMpv>,
    handle_addr: usize,
    shutdown: Arc<AtomicBool>,
) -> Option<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("prismplay-libmpv-events".into())
        .spawn(move || {
            let h = handle_addr as *mut MpvHandle;
            while !shutdown.load(Ordering::Acquire) {
                let ev = unsafe { (lib.mpv_wait_event)(h, 0.4) };
                if ev.is_null() {
                    continue;
                }
                let id = unsafe { (*ev).event_id };
                if id == MPV_EVENT_SHUTDOWN {
                    shutdown.store(true, Ordering::Release);
                    break;
                }
            }
        })
        .ok()
}

/// Collect unique existing library paths from `(dirs x names)` preserving discovery order.
pub fn collect_existing_lib_candidates(dirs: &[PathBuf], names: &[&str]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for dir in dirs {
        for name in names {
            let p = dir.join(name);
            if p.exists() && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

// ─── Shared idle background RGB store ────────────────────────────────────────

static IDLE_BG_RGB: OnceLock<SyncMutex<(f64, f64, f64)>> = OnceLock::new();

pub fn idle_bg_store() -> &'static SyncMutex<(f64, f64, f64)> {
    IDLE_BG_RGB.get_or_init(|| SyncMutex::new((5.0 / 255.0, 8.0 / 255.0, 13.0 / 255.0)))
}

pub fn clamp_unit(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

pub fn update_idle_bg_rgb(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let rgb = (clamp_unit(r), clamp_unit(g), clamp_unit(b));
    *idle_bg_store().lock() = rgb;
    rgb
}

pub fn current_idle_bg_rgb() -> (f64, f64, f64) {
    *idle_bg_store().lock()
}

pub fn rgb_to_u8(r: f64, g: f64, b: f64) -> (u8, u8, u8) {
    let to_byte = |v: f64| (clamp_unit(v) * 255.0).round() as u8;
    (to_byte(r), to_byte(g), to_byte(b))
}

// ─── Viewport projection helpers ─────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalViewport {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub win_w: i32,
    pub win_h: i32,
    pub intersects: bool,
    pub is_full_surface: bool,
}

/// Map a DOM top-left logical `EmbeddedViewportRect` into top-left physical client pixels.
/// Automatically adapts to fractional OS DPI scaling and WebView zoom factors.
pub fn compute_physical_viewport(
    rect: EmbeddedViewportRect,
    win_pw: i32,
    win_ph: i32,
    fallback_logical_w: f64,
    fallback_logical_h: f64,
) -> PhysicalViewport {
    let win_w = win_pw.max(1);
    let win_h = win_ph.max(1);
    let vw = if rect.viewport_width.is_finite() && rect.viewport_width > 1.0 {
        rect.viewport_width
    } else {
        fallback_logical_w.max(1.0)
    };
    let vh = if rect.viewport_height.is_finite() && rect.viewport_height > 1.0 {
        rect.viewport_height
    } else {
        fallback_logical_h.max(1.0)
    };
    let sx = win_w as f64 / vw;
    let sy = win_h as f64 / vh;

    let safe = |v: f64| if v.is_finite() { v } else { 0.0 };
    let x = (safe(rect.x) * sx).round() as i32;
    let y = (safe(rect.y) * sy).round() as i32;
    let width = (safe(rect.width) * sx).round() as i32;
    let height = (safe(rect.height) * sy).round() as i32;

    let intersects = rect.visible
        && width >= 2
        && height >= 2
        && x < win_w
        && y < win_h
        && (x.saturating_add(width)) > 0
        && (y.saturating_add(height)) > 0;

    let is_full_surface = intersects
        && x.abs() <= 1
        && y.abs() <= 1
        && (width - win_w).abs() <= 1
        && (height - win_h).abs() <= 1;

    PhysicalViewport {
        x,
        y,
        width,
        height,
        win_w,
        win_h,
        intersects,
        is_full_surface,
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LogicalViewport {
    pub x: f64,
    pub y_top: f64,
    pub y_view: f64,
    pub width: f64,
    pub height: f64,
    pub parent_w: f64,
    pub parent_h: f64,
    pub intersects: bool,
    pub is_full_surface: bool,
}

/// Map a DOM top-left logical `EmbeddedViewportRect` into AppKit `NSView` logical coordinates
/// (bottom-left origin when `is_flipped == false`, top-left origin when `is_flipped == true`).
pub fn compute_logical_viewport(
    rect: EmbeddedViewportRect,
    parent_w: f64,
    parent_h: f64,
    is_flipped: bool,
) -> LogicalViewport {
    let pw = if parent_w.is_finite() {
        parent_w.max(1.0)
    } else {
        1.0
    };
    let ph = if parent_h.is_finite() {
        parent_h.max(1.0)
    } else {
        1.0
    };
    let vw = if rect.viewport_width.is_finite() && rect.viewport_width > 1.0 {
        rect.viewport_width
    } else {
        pw
    };
    let vh = if rect.viewport_height.is_finite() && rect.viewport_height > 1.0 {
        rect.viewport_height
    } else {
        ph
    };
    let sx = pw / vw;
    let sy = ph / vh;

    let safe = |v: f64| if v.is_finite() { v } else { 0.0 };
    let x = safe(rect.x) * sx;
    let y_top = safe(rect.y) * sy;
    let width = safe(rect.width) * sx;
    let height = safe(rect.height) * sy;
    let y_view = if is_flipped {
        y_top
    } else {
        ph - (y_top + height)
    };

    let intersects = rect.visible
        && width >= 2.0
        && height >= 2.0
        && x < pw
        && y_top < ph
        && (x + width) > 0.0
        && (y_top + height) > 0.0;

    let is_full_surface = intersects
        && x.abs() <= 1.0
        && y_top.abs() <= 1.0
        && (width - pw).abs() <= 1.0
        && (height - ph).abs() <= 1.0;

    LogicalViewport {
        x,
        y_top,
        y_view,
        width,
        height,
        parent_w: pw,
        parent_h: ph,
        intersects,
        is_full_surface,
    }
}

/// Clamp offscreen/swapchain video dimensions to `[1, max_dim.clamp(512, 4096)]`.
pub fn clamped_surface_size(w: i32, h: i32, max_tex_size: i32) -> (i32, i32) {
    let max_dim = max_tex_size.clamp(512, MAX_VIDEO_SURFACE_DIM);
    (w.clamp(1, max_dim), h.clamp(1, max_dim))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{align_of, size_of};

    #[test]
    fn libmpv_abi_layouts_and_constants_match_headers() {
        assert_eq!(MPV_EVENT_SHUTDOWN, 1);
        assert_eq!(MPV_ERROR_INVALID_PARAMETER, -4);
        assert_eq!(MPV_ERROR_UNSUPPORTED, -18);
        assert_eq!(MPV_ERROR_NOT_IMPLEMENTED, -19);

        assert_eq!(MPV_RENDER_PARAM_INVALID, 0);
        assert_eq!(MPV_RENDER_PARAM_API_TYPE, 1);
        assert_eq!(MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, 2);
        assert_eq!(MPV_RENDER_PARAM_OPENGL_FBO, 3);
        assert_eq!(MPV_RENDER_PARAM_FLIP_Y, 4);
        assert_eq!(MPV_RENDER_PARAM_X11_DISPLAY, 8);
        assert_eq!(MPV_RENDER_PARAM_WL_DISPLAY, 9);
        assert_eq!(MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, 12);
        assert_eq!(MPV_RENDER_PARAM_SKIP_RENDERING, 13);
        assert_eq!(MPV_RENDER_PARAM_D3D11_INIT_PARAMS, 21);
        assert_eq!(MPV_RENDER_PARAM_D3D11_FBO, 22);
        assert_eq!(MPV_RENDER_UPDATE_FRAME, 1);

        assert_eq!(size_of::<MpvOpenGlFbo>(), 4 * size_of::<c_int>());
        assert_eq!(size_of::<MpvD3d11InitParams>(), size_of::<*mut c_void>());
        assert_eq!(size_of::<MpvD3d11Fbo>(), size_of::<*mut c_void>());
        assert_eq!(
            size_of::<MpvOpenGlInitParams>(),
            2 * size_of::<*mut c_void>()
        );
        assert!(size_of::<MpvRenderParam>() >= size_of::<c_int>() + size_of::<*mut c_void>());
        assert_eq!(align_of::<MpvRenderParam>(), align_of::<*mut c_void>());
        assert_eq!(size_of::<MpvEvent>(), 24);

        assert!(is_render_api_unsupported_error(MPV_ERROR_NOT_IMPLEMENTED));
        assert!(is_render_api_unsupported_error(MPV_ERROR_UNSUPPORTED));
        assert!(is_render_api_unsupported_error(MPV_ERROR_INVALID_PARAMETER));
        assert!(!is_render_api_unsupported_error(-1));
        assert!(!is_render_api_unsupported_error(0));
    }

    #[test]
    fn physical_viewport_scales_fractional_dpi_and_detects_fullscreen() {
        // 150% DPI scaling: 1280x720 CSS viewport -> 1920x1080 physical client area
        let rect = EmbeddedViewportRect {
            x: 100.0,
            y: 50.0,
            width: 800.0,
            height: 450.0,
            viewport_width: 1280.0,
            viewport_height: 720.0,
            visible: true,
        };
        let vp = compute_physical_viewport(rect, 1920, 1080, 1280.0, 720.0);
        assert_eq!((vp.x, vp.y, vp.width, vp.height), (150, 75, 1200, 675));
        assert!(vp.intersects);
        assert!(!vp.is_full_surface);

        // Fullscreen with ±1px fractional rounding tolerance
        let fs = EmbeddedViewportRect {
            x: 0.5,
            y: 0.0,
            width: 1279.5,
            height: 720.0,
            viewport_width: 1280.0,
            viewport_height: 720.0,
            visible: true,
        };
        let fs_vp = compute_physical_viewport(fs, 1920, 1080, 1280.0, 720.0);
        assert!(fs_vp.intersects);
        assert!(fs_vp.is_full_surface);

        // Scrolled completely off top
        let off = EmbeddedViewportRect {
            y: -500.0,
            height: 450.0,
            ..rect
        };
        assert!(!compute_physical_viewport(off, 1920, 1080, 1280.0, 720.0).intersects);

        // Hidden explicitly
        let hidden = EmbeddedViewportRect {
            visible: false,
            ..rect
        };
        assert!(!compute_physical_viewport(hidden, 1920, 1080, 1280.0, 720.0).intersects);

        // Partially scrolled off top remains intersecting with negative y preserved
        let partial = EmbeddedViewportRect {
            y: -100.0,
            height: 450.0,
            ..rect
        };
        let p_vp = compute_physical_viewport(partial, 1920, 1080, 1280.0, 720.0);
        assert!(p_vp.intersects);
        assert_eq!(p_vp.y, -150);
        assert_eq!(p_vp.height, 675);
    }

    #[test]
    fn logical_viewport_converts_cocoa_y_axis_correctly() {
        let rect = EmbeddedViewportRect {
            x: 200.0,
            y: 60.0,
            width: 800.0,
            height: 450.0,
            viewport_width: 1200.0,
            viewport_height: 800.0,
            visible: true,
        };
        // Non-flipped AppKit (origin at bottom-left): y_view = 800 - (60 + 450) = 290
        let cocoa = compute_logical_viewport(rect, 1200.0, 800.0, false);
        assert!(cocoa.intersects);
        assert!(!cocoa.is_full_surface);
        assert!((cocoa.x - 200.0).abs() < 1e-6);
        assert!((cocoa.y_top - 60.0).abs() < 1e-6);
        assert!((cocoa.y_view - 290.0).abs() < 1e-6);

        // Flipped AppKit (origin at top-left)
        let flipped = compute_logical_viewport(rect, 1200.0, 800.0, true);
        assert!((flipped.y_view - 60.0).abs() < 1e-6);

        // Page zoom / differing parent size scales proportionally
        let zoomed = compute_logical_viewport(rect, 600.0, 400.0, false);
        assert!((zoomed.x - 100.0).abs() < 1e-6);
        assert!((zoomed.width - 400.0).abs() < 1e-6);
        assert!((zoomed.height - 225.0).abs() < 1e-6);
        assert!((zoomed.y_view - 145.0).abs() < 1e-6);
    }

    #[test]
    fn clamping_and_color_helpers_handle_edge_values() {
        assert_eq!(clamped_surface_size(0, -10, 16384), (1, 1));
        assert_eq!(clamped_surface_size(6000, 3000, 16384), (4096, 3000));
        assert_eq!(clamped_surface_size(2000, 1500, 1024), (1024, 1024));
        assert_eq!(clamped_surface_size(800, 600, 128), (512, 512));

        assert_eq!(rgb_to_u8(f64::NAN, -0.5, 2.0), (0, 0, 255));
        assert_eq!(rgb_to_u8(f64::INFINITY, 0.5, 0.0), (0, 128, 0));
        assert_eq!(
            rgb_to_u8(248.0 / 255.0, 250.0 / 255.0, 252.0 / 255.0),
            (248, 250, 252)
        );
    }

    #[test]
    fn candidate_discovery_preserves_order_and_deduplicates() {
        let dir = tempfile::tempdir().unwrap();
        let bundled = dir.path().join("bundled");
        let system = dir.path().join("system");
        std::fs::create_dir_all(&bundled).unwrap();
        std::fs::create_dir_all(&system).unwrap();

        let p1 = bundled.join("libmpv-2.dll");
        let p2 = system.join("mpv-2.dll");
        std::fs::write(&p1, b"").unwrap();
        std::fs::write(&p2, b"").unwrap();

        let found = collect_existing_lib_candidates(
            &[bundled.clone(), bundled, system],
            &["libmpv-2.dll", "mpv-2.dll"],
        );
        assert_eq!(found, vec![p1, p2]);
    }
}
