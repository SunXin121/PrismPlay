pub mod ad_filter;
pub mod anime_schedule;
pub mod cms;
pub mod commands;
pub mod danmaku;
pub mod db;
pub mod discover_commands;
pub mod douban;
pub mod download_commands;
pub mod downloader;
pub mod duanju;
pub mod embedded_mpv;
pub mod error;
pub mod filename;
pub mod http_client;
pub mod iptv;
pub mod live_commands;
pub mod m3u8;
pub mod media_util;
pub mod migration;
pub mod models;
pub mod mpv;
pub mod netdisk;
pub mod netdisk_commands;
pub mod notifications;
pub mod pancheck;
pub mod pansou;
pub mod player_commands;
pub mod proxy;
pub mod quark;
pub mod scheduler;
pub mod script_engine;
pub mod search_stream;
pub mod shader;
pub mod source_commands;
pub mod speed_test;
pub mod ssrf;
pub mod subtitle;
pub mod system_commands;
pub mod tmdb;
pub mod tvbox;
pub mod update_checker;
pub mod version;
pub mod web_live;

use ad_filter::AdFilterService;
use anime_schedule::AnimeScheduleService;
use cms::CmsService;
use commands::AppState;
use danmaku::DanmakuService;
use db::Database;
use douban::DoubanService;
use downloader::DownloadManager;
use embedded_mpv::EmbeddedMpvHost;
use iptv::IptvService;
use mpv::MpvController;
use netdisk::NetDiskManager;
use notifications::NotificationService;
use pancheck::PancheckService;
use pansou::PansouService;
use proxy::LocalProxyServer;
use quark::QuarkService;
use scheduler::{register_builtin_tasks, EventEmitter, TaskScheduler};
use script_engine::ScriptEngineService;
use search_stream::SearchStreamManager;
use speed_test::SpeedTestService;
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tmdb::TmdbService;
use tracing::info;
use tvbox::TvBoxService;
use web_live::WebLiveService;

/// Return freed heap pages back to the OS on Linux glibc (prevents long-lived RSS retention
/// after tearing down libmpv demuxer buffers or clearing multi-thread proxy caches).
pub fn trim_process_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Configure glibc malloc and WebKitGTK Skia worker counts before worker threads / WebKit child
/// processes spawn so per-thread arenas and excessive raster workers don't hoard fragmented RAM/VRAM.
fn tune_linux_allocator() {
    #[cfg(target_os = "linux")]
    {
        // Keep WebKitGTK 2.54's native GPU-accelerated SkiaCompositor (`UseSkiaForComposition=1`)
        // active: falling back to legacy TextureMapper or forcing `WEBKIT_SKIA_ENABLE_CPU_RENDERING=1`
        // breaks polygon(evenodd) cutout masks, accelerated Canvas buffers, and ARGB8888 DMA-BUF
        // swapchain transitions during embedded libmpv playback (causing flicker and white screens).
        if std::env::var_os("WEBKIT_SKIA_CPU_PAINTING_THREADS").is_none() {
            // Default spawns up to 8 SkiaCPUWorker threads inside WebKitWebProcess
            std::env::set_var("WEBKIT_SKIA_CPU_PAINTING_THREADS", "2");
        }
        if std::env::var_os("WEBKIT_SKIA_GPU_PAINTING_THREADS").is_none() {
            // Keep 2 GPU worker threads so tall multi-row poster pages don't starve tile uploads
            std::env::set_var("WEBKIT_SKIA_GPU_PAINTING_THREADS", "2");
        }
    }

    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unsafe {
        if std::env::var_os("MALLOC_ARENA_MAX").is_none() {
            // Inherited by WebKitWebProcess & WebKitNetworkProcess subprocesses
            std::env::set_var("MALLOC_ARENA_MAX", "2");
        }
        const M_TRIM_THRESHOLD: libc::c_int = -1;
        const M_MMAP_THRESHOLD: libc::c_int = -3;
        const M_ARENA_MAX: libc::c_int = -8;
        libc::mallopt(M_ARENA_MAX, 2);
        // 64 KiB threshold returns medium FFmpeg/HTTP buffers directly to the OS via munmap
        // instead of fragmenting glibc 64 MiB per-thread arena segments.
        libc::mallopt(M_MMAP_THRESHOLD, 64 * 1024);
        libc::mallopt(M_TRIM_THRESHOLD, 128 * 1024);
    }
}

