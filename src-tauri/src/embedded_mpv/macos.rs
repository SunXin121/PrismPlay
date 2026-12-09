// Apple deprecated OpenGL/CAOpenGLLayer in macOS 10.14, but CAOpenGLLayer remains the
// official libmpv render API path on both Apple Silicon and Intel macOS (matching mpv & IINA).
#![allow(deprecated)]

use super::common::{
    collect_existing_lib_candidates, compute_logical_viewport, current_idle_bg_rgb,
    ensure_c_numeric_locale, spawn_event_drain_thread, update_idle_bg_rgb, LibMpv, MpvHandle,
    MpvOpenGlFbo, MpvOpenGlInitParams, MpvRenderContext, MpvRenderParam, MPV_RENDER_PARAM_API_TYPE,
    MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, MPV_RENDER_PARAM_FLIP_Y, MPV_RENDER_PARAM_INVALID,
    MPV_RENDER_PARAM_OPENGL_FBO, MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
    MPV_RENDER_PARAM_SKIP_RENDERING, MPV_RENDER_UPDATE_FRAME,
};
use crate::error::{AppError, AppResult};
use crate::models::EmbeddedViewportRect;
use dispatch2::DispatchQueue;
use libloading::Library;
use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2::{define_class, msg_send, sel, AllocAnyThread, MainThreadOnly};
use objc2_app_kit::{NSAutoresizingMaskOptions, NSColor, NSView, NSWindow, NSWindowOrderingMode};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{
    ns_string, MainThreadMarker, NSNumber, NSObjectNSKeyValueCoding, NSObjectProtocol,
};
use objc2_quartz_core::{CALayer, CAOpenGLLayer, CATransaction};
use objc2_web_kit::WKWebView;
use parking_lot::Mutex as SyncMutex;
use std::cell::RefCell;
use std::ffi::{c_char, c_int, c_uint, c_void, CStr};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::WebviewWindow;
use tokio::sync::oneshot;
use tracing::{debug, info, warn};

// ─── libmpv.2.dylib discovery & loading ──────────────────────────────────────

fn collect_macos_libmpv_candidates(resource_dir: Option<&Path>) -> Vec<PathBuf> {
    let names = ["libmpv.2.dylib", "libmpv.1.dylib", "libmpv.dylib"];
    let mut dirs = Vec::new();
    if let Some(res) = resource_dir {
        dirs.push(res.join("mpv"));
        dirs.push(res.join("lib"));
        dirs.push(res.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            // Standard macOS .app layout: Contents/MacOS/<exe> -> Contents/Resources/mpv
            if let Some(contents_dir) = exe_dir.parent() {
                dirs.push(contents_dir.join("Resources").join("mpv"));
                dirs.push(contents_dir.join("Frameworks"));
            }
            dirs.push(exe_dir.join("mpv"));
            dirs.push(exe_dir.join("resources").join("mpv"));
            dirs.push(exe_dir.to_path_buf());
        }
    }
    dirs.push(PathBuf::from("/opt/homebrew/lib"));
    dirs.push(PathBuf::from("/usr/local/lib"));
    dirs.push(PathBuf::from("/opt/local/lib"));
    dirs.push(PathBuf::from("/Applications/mpv.app/Contents/MacOS/lib"));

    collect_existing_lib_candidates(&dirs, &names)
}

fn load_macos_libmpv(resource_dir: Option<&Path>) -> Result<LibMpv, String> {
    let mut last_err = String::new();
    let mut loaded: Option<(Library, String)> = None;

    for path in collect_macos_libmpv_candidates(resource_dir) {
        match unsafe { Library::new(&path) } {
            Ok(lib) => {
                let label = path.to_string_lossy().to_string();
                info!("[embedded-mpv:macos] loaded libmpv from {label}");
                loaded = Some((lib, label));
                break;
            }
            Err(e) => {
                warn!(
                    "[embedded-mpv:macos] {} failed to load: {e}",
                    path.display()
                );
                last_err = format!("{}: {e}", path.display());
            }
        }
    }

    if loaded.is_none() {
        for name in ["libmpv.2.dylib", "libmpv.1.dylib", "libmpv.dylib"] {
            match unsafe { Library::new(name) } {
                Ok(lib) => {
                    info!("[embedded-mpv:macos] loaded system {name}");
                    loaded = Some((lib, name.to_string()));
                    break;
                }
                Err(e) => last_err = format!("{name}: {e}"),
            }
        }
    }

    let (lib, loaded_from) =
        loaded.ok_or_else(|| format!("未找到内置或系统 libmpv.2.dylib 播放内核（{last_err}）"))?;
    LibMpv::from_library(lib, loaded_from)
}

// ─── Apple CGL & OpenGL framework bindings ───────────────────────────────────

const CGL_NO_ERROR: i32 = 0;
const CGL_PFA_DOUBLE_BUFFER: u32 = 5;
const CGL_PFA_ACCELERATED: u32 = 73;
const CGL_PFA_ALLOW_OFFLINE_RENDERERS: u32 = 96;
const CGL_PFA_OPENGL_PROFILE: u32 = 99;
const CGL_PFA_SUPPORTS_AUTOMATIC_GRAPHICS_SWITCHING: u32 = 101;
const CGL_OGLP_VERSION_3_2_CORE: u32 = 0x3200;
const CGL_CP_SURFACE_OPACITY: c_int = 236;

const GL_VIEWPORT: c_uint = 0x0BA2;
const GL_FRAMEBUFFER_BINDING: c_uint = 0x8CA6;
const GL_SCISSOR_TEST: c_uint = 0x0C11;
const GL_BLEND: c_uint = 0x0BE2;
const GL_DEPTH_TEST: c_uint = 0x0B71;
const GL_COLOR_BUFFER_BIT: c_uint = 0x00004000;
const GL_VENDOR: c_uint = 0x1F00;
const GL_RENDERER: c_uint = 0x1F01;

