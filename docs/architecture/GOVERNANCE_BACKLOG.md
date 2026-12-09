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
- [ ] Resolve all 39 Rust Clippy warnings (identical `if` branches in `cms.rs`, `danmaku.rs`, `douban.rs`; non-`Send` `Arc` -> `Rc` in `script_engine.rs`; `c""` literals; `sort_by_key`; type aliases; explicit `JoinHandle` management; parameter structs for >7-arg functions)
- [ ] Create `src-tauri/src/http_client.rs` & `src-tauri/src/media_util.rs`:
  - Canonical User-Agent constants (`DEFAULT_BROWSER_UA`, `DEFAULT_LIVE_UA`, provider UAs)
  - Canonical `reqwest::Client` builders (`build_client`, `BoundedProxyClientCache` replacing unbounded `HashMap<String, Client>` in `tmdb`, `douban`, `anime_schedule`)
  - Remove unconditional `.danger_accept_invalid_certs(true)` from `pancheck`, `speed_test`, and `player_commands`
  - Canonical `MediaHttpHeaders -> HeaderMap` sanitizer (`ssrf.rs` / `http_client.rs`) eliminating 3 divergent implementations (`proxy`, `speed_test`, `downloader`)
  - Canonical SSRF-checked fetch helper (`send_with_ssrf_guard`) & enforce SSRF protection in QuickJS `script_engine.rs` (`__host_fetch`), `downloader.rs`, and `player_commands.rs`
  - Canonical URL normalization (`ssrf::normalize_base_url`, `https_url`, `resolve_url`), time helpers (`now_unix_secs`, `now_unix_millis`, `beijing_offset`), hashing/crypto/Base58 helpers, and state-machine `quote_unsafe_json_integers` (replacing fragile regex in `netdisk.rs`)
- [ ] Unify `filename.rs` & `subtitle.rs` extension registry (14 subtitle formats + video formats + 4-digit `[1122]` anime episode support) and create shared `m3u8.rs` helper + cache all hot-loop `Regex` / `scraper::Selector` instances via `LazyLock` (`iptv`, `downloader`, `douban`, `anime_schedule`, `netdisk`, `pancheck`)

### Batch 2: Rust Concurrency Safety, Resource Lifecycles & Bug Fixes (`B3`)
- [ ] Fix `tvbox.rs` cancellation singleflight deadlock with RAII `InflightPlayGuard` + regression test
- [ ] Fix `downloader.rs` 90-second direct-download wall-clock timeout bug (`timeout` -> `read_timeout`) and add `kill_on_drop(true)` + cancellation token handling on `ffmpeg` remux subprocess
- [ ] Fix `embedded_mpv/linux.rs` teardown UAF race when GTK main thread times out before detaching `MpvRenderContext`
- [ ] Bound/prune `QuarkService` `save_locks` / `refresh_locks` and `NetDiskManager` `uc_ut_cache`
- [ ] Unify netdisk share-link detection regexes across `quark.rs`, `netdisk.rs`, and `pancheck.rs` into one canonical registry
- [ ] Unify `danmaku.rs` filtering / Trad->Simp / downsampling pipeline and stop writing unused `danmaku_*.ass` files during embedded Canvas playback
- [ ] Make application exit teardown in `lib.rs` idempotent (`AtomicBool` guard so `WindowEvent::Destroyed` + `RunEvent::Exit` run once) and log auto-scheduled task failures at `warn!` instead of `debug!`

