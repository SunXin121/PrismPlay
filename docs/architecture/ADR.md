# Architecture Decision Records (ADR) & Pending Product Confirmations

## Confirmed Architecture Decisions

### ADR-001: Enforce Single Platform & Storage Boundaries on the Frontend
- **Context**: While all 249 Tauri `invoke` calls already go through `src/lib/api.ts`, 11 UI/store files directly import `@tauri-apps/api/{event,window}` and `@tauri-apps/plugin-{dialog,opener}`, causing 9 out of 10 `listen()` calls to suffer from async unmount listener-leak races under `<React.StrictMode>`, and 3 files directly mutate `localStorage` with unprefixed keys.
- **Decision**: Introduce `src/lib/tauri.ts` (race-safe `subscribeTauriEvent` / `useTauriEvent`, window fullscreen adapter, file/directory dialog helpers, external URL opener) and `src/lib/storageKeys.ts`. Prohibit `@tauri-apps/*` and `localStorage` usage outside `src/lib/{api,tauri,storageKeys,localSettings}.ts` via automated architecture checks.

### ADR-002: Eliminate Split-Brain Between `AppSettings` and 47-Key `localSettings.ts`
- **Context**: `src/lib/localSettings.ts` and `SystemSettingsSection.tsx` ("本地偏好 (47)") mirrored MoonTVPlus Web's 47 `localStorage` keys, but 46 of 47 keys were completely ignored at runtime while shadowing `AppSettings` fields with conflicting defaults (`seekStepSeconds` 10 vs 5, `quickForwardSeconds` 85 vs 30).
- **Decision**: Establish `AppSettings` (persisted in SQLite `app_settings`) as the sole runtime Single Source of Truth. Turn `localSettings.ts` into a bidirectional MoonTVPlus Web compatibility mapper (`extractLocalPrefsFromSettings` / `applyLocalPrefsToSettings`) so MoonTVPlus local-pref JSON import/export and the preferences panel read and mutate `AppSettings` directly, and wire `settings.mpv.{seekStepSeconds, quickForwardSeconds, longPressSpeed, loadingStyle, autoNextEpisode}` into `EmbeddedPlayerOverlay` and player pages.

### ADR-003: Non-Destructive Settings Deserialization, Transactional Writes & Unified Cache Invalidation
- **Context**: `Database::load_settings` used `serde_json::from_str(&raw).unwrap_or_default()`, risking complete settings erasure on partial schema mismatch; `migration::import_backup` ran `factory_reset(true)` outside a transaction; `factory_reset` ignored `DELETE` errors before `COMMIT`; and `import_backup`/`factory_reset` left in-memory service caches (`AdFilterService`, `QuarkService`, `TmdbService`, `DoubanService`, etc.) stale.
- **Decision**:
  1. Deserialize `AppSettings` via `deserialize_settings_value_non_destructive`, performing trial-validated field & array-element merging over `serde_json::to_value(AppSettings::default())` with structured `warn!` logging so valid sibling fields and array items always survive partial corruption.
  2. Wrap multi-statement mutations and backup imports in nestable SQLite savepoints (`ReentrantMutex<Connection>` + `Database::in_savepoint`).
  3. Centralize `AppState::sync_after_settings_mutation()` and call it on `save_settings`, `migration_import_*`, and `system_factory_reset`.
  4. Retire `KV_CUSTOM_CATEGORIES` split-brain by migrating legacy entries once into `AppSettings.custom_categories`.

### ADR-004: Canonical Security, HTTP Client & Header Infrastructure in Rust
- **Context**: 22 separate `reqwest::Client::builder()` sites existed across 17 modules with 14+ drifted User-Agent strings, 3 global `.danger_accept_invalid_certs(true)` bypasses (`pancheck`, `speed_test`, `player_commands`), raw `Policy::limited` redirect chains susceptible to public->loopback redirect SSRF, a 90s total transfer timeout bug in `downloader.rs` breaking large direct downloads, and zero SSRF filtering on QuickJS `__host_fetch` (`script_engine.rs`) and `downloader.rs`.
- **Decision**: Centralize User-Agent constants, HTTP client construction, bounded proxy-client caching, `MediaHttpHeaders -> HeaderMap` sanitization, and `ssrf_redirect_policy` (`public_client` vs `private_client`) in `src-tauri/src/{ssrf,http_client}.rs`. Remove `.danger_accept_invalid_certs(true)`, ban raw `Policy::limited` outside `http_client.rs`, enforce `ssrf::parse_proxy_url` on untrusted remote fetches (including QuickJS `__host_fetch` and `downloader`), and use `read_timeout` instead of wall-clock `timeout` for streaming downloads.