#[link(name = "OpenGL", kind = "framework")]
extern "C" {
    fn CGLChoosePixelFormat(
        attribs: *const u32,
        pix: *mut *mut c_void,
        npix: *mut i32,
    ) -> i32;
    fn CGLCreateContext(pix: *mut c_void, share: *mut c_void, ctx: *mut *mut c_void) -> i32;
    fn CGLRetainPixelFormat(pix: *mut c_void) -> *mut c_void;
    fn CGLReleasePixelFormat(pix: *mut c_void);
    fn CGLRetainContext(ctx: *mut c_void) -> *mut c_void;
    fn CGLReleaseContext(ctx: *mut c_void);
    fn CGLSetCurrentContext(ctx: *mut c_void) -> i32;
    fn CGLGetCurrentContext() -> *mut c_void;
    fn CGLLockContext(ctx: *mut c_void) -> i32;
    fn CGLUnlockContext(ctx: *mut c_void) -> i32;
    fn CGLSetParameter(ctx: *mut c_void, pname: c_int, params: *const i32) -> i32;
    fn CGLErrorString(error: i32) -> *const c_char;
}

fn cgl_err_str(code: i32) -> String {
    unsafe {
        let p = CGLErrorString(code);
        if p.is_null() {
            format!("CGL error {code}")
        } else {
            CStr::from_ptr(p).to_string_lossy().into_owned()
        }
    }
}

struct CglContextLock {
    ctx: *mut c_void,
    prev_ctx: *mut c_void,
}

impl CglContextLock {
    unsafe fn acquire(ctx: *mut c_void) -> Self {
        CGLLockContext(ctx);
        let prev_ctx = CGLGetCurrentContext();
        if prev_ctx != ctx {
            CGLSetCurrentContext(ctx);
        }
        Self { ctx, prev_ctx }
    }
}

impl Drop for CglContextLock {
    fn drop(&mut self) {
        unsafe {
            if self.prev_ctx != self.ctx {
                CGLSetCurrentContext(self.prev_ctx);
            }
            CGLUnlockContext(self.ctx);
        }
    }
}

fn opengl_framework_lib() -> Option<&'static Library> {
    static LIB: OnceLock<Option<Library>> = OnceLock::new();
    LIB.get_or_init(|| {
        // On macOS 11+, OpenGL.framework lives inside the dyld shared cache; do not check Path::exists().
        unsafe { Library::new("/System/Library/Frameworks/OpenGL.framework/OpenGL").ok() }
    })
    .as_ref()
}

unsafe extern "C" fn resolve_gl_proc(_ctx: *mut c_void, name: *const c_char) -> *mut c_void {
    if name.is_null() {
        return ptr::null_mut();
    }
    if let Some(lib) = opengl_framework_lib() {
        let bytes = CStr::from_ptr(name).to_bytes_with_nul();
        if let Ok(sym) = lib.get::<unsafe extern "C" fn()>(bytes) {
            return *sym as *mut c_void;
        }
    }
    libc::dlsym(libc::RTLD_DEFAULT, name)
}

#[derive(Clone, Copy)]
struct GlFns {
    get_integerv: unsafe extern "C" fn(c_uint, *mut c_int),
    clear_color: unsafe extern "C" fn(f32, f32, f32, f32),
    clear: unsafe extern "C" fn(c_uint),
    disable: unsafe extern "C" fn(c_uint),
    flush: unsafe extern "C" fn(),
}

impl GlFns {
    unsafe fn load() -> Result<Self, String> {
        macro_rules! load_fn {
            ($name:literal, $ty:ty) => {{
                let p = resolve_gl_proc(ptr::null_mut(), $name.as_ptr() as *const c_char);
                if p.is_null() {
                    return Err(format!(
                        "无法解析 macOS OpenGL 函数 {}",
                        String::from_utf8_lossy($name).trim_end_matches('\0')
                    ));
                }
                std::mem::transmute::<*mut c_void, $ty>(p)
            }};
        }
        Ok(Self {
            get_integerv: load_fn!(b"glGetIntegerv\0", unsafe extern "C" fn(c_uint, *mut c_int)),
            clear_color: load_fn!(b"glClearColor\0", unsafe extern "C" fn(f32, f32, f32, f32)),
            clear: load_fn!(b"glClear\0", unsafe extern "C" fn(c_uint)),
            disable: load_fn!(b"glDisable\0", unsafe extern "C" fn(c_uint)),
            flush: load_fn!(b"glFlush\0", unsafe extern "C" fn()),
        })
    }
}

fn create_cgl_context() -> Result<(*mut c_void, *mut c_void), String> {
    let profiles: [&[u32]; 4] = [
        // Preferred: OpenGL 3.2 Core + hardware accelerated + dual-GPU automatic switching
        &[
            CGL_PFA_OPENGL_PROFILE,
            CGL_OGLP_VERSION_3_2_CORE,
            CGL_PFA_ACCELERATED,
            CGL_PFA_DOUBLE_BUFFER,
            CGL_PFA_ALLOW_OFFLINE_RENDERERS,
            CGL_PFA_SUPPORTS_AUTOMATIC_GRAPHICS_SWITCHING,
            0,
        ],
        // Fallback without automatic graphics switching flag
        &[
            CGL_PFA_OPENGL_PROFILE,
            CGL_OGLP_VERSION_3_2_CORE,
            CGL_PFA_ACCELERATED,
            CGL_PFA_DOUBLE_BUFFER,
            CGL_PFA_ALLOW_OFFLINE_RENDERERS,
            0,
        ],
        // Software / VM OpenGL 3.2 Core fallback
        &[
            CGL_PFA_OPENGL_PROFILE,
            CGL_OGLP_VERSION_3_2_CORE,
            CGL_PFA_DOUBLE_BUFFER,
            0,
        ],
        // Minimal fallback
        &[0],
    ];

    let mut pf: *mut c_void = ptr::null_mut();
    let mut last_err = CGL_NO_ERROR;
    for attribs in profiles {
        let mut npix: i32 = 0;
        let err = unsafe { CGLChoosePixelFormat(attribs.as_ptr(), &mut pf, &mut npix) };
        if err == CGL_NO_ERROR && !pf.is_null() {
            break;
        }
        last_err = err;
        pf = ptr::null_mut();
    }

    if pf.is_null() {
        return Err(format!(
            "选择 macOS CGL 像素格式失败: {}",
            cgl_err_str(last_err)
        ));
    }

    let mut ctx: *mut c_void = ptr::null_mut();
    let err = unsafe { CGLCreateContext(pf, ptr::null_mut(), &mut ctx) };
    if err != CGL_NO_ERROR || ctx.is_null() {
        unsafe {
            CGLReleasePixelFormat(pf);
        }
        return Err(format!(
            "创建 macOS CGL OpenGL 上下文失败: {}",
            cgl_err_str(err)
        ));
    }

    let opaque: i32 = 1;
    unsafe {
        let _ = CGLSetParameter(ctx, CGL_CP_SURFACE_OPACITY, &opaque);
    }
    Ok((pf, ctx))
}

