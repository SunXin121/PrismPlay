use crate::ad_filter::AdFilterService;
use crate::anime_schedule::AnimeScheduleService;
use crate::cms::CmsService;
use crate::danmaku::DanmakuService;
use crate::db::Database;
use crate::douban::DoubanService;
use crate::downloader::DownloadManager;
use crate::iptv::IptvService;
use crate::models::{AppSettings, DeepLinkAction};
use crate::mpv::MpvController;
use crate::netdisk::NetDiskManager;
use crate::notifications::NotificationService;
use crate::pancheck::PancheckService;
use crate::pansou::PansouService;
use crate::proxy::LocalProxyServer;
use crate::quark::QuarkService;
use crate::scheduler::TaskScheduler;
use crate::script_engine::ScriptEngineService;
use crate::search_stream::SearchStreamManager;
use crate::shader::ShaderManager;
use crate::speed_test::SpeedTestService;
use crate::tmdb::TmdbService;
use crate::tvbox::TvBoxService;
use crate::web_live::WebLiveService;
use std::path::PathBuf;
use std::sync::Arc;

/// Central dependency container managed by Tauri (`app.manage(AppState { ... })`).
/// Extracted into `state.rs` so domain command modules depend on `state` rather than `commands`.
pub struct AppState {
    pub db: Arc<Database>,
    pub quark: Arc<QuarkService>,
    pub netdisk: Arc<NetDiskManager>,
    pub pancheck: Arc<PancheckService>,
    pub iptv: Arc<IptvService>,
    pub web_live: Arc<WebLiveService>,
    pub downloader: Arc<DownloadManager>,
    pub cms: Arc<CmsService>,
    pub scripts: Arc<ScriptEngineService>,
    pub tvbox: Arc<TvBoxService>,
    pub ad_filter: Arc<AdFilterService>,
    pub proxy: LocalProxyServer,
    pub scheduler: TaskScheduler,
    pub pansou: Arc<PansouService>,
    pub danmaku: Arc<DanmakuService>,
    pub tmdb: Arc<TmdbService>,
    pub douban: Arc<DoubanService>,
    pub anime: Arc<AnimeScheduleService>,
    pub search_stream: Arc<SearchStreamManager>,
    pub shaders: Arc<ShaderManager>,
    pub speed_test: Arc<SpeedTestService>,
    pub mpv: Arc<MpvController>,
    pub subtitle_cache_dir: PathBuf,
    pub thumb_cache_dir: PathBuf,
    pub notifications: Arc<NotificationService>,
    pub pending_deep_link: parking_lot::Mutex<Option<DeepLinkAction>>,
}

impl AppState {
    /// Uniformly invalidate all runtime service caches and re-sync derived runtime configs
    /// (`AdFilterService`, `TaskScheduler` subscription auto-update) whenever `AppSettings`
    /// is saved, imported from backup, or reset to factory defaults.
    pub async fn sync_after_settings_mutation(&self, settings: &AppSettings) {
        self.quark.clear_runtime_cookie_cache();
        self.netdisk.clear_auth_caches();
        self.pansou.clear_token().await;
        self.pancheck.clear_cache();
        self.ad_filter.reload_from(settings.sources.ad_filter.clone());
        self.douban.clear_cache();
        self.anime.clear_cache();
        self.tmdb.clear_cache();
        self.scripts.clear_cache_all();
        self.search_stream.clear_cache();
        self.speed_test.clear_cache();
        self.danmaku.clear_mem_cache();
        if let Ok((mode, scale, paths)) = self
            .shaders
            .resolve_shader_paths(&settings.mpv.shader_preset, settings.mpv.shader_scale)
        {
            let _ = self.mpv.apply_shaders(&mode, scale, paths).await;
        }
        let _ = self.scheduler.update_task(
            "config_subscription",
            Some(settings.sources.subscription.auto_update),
            None,
        );
    }
}

/// Resolve the native WebView idle background RGB (`0.0..=1.0`) matching `src/lib/themes.ts`
/// (`BUILT_IN_THEMES`) so custom themes never flash default slate/black during app startup.
pub fn resolve_theme_bg_rgb(settings: &AppSettings) -> (f64, f64, f64) {
    let preset_id = if settings.appearance.enable_built_in_theme {
        settings.appearance.built_in_theme.trim()
    } else {
        "default"
    };
    let is_light = settings.theme == "light";
    let hex: u32 = match (preset_id, is_light) {
        ("dark_blue", true) => 0xeff6ff,
        ("dark_blue", false) => 0x0b1326,
        ("purple_dream", true) => 0xf5f3ff,
        ("purple_dream", false) => 0x130924,
        ("green_forest", true) => 0xf0fdf4,
        ("green_forest", false) => 0x041d14,
        ("orange_sunset", true) => 0xfff7ed,
        ("orange_sunset", false) => 0x1b0b04,
        ("pink_candy", true) => 0xfdf2f8,
        ("pink_candy", false) => 0x1c0510,
        ("cyan_ocean", true) => 0xecfeff,
        ("cyan_ocean", false) => 0x04161e,
        (_, true) => 0xf8fafc,
        (_, false) => 0x05080d,
    };
    let r = ((hex >> 16) & 0xff) as f64 / 255.0;
    let g = ((hex >> 8) & 0xff) as f64 / 255.0;
    let b = (hex & 0xff) as f64 / 255.0;
    (r, g, b)
}
