# Architecture Governance Backlog & Progress Log

Worktree: `.worktrees/arch-governance` (`refactor/architecture-governance`)
Baseline: `5ca135c` (`main`, v1.1.0) — Frontend `pnpm build` OK, Rust `93/93` unit tests passing, `39` Clippy warnings.

---

## Governance Batches & Execution Status

### Batch 0: Baseline Verification & Architecture Governance Charter
- [x] Create isolated Git worktree `.worktrees/arch-governance` on `refactor/architecture-governance`
- [x] Run baseline frontend build (`tsc -b && vite build`) and Rust test/lint baseline (`93` tests, `39` Clippy warnings)
- [x] Establish `ARCHITECTURE_MAP.md`, `ADR.md`, and `GOVERNANCE_BACKLOG.md`

### Batch 1: Rust Foundation, Clippy Zero-Warning Hygiene & Shared Infrastructure (`B1`)
- [x] Resolve all 39 Rust Clippy warnings (identical `if` branches in `cms.rs`, `danmaku.rs`, `douban.rs`; non-`Send` `Arc` -> `Rc` in `script_engine.rs`; `c""` literals; `sort_by_key`; type aliases; explicit `JoinHandle` management; parameter structs for >7-arg functions)
- [x] Create `src-tauri/src/http_client.rs` & `src-tauri/src/media_util.rs`:
  - Canonical User-Agent constants (`DEFAULT_BROWSER_UA`, `DEFAULT_LIVE_UA`, provider UAs)
  - Canonical `reqwest::Client` builders (`BoundedProxyClientCache` replacing unbounded `HashMap<String, Client>` in `tmdb`, `douban`, `anime_schedule`)
  - Remove unconditional `.danger_accept_invalid_certs(true)` from `pancheck`, `speed_test`, and `player_commands`
  - Canonical `MediaHttpHeaders -> HeaderMap` sanitizer (`http_client.rs`) eliminating 3 divergent implementations (`proxy`, `speed_test`, `downloader`)
  - Canonical SSRF redirect policy (`ssrf_redirect_policy`) & enforce SSRF protection in QuickJS `script_engine.rs` (`__host_fetch`) and `player_commands.rs`
  - Canonical URL normalization (`ssrf::normalize_base_url`, `https_url`, `resolve_relative_url`), time helpers (`now_unix_secs`, `now_unix_millis`, `beijing_offset`), hashing/crypto/Base58 helpers, and state-machine `quote_unsafe_json_integers` (replacing fragile regex in `netdisk.rs`)
- [x] Unify `filename.rs` & `subtitle.rs` extension registry (13 auto-detected subtitle formats + video formats + 4-digit `[1122]` anime episode support + UC share subtitle matching) and create shared `m3u8.rs` helper eliminating 20,000-regex hot-loop in `iptv.rs` and `downloader.rs`

### Batch 2: Rust Concurrency Safety, Resource Lifecycles & Bug Fixes (`B3`)
- [x] Fix `tvbox.rs` cancellation singleflight deadlock with RAII `InflightPlayGuard` + regression test
- [x] Fix `downloader.rs` 90-second direct-download wall-clock timeout bug (`timeout` -> `read_timeout`), enforce SSRF privilege monotonicity on M3U8 playlists/keys/segments, and add `kill_on_drop(true)` + cancellation token handling on `ffmpeg` remux subprocess
- [x] Fix `embedded_mpv/linux.rs` teardown UAF race when GTK main thread times out before detaching `MpvRenderContext`
- [x] Bound/prune `QuarkService` `save_locks` / `refresh_locks` and `NetDiskManager` `uc_ut_cache`
- [x] Unify netdisk share-link detection regexes across `quark.rs`, `netdisk.rs`, and `pancheck.rs` with `OnceLock` caching
- [x] Unify `danmaku.rs` filtering / Trad->Simp / downsampling pipeline and stop writing unused `danmaku_*.ass` files during embedded Canvas playback
- [x] Make application exit teardown in `lib.rs` idempotent (`AtomicBool` guard so `WindowEvent::Destroyed` + `RunEvent::Exit` run once) and log auto-scheduled task failures at `warn!` instead of `debug!`