/// Merge loopback hosts (`127.0.0.1`, `localhost`, `::1`) into a comma-separated `NO_PROXY`
/// list so embedded `libmpv` (libcurl / FFmpeg) never forwards PrismPlay's local Axum Range/HLS
/// proxy traffic (`http://127.0.0.1:<port>/...`) through an external `HTTP_PROXY`/`ALL_PROXY`.
fn merge_loopback_no_proxy<'a>(sources: impl IntoIterator<Item = &'a str>) -> String {
    const REQUIRED: [&str; 3] = ["127.0.0.1", "localhost", "::1"];
    let mut entries: Vec<String> = Vec::new();
    let has_lower = |needle: &str, list: &[String]| {
        list.iter().any(|e| {
            e.eq_ignore_ascii_case(needle)
                || (needle == "::1" && e.eq_ignore_ascii_case("[::1]"))
        })
    };

    for src in sources {
        for raw in src.split([',', ';']) {
            let item = raw.trim();
            if item.is_empty() {
                continue;
            }
            if item == "*" {
                return "*".to_string();
            }
            if !entries.iter().any(|e| e.eq_ignore_ascii_case(item)) {
                entries.push(item.to_string());
            }
        }
    }

    for host in REQUIRED {
        if !has_lower(host, &entries) {
            entries.push(host.to_string());
        }
    }

    entries.join(",")
}

