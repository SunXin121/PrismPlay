use super::common::{
    clamped_surface_size, collect_existing_lib_candidates, compute_physical_viewport,
    current_idle_bg_rgb, ensure_c_numeric_locale, is_render_api_unsupported_error, rgb_to_u8,
    spawn_event_drain_thread, update_idle_bg_rgb, LibMpv, MpvD3d11Fbo, MpvD3d11InitParams,
    MpvHandle, MpvRenderContext, MpvRenderParam, MAX_VIDEO_SURFACE_DIM, MPV_RENDER_PARAM_API_TYPE,
    MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, MPV_RENDER_PARAM_D3D11_FBO,
    MPV_RENDER_PARAM_D3D11_INIT_PARAMS, MPV_RENDER_PARAM_INVALID, MPV_RENDER_PARAM_SKIP_RENDERING,
    MPV_RENDER_UPDATE_FRAME,
};
use crate::error::{AppError, AppResult};
use crate::models::EmbeddedViewportRect;
use libloading::os::windows::{
    Library as WinLibrary, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
};
use libloading::Library;
use parking_lot::Mutex as SyncMutex;
use std::ffi::{c_int, c_void};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex as StdMutex, OnceLock};
use std::time::Duration;
use tauri::WebviewWindow;
use tokio::sync::oneshot;
use tracing::{debug, info, warn};
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller2, COREWEBVIEW2_COLOR};
use windows::core::{w, IUnknown, Interface, PCWSTR};
use windows::Win32::Foundation::{
    COLORREF, HINSTANCE, HMODULE, HWND, LPARAM, LRESULT, RECT, S_FALSE, S_OK, WPARAM,
};
use windows::Win32::Graphics::Direct2D::Common::D2D_RECT_F;
use windows::Win32::Graphics::Direct3D::{
    D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP, D3D_FEATURE_LEVEL_10_0, D3D_FEATURE_LEVEL_10_1,
    D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_SDK_VERSION,
};
use windows::Win32::Graphics::DirectComposition::{
    DCompositionCreateDevice, IDCompositionDevice, IDCompositionScaleTransform,
    IDCompositionTarget, IDCompositionTransform, IDCompositionVisual,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    IDXGIAdapter, IDXGIDevice, IDXGIFactory2, IDXGIOutput, IDXGISwapChain1,
    DXGI_ERROR_DEVICE_REMOVED, DXGI_ERROR_DEVICE_RESET, DXGI_PRESENT, DXGI_SCALING_STRETCH,
    DXGI_SWAP_CHAIN_DESC1, DXGI_SWAP_CHAIN_FLAG, DXGI_SWAP_EFFECT_FLIP_DISCARD,
    DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, DXGI_USAGE_RENDER_TARGET_OUTPUT,
};
use windows::Win32::Graphics::Gdi::{
    CreateSolidBrush, DeleteObject, FillRect, InvalidateRect, HBRUSH, HDC,
};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindowLongW,
    GetWindowThreadProcessId, IsWindow, RegisterClassExW, SetWindowLongW, SetWindowPos,
    ShowWindow, CS_HREDRAW, CS_VREDRAW, GWL_STYLE, HCURSOR, HICON, HTTRANSPARENT, SIZE_MINIMIZED,
    SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
    SW_HIDE, WINDOW_EX_STYLE, WINDOW_STYLE, WM_DESTROY, WM_DPICHANGED, WM_ERASEBKGND, WM_NCHITTEST,
    WM_SIZE, WM_USER, WNDCLASSEXW, WS_CHILD, WS_CLIPCHILDREN, WS_DISABLED,
};

const MAIN_SUBCLASS_ID: usize = (WM_USER + 0x2A1) as usize;

const D3D11_SUPPORT_UNKNOWN: u8 = 0;
const D3D11_SUPPORT_AVAILABLE: u8 = 1;
const D3D11_SUPPORT_UNSUPPORTED: u8 = 2;

const ACTIVE_BACKEND_NONE: u8 = 0;
const ACTIVE_BACKEND_D3D11: u8 = 1;
const ACTIVE_BACKEND_WID: u8 = 2;

// ─── libmpv-2.dll discovery & loading ────────────────────────────────────────

fn collect_windows_libmpv_candidates(resource_dir: Option<&Path>) -> Vec<PathBuf> {
    let names = ["libmpv-2.dll", "mpv-2.dll"];
    let mut dirs = Vec::new();
    if let Some(res) = resource_dir {
        dirs.push(res.join("mpv"));
        dirs.push(res.join("lib"));
        dirs.push(res.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            dirs.push(dir.join("mpv"));
            dirs.push(dir.join("resources").join("mpv"));
            dirs.push(dir.to_path_buf());
        }
    }
    dirs.push(PathBuf::from(r"C:\Program Files\mpv"));
    dirs.push(PathBuf::from(r"C:\mpv"));
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        if !local_app_data.trim().is_empty() {
            dirs.push(PathBuf::from(local_app_data).join("Programs").join("mpv"));
        }
    }
    if let Ok(user_profile) = std::env::var("USERPROFILE") {
        if !user_profile.trim().is_empty() {
            dirs.push(
                PathBuf::from(user_profile)
                    .join("scoop")
                    .join("apps")
                    .join("mpv")
                    .join("current"),
            );
        }
    }
    collect_existing_lib_candidates(&dirs, &names)
}

fn load_windows_dll(path: &Path) -> Result<Library, libloading::Error> {
    // Allow companion DLLs placed alongside libmpv-2.dll (e.g. non-static MSYS2 builds) to resolve.
    let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS;
    unsafe {
        WinLibrary::load_with_flags(path, flags)
            .map(Library::from)
            .or_else(|_| Library::new(path))
    }
}

fn load_windows_libmpv(resource_dir: Option<&Path>) -> Result<LibMpv, String> {
    let mut last_err = String::new();
    let mut loaded: Option<(Library, String)> = None;

    for path in collect_windows_libmpv_candidates(resource_dir) {
        match load_windows_dll(&path) {
            Ok(lib) => {
                let label = path.to_string_lossy().to_string();
                info!("[embedded-mpv:win] loaded libmpv from {label}");
                loaded = Some((lib, label));
                break;
            }
            Err(e) => {
                warn!(
                    "[embedded-mpv:win] {} failed to load: {e}",
                    path.display()
                );
                last_err = format!("{}: {e}", path.display());
            }
        }
    }

    if loaded.is_none() {
        for name in ["libmpv-2.dll", "mpv-2.dll"] {
            match unsafe { Library::new(name) } {
                Ok(lib) => {
                    info!("[embedded-mpv:win] loaded system {name}");
                    loaded = Some((lib, name.to_string()));
                    break;
                }
                Err(e) => last_err = format!("{name}: {e}"),
            }
        }
    }

    let (lib, loaded_from) =
        loaded.ok_or_else(|| format!("未找到内置或系统 libmpv-2.dll 播放内核（{last_err}）"))?;
    LibMpv::from_library(lib, loaded_from)
}

// ─── WebView2 idle/transparent background coordination ───────────────────────

#[derive(Clone)]
struct WinBgTarget {
    window: WebviewWindow,
    main_hwnd_raw: isize,
    playing: Arc<AtomicBool>,
}

static WIN_BG_TARGET: OnceLock<SyncMutex<Option<WinBgTarget>>> = OnceLock::new();

fn win_bg_target_store() -> &'static SyncMutex<Option<WinBgTarget>> {
    WIN_BG_TARGET.get_or_init(|| SyncMutex::new(None))
}

