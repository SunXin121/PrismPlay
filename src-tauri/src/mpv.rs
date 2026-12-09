use crate::embedded_mpv::{
    EmbeddedMpvHost, RECOMMENDED_LIVE_BACK_MIB, RECOMMENDED_LIVE_CACHE_MIB,
    RECOMMENDED_LIVE_READAHEAD_SECS, RECOMMENDED_LOCAL_BACK_MIB, RECOMMENDED_LOCAL_CACHE_MIB,
    RECOMMENDED_LOCAL_READAHEAD_SECS, RECOMMENDED_VOD_BACK_MIB, RECOMMENDED_VOD_CACHE_MIB,
    RECOMMENDED_VOD_READAHEAD_SECS,
};
use crate::error::{AppError, AppResult};
use crate::models::{
    EmbeddedViewportRect, MediaHttpHeaders, MpvDetectInfo, MpvState, MpvTrack, MpvVideoParams,
};
use crate::ssrf::sanitize_header_value;
use parking_lot::{Mutex as SyncMutex, RwLock};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, Mutex};
use tracing::{debug, info, warn};

const IPC_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const STATE_EMIT_INTERVAL: Duration = Duration::from_millis(400);

/// Labeled FFmpeg `libplacebo` filter used to reshape & tone-map non-backwards-compatible
/// Dolby Vision streams (e.g. Profile 5 IPTPQc2, `colormatrix=dolbyvision`) that mpv's
/// legacy `vo=libmpv` (`vo_gpu`) OpenGL render API cannot decode on its own.
/// Outputs 10-bit `p010` BT.709 sRGB (`iec61966-2-1`) without filter-side dithering so
/// `vo_libmpv` performs a single final dither pass to `GL_RGBA8` with zero shadow crushing.
const DOVI_VF_LABEL: &str = "prismplay-dovi";
const DOVI_VF_EXPR: &str = "@prismplay-dovi:lavfi=[libplacebo=format=p010:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1:range=limited:apply_dolbyvision=true:tonemapping=auto:peak_detect=false:upscaler=none:downscaler=none:dithering=none]";
const DOVI_VF_ADD_REQ_BASE: u64 = 0x444F_5649_0000_0000;

/// Returns `true` when the active video stream uses a Dolby Vision IPTPQc2 color space
/// (Profile 5 or `colormatrix=dolbyvision`) that requires `libplacebo` RPU reshaping under
/// `vo=libmpv`. Profile 7/8 streams with compatible HDR10/HLG/SDR base layers (`bt.2020-ncl`
/// / `bt.709`) stay on the zero-copy `hwdec=auto-safe` path with no filter overhead.
fn requires_dovi_reshape(colormatrix: Option<&str>, dolby_vision_profile: Option<i64>) -> bool {
    if dolby_vision_profile == Some(5) {
        return true;
    }
    let Some(cm) = colormatrix else {
        return false;
    };
    let lower = cm.trim().to_ascii_lowercase();
    lower == "dolbyvision" || lower.contains("dolby") || lower.contains("dovi")
}

#[derive(Default)]
struct DoviFilterState {
    active: bool,
    attempted: bool,
    seen_in_vf: bool,
    pending_add_req_id: Option<u64>,
    next_gen: u64,
    selected_vid: Option<i64>,
}

impl DoviFilterState {
    fn reset_for_new_file(
        &mut self,
        cmd_tx: &mpsc::UnboundedSender<String>,
        shared_flag: &AtomicBool,
    ) {
        let needs_ipc_reset = shared_flag.swap(false, Ordering::AcqRel);
        self.active = false;
        self.attempted = false;
        self.seen_in_vf = false;
        self.pending_add_req_id = None;
        self.selected_vid = None;
        if needs_ipc_reset {
            let _ = send_json_cmd(cmd_tx, 0, json!(["vf", "remove", format!("@{DOVI_VF_LABEL}")]));
            let _ = send_json_cmd(cmd_tx, 0, json!(["set_property", "hwdec", "auto-safe"]));
        }
    }

    fn sync(
        &mut self,
        colormatrix: Option<&str>,
        dolby_vision_profile: Option<i64>,
        cmd_tx: &mpsc::UnboundedSender<String>,
        shared_flag: &AtomicBool,
    ) {
        if requires_dovi_reshape(colormatrix, dolby_vision_profile) {
            if !self.active && !self.attempted {
                self.active = true;
                self.attempted = true;
                self.seen_in_vf = false;
                self.next_gen = self.next_gen.wrapping_add(1).max(1);
                let rid = DOVI_VF_ADD_REQ_BASE | (self.next_gen & 0xFFFF_FFFF);
                self.pending_add_req_id = Some(rid);
                shared_flag.store(true, Ordering::Release);
                info!(
                    "[embedded-mpv] detected Dolby Vision IPT stream (colormatrix={:?}, profile={:?}); enabling libplacebo RPU reshape filter",
                    colormatrix, dolby_vision_profile
                );
                // `lavfi=[libplacebo=...]` requires CPU-accessible `p010` frames; switching
                // from zero-copy `auto-safe` (e.g. `cuda`) to `auto-copy` keeps HW decoding
                // (`nvdec-copy`/`vaapi-copy`) while feeding RPU side data into libplacebo.
                let _ = send_json_cmd(cmd_tx, 0, json!(["set_property", "hwdec", "auto-copy"]));
                let _ = send_json_cmd(cmd_tx, 0, json!(["vf", "remove", format!("@{DOVI_VF_LABEL}")]));
                let _ = send_json_cmd(cmd_tx, rid, json!(["vf", "add", DOVI_VF_EXPR]));
            }
        } else if self.active && colormatrix.is_some() {
            // Definitive non-DV video stream (e.g. user switched video track inside container)
            info!(
                "[embedded-mpv] non-DV stream active (colormatrix={:?}, profile={:?}); removing libplacebo reshape filter",
                colormatrix, dolby_vision_profile
            );
            self.active = false;
            self.seen_in_vf = false;
            self.pending_add_req_id = None;
            shared_flag.store(false, Ordering::Release);
            let _ = send_json_cmd(cmd_tx, 0, json!(["vf", "remove", format!("@{DOVI_VF_LABEL}")]));
            let _ = send_json_cmd(cmd_tx, 0, json!(["set_property", "hwdec", "auto-safe"]));
        }
    }