### Batch 3: Rust Persistence Integrity, SSoT Convergence, Modularization & IPC Cleanup (`B2` & `B4`)
- [x] Non-destructive `Database::load_settings` (JSON field merge over `AppSettings::default()` with `warn!` logging instead of destructive `.unwrap_or_default()`) + fix `BUILTIN_DANMAKU_API_BASE` default clarity
- [x] Eliminate `custom_categories` vs `KV_CUSTOM_CATEGORIES` resurrection bug (migrate legacy KV once inside `Database::load_settings` into `AppSettings.custom_categories` and purge KV)
- [x] Wrap multi-write DB operations, `factory_reset`, and `migration::import_backup` in explicit SQLite savepoints via `ReentrantMutex`; remove filesystem `.exists()` check from under DB mutex lock in `list_offline_episodes`; make shutdown `checkpoint_and_shrink` acquire lock reliably (`try_lock_for(2s)`)
- [x] Extract `state.rs` (`AppState` + `sync_after_settings_mutation()` + `resolve_theme_bg_rgb()`), wire cache invalidation into `save_settings`, `migration_import_*`, and `system_factory_reset`, and synchronize `subscription.auto_update` <-> scheduler `config_subscription` task across all entrypoints
- [x] Extract canonical `playback.rs` (`launch_media_on_mpv`) service eliminating duplicated proxy-wrap + cache-clear + `mpv.launch_or_load` code across `commands`, `netdisk_commands`, and `live_commands`
- [x] Externalize 415-line inline JS runtime from `script_engine.rs` into `script_engine_bootstrap.js`
- [x] Delete 22 verified zero-caller dead Tauri commands (plus orphaned service methods & models) in lockstep with `src/lib/api.ts`

### Batch 4: Frontend Strict Contracts, Platform Adapters & Settings SSoT (`F1`)
- [x] Enable `"noUnusedLocals": true` and `"noUnusedParameters": true` in `tsconfig.json`
- [x] Modularize `src/types/` by domain (`settings`, `sources`, `netdisk`, `media`, `discover`, `live`, `download`, `system`, `router`), align non-optional Rust fields (`PlayRecord`, `FavoriteItem`, `MpvState`), unify `QuarkPlayUrlItem` & `NetdiskQualityItem`, remove dead types (`TvBoxBridgeProbeItem`, `TvBoxBridgeProbeResult`, `QuarkLinkCheckResult`, `GlobalKvEntry`, `ShaderApplyResponse`, `UpcomingFeatureId`), and eliminate `| string` type-erasing unions
- [x] Create `src/lib/tauri.ts` (race-safe `subscribeTauriEvent` / `useTauriEvent`, window fullscreen, dialogs, external URL opener) and `src/lib/storageKeys.ts`; migrate all 11 direct `@tauri-apps/*` consumers and all direct `localStorage` callers
- [x] Create `src/lib/settingsDefaults.ts` (canonical `DEFAULT_SETTINGS` & `DEFAULT_HOME_MODULES`), transform `src/lib/localSettings.ts` into a bidirectional `AppSettings` <-> MoonTVPlus 47-key mapper, and wire `SystemSettingsSection.tsx` so local preference edits/imports/exports sync directly with `AppSettings`
- [x] Rename misnamed `src/lib/externalPlayers.ts` to `src/lib/episodeUtils.ts` (aligning all 13 subtitle priority formats & Chinese tags with Rust `subtitle.rs`), adopt `getRouteSnapshotKey` and `parseNotificationLink` in `router.ts` across all 6 snapshot pages + `NotificationPanel`, and sync startup WebView background color in Rust `lib.rs` with `built_in_theme`