// ─── Shared CGL / libmpv render state (lock order: CGLLockContext -> render) ─

struct MacRenderSlot {
    lib: Option<Arc<LibMpv>>,
    render_ctx: *mut MpvRenderContext,
    update_cb_raw: *const UpdateSignal,
}

// SAFETY: `render_ctx` is only accessed while holding `CGLLockContext(ctx)` and `render` mutex.
unsafe impl Send for MacRenderSlot {}

struct MacGlState {
    pixel_format: AtomicUsize,
    context: AtomicUsize,
    gl_fns: OnceLock<GlFns>,
    render: SyncMutex<MacRenderSlot>,
}

impl MacGlState {
    fn new() -> Self {
        Self {
            pixel_format: AtomicUsize::new(0),
            context: AtomicUsize::new(0),
            gl_fns: OnceLock::new(),
            render: SyncMutex::new(MacRenderSlot {
                lib: None,
                render_ctx: ptr::null_mut(),
                update_cb_raw: ptr::null(),
            }),
        }
    }

    fn ensure_initialized(&self) -> Result<*mut c_void, String> {
        let existing = self.context.load(Ordering::Acquire);
        if existing != 0 {
            return Ok(existing as *mut c_void);
        }

        let (pf, ctx) = create_cgl_context()?;
        let gl_fns_res = unsafe {
            let _guard = CglContextLock::acquire(ctx);
            let fns = GlFns::load();
            if fns.is_ok() {
                let get_str_ptr =
                    resolve_gl_proc(ptr::null_mut(), b"glGetString\0".as_ptr() as *const c_char);
                if !get_str_ptr.is_null() {
                    let get_string: unsafe extern "C" fn(c_uint) -> *const c_char =
                        std::mem::transmute(get_str_ptr);
                    let vp = get_string(GL_VENDOR);
                    let rp = get_string(GL_RENDERER);
                    let vendor = if vp.is_null() {
                        "unknown".into()
                    } else {
                        CStr::from_ptr(vp).to_string_lossy()
                    };
                    let renderer = if rp.is_null() {
                        "unknown".into()
                    } else {
                        CStr::from_ptr(rp).to_string_lossy()
                    };
                    info!("[embedded-mpv:macos] CGL OpenGL initialized: {vendor} / {renderer}");
                }
            }
            fns
        };
        let gl_fns = match gl_fns_res {
            Ok(f) => f,
            Err(e) => {
                unsafe {
                    CGLReleaseContext(ctx);
                    CGLReleasePixelFormat(pf);
                }
                return Err(e);
            }
        };

        let _ = self.gl_fns.set(gl_fns);
        self.pixel_format.store(pf as usize, Ordering::Release);
        self.context.store(ctx as usize, Ordering::Release);
        Ok(ctx)
    }

    fn has_render_ctx(&self) -> bool {
        !self.render.lock().render_ctx.is_null()
    }

    fn skip_pending_frame(&self) {
        let ctx_addr = self.context.load(Ordering::Acquire);
        if ctx_addr == 0 {
            return;
        }
        let ctx = ctx_addr as *mut c_void;
        unsafe {
            let _gl_guard = CglContextLock::acquire(ctx);
            let slot = self.render.lock();
            if slot.render_ctx.is_null() {
                return;
            }
            let Some(ref lib) = slot.lib else {
                return;
            };
            let flags = (lib.mpv_render_context_update)(slot.render_ctx);
            if (flags & MPV_RENDER_UPDATE_FRAME) != 0 {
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
                (lib.mpv_render_context_render)(slot.render_ctx, params.as_mut_ptr());
                (lib.mpv_render_context_report_swap)(slot.render_ctx);
            }
        }
    }

    fn detach_render_ctx(&self) {
        let ctx_addr = self.context.load(Ordering::Acquire);
        if ctx_addr == 0 {
            return;
        }
        let ctx = ctx_addr as *mut c_void;
        let freed_cb = unsafe {
            let _gl_guard = CglContextLock::acquire(ctx);
            let (lib, rc, cb) = {
                let mut slot = self.render.lock();
                (
                    slot.lib.take(),
                    std::mem::replace(&mut slot.render_ctx, ptr::null_mut()),
                    std::mem::replace(&mut slot.update_cb_raw, ptr::null()),
                )
            };
            if !rc.is_null() {
                if let Some(ref lib) = lib {
                    (lib.mpv_render_context_set_update_callback)(rc, None, ptr::null_mut());
                    (lib.mpv_render_context_free)(rc);
                }
            }
            cb
        };
        // Drop AFTER mpv_render_context_free guarantees no callback is running or pending.
        if !freed_cb.is_null() {
            unsafe {
                drop(Arc::from_raw(freed_cb));
            }
        }
    }
}