    fn handle_reply(
        &mut self,
        request_id: u64,
        error: Option<&str>,
        cmd_tx: &mpsc::UnboundedSender<String>,
        shared_flag: &AtomicBool,
    ) {
        if self.pending_add_req_id != Some(request_id) {
            return;
        }
        self.pending_add_req_id = None;
        if error != Some("success") {
            warn!(
                "[embedded-mpv] libplacebo Dolby Vision filter failed ({}); restoring hwdec=auto-safe",
                error.unwrap_or("unknown error")
            );
            self.active = false;
            self.seen_in_vf = false;
            shared_flag.store(false, Ordering::Release);
            let _ = send_json_cmd(cmd_tx, 0, json!(["set_property", "hwdec", "auto-safe"]));
        }
    }

    fn handle_vf_change(
        &mut self,
        vf_list: &[Value],
        cmd_tx: &mpsc::UnboundedSender<String>,
        shared_flag: &AtomicBool,
    ) {
        let present_enabled = vf_list.iter().any(|item| {
            item.get("label").and_then(Value::as_str) == Some(DOVI_VF_LABEL)
                && item.get("enabled").and_then(Value::as_bool).unwrap_or(true)
        });
        if present_enabled {
            self.seen_in_vf = true;
        } else if self.active && self.seen_in_vf && self.pending_add_req_id.is_none() {
            self.active = false;
            self.seen_in_vf = false;
            if shared_flag.swap(false, Ordering::AcqRel) {
                // mpv auto-disabled the filter at runtime (e.g. Vulkan/format negotiation error)
                warn!("[embedded-mpv] libplacebo Dolby Vision filter was disabled by mpv; restoring hwdec=auto-safe");
                let _ = send_json_cmd(cmd_tx, 0, json!(["set_property", "hwdec", "auto-safe"]));
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct PlayLaunchOptions {
    pub stream_url: String,
    pub title: String,
    pub session_id: String,
    pub episode_index: usize,
    pub start_sec: f64,
    pub subtitle_paths: Vec<String>,
    /// Optional custom HTTP headers (UA / Referer / Origin / Cookie / extra)
    pub headers: Option<MediaHttpHeaders>,
    /// True for live streams (IPTV / WebLive) where seeking to `start_sec` should be skipped
    pub is_live: bool,
}

#[derive(Debug, Clone)]
pub struct LaunchOutcome {
    pub embedded_active: bool,
    pub backend_used: String,
    pub fallback_notice: Option<String>,
}

struct ActiveProcess {
    ipc_path: String,
    cmd_tx: mpsc::UnboundedSender<String>,
    stopping: Arc<AtomicBool>,
}

pub struct MpvController {
    app: AppHandle,
    state: Arc<RwLock<MpvState>>,
    process: Arc<Mutex<Option<ActiveProcess>>>,
    req_id: AtomicU64,
    pending_subtitles: Arc<SyncMutex<Vec<String>>>,
    shader_paths: Arc<SyncMutex<Vec<String>>>,
    embedded: Arc<SyncMutex<Option<Arc<EmbeddedMpvHost>>>>,
    dovi_filter_active: Arc<AtomicBool>,
}

impl MpvController {
    pub fn new(app: AppHandle) -> Self {
        let init = MpvState {
            volume: 100.0,
            speed: 1.0,
            danmaku_visible: true,
            active_shader_preset: "off".to_string(),
            active_shader_scale: 2.0,
            sub_scale: 1.0,
            sub_pos: 100.0,
            ..MpvState::default()
        };
        Self {
            app,
            state: Arc::new(RwLock::new(init)),
            process: Arc::new(Mutex::new(None)),
            req_id: AtomicU64::new(1),
            pending_subtitles: Arc::new(SyncMutex::new(Vec::new())),
            shader_paths: Arc::new(SyncMutex::new(Vec::new())),
            embedded: Arc::new(SyncMutex::new(None)),
            dovi_filter_active: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn set_embedded_host(&self, host: Arc<EmbeddedMpvHost>) {
        *self.embedded.lock() = Some(host);
    }

    /// Initialize persisted Anime4K shader state at application startup before any media plays.
    pub fn init_shader_config(&self, preset: &str, scale: f64, paths: Vec<String>) {
        {
            let mut st = self.state.write();
            st.active_shader_preset = preset.to_string();
            st.active_shader_scale = scale;
        }
        *self.shader_paths.lock() = paths;
    }

    /// Apply or clear Anime4K GLSL user shaders in running embedded `libmpv` and broadcast state.
    pub async fn apply_shaders(
        &self,
        preset: &str,
        scale: f64,
        paths: Vec<String>,
    ) -> AppResult<()> {
        {
            let mut st = self.state.write();
            st.active_shader_preset = preset.to_string();
            st.active_shader_scale = scale;
        }
        *self.shader_paths.lock() = paths.clone();
        if let Some(ref active) = *self.process.lock().await {
            self.send_shader_pipeline_cmds(&active.cmd_tx, &paths)?;
        }
        self.emit_state();
        Ok(())
    }

    /// Synchronize GPU FBO float precision, downscaling filter, and active `glsl-shaders` together.
    ///
    /// Multi-pass Anime4K/EASU/CNN shaders store signed derivatives and 4-channel features in
    /// intermediate `//!SAVE` FBOs and often supersample above viewport dimensions (e.g. 1080p TV
    /// live upscaled 2x -> downsampled into a windowed viewport), requiring `rgba16f` + `catmull_rom`
    /// area-accurate downscaling when enabled while restoring the low-VRAM `rgb10_a2` + `bilinear`
    /// baseline when turned off.
    fn send_shader_pipeline_cmds(
        &self,
        tx: &mpsc::UnboundedSender<String>,
        paths: &[String],
    ) -> AppResult<()> {
        if paths.is_empty() {
            send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "glsl-shaders", Vec::<String>::new()]),
            )?;
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "fbo-format", "rgb10_a2"]),
            );
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "scale", "bilinear"]),
            );
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "dscale", "bilinear"]),
            );
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "correct-downscaling", false]),
            );
        } else {
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "fbo-format", "rgba16f"]),
            );
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "scale", "spline36"]),
            );
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "dscale", "catmull_rom"]),
            );
            let _ = send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "correct-downscaling", true]),
            );
            send_json_cmd(
                tx,
                self.next_id(),
                json!(["set_property", "glsl-shaders", paths]),
            )?;
        }
        Ok(())
    }

    pub fn set_viewport(&self, rect: EmbeddedViewportRect) {
        if let Some(host) = self.embedded.lock().clone() {
            host.set_viewport(rect);
        }
    }

    pub fn embedded_support(&self) -> (bool, Option<String>) {
        match self.embedded.lock().as_ref() {
            Some(host) => host.support_info(),
            None => (false, Some("内嵌播放器宿主未初始化".into())),
        }
    }

    pub fn snapshot(&self) -> MpvState {
        self.state.read().clone()
    }

    fn emit_state(&self) {
        let snap = self.state.read().clone();
        let _ = self.app.emit("mpv:state", snap);
    }

    pub fn detect_with_embedded(&self) -> MpvDetectInfo {
        let (supported, reason, mode, native_handle, path, version) =
            match self.embedded.lock().as_ref() {
                Some(host) => {
                    let (ok, r) = host.support_info();
                    let (lib_path, lib_ver) = host.library_info();
                    (
                        ok,
                        r,
                        host.backend_mode().to_string(),
                        host.has_native_handle(),
                        lib_path,
                        lib_ver,
                    )
                }
                None => (
                    false,
                    Some("内嵌播放器宿主未初始化".into()),
                    "unavailable".to_string(),
                    false,
                    None,
                    None,
                ),
            };

        let is_wayland = cfg!(target_os = "linux")
            && (std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false)
                || std::env::var("WAYLAND_DISPLAY").is_ok());

        MpvDetectInfo {
            found: supported,
            path,
            version,
            os: std::env::consts::OS.to_string(),
            is_wayland,
            available_backends: if supported {
                vec!["libmpv".to_string()]
            } else {
                Vec::new()
            },
            embedded_supported: supported,
            embedded_reason: reason,
            embedded_mode: mode,
            native_window_handle_available: native_handle,
        }
    }

    /// Always play inside the native embedded `libmpv` host using recommended settings.
    pub async fn launch_or_load(&self, opts: PlayLaunchOptions) -> AppResult<LaunchOutcome> {
        let host = self
            .embedded
            .lock()
            .clone()
            .ok_or_else(|| AppError::msg("内嵌播放器宿主未初始化"))?;
        let (embedded_ok, embedded_reason) = host.support_info();
        if !embedded_ok {
            return Err(AppError::msg(
                embedded_reason.unwrap_or_else(|| "当前环境不支持内嵌播放器".into()),
            ));
        }

        self.launch_or_load_embedded(&host, &opts).await?;
        Ok(LaunchOutcome {
            embedded_active: true,
            backend_used: "libmpv".to_string(),
            fallback_notice: None,
        })
    }

    async fn launch_or_load_embedded(
        &self,
        host: &Arc<EmbeddedMpvHost>,
        opts: &PlayLaunchOptions,
    ) -> AppResult<()> {
        let reuse_tx = {
            let mut proc_guard = self.process.lock().await;
            if let Some(ref active) = *proc_guard {
                if host.is_alive() {
                    Some(active.cmd_tx.clone())
                } else {
                    cleanup_ipc_socket(&active.ipc_path);
                    *proc_guard = None;
                    None
                }
            } else {
                None
            }
        };

        *self.pending_subtitles.lock() = opts.subtitle_paths.clone();

        {
            let mut st = self.state.write();
            st.session_id = Some(opts.session_id.clone());
            st.episode_index = Some(opts.episode_index);
            st.media_title = opts.title.clone();
            st.embedded_active = true;
            st.eof_reached = false;
            st.time_pos = opts.start_sec.max(0.0);
            st.duration = 0.0;
            st.cache_duration = 0.0;
            st.last_error = None;
            st.tracks.clear();
        }
        self.emit_state();

        if let Some(tx) = reuse_tx {
            info!(
                "[embedded-mpv] reusing live instance, loadfile: {}",
                opts.title
            );
            self.state.write().video_params = MpvVideoParams::default();
            if self.send_loadfile(&tx, opts).is_ok() {
                return Ok(());
            }
            warn!("[embedded-mpv] existing IPC channel closed, restarting libmpv");
            self.stop().await?;
            *self.pending_subtitles.lock() = opts.subtitle_paths.clone();
        }

        let ipc_path = make_ipc_path();
        cleanup_ipc_socket(&ipc_path);

        host.start(&ipc_path).await?;

        let stopping = Arc::new(AtomicBool::new(false));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel::<String>();
        {
            let mut proc_guard = self.process.lock().await;
            *proc_guard = Some(ActiveProcess {
                ipc_path: ipc_path.clone(),
                cmd_tx: cmd_tx.clone(),
                stopping: stopping.clone(),
            });
        }
        {
            let mut st = self.state.write();
            st.running = true;
            st.connected = false;
            st.embedded_active = true;
            st.paused = false;
            st.video_params = MpvVideoParams::default();
            st.last_error = None;
        }
        self.emit_state();

        // Connect in-process IPC socket synchronously so loadfile is queued immediately
        let stream = match connect_ipc_with_retry(
            &ipc_path,
            IPC_CONNECT_TIMEOUT,
            &self.process,
            host,
            &stopping,
        )
        .await
        {
            Ok(s) => s,
            Err(e) => {
                let _ = self.stop().await;
                return Err(AppError::msg(format!("连接内嵌 libmpv IPC 失败: {e}")));
            }
        };

        self.state.write().connected = true;
        self.emit_state();

        let app = self.app.clone();
        let state = self.state.clone();
        let process_ref = self.process.clone();
        let pending_subs_ref = self.pending_subtitles.clone();
        let dovi_flag_ref = self.dovi_filter_active.clone();
        dovi_flag_ref.store(false, Ordering::Release);
        let ipc_clone = ipc_path.clone();
        let cmd_tx_loop = cmd_tx.clone();
        let stopping_bg = stopping.clone();

        tokio::spawn(async move {
            let (rd, wr) = tokio::io::split(stream);
            run_ipc_loop(
                app.clone(),
                state.clone(),
                pending_subs_ref,
                dovi_flag_ref,
                rd,
                wr,
                cmd_rx,
                cmd_tx_loop,
            )
            .await;

            let is_same = {
                let mut guard = process_ref.lock().await;
                match guard.as_ref() {
                    Some(active) if active.ipc_path == ipc_clone => {
                        guard.take();
                        true
                    }
                    _ => false,
                }
            };
            cleanup_ipc_socket(&ipc_clone);

            if is_same && !stopping_bg.load(Ordering::Relaxed) {
                let mut st = state.write();
                st.running = false;
                st.connected = false;
                st.embedded_active = false;
                st.paused = false;
                st.tracks.clear();
                st.video_params = MpvVideoParams::default();
                let _ = app.emit("mpv:state", st.clone());
            }
            info!("[embedded-mpv] IPC loop ended");
        });

        // Subscribe to libmpv error log lines before `loadfile` so `end-file` failures can surface
        // the underlying stream/demuxer error instead of only generic `"loading failed"`.
        let _ = send_json_cmd(&cmd_tx, 0, json!(["request_log_messages", "error"]));
        let (saved_volume, saved_muted) = {
            let st = self.state.read();
            (st.volume.clamp(0.0, 100.0), st.muted)
        };
        if (saved_volume - 100.0).abs() > 0.01 {
            let _ = send_json_cmd(
                &cmd_tx,
                self.next_id(),
                json!(["set_property", "volume", saved_volume]),
            );
        }
        if saved_muted {
            let _ = send_json_cmd(&cmd_tx, self.next_id(), json!(["set_property", "mute", true]));
        }
        let saved_shaders = self.shader_paths.lock().clone();
        if !saved_shaders.is_empty() {
            let _ = self.send_shader_pipeline_cmds(&cmd_tx, &saved_shaders);
        }
        self.send_loadfile(&cmd_tx, opts)?;
        Ok(())
    }

    fn send_loadfile(
        &self,
        tx: &mpsc::UnboundedSender<String>,
        opts: &PlayLaunchOptions,
    ) -> AppResult<()> {
        // Tune demuxer buffer dynamically for live vs local offline file vs network VOD
        let is_http = opts.stream_url.starts_with("http://") || opts.stream_url.starts_with("https://");
        let (max_mib, back_mib, readahead) = if opts.is_live {
            (
                RECOMMENDED_LIVE_CACHE_MIB,
                RECOMMENDED_LIVE_BACK_MIB,
                RECOMMENDED_LIVE_READAHEAD_SECS,
            )
        } else if !is_http {
            (
                RECOMMENDED_LOCAL_CACHE_MIB,
                RECOMMENDED_LOCAL_BACK_MIB,
                RECOMMENDED_LOCAL_READAHEAD_SECS,
            )
        } else {
            (
                RECOMMENDED_VOD_CACHE_MIB,
                RECOMMENDED_VOD_BACK_MIB,
                RECOMMENDED_VOD_READAHEAD_SECS,
            )
        };
        let _ = send_json_cmd(
            tx,
            self.next_id(),
            json!([
                "set_property",
                "demuxer-max-bytes",
                (max_mib as u64) * 1024 * 1024
            ]),
        );
        let _ = send_json_cmd(
            tx,
            self.next_id(),
            json!([
                "set_property",
                "demuxer-max-back-bytes",
                (back_mib as u64) * 1024 * 1024
            ]),
        );
        let _ = send_json_cmd(
            tx,
            self.next_id(),
            json!(["set_property", "demuxer-readahead-secs", readahead]),
        );

        // Restore zero-copy hwdec and clear any previous Dolby Vision reshape filter before
        // opening the next item so non-DV streams initialize directly with `hwdec=auto-safe`.
        if self.dovi_filter_active.swap(false, Ordering::AcqRel) {
            let _ = send_json_cmd(tx, 0, json!(["vf", "remove", format!("@{DOVI_VF_LABEL}")]));
            let _ = send_json_cmd(tx, 0, json!(["set_property", "hwdec", "auto-safe"]));
        }

        let load_opts = build_loadfile_options(opts);
        send_json_cmd(
            tx,
            self.next_id(),
            json!([
                "loadfile",
                opts.stream_url,
                "replace",
                -1,
                Value::Object(load_opts)
            ]),
        )?;
        let _ = send_json_cmd(tx, self.next_id(), json!(["set_property", "pause", false]));
        Ok(())
    }

    fn next_id(&self) -> u64 {
        self.req_id.fetch_add(1, Ordering::Relaxed)
    }

    async fn send_command(&self, command: Value) -> AppResult<()> {
        let guard = self.process.lock().await;
        let active = guard
            .as_ref()
            .ok_or_else(|| AppError::msg("播放器当前未在运行"))?;
        send_json_cmd(&active.cmd_tx, self.next_id(), command)
    }

    pub async fn toggle_pause(&self) -> AppResult<()> {
        self.send_command(json!(["cycle", "pause"])).await
    }

    pub async fn set_pause(&self, paused: bool) -> AppResult<()> {
        self.send_command(json!(["set_property", "pause", paused]))
            .await
    }

    pub async fn seek_absolute(&self, sec: f64) -> AppResult<()> {
        self.send_command(json!(["seek", sec.max(0.0), "absolute"]))
            .await
    }

    pub async fn seek_relative(&self, delta_sec: f64) -> AppResult<()> {
        self.send_command(json!(["seek", delta_sec, "relative"]))
            .await
    }

    pub async fn set_volume(&self, volume: f64) -> AppResult<()> {
        if !volume.is_finite() {
            return Ok(());
        }
        let clamped = volume.clamp(0.0, 100.0);
        if clamped > 0.0 && self.state.read().muted {
            self.send_command(json!(["set_property", "mute", false]))
                .await?;
        }
        self.send_command(json!(["set_property", "volume", clamped]))
            .await
    }

    pub async fn toggle_mute(&self) -> AppResult<()> {
        self.send_command(json!(["cycle", "mute"])).await
    }

    pub async fn set_speed(&self, speed: f64) -> AppResult<()> {
        self.send_command(json!(["set_property", "speed", speed.clamp(0.25, 4.0)]))
            .await
    }

    pub async fn set_audio_track(&self, id: i64) -> AppResult<()> {
        self.send_command(json!(["set_property", "aid", id])).await
    }

    pub async fn set_subtitle_track(&self, id: Option<i64>) -> AppResult<()> {
        match id {
            Some(sid) => self.send_command(json!(["set_property", "sid", sid])).await,
            None => self.send_command(json!(["set_property", "sid", "no"])).await,
        }
    }

    pub async fn add_external_subtitle(&self, path: &str, title: Option<&str>) -> AppResult<()> {
        if let Some(t) = title {
            self.send_command(json!(["sub-add", path, "select", t]))
                .await
        } else {
            self.send_command(json!(["sub-add", path, "select"])).await
        }
    }

    pub async fn set_danmaku_visible(&self, visible: bool) -> AppResult<()> {
        self.state.write().danmaku_visible = visible;
        self.emit_state();
        Ok(())
    }

    pub async fn show_osd(&self, text: &str, duration_ms: u64) -> AppResult<()> {
        self.send_command(json!(["show-text", text, duration_ms]))
            .await
    }

    /// Adjust primary subtitle delay (seconds) in running embedded libmpv.
    pub async fn set_sub_delay(&self, delay_sec: f64) -> AppResult<()> {
        let val = delay_sec.clamp(-120.0, 120.0);
        self.state.write().sub_delay = val;
        if self.process.lock().await.is_some() {
            self.send_command(json!(["set_property", "sub-delay", val]))
                .await?;
        }
        self.emit_state();
        Ok(())
    }

    /// Adjust primary subtitle scale multiplier (0.4 ~ 3.0) in running embedded libmpv.
    pub async fn set_sub_scale(&self, scale: f64) -> AppResult<()> {
        let val = scale.clamp(0.4, 3.0);
        self.state.write().sub_scale = val;
        if self.process.lock().await.is_some() {
            self.send_command(json!(["set_property", "sub-scale", val]))
                .await?;
        }
        self.emit_state();
        Ok(())
    }

    /// Adjust primary subtitle vertical position (0 ~ 100) in running embedded libmpv.
    pub async fn set_sub_pos(&self, pos: f64) -> AppResult<()> {
        let val = pos.clamp(0.0, 100.0);
        self.state.write().sub_pos = val;
        if self.process.lock().await.is_some() {
            self.send_command(json!(["set_property", "sub-pos", val]))
                .await?;
        }
        self.emit_state();
        Ok(())
    }

    pub async fn stop(&self) -> AppResult<()> {
        let taken = {
            let mut guard = self.process.lock().await;
            guard.take()
        };
        self.pending_subtitles.lock().clear();
        self.dovi_filter_active.store(false, Ordering::Release);
        let host = self.embedded.lock().clone();
        if let Some(active) = taken {
            active.stopping.store(true, Ordering::Relaxed);
            if let Some(host) = host {
                host.stop().await;
            }
            cleanup_ipc_socket(&active.ipc_path);
        } else if let Some(host) = host {
            host.stop().await;
        }
        {
            let mut st = self.state.write();
            st.running = false;
            st.connected = false;
            st.embedded_active = false;
            st.paused = false;
            st.tracks.clear();
            st.video_params = MpvVideoParams::default();
            st.last_error = None;
        }
        self.emit_state();
        Ok(())
    }

    pub fn stop_blocking(&self) {
        if let Ok(mut guard) = self.process.try_lock() {
            if let Some(active) = guard.take() {
                active.stopping.store(true, Ordering::Relaxed);
                cleanup_ipc_socket(&active.ipc_path);
            }
        }
        if let Some(host) = self.embedded.lock().clone() {
            host.stop_blocking();
        }
    }
}