### Batch 5: Frontend Store Decomposition & Canonical Domain Services (`F2`)
- [x] Decompose `src/store/appStore.tsx` into isolated providers/contexts (`ToastProvider`, `PlayerViewportProvider`, `DownloadStoreProvider`, `PlayerTelemetryProvider`, ref-backed LRU `SessionCache` & `DanmakuCache`, slim `AppInnerProvider`) eliminating the 56-component re-render blast radius on toast, `mpv:state`, `proxy:stats`, and `videoCutout` updates
- [x] Migrate Quark share playback/recovery onto `UnifiedPlaySession` (`quarkOpenShareUnified` / `quarkGetSessionUnified`), deleting legacy `sessionCache`, `quarkSessionToUnified`, `QuarkSessionInfo`, `QuarkShareFile`, and `quark_open_share` / `quark_get_session` IPC commands
- [x] Fix `reloadAllData()` to clear page snapshots, session caches, and danmaku caches on factory reset / backup import
- [x] Extract canonical frontend domain services/hooks:
  - `src/lib/vodMapper.ts` (unifying `CmsVideoItem -> VideoCard + FavoriteItemInput` + local proxy poster fallback + `routeFavoriteItem` across `HomePage` & `LibraryPage`)
  - `src/lib/episodeResolver.ts` (unifying 4-branch episode URL resolution across `PlayPage` & `DownloadEpisodeSelector`, fixing dropped HTTP `headers` on Script/TVBox downloads)
  - `src/lib/playRecordService.ts` & `src/hooks/useImmersivePlayer.ts` (fixing `DuanjuPlayPage` progress loss, session-guarded `mpvStop` unmount race, and `WebLivePage` history/tracks parity)
  - `src/lib/danmakuService.ts` (unifying `PlayPage` & `DanmakuPanel` 3-stage auto-match pipeline including `danmakuGetMemory` and fixing `DanmakuPanel` filter JSON export file write)
  - Fix `detectInputPlayKind` for all 7 netdisk providers (fixing `SearchPage` non-Quark link banner & dead branch)

### Batch 6: UI Primitives, Design System Normalization, Page Refactoring & Bundle Optimization (`F3` & `F4`)
- [x] Create canonical `<Modal>` primitive (`createPortal` + stacked Escape registry `useStackedEscape` + ARIA dialog semantics) + centralized Z-index scale (`src/lib/zIndex.ts`) + portaled `ToastContainer` (fixing `<Select>` behind `CorrectDialog`, `ToastContainer` behind modals, and missing Escape handlers across `QuickPlayModal`, `EpisodeFilterSettings`, `DownloadEpisodeSelector`, `PlayPage`, `SourceScriptsTab`, `AnnouncementModal`, `ConfirmDialog`, `TrailerPickerDialog`)
- [x] Unify `html.prism-embedded-active` & `body.mpv-cutout-active` into one cutout CSS contract (`html.prism-embedded-active`), expose `--theme-*` colors in `tailwind.config.js`, and eliminate theme token drift between `src/index.css` and `src/lib/themes.ts`
- [x] Create `useBatchSelection<T>` hook and migrate all 17 batch-selection instances across all 16 `BatchActionBar` consumers; create `<BackToTopButton>` and migrate `SourceSearchPage`, `AdvancedRecommendationPage`, `DiscoverPage`
- [x] Fix `DuanjuPlayPage` keyboard shortcut collision (`ArrowUp`/`ArrowDown` volume mutation via `verticalArrowMode="episode"` & `Escape` in web-fullscreen), wire `settings.mpv.{seekStepSeconds, quickForwardSeconds, longPressSpeed, loadingStyle, disablePlaybackThumbnail}` into `EmbeddedPlayerOverlay`, fix `EpisodeSelectorPanel` off-by-one episode-title correction bug, and unify `correctionKey` derivation (`buildCorrectionKeys`) between `DetailPage` and `PlayPage`
- [x] Implement `React.lazy` + `<Suspense>` code-splitting for 14 routes (`App.tsx`) and 10 settings tabs (`SettingsPage.tsx`) (reducing initial `index.js` from `886.99 kB` to `393.68 kB`, `-55.6%`), rewrite `src/lib/opencc.ts` on `opencc-js/core` + slim dictionaries (reducing lazy OpenCC chunks from `1,203.22 kB` to `114.77 kB`, `-90.5%`, zero `> 500 kB` chunk warnings), and fix `scripts/prepare-mpv.mjs` manifest/`LD_LIBRARY_PATH` edge cases