### ADR-005: RAII Cancellation Safety for Singleflight & External Subprocesses
- **Context**: `TvBoxService::resolve_play` inserted a `broadcast::Sender` into `inflight_plays` without a `Drop` guard, permanently deadlocking subsequent episode plays for 16s whenever a request future was cancelled; `downloader.rs` spawned `ffmpeg` without `kill_on_drop(true)` or cancellation `tokio::select!`; and `embedded_mpv/linux.rs` could free `MpvHandle` before a delayed GTK idle callback freed `MpvRenderContext`.
- **Decision**: Guard all singleflight maps with RAII `Drop` guards (`InflightGuard`), prune idle per-file mutex maps (`QuarkService`), enforce `kill_on_drop(true)` + cancellation token integration on child processes, and ensure `MpvHandle` destruction on Linux is strictly sequenced after `MpvRenderContext` detachment.

### ADR-006: Canonical Media Playback Launch & Frontend Player Lifecycle
- **Context**: Backend playback setup (proxy profile registration, stream cache reset, Linux memory trim, `MpvController::launch_or_load`) was duplicated 4 times across `commands.rs`, `netdisk_commands.rs`, and `live_commands.rs`. On the frontend, `PlayPage`, `DuanjuPlayPage`, `LivePage`, and `WebLivePage` duplicated immersive chrome management, keyboard shortcuts (causing `ArrowUp`/`ArrowDown` and `Escape` bugs in `DuanjuPlayPage`), and history saving (causing `DuanjuPlayPage` progress loss and `WebLivePage` missing tracks/history).
- **Decision**: Extract a single backend playback launch service and unify frontend player pages around `useImmersivePlayer`, `playRecordService`, `episodeResolver`, and `danmakuService`.

### ADR-007: Canonical `<Modal>` Primitive, Z-Index Scale & `useBatchSelection` Hook
- **Context**: 11 ad-hoc modal implementations used 14 arbitrary z-indices (`z-50` up to `z-[10010]`), leaving `<Select>` (`z-[9990]`) invisible behind `CorrectDialog` (`z-[10002]`) and `ToastContainer` (`z-[100]`) occluded behind every modal/drawer; capture-phase Escape listeners conflicted in FIFO order with modals; meanwhile 16 `BatchActionBar` consumers copy-pasted 17 instances of 80–140 line multi-select batch state machines.
- **Decision**: Establish a single `<Modal>` component with `createPortal(..., document.body)`, LIFO stacked Escape handling (`useStackedEscape` + `hasActiveEscapeOverlay` shared across `<Modal>`, `<Drawer>`, `<Select>`, `<MultiLevelSelector>`, `<ImageViewer>`, `<VideoCard>`, and `<EmbeddedPlayerOverlay>`), scroll lock, ARIA dialog semantics, and a strict z-index scale (`chrome < drawer < modal < nestedModal < viewer < popover < toast`), and migrate all 17 batch-selection instances across all 16 consumers to `useBatchSelection<T>`.

### ADR-008: Decompose `AppContext` & Enable Route/Settings Lazy Code-Splitting
- **Context**: `appStore.tsx` placed 60 members across 10 domains into one `useMemo`, causing every toast, resize cutout update, or session cache write to re-render all 56 `useApp()` components, while `mpvState` and `proxyStats` state hooks ran inside `AppProvider` at multi-Hz. Additionally, static imports of all 15 pages and 10 settings tabs produced an `886.99 kB` synchronous startup bundle plus a `1,203.22 kB` `opencc-js` full chunk.
- **Decision**: Isolate `ToastProvider`, `PlayerTelemetryProvider` (`mpvState`, `proxyStats`), `PlayerViewportProvider` (`videoCutout`), `DownloadStoreProvider`, and ref-backed LRU session/danmaku caches so high-frequency and localized updates only re-render actual subscribers; wrap 14 routes and 10 settings tabs in `React.lazy` + `<Suspense>` (cutting `index.js` by `-55.6%` to `393.97 kB`); and rewrite `src/lib/opencc.ts` on `opencc-js/core` + slim dictionaries (cutting lazy OpenCC chunks by `-90.5%` to `114.77 kB`).