fn send_json_cmd(
    tx: &mpsc::UnboundedSender<String>,
    request_id: u64,
    command: Value,
) -> AppResult<()> {
    let payload = if request_id > 0 {
        json!({ "command": command, "request_id": request_id })
    } else {
        json!({ "command": command })
    };
    let mut line = serde_json::to_string(&payload)?;
    line.push('\n');
    tx.send(line)
        .map_err(|_| AppError::msg("播放器 IPC 通道已关闭"))
}

#[allow(clippy::too_many_arguments)]
async fn run_ipc_loop<R, W>(
    app: AppHandle,
    state: Arc<RwLock<MpvState>>,
    pending_subtitles: Arc<SyncMutex<Vec<String>>>,
    dovi_filter_active: Arc<AtomicBool>,
    reader: R,
    mut writer: W,
    mut cmd_rx: mpsc::UnboundedReceiver<String>,
    cmd_tx_self: mpsc::UnboundedSender<String>,
) where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let observe_props = [
        (1, "time-pos"),
        (2, "duration"),
        (3, "pause"),
        (4, "volume"),
        (5, "mute"),
        (6, "speed"),
        (7, "track-list"),
        (8, "demuxer-cache-duration"),
        (9, "eof-reached"),
        (10, "video-params"),
        (11, "video-codec"),
        (12, "hwdec-current"),
        (13, "estimated-vf-fps"),
        (15, "current-vo"),
        (16, "vf"),
    ];
    for (id, prop) in observe_props {
        let _ = send_json_cmd(&cmd_tx_self, 0, json!(["observe_property", id, prop]));
    }

    let writer_task = tokio::spawn(async move {
        while let Some(line) = cmd_rx.recv().await {
            if writer.write_all(line.as_bytes()).await.is_err() {
                break;
            }
            let _ = writer.flush().await;
        }
    });

    let mut lines = BufReader::new(reader).lines();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut dovi_state = DoviFilterState::default();
    let mut last_mpv_error: Option<(bool, String)> = None;

    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(event) = v.get("event").and_then(Value::as_str) else {
            if let Some(rid) = v.get("request_id").and_then(Value::as_u64) {
                let err = v.get("error").and_then(Value::as_str);
                dovi_state.handle_reply(rid, err, &cmd_tx_self, &dovi_filter_active);
            }
            continue;
        };

        let mut emit_now = false;
        let mut emit_eof = false;

        match event {
            "start-file" => {
                dovi_state.reset_for_new_file(&cmd_tx_self, &dovi_filter_active);
                last_mpv_error = None;
                let mut st = state.write();
                st.video_params.colormatrix = None;
                st.video_params.dolby_vision_profile = None;
            }
            "log-message" => {
                let prefix = v.get("prefix").and_then(Value::as_str).unwrap_or("mpv");
                let text = v.get("text").and_then(Value::as_str).unwrap_or("").trim();
                if !text.is_empty() && prefix != "ytdl_hook" {
                    let sanitized = sanitize_mpv_log_line(text);
                    warn!("[embedded-mpv:{prefix}] {sanitized}");
                    let specific = is_specific_mpv_error(prefix, &sanitized);
                    let formatted = format!("{prefix}: {sanitized}");
                    match &last_mpv_error {
                        None => last_mpv_error = Some((specific, formatted)),
                        Some((false, _)) if specific => {
                            last_mpv_error = Some((true, formatted));
                        }
                        _ => {}
                    }
                }
            }
            "property-change" => {
                let name = v.get("name").and_then(Value::as_str).unwrap_or("");
                let data = v.get("data").unwrap_or(&Value::Null);
                let mut dovi_check: Option<(Option<String>, Option<i64>)> = None;

                {
                    let mut st = state.write();
                    match name {
                        "time-pos" => {
                            if let Some(t) = data.as_f64() {
                                st.time_pos = t;
                            }
                        }
                        "duration" => {
                            if let Some(d) = data.as_f64() {
                                let became_known = (st.duration <= 0.0) != (d <= 0.0);
                                st.duration = d;
                                if became_known {
                                    emit_now = true;
                                }
                            }
                        }
                        "pause" => {
                            if let Some(p) = data.as_bool() {
                                st.paused = p;
                                emit_now = true;
                            }
                        }
                        "volume" => {
                            if let Some(vol) = data.as_f64() {
                                st.volume = vol;
                                emit_now = true;
                            }
                        }
                        "mute" => {
                            if let Some(m) = data.as_bool() {
                                st.muted = m;
                                emit_now = true;
                            }
                        }
                        "speed" => {
                            if let Some(sp) = data.as_f64() {
                                st.speed = sp;
                                emit_now = true;
                            }
                        }
                        "demuxer-cache-duration" => {
                            if let Some(c) = data.as_f64() {
                                st.cache_duration = c;
                            }
                        }
                        "eof-reached" => {
                            if let Some(eof) = data.as_bool() {
                                let was = st.eof_reached;
                                st.eof_reached = eof;
                                if eof && !was && st.duration > 10.0 {
                                    emit_eof = true;
                                }
                                emit_now = true;
                            }
                        }
                        "track-list" => {
                            if let Some(arr) = data.as_array() {
                                let mut tracks = Vec::with_capacity(arr.len());
                                let mut active_vid_id: Option<i64> = None;
                                let mut active_dv_profile: Option<i64> = None;
                                for t in arr {
                                    let id = t.get("id").and_then(Value::as_i64).unwrap_or(0);
                                    let ttype = t
                                        .get("type")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let title = t
                                        .get("title")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let lang = t
                                        .get("lang")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let codec = t
                                        .get("codec")
                                        .and_then(Value::as_str)
                                        .unwrap_or("")
                                        .to_string();
                                    let selected =
                                        t.get("selected").and_then(Value::as_bool).unwrap_or(false);
                                    let external =
                                        t.get("external").and_then(Value::as_bool).unwrap_or(false);
                                    let ext_fn = t
                                        .get("external-filename")
                                        .and_then(Value::as_str)
                                        .map(ToString::to_string);

                                    if ttype == "video" && selected {
                                        let is_image =
                                            t.get("image").and_then(Value::as_bool).unwrap_or(false)
                                                || t.get("albumart")
                                                    .and_then(Value::as_bool)
                                                    .unwrap_or(false);
                                        if !is_image {
                                            active_vid_id = Some(id);
                                            active_dv_profile = t
                                                .get("dolby-vision-profile")
                                                .and_then(Value::as_i64);
                                        }
                                    }

                                    tracks.push(MpvTrack {
                                        id,
                                        track_type: ttype,
                                        title,
                                        lang,
                                        codec,
                                        selected,
                                        external,
                                        external_filename: ext_fn,
                                    });
                                }
                                st.tracks = tracks;
                                st.video_params.dolby_vision_profile = active_dv_profile;
                                if active_vid_id.is_some() && active_vid_id != dovi_state.selected_vid
                                {
                                    dovi_state.selected_vid = active_vid_id;
                                    dovi_state.attempted = false;
                                }
                                if active_vid_id.is_some() {
                                    dovi_check =
                                        Some((st.video_params.colormatrix.clone(), active_dv_profile));
                                }
                                emit_now = true;
                            }
                        }
                        "video-params" => {
                            if let Some(obj) = data.as_object() {
                                st.video_params.width = obj.get("w").and_then(Value::as_i64);
                                st.video_params.height = obj.get("h").and_then(Value::as_i64);
                                st.video_params.pixelformat = obj
                                    .get("pixelformat")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                st.video_params.hw_pixelformat = obj
                                    .get("hw-pixelformat")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                st.video_params.colormatrix = obj
                                    .get("colormatrix")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                st.video_params.primaries = obj
                                    .get("primaries")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                st.video_params.gamma = obj
                                    .get("gamma")
                                    .and_then(Value::as_str)
                                    .map(ToString::to_string);
                                dovi_check = Some((
                                    st.video_params.colormatrix.clone(),
                                    st.video_params.dolby_vision_profile,
                                ));
                                emit_now = true;
                            }
                        }
                        "video-codec" => {
                            st.video_params.video_codec = data.as_str().map(ToString::to_string);
                            emit_now = true;
                        }
                        "hwdec-current" => {
                            st.video_params.hwdec_current = data.as_str().map(ToString::to_string);
                            emit_now = true;
                        }
                        "estimated-vf-fps" => {
                            st.video_params.fps = data.as_f64();
                        }
                        "video-bitrate" => {
                            st.video_params.video_bitrate = data.as_f64();
                        }
                        "current-vo" => {
                            let vo = data
                                .as_str()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(ToString::to_string);
                            st.video_params.current_vo = vo;
                            emit_now = true;
                        }
                        _ => {}
                    }
                }

                if name == "vf" {
                    if let Some(arr) = data.as_array() {
                        dovi_state.handle_vf_change(arr, &cmd_tx_self, &dovi_filter_active);
                    }
                }
                if let Some((cm, dv_profile)) = dovi_check {
                    dovi_state.sync(
                        cm.as_deref(),
                        dv_profile,
                        &cmd_tx_self,
                        &dovi_filter_active,
                    );
                }
            }
            "shutdown" => {
                debug!("[embedded-mpv] received shutdown event");
                break;
            }
            "file-loaded" => {
                last_mpv_error = None;
                state.write().last_error = None;
                let subs = std::mem::take(&mut *pending_subtitles.lock());
                for sub in subs {
                    let _ = send_json_cmd(&cmd_tx_self, 0, json!(["sub-add", sub, "select"]));
                }
                emit_now = true;
            }
            "end-file" if v.get("reason").and_then(Value::as_str) == Some("error") => {
                let detail = v
                    .get("file_error")
                    .and_then(Value::as_str)
                    .unwrap_or("loading failed");
                let extra = last_mpv_error.take().map(|(_, msg)| msg);
                let full_err = match extra {
                    Some(msg) if !msg.is_empty() => format!("加载视频流失败: {detail}（{msg}）"),
                    _ => format!("加载视频流失败: {detail}"),
                };
                warn!("[embedded-mpv] end-file error: {full_err}");
                state.write().last_error = Some(full_err);
                emit_now = true;
            }
            _ => {}
        }

        if emit_now {
            last_emit = Instant::now();
            let _ = app.emit("mpv:state", state.read().clone());
        } else if last_emit.elapsed() >= STATE_EMIT_INTERVAL {
            last_emit = Instant::now();
            let tick_payload = {
                let st = state.read();
                if st.paused {
                    None
                } else {
                    Some(json!({
                        "timePos": st.time_pos,
                        "duration": st.duration,
                        "cacheDuration": st.cache_duration,
                        "fps": st.video_params.fps,
                        "videoBitrate": st.video_params.video_bitrate,
                    }))
                }
            };
            if let Some(tick) = tick_payload {
                let _ = app.emit("mpv:tick", tick);
            }
        }
        if emit_eof {
            let snap = state.read().clone();
            let _ = app.emit(
                "mpv:eof",
                json!({
                    "sessionId": snap.session_id,
                    "episodeIndex": snap.episode_index,
                }),
            );
        }
    }

    writer_task.abort();
}

