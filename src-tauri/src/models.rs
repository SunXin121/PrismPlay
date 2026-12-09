use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const BUILTIN_DANMAKU_API_BASE: &str = "https://mtvpls-danmu.netlify.app/87654321";
pub const BUILTIN_DANMAKU_API_TOKEN: &str = "87654321";
pub const DEFAULT_TMDB_API_BASE: &str = "https://api.themoviedb.org";
pub const DEFAULT_TMDB_IMAGE_BASE: &str = "https://image.tmdb.org";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QuarkSettings {
    pub enabled: bool,
    pub cookie: String,
    pub save_path: String,
    /// "direct_first" (default for 4K mpv) | "transcode_first"
    pub play_mode: String,
    pub multi_thread: bool,
    pub concurrency: usize,
    pub chunk_size_kb: usize,
    pub auto_cleanup: bool,
    pub max_temp_files: usize,
    pub max_temp_size_gb: f64,
}

impl Default for QuarkSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            cookie: String::new(),
            save_path: "/PrismPlay_Temp".to_string(),
            play_mode: "direct_first".to_string(),
            multi_thread: true,
            concurrency: 6,
            chunk_size_kb: 1024,
            auto_cleanup: true,
            max_temp_files: 12,
            max_temp_size_gb: 80.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PansouSettings {
    pub enabled: bool,
    pub api_url: String,
    pub username: String,
    pub password: String,
    pub default_cloud_types: Vec<String>,
    /// Phase 4 (T4.10): Keyword blacklist for filtering spam/ad PanSou entries
    pub keyword_blacklist: Vec<String>,
    /// Phase 4 (T4.10): Auto-sort configured netdisk providers to the front
    pub prioritize_configured: bool,
}

impl Default for PansouSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            api_url: String::new(),
            username: String::new(),
            password: String::new(),
            default_cloud_types: vec!["quark".to_string()],
            keyword_blacklist: Vec::new(),
            prioritize_configured: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DanmakuSettings {
    pub enabled: bool,
    /// "builtin" | "custom"
    pub source_type: String,
    pub api_base: String,
    pub api_token: String,
    pub auto_match: bool,
    /// 0.1 - 1.0
    pub opacity: f64,
    /// Font size in 1080p PlayRes coordinates (e.g., 38)
    pub font_size: u32,
    pub font_name: String,
    /// Duration (seconds) a scrolling danmaku crosses the screen (lower = faster, 6-20)
    pub duration_sec: f64,
    /// Percentage of screen height used for scrolling danmaku (0.2 - 1.0)
    pub display_area: f64,
    /// Vertical anchor for scrolling danmaku band: "top" | "middle" | "bottom"
    pub display_position: String,
    pub bold: bool,
    pub outline: f64,
    pub max_count: usize,
    pub time_shift_sec: f64,
    pub block_top: bool,
    pub block_bottom: bool,
    pub block_scroll: bool,
    pub block_color: bool,
    // ── Phase 3 (T3.7) enhancements ──
    pub heatmap_enabled: bool,
    pub traditional_to_simplified: bool,
    pub preload_next: bool,
    pub default_auto_load: bool,
}

impl Default for DanmakuSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            source_type: "builtin".to_string(),
            api_base: "http://localhost:9321".to_string(),
            api_token: BUILTIN_DANMAKU_API_TOKEN.to_string(),
            auto_match: true,
            opacity: 0.82,
            font_size: 40,
            font_name: "Noto Sans CJK SC".to_string(),
            duration_sec: 12.0,
            display_area: 0.55,
            display_position: "top".to_string(),
            bold: true,
            outline: 1.8,
            max_count: 6000,
            time_shift_sec: 0.0,
            block_top: false,
            block_bottom: false,
            block_scroll: false,
            block_color: false,
            heatmap_enabled: true,
            traditional_to_simplified: false,
            preload_next: true,
            default_auto_load: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TmdbSettings {
    /// Supports comma-separated multiple API keys for round-robin rotation
    pub api_key: String,
    pub api_base_url: String,
    pub image_base_url: String,
    pub proxy_url: String,
    pub language: String,
}