/// Ensure process environment (both OS block and Windows UCRT `getenv` cache) excludes loopback
/// from HTTP/HTTPS/ALL proxy forwarding. Called single-threaded at the start of `run()`.
fn ensure_loopback_no_proxy() {
    let upper = std::env::var("NO_PROXY").ok();
    #[cfg(unix)]
    let lower = std::env::var("no_proxy").ok();
    #[cfg(not(unix))]
    let lower: Option<String> = None;

    let merged = merge_loopback_no_proxy(
        upper
            .as_deref()
            .into_iter()
            .chain(lower.as_deref()),
    );

    if upper.as_deref() != Some(merged.as_str()) {
        std::env::set_var("NO_PROXY", &merged);
    }
    #[cfg(unix)]
    if lower.as_deref() != Some(merged.as_str()) {
        std::env::set_var("no_proxy", &merged);
    }
    #[cfg(windows)]
    {
        extern "C" {
            fn _putenv_s(
                varname: *const std::ffi::c_char,
                value_string: *const std::ffi::c_char,
            ) -> std::ffi::c_int;
        }
        if let Ok(val) = std::ffi::CString::new(merged.as_str()) {
            unsafe {
                let _ = _putenv_s(b"NO_PROXY\0".as_ptr() as *const std::ffi::c_char, val.as_ptr());
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    ensure_loopback_no_proxy();
    tune_linux_allocator();
    // Apply before Tauri creates the initial WebView so WebKitNetworkProcess inherits the limit.
    embedded_mpv::configure_webkit_memory_pressure();

    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "prismplay_desktop_lib=info,warn".into()),
        )
        .try_init();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data dir");
            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| data_dir.join("cache"));

            std::fs::create_dir_all(&data_dir)?;
            let ass_dir = cache_dir.join("danmaku_ass");
            let subtitle_cache_dir = cache_dir.join("subtitles");
            let thumb_cache_dir = cache_dir.join("thumbnails");
            let image_cache_dir = cache_dir.join("images");
            std::fs::create_dir_all(&ass_dir)?;
            std::fs::create_dir_all(&subtitle_cache_dir)?;
            std::fs::create_dir_all(&thumb_cache_dir)?;
            std::fs::create_dir_all(&image_cache_dir)?;

            let db_path = data_dir.join("prismplay.db");
            info!("[init] SQLite database: {:?}", db_path);
            let db = Arc::new(Database::open(&db_path)?);
            let _ = db.clear_danmaku_cache(true);

            let quark = Arc::new(QuarkService::new(db.clone())?);
            let netdisk = Arc::new(NetDiskManager::new(db.clone(), quark.clone())?);
            let pancheck = Arc::new(PancheckService::new()?);
            let iptv = Arc::new(IptvService::new()?);
            let web_live = Arc::new(WebLiveService::new()?);
            let cms = Arc::new(CmsService::new()?);
            let scripts = Arc::new(ScriptEngineService::new()?);
            let tvbox = Arc::new(TvBoxService::new()?);
            let ad_filter = Arc::new(AdFilterService::new(db.clone()));
            let downloads_dir = data_dir.join("downloads");
            let downloader = Arc::new(DownloadManager::new(
                db.clone(),
                ad_filter.clone(),
                downloads_dir,
                Some(app.handle().clone()),
            )?);
            let notifications = Arc::new(NotificationService::new(
                db.clone(),
                Some(app.handle().clone()),
            ));
            let initial_deep_link = std::env::args()
                .skip(1)
                .find_map(|arg| version::parse_deep_link(&arg));
            let pansou = Arc::new(PansouService::new()?);
            let danmaku = Arc::new(DanmakuService::new(db.clone(), ass_dir)?);
            let tmdb = Arc::new(TmdbService::new()?);
            let douban = Arc::new(DoubanService::new()?);
            let anime = Arc::new(AnimeScheduleService::new()?);
            let search_stream = Arc::new(SearchStreamManager::new());
            let speed_test = Arc::new(SpeedTestService::new()?);
            let mpv = Arc::new(MpvController::new(app.handle().clone()));
            if let Ok(saved) = db.load_settings() {
                if saved.theme == "light" {
                    embedded_mpv::set_webview_idle_background(
                        248.0 / 255.0,
                        250.0 / 255.0,
                        252.0 / 255.0,
                    );
                } else {
                    embedded_mpv::set_webview_idle_background(
                        5.0 / 255.0,
                        8.0 / 255.0,
                        13.0 / 255.0,
                    );
                }
            }
            let resource_dir = app.path().resource_dir().ok();
            if let Some(main_win) = app.get_webview_window("main") {
                let host = EmbeddedMpvHost::attach_to_window(&main_win, resource_dir);
                mpv.set_embedded_host(host);
            }

            let proxy = tauri::async_runtime::block_on(LocalProxyServer::start_with_image_cache(
                db.clone(),
                quark.clone(),
                ad_filter.clone(),
                Some(image_cache_dir),
            ))?;
            tvbox.set_proxy_auth_token(proxy.auth_token());

            let sched_handle = app.handle().clone();
            let sched_emitter: EventEmitter = Arc::new(move |event, payload| {
                let _ = sched_handle.emit(event, payload);
            });
            let scheduler = TaskScheduler::new(db.clone(), Some(sched_emitter));
            register_builtin_tasks(
                &scheduler,
                scheduler::BuiltinTaskDeps {
                    db: db.clone(),
                    quark: quark.clone(),
                    cms: cms.clone(),
                    scripts: Some(scripts.clone()),
                    tvbox: Some(tvbox.clone()),
                    iptv: Some(iptv.clone()),
                    notifications: Some(notifications.clone()),
                },
            );
            tauri::async_runtime::block_on(async {
                std::mem::drop(scheduler.start());
            });

            // Broadcast live proxy throughput stats only when metrics actually change (zero idle wakeups)
            type ProxyStatsSignature = (u64, u64, usize, usize, u64, u64, usize, u64);
            let stats_proxy = proxy.clone();
            let stats_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(1));
                let mut last_sig: Option<ProxyStatsSignature> = None;
                loop {
                    ticker.tick().await;
                    let s = stats_proxy.stats();
                    let sig = (
                        s.speed_bytes_per_sec,
                        s.total_bytes_downloaded,
                        s.active_streams,
                        s.active_chunk_requests,
                        s.cache_hits,
                        s.cache_misses,
                        s.cache_bytes,
                        s.url_refreshes,
                    );
                    if last_sig != Some(sig) {
                        last_sig = Some(sig);
                        let _ = stats_handle.emit("proxy:stats", s);
                    }
                }
            });

            app.manage(AppState {
                db,
                quark,
                netdisk,
                pancheck,
                iptv,
                web_live,
                downloader,
                cms,
                scripts,
                tvbox,
                ad_filter,
                proxy,
                scheduler,
                pansou,
                danmaku,
                tmdb,
                douban,
                anime,
                search_stream,
                speed_test,
                mpv,
                subtitle_cache_dir,
                thumb_cache_dir,
                notifications,
                pending_deep_link: parking_lot::Mutex::new(initial_deep_link),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::set_webview_background,
            commands::get_db_info,
            commands::quark_validate_cookie,
            commands::quark_open_share,
            commands::quark_open_share_unified,
            commands::quark_get_session,
            commands::quark_get_session_unified,
            commands::quark_transfer_share,
            commands::quark_check_links,
            commands::quark_list_saved_files,
            commands::quark_delete_saved_files,
            commands::quark_run_lru_cleanup,
            commands::quark_get_episode_qualities,
            commands::quark_download_subtitle,
            commands::play_quark_episode,
            commands::mpv_play_media,
            commands::proxy_register_profile,
            commands::proxy_build_url,
            commands::get_proxy_stats,
            commands::clear_proxy_cache,
            commands::mpv_detect,
            commands::mpv_set_viewport,
            commands::mpv_get_state,
            commands::mpv_toggle_pause,
            commands::mpv_set_pause,
            commands::mpv_seek,
            commands::mpv_set_volume,
            commands::mpv_toggle_mute,
            commands::mpv_set_speed,
            commands::mpv_set_audio_track,
            commands::mpv_set_subtitle_track,
            commands::mpv_add_subtitle_file,
            commands::mpv_set_danmaku_visible,
            commands::mpv_show_osd,
            commands::mpv_stop,
            commands::pansou_search,
            commands::pansou_health_check,
            commands::danmaku_search,
            commands::danmaku_match,
            commands::danmaku_get_episodes,
            commands::danmaku_load_to_mpv,
            commands::danmaku_test_connection,
            commands::danmaku_get_memory,
            commands::danmaku_list_filters,
            commands::danmaku_add_filter,
            commands::danmaku_toggle_filter,
            commands::danmaku_delete_filter,
            commands::danmaku_cache_stats,
            commands::danmaku_clear_cache,
            commands::tmdb_test_connection,
            commands::tmdb_trending,
            commands::tmdb_upcoming,
            commands::tmdb_discover,
            commands::tmdb_search,
            commands::tmdb_detail,
            commands::tmdb_season_episodes,
            commands::list_play_records,
            commands::save_play_record,
            commands::delete_play_record,
            commands::delete_play_records,
            commands::clear_play_records,
            commands::list_favorites,
            commands::save_favorite,
            commands::remove_favorite,
            commands::list_search_history,
            commands::add_search_history,
            commands::remove_search_history,
            commands::clear_search_history,
            commands::get_skip_config,
            commands::list_skip_configs,
            commands::save_skip_config,
            commands::delete_skip_config,
            commands::get_episode_filter_config,
            commands::save_episode_filter_config,
            commands::delete_episode_filter_config,
            commands::get_episode_title_correction,
            commands::save_episode_title_correction,
            commands::delete_episode_title_correction,
            commands::get_global_kv,
            commands::set_global_kv,
            commands::delete_global_kv,
            commands::list_global_kv_prefix,
            commands::scheduler_list_tasks,
            commands::scheduler_update_task,
            commands::scheduler_trigger_task,
            commands::scheduler_list_logs,
            commands::scheduler_clear_logs,
            // Phase 1: Video Source Ecosystem (T1.1 ~ T1.10)
            source_commands::sources_list_admin,
            source_commands::sources_save_cms,
            source_commands::sources_delete_cms,
            source_commands::sources_toggle_enabled,
            source_commands::sources_update_weight,
            source_commands::sources_set_proxy_mode,
            source_commands::sources_reorder,
            source_commands::sources_toggle_pin,
            source_commands::sources_set_disabled_batch,
            source_commands::sources_validate_batch,
            source_commands::config_file_get,
            source_commands::config_file_save,
            source_commands::config_subscription_pull,
            source_commands::source_browse_list_sources,
            source_commands::source_browse_categories,
            source_commands::source_browse_videos,
            source_commands::source_browse_search,
            source_commands::source_get_detail_session,
            source_commands::sources_search_multi,
            source_commands::scripts_list,
            source_commands::scripts_get_template,
            source_commands::scripts_save,
            source_commands::scripts_delete,
            source_commands::scripts_toggle,
            source_commands::scripts_import,
            source_commands::scripts_export,
            source_commands::scripts_test,
            source_commands::scripts_list_recommend_sources,
            source_commands::scripts_get_recommend,
            source_commands::scripts_resolve_play_url,
            source_commands::tvbox_get_overview,
            source_commands::tvbox_save_config,
            source_commands::tvbox_load_config,
            source_commands::tvbox_pick_depot,
            source_commands::tvbox_load_site,
            source_commands::tvbox_sync_lives,
            source_commands::tvbox_resolve_play,
            source_commands::tvbox_probe_lines,
            source_commands::tvbox_get_credentials,
            source_commands::tvbox_set_netdisk_credential,
            source_commands::tvbox_set_bili_credential,
            source_commands::ad_filter_get_config,
            source_commands::ad_filter_get_template,
            source_commands::ad_filter_save_config,
            source_commands::ad_filter_test,
            // Phase 2: Multi-Source Discovery, Anime Schedule, Banner, Stream Search & Corrections
            discover_commands::douban_test_connection,
            discover_commands::douban_categories,
            discover_commands::douban_recommends,
            discover_commands::douban_list,
            discover_commands::douban_detail,
            discover_commands::douban_search,
            discover_commands::douban_recommendations,
            discover_commands::douban_comments,
            discover_commands::douban_clear_cache,
            discover_commands::anime_test_connection,
            discover_commands::bangumi_calendar,
            discover_commands::bangumi_subject,
            discover_commands::anime_schedule,
            discover_commands::tmdb_images,
            discover_commands::tmdb_episode_images,
            discover_commands::tmdb_videos,
            discover_commands::tmdb_credits,
            discover_commands::tmdb_resolve_by_title,
            discover_commands::smart_recommendations,
            discover_commands::home_banner,
            discover_commands::home_hot_duanju,
            discover_commands::list_custom_categories,
            discover_commands::save_custom_categories,
            discover_commands::search_stream_start,
            discover_commands::search_stream_cancel,
            discover_commands::search_stream_clear_cache,
            discover_commands::search_suggestions,
            discover_commands::get_metadata_correction,
            discover_commands::save_metadata_correction,
            discover_commands::delete_metadata_correction,
            discover_commands::list_metadata_corrections,
            // Phase 3: Speed Probe, Subtitles, Danmaku Heatmap & Update Check
            player_commands::player_probe_sources,
            player_commands::player_clear_speed_cache,
            player_commands::player_prefetch_stream,
            player_commands::player_extract_thumbnail,
            player_commands::subtitle_prepare_and_load,
            player_commands::subtitle_convert_file,
            player_commands::mpv_set_sub_delay,
            player_commands::mpv_set_sub_scale,
            player_commands::mpv_set_sub_pos,
            player_commands::danmaku_get_comments,
            player_commands::danmaku_get_heatmap,
            player_commands::danmaku_preload_episode,
            player_commands::danmaku_import_xml,
            player_commands::danmaku_export_filters,
            player_commands::danmaku_import_filters,
            player_commands::check_favorites_updates,
            player_commands::set_favorite_completed,
            player_commands::remove_favorites_batch,
            player_commands::cleanup_old_play_records,
            // Phase 4: Multi-Netdisk & Pancheck
            netdisk_commands::netdisk_detect_link,
            netdisk_commands::netdisk_configured_providers,
            netdisk_commands::netdisk_validate_provider,
            netdisk_commands::netdisk_open_share,
            netdisk_commands::netdisk_get_session,
            netdisk_commands::netdisk_resolve_episode_url,
            netdisk_commands::netdisk_play_episode,
            netdisk_commands::netdisk_list_saved_files,
            netdisk_commands::netdisk_delete_saved_files,
            netdisk_commands::netdisk_run_lru_cleanup,
            netdisk_commands::pancheck_start,
            netdisk_commands::pancheck_status,
            netdisk_commands::pancheck_cancel,
            netdisk_commands::pancheck_check_one,
            netdisk_commands::pancheck_clear_cache,
            // Phase 5: IPTV Live, EPG, Web Live & Short Dramas (T5.1 ~ T5.7)
            live_commands::iptv_list_sources,
            live_commands::iptv_save_source,
            live_commands::iptv_delete_source,
            live_commands::iptv_import_stubs,
            live_commands::iptv_get_channels,
            live_commands::iptv_refresh_source,
            live_commands::iptv_refresh_all,
            live_commands::iptv_get_epg,
            live_commands::iptv_probe_lines,
            live_commands::iptv_play_channel,
            live_commands::web_live_list_sources,
            live_commands::web_live_save_source,
            live_commands::web_live_delete_source,
            live_commands::web_live_resolve,
            live_commands::web_live_play,
            live_commands::duanju_get_sources,
            live_commands::duanju_get_videos,
            live_commands::duanju_get_recommends,
            live_commands::duanju_get_session,
            // Phase 6: Native Offline Download Center (T6.1 ~ T6.4)
            download_commands::download_enqueue_batch,
            download_commands::download_list,
            download_commands::download_pause,
            download_commands::download_resume,
            download_commands::download_retry,
            download_commands::download_cancel,
            download_commands::download_delete,
            download_commands::download_open_folder,
            download_commands::download_get_offline_map,
            download_commands::download_find_local_file,
            download_commands::download_clear_completed,
            download_commands::download_get_root_dir,
            // Phase 7: Notifications, Local Prefs Sync, Migration, Reset, Version & moontv:// Protocol
            system_commands::notification_list,
            system_commands::notification_unread_count,
            system_commands::notification_create,
            system_commands::notification_mark_read,
            system_commands::notification_mark_all_read,
            system_commands::notification_delete,
            system_commands::notification_clear,
            system_commands::notification_send_test,
            system_commands::local_prefs_load,
            system_commands::local_prefs_save,
            system_commands::migration_export_to_file,
            system_commands::migration_import_from_file,
            system_commands::migration_import_json,
            system_commands::system_factory_reset,
            system_commands::system_get_app_meta,
            system_commands::system_check_version,
            system_commands::system_parse_deep_link,
            system_commands::system_register_url_scheme,
            system_commands::system_take_pending_deep_link,
        ])
        .build(tauri::generate_context!())
        .expect("error while building PrismPlay");

    app.run(|app_handle, event| match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } if label == "main" => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.search_stream.cancel(None);
                state.downloader.pause_all_on_exit();
                state.scheduler.shutdown();
                state.mpv.stop_blocking();
                state.proxy.shutdown();
                state.db.checkpoint_and_shrink();
            }
        }
        RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.search_stream.cancel(None);
                state.downloader.pause_all_on_exit();
                state.scheduler.shutdown();
                state.mpv.stop_blocking();
                state.proxy.shutdown();
                state.db.checkpoint_and_shrink();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::merge_loopback_no_proxy;

    #[test]
    fn merge_loopback_no_proxy_handles_empty_existing_and_wildcard() {
        assert_eq!(merge_loopback_no_proxy([]), "127.0.0.1,localhost,::1");
        assert_eq!(merge_loopback_no_proxy(["  , ; "]), "127.0.0.1,localhost,::1");
        assert_eq!(merge_loopback_no_proxy(["*"]), "*");
        assert_eq!(merge_loopback_no_proxy(["foo.com, *"]), "*");
        assert_eq!(
            merge_loopback_no_proxy(["example.com; LocalHost", "127.*", "[::1]"]),
            "example.com,LocalHost,127.*,[::1],127.0.0.1"
        );
    }
}