// ─── Cross-platform IPC Transport ────────────────────────────────────────────

#[cfg(unix)]
type IpcStream = tokio::net::UnixStream;

#[cfg(windows)]
type IpcStream = tokio::net::windows::named_pipe::NamedPipeClient;

#[cfg(unix)]
fn make_ipc_path() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    std::env::temp_dir()
        .join(format!("prismplay-mpv-{}.sock", &id[..12]))
        .to_string_lossy()
        .to_string()
}

#[cfg(windows)]
fn make_ipc_path() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    format!(r"\\.\pipe\prismplay-mpv-{}", &id[..12])
}

#[cfg(unix)]
fn cleanup_ipc_socket(path: &str) {
    let _ = std::fs::remove_file(path);
}

#[cfg(windows)]
fn cleanup_ipc_socket(_path: &str) {}

async fn connect_ipc_with_retry(
    path: &str,
    timeout: Duration,
    process_ref: &Arc<Mutex<Option<ActiveProcess>>>,
    embedded_host: &Arc<EmbeddedMpvHost>,
    stopping: &Arc<AtomicBool>,
) -> std::io::Result<IpcStream> {
    let deadline = Instant::now() + timeout;
    let mut last_err = std::io::Error::new(std::io::ErrorKind::NotFound, "ipc socket timeout");
    while Instant::now() < deadline {
        if stopping.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "player stop requested",
            ));
        }

        #[cfg(unix)]
        let res = tokio::net::UnixStream::connect(path).await;
        #[cfg(windows)]
        let res = tokio::net::windows::named_pipe::ClientOptions::new().open(path);

        match res {
            Ok(s) => return Ok(s),
            Err(e) => {
                last_err = e;
                let exited = {
                    let guard = process_ref.lock().await;
                    match guard.as_ref() {
                        Some(active) if active.ipc_path == path => !embedded_host.is_alive(),
                        _ => true,
                    }
                };
                if exited {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::BrokenPipe,
                        "embedded libmpv exited before IPC became ready",
                    ));
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }
    Err(last_err)
}