### Batch 7: Enforceable Architecture Gates, Contract Tests & CI (`Enforce`)
- [x] Add zero-external-dependency frontend unit & contract test runner (`scripts/run-tests.mjs` + `tsconfig.test.json` + `tests/*.test.ts`, `16/16` passing in ~65ms) covering `router`, `session`, `localSettings` <-> `AppSettings` 47-key roundtrip, 19-struct `DEFAULT_SETTINGS` <-> Rust `models.rs` JSON field parity, `episodeUtils`, `opencc`, `danmakuMatch`, and `playRecordService`
- [x] Expand Rust unit & regression tests (`107/107` passing: `tvbox` singleflight cancellation, QuickJS `__host_fetch` SSRF block, non-destructive `load_settings`, transactional `migration::import_backup` savepoint rollback on malformed `overwrite` payload & unrecognized JSON rejection, `custom_categories` deletion persistence, 13-format subtitle & 4-digit episode parsing)
- [x] Build `scripts/check-architecture.mjs` (`pnpm check:arch`) enforcing:
  - 1:1 IPC parity (`lib.rs` `generate_handler!` <-> `src/lib/api.ts`) and 0 dead `api.*` wrappers
  - No `@tauri-apps/*` imports outside `src/lib/{api,tauri}.ts`
  - No `localStorage` access outside `src/lib/{storageKeys,localSettings}.ts`
  - Zero `any` / `@ts-ignore` / `@ts-expect-error` / `@ts-nocheck` escapes
  - UI cutout (`mpv-cutout-active`), Z-index (`Z_LAYERS`), and OpenCC bundle invariants
  - Unidirectional layering & acyclic dependency graph across `src/{types,lib,store,hooks}` (breaking 4 `src/types/` cycles)
  - Rust TLS certificate verification & `tracing` observability hygiene (0 `danger_accept_invalid_certs(true)`, 0 `println!`/`eprintln!`/`dbg!`)
- [x] Add `.github/workflows/ci.yml` executing `pnpm check:arch`, `pnpm test`, `pnpm build`, `cargo clippy --lib --bins --tests --no-deps -- -D warnings`, and `cargo test --lib` on push/PR

### Batch 8: Independent Adversarial Review Remediation & Final Convergence
- [x] Run independent adversarial architecture & bug-audit subagent across all commits (`94753c3..a4b4e15`)
- [x] Fix `routeFavoriteItem` in `vodMapper.ts` to invoke `openNetdiskAndPlay` directly for netdisk favorites (`HomePage` & `LibraryPage`)
- [x] Unify LIFO `useStackedEscape` across `<Select>`, `<MultiLevelSelector>`, `<ImageViewer>`, and `<VideoCard>`, and suppress player global shortcuts via `hasActiveEscapeOverlay()` when modals/drawers/menus are open
- [x] Honor `settings.mpv.autoNextEpisode` on `DuanjuPlayPage` EOF, guard fullscreen wheel volume changes behind `verticalArrowMode !== 'episode'`, and call `e.preventDefault()` when closing player popovers via `Escape`
- [x] Harden `Database::load_settings` & `migration::import_backup` with trial-validated `deserialize_settings_value_non_destructive` (preserving valid sibling fields & valid array items even under signed/unsigned or element-level JSON corruption) + unit test
- [x] Round fractional `seekStepSeconds` / `quickForwardSeconds` before Rust `u32` serialization, buffer numeric draft inputs in `SystemSettingsSection.tsx`, honor `strategy == "skip"` on backup `localPrefs` & correction imports, and clean up stale fallback `MetadataCorrection` / `EpisodeTitleCorrection` rows on re-keyed saves
- [x] Enforce `ssrf_redirect_policy` (`public_client` / `private_client`) across `downloader.rs`, `iptv.rs`, `speed_test.rs`, `web_live.rs`, and `cms.rs` subscription fetches; wrap `apply_video_sources_order`, `source_commands.rs` batch writes, and `cms::apply_config_file` in `Database::in_savepoint`; narrow internal `QuarkShareFile` / `QuarkSessionInfo` visibility to `pub(crate)`
- [x] Upgrade `scripts/check-architecture.mjs` to enforce full 6-layer (`types < lib < store < hooks < components < pages`) unidirectional DAG & zero cycles across all 116 TS/TSX files, fix `# [cfg(test)] mod` Rust scanning across 100% of `db.rs` and `script_engine.rs`, and ban `Policy::limited` outside `http_client.rs`
- [x] Fix `useBatchSelection.toggleBatchMode` purity + `CmsSourcesTab` / `TvBoxBridgeTab` `selectAll` arguments, harden `scripts/prepare-mpv.mjs` macOS `customDir` / MacPorts `@rpath/` resolution, and harden `.github/workflows/ci.yml` apt retry options

