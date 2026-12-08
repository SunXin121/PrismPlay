use crate::error::{AppError, AppResult};
use crate::models::EmbeddedViewportRect;
use std::path::PathBuf;
use tauri::WebviewWindow;

/// Recommended low-memory, high-compatibility 4K streaming cache limits for embedded libmpv.
pub const RECOMMENDED_VOD_CACHE_MIB: u32 = 36;
pub const RECOMMENDED_VOD_BACK_MIB: u32 = 8;
pub const RECOMMENDED_VOD_READAHEAD_SECS: u32 = 12;
pub const RECOMMENDED_LOCAL_CACHE_MIB: u32 = 12;
pub const RECOMMENDED_LOCAL_BACK_MIB: u32 = 4;
pub const RECOMMENDED_LOCAL_READAHEAD_SECS: u32 = 4;
pub const RECOMMENDED_LIVE_CACHE_MIB: u32 = 12;
pub const RECOMMENDED_LIVE_BACK_MIB: u32 = 2;
pub const RECOMMENDED_LIVE_READAHEAD_SECS: u32 = 4;

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    use libloading::Library;
    use parking_lot::Mutex as SyncMutex;
    use std::cell::RefCell;
    use std::ffi::{c_char, c_double, c_int, c_uint, c_ulong, c_void, CStr, CString};
    use std::path::Path;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::time::Duration;
    use tokio::sync::oneshot;
    use tracing::{debug, info, warn};
    use webkit2gtk::{
        CacheModel, MemoryPressureSettings, SettingsExt, WebContextExt, WebViewExt,
        WebsiteDataManager,
    };

    // ─── libmpv C ABI definitions (libmpv.so.2) ──────────────────────────────

    enum MpvHandle {}
    enum MpvRenderContext {}

    const MPV_EVENT_SHUTDOWN: c_int = 1;

    const MPV_RENDER_PARAM_INVALID: c_int = 0;
    const MPV_RENDER_PARAM_API_TYPE: c_int = 1;
    const MPV_RENDER_PARAM_OPENGL_INIT_PARAMS: c_int = 2;
    const MPV_RENDER_PARAM_OPENGL_FBO: c_int = 3;
    const MPV_RENDER_PARAM_FLIP_Y: c_int = 4;
    const MPV_RENDER_PARAM_X11_DISPLAY: c_int = 8;
    const MPV_RENDER_PARAM_WL_DISPLAY: c_int = 9;
    const MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME: c_int = 12;
    const MPV_RENDER_PARAM_SKIP_RENDERING: c_int = 13;

    const MPV_RENDER_UPDATE_FRAME: u64 = 1 << 0;

    #[repr(C)]
    struct MpvEvent {
        event_id: c_int,
        error: c_int,
        reply_userdata: u64,
        data: *mut c_void,
    }

    #[repr(C)]
    struct MpvRenderParam {
        param_type: c_int,
        data: *mut c_void,
    }

    type GetProcAddrFn = unsafe extern "C" fn(ctx: *mut c_void, name: *const c_char) -> *mut c_void;
    type RenderUpdateFn = unsafe extern "C" fn(cb_ctx: *mut c_void);

    #[repr(C)]
    struct MpvOpenGlInitParams {
        get_proc_address: Option<GetProcAddrFn>,
        get_proc_address_ctx: *mut c_void,
    }

    #[repr(C)]
    struct MpvOpenGlFbo {
        fbo: c_int,
        w: c_int,
        h: c_int,
        internal_format: c_int,
    }

    struct LibMpv {
        _lib: Library,
        loaded_from: String,
        api_version: String,
        mpv_create: unsafe extern "C" fn() -> *mut MpvHandle,
        mpv_set_option_string:
            unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int,
        mpv_initialize: unsafe extern "C" fn(*mut MpvHandle) -> c_int,
        mpv_wait_event: unsafe extern "C" fn(*mut MpvHandle, c_double) -> *mut MpvEvent,
        mpv_wakeup: unsafe extern "C" fn(*mut MpvHandle),
        mpv_terminate_destroy: unsafe extern "C" fn(*mut MpvHandle),
        mpv_error_string: unsafe extern "C" fn(c_int) -> *const c_char,
        mpv_render_context_create: unsafe extern "C" fn(
            *mut *mut MpvRenderContext,
            *mut MpvHandle,
            *mut MpvRenderParam,
        ) -> c_int,
        mpv_render_context_set_update_callback:
            unsafe extern "C" fn(*mut MpvRenderContext, Option<RenderUpdateFn>, *mut c_void),
        mpv_render_context_update: unsafe extern "C" fn(*mut MpvRenderContext) -> u64,
        mpv_render_context_render:
            unsafe extern "C" fn(*mut MpvRenderContext, *mut MpvRenderParam) -> c_int,
        mpv_render_context_report_swap: unsafe extern "C" fn(*mut MpvRenderContext),
        mpv_render_context_free: unsafe extern "C" fn(*mut MpvRenderContext),
    }

    // SAFETY: libmpv function pointers live as long as `_lib` and are thread-safe to invoke per libmpv docs.
    unsafe impl Send for LibMpv {}
    unsafe impl Sync for LibMpv {}

    fn collect_bundled_linux_candidates(resource_dir: Option<&Path>) -> Vec<PathBuf> {
        let sonames = ["libmpv.so.2", "libmpv.so.1", "libmpv.so"];
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(res) = resource_dir {
            dirs.push(res.join("mpv"));
            dirs.push(res.join("lib"));
            dirs.push(res.to_path_buf());
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                dirs.push(exe_dir.join("mpv"));
                dirs.push(exe_dir.join("resources").join("mpv"));
                dirs.push(exe_dir.join("lib").join("mpv"));
                dirs.push(exe_dir.join("lib"));
                if let Some(parent) = exe_dir.parent() {
                    dirs.push(parent.join("lib").join("PrismPlay").join("mpv"));
                    dirs.push(parent.join("lib").join("prismplay-desktop").join("mpv"));
                    dirs.push(parent.join("lib").join("mpv"));
                }
            }
        }
        if let Ok(appdir) = std::env::var("APPDIR") {
            let base = PathBuf::from(appdir).join("usr").join("lib");
            dirs.push(base.join("PrismPlay").join("mpv"));
            dirs.push(base.join("prismplay-desktop").join("mpv"));
            dirs.push(base.join("mpv"));
            dirs.push(base);
        }

        let mut out = Vec::new();
        for dir in dirs {
            for name in sonames {
                let p = dir.join(name);
                if p.exists() && !out.contains(&p) {
                    out.push(p);
                }
            }
        }
        out
    }

    impl LibMpv {
        fn load(resource_dir: Option<&Path>) -> Result<Self, String> {
            let mut last_err = String::new();
            let mut loaded: Option<(Library, String)> = None;

            // 1. Prefer bundled libmpv packaged inside the installer (self-contained)
            for path in collect_bundled_linux_candidates(resource_dir) {
                match unsafe { Library::new(&path) } {
                    Ok(lib) => {
                        let label = path.to_string_lossy().to_string();
                        info!("[embedded-mpv] loaded bundled libmpv from {label}");
                        loaded = Some((lib, label));
                        break;
                    }
                    Err(e) => {
                        warn!("[embedded-mpv] bundled {} failed to load: {e}", path.display());
                        last_err = format!("{}: {e}", path.display());
                    }
                }
            }

            // 2. Fall back to system libmpv (e.g. during local dev before staging)
            if loaded.is_none() {
                for name in ["libmpv.so.2", "libmpv.so.1", "libmpv.so"] {
                    match unsafe { Library::new(name) } {
                        Ok(lib) => {
                            info!("[embedded-mpv] loaded system {name}");
                            loaded = Some((lib, name.to_string()));
                            break;
                        }
                        Err(e) => last_err = format!("{name}: {e}"),
                    }
                }
            }

            let (lib, loaded_from) = loaded.ok_or_else(|| {
                format!("未找到内置或系统 libmpv 播放内核（{last_err}）")
            })?;

            unsafe {
                macro_rules! sym {
                    ($name:literal) => {
                        *lib.get($name)
                            .map_err(|e| format!("libmpv 缺少符号 {}: {e}", String::from_utf8_lossy($name)))?
                    };
                }
                let api_version = lib
                    .get::<unsafe extern "C" fn() -> c_ulong>(b"mpv_client_api_version\0")
                    .ok()
                    .map(|f| {
                        let v = (*f)();
                        format!("内置 libmpv (API {}.{})", v >> 16, v & 0xffff)
                    })
                    .unwrap_or_else(|| "内置 libmpv".to_string());
                Ok(Self {
                    loaded_from,
                    api_version,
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

        fn err_str(&self, code: c_int) -> String {
            unsafe {
                let p = (self.mpv_error_string)(code);
                if p.is_null() {
                    format!("mpv error {code}")
                } else {
                    CStr::from_ptr(p).to_string_lossy().into_owned()
                }
            }
        }
    }

    // ─── Dynamic OpenGL / Epoxy loader ───────────────────────────────────────

    const GL_FRAMEBUFFER_BINDING: c_uint = 0x8CA6;
    const GL_FRAMEBUFFER: c_uint = 0x8D40;
    const GL_READ_FRAMEBUFFER: c_uint = 0x8CA8;
    const GL_DRAW_FRAMEBUFFER: c_uint = 0x8CA9;
    const GL_COLOR_ATTACHMENT0: c_uint = 0x8CE0;
    const GL_FRAMEBUFFER_COMPLETE: c_uint = 0x8CD5;
    const GL_TEXTURE_2D: c_uint = 0x0DE1;
    const GL_TEXTURE_MIN_FILTER: c_uint = 0x2801;
    const GL_TEXTURE_MAG_FILTER: c_uint = 0x2800;
    const GL_TEXTURE_WRAP_S: c_uint = 0x2802;
    const GL_TEXTURE_WRAP_T: c_uint = 0x2803;
    const GL_LINEAR: c_int = 0x2601;
    const GL_NEAREST: c_uint = 0x2600;
    const GL_CLAMP_TO_EDGE: c_int = 0x812F;
    const GL_RGBA: c_uint = 0x1908;
    const GL_RGBA8: c_int = 0x8058;
    const GL_UNSIGNED_BYTE: c_uint = 0x1401;
    const GL_COLOR_BUFFER_BIT: c_uint = 0x00004000;
    const GL_SCISSOR_TEST: c_uint = 0x0C11;
    const GL_BLEND: c_uint = 0x0BE2;
    const GL_DEPTH_TEST: c_uint = 0x0B71;
    const GL_MAX_TEXTURE_SIZE: c_uint = 0x0D33;
    const GL_VENDOR: c_uint = 0x1F00;

    type ProcResolver = unsafe extern "C" fn(*const c_char) -> *mut c_void;

    struct GlLoader {
        _egl: Option<Library>,
        _gl: Option<Library>,
        _gles: Option<Library>,
        egl_get: Option<ProcResolver>,
        glx_get: Option<ProcResolver>,
    }

    unsafe impl Send for GlLoader {}
    unsafe impl Sync for GlLoader {}

    fn global_gl_loader() -> &'static GlLoader {
        static LOADER: OnceLock<GlLoader> = OnceLock::new();
        LOADER.get_or_init(|| unsafe {
            let egl = Library::new("libEGL.so.1")
                .or_else(|_| Library::new("libEGL.so"))
                .ok();
            let egl_get = egl
                .as_ref()
                .and_then(|l| l.get::<ProcResolver>(b"eglGetProcAddress\0").ok())
                .map(|s| *s);

            let gl = Library::new("libGL.so.1")
                .or_else(|_| Library::new("libGL.so"))
                .ok();
            let gles = Library::new("libGLESv2.so.2")
                .or_else(|_| Library::new("libGLESv2.so"))
                .ok();

            let glx_get = gl
                .as_ref()
                .and_then(|l| {
                    l.get::<ProcResolver>(b"glXGetProcAddressARB\0")
                        .or_else(|_| l.get::<ProcResolver>(b"glXGetProcAddress\0"))
                        .ok()
                })
                .map(|s| *s)
                .or_else(|| {
                    let p = libc::dlsym(
                        libc::RTLD_DEFAULT,
                        b"glXGetProcAddressARB\0".as_ptr() as *const c_char,
                    );
                    if p.is_null() {
                        None
                    } else {
                        Some(std::mem::transmute::<*mut c_void, ProcResolver>(p))
                    }
                });

            GlLoader {
                _egl: egl,
                _gl: gl,
                _gles: gles,
                egl_get,
                glx_get,
            }
        })
    }

    unsafe extern "C" fn resolve_gl_proc(_ctx: *mut c_void, name: *const c_char) -> *mut c_void {
        if name.is_null() {
            return ptr::null_mut();
        }
        let loader = global_gl_loader();
        if let Some(f) = loader.egl_get {
            let p = f(name);
            if !p.is_null() {
                return p;
            }
        }
        if let Some(f) = loader.glx_get {
            let p = f(name);
            if !p.is_null() {
                return p;
            }
        }
        let bytes = CStr::from_ptr(name).to_bytes_with_nul();
        if let Some(ref gl) = loader._gl {
            if let Ok(sym) = gl.get::<unsafe extern "C" fn()>(bytes) {
                return *sym as *mut c_void;
            }
        }
        if let Some(ref gles) = loader._gles {
            if let Ok(sym) = gles.get::<unsafe extern "C" fn()>(bytes) {
                return *sym as *mut c_void;
            }
        }
        libc::dlsym(libc::RTLD_DEFAULT, name)
    }

    struct GlFns {
        get_integerv: unsafe extern "C" fn(c_uint, *mut c_int),
        bind_framebuffer: unsafe extern "C" fn(c_uint, c_uint),
        gen_framebuffers: unsafe extern "C" fn(c_int, *mut c_uint),
        delete_framebuffers: unsafe extern "C" fn(c_int, *const c_uint),
        gen_textures: unsafe extern "C" fn(c_int, *mut c_uint),
        delete_textures: unsafe extern "C" fn(c_int, *const c_uint),
        bind_texture: unsafe extern "C" fn(c_uint, c_uint),
        tex_image_2d: unsafe extern "C" fn(
            c_uint,
            c_int,
            c_int,
            c_int,
            c_int,
            c_int,
            c_uint,
            c_uint,
            *const c_void,
        ),
        tex_parameteri: unsafe extern "C" fn(c_uint, c_uint, c_int),
        framebuffer_texture_2d: unsafe extern "C" fn(c_uint, c_uint, c_uint, c_uint, c_int),
        check_framebuffer_status: unsafe extern "C" fn(c_uint) -> c_uint,
        blit_framebuffer: unsafe extern "C" fn(
            c_int,
            c_int,
            c_int,
            c_int,
            c_int,
            c_int,
            c_int,
            c_int,
            c_uint,
            c_uint,
        ),
        clear_color: unsafe extern "C" fn(f32, f32, f32, f32),
        clear: unsafe extern "C" fn(c_uint),
        enable: unsafe extern "C" fn(c_uint),
        disable: unsafe extern "C" fn(c_uint),
        scissor: unsafe extern "C" fn(c_int, c_int, c_int, c_int),
    }

    impl GlFns {
        unsafe fn load() -> Result<Self, String> {
            macro_rules! load_fn {
                ($name:literal, $ty:ty) => {{
                    let p = resolve_gl_proc(ptr::null_mut(), $name.as_ptr() as *const c_char);
                    if p.is_null() {
                        return Err(format!("无法解析 OpenGL 函数 {}", String::from_utf8_lossy($name)));
                    }
                    std::mem::transmute::<*mut c_void, $ty>(p)
                }};
            }
            Ok(Self {
                get_integerv: load_fn!(b"glGetIntegerv\0", unsafe extern "C" fn(c_uint, *mut c_int)),
                bind_framebuffer: load_fn!(b"glBindFramebuffer\0", unsafe extern "C" fn(c_uint, c_uint)),
                gen_framebuffers: load_fn!(b"glGenFramebuffers\0", unsafe extern "C" fn(c_int, *mut c_uint)),
                delete_framebuffers: load_fn!(b"glDeleteFramebuffers\0", unsafe extern "C" fn(c_int, *const c_uint)),
                gen_textures: load_fn!(b"glGenTextures\0", unsafe extern "C" fn(c_int, *mut c_uint)),
                delete_textures: load_fn!(b"glDeleteTextures\0", unsafe extern "C" fn(c_int, *const c_uint)),
                bind_texture: load_fn!(b"glBindTexture\0", unsafe extern "C" fn(c_uint, c_uint)),
                tex_image_2d: load_fn!(
                    b"glTexImage2D\0",
                    unsafe extern "C" fn(c_uint, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint, *const c_void)
                ),
                tex_parameteri: load_fn!(b"glTexParameteri\0", unsafe extern "C" fn(c_uint, c_uint, c_int)),
                framebuffer_texture_2d: load_fn!(
                    b"glFramebufferTexture2D\0",
                    unsafe extern "C" fn(c_uint, c_uint, c_uint, c_uint, c_int)
                ),
                check_framebuffer_status: load_fn!(
                    b"glCheckFramebufferStatus\0",
                    unsafe extern "C" fn(c_uint) -> c_uint
                ),
                blit_framebuffer: load_fn!(
                    b"glBlitFramebuffer\0",
                    unsafe extern "C" fn(c_int, c_int, c_int, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint)
                ),
                clear_color: load_fn!(b"glClearColor\0", unsafe extern "C" fn(f32, f32, f32, f32)),
                clear: load_fn!(b"glClear\0", unsafe extern "C" fn(c_uint)),
                enable: load_fn!(b"glEnable\0", unsafe extern "C" fn(c_uint)),
                disable: load_fn!(b"glDisable\0", unsafe extern "C" fn(c_uint)),
                scissor: load_fn!(b"glScissor\0", unsafe extern "C" fn(c_int, c_int, c_int, c_int)),
            })
        }
    }

    // ─── Native display handle probe for hwdec zero-copy ─────────────────────

    enum NativeDisplay {
        Wayland(*mut c_void),
        X11(*mut c_void),
        None,
    }

    fn probe_native_display(widget: &gtk::GLArea) -> NativeDisplay {
        let display = widget.display();
        let type_name = display.type_().name();
        let raw_display: *mut gdk::ffi::GdkDisplay = display.to_glib_none().0;
        if raw_display.is_null() {
            return NativeDisplay::None;
        }
        unsafe {
            if type_name == "GdkWaylandDisplay" {
                let sym = libc::dlsym(
                    libc::RTLD_DEFAULT,
                    b"gdk_wayland_display_get_wl_display\0".as_ptr() as *const c_char,
                );
                if !sym.is_null() {
                    let f: unsafe extern "C" fn(*mut c_void) -> *mut c_void =
                        std::mem::transmute(sym);
                    let wl = f(raw_display as *mut c_void);
                    if !wl.is_null() {
                        return NativeDisplay::Wayland(wl);
                    }
                }
            } else if type_name == "GdkX11Display" {
                let sym = libc::dlsym(
                    libc::RTLD_DEFAULT,
                    b"gdk_x11_display_get_xdisplay\0".as_ptr() as *const c_char,
                );
                if !sym.is_null() {
                    let f: unsafe extern "C" fn(*mut c_void) -> *mut c_void =
                        std::mem::transmute(sym);
                    let x11 = f(raw_display as *mut c_void);
                    if !x11.is_null() {
                        return NativeDisplay::X11(x11);
                    }
                }
            }
        }
        NativeDisplay::None
    }

    // ─── GTK main-thread UI & OpenGL state ───────────────────────────────────

    struct UpdateSignal {
        queued: Arc<AtomicBool>,
    }

    unsafe extern "C" fn on_mpv_render_update(cb_ctx: *mut c_void) {
        if cb_ctx.is_null() {
            return;
        }
        let _ = std::panic::catch_unwind(|| {
            let sig = &*(cb_ctx as *const UpdateSignal);
            schedule_gl_render(&sig.queued);
        });
    }

    fn schedule_gl_render(queued: &Arc<AtomicBool>) {
        if queued
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            let q = queued.clone();
            // Always defer via idle_add_once (NEVER MainContext::invoke, which executes
            // synchronously when called on the GTK main thread, e.g. from libmpv's
            // mpv_render_context_set_update_callback while GTK_UI is already mutably borrowed).
            glib::idle_add_once(move || {
                q.store(false, Ordering::Release);
                GTK_UI.with(|cell| {
                    if let Ok(borrow) = cell.try_borrow() {
                        if let Some(ui) = borrow.as_ref() {
                            if ui.gl_area.is_realized() && ui.gl_area.is_visible() {
                                ui.gl_area.queue_render();
                            }
                        }
                    } else {
                        schedule_gl_render(&q);
                    }
                });
            });
        }
    }

    static IDLE_BG_RGB: OnceLock<SyncMutex<(f64, f64, f64)>> = OnceLock::new();

    fn idle_bg_store() -> &'static SyncMutex<(f64, f64, f64)> {
        IDLE_BG_RGB.get_or_init(|| SyncMutex::new((5.0 / 255.0, 8.0 / 255.0, 13.0 / 255.0)))
    }

    fn idle_bg_rgba() -> gdk::RGBA {
        let (r, g, b) = *idle_bg_store().lock();
        gdk::RGBA::new(r, g, b, 1.0)
    }

    /// Update the opaque fallback color used by WebKitWebView whenever embedded video is idle.
    /// Prevents bright/light themes from flashing or exposing stark black backing regions.
    pub fn set_webview_idle_background(r: f64, g: f64, b: f64) {
        let clamp = |v: f64| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
        let rgb = (clamp(r), clamp(g), clamp(b));
        *idle_bg_store().lock() = rgb;

        let apply = move || {
            let rgba = gdk::RGBA::new(rgb.0, rgb.1, rgb.2, 1.0);
            GTK_UI.with(|cell| {
                if let Ok(borrow) = cell.try_borrow() {
                    if let Some(ui) = borrow.as_ref() {
                        if ui.render_ctx.is_null() && !ui.gl_area.is_visible() {
                            ui.webview.set_background_color(&rgba);
                            ui.webview.queue_draw();
                        }
                    }
                }
            });
        };

        if glib::MainContext::default().is_owner() {
            apply();
        } else {
            glib::idle_add_once(apply);
        }
    }

    /// Dynamically disable WebKitGTK 2.52+/2.54+ Skia damage-driven partial compositing flags
    /// (`dlsym` keeps binary compatibility with older WebKitGTK releases < 2.42).
    /// Avoids stale/black unrepainted horizontal bands on NVIDIA + Wayland without disabling
    /// DMA-BUF or breaking transparent WebView punch-through for embedded GtkGLArea video.
    fn disable_webkit_damage_compositing(settings: &webkit2gtk::Settings) {
        if matches!(
            std::env::var("PRISMPLAY_KEEP_WEBKIT_DAMAGE").as_deref(),
            Ok("1") | Ok("true")
        ) {
            return;
        }

        type GetAllFeaturesFn = unsafe extern "C" fn() -> *mut c_void;
        type FeatureListLenFn = unsafe extern "C" fn(*mut c_void) -> usize;
        type FeatureListGetFn = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
        type FeatureListUnrefFn = unsafe extern "C" fn(*mut c_void);
        type FeatureGetIdentFn = unsafe extern "C" fn(*mut c_void) -> *const c_char;
        type SetFeatureEnabledFn = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int);

        unsafe {
            let resolve = |name: &[u8]| libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr() as *const c_char);
            let p_all = resolve(b"webkit_settings_get_all_features\0");
            let p_len = resolve(b"webkit_feature_list_get_length\0");
            let p_get = resolve(b"webkit_feature_list_get\0");
            let p_unref = resolve(b"webkit_feature_list_unref\0");
            let p_ident = resolve(b"webkit_feature_get_identifier\0");
            let p_set = resolve(b"webkit_settings_set_feature_enabled\0");

            if p_all.is_null()
                || p_len.is_null()
                || p_get.is_null()
                || p_unref.is_null()
                || p_ident.is_null()
                || p_set.is_null()
            {
                return;
            }

            let get_all: GetAllFeaturesFn = std::mem::transmute(p_all);
            let list_len: FeatureListLenFn = std::mem::transmute(p_len);
            let list_get: FeatureListGetFn = std::mem::transmute(p_get);
            let list_unref: FeatureListUnrefFn = std::mem::transmute(p_unref);
            let feat_ident: FeatureGetIdentFn = std::mem::transmute(p_ident);
            let set_enabled: SetFeatureEnabledFn = std::mem::transmute(p_set);

            let list = get_all();
            if list.is_null() {
                return;
            }

            // Keep `UseSkiaForComposition` enabled so WebKitGTK 2.54 composites polygon(evenodd)
            // video cutouts, backdrop blur, and DanmakuCanvas natively via Skia without stencil/swapchain white-outs.
            let targets = [
                "UseDamagingInformationForCompositing",
                "PropagateDamagingInformation",
                "UnifyDamagedRegions",
            ];
            let mut disabled: Vec<&str> = Vec::new();
            let raw_settings: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
            let settings_ptr = raw_settings as *mut c_void;
            let count = list_len(list);

            for idx in 0..count {
                let feat = list_get(list, idx);
                if feat.is_null() {
                    continue;
                }
                let ident_ptr = feat_ident(feat);
                if ident_ptr.is_null() {
                    continue;
                }
                let Ok(ident) = CStr::from_ptr(ident_ptr).to_str() else {
                    continue;
                };
                if let Some(&matched) = targets.iter().find(|&&t| t == ident) {
                    set_enabled(settings_ptr, feat, 0);
                    disabled.push(matched);
                }
            }

            list_unref(list);
            if !disabled.is_empty() {
                info!(
                    "[webkit] disabled Skia partial-damage compositing features: {}",
                    disabled.join(", ")
                );
            }
        }
    }

    struct GtkEmbedUi {
        gl_area: gtk::GLArea,
        webview: webkit2gtk::WebView,
        viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
        lib: Option<Arc<LibMpv>>,
        gl_fns: Option<GlFns>,
        gl_error: Option<String>,
        max_tex_size: c_int,
        is_nvidia_gl: bool,
        render_ctx: *mut MpvRenderContext,
        update_cb_raw: *const UpdateSignal,
        video_fbo: c_uint,
        video_tex: c_uint,
        video_w: c_int,
        video_h: c_int,
        has_frame: bool,
    }

    impl GtkEmbedUi {
        fn free_video_fbo(&mut self) {
            if let Some(ref gl) = self.gl_fns {
                unsafe {
                    if self.video_fbo != 0 {
                        (gl.delete_framebuffers)(1, &self.video_fbo);
                        self.video_fbo = 0;
                    }
                    if self.video_tex != 0 {
                        (gl.delete_textures)(1, &self.video_tex);
                        self.video_tex = 0;
                    }
                }
            }
            self.video_w = 0;
            self.video_h = 0;
            self.has_frame = false;
        }

        fn ensure_video_fbo(&mut self, w: c_int, h: c_int) -> Result<bool, String> {
            // Cap offscreen video texture at 4K (4096px) to avoid runaway VRAM spikes on layout glitches
            let max_dim = self.max_tex_size.clamp(512, 4096);
            let tw = w.clamp(1, max_dim);
            let th = h.clamp(1, max_dim);
            if self.video_fbo != 0 && self.video_w == tw && self.video_h == th {
                return Ok(false);
            }
            self.free_video_fbo();
            let gl = self
                .gl_fns
                .as_ref()
                .ok_or_else(|| "OpenGL 函数未初始化".to_string())?;
            unsafe {
                let mut fbo: c_uint = 0;
                let mut tex: c_uint = 0;
                (gl.gen_framebuffers)(1, &mut fbo);
                (gl.gen_textures)(1, &mut tex);
                (gl.bind_texture)(GL_TEXTURE_2D, tex);
                (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
                (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
                (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
                (gl.tex_parameteri)(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
                (gl.tex_image_2d)(
                    GL_TEXTURE_2D,
                    0,
                    GL_RGBA8,
                    tw,
                    th,
                    0,
                    GL_RGBA,
                    GL_UNSIGNED_BYTE,
                    ptr::null(),
                );
                (gl.bind_framebuffer)(GL_FRAMEBUFFER, fbo);
                (gl.framebuffer_texture_2d)(
                    GL_FRAMEBUFFER,
                    GL_COLOR_ATTACHMENT0,
                    GL_TEXTURE_2D,
                    tex,
                    0,
                );
                let status = (gl.check_framebuffer_status)(GL_FRAMEBUFFER);
                (gl.bind_texture)(GL_TEXTURE_2D, 0);
                if status != GL_FRAMEBUFFER_COMPLETE {
                    (gl.delete_framebuffers)(1, &fbo);
                    (gl.delete_textures)(1, &tex);
                    return Err(format!("离屏 FBO 不完整 (0x{status:x})"));
                }
                self.video_fbo = fbo;
                self.video_tex = tex;
                self.video_w = tw;
                self.video_h = th;
                self.has_frame = false;
            }
            Ok(true)
        }

        fn detach_render_context(&mut self, release_surface: bool) {
            if self.gl_area.is_realized() {
                self.gl_area.make_current();
            }
            if !self.render_ctx.is_null() {
                if let Some(ref lib) = self.lib {
                    unsafe {
                        (lib.mpv_render_context_set_update_callback)(
                            self.render_ctx,
                            None,
                            ptr::null_mut(),
                        );
                        (lib.mpv_render_context_free)(self.render_ctx);
                    }
                }
                self.render_ctx = ptr::null_mut();
            }
            if !self.update_cb_raw.is_null() {
                unsafe {
                    drop(Arc::from_raw(self.update_cb_raw));
                }
                self.update_cb_raw = ptr::null();
            }
            self.free_video_fbo();
            if release_surface {
                // Hide GtkGLArea and restore opaque theme-matched WebView compositing while idle
                // to save VRAM/GPU passes and avoid stale black regions after leaving playback.
                self.gl_area.hide();
                self.webview.set_background_color(&idle_bg_rgba());
                self.webview.queue_draw();
            }
        }

        fn ensure_gl_initialized(&mut self) -> Result<(), String> {
            if !self.gl_area.is_visible() {
                self.gl_area.show();
            }
            if !self.gl_area.is_realized() {
                self.gl_area.realize();
            }
            self.gl_area.make_current();
            if let Some(err) = self.gl_area.error() {
                let msg = format!("GtkGLArea 上下文初始化失败: {err}");
                self.gl_error = Some(msg.clone());
                return Err(msg);
            }
            if self.gl_fns.is_none() {
                match unsafe { GlFns::load() } {
                    Ok(fns) => {
                        let mut max_sz: c_int = 4096;
                        unsafe {
                            (fns.get_integerv)(GL_MAX_TEXTURE_SIZE, &mut max_sz);
                            let get_str_ptr = resolve_gl_proc(
                                ptr::null_mut(),
                                b"glGetString\0".as_ptr() as *const c_char,
                            );
                            if !get_str_ptr.is_null() {
                                let get_string: unsafe extern "C" fn(c_uint) -> *const c_char =
                                    std::mem::transmute(get_str_ptr);
                                let vp = get_string(GL_VENDOR);
                                if !vp.is_null() {
                                    let vendor = CStr::from_ptr(vp).to_string_lossy();
                                    self.is_nvidia_gl =
                                        vendor.to_ascii_lowercase().contains("nvidia");
                                    info!(
                                        "[embedded-mpv] OpenGL vendor: {vendor} (nvidia={})",
                                        self.is_nvidia_gl
                                    );
                                }
                            }
                        }
                        self.max_tex_size = max_sz.max(2048);
                        self.gl_fns = Some(fns);
                        self.gl_error = None;
                    }
                    Err(e) => {
                        self.gl_error = Some(e.clone());
                        return Err(e);
                    }
                }
            }
            Ok(())
        }

        fn attach_render_context(
            &mut self,
            lib: Arc<LibMpv>,
            mpv_handle: *mut MpvHandle,
            queued: Arc<AtomicBool>,
        ) -> Result<(), String> {
            self.detach_render_context(false);
            self.gl_area.show();
            if let Err(e) = self.ensure_gl_initialized() {
                self.detach_render_context(true);
                return Err(e);
            }

            let api_type = b"opengl\0";
            let mut gl_init = MpvOpenGlInitParams {
                get_proc_address: Some(resolve_gl_proc),
                get_proc_address_ctx: ptr::null_mut(),
            };
            let native_display = probe_native_display(&self.gl_area);

            let mut params = vec![
                MpvRenderParam {
                    param_type: MPV_RENDER_PARAM_API_TYPE,
                    data: api_type.as_ptr() as *mut c_void,
                },
                MpvRenderParam {
                    param_type: MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
                    data: (&mut gl_init as *mut MpvOpenGlInitParams) as *mut c_void,
                },
            ];
            match native_display {
                NativeDisplay::Wayland(wl) => {
                    info!("[embedded-mpv] attaching Wayland wl_display for hwdec interop");
                    params.push(MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_WL_DISPLAY,
                        data: wl,
                    });
                }
                NativeDisplay::X11(x11) => {
                    info!("[embedded-mpv] attaching X11 Display for hwdec interop");
                    params.push(MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_X11_DISPLAY,
                        data: x11,
                    });
                }
                NativeDisplay::None => {
                    debug!("[embedded-mpv] no native wl/x11 display pointer exposed; using default GL hwdec");
                }
            }
            params.push(MpvRenderParam {
                param_type: MPV_RENDER_PARAM_INVALID,
                data: ptr::null_mut(),
            });

            let mut ctx: *mut MpvRenderContext = ptr::null_mut();
            let rc = unsafe {
                (lib.mpv_render_context_create)(&mut ctx, mpv_handle, params.as_mut_ptr())
            };
            if rc < 0 || ctx.is_null() {
                let err_msg = format!(
                    "创建 libmpv OpenGL 渲染上下文失败: {}",
                    lib.err_str(rc)
                );
                self.detach_render_context(true);
                return Err(err_msg);
            }

            let sig = Arc::new(UpdateSignal { queued });
            let sig_raw = Arc::into_raw(sig);
            unsafe {
                (lib.mpv_render_context_set_update_callback)(
                    ctx,
                    Some(on_mpv_render_update),
                    sig_raw as *mut c_void,
                );
            }

            self.lib = Some(lib);
            self.render_ctx = ctx;
            self.update_cb_raw = sig_raw;
            self.has_frame = false;
            // Enable alpha cutout on WebView once libmpv's OpenGL render context is ready
            self.webview
                .set_background_color(&gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
            self.webview.queue_draw();
            self.gl_area.queue_render();
            info!("[embedded-mpv] OpenGL render context attached (max_tex={})", self.max_tex_size);
            Ok(())
        }

        fn render_frame(&mut self) {
            if self.gl_fns.is_none() && self.ensure_gl_initialized().is_err() {
                return;
            }
            let Some(ref gl) = self.gl_fns else {
                return;
            };

            let mut gtk_fbo_signed: c_int = 0;
            unsafe {
                (gl.get_integerv)(GL_FRAMEBUFFER_BINDING, &mut gtk_fbo_signed);
            }
            let gtk_fbo = gtk_fbo_signed.max(0) as c_uint;

            let scale = self.gl_area.scale_factor().max(1);
            let win_pw = (self.gl_area.allocated_width() * scale).max(1);
            let win_ph = (self.gl_area.allocated_height() * scale).max(1);

            let rect = *self.viewport.lock();

            if self.render_ctx.is_null() {
                let (r, g, b) = *idle_bg_store().lock();
                unsafe {
                    (gl.bind_framebuffer)(GL_FRAMEBUFFER, gtk_fbo);
                    (gl.disable)(GL_SCISSOR_TEST);
                    (gl.clear_color)(r as f32, g as f32, b as f32, 1.0);
                    (gl.clear)(GL_COLOR_BUFFER_BIT);
                }
                return;
            }

            let Some(lib) = self.lib.clone() else {
                return;
            };
            let flags = unsafe { (lib.mpv_render_context_update)(self.render_ctx) };
            let has_new_frame = (flags & MPV_RENDER_UPDATE_FRAME) != 0;

            let vw = if rect.viewport_width > 1.0 {
                rect.viewport_width
            } else {
                self.gl_area.allocated_width().max(1) as f64
            };
            let vh = if rect.viewport_height > 1.0 {
                rect.viewport_height
            } else {
                self.gl_area.allocated_height().max(1) as f64
            };
            let sx = win_pw as f64 / vw;
            let sy = win_ph as f64 / vh;

            let px = (rect.x * sx).round() as c_int;
            let py = (rect.y * sy).round() as c_int;
            let pw = (rect.width * sx).round() as c_int;
            let ph = (rect.height * sy).round() as c_int;

            let intersects_window =
                rect.visible && pw >= 2 && ph >= 2 && px < win_pw && py < win_ph && (px + pw) > 0 && (py + ph) > 0;

            if !intersects_window {
                // Release offscreen video texture immediately while player is hidden / scrolled away
                self.free_video_fbo();
                if has_new_frame {
                    let mut skip: c_int = 1;
                    let mut params = [
                        MpvRenderParam {
                            param_type: MPV_RENDER_PARAM_SKIP_RENDERING,
                            data: (&mut skip as *mut c_int) as *mut c_void,
                        },
                        MpvRenderParam {
                            param_type: MPV_RENDER_PARAM_INVALID,
                            data: ptr::null_mut(),
                        },
                    ];
                    unsafe {
                        (lib.mpv_render_context_render)(self.render_ctx, params.as_mut_ptr());
                        (lib.mpv_render_context_report_swap)(self.render_ctx);
                    }
                }
                if let Some(ref gl) = self.gl_fns {
                    let (r, g, b) = *idle_bg_store().lock();
                    unsafe {
                        (gl.bind_framebuffer)(GL_FRAMEBUFFER, gtk_fbo);
                        (gl.disable)(GL_SCISSOR_TEST);
                        (gl.clear_color)(r as f32, g as f32, b as f32, 1.0);
                        (gl.clear)(GL_COLOR_BUFFER_BIT);
                    }
                }
                return;
            }

            // Fullscreen / web-fullscreen fast path: render directly into GTK's FBO to save a full-screen
            // RGBA8 VRAM texture (~16-33 MiB) and avoid an extra glBlitFramebuffer copy every frame.
            // Allow ±1px rounding tolerance for fractional DPI / half-pixel layout quantization.
            let is_full_surface = px.abs() <= 1
                && py.abs() <= 1
                && (pw - win_pw).abs() <= 1
                && (ph - win_ph).abs() <= 1;
            if is_full_surface {
                self.free_video_fbo();
                if let Some(ref gl) = self.gl_fns {
                    unsafe {
                        (gl.disable)(GL_SCISSOR_TEST);
                        (gl.disable)(GL_BLEND);
                        (gl.disable)(GL_DEPTH_TEST);
                    }
                }
                let mut fbo_param = MpvOpenGlFbo {
                    fbo: gtk_fbo as c_int,
                    w: win_pw,
                    h: win_ph,
                    internal_format: GL_RGBA8,
                };
                let mut flip_y: c_int = 1;
                let mut block: c_int = 0;
                let mut params = [
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_OPENGL_FBO,
                        data: (&mut fbo_param as *mut MpvOpenGlFbo) as *mut c_void,
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_FLIP_Y,
                        data: (&mut flip_y as *mut c_int) as *mut c_void,
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
                        data: (&mut block as *mut c_int) as *mut c_void,
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_INVALID,
                        data: ptr::null_mut(),
                    },
                ];
                unsafe {
                    (lib.mpv_render_context_render)(self.render_ctx, params.as_mut_ptr());
                    if has_new_frame {
                        (lib.mpv_render_context_report_swap)(self.render_ctx);
                    }
                }
                if let Some(ref gl) = self.gl_fns {
                    unsafe {
                        (gl.bind_framebuffer)(GL_FRAMEBUFFER, gtk_fbo);
                    }
                }
                self.has_frame = true;
                return;
            }

            // Never allocate an offscreen texture larger than the visible window backing store
            let resized = match self.ensure_video_fbo(pw.min(win_pw), ph.min(win_ph)) {
                Ok(r) => r,
                Err(e) => {
                    warn!("[embedded-mpv] {e}");
                    if let Some(ref gl) = self.gl_fns {
                        unsafe {
                            (gl.bind_framebuffer)(GL_FRAMEBUFFER, gtk_fbo);
                        }
                    }
                    return;
                }
            };

            let target_w = self.video_w;
            let target_h = self.video_h;
            let video_fbo = self.video_fbo;

            if has_new_frame || resized || !self.has_frame {
                if let Some(ref gl) = self.gl_fns {
                    unsafe {
                        (gl.disable)(GL_SCISSOR_TEST);
                        (gl.disable)(GL_BLEND);
                        (gl.disable)(GL_DEPTH_TEST);
                    }
                }
                let mut fbo_param = MpvOpenGlFbo {
                    fbo: video_fbo as c_int,
                    w: target_w,
                    h: target_h,
                    internal_format: GL_RGBA8,
                };
                let mut flip_y: c_int = 1;
                let mut block: c_int = 0;
                let mut params = [
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_OPENGL_FBO,
                        data: (&mut fbo_param as *mut MpvOpenGlFbo) as *mut c_void,
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_FLIP_Y,
                        data: (&mut flip_y as *mut c_int) as *mut c_void,
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
                        data: (&mut block as *mut c_int) as *mut c_void,
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_INVALID,
                        data: ptr::null_mut(),
                    },
                ];
                unsafe {
                    (lib.mpv_render_context_render)(self.render_ctx, params.as_mut_ptr());
                    if has_new_frame {
                        (lib.mpv_render_context_report_swap)(self.render_ctx);
                    }
                }
                self.has_frame = true;
            }

            if let Some(ref gl) = self.gl_fns {
                // OpenGL framebuffer origin is bottom-left; DOM rect origin is top-left
                let dst_x0 = px;
                let dst_x1 = px + pw;
                let dst_y0 = win_ph - (py + ph);
                let dst_y1 = win_ph - py;
                let filter = if target_w == pw && target_h == ph {
                    GL_NEAREST
                } else {
                    GL_LINEAR as c_uint
                };
                unsafe {
                    (gl.bind_framebuffer)(GL_FRAMEBUFFER, gtk_fbo);
                    (gl.disable)(GL_SCISSOR_TEST);
                    (gl.clear_color)(0.0, 0.0, 0.0, 1.0);
                    (gl.clear)(GL_COLOR_BUFFER_BIT);

                    (gl.enable)(GL_SCISSOR_TEST);
                    (gl.scissor)(0, 0, win_pw, win_ph);
                    (gl.bind_framebuffer)(GL_READ_FRAMEBUFFER, video_fbo);
                    (gl.bind_framebuffer)(GL_DRAW_FRAMEBUFFER, gtk_fbo);
                    (gl.blit_framebuffer)(
                        0,
                        0,
                        target_w,
                        target_h,
                        dst_x0,
                        dst_y0,
                        dst_x1,
                        dst_y1,
                        GL_COLOR_BUFFER_BIT,
                        filter,
                    );
                    (gl.disable)(GL_SCISSOR_TEST);
                    (gl.bind_framebuffer)(GL_FRAMEBUFFER, gtk_fbo);
                }
            }
        }
    }

    thread_local! {
        static GTK_UI: RefCell<Option<GtkEmbedUi>> = const { RefCell::new(None) };
    }

    struct EmbeddedInstance {
        handle_addr: usize,
        shutdown: Arc<AtomicBool>,
        drain_thread: Option<std::thread::JoinHandle<()>>,
        ipc_path: String,
    }

    const GL_VENDOR_UNKNOWN: u8 = 0;
    const GL_VENDOR_OTHER: u8 = 1;
    const GL_VENDOR_NVIDIA: u8 = 2;

    pub struct EmbeddedMpvHost {
        lib: Option<Arc<LibMpv>>,
        lib_error: Option<String>,
        attached: Arc<AtomicBool>,
        gl_vendor_kind: AtomicU8,
        gl_error: Arc<SyncMutex<Option<String>>>,
        viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
        render_queued: Arc<AtomicBool>,
        active: SyncMutex<Option<EmbeddedInstance>>,
    }

    /// Apply WebKitGTK static network-process memory pressure thresholds before Tauri creates
    /// the initial WebView / subprocesses so limits take effect from the very first launch.
    pub fn configure_webkit_memory_pressure() {
        static APPLIED: AtomicBool = AtomicBool::new(false);
        if APPLIED.load(Ordering::Acquire) {
            return;
        }
        // webkit2gtk-rs asserts GTK is initialized on the main thread
        if !gtk::is_initialized() && gtk::init().is_err() {
            return;
        }
        if !gtk::is_initialized_main_thread() {
            return;
        }
        let mut pressure = MemoryPressureSettings::new();
        pressure.set_memory_limit(256);
        pressure.set_conservative_threshold(0.55);
        pressure.set_strict_threshold(0.78);
        pressure.set_poll_interval(10.0);
        pressure.set_kill_threshold(0.0);
        WebsiteDataManager::set_memory_pressure_settings(&mut pressure);
        APPLIED.store(true, Ordering::Release);
    }

    fn tune_webkit_memory(webview: &webkit2gtk::WebView) {
        configure_webkit_memory_pressure();

        // DocumentBrowser keeps HTTP image caching active for instant poster reuse while bfcache remains disabled
        if let Some(ctx) = webview.context() {
            ctx.set_cache_model(CacheModel::DocumentBrowser);
        }

        // Disable unused HTML5 media/GStreamer/WebGL/WebAudio subsystems (all playback uses native libmpv)
        if let Some(settings) = WebViewExt::settings(webview) {
            settings.set_enable_page_cache(false);
            settings.set_enable_offline_web_application_cache(false);
            settings.set_enable_webgl(false);
            settings.set_enable_webaudio(false);
            settings.set_enable_media(false);
            settings.set_enable_media_stream(false);
            settings.set_enable_mediasource(false);
            disable_webkit_damage_compositing(&settings);
        }
        info!("[memory] tuned WebKitGTK cache model (DocumentBrowser) & disabled unused media/WebGL subsystems");
    }

    impl EmbeddedMpvHost {
        pub fn attach_to_window(window: &WebviewWindow, resource_dir: Option<PathBuf>) -> Arc<Self> {
            unsafe {
                // libmpv requires C numeric locale; GTK modifies LC_ALL at startup
                libc::setlocale(libc::LC_NUMERIC, b"C\0".as_ptr() as *const c_char);
            }

            let (lib, lib_error) = match LibMpv::load(resource_dir.as_deref()) {
                Ok(l) => (Some(Arc::new(l)), None),
                Err(e) => {
                    warn!("[embedded-mpv] {e}");
                    (None, Some(e))
                }
            };

            let host = Arc::new(Self {
                lib,
                lib_error,
                attached: Arc::new(AtomicBool::new(false)),
                gl_vendor_kind: AtomicU8::new(GL_VENDOR_UNKNOWN),
                gl_error: Arc::new(SyncMutex::new(None)),
                viewport: Arc::new(SyncMutex::new(EmbeddedViewportRect::default())),
                render_queued: Arc::new(AtomicBool::new(false)),
                active: SyncMutex::new(None),
            });

            let has_lib = host.lib.is_some();
            let attached = host.attached.clone();
            let gl_error = host.gl_error.clone();
            let viewport = host.viewport.clone();

            let res = window.with_webview(move |platform_webview| {
                let webview: webkit2gtk::WebView = platform_webview.inner();
                tune_webkit_memory(&webview);

                // Stay opaque while idle with the active theme's backing color; alpha cutout is enabled only during playback
                webview.set_background_color(&idle_bg_rgba());

                if !has_lib {
                    return;
                }

                let Some(parent) = webview.parent() else {
                    *gl_error.lock() = Some("WebView 缺少父级 GTK 容器".into());
                    return;
                };
                let Ok(parent_box) = parent.downcast::<gtk::Box>() else {
                    *gl_error.lock() = Some("WebView 父容器不是 GtkBox".into());
                    return;
                };

                parent_box.remove(&webview);

                let overlay = gtk::Overlay::new();
                overlay.set_hexpand(true);
                overlay.set_vexpand(true);

                let gl_area = gtk::GLArea::new();
                gl_area.set_hexpand(true);
                gl_area.set_vexpand(true);
                gl_area.set_auto_render(false);
                gl_area.set_has_alpha(false);
                gl_area.set_has_depth_buffer(false);
                gl_area.set_has_stencil_buffer(false);
                gl_area.set_can_focus(false);
                gl_area.set_no_show_all(true);

                let gl_err_realize = gl_error.clone();
                gl_area.connect_realize(move |area| {
                    area.make_current();
                    if let Some(err) = area.error() {
                        let msg = format!("GtkGLArea OpenGL 初始化失败: {err}");
                        warn!("[embedded-mpv] {msg}");
                        *gl_err_realize.lock() = Some(msg);
                    } else {
                        GTK_UI.with(|cell| {
                            if let Ok(mut borrow) = cell.try_borrow_mut() {
                                if let Some(ui) = borrow.as_mut() {
                                    if let Err(e) = ui.ensure_gl_initialized() {
                                        warn!("[embedded-mpv] {e}");
                                        *gl_err_realize.lock() = Some(e);
                                    } else {
                                        info!("[embedded-mpv] GtkGLArea realized successfully");
                                    }
                                }
                            }
                        });
                    }
                });

                gl_area.connect_render(|_area, _ctx| {
                    GTK_UI.with(|cell| {
                        if let Ok(mut borrow) = cell.try_borrow_mut() {
                            if let Some(ui) = borrow.as_mut() {
                                ui.render_frame();
                            }
                        }
                    });
                    glib::Propagation::Stop
                });

                gl_area.connect_unrealize(|_area| {
                    GTK_UI.with(|cell| {
                        if let Ok(mut borrow) = cell.try_borrow_mut() {
                            if let Some(ui) = borrow.as_mut() {
                                ui.detach_render_context(false);
                            }
                        }
                    });
                });

                webview.set_hexpand(true);
                webview.set_vexpand(true);
                webview.set_halign(gtk::Align::Fill);
                webview.set_valign(gtk::Align::Fill);

                overlay.add(&gl_area);
                overlay.add_overlay(&webview);
                overlay.set_overlay_pass_through(&webview, false);

                // Register GTK_UI before showing; keep GtkGLArea hidden & unrealized until first play
                // so idle browsing incurs zero OpenGL framebuffer VRAM overhead.
                let gl_area_init = gl_area.clone();
                let webview_show = webview.clone();
                GTK_UI.with(|cell| {
                    *cell.borrow_mut() = Some(GtkEmbedUi {
                        gl_area,
                        webview,
                        viewport,
                        lib: None,
                        gl_fns: None,
                        gl_error: None,
                        max_tex_size: 4096,
                        is_nvidia_gl: false,
                        render_ctx: ptr::null_mut(),
                        update_cb_raw: ptr::null(),
                        video_fbo: 0,
                        video_tex: 0,
                        video_w: 0,
                        video_h: 0,
                        has_frame: false,
                    });
                });

                parent_box.pack_start(&overlay, true, true, 0);
                gl_area_init.hide();
                webview_show.show();
                overlay.show();
                webview_show.grab_focus();
                attached.store(true, Ordering::Release);
                info!("[embedded-mpv] GtkOverlay + lazy GtkGLArea mounted beneath WebKitWebView");
            });

            if let Err(e) = res {
                warn!("[embedded-mpv] failed to hook main webview: {e}");
                *host.gl_error.lock() = Some(format!("挂载内嵌渲染层失败: {e}"));
            }

            host
        }

        pub fn support_info(&self) -> (bool, Option<String>) {
            if let Some(ref e) = self.lib_error {
                return (false, Some(e.clone()));
            }
            if let Some(ref e) = *self.gl_error.lock() {
                return (false, Some(e.clone()));
            }
            if !self.attached.load(Ordering::Acquire) {
                return (false, Some("内嵌渲染层尚未就绪".into()));
            }
            (true, None)
        }

        pub fn is_supported(&self) -> bool {
            self.support_info().0
        }

        pub fn backend_mode(&self) -> &'static str {
            if self.is_supported() {
                "libmpv-opengl"
            } else {
                "unavailable"
            }
        }

        pub fn library_info(&self) -> (Option<String>, Option<String>) {
            match self.lib.as_ref() {
                Some(l) => (Some(l.loaded_from.clone()), Some(l.api_version.clone())),
                None => (None, None),
            }
        }

        pub fn has_native_handle(&self) -> bool {
            self.attached.load(Ordering::Acquire)
        }

        pub fn is_alive(&self) -> bool {
            let guard = self.active.lock();
            guard
                .as_ref()
                .map(|inst| !inst.shutdown.load(Ordering::Acquire))
                .unwrap_or(false)
        }

        pub fn set_viewport(&self, rect: EmbeddedViewportRect) {
            *self.viewport.lock() = rect;
            if self.attached.load(Ordering::Acquire) && self.is_alive() {
                schedule_gl_render(&self.render_queued);
            }
        }

        pub async fn start(&self, ipc_path: &str) -> AppResult<()> {
            let (ok, reason) = self.support_info();
            if !ok {
                return Err(AppError::msg(
                    reason.unwrap_or_else(|| "内嵌播放器不可用".into()),
                ));
            }
            let lib = self
                .lib
                .clone()
                .ok_or_else(|| AppError::msg("libmpv 未加载"))?;

            // Tear down any previous embedded handle cleanly first
            self.stop().await;

            unsafe {
                libc::setlocale(libc::LC_NUMERIC, b"C\0".as_ptr() as *const c_char);
            }

            // Probe active GL vendor once on the first playback so NVIDIA directly selects
            // `nvdec` + `cuda` interop without dlopen-probing `nvidia-vaapi-driver` (~58 MiB RAM saved).
            let is_nvidia = match self.gl_vendor_kind.load(Ordering::Acquire) {
                GL_VENDOR_NVIDIA => true,
                GL_VENDOR_OTHER => false,
                _ => {
                    let (vtx, vrx) = oneshot::channel::<Result<bool, String>>();
                    let gl_err_probe = self.gl_error.clone();
                    glib::idle_add_once(move || {
                        let res = GTK_UI.with(|cell| {
                            let Ok(mut borrow) = cell.try_borrow_mut() else {
                                return Ok(false);
                            };
                            let Some(ui) = borrow.as_mut() else {
                                return Err("内嵌 GtkGLArea 未挂载".to_string());
                            };
                            ui.ensure_gl_initialized()?;
                            Ok(ui.is_nvidia_gl)
                        });
                        if let Err(ref msg) = res {
                            *gl_err_probe.lock() = Some(msg.clone());
                        }
                        let _ = vtx.send(res);
                    });
                    match tokio::time::timeout(Duration::from_secs(5), vrx).await {
                        Ok(Ok(Ok(nv))) => {
                            self.gl_vendor_kind.store(
                                if nv { GL_VENDOR_NVIDIA } else { GL_VENDOR_OTHER },
                                Ordering::Release,
                            );
                            nv
                        }
                        Ok(Ok(Err(msg))) => return Err(AppError::msg(msg)),
                        _ => false,
                    }
                }
            };

            let handle_addr: usize = {
                let handle = unsafe { (lib.mpv_create)() };
                if handle.is_null() {
                    return Err(AppError::msg("mpv_create() 返回空指针"));
                }

                let set_opt = |k: &str, v: &str, critical: bool| -> AppResult<()> {
                    let ck = CString::new(k)
                        .map_err(|_| AppError::msg(format!("无效 mpv 选项名: {k}")))?;
                    let cv = CString::new(v)
                        .map_err(|_| AppError::msg(format!("无效 mpv 选项值: {k}={v}")))?;
                    let rc =
                        unsafe { (lib.mpv_set_option_string)(handle, ck.as_ptr(), cv.as_ptr()) };
                    if rc < 0 {
                        let msg = format!("设置 libmpv 选项 {k}={v} 失败: {}", lib.err_str(rc));
                        if critical {
                            return Err(AppError::msg(msg));
                        }
                        debug!("[embedded-mpv] {msg}");
                    }
                    Ok(())
                };

                // Hardcoded recommended embedded 4K profile tuned for minimal RAM & VRAM footprint:
                // - Zero-copy hwdec (`nvdec` + `cuda` on NVIDIA to avoid VA-API wrapper probing;
                //   `auto-safe` + `auto` on AMD/Intel)
                // - `hwdec-threads=1` & `hwdec-extra-frames=1`: eliminates FFmpeg's 4+2 redundant
                //   4K 10-bit DPB/CUDA interop surfaces (~432 MiB VRAM + ~57 MiB RAM saved at 2160p p010)
                // - `vd-lavc-threads=4`: bounds RAM if a codec ever falls back to CPU software decode
                // - 32-bit 10-bit-per-channel `rgb10_a2` FBOs (50% less VRAM than default `rgba16f`
                //   while keeping full 10-bit precision for 4K HDR10/HEVC tone mapping)
                // - Single-pass hardware `bilinear` scaler (~64 MiB VRAM saved vs 2-pass `bicubic_fast`)
                // - `swapchain-depth=1` to match synchronous single-FBO GtkGLArea presentation
                // - Bounded demuxer cache (paired with local multi-thread sliding-window proxy)
                // - Scripting engines (LuaJIT/MuJS/ytdl/OSC) disabled
                let init_res: AppResult<()> = (|| {
                    set_opt("vo", "libmpv", true)?;
                    set_opt("input-ipc-server", ipc_path, true)?;
                    set_opt("idle", "yes", true)?;
                    set_opt("keep-open", "yes", false)?;
                    set_opt("config", "no", false)?;
                    set_opt("terminal", "no", false)?;
                    set_opt("load-scripts", "no", false)?;
                    set_opt("ytdl", "no", false)?;
                    set_opt("osc", "no", false)?;
                    set_opt("video-timing-offset", "0", false)?;

                    // Hardware decoding & low-VRAM OpenGL pipeline
                    if is_nvidia {
                        set_opt("hwdec", "nvdec,auto-safe", false)?;
                        set_opt("gpu-hwdec-interop", "cuda", false)?;
                    } else {
                        set_opt("hwdec", "auto-safe", false)?;
                        set_opt("gpu-hwdec-interop", "auto", false)?;
                    }
                    set_opt("hwdec-threads", "1", false)?;
                    set_opt("hwdec-extra-frames", "1", false)?;
                    set_opt("vd-lavc-threads", "4", false)?;
                    set_opt("vd-lavc-dr", "yes", false)?;
                    set_opt("swapchain-depth", "1", false)?;
                    set_opt("fbo-format", "rgb10_a2", false)?;
                    set_opt("scale", "bilinear", false)?;
                    set_opt("cscale", "bilinear", false)?;
                    set_opt("dscale", "bilinear", false)?;
                    set_opt("correct-downscaling", "no", false)?;
                    set_opt("linear-downscaling", "no", false)?;
                    set_opt("sigmoid-upscaling", "no", false)?;
                    set_opt("deband", "no", false)?;
                    set_opt("hdr-compute-peak", "no", false)?;
                    set_opt("tone-mapping", "auto", false)?;
                    set_opt("icc-profile-auto", "no", false)?;
                    set_opt("gpu-shader-cache", "yes", false)?;

                    // Recommended balanced network cache (backed by local multi-thread Range proxy)
                    set_opt("cache", "yes", false)?;
                    set_opt("stream-buffer-size", "64KiB", false)?;
                    set_opt(
                        "demuxer-max-bytes",
                        &format!("{RECOMMENDED_VOD_CACHE_MIB}MiB"),
                        false,
                    )?;
                    set_opt(
                        "demuxer-max-back-bytes",
                        &format!("{RECOMMENDED_VOD_BACK_MIB}MiB"),
                        false,
                    )?;
                    set_opt(
                        "demuxer-readahead-secs",
                        &RECOMMENDED_VOD_READAHEAD_SECS.to_string(),
                        false,
                    )?;
                    set_opt("demuxer-donate-buffer", "no", false)?;
                    set_opt(
                        "stream-lavf-o",
                        "reconnect=1,reconnect_streamed=1,reconnect_delay_max=3",
                        false,
                    )?;

                    // Subtitle & OSD defaults (danmaku rendered by display-refresh WebView Canvas)
                    set_opt("sub-auto", "fuzzy", false)?;
                    set_opt("blend-subtitles", "no", false)?;
                    set_opt("sub-ass-override", "no", false)?;
                    set_opt("osd-level", "0", false)?;
                    set_opt("osd-bar", "no", false)?;

                    let rc = unsafe { (lib.mpv_initialize)(handle) };
                    if rc < 0 {
                        return Err(AppError::msg(format!(
                            "mpv_initialize 失败: {}",
                            lib.err_str(rc)
                        )));
                    }
                    Ok(())
                })();

                if let Err(e) = init_res {
                    unsafe {
                        (lib.mpv_terminate_destroy)(handle);
                    }
                    glib::idle_add_once(|| {
                        GTK_UI.with(|cell| {
                            if let Ok(mut borrow) = cell.try_borrow_mut() {
                                if let Some(ui) = borrow.as_mut() {
                                    ui.detach_render_context(true);
                                }
                            }
                        });
                    });
                    return Err(e);
                }

                handle as usize
            };
            let (tx, rx) = oneshot::channel::<Result<(), String>>();
            let lib_for_gl = lib.clone();
            let queued = self.render_queued.clone();
            let gl_err_ref = self.gl_error.clone();

            glib::idle_add_once(move || {
                let res = GTK_UI.with(|cell| {
                    let Ok(mut borrow) = cell.try_borrow_mut() else {
                        return Err("内嵌 GtkGLArea 正在渲染中，无法挂载".to_string());
                    };
                    let Some(ui) = borrow.as_mut() else {
                        return Err("内嵌 GtkGLArea 未挂载".to_string());
                    };
                    ui.attach_render_context(lib_for_gl, handle_addr as *mut MpvHandle, queued)
                });
                match res {
                    Ok(()) => {
                        *gl_err_ref.lock() = None;
                    }
                    Err(ref msg) => {
                        *gl_err_ref.lock() = Some(msg.clone());
                    }
                }
                let _ = tx.send(res);
            });

            let attach_res = tokio::time::timeout(Duration::from_secs(5), rx)
                .await
                .map_err(|_| AppError::msg("挂载 libmpv OpenGL 上下文超时"))?
                .map_err(|_| AppError::msg("GTK 主线程取消了 libmpv 初始化"))?;

            if let Err(msg) = attach_res {
                unsafe {
                    (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
                }
                return Err(AppError::msg(msg));
            }

            // Drain libmpv's client event queue so internal ring buffer never overflows
            let shutdown = Arc::new(AtomicBool::new(false));
            let shutdown_bg = shutdown.clone();
            let lib_bg = lib.clone();
            let drain_thread = std::thread::Builder::new()
                .name("prismplay-libmpv-events".into())
                .spawn(move || {
                    let h = handle_addr as *mut MpvHandle;
                    while !shutdown_bg.load(Ordering::Acquire) {
                        let ev = unsafe { (lib_bg.mpv_wait_event)(h, 0.4) };
                        if ev.is_null() {
                            continue;
                        }
                        let id = unsafe { (*ev).event_id };
                        if id == MPV_EVENT_SHUTDOWN {
                            shutdown_bg.store(true, Ordering::Release);
                            break;
                        }
                    }
                })
                .ok();

            *self.active.lock() = Some(EmbeddedInstance {
                handle_addr,
                shutdown,
                drain_thread,
                ipc_path: ipc_path.to_string(),
            });

            info!("[embedded-mpv] started libmpv instance with IPC at {ipc_path}");
            Ok(())
        }

        pub async fn stop(&self) {
            let taken = self.active.lock().take();
            let Some(mut inst) = taken else {
                return;
            };
            inst.shutdown.store(true, Ordering::Release);

            // 1. Always free mpv_render_context on the GTK GL thread BEFORE mpv_terminate_destroy
            let (tx, rx) = oneshot::channel::<()>();
            glib::idle_add_once(move || {
                GTK_UI.with(|cell| {
                    if let Ok(mut borrow) = cell.try_borrow_mut() {
                        if let Some(ui) = borrow.as_mut() {
                            ui.detach_render_context(true);
                        }
                    }
                });
                let _ = tx.send(());
            });
            let _ = tokio::time::timeout(Duration::from_secs(2), rx).await;

            // 2. Wake drain thread & destroy mpv handle off the async executor
            if let Some(lib) = self.lib.clone() {
                let handle_addr = inst.handle_addr;
                let drain = inst.drain_thread.take();
                let ipc_path = inst.ipc_path.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let h = handle_addr as *mut MpvHandle;
                    unsafe {
                        (lib.mpv_wakeup)(h);
                    }
                    if let Some(t) = drain {
                        let _ = t.join();
                    }
                    unsafe {
                        (lib.mpv_terminate_destroy)(h);
                    }
                    let _ = std::fs::remove_file(&ipc_path);
                    crate::trim_process_memory();
                })
                .await;
            }
            info!("[embedded-mpv] stopped libmpv instance & released buffers");
        }

        pub fn stop_blocking(&self) {
            let taken = self.active.lock().take();
            let Some(mut inst) = taken else {
                return;
            };
            inst.shutdown.store(true, Ordering::Release);

            if glib::MainContext::default().is_owner() {
                GTK_UI.with(|cell| {
                    if let Ok(mut borrow) = cell.try_borrow_mut() {
                        if let Some(ui) = borrow.as_mut() {
                            ui.detach_render_context(true);
                        }
                    }
                });
            } else {
                let (tx, rx) = std::sync::mpsc::channel::<()>();
                glib::idle_add_once(move || {
                    GTK_UI.with(|cell| {
                        if let Ok(mut borrow) = cell.try_borrow_mut() {
                            if let Some(ui) = borrow.as_mut() {
                                ui.detach_render_context(true);
                            }
                        }
                    });
                    let _ = tx.send(());
                });
                let _ = rx.recv_timeout(Duration::from_millis(800));
            }

            if let Some(ref lib) = self.lib {
                let h = inst.handle_addr as *mut MpvHandle;
                unsafe {
                    (lib.mpv_wakeup)(h);
                }
                if let Some(t) = inst.drain_thread.take() {
                    let _ = t.join();
                }
                unsafe {
                    (lib.mpv_terminate_destroy)(h);
                }
            }
            let _ = std::fs::remove_file(&inst.ipc_path);
            crate::trim_process_memory();
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use parking_lot::Mutex as SyncMutex;
    use std::path::PathBuf;
    use std::sync::Arc;
    use tracing::info;

    fn detect_libmpv_dll(resource_dir: Option<&std::path::Path>) -> Option<PathBuf> {
        let mut candidates = Vec::new();
        if let Some(res) = resource_dir {
            candidates.push(res.join("mpv").join("libmpv-2.dll"));
            candidates.push(res.join("mpv").join("mpv-2.dll"));
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("mpv").join("libmpv-2.dll"));
                candidates.push(dir.join("mpv").join("mpv-2.dll"));
                candidates.push(dir.join("libmpv-2.dll"));
                candidates.push(dir.join("mpv-2.dll"));
            }
        }
        candidates.push(PathBuf::from(r"C:\Program Files\mpv\libmpv-2.dll"));
        candidates.push(PathBuf::from(r"C:\mpv\libmpv-2.dll"));
        candidates.into_iter().find(|p| p.exists())
    }

    pub struct EmbeddedMpvHost {
        hwnd_raw: Option<isize>,
        libmpv_dll: Option<PathBuf>,
        viewport: SyncMutex<EmbeddedViewportRect>,
    }

    impl EmbeddedMpvHost {
        pub fn attach_to_window(window: &WebviewWindow, resource_dir: Option<PathBuf>) -> Arc<Self> {
            let hwnd_raw = window.hwnd().ok().map(|h| h.0 as isize);
            let libmpv_dll = detect_libmpv_dll(resource_dir.as_deref());
            info!(
                "[embedded-mpv:win] attached host (hwnd_ready={}, libmpv_dll={:?})",
                hwnd_raw.is_some(),
                libmpv_dll
            );
            Arc::new(Self {
                hwnd_raw,
                libmpv_dll,
                viewport: SyncMutex::new(EmbeddedViewportRect::default()),
            })
        }

        pub fn support_info(&self) -> (bool, Option<String>) {
            (
                false,
                Some("当前仅支持 Linux 原生 libmpv 内嵌渲染；Windows 内嵌渲染宿主尚未实现".into()),
            )
        }

        pub fn is_supported(&self) -> bool {
            false
        }

        pub fn backend_mode(&self) -> &'static str {
            "unavailable"
        }

        pub fn library_info(&self) -> (Option<String>, Option<String>) {
            (
                self.libmpv_dll.as_ref().map(|p| p.to_string_lossy().to_string()),
                self.libmpv_dll.as_ref().map(|_| "内置 libmpv".to_string()),
            )
        }

        pub fn has_native_handle(&self) -> bool {
            self.hwnd_raw.is_some()
        }

        pub fn is_alive(&self) -> bool {
            false
        }

        pub fn set_viewport(&self, rect: EmbeddedViewportRect) {
            *self.viewport.lock() = rect;
        }

        pub async fn start(&self, _ipc_path: &str) -> AppResult<()> {
            Err(AppError::msg(
                "当前仅支持内嵌播放，Windows 原生 libmpv 内嵌渲染宿主尚未实现",
            ))
        }

        pub async fn stop(&self) {}

        pub fn stop_blocking(&self) {}
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use parking_lot::Mutex as SyncMutex;
    use std::path::PathBuf;
    use std::sync::Arc;
    use tracing::info;

    fn detect_libmpv_dylib(resource_dir: Option<&std::path::Path>) -> Option<PathBuf> {
        let mut candidates = Vec::new();
        if let Some(res) = resource_dir {
            candidates.push(res.join("mpv").join("libmpv.2.dylib"));
            candidates.push(res.join("mpv").join("libmpv.dylib"));
        }
        candidates.extend([
            PathBuf::from("/opt/homebrew/lib/libmpv.2.dylib"),
            PathBuf::from("/usr/local/lib/libmpv.2.dylib"),
            PathBuf::from("/opt/local/lib/libmpv.2.dylib"),
            PathBuf::from("/Applications/mpv.app/Contents/MacOS/lib/libmpv.2.dylib"),
        ]);
        candidates.into_iter().find(|p| p.exists())
    }

    pub struct EmbeddedMpvHost {
        ns_view_ready: bool,
        libmpv_dylib: Option<PathBuf>,
        viewport: SyncMutex<EmbeddedViewportRect>,
    }

    impl EmbeddedMpvHost {
        pub fn attach_to_window(window: &WebviewWindow, resource_dir: Option<PathBuf>) -> Arc<Self> {
            let ns_view_ready = window.ns_view().map(|p| !p.is_null()).unwrap_or(false);
            let libmpv_dylib = detect_libmpv_dylib(resource_dir.as_deref());
            info!(
                "[embedded-mpv:macos] attached host (ns_view_ready={}, libmpv_dylib={:?})",
                ns_view_ready,
                libmpv_dylib
            );
            Arc::new(Self {
                ns_view_ready,
                libmpv_dylib,
                viewport: SyncMutex::new(EmbeddedViewportRect::default()),
            })
        }

        pub fn support_info(&self) -> (bool, Option<String>) {
            (
                false,
                Some("当前仅支持 Linux 原生 libmpv 内嵌渲染；macOS 内嵌渲染宿主尚未实现".into()),
            )
        }

        pub fn is_supported(&self) -> bool {
            false
        }

        pub fn backend_mode(&self) -> &'static str {
            "unavailable"
        }

        pub fn library_info(&self) -> (Option<String>, Option<String>) {
            (
                self.libmpv_dylib.as_ref().map(|p| p.to_string_lossy().to_string()),
                self.libmpv_dylib.as_ref().map(|_| "内置 libmpv".to_string()),
            )
        }

        pub fn has_native_handle(&self) -> bool {
            self.ns_view_ready
        }

        pub fn is_alive(&self) -> bool {
            false
        }

        pub fn set_viewport(&self, rect: EmbeddedViewportRect) {
            *self.viewport.lock() = rect;
        }

        pub async fn start(&self, _ipc_path: &str) -> AppResult<()> {
            Err(AppError::msg(
                "当前仅支持内嵌播放，macOS 原生 libmpv 内嵌渲染宿主尚未实现",
            ))
        }

        pub async fn stop(&self) {}

        pub fn stop_blocking(&self) {}
    }
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
mod platform {
    use super::*;
    use std::sync::Arc;