### Batch 3: Rust Persistence Integrity, SSoT Convergence, Modularization & IPC Cleanup (`B2` & `B4`)
- [ ] Non-destructive `Database::load_settings` (JSON field merge over `AppSettings::default()` with `warn!` logging instead of destructive `.unwrap_or_default()`) + fix `BUILTIN_DANMAKU_API_BASE` default clarity
- [ ] Eliminate `custom_categories` vs `KV_CUSTOM_CATEGORIES` resurrection bug (migrate legacy KV once into `AppSettings.custom_categories`)
- [ ] Wrap multi-write DB operations, `factory_reset`, and `migration::import_backup` in explicit SQLite transactions; remove filesystem `.exists()` check from under DB mutex lock in `list_offline_episodes`; make shutdown `checkpoint_and_shrink` acquire lock reliably
- [ ] Extract `state.rs` (`AppState` + `invalidate_runtime_caches()`), wire cache invalidation into `save_settings`, `migration_import_*`, and `system_factory_reset`, and synchronize `subscription.auto_update` <-> scheduler `config_subscription` task across all entrypoints
- [ ] Extract canonical `playback_launch` service eliminating 4x duplicated proxy-wrap + cache-clear + `mpv.launch_or_load` code across `commands`, `netdisk_commands`, and `live_commands`
- [ ] Modularize oversized Rust monoliths (`models/`, `db/`, `commands/`, `proxy/`, `script_engine/` with externalized `bootstrap.js`, `douban/` with extracted `banner.rs`) while keeping public module contracts clean
- [ ] Delete verified zero-caller dead Tauri commands (including raw `*_global_kv` and `subtitle_convert_file`) in lockstep with `src/lib/api.ts`

### Batch 4: Frontend Strict Contracts, Platform Adapters & Settings SSoT (`F1`)
- [ ] Enable `"noUnusedLocals": true` and `"noUnusedParameters": true` in `tsconfig.json`
- [ ] Modularize `src/types/` by domain, align 29 optionality mismatches with Rust `models`, unify `QuarkPlayUrlItem` & `NetdiskQualityItem`, remove dead types, and tighten `| string` type-erasing unions
- [ ] Create `src/lib/tauri.ts` (race-safe `subscribeTauriEvent` / `useTauriEvent`, window fullscreen, dialogs, external URL opener) and `src/lib/storageKeys.ts`; migrate all 11 direct `@tauri-apps/*` consumers and all direct `localStorage` callers
- [ ] Create `src/lib/settingsDefaults.ts` (canonical `DEFAULT_SETTINGS` & `DEFAULT_HOME_MODULES`), transform `src/lib/localSettings.ts` into a bidirectional `AppSettings` <-> MoonTVPlus 47-key mapper, and wire `SystemSettingsSection.tsx` so local preference edits/imports/exports sync directly with `AppSettings`
- [ ] Rename misnamed `src/lib/externalPlayers.ts` to `src/lib/episodeUtils.ts` (aligning subtitle priority rules with Rust `subtitle.rs`), adopt `getRouteSnapshotKey` in `router.ts` across all 6 snapshot pages, and sync startup WebView background color in Rust `lib.rs` with `built_in_theme`

### Batch 5: Frontend Store Decomposition & Canonical Domain Services (`F2`)
- [ ] Decompose `src/store/appStore.tsx` (1,704 LOC) into isolated providers/contexts (`ToastContext`, `PlayerViewportContext`, `DownloadStoreContext`, ref-backed `SessionCache`, slim `AppContext`) eliminating the 56-component re-render blast radius on toast, `mpv:state`, `proxy:stats`, and `videoCutout` updates
- [ ] Migrate Quark share playback/recovery onto `UnifiedPlaySession`, deleting legacy `sessionCache: Record<string, QuarkSessionInfo>` and `quarkSessionToUnified`
- [ ] Fix `reloadAllData()` to clear page snapshots, session caches, and danmaku caches on factory reset / backup import
- [ ] Extract canonical frontend domain services/hooks:
  - `src/lib/vodMapper.ts` (unifying 6x `CmsVideoItem -> VideoCard + FavoriteItem` + local proxy poster fallback + `FavoriteItem` routing across `HomePage` & `LibraryPage`)
  - `src/lib/episodeResolver.ts` (unifying 4-branch episode URL resolution across `PlayPage` & `DownloadEpisodeSelector`, fixing dropped HTTP `headers` on Script/TVBox downloads)
  - `src/lib/playRecordService.ts` & `src/hooks/useImmersivePlayer.ts` (fixing `DuanjuPlayPage` progress loss, unconditional `mpvStop` unmount bug, and `WebLivePage` history/tracks parity)
  - `src/lib/danmakuService.ts` (unifying `PlayPage` & `DanmakuPanel` auto-match pipeline and fixing `DanmakuPanel` filter JSON export file write)
  - Fix `detectInputPlayKind` for all 7 netdisk providers (fixing `SearchPage` non-Quark link banner & dead branch)