fn global_mac_gl_state() -> &'static MacGlState {
    static STATE: OnceLock<MacGlState> = OnceLock::new();
    STATE.get_or_init(MacGlState::new)
}

// ─── Custom CAOpenGLLayer & passive NSView subclasses ────────────────────────
// Zero-sized ivars (`()`) ensure Core Animation's internal presentation-layer copies
// (`initWithLayer:`) never observe uninitialized Rust ivars.

#[allow(deprecated)]
mod native_classes {
    use super::*;

    define_class!(
        #[unsafe(super(CAOpenGLLayer))]
        #[ivars = ()]
        pub struct PrismMpvOpenGLLayer;

        impl PrismMpvOpenGLLayer {
            #[unsafe(method(copyCGLPixelFormatForDisplayMask:))]
            fn copy_cgl_pixel_format(&self, mask: u32) -> *mut c_void {
                let pf = global_mac_gl_state().pixel_format.load(Ordering::Acquire) as *mut c_void;
                if !pf.is_null() {
                    unsafe { CGLRetainPixelFormat(pf) }
                } else {
                    unsafe { msg_send![super(self), copyCGLPixelFormatForDisplayMask: mask] }
                }
            }

            #[unsafe(method(releaseCGLPixelFormat:))]
            fn release_cgl_pixel_format(&self, pf: *mut c_void) {
                if !pf.is_null() {
                    unsafe {
                        CGLReleasePixelFormat(pf);
                    }
                }
            }

            #[unsafe(method(copyCGLContextForPixelFormat:))]
            fn copy_cgl_context(&self, pf: *mut c_void) -> *mut c_void {
                let ctx = global_mac_gl_state().context.load(Ordering::Acquire) as *mut c_void;
                if !ctx.is_null() {
                    unsafe { CGLRetainContext(ctx) }
                } else {
                    unsafe { msg_send![super(self), copyCGLContextForPixelFormat: pf] }
                }
            }

            #[unsafe(method(releaseCGLContext:))]
            fn release_cgl_context(&self, ctx: *mut c_void) {
                if !ctx.is_null() {
                    unsafe {
                        CGLReleaseContext(ctx);
                    }
                }
            }

            #[unsafe(method(canDrawInCGLContext:pixelFormat:forLayerTime:displayTime:))]
            fn can_draw_in_cgl_context(
                &self,
                _ctx: *mut c_void,
                _pf: *mut c_void,
                _t: f64,
                _ts: *const c_void,
            ) -> Bool {
                Bool::YES
            }

            #[unsafe(method(drawInCGLContext:pixelFormat:forLayerTime:displayTime:))]
            fn draw_in_cgl_context(
                &self,
                ctx: *mut c_void,
                _pf: *mut c_void,
                _t: f64,
                _ts: *const c_void,
            ) {
                if ctx.is_null() {
                    return;
                }
                let state = global_mac_gl_state();
                let expected_ctx = state.context.load(Ordering::Acquire) as *mut c_void;
                let Some(gl) = state.gl_fns.get().copied() else {
                    return;
                };

                unsafe {
                    let _gl_guard = CglContextLock::acquire(ctx);

                    if ctx != expected_ctx {
                        debug!("[embedded-mpv:macos] skipping draw for mismatched CGL context");
                        (gl.clear_color)(0.0, 0.0, 0.0, 1.0);
                        (gl.clear)(GL_COLOR_BUFFER_BIT);
                        (gl.flush)();
                        return;
                    }

                    let mut fbo: c_int = 0;
                    let mut vp: [c_int; 4] = [0; 4];
                    (gl.get_integerv)(GL_FRAMEBUFFER_BINDING, &mut fbo);
                    (gl.get_integerv)(GL_VIEWPORT, vp.as_mut_ptr());

                    let bounds = self.bounds();
                    let scale = self.contentsScale().max(1.0);
                    let w = if vp[2] > 0 {
                        vp[2]
                    } else {
                        (bounds.size.width * scale).round().max(1.0) as c_int
                    };
                    let h = if vp[3] > 0 {
                        vp[3]
                    } else {
                        (bounds.size.height * scale).round().max(1.0) as c_int
                    };

                    let slot = state.render.lock();
                    if slot.render_ctx.is_null() {
                        (gl.disable)(GL_SCISSOR_TEST);
                        (gl.clear_color)(0.0, 0.0, 0.0, 1.0);
                        (gl.clear)(GL_COLOR_BUFFER_BIT);
                        (gl.flush)();
                        return;
                    }
                    let Some(ref lib) = slot.lib else {
                        (gl.flush)();
                        return;
                    };

                    let flags = (lib.mpv_render_context_update)(slot.render_ctx);
                    let has_new_frame = (flags & MPV_RENDER_UPDATE_FRAME) != 0;

                    (gl.disable)(GL_SCISSOR_TEST);
                    (gl.disable)(GL_BLEND);
                    (gl.disable)(GL_DEPTH_TEST);

                    let mut fbo_param = MpvOpenGlFbo {
                        fbo,
                        w,
                        h,
                        // 0 lets libmpv inspect CAOpenGLLayer's underlying IOSurface FBO format.
                        internal_format: 0,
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

                    (lib.mpv_render_context_render)(slot.render_ctx, params.as_mut_ptr());
                    (gl.flush)();
                    if has_new_frame {
                        (lib.mpv_render_context_report_swap)(slot.render_ctx);
                    }
                }
            }
        }
    );

    impl PrismMpvOpenGLLayer {
        pub fn new() -> Retained<Self> {
            let this = Self::alloc().set_ivars(());
            unsafe { msg_send![super(this), init] }
        }
    }

    define_class!(
        #[unsafe(super(NSView))]
        #[ivars = ()]
        pub struct PrismMpvView;

        impl PrismMpvView {
            #[unsafe(method(hitTest:))]
            fn hit_test(&self, _point: CGPoint) -> *mut NSView {
                // Never intercept mouse/scroll events; WKWebView overlay owns all input.
                ptr::null_mut()
            }

            #[unsafe(method(acceptsFirstResponder))]
            fn accepts_first_responder(&self) -> Bool {
                Bool::NO
            }

            #[unsafe(method(isOpaque))]
            fn is_opaque(&self) -> Bool {
                Bool::YES
            }

            #[unsafe(method(wantsUpdateLayer))]
            fn wants_update_layer(&self) -> Bool {
                Bool::NO
            }

            #[unsafe(method(viewDidChangeBackingProperties))]
            fn view_did_change_backing_properties(&self) {
                unsafe {
                    let _: () = msg_send![super(self), viewDidChangeBackingProperties];
                }
                if let (Some(win), Some(layer)) = (self.window(), self.layer()) {
                    let scale = win.backingScaleFactor().max(1.0);
                    CATransaction::begin();
                    CATransaction::setDisableActions(true);
                    layer.setContentsScale(scale);
                    layer.setNeedsDisplay();
                    CATransaction::commit();
                }
            }
        }
    );

    impl PrismMpvView {
        pub fn new(mtm: MainThreadMarker) -> Retained<Self> {
            let frame = CGRect {
                origin: CGPoint { x: 0.0, y: 0.0 },
                size: CGSize {
                    width: 1.0,
                    height: 1.0,
                },
            };
            let this = Self::alloc(mtm).set_ivars(());
            unsafe { msg_send![super(this), initWithFrame: frame] }
        }
    }
}

use native_classes::{PrismMpvOpenGLLayer, PrismMpvView};

// ─── Main-thread AppKit UI state & render scheduling ─────────────────────────

struct UpdateSignal {
    queued: Arc<AtomicBool>,
}

unsafe extern "C" fn on_mpv_render_update(cb_ctx: *mut c_void) {
    if cb_ctx.is_null() {
        return;
    }
    let _ = std::panic::catch_unwind(|| {
        let sig = &*(cb_ctx as *const UpdateSignal);
        schedule_layer_display(&sig.queued);
    });
}

fn schedule_layer_display(queued: &Arc<AtomicBool>) {
    if queued
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        let q = queued.clone();
        // Always dispatch asynchronously to avoid re-entrant RefCell borrows when invoked
        // synchronously on the AppKit main thread by mpv_render_context_set_update_callback.
        DispatchQueue::main().exec_async(move || {
            q.store(false, Ordering::Release);
            let mut should_skip = false;
            let mut reborrow_retry = false;

            MAC_UI.with(|cell| {
                if let Ok(borrow) = cell.try_borrow() {
                    if let Some(ui) = borrow.as_ref() {
                        if let Some(ref layer) = ui.gl_layer {
                            if !ui.video_view.isHidden() {
                                layer.setNeedsDisplay();
                            } else if global_mac_gl_state().has_render_ctx() {
                                should_skip = true;
                            }
                        }
                    }
                } else {
                    reborrow_retry = true;
                }
            });

            if reborrow_retry {
                schedule_layer_display(&q);
            } else if should_skip {
                global_mac_gl_state().skip_pending_frame();
            }
        });
    }
}