fn extract_mpv_http_headers(
    headers: Option<&MediaHttpHeaders>,
) -> (Option<String>, Option<String>, Vec<String>) {
    let Some(h) = headers else {
        return (None, None, Vec::new());
    };
    let ua = h.user_agent.as_deref().and_then(sanitize_header_value);
    let referer = h.referer.as_deref().and_then(sanitize_header_value);
    let mut fields = Vec::new();
    if let Some(origin) = h.origin.as_deref().and_then(sanitize_header_value) {
        fields.push(format!("Origin: {origin}"));
    }
    if let Some(cookie) = h.cookie.as_deref().and_then(sanitize_header_value) {
        fields.push(format!("Cookie: {cookie}"));
    }
    let mut extra_keys: Vec<&String> = h.extra.keys().collect();
    extra_keys.sort();
    for k in extra_keys {
        let lower = k.trim().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "" | "user-agent" | "referer" | "origin" | "cookie" | "host" | "content-length"
        ) {
            continue;
        }
        if let (Some(ck), Some(cv)) = (
            sanitize_header_value(k),
            h.extra.get(k).and_then(|v| sanitize_header_value(v)),
        ) {
            fields.push(format!("{ck}: {cv}"));
        }
    }
    (ua, referer, fields)
}

fn format_mpv_header_fields_csv(fields: &[String]) -> String {
    fields
        .iter()
        .map(|f| f.replace(',', r"\,"))
        .collect::<Vec<_>>()
        .join(",")
}