### ADR-009: Prune Zero-Caller Dead IPC Commands & Unify Quark onto `UnifiedPlaySession`
- **Context**: 27 registered Tauri commands and mirrored `api.*` methods were either dead or redundant parallel Quark-only endpoints (`quark_open_share`, `quark_get_session`, `quark_list_saved_files`, `quark_delete_saved_files`, `quark_run_lru_cleanup`), including unrestricted raw `get/set/delete/list_global_kv` and arbitrary-path `subtitle_convert_file` commands.
- **Decision**: Migrate Quark session handling onto `UnifiedPlaySession` and Quark temp-file management onto unified `netdisk_*_saved_files` / `netdisk_run_lru_cleanup`, and delete all 27 dead or redundant IPC commands and unused exports.

### ADR-010: Wire Anime4K GLSL Super-Resolution Switcher into Player Control Bar (Confirmed `P-001`)
- **Context**: `ShaderManager` (`src-tauri/src/shader.rs`) implemented 6 Anime4K GLSL presets (`Mode A/B/C/A+A/B+B/C+A`) and 4 upscale multipliers (`1.5x/2x/3x/4x`), and `AppSettings.mpv` / `MpvState` carried `shaderPreset` / `shaderScale`, but `MpvController` and `EmbeddedPlayerOverlay` were not wired.
- **Decision**: Manage `ShaderManager` in `AppState`, wire `MpvController::{init_shader_config, apply_shaders}` (`["set_property", "glsl-shaders", paths]`, re-applied automatically on new `libmpv` instance launches and settings imports/resets), expose `mpv_list_shader_presets` & `mpv_set_shader`, and build an interactive Anime4K Super-Resolution popover + telemetry badge in `EmbeddedPlayerOverlay.tsx`.

### ADR-011: Retire Legacy ASS Danmaku Compiler in Favor of Canonical Canvas Engine (Confirmed `P-002`)
- **Context**: Embedded `libmpv` renders danmaku via the display-refresh WebView `<canvas>` overlay (`60/120/144Hz`) to eliminate 24fps video-rate ASS scrolling judder, leaving `compile_danmaku_to_ass`, `apply_danmaku_ass`, `danmaku_ass_path`, `ass_path`, and `danmaku_sid` as dead parallel complexity.
- **Decision**: Delete the ASS vector danmaku compiler, remove `ass_dir` / `danmaku_ass` cache directory creation (and clean up any legacy `danmaku_ass` cache directory on startup), strip `danmaku_ass_path` / `ass_path` / `danmaku_sid` across Rust & TypeScript contracts, and update `README.md` to document the single canonical high-refresh Canvas danmaku engine.

### ADR-012: SQLite Schema v9 — Consolidate Transfer Ledgers & Drop Legacy Empty Tables (Confirmed `P-003`)
- **Context**: Schema v1 `saved_quark_files` and Schema v5 `netdisk_saved_files` tracked identical temporary cloud-drive transfers in two separate tables/models/IPC sets, while `anime_subscriptions` and `anime_downloaded_episodes` were unused empty tables.
- **Decision**: Introduce transactional SQLite Migration `v9` (`CURRENT_SCHEMA_VERSION = 9`), adding `folder_path` to `netdisk_saved_files`, losslessly migrating all existing `saved_quark_files` rows under `provider = 'quark'`, dropping `saved_quark_files`, `anime_subscriptions`, and `anime_downloaded_episodes`, deleting `SavedQuarkFileRecord`, and unifying `QuarkService` and `QuarkSettingsSection.tsx` onto `NetdiskSavedFileRecord` and `netdisk_{list,delete}_saved_files` / `netdisk_run_lru_cleanup`.

---

## Pending Product / Breaking Decisions (`待确认事项`)

1. **P-004: WebView CSP Policy (`tauri.conf.json` `"csp": null`) vs Arbitrary User-Configured Media/Poster Origins**
   - *Observation*: `tauri.conf.json` sets `"csp": null` so WebView `<img>` tags can render posters directly from user-configured CMS/TMDB/Douban/IPTV domains alongside the local sliding-window Rust proxy (`http://127.0.0.1:<port>`, protected by a per-process random token and minimal Tauri capabilities in `capabilities/default.json`).
   - *Current Safe Handling*: All remote script execution (`script_engine`, `tvbox`, `ad_filter`) is strictly isolated inside Rust `rquickjs` sandboxes with 64 MiB memory caps, timeouts, and SSRF guards rather than WebView JS, and raw `global_kv` / arbitrary-file IPC commands have been pruned. If product decides to route 100% of external `<img>` loads exclusively through `LocalProxyServer`, a strict `default-src 'self'; img-src 'self' data: http://127.0.0.1:*` CSP can be enabled in a future release.