fn schedule_layout_sync(queued: &Arc<AtomicBool>) {
    if queued
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        let flag = queued.clone();
        DispatchQueue::main().exec_async(move || {
            flag.store(false, Ordering::Release);
            let mut retry = false;
            MAC_UI.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(ui) = borrow.as_mut() {
                        ui.sync_layout(false);
                    }
                } else {
                    retry = true;
                }
            });
            if retry {
                schedule_layout_sync(&flag);
            }
        });
    }
}

fn idle_ns_color() -> Retained<NSColor> {
    let (r, g, b) = current_idle_bg_rgb();
    NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, 1.0)
}

fn apply_wkwebview_background(webview: &WKWebView, ns_window: &NSWindow, transparent_cutout: bool) {
    let idle = idle_ns_color();
    // Keep NSWindow opaque with the theme color so desktop wallpaper never bleeds through.
    ns_window.setOpaque(true);
    ns_window.setBackgroundColor(Some(&idle));

    unsafe {
        // Disable WKWebView's default opaque white backing using the same KVC key as wry.
        let no = NSNumber::numberWithBool(false);
        webview.setValue_forKey(Some(&no), ns_string!("drawsBackground"));

        if webview.respondsToSelector(sel!(setUnderPageBackgroundColor:)) {
            if transparent_cutout {
                let clear = NSColor::clearColor();
                webview.setUnderPageBackgroundColor(Some(&clear));
            } else {
                webview.setUnderPageBackgroundColor(Some(&idle));
            }
        }
    }
}

/// Update the opaque fallback color used by NSWindow & WKWebView whenever embedded video is idle.
/// Prevents bright/light themes from flashing or exposing stark black backing regions.
pub fn set_webview_idle_background(r: f64, g: f64, b: f64) {
    let _ = update_idle_bg_rgb(r, g, b);

    let apply = || {
        MAC_UI.with(|cell| {
            if let Ok(borrow) = cell.try_borrow() {
                if let Some(ui) = borrow.as_ref() {
                    let active = global_mac_gl_state().has_render_ctx();
                    apply_wkwebview_background(&ui.webview, &ui.ns_window, active);
                }
            }
        });
    };

    if MainThreadMarker::new().is_some() {
        apply();
    } else {
        DispatchQueue::main().exec_async(apply);
    }
}

struct MacEmbedUi {
    ns_window: Retained<NSWindow>,
    parent_view: Retained<NSView>,
    webview: Retained<WKWebView>,
    video_view: Retained<PrismMpvView>,
    gl_layer: Option<Retained<PrismMpvOpenGLLayer>>,
    viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
    last_frame: Option<(f64, f64, f64, f64)>,
    last_scale: f64,
    last_full_surface: bool,
}