/// Build per-file options passed to embedded libmpv's JSON IPC `loadfile` command.
/// Explicitly clears `referrer` and `http-header-fields` when omitted so switching
/// from a header-protected stream never leaks cookies/referers to the next item.
pub fn build_loadfile_options(opts: &PlayLaunchOptions) -> serde_json::Map<String, Value> {
    let mut load_opts = serde_json::Map::new();
    load_opts.insert("force-media-title".into(), json!(opts.title));
    if !opts.is_live && opts.start_sec > 2.0 {
        load_opts.insert("start".into(), json!(format!("{:.1}", opts.start_sec)));
    } else if opts.is_live {
        load_opts.insert("cache-pause".into(), json!("no"));
    }

    let (ua, referer, fields) = extract_mpv_http_headers(opts.headers.as_ref());
    if let Some(ua_val) = ua {
        load_opts.insert("user-agent".into(), json!(ua_val));
    }
    if let Some(ref_val) = referer {
        load_opts.insert("referrer".into(), json!(ref_val));
    } else {
        load_opts.insert("referrer".into(), json!(""));
    }
    if !fields.is_empty() {
        load_opts.insert(
            "http-header-fields".into(),
            json!(format_mpv_header_fields_csv(&fields)),
        );
    } else {
        load_opts.insert("http-header-fields".into(), json!(""));
    }
    load_opts
}