impl Default for TmdbSettings {
    fn default() -> Self {
        Self {
            api_key: String::new(),
            api_base_url: DEFAULT_TMDB_API_BASE.to_string(),
            image_base_url: DEFAULT_TMDB_IMAGE_BASE.to_string(),
            proxy_url: String::new(),
            language: "zh-CN".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomExternalPlayer {
    pub id: String,
    pub name: String,
    /// Command template supporting `{url}`, `{title}`, `{headers}`, `{referer}`, `{ua}`, `{cookie}`
    pub command_template: String,
    pub icon: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MpvSettings {
    pub custom_path: String,
    /// "gpu-next" | "gpu" | "auto"
    pub vo: String,
    /// "auto-safe" | "auto" | "no" | "vaapi" | "nvdec" | "d3d11va" | "videotoolbox" | "vulkan"
    pub hwdec: String,
    pub hdr_passthrough: bool,
    pub tone_mapping: String,
    pub cache_mb: u32,
    pub extra_args: String,
    pub auto_next_episode: bool,
    /// Optional external player binary: "mpv" | "iina" | "vlc" | "potplayer"
    pub player_backend: String,
    /// Render mpv natively inside the app window via libmpv OpenGL (fallback to standalone window)
    pub embedded: bool,
    // ── Phase 3 (T3.1, T3.2, T3.4, T3.6) enhancements ──
    /// Default Anime4K shader preset: "off" | "mode_a" | "mode_b" | "mode_c" | "mode_aa" | "mode_bb" | "mode_ca"
    pub shader_preset: String,
    /// Anime4K scale multiplier: 1.5 | 2.0 | 3.0 | 4.0
    pub shader_scale: f64,
    /// Arrow-key seek step in seconds (default 5)
    pub seek_step_seconds: u32,
    /// Quick forward/rewind button & Shift+Arrow step in seconds (default 30)
    pub quick_forward_seconds: u32,
    /// Temporary speed while holding pointer/key (default 3.0)
    pub long_press_speed: f64,
    /// Buffer preset: "low" | "balanced" | "large" | "ultra"
    pub buffer_preset: String,
    /// Prefetch next episode stream when playback progresses past 75%
    pub preload_next_episode: bool,
    /// Disable progress-bar hover thumbnail extraction via ffmpeg
    pub disable_playback_thumbnail: bool,
    /// Progress thumb indicator: "default" | "cat" | "star" | "rocket" | "heart" | "spark" | "custom"
    pub progress_thumb_icon: String,
    pub progress_thumb_custom_url: String,
    /// Player / live page initialization animation: "classic" | "grid" | "talisman"
    pub loading_style: String,
    /// Multi-source speed optimization (T3.2)
    pub enable_optimization: bool,
    /// "balanced" | "quality" | "speed"
    pub optimization_strategy: String,
    /// "fast" | "accurate"
    pub optimization_mode: String,
    pub optimization_timeout_ms: u64,
    /// Custom external player command templates (T3.6)
    pub custom_external_players: Vec<CustomExternalPlayer>,
}

impl Default for MpvSettings {
    fn default() -> Self {
        Self {
            custom_path: String::new(),
            vo: "gpu-next".to_string(),
            hwdec: "auto-safe".to_string(),
            hdr_passthrough: false,
            tone_mapping: "auto".to_string(),
            cache_mb: 64,
            extra_args: String::new(),
            auto_next_episode: true,
            player_backend: "mpv".to_string(),
            embedded: true,
            shader_preset: "off".to_string(),
            shader_scale: 2.0,
            seek_step_seconds: 5,
            quick_forward_seconds: 30,
            long_press_speed: 3.0,
            buffer_preset: "balanced".to_string(),
            preload_next_episode: false,
            disable_playback_thumbnail: false,
            progress_thumb_icon: "default".to_string(),
            progress_thumb_custom_url: String::new(),
            loading_style: "classic".to_string(),
            enable_optimization: true,
            optimization_strategy: "balanced".to_string(),
            optimization_mode: "fast".to_string(),
            optimization_timeout_ms: 6000,
            custom_external_players: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NavFeatureFlags {
    pub discover: bool,
    pub pansou: bool,
    pub source_search: bool,
    pub advanced_recommendation: bool,
    pub live: bool,
    pub web_live: bool,
    pub duanju: bool,
    pub downloads: bool,
}

impl Default for NavFeatureFlags {
    fn default() -> Self {
        Self {
            discover: true,
            pansou: true,
            source_search: true,
            advanced_recommendation: false,
            live: false,
            web_live: false,
            duanju: false,
            downloads: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SiteSettings {
    pub site_name: String,
    pub badge_text: String,
    pub save_live_play_records: bool,
    pub max_play_records: usize,
    pub nav_features: NavFeatureFlags,
}

impl Default for SiteSettings {
    fn default() -> Self {
        Self {
            site_name: "PrismPlay".to_string(),
            badge_text: String::new(),
            save_live_play_records: true,
            max_play_records: 200,
            nav_features: NavFeatureFlags::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String, // "dark" | "light"
    pub site: SiteSettings,
    pub sources: VideoSourceSettings,
    pub quark: QuarkSettings,
    pub netdisk: NetdiskSettings,
    pub pansou: PansouSettings,
    pub live: LiveSettings,
    pub download: DownloadSettings,
    pub danmaku: DanmakuSettings,
    pub tmdb: TmdbSettings,
    pub douban: DoubanSettings,
    pub anime: AnimeSettings,
    pub home: HomeSettings,
    pub custom_categories: Vec<CustomCategoryItem>,
    pub appearance: ThemeSettings,
    pub mpv: MpvSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            site: SiteSettings::default(),
            sources: VideoSourceSettings::default(),
            quark: QuarkSettings::default(),
            netdisk: NetdiskSettings::default(),
            pansou: PansouSettings::default(),
            live: LiveSettings::default(),
            download: DownloadSettings::default(),
            danmaku: DanmakuSettings::default(),
            tmdb: TmdbSettings::default(),
            douban: DoubanSettings::default(),
            anime: AnimeSettings::default(),
            home: HomeSettings::default(),
            custom_categories: Vec::new(),
            appearance: ThemeSettings::default(),
            mpv: MpvSettings::default(),
        }
    }
}

// ─── Quark Models ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuarkShareFile {
    pub fid: String,
    pub name: String,
    pub display_title: String,
    pub size: u64,
    pub share_fid_token: Option<String>,
    pub pdir_fid: String,
    pub folder_path: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub is_ova: bool,
    pub quality_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarkSubtitleFile {
    pub fid: String,
    pub name: String,
    pub size: u64,
    pub share_fid_token: Option<String>,
    pub pdir_fid: String,
    pub folder_path: String,
    pub matched_video_fid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarkPlayUrlItem {
    pub name: String,
    pub url: String,
    pub priority: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuarkSessionInfo {
    pub id: String,
    pub title: String,
    pub share_url: String,
    pub passcode: String,
    pub share_id: String,
    pub files: Vec<QuarkShareFile>,
    pub subtitles: Vec<QuarkSubtitleFile>,
}

impl QuarkSessionInfo {
    pub fn into_unified(self) -> UnifiedPlaySession {
        let share_inputs: Vec<crate::filename::ShareVideoInput> = self
            .files
            .iter()
            .map(|f| crate::filename::ShareVideoInput {
                name: f.name.clone(),
                folder_path: f.folder_path.clone(),
                size: f.size,
            })
            .collect();
        let grouping = crate::filename::group_share_video_lines(&share_inputs, "夸克原画");
        let vod_remarks = crate::filename::format_share_vod_remarks(&grouping);
        let media_type = Some(
            if grouping.unique_episode_count > 1 {
                "tv"
            } else {
                "movie"
            }
            .to_string(),
        );

        let all_episodes: Vec<MediaEpisodeItem> = self
            .files
            .into_iter()
            .zip(grouping.enriched.iter())
            .map(|(f, en)| MediaEpisodeItem {
                id: f.fid.clone(),
                name: f.name,
                display_title: f.display_title,
                url: None,
                size: Some(f.size),
                season: f.season.or(en.season),
                episode: f.episode.or(en.episode),
                is_ova: f.is_ova || en.is_ova,
                quality_tags: if en.quality_tags.len() >= f.quality_tags.len() {
                    en.quality_tags.clone()
                } else {
                    f.quality_tags
                },
                headers: None,
                proxy_mode: "quark".to_string(),
                need_resolve: true,
                raw_fid: Some(f.fid),
                folder_path: Some(f.folder_path),
            })
            .collect();

        let lines: Vec<MediaPlayLine> = if grouping.lines.is_empty() {
            vec![MediaPlayLine {
                id: "default".to_string(),
                name: "夸克原画".to_string(),
                source_key: Some("quark".to_string()),
                episodes: all_episodes,
                headers: None,
                remarks: String::new(),
            }]
        } else {
            grouping
                .lines
                .into_iter()
                .map(|gl| MediaPlayLine {
                    id: gl.id,
                    name: gl.name,
                    source_key: Some("quark".to_string()),
                    episodes: gl
                        .indices
                        .into_iter()
                        .filter_map(|idx| all_episodes.get(idx).cloned())
                        .collect(),
                    headers: None,
                    remarks: gl.remarks,
                })
                .collect()
        };

        let subtitles = self
            .subtitles
            .into_iter()
            .map(|s| MediaSubtitleItem {
                id: s.fid.clone(),
                name: s.name,
                url_or_path: String::new(),
                is_local: false,
                lang: None,
                format: None,
                size: Some(s.size),
                matched_episode_id: s.matched_video_fid,
                share_fid: Some(s.fid),
            })
            .collect();

        let active_line_id = lines
            .first()
            .map(|l| l.id.clone())
            .unwrap_or_else(|| "default".to_string());

        UnifiedPlaySession {
            id: self.id,
            source_kind: "netdisk:quark".to_string(),
            source_key: "quark".to_string(),
            source_name: "夸克网盘".to_string(),
            origin: "vod".to_string(),
            title: self.title.clone(),
            poster: String::new(),
            backdrop: String::new(),
            year: String::new(),
            overview: String::new(),
            tmdb_id: None,
            media_type,
            vote_average: 0.0,
            search_title: self.title,
            vod_remarks,
            is_anime: false,
            is_duanju: false,
            share_url: Some(self.share_url),
            passcode: Some(self.passcode),
            share_id: Some(self.share_id),
            active_line_id,
            lines,
            subtitles,
            headers: None,
            proxy_mode: "quark".to_string(),
        }
    }
}

// ─── Unified Media & Play Session Models (T0.3) ──────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaHttpHeaders {
    pub user_agent: Option<String>,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub cookie: Option<String>,
    pub extra: HashMap<String, String>,
}

impl MediaHttpHeaders {
    pub fn is_empty(&self) -> bool {
        self.user_agent.as_deref().map(str::trim).unwrap_or("").is_empty()
            && self.referer.as_deref().map(str::trim).unwrap_or("").is_empty()
            && self.origin.as_deref().map(str::trim).unwrap_or("").is_empty()
            && self.cookie.as_deref().map(str::trim).unwrap_or("").is_empty()
            && self.extra.is_empty()
    }

    /// Merge `other` on top of `self` (values in `other` win when non-empty).
    pub fn merged_with(&self, other: &MediaHttpHeaders) -> MediaHttpHeaders {
        let mut out = self.clone();
        if other.user_agent.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()) {
            out.user_agent = other.user_agent.clone();
        }
        if other.referer.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()) {
            out.referer = other.referer.clone();
        }
        if other.origin.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()) {
            out.origin = other.origin.clone();
        }
        if other.cookie.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()) {
            out.cookie = other.cookie.clone();
        }
        for (k, v) in &other.extra {
            if !k.trim().is_empty() && !v.trim().is_empty() {
                out.extra.insert(k.clone(), v.clone());
            }
        }
        out
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaSubtitleItem {
    pub id: String,
    pub name: String,
    pub url_or_path: String,
    pub is_local: bool,
    pub lang: Option<String>,
    pub format: Option<String>,
    pub size: Option<u64>,
    pub matched_episode_id: Option<String>,
    /// Lazy-download file id for netdisk shares (e.g., Quark fid)
    pub share_fid: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaEpisodeItem {
    pub id: String,
    pub name: String,
    pub display_title: String,
    pub url: Option<String>,
    pub size: Option<u64>,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub is_ova: bool,
    pub quality_tags: Vec<String>,
    pub headers: Option<MediaHttpHeaders>,
    /// "auto" | "none" | "stream" | "vod_m3u8" | "live_m3u8" | "quark"
    pub proxy_mode: String,
    pub need_resolve: bool,
    pub raw_fid: Option<String>,
    pub folder_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaPlayLine {
    pub id: String,
    pub name: String,
    pub source_key: Option<String>,
    pub episodes: Vec<MediaEpisodeItem>,
    pub headers: Option<MediaHttpHeaders>,
    pub remarks: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct UnifiedPlaySession {
    pub id: String,
    /// "cms" | "script" | "tvbox" | "netdisk:quark" | "netdisk:*" | "live" | "weblive" | "local" | "direct"
    pub source_kind: String,
    pub source_key: String,
    pub source_name: String,
    /// "vod" | "live"
    pub origin: String,
    pub title: String,
    pub poster: String,
    pub backdrop: String,
    pub year: String,
    pub overview: String,
    pub tmdb_id: Option<i64>,
    pub media_type: Option<String>,
    pub vote_average: f64,
    pub search_title: String,
    pub vod_remarks: String,
    pub is_anime: bool,
    pub is_duanju: bool,
    pub share_url: Option<String>,
    pub passcode: Option<String>,
    pub share_id: Option<String>,
    pub active_line_id: String,
    pub lines: Vec<MediaPlayLine>,
    pub subtitles: Vec<MediaSubtitleItem>,
    pub headers: Option<MediaHttpHeaders>,
    /// "auto" | "none" | "stream" | "vod_m3u8" | "live_m3u8" | "quark"
    pub proxy_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MpvPlayMediaRequest {
    pub url: String,
    pub title: String,
    pub session_id: String,
    pub episode_index: usize,
    pub headers: Option<MediaHttpHeaders>,
    pub start_sec: Option<f64>,
    pub subtitles: Vec<String>,
    /// "none" | "auto" | "stream" | "vod_m3u8" | "live_m3u8"
    pub proxy_mode: Option<String>,
    pub source_key: Option<String>,
    pub is_live: bool,
    pub allow_private_proxy: bool,
    pub quality_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvPlayMediaResponse {
    pub stream_url: String,
    pub original_url: String,
    pub proxied: bool,
    pub proxy_token: Option<String>,
    pub active_quality: String,
    pub embedded_active: bool,
    pub backend_used: String,
    pub fallback_notice: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarkTransferResult {
    pub task_id: Option<String>,
    pub file_count: usize,
    pub target_path: String,
    pub skipped: bool,
}

// ─── Proxy Stats ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStats {
    pub port: u16,
    #[serde(default)]
    pub auth_token: String,
    pub speed_bytes_per_sec: u64,
    pub total_bytes_downloaded: u64,
    pub active_streams: usize,
    pub active_chunk_requests: usize,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub cache_bytes: usize,
    pub url_refreshes: u64,
}

// ─── PanSou Models ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PansouLink {
    pub url: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub datetime: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub images: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PansouSearchResult {
    pub total: usize,
    pub merged_by_type: HashMap<String, Vec<PansouLink>>,
}

// ─── Danmaku Models ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuAnime {
    pub anime_id: i64,
    pub bangumi_id: Option<String>,
    pub anime_title: String,
    #[serde(default, rename = "type")]
    pub anime_type: String,
    #[serde(default)]
    pub type_description: String,
    pub image_url: Option<String>,
    pub start_date: Option<String>,
    pub episode_count: Option<i64>,
    pub rating: Option<f64>,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuEpisode {
    pub episode_id: i64,
    pub episode_title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuMatchItem {
    pub episode_id: i64,
    pub anime_id: i64,
    pub anime_title: String,
    pub episode_title: String,
    #[serde(default, rename = "type")]
    pub anime_type: String,
    #[serde(default)]
    pub type_description: String,
    #[serde(default)]
    pub shift: f64,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuComment {
    pub p: String,
    pub m: String,
    #[serde(default)]
    pub cid: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DanmakuHeatmapData {
    pub buckets: Vec<f32>,
    pub raw_counts: Vec<u32>,
    pub max_count: u32,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuLoadedInfo {
    pub episode_id: i64,
    pub anime_id: Option<i64>,
    pub anime_title: String,
    pub episode_title: String,
    pub total_count: usize,
    pub filtered_count: usize,
    pub rendered_count: usize,
    pub from_cache: bool,
    #[serde(default)]
    pub heatmap: Option<DanmakuHeatmapData>,
}

/// Compact parsed danmaku item served to the high-refresh embedded Canvas overlay.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DanmakuRenderItem {
    /// Timestamp in seconds (before applying user `time_shift_sec`).
    pub t: f64,
    /// Mode: 1/2/3 = R2L scroll, 4 = bottom fixed, 5 = top fixed.
    pub m: u8,
    /// 24-bit RGB color (0xRRGGBB).
    pub c: u32,
    /// Comment text.
    pub s: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuFilterRule {
    pub id: i64,
    pub pattern: String,
    pub is_regex: bool,
    pub enabled: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuMemoryRecord {
    pub media_key: String,
    pub anime_id: i64,
    pub anime_title: String,
    pub updated_at: i64,
}

// ─── TMDB Models ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbItem {
    pub id: i64,
    pub title: String,
    pub original_title: Option<String>,
    pub media_type: String, // "movie" | "tv"
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub release_date: String,
    pub overview: String,
    pub vote_average: f64,
    pub vote_count: i64,
    pub genre_ids: Vec<i64>,
    pub origin_country: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbPagedResult {
    pub page: i32,
    pub total_pages: i32,
    pub total_results: i64,
    pub results: Vec<TmdbItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbGenre {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbCast {
    pub id: i64,
    pub name: String,
    pub character: String,
    pub profile_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbSeasonSummary {
    pub id: i64,
    pub name: String,
    pub season_number: i32,
    pub episode_count: i32,
    pub air_date: Option<String>,
    pub poster_path: Option<String>,
    pub overview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbEpisode {
    pub id: i64,
    pub name: String,
    pub episode_number: i32,
    pub season_number: i32,
    pub air_date: Option<String>,
    pub overview: String,
    pub still_path: Option<String>,
    pub runtime: Option<i32>,
    pub vote_average: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbDetail {
    pub id: i64,
    pub media_type: String,
    pub title: String,
    pub original_title: Option<String>,
    pub tagline: String,
    pub overview: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub release_date: String,
    pub vote_average: f64,
    pub vote_count: i64,
    pub runtime: Option<i32>,
    pub status: String,
    pub genres: Vec<TmdbGenre>,
    pub number_of_seasons: Option<i32>,
    pub number_of_episodes: Option<i32>,
    pub seasons: Vec<TmdbSeasonSummary>,
    pub cast: Vec<TmdbCast>,
    pub recommendations: Vec<TmdbItem>,
    pub origin_country: Vec<String>,
}

// ─── Library / Persistence Models ────────────────────────────────────────────

fn default_origin_vod() -> String {
    "vod".to_string()
}

fn default_empty_json_obj() -> String {
    "{}".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayRecord {
    pub id: String, // quark session id or unified "<source>+<id>"
    pub title: String,
    #[serde(default)]
    pub share_url: String,
    #[serde(default)]
    pub passcode: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub backdrop: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub media_type: Option<String>,
    #[serde(default)]
    pub episode_index: usize,
    #[serde(default)]
    pub episode_name: String,
    #[serde(default = "default_total_episodes")]
    pub total_episodes: usize,
    #[serde(default)]
    pub position_sec: f64,
    #[serde(default)]
    pub duration_sec: f64,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub updated_at: i64,
    // ── Phase 0 (T0.2) generalized columns ──
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_name: String,
    #[serde(default = "default_origin_vod")]
    pub origin: String, // "vod" | "live"
    #[serde(default)]
    pub search_title: String,
    #[serde(default)]
    pub new_episodes: usize,
    #[serde(default)]
    pub is_anime: bool,
    #[serde(default)]
    pub is_duanju: bool,
    #[serde(default)]
    pub line: String,
    #[serde(default = "default_empty_json_obj")]
    pub episode_progress_json: String,
}

fn default_total_episodes() -> usize {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteItem {
    pub key: String,       // "tmdb:movie:123", "quark:<session_id>", or "<source>+<id>"
    pub item_type: String, // "tmdb" | "quark" | "cms" | "script" | "tvbox" | "live" | ...
    pub title: String,
    #[serde(default)]
    pub poster: String,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub vote_average: f64,
    #[serde(default)]
    pub media_type: Option<String>,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub share_url: Option<String>,
    #[serde(default)]
    pub passcode: Option<String>,
    #[serde(default)]
    pub total_episodes: Option<usize>,
    #[serde(default)]
    pub added_at: i64,
    // ── Phase 0 (T0.2) generalized columns ──
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_name: String,
    #[serde(default = "default_origin_vod")]
    pub origin: String, // "vod" | "live"
    #[serde(default)]
    pub search_title: String,
    #[serde(default)]
    pub is_completed: bool,
    #[serde(default)]
    pub is_invalid: bool,
    #[serde(default)]
    pub vod_remarks: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SkipConfig {
    pub key: String, // "<source>+<id>"
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub item_id: String,
    #[serde(default = "default_true")]
    pub enable: bool,
    #[serde(default)]
    pub intro_time: i64, // seconds
    #[serde(default)]
    pub outro_time: i64, // seconds
    #[serde(default)]
    pub updated_at: i64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeFilterRule {
    pub id: String,
    pub keyword: String,
    /// "normal" | "regex"
    #[serde(default = "default_normal_rule_type", rename = "type")]
    pub rule_type: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_normal_rule_type() -> String {
    "normal".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeFilterConfig {
    pub key: String, // "global" or "<source>+<id>"
    #[serde(default)]
    pub rules: Vec<EpisodeFilterRule>,
    #[serde(default)]
    pub reverse_mode: bool,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeTitleCorrection {
    pub key: String, // "<source>+<id>"
    #[serde(default)]
    pub titles: HashMap<String, String>, // episode index/id -> corrected subtitle/title
    #[serde(default)]
    pub source_hint: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalKvEntry {
    pub key: String,
    pub value: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub schema_version: i32,
    pub latest_schema_version: i32,
    pub path: String,
    pub size_bytes: u64,
    pub play_records_count: usize,
    pub favorites_count: usize,
    pub skip_configs_count: usize,
    pub global_kv_count: usize,
}

// ─── Background Scheduler Models (T0.6) ──────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTaskInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub interval_secs: u64,
    pub cooldown_secs: u64,
    pub last_run_at: Option<i64>,
    pub next_run_at: Option<i64>,
    /// "idle" | "running" | "success" | "error" | "skipped"
    pub last_status: String,
    pub last_message: String,
    pub last_duration_ms: Option<u64>,
    pub run_count: u64,
    pub running: bool,
    pub cooldown_remaining_secs: u64,
    pub builtin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTaskLogEntry {
    pub id: String,
    pub task_id: String,
    pub task_name: String,
    /// "auto" | "manual"
    pub trigger: String,
    /// "started" | "progress" | "success" | "error" | "skipped"
    pub status: String,
    pub progress: Option<f32>,
    pub message: String,
    pub timestamp: i64,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledTaskTriggerResult {
    pub task_id: String,
    pub executed: bool,
    /// "success" | "error" | "skipped"
    pub status: String,
    pub message: String,
    pub duration_ms: Option<u64>,
    pub cooldown_remaining_secs: u64,
}

// ─── MPV IPC Models ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvTrack {
    pub id: i64,
    pub track_type: String, // "video" | "audio" | "sub"
    pub title: String,
    pub lang: String,
    pub codec: String,
    pub selected: bool,
    pub external: bool,
    pub external_filename: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MpvVideoParams {
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub pixelformat: Option<String>,
    pub hw_pixelformat: Option<String>,
    pub colormatrix: Option<String>,
    pub primaries: Option<String>,
    pub gamma: Option<String>,
    #[serde(default)]
    pub dolby_vision_profile: Option<i64>,
    pub video_codec: Option<String>,
    pub hwdec_current: Option<String>,
    pub current_vo: Option<String>,
    pub fps: Option<f64>,
    pub video_bitrate: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MpvState {
    pub running: bool,
    pub connected: bool,
    pub embedded_active: bool,
    pub paused: bool,
    pub eof_reached: bool,
    pub time_pos: f64,
    pub duration: f64,
    pub cache_duration: f64,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub session_id: Option<String>,
    pub episode_index: Option<usize>,
    pub media_title: String,
    pub danmaku_visible: bool,
    pub tracks: Vec<MpvTrack>,
    pub video_params: MpvVideoParams,
    pub last_error: Option<String>,
    // ── Phase 3 runtime telemetry ──
    #[serde(default)]
    pub active_shader_preset: String,
    #[serde(default)]
    pub active_shader_scale: f64,
    #[serde(default)]
    pub sub_delay: f64,
    #[serde(default)]
    pub sub_scale: f64,
    #[serde(default)]
    pub sub_pos: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedViewportRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub viewport_width: f64,
    pub viewport_height: f64,
    pub visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvDetectInfo {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub os: String,
    pub is_wayland: bool,
    pub available_backends: Vec<String>,
    pub embedded_supported: bool,
    pub embedded_reason: Option<String>,
    /// "libmpv-opengl" | "libmpv-d3d11" | "libmpv-wid" | "unavailable"
    pub embedded_mode: String,
    pub native_window_handle_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuCacheStats {
    pub count: usize,
    pub total_bytes: u64,
}

// ─── Phase 1: Video Source Ecosystem Models (T1.1 ~ T1.10) ───────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigSubscriptionSettings {
    pub url: String,
    pub auto_update: bool,
    pub last_check: String,
    /// Optional HTTP / HTTPS / SOCKS5 proxy for fetching subscription config
    pub proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeDepotEntry {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeDepotInfo {
    pub config_url: String,
    pub entries: Vec<TvBoxBridgeDepotEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeSiteConfig {
    pub key: String,
    pub name: String,
    pub enabled: bool,
    pub weight: i32,
    pub api: Option<String>,
    pub unsupported: bool,
    pub searchable: Option<i32>,
    pub engine: Option<String>,
    pub site_type: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeConfig {
    pub enabled: bool,
    pub base_url: String,
    pub token: String,
    pub config_url: String,
    pub selected_depot_url: String,
    pub depot: Option<TvBoxBridgeDepotInfo>,
    pub sites: Vec<TvBoxBridgeSiteConfig>,
    pub blocked_local_sites: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AdFilterConfig {
    pub enabled: bool,
    pub strip_discontinuity: bool,
    /// Remove short inserted #EXT-X-DISCONTINUITY blocks whose segment host/prefix diverges from main content
    pub filter_discontinuity_ads: bool,
    pub custom_keywords: Vec<String>,
    pub custom_code: String,
    pub version: i64,
}

impl Default for AdFilterConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            strip_discontinuity: true,
            filter_discontinuity_ads: true,
            custom_keywords: Vec::new(),
            custom_code: String::new(),
            version: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoSourceSettings {
    pub disable_yellow_filter: bool,
    pub search_downstream_max_page: usize,
    /// Unified display/priority order across CMS keys and `tvbox:<siteKey>`
    pub video_source_order: Vec<String>,
    /// User-pinned sources displayed first in /source-search
    pub pinned_sources: Vec<String>,
    pub subscription: ConfigSubscriptionSettings,
    pub tvbox_bridge: TvBoxBridgeConfig,
    pub ad_filter: AdFilterConfig,
}

impl Default for VideoSourceSettings {
    fn default() -> Self {
        Self {
            disable_yellow_filter: false,
            search_downstream_max_page: 5,
            video_source_order: Vec::new(),
            pinned_sources: Vec::new(),
            subscription: ConfigSubscriptionSettings::default(),
            tvbox_bridge: TvBoxBridgeConfig::default(),
            ad_filter: AdFilterConfig::default(),
        }
    }
}

/// Persisted MacCMS v10 JSON/XML source definition (`video_sources` table).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoSourceConfig {
    pub key: String,
    pub name: String,
    pub api: String,
    pub detail: String,
    /// "config" | "custom"
    pub from: String,
    pub disabled: bool,
    pub proxy_mode: bool,
    /// 0 ~ 100
    pub weight: i32,
    pub sort_order: i32,
    pub updated_at: i64,
}

/// Unified source row shown in Settings → Video Sources (includes CMS & active TVBox bridge sites).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSourceListItem {
    pub key: String,
    pub name: String,
    pub api: String,
    pub detail: String,
    /// "cms" | "tvbox"
    pub kind: String,
    /// "config" | "custom"
    pub from: String,
    pub disabled: bool,
    pub proxy_mode: bool,
    pub weight: i32,
    pub is_pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CmsCategoryNode {
    pub id: String,
    pub name: String,
    pub pid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CmsEpisode {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CmsPlayGroup {
    pub name: String,
    pub episodes: Vec<CmsEpisode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CmsVideoItem {
    pub id: String,
    pub title: String,
    pub poster: String,
    pub year: String,
    pub desc: String,
    pub type_name: String,
    pub vod_class: String,
    pub vod_remarks: String,
    pub vod_total: Option<i64>,
    pub douban_id: Option<i64>,
    pub rating: Option<f64>,
    pub source: String,
    pub source_name: String,
    /// "cms" | "tvbox" | "script"
    pub source_kind: String,
    pub proxy_mode: bool,
    pub episode_count: usize,
    pub play_groups: Vec<CmsPlayGroup>,
    pub episodes: Vec<String>,
    pub episodes_titles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CmsPagedResult {
    pub categories: Vec<CmsCategoryNode>,
    pub results: Vec<CmsVideoItem>,
    pub total: usize,
    pub page: usize,
    pub page_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceValidationResult {
    pub key: String,
    pub name: String,
    /// "searchable" | "accessible" | "timeout" | "failed"
    pub status: String,
    pub latency_ms: u64,
    pub match_count: usize,
    pub total_count: usize,
    pub format: String, // "json" | "xml" | ""
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceValidationProgressEvent {
    pub completed: usize,
    pub total: usize,
    pub result: SourceValidationResult,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveSourceStub {
    pub key: String,
    pub name: String,
    pub url: String,
    pub ua: String,
    pub epg: String,
    pub from: String,
    pub disabled: bool,
    pub proxy_mode: String,
    pub channel_number: usize,
    pub tvbox_config_url: Option<String>,
    pub tvbox_index: Option<usize>,
    pub tvbox_revision: Option<String>,
    pub tvbox_channels_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigFileBundle {
    pub config_file: String,
    pub subscription: ConfigSubscriptionSettings,
    pub cms_count: usize,
    pub config_origin_count: usize,
    pub custom_origin_count: usize,
    pub live_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigMergeSummary {
    pub added: usize,
    pub updated: usize,
    pub preserved_custom: usize,
    pub demoted_to_custom: usize,
    pub removed_config: usize,
    pub live_added_or_updated: usize,
    pub custom_categories_count: usize,
    pub decoded_from: String, // "json" | "base58"
    pub last_check: String,
    pub config_file: String,
}

// ─── Source Script Engine Models (T1.5 ~ T1.7) ───────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceScriptRecord {
    pub id: String,
    pub key: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub version: String,
    pub code: String,
    pub config_json: String,
    pub created_at: i64,
    pub updated_at: i64,
    /// Detected hook flags (populated dynamically when listing)
    pub hooks: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceScriptImportItem {
    pub key: String,
    pub name: String,
    pub description: Option<String>,
    pub code: String,
    pub enabled: Option<bool>,
    pub config: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceScriptSummary {
    pub id: String,
    pub key: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub updated_at: i64,
    pub hooks: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceScriptTestResult {
    pub ok: bool,
    pub duration_ms: u64,
    pub logs: Vec<String>,
    pub meta: Option<serde_json::Value>,
    pub result: Option<serde_json::Value>,
    pub error: Option<String>,
    pub stack: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptSourceDescriptor {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScriptResolvedPlayUrl {
    pub url: String,
    pub media_type: String,
    pub headers: HashMap<String, String>,
}

// ─── TVBox Bridge Models (T1.8) ──────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeLoadedSite {
    pub key: String,
    pub ok: bool,
    pub error: Option<String>,
    pub at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeCompanion {
    pub running: bool,
    pub port: u16,
    pub started_at: i64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeStatus {
    pub version: String,
    pub auth: bool,
    pub config_loaded: bool,
    pub config_url: Option<String>,
    pub sites: usize,
    pub loaded_sites: Vec<TvBoxBridgeLoadedSite>,
    pub companion: Option<TvBoxBridgeCompanion>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeSiteInfo {
    pub key: String,
    pub name: String,
    #[serde(rename = "type", alias = "siteType")]
    pub site_type: i32,
    pub api: String,
    pub uses_companion: Option<bool>,
    pub engine: Option<String>,
    pub unsupported: Option<bool>,
    pub searchable: Option<i32>,
    pub login_site_key: Option<String>,
    pub loaded: Option<bool>,
    /// Computed locally
    pub is_local: bool,
    pub blocked: bool,
    pub enabled: bool,
    pub weight: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeOverview {
    pub config: TvBoxBridgeConfig,
    pub active_config_url: Option<String>,
    pub status: Option<TvBoxBridgeStatus>,
    pub status_error: Option<String>,
    pub sites: Vec<TvBoxBridgeSiteInfo>,
    pub synced_live_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeConfigLoadResult {
    /// "config" | "depot"
    pub kind: String,
    pub config_url: String,
    pub site_count: usize,
    pub parse_count: usize,
    pub live_count: usize,
    pub spider: String,
    pub sites: Vec<TvBoxBridgeSiteInfo>,
    pub entries: Vec<TvBoxBridgeDepotEntry>,
    pub synced_live_count: usize,
    pub live_sync_error: Option<String>,
    pub config: TvBoxBridgeConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgePlayResult {
    pub url: String,
    pub media_type: String,
    pub headers: HashMap<String, String>,
    pub needs_parse: bool,
    pub is_live: bool,
    pub relay_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TvBoxBridgeCredentialStatus {
    pub ok: bool,
    pub configured: bool,
    pub updated_at: Option<String>,
}

// ─── Ad Filter & Special Source Models (T1.9 ~ T1.10) ────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AdFilterTestResult {
    pub filtered: String,
    pub original_lines: usize,
    pub filtered_lines: usize,
    pub removed_segments: usize,
    pub removed_discontinuities: usize,
    pub used_custom_code: bool,
    pub duration_ms: u64,
    pub error: Option<String>,
    pub logs: Vec<String>,
}

// ─── Phase 2: Douban / Anime Schedule / Home / TMDB Extensions / Stream Search ─

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanSettings {
    /// "direct" | "cmliussss-cdn-tencent" | "cmliussss-cdn-ali" | "cors-proxy-zwei" | "custom"
    pub primary_proxy_type: String,
    /// Optional HTTP/SOCKS5 proxy URL OR custom reverse-proxy prefix (when primary_proxy_type == "custom")
    pub primary_proxy_url: String,
    /// Backup proxy channel used automatically when primary fails
    pub backup_proxy_type: String,
    pub backup_proxy_url: String,
    /// "local" | "direct" | "cdn-tencent" | "cdn-ali" | "custom"
    pub image_proxy_mode: String,
    pub image_custom_base_url: String,
    /// Optional user-provided Douban cookie (when viewing gated pages)
    pub cookie: String,
    /// Minimum request interval (ms) for polite rate limiting
    pub min_interval_ms: u64,
    /// Global switch for Douban short comments (T2.8)
    pub enable_comments: bool,
    /// "mixed" | "douban" | "tmdb"
    pub recommendation_source: String,
}

impl Default for DoubanSettings {
    fn default() -> Self {
        Self {
            primary_proxy_type: "direct".to_string(),
            primary_proxy_url: String::new(),
            backup_proxy_type: "cmliussss-cdn-tencent".to_string(),
            backup_proxy_url: String::new(),
            image_proxy_mode: "local".to_string(),
            image_custom_base_url: String::new(),
            cookie: String::new(),
            min_interval_ms: 200,
            enable_comments: true,
            recommendation_source: "mixed".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AnimeSettings {
    /// "direct" | "proxy" | "custom-baseurl" | "sakura"
    pub bangumi_source: String,
    /// "sakura" | "direct" | "proxy" | "custom-baseurl" | "none"
    pub bangumi_backup_source: String,
    pub bangumi_custom_base_url: String,
    /// Optional HTTP / HTTPS / SOCKS5 proxy for Bangumi, LiveChart, AniList & YuC
    pub bangumi_proxy_url: String,
    /// "local" | "direct" | "custom"
    pub bangumi_image_mode: String,
    pub bangumi_image_custom_base_url: String,
    /// "auto" | "anilist" | "bangumi" | "yuc"
    pub schedule_source: String,
}

impl Default for AnimeSettings {
    fn default() -> Self {
        Self {
            bangumi_source: "direct".to_string(),
            bangumi_backup_source: "sakura".to_string(),
            bangumi_custom_base_url: String::new(),
            bangumi_proxy_url: String::new(),
            bangumi_image_mode: "local".to_string(),
            bangumi_image_custom_base_url: String::new(),
            schedule_source: "auto".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct HomeModuleConfig {
    /// "movies" | "duanju" | "bangumi" | "tvs" | "shows" | "upcoming"
    pub id: String,
    pub label: String,
    pub enabled: bool,
}

impl Default for HomeModuleConfig {
    fn default() -> Self {
        Self {
            id: "movies".to_string(),
            label: "热门电影".to_string(),
            enabled: true,
        }
    }
}

pub fn default_home_modules() -> Vec<HomeModuleConfig> {
    vec![
        HomeModuleConfig {
            id: "movies".to_string(),
            label: "热门电影".to_string(),
            enabled: true,
        },
        HomeModuleConfig {
            id: "duanju".to_string(),
            label: "热播短剧".to_string(),
            enabled: true,
        },
        HomeModuleConfig {
            id: "bangumi".to_string(),
            label: "新番放送".to_string(),
            enabled: true,
        },
        HomeModuleConfig {
            id: "tvs".to_string(),
            label: "热门剧集".to_string(),
            enabled: true,
        },
        HomeModuleConfig {
            id: "shows".to_string(),
            label: "热门综艺".to_string(),
            enabled: true,
        },
        HomeModuleConfig {
            id: "upcoming".to_string(),
            label: "即将上映".to_string(),
            enabled: true,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HomeSettings {
    pub banner_enabled: bool,
    /// "tmdb" | "douban" | "tx"
    pub banner_data_source: String,
    /// 0.6 ~ 1.5
    pub banner_height_scale: f64,
    pub modules: Vec<HomeModuleConfig>,
    /// "douban" | "tmdb"
    pub discover_default_source: String,
    pub announcement_enabled: bool,
    pub announcement_title: String,
    pub announcement_content: String,
    /// "once" | "every"
    pub announcement_mode: String,
    pub announcement_version: String,
    /// "auto" | "on" | "off"
    pub festive_fireworks: String,
    pub custom_background_url: String,
    /// 0.05 ~ 0.9
    pub custom_background_opacity: f64,
    /// "default" | "flag" | "medal"
    pub rate_badge_style: String,
}

impl Default for HomeSettings {
    fn default() -> Self {
        Self {
            banner_enabled: true,
            banner_data_source: "douban".to_string(),
            banner_height_scale: 1.0,
            modules: default_home_modules(),
            discover_default_source: "douban".to_string(),
            announcement_enabled: false,
            announcement_title: "站点公告".to_string(),
            announcement_content: String::new(),
            announcement_mode: "once".to_string(),
            announcement_version: "1".to_string(),
            festive_fireworks: "auto".to_string(),
            custom_background_url: String::new(),
            custom_background_opacity: 0.22,
            rate_badge_style: "flag".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomCategoryItem {
    pub name: String,
    /// "movie" | "tv"
    #[serde(rename = "type")]
    pub media_type: String,
    pub query: String,
    /// "config" | "custom"
    pub from: String,
}

// ─── Extended TMDB Models (T2.3) ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TmdbImageItem {
    pub file_path: String,
    pub width: i32,
    pub height: i32,
    pub aspect_ratio: f64,
    pub vote_average: f64,
    pub vote_count: i64,
    pub iso_639_1: Option<String>,
    /// "backdrop" | "poster" | "still"
    pub image_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TmdbImagesResponse {
    pub page: usize,
    pub page_size: usize,
    pub total: usize,
    pub total_pages: usize,
    pub backdrop_count: usize,
    pub poster_count: usize,
    pub list: Vec<TmdbImageItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TmdbVideoItem {
    pub id: String,
    pub key: String,
    pub name: String,
    pub site: String,
    pub size: i32,
    #[serde(rename = "type")]
    pub video_type: String,
    pub official: bool,
    pub published_at: String,
    pub iso_639_1: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TmdbCrew {
    pub id: i64,
    pub name: String,
    pub job: String,
    pub department: String,
    pub profile_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TmdbCreditsResponse {
    pub id: i64,
    pub cast: Vec<TmdbCast>,
    pub crew: Vec<TmdbCrew>,
    pub directors: Vec<TmdbCrew>,
    pub writers: Vec<TmdbCrew>,
}

// ─── Douban Models (T2.1) ────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanItem {
    pub id: String,
    pub title: String,
    pub poster: String,
    pub rate: String,
    pub year: String,
    pub card_subtitle: String,
    pub media_type: String, // "movie" | "tv"
    pub episodes_info: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanListResponse {
    pub total: usize,
    pub start: usize,
    pub limit: usize,
    pub has_more: bool,
    pub channel: String,
    pub list: Vec<DoubanItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanPerson {
    pub id: String,
    pub name: String,
    pub avatar: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanTrailer {
    pub id: String,
    pub title: String,
    pub cover_url: String,
    pub video_url: String,
    pub runtime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanDetail {
    pub id: String,
    pub title: String,
    pub original_title: String,
    pub year: String,
    pub media_type: String, // "movie" | "tv"
    pub poster: String,
    pub cover_url: String,
    pub rating: f64,
    pub rating_count: i64,
    pub card_subtitle: String,
    pub intro: String,
    pub genres: Vec<String>,
    pub directors: Vec<DoubanPerson>,
    pub actors: Vec<DoubanPerson>,
    pub countries: Vec<String>,
    pub languages: Vec<String>,
    pub pubdate: Vec<String>,
    pub durations: Vec<String>,
    pub aka: Vec<String>,
    pub episodes_count: Option<i32>,
    pub episodes_info: String,
    pub url: String,
    pub trailers: Vec<DoubanTrailer>,
    pub channel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanSearchItem {
    pub id: String,
    pub title: String,
    pub sub_title: String,
    pub year: String,
    pub media_type: String,
    pub episode: String,
    pub img: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanComment {
    pub id: String,
    pub user_name: String,
    pub user_avatar: String,
    pub user_url: String,
    /// 1..=5 star rating, or None if unrated
    pub rating: Option<u8>,
    pub content: String,
    pub time: String,
    pub votes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanCommentsResponse {
    pub comments: Vec<DoubanComment>,
    pub total: usize,
    pub start: usize,
    pub limit: usize,
    pub has_more: bool,
    pub channel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DoubanRecommendationItem {
    pub douban_id: String,
    pub title: String,
    pub poster: String,
    pub rating: String,
    pub year: String,
    pub media_type: String,
}

// ─── Unified Banner Models (T2.5) ────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BannerSlide {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub overview: String,
    pub backdrop: String,
    pub poster: String,
    pub year: String,
    pub rating: f64,
    pub media_type: String, // "movie" | "tv"
    pub tags: Vec<String>,
    /// "tmdb" | "douban" | "tx"
    pub source: String,
    pub tmdb_id: Option<i64>,
    pub douban_id: Option<String>,
    pub trailer_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BannerResponse {
    pub source: String,
    pub slides: Vec<BannerSlide>,
    pub fallback_notice: Option<String>,
}

// ─── Anime / Bangumi / AniList / YuC Models (T2.2) ───────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BangumiImages {
    pub large: String,
    pub common: String,
    pub medium: String,
    pub small: String,
    pub grid: String,
}

impl BangumiImages {
    pub fn best(&self) -> &str {
        if !self.large.is_empty() {
            &self.large
        } else if !self.common.is_empty() {
            &self.common
        } else if !self.medium.is_empty() {
            &self.medium
        } else if !self.small.is_empty() {
            &self.small
        } else {
            &self.grid
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BangumiCalendarItem {
    pub id: i64,
    pub name: String,
    pub name_cn: String,
    pub rating: Option<f64>,
    pub air_date: String,
    pub weekday: usize, // 0=Mon..6=Sun
    pub poster: String,
    pub images: BangumiImages,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BangumiCalendarDay {
    pub en: String, // "Mon".."Sun"
    pub cn: String, // "周一".."周日"
    pub items: Vec<BangumiCalendarItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct BangumiSubject {
    pub id: i64,
    pub name: String,
    pub name_cn: String,
    pub date: String,
    pub summary: String,
    pub poster: String,
    pub rating: f64,
    pub rating_total: i64,
    pub eps: Option<i32>,
    pub tags: Vec<String>,
    pub site_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AnimeScheduleItem {
    pub id: String,
    pub bangumi_id: Option<i64>,
    pub name: String,
    pub name_cn: String,
    pub alternate_titles: Vec<String>,
    pub weekday: i32, // 0=Mon..6=Sun, -1=online
    pub time: Option<String>,
    pub schedule_label: Option<String>,
    pub airing_at: Option<i64>,
    pub episode: Option<i32>,
    pub rating: Option<String>,
    pub air_date: Option<String>,
    pub poster: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AnimeScheduleSlot {
    pub time: String,
    pub items: Vec<AnimeScheduleItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AnimeScheduleDay {
    pub en: String,
    pub cn: String,
    pub date: Option<String>,
    pub slots: Vec<AnimeScheduleSlot>,
    pub unknown: Vec<AnimeScheduleItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AnimeScheduleData {
    /// "anilist" | "bangumi" | "yuc"
    pub source: String,
    pub requested_source: String,
    pub generated_at: i64,
    pub season: String,
    pub year: i32,
    pub days: Vec<AnimeScheduleDay>,
    pub unknown: Vec<AnimeScheduleItem>,
    pub online: Vec<AnimeScheduleItem>,
    pub from_cache: bool,
    pub fallback_errors: Vec<String>,
}

// ─── Smart Recommendations & Metadata Correction Models (T2.7) ───────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SmartRecommendationItem {
    pub title: String,
    pub poster: String,
    pub rating: f64,
    pub year: String,
    pub media_type: String, // "movie" | "tv"
    /// "douban" | "tmdb"
    pub source: String,
    pub douban_id: Option<String>,
    pub tmdb_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SmartRecommendationsResponse {
    pub mode: String, // "mixed" | "douban" | "tmdb"
    pub resolved_sources: Vec<String>,
    pub matched_tmdb_id: Option<i64>,
    pub matched_tmdb_type: Option<String>,
    pub from_cache: bool,
    pub items: Vec<SmartRecommendationItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MetadataCorrection {
    pub key: String,
    pub media_type: String, // "movie" | "tv"
    pub tmdb_id: Option<i64>,
    pub douban_id: String,
    pub title: String,
    pub original_title: String,
    pub poster: String,
    pub backdrop: String,
    pub year: String,
    pub overview: String,
    pub rating: f64,
    pub season_number: Option<i32>,
    pub updated_at: i64,
}

// ─── Streaming Multi-Source Search Models (T2.6) ─────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchStreamStartResponse {
    pub search_id: String,
    pub total_sources: usize,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SearchStreamEvent {
    #[serde(rename_all = "camelCase")]
    Started {
        search_id: String,
        keyword: String,
        total_sources: usize,
        from_cache: bool,
    },
    #[serde(rename_all = "camelCase")]
    SourceResult {
        search_id: String,
        source_key: String,
        source_name: String,
        source_kind: String,
        weight: i32,
        page: usize,
        page_count: usize,
        items: Vec<CmsVideoItem>,
        latency_ms: u64,
        completed_sources: usize,
        total_sources: usize,
        failed_sources: usize,
    },
    #[serde(rename_all = "camelCase")]
    SourceError {
        search_id: String,
        source_key: String,
        source_name: String,
        source_kind: String,
        error: String,
        latency_ms: u64,
        completed_sources: usize,
        total_sources: usize,
        failed_sources: usize,
    },
    #[serde(rename_all = "camelCase")]
    Done {
        search_id: String,
        keyword: String,
        total_sources: usize,
        completed_sources: usize,
        failed_sources: usize,
        total_items: usize,
        cancelled: bool,
        duration_ms: u64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchSuggestionItem {
    pub text: String,
    /// "history" | "exact" | "related" | "suggestion"
    #[serde(rename = "type")]
    pub suggestion_type: String,
    /// "history" | "douban" | "tmdb" | "cms"
    pub source: String,
    pub year: String,
    pub media_type: String,
    pub poster: String,
    pub douban_id: Option<String>,
    pub tmdb_id: Option<i64>,
    pub score: f64,
}

// ─── Phase 3: Player Enhancements Models ─────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderPresetInfo {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub description: String,
    pub category: String,
    pub recommended_for: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceProbeCandidate {
    pub key: String,
    pub url: String,
    #[serde(default)]
    pub headers: Option<MediaHttpHeaders>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceProbeResult {
    pub key: String,
    pub url: String,
    /// "ok" | "timeout" | "unreachable" | "unsupported"
    pub status: String,
    pub quality: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bandwidth_bps: Option<u64>,
    pub ping_time_ms: u64,
    pub load_speed_bps: u64,
    pub score: f64,
    pub from_cache: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedSubtitleInfo {
    pub original_path: String,
    pub prepared_path: String,
    pub title: String,
    pub format: String,
    pub encoding: String,
    pub converted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteUpdateItem {
    pub key: String,
    pub title: String,
    pub source_name: String,
    pub old_episodes: usize,
    pub new_episodes: usize,
    pub added_count: usize,
    pub is_invalid: bool,
    pub remote_title: Option<String>,
    pub vod_remarks: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteUpdateCheckSummary {
    pub checked_count: usize,
    pub updated_count: usize,
    pub invalid_count: usize,
    pub updated_items: Vec<FavoriteUpdateItem>,
    pub invalid_items: Vec<FavoriteUpdateItem>,
    pub message: String,
}

// ─── Phase 4: Multi-Netdisk, Pancheck, ACG Magnet & Anime Subscriptions ──────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UcNetdiskSettings {
    pub enabled: bool,
    pub cookie: String,
    pub token: String,
    pub save_path: String,
    pub auto_cleanup: bool,
    pub max_temp_files: usize,
    pub max_temp_size_gb: f64,
}

impl Default for UcNetdiskSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            cookie: String::new(),
            token: String::new(),
            save_path: "/PrismPlay_Temp".into(),
            auto_cleanup: true,
            max_temp_files: 12,
            max_temp_size_gb: 80.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BaiduNetdiskSettings {
    pub enabled: bool,
    pub cookie: String,
    pub save_path: String,
    pub auto_cleanup: bool,
    pub max_temp_files: usize,
    pub max_temp_size_gb: f64,
}

impl Default for BaiduNetdiskSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            cookie: String::new(),
            save_path: "/PrismPlay_Temp".into(),
            auto_cleanup: true,
            max_temp_files: 12,
            max_temp_size_gb: 80.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountPasswordNetdiskSettings {
    pub enabled: bool,
    pub account: String,
    pub password: String,
    pub save_path: String,
    pub auto_cleanup: bool,
    pub max_temp_files: usize,
    pub max_temp_size_gb: f64,
}

impl Default for AccountPasswordNetdiskSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            account: String::new(),
            password: String::new(),
            save_path: "/PrismPlay_Temp".into(),
            auto_cleanup: true,
            max_temp_files: 12,
            max_temp_size_gb: 80.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CmccNetdiskSettings {
    pub enabled: bool,
    pub authorization: String,
    pub save_path: String,
    pub auto_cleanup: bool,
    pub max_temp_files: usize,
    pub max_temp_size_gb: f64,
}

impl Default for CmccNetdiskSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            authorization: String::new(),
            save_path: "/PrismPlay_Temp".into(),
            auto_cleanup: true,
            max_temp_files: 12,
            max_temp_size_gb: 80.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Pan115NetdiskSettings {
    pub enabled: bool,
    pub cookie: String,
    pub save_path: String,
    pub auto_cleanup: bool,
    pub max_temp_files: usize,
    pub max_temp_size_gb: f64,
}

impl Default for Pan115NetdiskSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            cookie: String::new(),
            save_path: "/PrismPlay_Temp".into(),
            auto_cleanup: true,
            max_temp_files: 12,
            max_temp_size_gb: 80.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct NetdiskSettings {
    pub uc: UcNetdiskSettings,
    pub baidu: BaiduNetdiskSettings,
    pub tianyi: AccountPasswordNetdiskSettings,
    pub pan123: AccountPasswordNetdiskSettings,
    pub cmcc: CmccNetdiskSettings,
    pub pan115: Pan115NetdiskSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedNetdiskLink {
    pub provider: String,
    pub display_name: String,
    pub url: String,
    pub passcode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskQualityItem {
    pub name: String,
    pub url: String,
    pub priority: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskPlayUrlResult {
    pub provider: String,
    pub url: String,
    pub active_quality: String,
    pub qualities: Vec<NetdiskQualityItem>,
    pub headers: Option<MediaHttpHeaders>,
    pub saved_fid: Option<String>,
    pub use_stream_proxy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskSavedFileRecord {
    pub provider: String,
    pub saved_fid: String,
    pub share_id: String,
    pub orig_fid: String,
    pub file_name: String,
    pub size: u64,
    pub folder_fid: String,
    #[serde(default)]
    pub folder_path: String,
    pub last_accessed_at: i64,
    pub created_at: i64,
}

fn default_pancheck_content_status() -> String {
    "unchecked".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PancheckLinkInput {
    pub url: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub cloud_type: Option<String>,
    /// Optional PanSou note/title used to detect explicit `全N集` trailing gaps.
    #[serde(default)]
    pub note: Option<String>,
    /// Optional expected episode count override (when unambiguous).
    #[serde(default)]
    pub expected_episodes: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PancheckLinkResult {
    pub url: String,
    pub cloud_type: String,
    pub valid: bool,
    pub reason: String,
    pub rate_limited: bool,
    pub from_cache: bool,
    pub checked_at: i64,
    /// "complete" | "incomplete" | "empty" | "unchecked"
    #[serde(default = "default_pancheck_content_status")]
    pub content_status: String,
    /// Deduplicated logical regular episode count (e.g. 7 for 7 eps × 4 qualities).
    #[serde(default)]
    pub episode_count: Option<usize>,
    /// Raw video file count before quality/version deduplication (e.g. 28).
    #[serde(default)]
    pub video_file_count: Option<usize>,
    /// Detected quality/version group count (e.g. 4).
    #[serde(default)]
    pub version_count: Option<usize>,
    /// Human-readable episode coverage summary (e.g. "1-7集").
    #[serde(default)]
    pub episode_range: Option<String>,
    /// Flattened missing episode numbers (capped at 50 for compact IPC payloads).
    #[serde(default)]
    pub missing_episodes: Vec<u32>,
    /// Human-readable completeness warning (e.g. "缺第1集", "缺第3、5集").
    #[serde(default)]
    pub missing_summary: Option<String>,
    /// True if directory inspection stopped at the recursive traversal cap.
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PancheckTaskStatus {
    pub task_id: String,
    /// "running" | "completed" | "cancelled"
    pub state: String,
    pub total: usize,
    pub completed: usize,
    pub valid_count: usize,
    pub invalid_count: usize,
    #[serde(default)]
    pub incomplete_count: usize,
    pub results: Vec<PancheckLinkResult>,
    pub created_at: i64,
    pub updated_at: i64,
}

// ─── Phase 5: IPTV Live, EPG, Web Live & Short Dramas (T5.1 ~ T5.7) ──────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveSettings {
    pub enabled: bool,
    pub refresh_interval_hours: u32,
    pub default_ua: String,
    pub allow_http: bool,
    pub web_live_enabled: bool,
    pub douyin_cookie: String,
}

impl Default for LiveSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            refresh_interval_hours: 12,
            default_ua: "AptvPlayer/1.4.10".into(),
            allow_http: true,
            web_live_enabled: true,
            douyin_cookie: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IptvSourceRecord {
    pub key: String,
    pub name: String,
    pub url: String,
    pub epg_url: String,
    pub ua: String,
    /// "full" | "m3u8-only" | "direct"
    pub proxy_mode: String,
    pub allow_http: bool,
    pub cf_enhance: bool,
    pub enabled: bool,
    /// "custom" | "config" | "tvbox"
    pub from: String,
    pub channel_count: usize,
    pub tvbox_channels_json: Option<String>,
    pub last_refresh_at: Option<i64>,
    pub last_error: String,
    pub updated_at: i64,
}

impl Default for IptvSourceRecord {
    fn default() -> Self {
        Self {
            key: String::new(),
            name: String::new(),
            url: String::new(),
            epg_url: String::new(),
            ua: String::new(),
            proxy_mode: "m3u8-only".into(),
            allow_http: true,
            cf_enhance: false,
            enabled: true,
            from: "custom".into(),
            channel_count: 0,
            tvbox_channels_json: None,
            last_refresh_at: None,
            last_error: String::new(),
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct IptvChannelItem {
    pub id: String,
    pub source_key: String,
    pub tvg_id: String,
    pub name: String,
    pub logo: String,
    pub group: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IptvChannelLine {
    pub id: String,
    pub source_key: String,
    pub url: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IptvAggregatedChannel {
    pub key: String,
    pub name: String,
    pub tvg_id: String,
    pub logo: String,
    pub group: String,
    pub lines: Vec<IptvChannelLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct IptvChannelsPayload {
    pub source_key: String,
    pub epg_url: String,
    pub channels: Vec<IptvChannelItem>,
    pub aggregated: Vec<IptvAggregatedChannel>,
    pub groups: Vec<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgProgramItem {
    pub start: String,
    pub end: String,
    pub start_ts: i64,
    pub end_ts: i64,
    pub title: String,
    pub desc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgChannelSchedule {
    pub channel: String,
    pub epg_url: String,
    pub programs: Vec<EpgProgramItem>,
    pub now_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IptvLineProbeResult {
    pub url: String,
    pub ok: bool,
    pub status_code: Option<u16>,
    pub latency_ms: u64,
    pub first_byte_ms: u64,
    pub speed_bps: u64,
    pub content_type: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IptvRefreshSummary {
    pub refreshed_count: usize,
    pub failed_count: usize,
    pub total_channels: usize,
    pub details: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebLiveSourceRecord {
    pub id: String,
    /// "huya" | "bilibili" | "douyin"
    pub platform: String,
    pub room_id: String,
    pub name: String,
    pub category: String,
    pub avatar: String,
    pub enabled: bool,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Default for WebLiveSourceRecord {
    fn default() -> Self {
        Self {
            id: String::new(),
            platform: "bilibili".into(),
            room_id: String::new(),
            name: String::new(),
            category: "默认".into(),
            avatar: String::new(),
            enabled: true,
            sort_order: 0,
            created_at: 0,
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebLiveQualityItem {
    pub label: String,
    pub url: String,
    /// "m3u8" | "flv"
    pub format: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebLiveStreamInfo {
    pub platform: String,
    pub room_id: String,
    pub is_live: bool,
    pub title: String,
    pub anchor_name: String,
    pub avatar: String,
    pub cover: String,
    pub url: String,
    /// "m3u8" | "flv"
    pub format: String,
    pub headers: Option<MediaHttpHeaders>,
    pub qualities: Vec<WebLiveQualityItem>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DuanjuSourceInfo {
    pub key: String,
    pub name: String,
    pub api: String,
    pub type_id: String,
    pub type_name: String,
    pub sub_categories: Vec<CmsCategoryNode>,
}

// ─── Phase 6: Native Offline Download Center (T6.1 ~ T6.4) ───────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DownloadSettings {
    /// Custom root download directory; empty uses `<app_data_dir>/downloads`
    pub download_dir: String,
    pub max_concurrent_tasks: usize,
    pub threads_per_task: usize,
    pub remux_mp4: bool,
    pub prefer_offline_playback: bool,
}

impl Default for DownloadSettings {
    fn default() -> Self {
        Self {
            download_dir: String::new(),
            max_concurrent_tasks: 2,
            threads_per_task: 6,
            remux_mp4: false,
            prefer_offline_playback: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DownloadTaskRecord {
    pub id: String,
    /// "m3u8" | "direct" | "netdisk"
    pub task_type: String,
    pub session_id: String,
    pub source_key: String,
    pub source_name: String,
    pub title: String,
    pub episode_index: usize,
    pub episode_name: String,
    pub poster: String,
    pub url: String,
    pub headers_json: String,
    pub output_path: String,
    pub temp_dir: String,
    /// "queued" | "downloading" | "merging" | "paused" | "completed" | "failed" | "cancelled"
    pub status: String,
    pub progress: f64,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub downloaded_segments: usize,
    pub total_segments: usize,
    pub speed_bps: u64,
    pub error_message: String,
    pub remux_mp4: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Default for DownloadTaskRecord {
    fn default() -> Self {
        Self {
            id: String::new(),
            task_type: "m3u8".into(),
            session_id: String::new(),
            source_key: String::new(),
            source_name: String::new(),
            title: String::new(),
            episode_index: 0,
            episode_name: String::new(),
            poster: String::new(),
            url: String::new(),
            headers_json: String::new(),
            output_path: String::new(),
            temp_dir: String::new(),
            status: "queued".into(),
            progress: 0.0,
            downloaded_bytes: 0,
            total_bytes: 0,
            downloaded_segments: 0,
            total_segments: 0,
            speed_bps: 0,
            error_message: String::new(),
            remux_mp4: false,
            created_at: 0,
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueDownloadItem {
    pub session_id: String,
    #[serde(default)]
    pub source_key: String,
    #[serde(default)]
    pub source_name: String,
    pub title: String,
    pub episode_index: usize,
    pub episode_name: String,
    #[serde(default)]
    pub poster: String,
    pub url: String,
    #[serde(default)]
    pub task_type: Option<String>,
    #[serde(default)]
    pub headers: Option<MediaHttpHeaders>,
    #[serde(default)]
    pub remux_mp4: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineEpisodeEntry {
    pub episode_index: usize,
    pub episode_name: String,
    pub output_path: String,
    pub size_bytes: u64,
    pub task_id: String,
}

// ─── Phase 7: Themes, Notifications, Migration & Version/Protocol (T7.1~T7.5) ─

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ThemeSettings {
    /// "default" | "dark_blue" | "purple_dream" | "green_forest" | "orange_sunset" | "pink_candy" | "cyan_ocean"
    pub built_in_theme: String,
    pub enable_built_in_theme: bool,
    pub custom_css: String,
    pub desktop_notifications_enabled: bool,
    pub auto_check_updates: bool,
    /// Optional custom GitHub repo (`owner/repo`) or raw VERSION.txt URL
    pub update_repo_url: String,
}

impl Default for ThemeSettings {
    fn default() -> Self {
        Self {
            built_in_theme: "default".into(),
            enable_built_in_theme: true,
            custom_css: String::new(),
            desktop_notifications_enabled: true,
            auto_check_updates: true,
            update_repo_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRecord {
    pub id: String,
    /// "favorite_update" | "system" | "announcement"
    pub kind: String,
    pub title: String,
    pub content: String,
    /// Optional JSON payload for clicking to jump (`{"route":"library"}` or `{"route":"search","query":"..."}`)
    pub link_json: String,
    pub is_read: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct MigrationImportResult {
    /// "moontv-desktop" | "moontvplus-web" | "config-only"
    pub detected_format: String,
    pub settings_imported: bool,
    pub sources_imported: usize,
    pub scripts_imported: usize,
    pub play_records_imported: usize,
    pub favorites_imported: usize,
    pub search_history_imported: usize,
    pub skip_configs_imported: usize,
    pub episode_filters_imported: usize,
    pub corrections_imported: usize,
    pub danmaku_filters_imported: usize,
    pub iptv_sources_imported: usize,
    pub web_live_sources_imported: usize,
    pub local_prefs_imported: usize,
    pub warnings: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionCheckResult {
    pub current_version: String,
    pub upstream_baseline: String,
    pub latest_version: Option<String>,
    /// "has_update" | "no_update" | "fetch_failed"
    pub status: String,
    pub has_update: bool,
    pub release_url: String,
    pub changelog: String,
    pub checked_at: i64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeepLinkAction {
    pub raw_url: String,
    /// "play" | "search" | "open"
    pub action: String,
    pub url: Option<String>,
    pub query: Option<String>,
    pub route: Option<String>,
    pub title: Option<String>,
}