### Batch 6: UI Primitives, Design System Normalization, Page Refactoring & Bundle Optimization (`F3` & `F4`)
- [ ] Create canonical `<Modal>` primitive + centralized Z-index scale + portaled `ToastContainer` (fixing `<Select>` behind `CorrectDialog`, `ToastContainer` behind modals, and missing Escape handlers across `QuickPlayModal`, `EpisodeFilterSettings`, `DownloadEpisodeSelector`, `PlayPage`, `SourceScriptsTab`)
- [ ] Unify `html.prism-embedded-active` & `body.mpv-cutout-active` into one cutout CSS contract, eliminate theme token drift between `src/index.css` and `src/lib/themes.ts`, and normalize rating-badge / code-editor / test-button theme tokens
- [ ] Create `useBatchSelection<T>` hook and migrate all 14 copy-pasted batch-selection consumers; create `useInfiniteScrollRestore` + `<BackToTopButton>` and migrate `SourceSearchPage`, `AdvancedRecommendationPage`, `DiscoverPage`
- [ ] Fix `DuanjuPlayPage` keyboard shortcut collision (`ArrowUp`/`ArrowDown` volume mutation & `Escape` in web-fullscreen), wire `settings.mpv.{seekStepSeconds, quickForwardSeconds, longPressSpeed, loadingStyle}` into `EmbeddedPlayerOverlay`, fix `EpisodeSelectorPanel` off-by-one episode-title correction bug, and unify `correctionKey` derivation between `DetailPage` and `PlayPage`
- [ ] Organize `src/components/` into clear domain subdirectories (`ui/`, `layout/`, `player/`, `media/`, `search/`, `download/`, `settings/`) and decompose oversized components/pages (`EmbeddedPlayerOverlay.tsx`, `PlayPage.tsx`, `SearchPage.tsx`)
- [ ] Implement `React.lazy` + `<Suspense>` code-splitting for routes and settings tabs, optimize OpenCC bundle footprint, and fix `scripts/prepare-mpv.mjs` manifest/LD_LIBRARY_PATH edge cases

### Batch 7: Enforceable Architecture Gates, Contract Tests & CI (`Enforce`)
- [ ] Add `vitest` frontend unit & contract test suite (`router`, `session`, `localSettings` <-> `AppSettings` bridge, `settingsDefaults` <-> Rust `models` JSON parity, `episodeResolver`, `danmakuMatch`, `useBatchSelection`)
- [ ] Expand Rust unit & regression tests (`tvbox` singleflight cancellation, QuickJS `__host_fetch` SSRF block, non-destructive `load_settings`, transactional `migration::import_backup`, `custom_categories` deletion persistence, 14-format subtitle & 4-digit episode parsing)
- [ ] Build `scripts/check-architecture.mjs` (`pnpm check:arch`) enforcing:
  - 1:1 IPC parity (`lib.rs` `generate_handler!` <-> `src/lib/api.ts`) and 0 dead `api.*` wrappers
  - No `@tauri-apps/*` imports outside `src/lib/{api,tauri}.ts`
  - No `localStorage` access outside `src/lib/{storageKeys,localSettings}.ts`
  - Zero `any` / `@ts-ignore` / `@ts-expect-error` escapes
  - `cargo clippy --lib --tests --no-deps -- -D warnings` clean gate
- [ ] Add `.github/workflows/ci.yml` executing `pnpm check:arch`, `pnpm test`, `pnpm build`, `cargo clippy -- -D warnings`, and `cargo test --lib` on push/PR