fn is_specific_mpv_error(prefix: &str, text: &str) -> bool {
    !(prefix == "stream" && text.starts_with("Failed to open "))
        && !(prefix == "lavf" && text.starts_with("avformat_open_input() failed"))
}

/// Strip query strings and fragments from any HTTP(S) URLs embedded in a libmpv log line so
/// local proxy auth tokens or signed upstream URLs are not exposed in logs or UI error messages.
fn sanitize_mpv_log_line(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw.trim();
    while let Some(pos) = rest.find("http://").or_else(|| rest.find("https://")) {
        let pos = match (rest.find("http://"), rest.find("https://")) {
            (Some(a), Some(b)) => a.min(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => pos,
        };
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let url_end = after
            .find(|c: char| c.is_whitespace() || matches!(c, '\'' | '"' | ')' | ']' | '>' | ','))
            .unwrap_or(after.len());
        let mut url_part = &after[..url_end];
        let mut suffix_start = url_end;
        if let Some(stripped) = url_part.strip_suffix('.') {
            url_part = stripped;
            suffix_start = url_end - 1;
        }
        let clean_end = url_part.find(['?', '#']).unwrap_or(url_part.len());
        out.push_str(&url_part[..clean_end]);
        rest = &after[suffix_start..];
    }
    out.push_str(rest);
    let compact: String = out.chars().take(200).collect();
    if out.chars().count() > 200 {
        format!("{compact}...")
    } else {
        compact
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_opts() -> PlayLaunchOptions {
        PlayLaunchOptions {
            stream_url: "http://127.0.0.1:12345/stream/s/0".into(),
            title: "Sample".into(),
            session_id: "s".into(),
            episode_index: 0,
            start_sec: 0.0,
            subtitle_paths: vec![],
            headers: None,
            is_live: false,
        }
    }

    #[test]
    fn builds_headers_and_live_loadfile_options_safely() {
        let mut extra = std::collections::HashMap::new();
        extra.insert("X-Token".into(), "abc,123".into());
        extra.insert("X-Bad".into(), "foo\r\nEvil: 1".into());
        let opts = PlayLaunchOptions {
            start_sec: 120.0,
            headers: Some(MediaHttpHeaders {
                user_agent: Some("CustomUA/1.0".into()),
                referer: Some("https://ref.example.com/".into()),
                origin: Some("https://ref.example.com".into()),
                cookie: Some("sid=xyz".into()),
                extra,
            }),
            is_live: false,
            ..sample_opts()
        };

        let load_opts = build_loadfile_options(&opts);
        assert_eq!(
            load_opts.get("user-agent").and_then(Value::as_str),
            Some("CustomUA/1.0")
        );
        assert_eq!(
            load_opts.get("referrer").and_then(Value::as_str),
            Some("https://ref.example.com/")
        );
        assert_eq!(
            load_opts.get("start").and_then(Value::as_str),
            Some("120.0")
        );
        let csv = load_opts
            .get("http-header-fields")
            .and_then(Value::as_str)
            .unwrap();
        assert!(csv.contains(r"X-Token: abc\,123"));
        assert!(csv.contains("Cookie: sid=xyz"));
        assert!(!csv.contains("X-Bad"));

        let live_opts = PlayLaunchOptions {
            is_live: true,
            start_sec: 99.0,
            ..sample_opts()
        };
        let live_load = build_loadfile_options(&live_opts);
        assert_eq!(
            live_load.get("cache-pause").and_then(Value::as_str),
            Some("no")
        );
        assert!(live_load.get("start").is_none());
        assert_eq!(live_load.get("referrer").and_then(Value::as_str), Some(""));
        assert_eq!(
            live_load.get("http-header-fields").and_then(Value::as_str),
            Some("")
        );
    }

    #[test]
    fn detects_dolby_vision_streams_requiring_libplacebo_reshape() {
        assert!(requires_dovi_reshape(Some("dolbyvision"), Some(5)));
        assert!(requires_dovi_reshape(Some("dolbyvision"), None));
        assert!(requires_dovi_reshape(Some("DolbyVision"), Some(8)));
        assert!(requires_dovi_reshape(None, Some(5)));
        assert!(requires_dovi_reshape(Some("bt.2020-ncl"), Some(5)));

        // Backwards-compatible HDR10/HLG/SDR base layers keep zero-copy hwdec
        assert!(!requires_dovi_reshape(Some("bt.2020-ncl"), Some(8)));
        assert!(!requires_dovi_reshape(Some("bt.2020-ncl"), Some(7)));
        assert!(!requires_dovi_reshape(Some("bt.2020-ncl"), None));
        assert!(!requires_dovi_reshape(Some("bt.709"), None));
        assert!(!requires_dovi_reshape(None, None));
    }

    #[test]
    fn dovi_filter_state_handles_fallback_and_new_file_reset() {
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        let flag = AtomicBool::new(false);
        let mut st = DoviFilterState::default();

        // Enables auto-copy + libplacebo filter once for DV5
        st.sync(Some("dolbyvision"), Some(5), &tx, &flag);
        assert!(st.active);
        assert!(st.attempted);
        assert!(flag.load(Ordering::Acquire));
        let req_id = st.pending_add_req_id.expect("pending vf add req_id");
        let c1 = rx.try_recv().unwrap();
        let c2 = rx.try_recv().unwrap();
        let c3 = rx.try_recv().unwrap();
        assert!(c1.contains("auto-copy"));
        assert!(c2.contains("remove"));
        assert!(c3.contains("libplacebo"));

        // Repeated property-change does not spam duplicate commands
        st.sync(Some("dolbyvision"), Some(5), &tx, &flag);
        assert!(rx.try_recv().is_err());

        // Simulated missing-Vulkan failure restores auto-safe without retrying on same file
        st.handle_reply(req_id, Some("error running command"), &tx, &flag);
        assert!(!st.active);
        assert!(st.attempted);
        assert!(!flag.load(Ordering::Acquire));
        assert!(rx.try_recv().unwrap().contains("auto-safe"));
        st.sync(Some("dolbyvision"), Some(5), &tx, &flag);
        assert!(rx.try_recv().is_err());

        // New file resets attempted flag and clears active filter cleanly
        st.reset_for_new_file(&tx, &flag);
        assert!(!st.attempted);
        st.sync(Some("dolbyvision"), Some(5), &tx, &flag);
        let rid2 = st.pending_add_req_id.unwrap();
        while rx.try_recv().is_ok() {}
        st.handle_reply(rid2, Some("success"), &tx, &flag);
        assert!(st.active);

        st.reset_for_new_file(&tx, &flag);
        assert!(!st.active);
        assert!(!flag.load(Ordering::Acquire));
        let r1 = rx.try_recv().unwrap();
        let r2 = rx.try_recv().unwrap();
        assert!(r1.contains("remove"));
        assert!(r2.contains("auto-safe"));

        // Intentional clear by `send_loadfile` (shared flag already false) avoids duplicate IPC
        st.sync(Some("dolbyvision"), Some(5), &tx, &flag);
        let rid3 = st.pending_add_req_id.unwrap();
        while rx.try_recv().is_ok() {}
        st.handle_reply(rid3, Some("success"), &tx, &flag);
        st.handle_vf_change(
            &[json!({ "label": DOVI_VF_LABEL, "enabled": true })],
            &tx,
            &flag,
        );
        flag.store(false, Ordering::Release);
        st.handle_vf_change(&[], &tx, &flag);
        assert!(!st.active);
        assert!(st.attempted); // stays latched until start-file so stale ep1 events are ignored
        assert!(rx.try_recv().is_err());
        st.reset_for_new_file(&tx, &flag);
        assert!(!st.attempted);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn sanitizes_mpv_log_urls_without_leaking_tokens() {
        assert_eq!(
            sanitize_mpv_log_line(
                "Failed to open http://127.0.0.1:54321/proxy/vod/m3u8?url=https%3A%2F%2Fa&token=secret."
            ),
            "Failed to open http://127.0.0.1:54321/proxy/vod/m3u8."
        );
        assert_eq!(
            sanitize_mpv_log_line(
                "Error loading 'https://cdn.example.com/a.ts?auth=xyz#frag' and http://127.0.0.1:80/s?t=1"
            ),
            "Error loading 'https://cdn.example.com/a.ts' and http://127.0.0.1:80/s"
        );
        assert!(!is_specific_mpv_error("stream", "Failed to open http://127.0.0.1/x."));
        assert!(is_specific_mpv_error("curl", "HTTP error 502"));
    }
}