impl MacEmbedUi {
    #[allow(deprecated)]
    fn ensure_layer_attached(&mut self) -> Result<*mut c_void, String> {
        // Create CGL pixel format & context FIRST so CAOpenGLLayer's copyCGL* hooks always
        // return the exact context bound to libmpv.
        let ctx = global_mac_gl_state().ensure_initialized()?;

        if self.gl_layer.is_none() {
            let layer = PrismMpvOpenGLLayer::new();
            layer.setAsynchronous(false);
            layer.setOpaque(true);
            layer.setNeedsDisplayOnBoundsChange(true);
            let scale = self.ns_window.backingScaleFactor().max(1.0);
            layer.setContentsScale(scale);

            // Per AppKit's layer-hosting contract, call setLayer BEFORE setWantsLayer(true).
            let ca_layer: &CALayer = &layer;
            self.video_view.setLayer(Some(ca_layer));
            self.video_view.setWantsLayer(true);
            self.last_scale = scale;
            self.gl_layer = Some(layer);
        }
        Ok(ctx)
    }

    fn sync_layout(&mut self, request_redraw: bool) {
        let active = global_mac_gl_state().has_render_ctx();
        if !active {
            if !self.video_view.isHidden() {
                self.video_view.setHidden(true);
            }
            return;
        }

        let parent_bounds = self.parent_view.bounds();
        let is_flipped = self.parent_view.isFlipped();
        let rect = *self.viewport.lock();
        let vp = compute_logical_viewport(
            rect,
            parent_bounds.size.width,
            parent_bounds.size.height,
            is_flipped,
        );

        CATransaction::begin();
        CATransaction::setDisableActions(true);

        if !vp.intersects {
            if !self.video_view.isHidden() {
                self.video_view.setHidden(true);
            }
            CATransaction::commit();
            return;
        }

        if vp.is_full_surface != self.last_full_surface {
            let mask = if vp.is_full_surface {
                NSAutoresizingMaskOptions::ViewWidthSizable
                    | NSAutoresizingMaskOptions::ViewHeightSizable
            } else {
                NSAutoresizingMaskOptions::ViewNotSizable
            };
            self.video_view.setAutoresizingMask(mask);
            self.last_full_surface = vp.is_full_surface;
        }

        let next_frame = (vp.x, vp.y_view, vp.width, vp.height);
        let frame_changed = match self.last_frame {
            Some((ox, oy, ow, oh)) => {
                (ox - next_frame.0).abs() > 0.05
                    || (oy - next_frame.1).abs() > 0.05
                    || (ow - next_frame.2).abs() > 0.05
                    || (oh - next_frame.3).abs() > 0.05
            }
            None => true,
        };
        if frame_changed {
            self.video_view.setFrame(CGRect {
                origin: CGPoint {
                    x: next_frame.0,
                    y: next_frame.1,
                },
                size: CGSize {
                    width: next_frame.2,
                    height: next_frame.3,
                },
            });
            self.last_frame = Some(next_frame);
        }

        let scale = self.ns_window.backingScaleFactor().max(1.0);
        if let Some(ref layer) = self.gl_layer {
            if (scale - self.last_scale).abs() > 0.01 {
                layer.setContentsScale(scale);
                self.last_scale = scale;
            }
        }

        let was_hidden = self.video_view.isHidden();
        if was_hidden {
            self.video_view.setHidden(false);
        }

        if (request_redraw || frame_changed || was_hidden) && !self.video_view.isHidden() {
            if let Some(ref layer) = self.gl_layer {
                layer.setNeedsDisplay();
            }
        }

        CATransaction::commit();
    }

    fn detach_render_context(&mut self, release_surface: bool) {
        global_mac_gl_state().detach_render_ctx();
        if release_surface {
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            self.video_view.setHidden(true);
            CATransaction::commit();
            self.last_frame = None;
            apply_wkwebview_background(&self.webview, &self.ns_window, false);
        }
    }

    fn attach_render_context(
        &mut self,
        lib: Arc<LibMpv>,
        mpv_handle: *mut MpvHandle,
        queued: Arc<AtomicBool>,
    ) -> Result<(), String> {
        self.detach_render_context(false);

        let ctx = match self.ensure_layer_attached() {
            Ok(c) => c,
            Err(e) => {
                self.detach_render_context(true);
                return Err(e);
            }
        };

        // Ensure video_view stays ordered beneath WKWebView (e.g. after fullscreen transitions).
        let video_ns: &NSView = &self.video_view;
        let webview_ns: &NSView = &self.webview;
        self.parent_view.addSubview_positioned_relativeTo(
            video_ns,
            NSWindowOrderingMode::Below,
            Some(webview_ns),
        );

        let api_type = b"opengl\0";
        let mut gl_init = MpvOpenGlInitParams {
            get_proc_address: Some(resolve_gl_proc),
            get_proc_address_ctx: ptr::null_mut(),
        };
        let mut params = [
            MpvRenderParam {
                param_type: MPV_RENDER_PARAM_API_TYPE,
                data: api_type.as_ptr() as *mut c_void,
            },
            MpvRenderParam {
                param_type: MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
                data: (&mut gl_init as *mut MpvOpenGlInitParams) as *mut c_void,
            },
            MpvRenderParam {
                param_type: MPV_RENDER_PARAM_INVALID,
                data: ptr::null_mut(),
            },
        ];

        let state = global_mac_gl_state();
        let mut render_ctx: *mut MpvRenderContext = ptr::null_mut();

        unsafe {
            let _gl_guard = CglContextLock::acquire(ctx);
            let rc =
                (lib.mpv_render_context_create)(&mut render_ctx, mpv_handle, params.as_mut_ptr());
            if rc < 0 || render_ctx.is_null() {
                let err_msg = format!(
                    "创建 macOS libmpv OpenGL 渲染上下文失败: {}",
                    lib.err_str(rc)
                );
                drop(_gl_guard);
                self.detach_render_context(true);
                return Err(err_msg);
            }

            let sig = Arc::new(UpdateSignal { queued });
            let sig_raw = Arc::into_raw(sig);
            {
                let mut slot = state.render.lock();
                slot.lib = Some(lib.clone());
                slot.render_ctx = render_ctx;
                slot.update_cb_raw = sig_raw;
            }
            (lib.mpv_render_context_set_update_callback)(
                render_ctx,
                Some(on_mpv_render_update),
                sig_raw as *mut c_void,
            );
        }

        apply_wkwebview_background(&self.webview, &self.ns_window, true);
        self.sync_layout(true);
        info!("[embedded-mpv:macos] CAOpenGLLayer OpenGL render context attached");
        Ok(())
    }
}