fn idle_bg_colorref() -> COLORREF {
    let (r, g, b) = current_idle_bg_rgb();
    let (rb, gb, bb) = rgb_to_u8(r, g, b);
    COLORREF((rb as u32) | ((gb as u32) << 8) | ((bb as u32) << 16))
}

fn idle_bg_webview_color() -> COREWEBVIEW2_COLOR {
    let (r, g, b) = current_idle_bg_rgb();
    let (rb, gb, bb) = rgb_to_u8(r, g, b);
    COREWEBVIEW2_COLOR {
        A: 255,
        R: rb,
        G: gb,
        B: bb,
    }
}

fn apply_webview_background(window: &WebviewWindow, transparent: bool) {
    let color = if transparent {
        COREWEBVIEW2_COLOR {
            A: 0,
            R: 0,
            G: 0,
            B: 0,
        }
    } else {
        idle_bg_webview_color()
    };
    let res = window.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        unsafe {
            match controller.cast::<ICoreWebView2Controller2>() {
                Ok(c2) => {
                    if let Err(e) = c2.SetDefaultBackgroundColor(color) {
                        warn!(
                            "[embedded-mpv:win] SetDefaultBackgroundColor(transparent={transparent}) failed: {e}"
                        );
                    }
                }
                Err(e) => {
                    warn!("[embedded-mpv:win] ICoreWebView2Controller2 unavailable: {e}");
                }
            }
        }
    });
    if let Err(e) = res {
        debug!("[embedded-mpv:win] with_webview background update skipped: {e}");
    }
}

/// Update the opaque fallback color used by WebView2 & host HWND whenever embedded video is idle.
/// Prevents bright/light themes from flashing stark white or black backing regions.
pub fn set_webview_idle_background(r: f64, g: f64, b: f64) {
    let _ = update_idle_bg_rgb(r, g, b);
    let target = win_bg_target_store().lock().clone();
    if let Some(t) = target {
        let hwnd = HWND(t.main_hwnd_raw as *mut c_void);
        unsafe {
            if !hwnd.is_invalid() && IsWindow(Some(hwnd)).as_bool() {
                let _ = InvalidateRect(Some(hwnd), None, true);
            }
        }
        if !t.playing.load(Ordering::Acquire) {
            apply_webview_background(&t.window, false);
        }
    }
}

// ─── Render wakeup signal & Win32 window subclass ────────────────────────────

struct RenderSignal {
    lock: StdMutex<bool>,
    cv: Condvar,
    frame_dirty: AtomicBool,
    viewport_dirty: AtomicBool,
    stop_requested: AtomicBool,
}

impl RenderSignal {
    fn new() -> Self {
        Self {
            lock: StdMutex::new(false),
            cv: Condvar::new(),
            frame_dirty: AtomicBool::new(false),
            viewport_dirty: AtomicBool::new(true),
            stop_requested: AtomicBool::new(false),
        }
    }

    fn wake(&self) {
        if let Ok(mut pending) = self.lock.lock() {
            *pending = true;
            self.cv.notify_one();
        }
    }

    fn notify_frame(&self) {
        self.frame_dirty.store(true, Ordering::Release);
        self.wake();
    }

    fn notify_viewport(&self) {
        self.viewport_dirty.store(true, Ordering::Release);
        self.wake();
    }

    fn request_stop(&self) {
        self.stop_requested.store(true, Ordering::Release);
        self.wake();
    }

    fn wait_until_notified(&self) {
        let Ok(mut pending) = self.lock.lock() else {
            return;
        };
        while !*pending
            && !self.frame_dirty.load(Ordering::Acquire)
            && !self.viewport_dirty.load(Ordering::Acquire)
            && !self.stop_requested.load(Ordering::Acquire)
        {
            pending = match self.cv.wait(pending) {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
        }
        *pending = false;
    }
}

struct SubclassState {
    viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
    webview_hwnd_raw: Arc<AtomicIsize>,
    active_signal: Arc<SyncMutex<Option<Arc<RenderSignal>>>>,
    dcomp_child_hwnd_raw: Arc<AtomicIsize>,
    wid_hwnd_raw: Arc<AtomicIsize>,
}

unsafe extern "system" fn main_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    uid_subclass: usize,
    dw_ref_data: usize,
) -> LRESULT {
    match msg {
        WM_ERASEBKGND => {
            let hdc = HDC(wparam.0 as *mut c_void);
            if !hdc.is_invalid() {
                let mut rc = RECT::default();
                if GetClientRect(hwnd, &mut rc).is_ok() {
                    let brush = CreateSolidBrush(idle_bg_colorref());
                    if !brush.is_invalid() {
                        FillRect(hdc, &rc, brush);
                        let _ = DeleteObject(brush.into());
                        return LRESULT(1);
                    }
                }
            }
        }
        WM_SIZE if wparam.0 != SIZE_MINIMIZED as usize => {
            if dw_ref_data != 0 {
                let st = &*(dw_ref_data as *const SubclassState);
                let webview_hwnd = HWND(st.webview_hwnd_raw.load(Ordering::Acquire) as *mut c_void);

                let dcomp_child =
                    HWND(st.dcomp_child_hwnd_raw.load(Ordering::Acquire) as *mut c_void);
                if !dcomp_child.is_invalid() && IsWindow(Some(dcomp_child)).as_bool() {
                    sync_full_child_hwnd(hwnd, dcomp_child, webview_hwnd);
                }

                let wid_hwnd = HWND(st.wid_hwnd_raw.load(Ordering::Acquire) as *mut c_void);
                if !wid_hwnd.is_invalid() && IsWindow(Some(wid_hwnd)).as_bool() {
                    let rect = *st.viewport.lock();
                    sync_wid_child_hwnd(hwnd, wid_hwnd, webview_hwnd, rect);
                }

                if let Some(sig) = st.active_signal.lock().clone() {
                    sig.notify_viewport();
                }
            }
        }
        WM_DPICHANGED => {
            if dw_ref_data != 0 {
                let st = &*(dw_ref_data as *const SubclassState);
                if let Some(sig) = st.active_signal.lock().clone() {
                    sig.notify_viewport();
                }
            }
        }
        WM_DESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(main_subclass_proc), uid_subclass);
            if dw_ref_data != 0 {
                drop(Arc::from_raw(dw_ref_data as *const SubclassState));
            }
        }
        _ => {}
    }

    DefSubclassProc(hwnd, msg, wparam, lparam)
}

// ─── Helper disabled child HWND (for DComp fallback & legacy libmpv < 0.42 wid) ─

unsafe extern "system" fn video_host_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_ERASEBKGND => LRESULT(1),
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

fn ensure_video_host_class() -> HINSTANCE {
    unsafe {
        let hinstance = GetModuleHandleW(PCWSTR::null())
            .map(HINSTANCE::from)
            .unwrap_or_default();
        let class_name = w!("PRISMPLAY_MPV_HOST");
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(video_host_wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: HICON::default(),
            hCursor: HCURSOR::default(),
            hbrBackground: HBRUSH::default(),
            lpszMenuName: PCWSTR::null(),
            lpszClassName: class_name,
            hIconSm: HICON::default(),
        };
        // Ignore non-zero "already registered" races within the same process.
        let _ = RegisterClassExW(&wc);
        hinstance
    }
}