    pub struct EmbeddedMpvHost;

    impl EmbeddedMpvHost {
        pub fn attach_to_window(_window: &WebviewWindow, _resource_dir: Option<PathBuf>) -> Arc<Self> {
            Arc::new(Self)
        }

        pub fn support_info(&self) -> (bool, Option<String>) {
            (
                false,
                Some("当前平台不支持原生 libmpv 内嵌渲染".into()),
            )
        }

        pub fn is_supported(&self) -> bool {
            false
        }

        pub fn backend_mode(&self) -> &'static str {
            "unavailable"
        }

        pub fn library_info(&self) -> (Option<String>, Option<String>) {
            (None, None)
        }

        pub fn has_native_handle(&self) -> bool {
            false
        }

        pub fn is_alive(&self) -> bool {
            false
        }

        pub fn set_viewport(&self, _rect: EmbeddedViewportRect) {}

        pub async fn start(&self, _ipc_path: &str) -> AppResult<()> {
            Err(AppError::msg("当前平台不支持原生 libmpv 内嵌渲染"))
        }

        pub async fn stop(&self) {}

        pub fn stop_blocking(&self) {}
    }
}

pub use platform::EmbeddedMpvHost;

#[cfg(target_os = "linux")]
pub use platform::{configure_webkit_memory_pressure, set_webview_idle_background};

#[cfg(not(target_os = "linux"))]
pub fn configure_webkit_memory_pressure() {}

#[cfg(not(target_os = "linux"))]
pub fn set_webview_idle_background(_r: f64, _g: f64, _b: f64) {}