thread_local! {
    static MAC_UI: RefCell<Option<MacEmbedUi>> = const { RefCell::new(None) };
}

// ─── Active embedded instance & EmbeddedMpvHost ──────────────────────────────

struct EmbeddedInstance {
    handle_addr: usize,
    shutdown: Arc<AtomicBool>,
    drain_thread: Option<std::thread::JoinHandle<()>>,
    ipc_path: String,
}

pub struct EmbeddedMpvHost {
    resource_dir: Option<PathBuf>,
    probed_lib_path: Option<String>,
    lib_cell: OnceLock<Result<Arc<LibMpv>, String>>,
    gl_error: Arc<SyncMutex<Option<String>>>,
    ns_view_ready: bool,
    attached: Arc<AtomicBool>,
    viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
    render_queued: Arc<AtomicBool>,
    layout_queued: Arc<AtomicBool>,
    active: SyncMutex<Option<EmbeddedInstance>>,
}

impl EmbeddedMpvHost {
    fn ensure_lib(&self) -> Result<Arc<LibMpv>, String> {
        self.lib_cell
            .get_or_init(|| {
                match load_macos_libmpv(self.resource_dir.as_deref()) {
                    Ok(l) => Ok(Arc::new(l)),
                    Err(e) => {
                        warn!("[embedded-mpv:macos] {e}");
                        Err(e)
                    }
                }
            })
            .clone()
    }

    fn loaded_lib(&self) -> Option<Arc<LibMpv>> {
        self.lib_cell.get().and_then(|r| r.as_ref().ok()).cloned()
    }

    pub fn attach_to_window(window: &WebviewWindow, resource_dir: Option<PathBuf>) -> Arc<Self> {
        ensure_c_numeric_locale();

        let ns_view_ready = window.ns_view().map(|p| !p.is_null()).unwrap_or(false);
        let probed_lib_path = collect_macos_libmpv_candidates(resource_dir.as_deref())
            .into_iter()
            .next()
            .map(|p| p.to_string_lossy().to_string());
        let lib_cell = OnceLock::new();
        let has_lib = if probed_lib_path.is_some() {
            true
        } else {
            match load_macos_libmpv(resource_dir.as_deref()) {
                Ok(l) => {
                    let _ = lib_cell.set(Ok(Arc::new(l)));
                    true
                }
                Err(e) => {
                    warn!("[embedded-mpv:macos] {e}");
                    let _ = lib_cell.set(Err(e));
                    false
                }
            }
        };

        let host = Arc::new(Self {
            resource_dir,
            probed_lib_path,
            lib_cell,
            gl_error: Arc::new(SyncMutex::new(None)),
            ns_view_ready,
            attached: Arc::new(AtomicBool::new(false)),
            viewport: Arc::new(SyncMutex::new(EmbeddedViewportRect::default())),
            render_queued: Arc::new(AtomicBool::new(false)),
            layout_queued: Arc::new(AtomicBool::new(false)),
            active: SyncMutex::new(None),
        });

        let attached = host.attached.clone();
        let gl_error = host.gl_error.clone();
        let viewport = host.viewport.clone();

        let res = window.with_webview(move |platform_webview| {
            let Some(mtm) = MainThreadMarker::new() else {
                *gl_error.lock() = Some("macOS WebView 挂载未在主线程执行".into());
                return;
            };

            let webview_ptr = platform_webview.inner() as *mut WKWebView;
            let window_ptr = platform_webview.ns_window() as *mut NSWindow;
            let Some(webview) = (unsafe { Retained::retain(webview_ptr) }) else {
                *gl_error.lock() = Some("无法获取 WKWebView 实例指针".into());
                return;
            };
            let Some(ns_window) = (unsafe { Retained::retain(window_ptr) }) else {
                *gl_error.lock() = Some("无法获取 NSWindow 实例指针".into());
                return;
            };

            // Apply opaque theme-matched idle background even if libmpv is absent.
            apply_wkwebview_background(&webview, &ns_window, false);

            if !has_lib {
                return;
            }

            let Some(parent_view) = (unsafe { webview.superview() }).or_else(|| ns_window.contentView())
            else {
                *gl_error.lock() = Some("WKWebView 缺少父级 NSView 容器".into());
                return;
            };

            // Clip partially off-screen scrolled video views to the parent window bounds.
            parent_view.setWantsLayer(true);
            if let Some(parent_layer) = parent_view.layer() {
                parent_layer.setMasksToBounds(true);
            }

            let video_view = PrismMpvView::new(mtm);
            video_view.setHidden(true);

            let video_ns: &NSView = &video_view;
            let webview_ns: &NSView = &webview;
            parent_view.addSubview_positioned_relativeTo(
                video_ns,
                NSWindowOrderingMode::Below,
                Some(webview_ns),
            );

            MAC_UI.with(|cell| {
                *cell.borrow_mut() = Some(MacEmbedUi {
                    ns_window,
                    parent_view,
                    webview,
                    video_view,
                    gl_layer: None,
                    viewport,
                    last_frame: None,
                    last_scale: 1.0,
                    last_full_surface: false,
                });
            });

            attached.store(true, Ordering::Release);
            info!("[embedded-mpv:macos] lazy NSView + CAOpenGLLayer host mounted beneath WKWebView");
        });

        if let Err(e) = res {
            warn!("[embedded-mpv:macos] failed to hook main webview: {e}");
            *host.gl_error.lock() = Some(format!("挂载 macOS 内嵌渲染层失败: {e}"));
        }

        host
    }