unsafe fn create_disabled_video_child_hwnd(
    main_hwnd: HWND,
    webview_hwnd: HWND,
    width: i32,
    height: i32,
) -> Result<HWND, String> {
    if main_hwnd.is_invalid() || !IsWindow(Some(main_hwnd)).as_bool() {
        return Err("主窗口 HWND 无效".into());
    }
    let hinstance = ensure_video_host_class();
    // Deliberately omit WS_CLIPSIBLINGS so DWM flip-model surfaces beneath WRY_WEBVIEW are not clipped.
    let style: WINDOW_STYLE = WS_CHILD | WS_DISABLED;
    let hwnd = CreateWindowExW(
        WINDOW_EX_STYLE::default(),
        w!("PRISMPLAY_MPV_HOST"),
        PCWSTR::null(),
        style,
        0,
        0,
        width.max(1),
        height.max(1),
        Some(main_hwnd),
        None,
        Some(hinstance),
        None,
    )
    .map_err(|e| format!("创建视频宿主子窗口失败: {e}"))?;

    // Place strictly behind WRY_WEBVIEW (NOT HWND_BOTTOM, avoiding root Z-order fighting).
    if !webview_hwnd.is_invalid() && IsWindow(Some(webview_hwnd)).as_bool() {
        let _ = SetWindowPos(
            hwnd,
            Some(webview_hwnd),
            0,
            0,
            0,
            0,
            SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
        );
    }
    Ok(hwnd)
}

unsafe fn sync_full_child_hwnd(main_hwnd: HWND, child_hwnd: HWND, webview_hwnd: HWND) {
    let mut rc = RECT::default();
    if GetClientRect(main_hwnd, &mut rc).is_err() {
        return;
    }
    let w = (rc.right - rc.left).max(1);
    let h = (rc.bottom - rc.top).max(1);
    let (insert_after, flags) =
        if !webview_hwnd.is_invalid() && IsWindow(Some(webview_hwnd)).as_bool() {
            (
                Some(webview_hwnd),
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS,
            )
        } else {
            (
                None,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS,
            )
        };
    let _ = SetWindowPos(child_hwnd, insert_after, 0, 0, w, h, flags);
}

unsafe fn sync_wid_child_hwnd(
    main_hwnd: HWND,
    video_hwnd: HWND,
    webview_hwnd: HWND,
    rect: EmbeddedViewportRect,
) {
    let mut rc = RECT::default();
    if GetClientRect(main_hwnd, &mut rc).is_err() {
        return;
    }
    let win_pw = rc.right - rc.left;
    let win_ph = rc.bottom - rc.top;
    if win_pw < 2 || win_ph < 2 {
        let _ = ShowWindow(video_hwnd, SW_HIDE);
        return;
    }
    let vp = compute_physical_viewport(rect, win_pw, win_ph, win_pw as f64, win_ph as f64);
    if !vp.intersects {
        let _ = ShowWindow(video_hwnd, SW_HIDE);
        return;
    }
    let (insert_after, flags) =
        if !webview_hwnd.is_invalid() && IsWindow(Some(webview_hwnd)).as_bool() {
            (
                Some(webview_hwnd),
                SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS,
            )
        } else {
            (
                None,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS,
            )
        };
    let _ = SetWindowPos(
        video_hwnd,
        insert_after,
        vp.x,
        vp.y,
        vp.width.max(1),
        vp.height.max(1),
        flags,
    );
}

fn is_on_window_thread(main_hwnd_raw: isize) -> bool {
    let hwnd = HWND(main_hwnd_raw as *mut c_void);
    if hwnd.is_invalid() {
        return false;
    }
    unsafe {
        let win_tid = GetWindowThreadProcessId(hwnd, None);
        win_tid != 0 && win_tid == GetCurrentThreadId()
    }
}

fn destroy_hwnd_on_ui_thread(window: &WebviewWindow, main_hwnd_raw: isize, hwnd_raw: isize) {
    if hwnd_raw == 0 {
        return;
    }
    if is_on_window_thread(main_hwnd_raw) {
        let h = HWND(hwnd_raw as *mut c_void);
        unsafe {
            if !h.is_invalid() && IsWindow(Some(h)).as_bool() {
                let _ = DestroyWindow(h);
            }
        }
    } else {
        let _ = window.run_on_main_thread(move || {
            let h = HWND(hwnd_raw as *mut c_void);
            unsafe {
                if !h.is_invalid() && IsWindow(Some(h)).as_bool() {
                    let _ = DestroyWindow(h);
                }
            }
        });
    }
}