### Batch 9: Complete Z-Index Enforcement, `speed_test` M3U8/SSRF Deduplication & 12-Dimension Governance Ledgers
- [x] Migrate remaining 3 hardcoded overlay z-indices (`EpisodeSelectorPanel`, `GlobalErrorIndicator`, `TopProgressBar`) to `Z_LAYERS` and tighten `scripts/check-architecture.mjs` to prohibit all `z-[100+]` classes outside `src/lib/zIndex.ts`
- [x] Deduplicate `speed_test.rs` M3U8 variant parser & URL detection onto canonical `m3u8.rs`, enforce SSRF privilege monotonicity on recursive M3U8 variants & segments (+ regression test), and hard-bound `SpeedTestService::cache`
- [x] Complete `OnceLock<Regex>` caching across `netdisk.rs`, `anime_schedule.rs`, and `douban.rs`, and eliminate remaining `.unwrap()` in `anime_schedule::current_beijing_week`
- [x] Publish complete Duplicate Implementation Resolution Ledger, 12-Dimension Specification Deviation Matrix, and Optimization Task Pool across `docs/architecture/`

### Batch 10: Product Decisions Closure — Anime4K Switcher UI, ASS Danmaku Retirement & SQLite v9 Consolidation
- [x] Wire `ShaderManager` into `AppState` & `MpvController`, expose `mpv_list_shader_presets` & `mpv_set_shader`, and build the live Anime4K Super-Resolution switcher popover (`off`, `Mode A/B/C/A+A/B+B/C+A`, `1.5x/2x/3x/4x`) + top telemetry badge in `EmbeddedPlayerOverlay.tsx` (`P-001` resolved)
- [x] Retire the ASS danmaku compiler (`compile_danmaku_to_ass`, `apply_danmaku_ass`, `danmaku_ass_path`, `ass_path`, `danmaku_sid`, `danmaku_ass` cache dir) and update `README.md` to reflect the canonical high-refresh Canvas danmaku engine (`P-002` resolved)
- [x] Implement transactional SQLite Migration `v9` (`CURRENT_SCHEMA_VERSION = 9`): add `folder_path` to `netdisk_saved_files`, losslessly migrate `saved_quark_files` under `provider = 'quark'`, drop `saved_quark_files`, `anime_subscriptions`, and `anime_downloaded_episodes`, unify `QuarkService` & `QuarkSettingsSection.tsx` onto `NetdiskSavedFileRecord` & `netdisk_*`, and delete `SavedQuarkFileRecord` + 3 redundant `quark_*` ledger IPC commands (`P-003` resolved)

---

## 12-Dimension Specification Deviation & Governance Matrix (十二维规范偏离与治理清单)