    pub fn support_info(&self) -> (bool, Option<String>) {
        if let Some(Err(e)) = self.lib_cell.get() {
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
        if let Some(Ok(l)) = self.lib_cell.get() {
            return (Some(l.loaded_from.clone()), Some(l.api_version.clone()));
        }
        if self.lib_cell.get().is_none() {
            if let Some(ref path) = self.probed_lib_path {
                return (Some(path.clone()), Some("内置 libmpv (按需懒加载)".to_string()));
            }
        }
        (None, None)
    }

    pub fn has_native_handle(&self) -> bool {
        self.ns_view_ready || self.attached.load(Ordering::Acquire)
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
        if !self.attached.load(Ordering::Acquire) || !self.is_alive() {
            return;
        }
        schedule_layout_sync(&self.layout_queued);
    }

    pub async fn start(&self, ipc_path: &str) -> AppResult<()> {
        let (ok, reason) = self.support_info();
        if !ok {
            return Err(AppError::msg(
                reason.unwrap_or_else(|| "内嵌播放器不可用".into()),
            ));
        }
        let lib = self.ensure_lib().map_err(AppError::msg)?;

        self.stop().await;
        ensure_c_numeric_locale();

        let handle_addr: usize = {
            let handle = unsafe { (lib.mpv_create)() };
            if handle.is_null() {
                return Err(AppError::msg("mpv_create() 返回空指针"));
            }

            let init_res: AppResult<()> = (|| {
                lib.set_opt(handle, "vo", "libmpv", true)?;
                // Zero-copy VideoToolbox decoding into CGL via IOSurface.
                lib.set_opt(handle, "hwdec", "videotoolbox,auto-safe", false)?;
                lib.set_opt(handle, "gpu-hwdec-interop", "auto", false)?;
                lib.apply_common_options(handle, ipc_path)?;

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
                return Err(e);
            }

            handle as usize
        };

        let (tx, rx) = oneshot::channel::<Result<(), String>>();
        let lib_for_gl = lib.clone();
        let queued = self.render_queued.clone();
        let gl_err_ref = self.gl_error.clone();

        DispatchQueue::main().exec_async(move || {
            let res = MAC_UI.with(|cell| {
                let Ok(mut borrow) = cell.try_borrow_mut() else {
                    return Err("macOS 内嵌渲染层正忙，无法挂载".to_string());
                };
                let Some(ui) = borrow.as_mut() else {
                    return Err("macOS 内嵌渲染层未挂载".to_string());
                };
                ui.attach_render_context(lib_for_gl, handle_addr as *mut MpvHandle, queued)
            });
            match res {
                Ok(()) => *gl_err_ref.lock() = None,
                Err(ref msg) => *gl_err_ref.lock() = Some(msg.clone()),
            }
            let _ = tx.send(res);
        });

        let attach_res = tokio::time::timeout(Duration::from_secs(5), rx)
            .await
            .map_err(|_| AppError::msg("挂载 macOS libmpv OpenGL 上下文超时"))?
            .map_err(|_| AppError::msg("AppKit 主线程取消了 libmpv 初始化"))?;

        if let Err(msg) = attach_res {
            unsafe {
                (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
            }
            return Err(AppError::msg(msg));
        }

        let shutdown = Arc::new(AtomicBool::new(false));
        let drain_thread = spawn_event_drain_thread(lib.clone(), handle_addr, shutdown.clone());

        *self.active.lock() = Some(EmbeddedInstance {
            handle_addr,
            shutdown,
            drain_thread,
            ipc_path: ipc_path.to_string(),
        });

        info!("[embedded-mpv:macos] started libmpv instance with IPC at {ipc_path}");
        Ok(())
    }

    pub async fn stop(&self) {
        let taken = self.active.lock().take();
        let Some(mut inst) = taken else {
            return;
        };
        inst.shutdown.store(true, Ordering::Release);

        // 1. Always free mpv_render_context BEFORE mpv_terminate_destroy.
        let (tx, rx) = oneshot::channel::<()>();
        DispatchQueue::main().exec_async(move || {
            MAC_UI.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(ui) = borrow.as_mut() {
                        ui.detach_render_context(true);
                    }
                }
            });
            let _ = tx.send(());
        });
        let _ = tokio::time::timeout(Duration::from_secs(2), rx).await;
        // Safety net if the main-thread closure could not run in time (e.g. teardown).
        global_mac_gl_state().detach_render_ctx();

        // 2. Wake drain thread & destroy mpv handle off the async executor.
        if let Some(lib) = self.loaded_lib() {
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
            })
            .await;
        }
        info!("[embedded-mpv:macos] stopped libmpv instance & released buffers");
    }

    pub fn stop_blocking(&self) {
        let taken = self.active.lock().take();
        let Some(mut inst) = taken else {
            return;
        };
        inst.shutdown.store(true, Ordering::Release);

        if MainThreadMarker::new().is_some() {
            MAC_UI.with(|cell| {
                if let Ok(mut borrow) = cell.try_borrow_mut() {
                    if let Some(ui) = borrow.as_mut() {
                        ui.detach_render_context(true);
                    }
                }
            });
        } else {
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            DispatchQueue::main().exec_async(move || {
                MAC_UI.with(|cell| {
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
        global_mac_gl_state().detach_render_ctx();

        if let Some(lib) = self.loaded_lib() {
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
    }
}