// ─── D3D11 + DirectComposition render thread (mpv 0.42+ `d3d11` render API) ──

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn init_mta() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self {
            should_uninit: hr == S_OK || hr == S_FALSE,
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

unsafe extern "C" fn on_mpv_render_update(cb_ctx: *mut c_void) {
    if cb_ctx.is_null() {
        return;
    }
    let _ = std::panic::catch_unwind(|| {
        let sig = &*(cb_ctx as *const RenderSignal);
        sig.notify_frame();
    });
}

enum D3d11InitError {
    TargetHwndFailed(String),
    ApiUnsupported(String),
    Other(String),
}

struct D3d11Pipeline {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    factory2: IDXGIFactory2,
    dcomp_device: IDCompositionDevice,
    dcomp_target: IDCompositionTarget,
    root_visual: IDCompositionVisual,
    video_visual: IDCompositionVisual,
    scale_transform: Option<IDCompositionScaleTransform>,
    swap_chain: Option<IDXGISwapChain1>,
    swap_w: u32,
    swap_h: u32,
    last_clip: (i32, i32),
    last_offset: (i32, i32),
    last_scale: (f32, f32),
    has_frame: bool,
}

impl D3d11Pipeline {
    fn create(target_hwnd: HWND) -> Result<Self, D3d11InitError> {
        let feature_levels = [
            D3D_FEATURE_LEVEL_11_1,
            D3D_FEATURE_LEVEL_11_0,
            D3D_FEATURE_LEVEL_10_1,
            D3D_FEATURE_LEVEL_10_0,
        ];
        let mut device: Option<ID3D11Device> = None;
        let mut context: Option<ID3D11DeviceContext> = None;

        let hw_res = unsafe {
            D3D11CreateDevice(
                None::<&IDXGIAdapter>,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(feature_levels.as_slice()),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
        };
        if let Err(hw_err) = hw_res {
            warn!("[embedded-mpv:win] hardware D3D11CreateDevice failed ({hw_err}), trying WARP");
            unsafe {
                D3D11CreateDevice(
                    None::<&IDXGIAdapter>,
                    D3D_DRIVER_TYPE_WARP,
                    HMODULE::default(),
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    Some(&feature_levels),
                    D3D11_SDK_VERSION,
                    Some(&mut device),
                    None,
                    Some(&mut context),
                )
            }
            .map_err(|e| D3d11InitError::Other(format!("创建 D3D11 设备失败: {e}")))?;
        }

        let device =
            device.ok_or_else(|| D3d11InitError::Other("D3D11CreateDevice 返回空设备".into()))?;
        let context = context
            .ok_or_else(|| D3d11InitError::Other("D3D11CreateDevice 返回空上下文".into()))?;

        // Required for zero-copy d3d11va hardware decoding on mpv's decoder thread.
        if let Ok(mt) = device.cast::<ID3D11Multithread>() {
            unsafe {
                let _ = mt.SetMultithreadProtected(true);
            }
        }

        let dxgi_device: IDXGIDevice = device
            .cast()
            .map_err(|e| D3d11InitError::Other(format!("获取 IDXGIDevice 失败: {e}")))?;
        let adapter: IDXGIAdapter = unsafe { dxgi_device.GetAdapter() }
            .map_err(|e| D3d11InitError::Other(format!("获取 IDXGIAdapter 失败: {e}")))?;
        let factory2: IDXGIFactory2 = unsafe { adapter.GetParent() }
            .map_err(|e| D3d11InitError::Other(format!("获取 IDXGIFactory2 失败: {e}")))?;

        let dcomp_device: IDCompositionDevice = unsafe { DCompositionCreateDevice(&dxgi_device) }
            .map_err(|e| D3d11InitError::Other(format!("初始化 DirectComposition 失败: {e}")))?;

        // `topmost = false` mounts our visual tree strictly BEHIND child HWNDs (WRY_WEBVIEW).
        let dcomp_target = unsafe { dcomp_device.CreateTargetForHwnd(target_hwnd, false) }
            .map_err(|e| {
                D3d11InitError::TargetHwndFailed(format!("绑定 DirectComposition 窗口目标失败: {e}"))
            })?;

        let root_visual = unsafe { dcomp_device.CreateVisual() }
            .map_err(|e| D3d11InitError::Other(format!("创建 DComp 根视觉节点失败: {e}")))?;
        let video_visual = unsafe { dcomp_device.CreateVisual() }
            .map_err(|e| D3d11InitError::Other(format!("创建 DComp 视频视觉节点失败: {e}")))?;
        let scale_transform = unsafe { dcomp_device.CreateScaleTransform() }.ok();

        unsafe {
            root_visual
                .AddVisual(&video_visual, true, None::<&IDCompositionVisual>)
                .map_err(|e| D3d11InitError::Other(format!("挂载视频视觉节点失败: {e}")))?;
            dcomp_target
                .SetRoot(&root_visual)
                .map_err(|e| D3d11InitError::Other(format!("设置 DComp 根节点失败: {e}")))?;
            let _ = dcomp_device.Commit();
        }

        Ok(Self {
            device,
            context,
            factory2,
            dcomp_device,
            dcomp_target,
            root_visual,
            video_visual,
            scale_transform,
            swap_chain: None,
            swap_w: 0,
            swap_h: 0,
            last_clip: (0, 0),
            last_offset: (i32::MIN, i32::MIN),
            last_scale: (1.0, 1.0),
            has_frame: false,
        })
    }

    fn release_swap_chain(&mut self) {
        if self.swap_chain.is_some() {
            unsafe {
                let _ = self.video_visual.SetContent(None::<&IUnknown>);
                let _ = self.dcomp_device.Commit();
                self.context.ClearState();
                self.context.Flush();
            }
            self.swap_chain = None;
            self.swap_w = 0;
            self.swap_h = 0;
            self.has_frame = false;
        }
    }

    fn create_composition_swap_chain(&self, w: u32, h: u32) -> Result<IDXGISwapChain1, String> {
        let mut desc = DXGI_SWAP_CHAIN_DESC1 {
            Width: w,
            Height: h,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            Stereo: false.into(),
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
            BufferCount: 2,
            Scaling: DXGI_SCALING_STRETCH,
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
            AlphaMode: DXGI_ALPHA_MODE_IGNORE,
            Flags: 0,
        };
        unsafe {
            self.factory2
                .CreateSwapChainForComposition(&self.device, &desc, None::<&IDXGIOutput>)
                .or_else(|_| {
                    desc.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL;
                    self.factory2.CreateSwapChainForComposition(
                        &self.device,
                        &desc,
                        None::<&IDXGIOutput>,
                    )
                })
                .map_err(|e| format!("创建 DXGI 合成交换链失败 ({w}x{h}): {e}"))
        }
    }

    /// Returns `(resized, needs_commit)`.
    fn ensure_swap_chain(&mut self, w: u32, h: u32) -> Result<(bool, bool), String> {
        if self.swap_chain.is_some() && self.swap_w == w && self.swap_h == h {
            return Ok((false, false));
        }

        if let Some(ref sc) = self.swap_chain {
            unsafe {
                self.context.ClearState();
                self.context.Flush();
                if sc
                    .ResizeBuffers(
                        2,
                        w,
                        h,
                        DXGI_FORMAT_B8G8R8A8_UNORM,
                        DXGI_SWAP_CHAIN_FLAG(0),
                    )
                    .is_ok()
                {
                    self.swap_w = w;
                    self.swap_h = h;
                    self.has_frame = false;
                    return Ok((true, true));
                }
            }
            self.release_swap_chain();
        }

        let sc = self.create_composition_swap_chain(w, h)?;
        unsafe {
            self.video_visual
                .SetContent(&sc)
                .map_err(|e| format!("绑定交换链到 DComp 视觉节点失败: {e}"))?;
        }
        self.swap_chain = Some(sc);
        self.swap_w = w;
        self.swap_h = h;
        self.has_frame = false;
        Ok((true, true))
    }

    fn teardown(&mut self) {
        self.release_swap_chain();
        unsafe {
            let _ = self.root_visual.RemoveAllVisuals();
            let _ = self.dcomp_target.SetRoot(None::<&IDCompositionVisual>);
            let _ = self.dcomp_device.Commit();
        }
    }
}

fn skip_mpv_frame(lib: &LibMpv, render_ctx: *mut MpvRenderContext) {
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
        (lib.mpv_render_context_render)(render_ctx, params.as_mut_ptr());
        (lib.mpv_render_context_report_swap)(render_ctx);
    }
}

fn spawn_d3d11_render_thread(
    lib: Arc<LibMpv>,
    handle_addr: usize,
    main_hwnd_raw: isize,
    target_hwnd_raw: isize,
    viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
    signal: Arc<RenderSignal>,
    shutdown: Arc<AtomicBool>,
    init_tx: oneshot::Sender<Result<(), D3d11InitError>>,
) -> Result<std::thread::JoinHandle<()>, String> {
    std::thread::Builder::new()
        .name("prismplay-libmpv-d3d11".into())
        .spawn(move || {
            let _com = ComGuard::init_mta();
            let main_hwnd = HWND(main_hwnd_raw as *mut c_void);
            let target_hwnd = HWND(target_hwnd_raw as *mut c_void);

            let mut pipeline = match D3d11Pipeline::create(target_hwnd) {
                Ok(p) => p,
                Err(e) => {
                    let _ = init_tx.send(Err(e));
                    return;
                }
            };

            let api_type = b"d3d11\0";
            let mut d3d_init = MpvD3d11InitParams {
                device: pipeline.device.as_raw(),
            };
            let mut params = [
                MpvRenderParam {
                    param_type: MPV_RENDER_PARAM_API_TYPE,
                    data: api_type.as_ptr() as *mut c_void,
                },
                MpvRenderParam {
                    param_type: MPV_RENDER_PARAM_D3D11_INIT_PARAMS,
                    data: (&mut d3d_init as *mut MpvD3d11InitParams) as *mut c_void,
                },
                MpvRenderParam {
                    param_type: MPV_RENDER_PARAM_INVALID,
                    data: ptr::null_mut(),
                },
            ];

            let mut render_ctx: *mut MpvRenderContext = ptr::null_mut();
            let rc = unsafe {
                (lib.mpv_render_context_create)(
                    &mut render_ctx,
                    handle_addr as *mut MpvHandle,
                    params.as_mut_ptr(),
                )
            };
            if rc < 0 || render_ctx.is_null() {
                pipeline.teardown();
                let msg = format!("创建 libmpv D3D11 渲染上下文失败: {}", lib.err_str(rc));
                let err = if is_render_api_unsupported_error(rc) {
                    D3d11InitError::ApiUnsupported(msg)
                } else {
                    D3d11InitError::Other(msg)
                };
                let _ = init_tx.send(Err(err));
                return;
            }

            let sig_raw = Arc::into_raw(signal.clone());
            unsafe {
                (lib.mpv_render_context_set_update_callback)(
                    render_ctx,
                    Some(on_mpv_render_update),
                    sig_raw as *mut c_void,
                );
            }

            let _ = init_tx.send(Ok(()));
            info!("[embedded-mpv:win] D3D11 + DirectComposition render context attached");

            while !signal.stop_requested.load(Ordering::Acquire) {
                signal.frame_dirty.swap(false, Ordering::AcqRel);
                let _vp_dirty = signal.viewport_dirty.swap(false, Ordering::AcqRel);

                let flags = unsafe { (lib.mpv_render_context_update)(render_ctx) };
                let has_new_frame = (flags & MPV_RENDER_UPDATE_FRAME) != 0;

                let mut client_rc = RECT::default();
                let window_ok = unsafe {
                    IsWindow(Some(main_hwnd)).as_bool()
                        && GetClientRect(main_hwnd, &mut client_rc).is_ok()
                };
                if !window_ok {
                    if has_new_frame {
                        skip_mpv_frame(&lib, render_ctx);
                    }
                    pipeline.release_swap_chain();
                    if !unsafe { IsWindow(Some(main_hwnd)).as_bool() } {
                        break;
                    }
                    signal.wait_until_notified();
                    continue;
                }

                let win_pw = client_rc.right - client_rc.left;
                let win_ph = client_rc.bottom - client_rc.top;
                let rect = *viewport.lock();
                let vp = if win_pw >= 2 && win_ph >= 2 {
                    compute_physical_viewport(rect, win_pw, win_ph, win_pw as f64, win_ph as f64)
                } else {
                    compute_physical_viewport(
                        EmbeddedViewportRect::default(),
                        1,
                        1,
                        1.0,
                        1.0,
                    )
                };

                if !vp.intersects {
                    pipeline.release_swap_chain();
                    if has_new_frame {
                        skip_mpv_frame(&lib, render_ctx);
                    }
                    signal.wait_until_notified();
                    continue;
                }

                let mut needs_commit = false;

                if pipeline.last_clip != (vp.win_w, vp.win_h) {
                    let clip = D2D_RECT_F {
                        left: 0.0,
                        top: 0.0,
                        right: vp.win_w as f32,
                        bottom: vp.win_h as f32,
                    };
                    unsafe {
                        let _ = pipeline.root_visual.SetClip2(&clip);
                    }
                    pipeline.last_clip = (vp.win_w, vp.win_h);
                    needs_commit = true;
                }

                if pipeline.last_offset != (vp.x, vp.y) {
                    unsafe {
                        let _ = pipeline.video_visual.SetOffsetX2(vp.x as f32);
                        let _ = pipeline.video_visual.SetOffsetY2(vp.y as f32);
                    }
                    pipeline.last_offset = (vp.x, vp.y);
                    needs_commit = true;
                }

                let (tw_i, th_i) =
                    clamped_surface_size(vp.width, vp.height, MAX_VIDEO_SURFACE_DIM);
                let tw = tw_i as u32;
                let th = th_i as u32;

                let (sx, sy) = if tw_i != vp.width || th_i != vp.height {
                    (vp.width as f32 / tw_i as f32, vp.height as f32 / th_i as f32)
                } else {
                    (1.0, 1.0)
                };
                if (pipeline.last_scale.0 - sx).abs() > 1e-4
                    || (pipeline.last_scale.1 - sy).abs() > 1e-4
                {
                    unsafe {
                        if (sx - 1.0).abs() <= 1e-4 && (sy - 1.0).abs() <= 1e-4 {
                            let _ = pipeline
                                .video_visual
                                .SetTransform(None::<&IDCompositionTransform>);
                        } else if let Some(ref st) = pipeline.scale_transform {
                            let _ = st.SetScaleX2(sx);
                            let _ = st.SetScaleY2(sy);
                            let _ = pipeline.video_visual.SetTransform(st);
                        }
                    }
                    pipeline.last_scale = (sx, sy);
                    needs_commit = true;
                }

                let (resized, sc_commit) = match pipeline.ensure_swap_chain(tw, th) {
                    Ok(v) => v,
                    Err(e) => {
                        warn!("[embedded-mpv:win] {e}");
                        if has_new_frame {
                            skip_mpv_frame(&lib, render_ctx);
                        }
                        signal.wait_until_notified();
                        continue;
                    }
                };
                needs_commit |= sc_commit;

                if has_new_frame || resized || !pipeline.has_frame {
                    let was_first = !pipeline.has_frame;
                    if let Some(ref sc) = pipeline.swap_chain {
                        let back_buf: windows::core::Result<ID3D11Texture2D> =
                            unsafe { sc.GetBuffer(0) };
                        match back_buf {
                            Ok(tex) => {
                                let mut fbo = MpvD3d11Fbo { tex: tex.as_raw() };
                                let mut block: c_int = 0;
                                let mut rparams = [
                                    MpvRenderParam {
                                        param_type: MPV_RENDER_PARAM_D3D11_FBO,
                                        data: (&mut fbo as *mut MpvD3d11Fbo) as *mut c_void,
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
                                    // Per mpv/render_d3d11.h, clear non-mpv stages before rendering.
                                    pipeline.context.ClearState();
                                    let rrc = (lib.mpv_render_context_render)(
                                        render_ctx,
                                        rparams.as_mut_ptr(),
                                    );
                                    if rrc < 0 {
                                        debug!(
                                            "[embedded-mpv:win] mpv_render_context_render failed: {}",
                                            lib.err_str(rrc)
                                        );
                                    }
                                }
                                drop(tex);

                                let hr = unsafe { sc.Present(0, DXGI_PRESENT(0)) };
                                if has_new_frame {
                                    unsafe {
                                        (lib.mpv_render_context_report_swap)(render_ctx);
                                    }
                                }
                                if hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET
                                {
                                    warn!(
                                        "[embedded-mpv:win] DXGI device lost ({hr:?}); stopping D3D11 render loop"
                                    );
                                    shutdown.store(true, Ordering::Release);
                                    break;
                                }
                                if hr.is_ok() {
                                    pipeline.has_frame = true;
                                    if was_first {
                                        needs_commit = true;
                                    }
                                }
                            }
                            Err(e) => {
                                warn!("[embedded-mpv:win] GetBuffer(0) failed: {e}");
                                if has_new_frame {
                                    skip_mpv_frame(&lib, render_ctx);
                                }
                            }
                        }
                    }
                }

                if needs_commit {
                    unsafe {
                        let _ = pipeline.dcomp_device.Commit();
                    }
                }

                signal.wait_until_notified();
            }

            // Always free mpv_render_context BEFORE returning so mpv_terminate_destroy runs after.
            unsafe {
                (lib.mpv_render_context_set_update_callback)(render_ctx, None, ptr::null_mut());
                (lib.mpv_render_context_free)(render_ctx);
                drop(Arc::from_raw(sig_raw));
            }
            pipeline.teardown();
            debug!("[embedded-mpv:win] D3D11 render thread exited cleanly");
        })
        .map_err(|e| format!("启动 D3D11 渲染线程失败: {e}"))
}

// ─── Active embedded instance & EmbeddedMpvHost ──────────────────────────────

enum ActiveRenderer {
    D3d11 {
        signal: Arc<RenderSignal>,
        render_thread: Option<std::thread::JoinHandle<()>>,
        dcomp_child_hwnd_raw: isize,
    },
    Wid {
        video_hwnd_raw: isize,
    },
}

struct EmbeddedInstance {
    handle_addr: usize,
    shutdown: Arc<AtomicBool>,
    drain_thread: Option<std::thread::JoinHandle<()>>,
    renderer: ActiveRenderer,
}

pub struct EmbeddedMpvHost {
    window: WebviewWindow,
    main_hwnd_raw: Option<isize>,
    webview_hwnd_raw: Arc<AtomicIsize>,
    resource_dir: Option<PathBuf>,
    probed_lib_path: Option<String>,
    lib_cell: OnceLock<Result<Arc<LibMpv>, String>>,
    host_error: Arc<SyncMutex<Option<String>>>,
    attached: Arc<AtomicBool>,
    playing: Arc<AtomicBool>,
    d3d11_support: AtomicU8,
    active_backend: AtomicU8,
    viewport: Arc<SyncMutex<EmbeddedViewportRect>>,
    active_signal: Arc<SyncMutex<Option<Arc<RenderSignal>>>>,
    dcomp_child_hwnd_raw: Arc<AtomicIsize>,
    wid_hwnd_raw: Arc<AtomicIsize>,
    active: SyncMutex<Option<EmbeddedInstance>>,
}

impl EmbeddedMpvHost {
    fn ensure_lib(&self) -> Result<Arc<LibMpv>, String> {
        self.lib_cell
            .get_or_init(|| {
                match load_windows_libmpv(self.resource_dir.as_deref()) {
                    Ok(l) => Ok(Arc::new(l)),
                    Err(e) => {
                        warn!("[embedded-mpv:win] {e}");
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

        let main_hwnd_raw = window.hwnd().ok().map(|h| h.0 as isize).filter(|&v| v != 0);
        let probed_lib_path = collect_windows_libmpv_candidates(resource_dir.as_deref())
            .into_iter()
            .next()
            .map(|p| p.to_string_lossy().to_string());
        let lib_cell = OnceLock::new();
        let has_lib = if probed_lib_path.is_some() {
            true
        } else {
            match load_windows_libmpv(resource_dir.as_deref()) {
                Ok(l) => {
                    let _ = lib_cell.set(Ok(Arc::new(l)));
                    true
                }
                Err(e) => {
                    warn!("[embedded-mpv:win] {e}");
                    let _ = lib_cell.set(Err(e));
                    false
                }
            }
        };

        let host = Arc::new(Self {
            window: window.clone(),
            main_hwnd_raw,
            webview_hwnd_raw: Arc::new(AtomicIsize::new(0)),
            resource_dir,
            probed_lib_path,
            lib_cell,
            host_error: Arc::new(SyncMutex::new(if main_hwnd_raw.is_none() {
                Some("无法获取主窗口 Win32 HWND".into())
            } else {
                None
            })),
            attached: Arc::new(AtomicBool::new(false)),
            playing: Arc::new(AtomicBool::new(false)),
            d3d11_support: AtomicU8::new(D3D11_SUPPORT_UNKNOWN),
            active_backend: AtomicU8::new(ACTIVE_BACKEND_NONE),
            viewport: Arc::new(SyncMutex::new(EmbeddedViewportRect::default())),
            active_signal: Arc::new(SyncMutex::new(None)),
            dcomp_child_hwnd_raw: Arc::new(AtomicIsize::new(0)),
            wid_hwnd_raw: Arc::new(AtomicIsize::new(0)),
            active: SyncMutex::new(None),
        });

        let Some(hwnd_raw) = main_hwnd_raw else {
            return host;
        };

        *win_bg_target_store().lock() = Some(WinBgTarget {
            window: window.clone(),
            main_hwnd_raw: hwnd_raw,
            playing: host.playing.clone(),
        });

        let attached = host.attached.clone();
        let host_error = host.host_error.clone();
        let webview_hwnd_store = host.webview_hwnd_raw.clone();
        let subclass_state = Arc::new(SubclassState {
            viewport: host.viewport.clone(),
            webview_hwnd_raw: host.webview_hwnd_raw.clone(),
            active_signal: host.active_signal.clone(),
            dcomp_child_hwnd_raw: host.dcomp_child_hwnd_raw.clone(),
            wid_hwnd_raw: host.wid_hwnd_raw.clone(),
        });

        let res = window.with_webview(move |platform_webview| {
            let controller = platform_webview.controller();
            let main_hwnd = HWND(hwnd_raw as *mut c_void);

            unsafe {
                // Keep WebView2 opaque with the active theme color while idle; alpha cutout
                // (`A = 0`) is enabled only while embedded playback is active.
                if let Ok(c2) = controller.cast::<ICoreWebView2Controller2>() {
                    let _ = c2.SetDefaultBackgroundColor(idle_bg_webview_color());
                } else {
                    warn!("[embedded-mpv:win] ICoreWebView2Controller2 not available");
                }

                let mut wv_hwnd = HWND::default();
                if controller.ParentWindow(&mut wv_hwnd).is_ok() && !wv_hwnd.is_invalid() {
                    webview_hwnd_store.store(wv_hwnd.0 as isize, Ordering::Release);
                }

                // Match wry's native-surface overlay setup: ensure WS_CLIPCHILDREN is unset on the
                // top-level HWND so DComp/DXGI surfaces beneath WRY_WEBVIEW remain visible.
                let style = GetWindowLongW(main_hwnd, GWL_STYLE);
                let clip_flag = WS_CLIPCHILDREN.0 as i32;
                if (style & clip_flag) != 0 {
                    SetWindowLongW(main_hwnd, GWL_STYLE, style & !clip_flag);
                }

                if has_lib {
                    let raw = Arc::into_raw(subclass_state) as usize;
                    if !SetWindowSubclass(
                        main_hwnd,
                        Some(main_subclass_proc),
                        MAIN_SUBCLASS_ID,
                        raw,
                    )
                    .as_bool()
                    {
                        drop(Arc::from_raw(raw as *const SubclassState));
                        warn!("[embedded-mpv:win] SetWindowSubclass failed; resize tracking will rely on frontend observer");
                    }
                    attached.store(true, Ordering::Release);
                    info!("[embedded-mpv:win] WebView2 host attached (lazy D3D11/DirectComposition ready)");
                }
            }
        });

        if let Err(e) = res {
            warn!("[embedded-mpv:win] failed to hook main webview: {e}");
            *host.host_error.lock() = Some(format!("挂载 Windows 内嵌渲染宿主失败: {e}"));
        }

        host
    }

    pub fn support_info(&self) -> (bool, Option<String>) {
        if let Some(Err(e)) = self.lib_cell.get() {
            return (false, Some(e.clone()));
        }
        if let Some(ref e) = *self.host_error.lock() {
            return (false, Some(e.clone()));
        }
        if self.main_hwnd_raw.is_none() || !self.attached.load(Ordering::Acquire) {
            return (false, Some("内嵌渲染层尚未就绪".into()));
        }
        (true, None)
    }

    pub fn is_supported(&self) -> bool {
        self.support_info().0
    }

    pub fn backend_mode(&self) -> &'static str {
        if !self.is_supported() {
            return "unavailable";
        }
        match self.active_backend.load(Ordering::Acquire) {
            ACTIVE_BACKEND_D3D11 => return "libmpv-d3d11",
            ACTIVE_BACKEND_WID => return "libmpv-wid",
            _ => {}
        }
        match self.d3d11_support.load(Ordering::Acquire) {
            D3D11_SUPPORT_AVAILABLE => "libmpv-d3d11",
            D3D11_SUPPORT_UNSUPPORTED => "libmpv-wid",
            _ => match self.loaded_lib() {
                Some(l) if !l.supports_d3d11_api_hint() => "libmpv-wid",
                _ => "libmpv-d3d11",
            },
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
        self.main_hwnd_raw.is_some()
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
        if let Some(sig) = self.active_signal.lock().clone() {
            sig.notify_viewport();
            return;
        }
        let wid_raw = self.wid_hwnd_raw.load(Ordering::Acquire);
        if wid_raw != 0 {
            if let Some(main_raw) = self.main_hwnd_raw {
                let wv_raw = self.webview_hwnd_raw.load(Ordering::Acquire);
                let _ = self.window.run_on_main_thread(move || unsafe {
                    let main_hwnd = HWND(main_raw as *mut c_void);
                    let video_hwnd = HWND(wid_raw as *mut c_void);
                    let webview_hwnd = HWND(wv_raw as *mut c_void);
                    if IsWindow(Some(main_hwnd)).as_bool() && IsWindow(Some(video_hwnd)).as_bool() {
                        sync_wid_child_hwnd(main_hwnd, video_hwnd, webview_hwnd, rect);
                    }
                });
            }
        }
    }

    async fn create_child_hwnd_async(
        &self,
        main_hwnd_raw: isize,
        full_client: bool,
    ) -> AppResult<isize> {
        let (tx, rx) = oneshot::channel::<Result<isize, String>>();
        let wv_raw = self.webview_hwnd_raw.load(Ordering::Acquire);
        let init_rect = *self.viewport.lock();
        self.window
            .run_on_main_thread(move || {
                let res: Result<isize, String> = (|| unsafe {
                    let main_hwnd = HWND(main_hwnd_raw as *mut c_void);
                    let webview_hwnd = HWND(wv_raw as *mut c_void);
                    let mut rc = RECT::default();
                    let _ = GetClientRect(main_hwnd, &mut rc);
                    let w = (rc.right - rc.left).max(1);
                    let h = (rc.bottom - rc.top).max(1);
                    let child = create_disabled_video_child_hwnd(main_hwnd, webview_hwnd, w, h)?;
                    if full_client {
                        sync_full_child_hwnd(main_hwnd, child, webview_hwnd);
                    } else {
                        sync_wid_child_hwnd(main_hwnd, child, webview_hwnd, init_rect);
                    }
                    Ok(child.0 as isize)
                })();
                let _ = tx.send(res);
            })
            .map_err(|e| AppError::msg(format!("派发 Win32 主线程任务失败: {e}")))?;

        let hwnd_raw = tokio::time::timeout(Duration::from_secs(5), rx)
            .await
            .map_err(|_| AppError::msg("创建 Windows 视频子窗口超时"))?
            .map_err(|_| AppError::msg("Win32 主线程取消了视频子窗口创建"))?
            .map_err(AppError::msg)?;
        Ok(hwnd_raw)
    }

    async fn try_start_d3d11(
        &self,
        lib: &Arc<LibMpv>,
        main_hwnd_raw: isize,
        ipc_path: &str,
    ) -> Result<EmbeddedInstance, (String, bool)> {
        let handle_addr = {
            let handle = unsafe { (lib.mpv_create)() };
            if handle.is_null() {
                return Err(("mpv_create() 返回空指针".into(), false));
            }

            let init_res: AppResult<()> = (|| {
                lib.set_opt(handle, "vo", "libmpv", true)?;
                lib.set_opt(handle, "hwdec", "d3d11va,auto-safe", false)?;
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
                return Err((e.to_string(), false));
            }

            handle as usize
        };
        let mut target_hwnd_raw = main_hwnd_raw;
        let mut dcomp_child_hwnd_raw: isize = 0;

        for attempt in 0..2 {
            let signal = Arc::new(RenderSignal::new());
            let shutdown = Arc::new(AtomicBool::new(false));
            let (tx, rx) = oneshot::channel::<Result<(), D3d11InitError>>();
            let thread = match spawn_d3d11_render_thread(
                lib.clone(),
                handle_addr,
                main_hwnd_raw,
                target_hwnd_raw,
                self.viewport.clone(),
                signal.clone(),
                shutdown.clone(),
                tx,
            ) {
                Ok(t) => t,
                Err(msg) => {
                    if dcomp_child_hwnd_raw != 0 {
                        destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, dcomp_child_hwnd_raw);
                    }
                    unsafe {
                        (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
                    }
                    return Err((msg, false));
                }
            };

            let init_outcome = match tokio::time::timeout(Duration::from_secs(5), rx).await {
                Ok(Ok(r)) => r,
                Ok(Err(_)) => Err(D3d11InitError::Other("D3D11 渲染线程意外终止".into())),
                Err(_) => {
                    signal.request_stop();
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = thread.join();
                    })
                    .await;
                    if dcomp_child_hwnd_raw != 0 {
                        destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, dcomp_child_hwnd_raw);
                    }
                    unsafe {
                        (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
                    }
                    return Err(("初始化 libmpv D3D11 上下文超时".into(), false));
                }
            };

            match init_outcome {
                Ok(()) => {
                    self.d3d11_support
                        .store(D3D11_SUPPORT_AVAILABLE, Ordering::Release);
                    self.dcomp_child_hwnd_raw
                        .store(dcomp_child_hwnd_raw, Ordering::Release);
                    *self.active_signal.lock() = Some(signal.clone());
                    let drain_thread =
                        spawn_event_drain_thread(lib.clone(), handle_addr, shutdown.clone());
                    return Ok(EmbeddedInstance {
                        handle_addr,
                        shutdown,
                        drain_thread,
                        renderer: ActiveRenderer::D3d11 {
                            signal,
                            render_thread: Some(thread),
                            dcomp_child_hwnd_raw,
                        },
                    });
                }
                Err(D3d11InitError::TargetHwndFailed(msg)) if attempt == 0 => {
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = thread.join();
                    })
                    .await;
                    warn!(
                        "[embedded-mpv:win] {msg}; retrying DirectComposition on dedicated child HWND"
                    );
                    match self.create_child_hwnd_async(main_hwnd_raw, true).await {
                        Ok(child) => {
                            dcomp_child_hwnd_raw = child;
                            target_hwnd_raw = child;
                        }
                        Err(e) => {
                            unsafe {
                                (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
                            }
                            return Err((format!("{msg} ({e})"), true));
                        }
                    }
                }
                Err(D3d11InitError::ApiUnsupported(msg)) => {
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = thread.join();
                    })
                    .await;
                    self.d3d11_support
                        .store(D3D11_SUPPORT_UNSUPPORTED, Ordering::Release);
                    if dcomp_child_hwnd_raw != 0 {
                        destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, dcomp_child_hwnd_raw);
                    }
                    unsafe {
                        (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
                    }
                    return Err((msg, true));
                }
                Err(D3d11InitError::TargetHwndFailed(msg) | D3d11InitError::Other(msg)) => {
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = thread.join();
                    })
                    .await;
                    if dcomp_child_hwnd_raw != 0 {
                        destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, dcomp_child_hwnd_raw);
                    }
                    unsafe {
                        (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
                    }
                    return Err((msg, true));
                }
            }
        }

        if dcomp_child_hwnd_raw != 0 {
            destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, dcomp_child_hwnd_raw);
        }
        unsafe {
            (lib.mpv_terminate_destroy)(handle_addr as *mut MpvHandle);
        }
        Err(("初始化 DirectComposition 失败".into(), true))
    }

    async fn start_wid_fallback(
        &self,
        lib: &Arc<LibMpv>,
        main_hwnd_raw: isize,
        ipc_path: &str,
    ) -> AppResult<EmbeddedInstance> {
        let video_hwnd_raw = self.create_child_hwnd_async(main_hwnd_raw, false).await?;
        let handle = unsafe { (lib.mpv_create)() };
        if handle.is_null() {
            destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, video_hwnd_raw);
            return Err(AppError::msg("mpv_create() 返回空指针"));
        }

        let wid_str = video_hwnd_raw.to_string();
        let init_res: AppResult<()> = (|| {
            lib.set_opt(handle, "wid", &wid_str, true)?;
            lib.set_opt(handle, "vo", "gpu", true)?;
            lib.set_opt(handle, "gpu-context", "d3d11,angle,win", false)?;
            lib.set_opt(handle, "d3d11-flip", "yes", false)?;
            lib.set_opt(handle, "hwdec", "d3d11va,auto-safe", false)?;
            lib.set_opt(handle, "force-window", "yes", false)?;
            lib.set_opt(handle, "input-vo-keyboard", "no", false)?;
            lib.set_opt(handle, "input-cursor", "no", false)?;
            lib.set_opt(handle, "input-default-bindings", "no", false)?;
            lib.set_opt(handle, "cursor-autohide", "no", false)?;
            lib.apply_common_options(handle, ipc_path)?;

            let rc = unsafe { (lib.mpv_initialize)(handle) };
            if rc < 0 {
                return Err(AppError::msg(format!(
                    "mpv_initialize (wid) 失败: {}",
                    lib.err_str(rc)
                )));
            }
            Ok(())
        })();

        if let Err(e) = init_res {
            unsafe {
                (lib.mpv_terminate_destroy)(handle);
            }
            destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, video_hwnd_raw);
            return Err(e);
        }

        self.wid_hwnd_raw.store(video_hwnd_raw, Ordering::Release);
        let handle_addr = handle as usize;
        let shutdown = Arc::new(AtomicBool::new(false));
        let drain_thread = spawn_event_drain_thread(lib.clone(), handle_addr, shutdown.clone());
        info!("[embedded-mpv:win] legacy wid child-HWND renderer attached (hwnd={video_hwnd_raw:#x})");

        Ok(EmbeddedInstance {
            handle_addr,
            shutdown,
            drain_thread,
            renderer: ActiveRenderer::Wid { video_hwnd_raw },
        })
    }

    pub async fn start(&self, ipc_path: &str) -> AppResult<()> {
        let (ok, reason) = self.support_info();
        if !ok {
            return Err(AppError::msg(
                reason.unwrap_or_else(|| "内嵌播放器不可用".into()),
            ));
        }
        let main_hwnd_raw = self
            .main_hwnd_raw
            .ok_or_else(|| AppError::msg("无法获取主窗口 HWND"))?;
        let lib = self.ensure_lib().map_err(AppError::msg)?;

        self.stop().await;
        ensure_c_numeric_locale();

        let skip_d3d11 =
            self.d3d11_support.load(Ordering::Acquire) == D3D11_SUPPORT_UNSUPPORTED;

        let (instance, backend_code) = if !skip_d3d11 {
            match self.try_start_d3d11(&lib, main_hwnd_raw, ipc_path).await {
                Ok(inst) => (inst, ACTIVE_BACKEND_D3D11),
                Err((d3d_err, true)) => {
                    warn!(
                        "[embedded-mpv:win] D3D11 render API unavailable ({d3d_err}); falling back to child-HWND wid embedding"
                    );
                    let inst = self
                        .start_wid_fallback(&lib, main_hwnd_raw, ipc_path)
                        .await
                        .map_err(|wid_err| {
                            AppError::msg(format!(
                                "D3D11 初始化失败（{d3d_err}），回退 wid 亦失败（{wid_err}）"
                            ))
                        })?;
                    (inst, ACTIVE_BACKEND_WID)
                }
                Err((d3d_err, false)) => return Err(AppError::msg(d3d_err)),
            }
        } else {
            let inst = self
                .start_wid_fallback(&lib, main_hwnd_raw, ipc_path)
                .await?;
            (inst, ACTIVE_BACKEND_WID)
        };

        *self.active.lock() = Some(instance);
        self.active_backend.store(backend_code, Ordering::Release);
        self.playing.store(true, Ordering::Release);
        apply_webview_background(&self.window, true);

        info!(
            "[embedded-mpv:win] started libmpv ({}) with IPC at {ipc_path}",
            self.backend_mode()
        );
        Ok(())
    }

    pub async fn stop(&self) {
        let taken = self.active.lock().take();
        self.active_backend
            .store(ACTIVE_BACKEND_NONE, Ordering::Release);
        self.playing.store(false, Ordering::Release);
        *self.active_signal.lock() = None;
        self.dcomp_child_hwnd_raw.store(0, Ordering::Release);
        self.wid_hwnd_raw.store(0, Ordering::Release);

        let Some(mut inst) = taken else {
            return;
        };
        inst.shutdown.store(true, Ordering::Release);
        apply_webview_background(&self.window, false);

        let lib = self.loaded_lib();
        let window = self.window.clone();
        let main_hwnd_raw = self.main_hwnd_raw.unwrap_or(0);

        let _ = tokio::task::spawn_blocking(move || {
            let destroy_after_mpv = match inst.renderer {
                ActiveRenderer::D3d11 {
                    signal,
                    mut render_thread,
                    dcomp_child_hwnd_raw,
                } => {
                    // Render thread frees mpv_render_context & tears down DComp before exiting.
                    signal.request_stop();
                    if let Some(t) = render_thread.take() {
                        let _ = t.join();
                    }
                    dcomp_child_hwnd_raw
                }
                ActiveRenderer::Wid { video_hwnd_raw } => video_hwnd_raw,
            };

            if let Some(lib) = lib {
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

            if destroy_after_mpv != 0 {
                destroy_hwnd_on_ui_thread(&window, main_hwnd_raw, destroy_after_mpv);
            }
        })
        .await;

        info!("[embedded-mpv:win] stopped libmpv instance & released buffers");
    }

    pub fn stop_blocking(&self) {
        let taken = self.active.lock().take();
        self.active_backend
            .store(ACTIVE_BACKEND_NONE, Ordering::Release);
        self.playing.store(false, Ordering::Release);
        *self.active_signal.lock() = None;
        self.dcomp_child_hwnd_raw.store(0, Ordering::Release);
        self.wid_hwnd_raw.store(0, Ordering::Release);

        let Some(mut inst) = taken else {
            return;
        };
        inst.shutdown.store(true, Ordering::Release);

        let main_hwnd_raw = self.main_hwnd_raw.unwrap_or(0);
        let destroy_after_mpv = match inst.renderer {
            ActiveRenderer::D3d11 {
                signal,
                mut render_thread,
                dcomp_child_hwnd_raw,
            } => {
                // Safe to join even from the Win32 main thread: the D3D11 thread never waits on UI.
                signal.request_stop();
                if let Some(t) = render_thread.take() {
                    let _ = t.join();
                }
                dcomp_child_hwnd_raw
            }
            ActiveRenderer::Wid { video_hwnd_raw } => video_hwnd_raw,
        };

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

        if destroy_after_mpv != 0 {
            destroy_hwnd_on_ui_thread(&self.window, main_hwnd_raw, destroy_after_mpv);
        }
        apply_webview_background(&self.window, false);
    }
}