| # | Governance Dimension | Baseline Deviations Found | Converged Canonical Solution | Automated Verification / Gate |
|---|---|---|---|---|
| 1 | **UI 组件与设计系统** | 11 ad-hoc modals, 14 arbitrary z-indices (`z-50..z-[10010]`), FIFO/capture Escape collisions, 17 duplicated batch-selection state machines, dual cutout CSS classes (`mpv-cutout-active` + `prism-embedded-active`), theme token drift | `<Modal>` (`createPortal` + LIFO `useStackedEscape`), `Z_LAYERS` (`src/lib/zIndex.ts`), `useBatchSelection<T>`, `<BackToTopButton>`, single `html.prism-embedded-active` contract, `--theme-*` Tailwind tokens | `pnpm check:arch` (bans `mpv-cutout-active` and any `z-[100+]` outside `zIndex.ts`) + `pnpm build` |
| 2 | **业务逻辑与领域模型** | Quark parallel `QuarkSessionInfo` model vs `UnifiedPlaySession`, duplicated episode URL resolvers, duplicated 3-stage danmaku matching, duplicated player lifecycle/history hooks, off-by-one episode-title correction & divergent `DetailPage`/`PlayPage` correction keys | `UnifiedPlaySession` for all 7 netdisks, `episodeResolver.ts`, `danmakuService.ts`, `playRecordService.ts`, `vodMapper.ts`, `useImmersivePlayer.ts`, shared `buildCorrectionKeys`, backend `playback.rs` | `tests/{session,episode-and-danmaku}.test.ts` + Rust unit tests |
| 3 | **API 接口与数据契约** | 24 zero-caller dead Tauri commands & `api.*` wrappers, monolithic `src/types/index.ts` with optionality drift (`PlayRecord`, `FavoriteItem`, `MpvState`) & `\| string` type-erasing unions, 4 circular type imports | Pruned 24 dead IPC commands, modularized `src/types/*.ts` with 0 cycles, strict 1:1 `lib.rs` <-> `api.ts` parity, 19-struct `DEFAULT_SETTINGS` <-> Rust `models.rs` JSON field parity | `pnpm check:arch` (IPC 1:1 parity + 0 dead wrappers + 0 cycles) + `tests/settings.test.ts` |
| 4 | **状态管理与数据流** | 60-field `AppContext` re-rendering all 56 `useApp()` consumers on every toast, `mpv:state`, `proxy:stats`, or `videoCutout` tick; `reloadAllData()` leaving stale page snapshots & session caches after factory reset | Decomposed into `ToastProvider`, `PlayerTelemetryProvider`, `PlayerViewportProvider`, `DownloadStoreProvider`, ref-backed LRU session/danmaku caches, and slim `AppProvider` with full reset invalidation | `pnpm check:arch` (6-layer DAG) + `pnpm build` |
| 5 | **数据访问与缓存** | Destructive `load_settings` `.unwrap_or_default()`, non-transactional `factory_reset` & `import_backup`, filesystem `.exists()` inside DB mutex lock, unbounded `HashMap<String, Client>` proxy caches & Quark lock maps, stale runtime service caches after settings import, dual `saved_quark_files`/`netdisk_saved_files` & unused empty tables | `ReentrantMutex<Connection>` + nestable `in_savepoint`, trial-validated `deserialize_settings_value_non_destructive`, SQLite v9 consolidated `netdisk_saved_files` ledger, `BoundedProxyClientCache`, pruned lock/probe caches, `AppState::sync_after_settings_mutation()` | Rust `db::tests::*` & `migration::tests::*` (`105/105` passing) |
| 6 | **配置与环境变量** | 47-key `localSettings.ts` split-brain shadowing `AppSettings`, resurrecting `KV_CUSTOM_CATEGORIES`, WebView white flash on dark startup themes, macOS `prepare-mpv.mjs` custom/MacPorts `@rpath` gap | `AppSettings` SSoT + bidirectional 47-key mapper (`localSettings.ts`), one-time `KV_CUSTOM_CATEGORIES` migration/purge, startup WebView background synced to `built_in_theme`, hardened `prepare-mpv.mjs` | `tests/settings.test.ts` (47-key round-trip & 19-struct parity) |
| 7 | **错误处理与重试机制** | `tvbox.rs` singleflight permanent 16s deadlock on request cancellation, `downloader.rs` 90s total transfer timeout killing large downloads & orphan `ffmpeg` processes on cancel, Linux `embedded_mpv` teardown UAF race | RAII `InflightPlayGuard`, `read_timeout(90s)` for streaming transfers, `kill_on_drop(true)` + cancellation `tokio::select!` on `ffmpeg`, sequenced Linux `MpvRenderContext` -> `MpvHandle` teardown | `tvbox::tests::cancelled_resolve_play_releases_inflight_slot_immediately` |
| 8 | **日志与可观测性** | Scheduler auto-task failures silently logged at `debug!`, settings fallback silently erasing user data without warning, unguarded `println!`/`eprintln!` risk | Structured `tracing::{info,warn,error}` diagnostics across settings recovery, scheduler failures, and proxy/playback lifecycles | `pnpm check:arch` (bans `println!`/`eprintln!`/`dbg!` in Rust production code) |
| 9 | **权限与身份认证** | `.danger_accept_invalid_certs(true)` TLS bypass in 3 modules, missing SSRF filtering on QuickJS `__host_fetch` & M3U8 redirects/variants/segments, exposed raw `global_kv` & arbitrary-file `subtitle_convert_file` IPC commands | Mandatory TLS verification, `ssrf::parse_proxy_url` + `ssrf_redirect_policy` + M3U8 privilege monotonicity across all fetchers, per-process proxy auth token, pruned raw KV/file IPC commands, minimal `capabilities/default.json` | `pnpm check:arch` (bans `danger_accept_invalid_certs(true)` & raw `Policy::limited`) + `script_engine`/`speed_test`/`ssrf` tests |
| 10 | **命名、目录结构与模块边界** | Misnamed `externalPlayers.ts`, 11 UI files directly importing `@tauri-apps/*` (`listen()` StrictMode leaks), scattered `localStorage` keys, inline 415-line JS bootstrap in `script_engine.rs`, `AppState` embedded in `lib.rs` | Renamed `episodeUtils.ts`, sole platform/storage boundaries (`src/lib/{api,tauri,storageKeys,localSettings}.ts`), extracted `state.rs`, `playback.rs`, and `script_engine_bootstrap.js` | `pnpm check:arch` (enforces `@tauri-apps/*`, `localStorage`, and 6-layer boundaries) |
| 11 | **工具函数与公共基础设施** | Duplicated HTTP/header builders, crypto/hash/Base58/timestamp helpers, regex big-int JSON patcher, M3U8 parsers (`iptv`, `downloader`, `speed_test`), uncached hot-path `Regex::new` | Canonical `http_client.rs`, `media_util.rs`, `m3u8.rs`, `filename.rs` (`OnceLock<Regex>` across all parsers), slim `opencc.ts` (`-90.5%` bundle size) | `m3u8`, `filename`, `cms`, `netdisk` unit tests + `pnpm check:arch` |
| 12 | **测试、构建与开发工具链** | 39 Rust Clippy warnings, TS `noUnusedLocals`/`noUnusedParameters` disabled, `887 kB` monolithic `index.js` + `1.2 MB` OpenCC chunks, 0 frontend tests, 0 architecture checks, no CI validation workflow | `0` Clippy warnings (`-D warnings`), strict TS unused checks, `394 kB` `index.js` (`-55.6%`) via lazy route/settings splitting, `pnpm test` (`16/16` in ~65ms), `pnpm check:arch`, `.github/workflows/ci.yml` | `.github/workflows/ci.yml` full automated pipeline |

---

## Optimization Task Pool (持续演进与优化任务池)

All autonomous high-value governance tasks and confirmed product decisions (`P-001..P-003`) have been completed and verified:
- [x] **`P-001` Resolved (`ADR-010`)**: Wired `ShaderManager` into `MpvController` + `EmbeddedPlayerOverlay` Anime4K super-resolution switcher UI.
- [x] **`P-002` Resolved (`ADR-011`)**: Retired the ASS vector danmaku compiler in favor of the canonical high-refresh Canvas renderer.
- [x] **`P-003` Resolved (`ADR-012`)**: Shipped SQLite `SCHEMA_VERSION = 9` migration consolidating `saved_quark_files` into `netdisk_saved_files` and dropping unused `anime_subscriptions` / `anime_downloaded_episodes` tables.
- [ ] **[Optional Future Hardening — `P-004`]** Evaluate routing 100% of external poster `<img>` URLs through `LocalProxyServer` so `tauri.conf.json` can enable a strict `img-src 'self' data: http://127.0.0.1:*` CSP header.
