mod common;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as platform;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as platform;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
mod platform {
    use crate::error::{AppError, AppResult};
    use crate::models::EmbeddedViewportRect;
    use std::path::PathBuf;
    use std::sync::Arc;
    use tauri::WebviewWindow;

    pub struct EmbeddedMpvHost;

    impl EmbeddedMpvHost {
        pub fn attach_to_window(
            _window: &WebviewWindow,
            _resource_dir: Option<PathBuf>,
        ) -> Arc<Self> {
            Arc::new(Self)
        }

        pub fn support_info(&self) -> (bool, Option<String>) {
            (false, Some("当前平台不支持原生 libmpv 内嵌渲染".into()))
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

    pub fn set_webview_idle_background(_r: f64, _g: f64, _b: f64) {}
}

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

pub use platform::{set_webview_idle_background, EmbeddedMpvHost};

#[cfg(target_os = "linux")]
pub use linux::configure_webkit_memory_pressure;

#[cfg(not(target_os = "linux"))]
pub fn configure_webkit_memory_pressure() {}
