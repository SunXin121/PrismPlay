# PrismPlay (`moontv-desktop`) Architecture Map & Ownership Specification

## 1. System Overview & Product Constraints

**PrismPlay** is a cross-platform native desktop multimedia player built on **Tauri 2 + Rust + React 18 + TypeScript + Tailwind CSS 3**, combining:
- Native embedded `libmpv` hardware-accelerated video playback (Linux GTK/OpenGL, macOS Cocoa/`CAOpenGLLayer`, Windows D3D11/DirectComposition + `wid` fallback).
- Local Rust Axum multi-threaded sliding-window HTTP Range / HLS / Image proxy with per-process token auth and SSRF protection.
- 7 cloud-drive (NetDisk) providers (Quark, UC, Baidu, Tianyi, 123Pan, CMCC, 115) + PanSou search + 9-platform anonymous share liveness checking (`pancheck`).
- Multi-source VOD ecosystem: MacCMS JSON/XML sources, QuickJS (`rquickjs`) sandboxed JS source scripts, TVBox bridge & depots, HLS ad-segment filtering, and remote `config.json` subscriptions.
- DanDanPlay-compatible danmaku engine with high-refresh WebView `<canvas>` rendering, keyword/regex filtering, episode memory, and density heatmap.
- IPTV (M3U/TXT + XMLTV EPG), Web Live (Huya, Bilibili, Douyin), and Short Dramas (`duanju`).
- Discovery & metadata scraping: TMDB v3/v4, Douban rankings/comments, Bangumi/AniList/LiveChart/YuC anime schedules, and manual metadata/episode-title corrections.
- Concurrent HLS (AES-128) & direct-stream offline downloader, background task scheduler, notifications, full JSON backup/restore (compatible with MoonTVPlus Web export packs), and `prismplay://` deep-link protocol.

### Non-Negotiable Compatibility Contracts
1. **SQLite Schema & User Data Compatibility**: Existing user databases (`prismplay.db`, `PRAGMA user_version` v0 through v9) must open and upgrade without data loss (including v9 consolidation of `saved_quark_files` into `netdisk_saved_files`).
2. **Backup & Migration Compatibility**: Both `"prismplay-desktop-backup"` v2 JSON documents and legacy **MoonTVPlus Web** export packs / 47-key local preference snapshots must continue to import/export cleanly.
3. **External Protocol & Packaging**: `prismplay://` deep links, `scripts/prepare-mpv.mjs` dynamic library staging, and `.github/workflows/release.yml` 4-target release matrix (`linux-x64`, `macos-arm64`, `macos-x64`, `windows-x64`) must remain intact.

---

## 2. Layered Dependency Architecture & Module Dependency Graph

Strict unidirectional dependency flow (`Upper Layer -> Lower Layer`; zero upward or lateral circular dependencies):

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ F6: App Shell & Lazy Route Entry (src/{main,App}.tsx)                   │
├─────────────────────────────────────────────────────────────────────────┤
│ F5: Pages & Feature Views (src/pages/*)                                 │
│     Compose domain components & hooks; zero raw @tauri-apps/* or SQL    │
├─────────────────────────────────────────────────────────────────────────┤
│ F4: Domain & UI Components (src/components/*)                           │
│     Canonical <Modal>, <Drawer>, <Select>, <BatchActionBar>, Player UI  │
├─────────────────────────────────────────────────────────────────────────┤
│ F3: Domain Hooks (src/hooks/{useImmersivePlayer,useBatchSelection})     │
├─────────────────────────────────────────────────────────────────────────┤
│ F2: Scoped State Stores (src/store/{toast,telemetry,viewport,download,  │
│     app}Store.tsx)                                                      │
├─────────────────────────────────────────────────────────────────────────┤
│ F1: Pure Domain Libs & Tauri Adapters (src/lib/*)                       │
│     api.ts (sole invoke boundary), tauri.ts (sole event/dialog/window), │
│     storageKeys.ts + localSettings.ts (sole localStorage boundary)      │
├─────────────────────────────────────────────────────────────────────────┤
│ F0: Domain Contracts (src/types/{settings,sources,netdisk,media,        │
│     discover,live,download,system,router,index}.ts) — zero cycles       │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ Tauri v2 Typed IPC (Commands & Events)
┌───────────────────────────────────▼─────────────────────────────────────┐
│ B4: Application State & IPC Command Layer (lib.rs, state.rs,            │
│     commands.rs, {source,netdisk,live,discover,player,system}_commands) │
│     Thin validation/wiring over deep domain services; 1:1 with api.ts   │
├─────────────────────────────────────────────────────────────────────────┤
│ B3: Domain Services (playback, proxy, mpv, embedded_mpv/*, netdisk,     │
│     quark, pancheck, pansou, cms, ad_filter, script_engine, tvbox,      │
│     danmaku, subtitle, downloader, iptv, web_live, douban, tmdb,        │
│     anime_schedule, search_stream, speed_test, update_checker,          │
│     notifications, scheduler, migration, shader, version)               │
├─────────────────────────────────────────────────────────────────────────┤
│ B2: Domain Models & Persistence (models.rs, db.rs)                      │
│     AppSettings Single Source of Truth, ReentrantMutex SQLite Savepoints│
├─────────────────────────────────────────────────────────────────────────┤
│ B1: Foundation & Security Infrastructure (error.rs, ssrf.rs,            │
│     http_client.rs, media_util.rs, filename.rs, m3u8.rs)                │
│     Canonical AppError, SSRF/redirect/header guards, codecs, M3U8 parser│
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. State Ownership Map (Single Source of Truth)

| Domain Concept | Authoritative Owner (SSoT) | Persistence | Read / Sync Rules |
|---|---|---|---|
| Global User Configuration | `AppSettings` (`models.rs`) | SQLite `app_settings` (`id = 1`) | Loaded via trial-validated non-destructive JSON merge (`deserialize_settings_value_non_destructive`) over `AppSettings::default()`. Mirrored in TS via `settingsDefaults.ts` (enforced by 19-struct parity test). MoonTVPlus 47-key local preferences map bidirectionally onto `AppSettings` instead of maintaining a disconnected shadow store. |
| Custom Discover Categories | `AppSettings.custom_categories` | SQLite `app_settings` | Legacy `global_kv["sources:custom_categories"]` merged & retired so deletions in Settings never resurrect. |
| CMS Video Sources | `video_sources` table | SQLite `video_sources` | `sort_order` column + `AppSettings.sources.video_source_order` kept transactionally consistent via source service. |
| JS Source Scripts | `source_scripts` table | SQLite `source_scripts` | Managed via `ScriptEngineService` + `db`. |
| Ad Filter Config | `AppSettings.sources.ad_filter` | SQLite `app_settings` | Cached in `AdFilterService`; refreshed on every `save_settings`, `migration_import`, and `factory_reset`. |
| IPTV & Web Live Sources | `iptv_sources` & `web_live_sources` tables | SQLite relational tables | Config-imported live stubs sync directly into `iptv_sources`. |
| Play History & Episode Progress | `play_records` table | SQLite `play_records` | Written via canonical `playRecordService` (episode start, 12s playback autosave, and player unmount across VOD, NetDisk, Duanju, IPTV, and WebLive). |
| Favorites & Update Badges | `favorites` table | SQLite `favorites` | Mutated via `save_favorite` / `remove_favorite` / `update_checker`. |
| NetDisk Temp Transfer Ledger | `netdisk_saved_files` table (`NetdiskSavedFileRecord`) | SQLite `netdisk_saved_files` | Single unified ledger across all providers (`quark`, `uc`, etc.); legacy `saved_quark_files` migrated & dropped in Schema v9. |
| Scheduled Task Runtime State | `TaskScheduler` (`scheduler:task:<id>`) | SQLite `global_kv` | Subscription `auto_update` flag synchronized bidirectionally with `config_subscription` task enabled state. |
| UI Ephemeral Chrome Prefs | `storageKeys.ts` (`prismplay_*`) | `localStorage` | Strictly limited to pure browser chrome flags (`prismplay_sidebar_collapsed`, `prismplay_announcement_ack_version`). |
| High-Frequency Playback Telemetry | `MpvController` / `LocalProxyServer` -> `PlayerTelemetryContext` & `PlayerViewportContext` | In-memory only | `mpv:state` + `proxy:stats` (`telemetryStore.tsx`) and `videoCutout` (`viewportStore.tsx`) isolated from main `AppContext` to prevent full-tree React re-renders. |
| Active Play & Danmaku Caches | Ref-backed bounded LRU in session store | In-memory (`UnifiedPlaySession`) | Unified around `UnifiedPlaySession`; cleared on `reloadAllData()` / `factory_reset`. |
| Download Queue State | `DownloadManager` -> `DownloadStoreContext` | SQLite `download_tasks` | Single frontend subscription shared by `DownloadBubble` and `DownloadsPage`. |

---

## 4. Technology Stack Inventory (Canonical Choices)

| Capability | Canonical Technology | Rule |
|---|---|---|
| Desktop Shell & IPC | Tauri 2 (`@tauri-apps/api` v2) | All `invoke` calls go through `src/lib/api.ts`; all events/dialogs/window/opener calls go through `src/lib/tauri.ts`. |
| Frontend UI & Styling | React 18 + TypeScript 5 (`strict` + `noUnusedLocals` + `noUnusedParameters`) + Tailwind CSS 3 + CSS Custom Properties | Use canonical UI primitives (`Modal`, `Drawer`, `ConfirmDialog`, `Select`, `CapsuleSwitch`, `BackToTopButton`, `Toast`), unified `useStackedEscape`, and centralized `Z_LAYERS` (`src/lib/zIndex.ts`). |
| Chinese Variant Conversion | `opencc-js/core` + slim locale dictionaries (`src/lib/opencc.ts`) | Lazy-loaded narrow dictionaries (`~115 kB` total chunks, `-90.5%` vs `1.2 MB` full `opencc-js` entry); full `opencc-js` import banned by `pnpm check:arch`. |
| Backend Async & HTTP | Tokio + Axum 0.8 + Reqwest 0.12 (`rustls-tls`) | Construct clients via `http_client.rs`; enforce `ssrf::parse_proxy_url`, `ssrf_redirect_policy`, and `ssrf::sanitize_header_value` on untrusted/remote URLs (`Policy::limited` and `.danger_accept_invalid_certs(true)` banned by `pnpm check:arch`). |
| Persistence | `rusqlite` 0.32 (bundled SQLite, WAL mode) | `ReentrantMutex<Connection>` with nestable `in_savepoint` SQLite savepoints around multi-write mutations and backup imports. |
| Media Playback & Super-Res | Embedded `libmpv` C FFI + JSON IPC + `ShaderManager` | High-refresh WebView `<canvas>` is the sole danmaku renderer (ASS danmaku compiler retired); Anime4K GLSL presets switch live via `["set_property", "glsl-shaders", paths]`; `playback::launch_media_on_mpv` is the sole backend playback launcher. |
| Embedded Scripting | `rquickjs` 0.15 | 64 MiB memory cap, execution deadline, `Rc` inside single-threaded JS context, externalized `script_engine_bootstrap.js`, and mandatory SSRF protection on `__host_fetch`. |
| Logging & Diagnostics | `tracing` + `tracing-subscriber` | Zero `println!`/`eprintln!`/`dbg!` in production code (enforced by `pnpm check:arch`); background failures logged at `warn!`/`error!`. |

---

## 5. Duplicate Implementation Resolution Ledger (重复实现治理清单)

| Domain / Capability | Historical Parallel / Duplicate Implementations | Canonical Converged Implementation | Deleted / Retired Artifacts |
|---|---|---|---|
| User Settings & Preferences | SQLite `AppSettings` + disconnected 47-key `localSettings.ts` shadow store | `AppSettings` SSoT + bidirectional MoonTVPlus mapper (`src/lib/localSettings.ts`) + `src/lib/settingsDefaults.ts` | Disconnected `localStorage` shadow mutations & conflicting defaults |
| Custom Categories | `AppSettings.custom_categories` + `global_kv["sources:custom_categories"]` | `AppSettings.custom_categories` (one-time auto-migration & KV purge in `db.rs`) | Split-brain `KV_CUSTOM_CATEGORIES` runtime reads |
| NetDisk Play Sessions & Ledger | Quark `QuarkSessionInfo` / `saved_quark_files` + 6-provider `UnifiedPlaySession` / `netdisk_saved_files` | `UnifiedPlaySession` & `netdisk_saved_files` (`NetdiskSavedFileRecord`) across all 7 NetDisk providers | `sessionCache`, `quarkSessionToUnified`, `SavedQuarkFileRecord`, `saved_quark_files` table, 5 redundant `quark_*` IPC commands |
| Backend Media Launch | 4 duplicated proxy-wrap + cache-clear + `mpv.launch_or_load` blocks across `commands`, `netdisk_commands`, `live_commands` | `playback::launch_media_on_mpv` (`src-tauri/src/playback.rs`) | 4 inline playback setup copies |
| HTTP Clients, UAs & Headers | 22 ad-hoc `Client::builder()` sites, 14+ drifted UA strings, 3 `MediaHttpHeaders -> HeaderMap` converters | `src-tauri/src/http_client.rs` (`BoundedProxyClientCache`, `ssrf_redirect_policy`, `build_sanitized_headers`) | Unbounded proxy `HashMap<String, Client>` caches, 3 duplicate header converters, `.danger_accept_invalid_certs(true)` |
| Crypto, Time & Safe JSON | Duplicated MD5/SHA256/AES/Base58/timestamp helpers & regex big-integer patching across 8 Rust modules | `src-tauri/src/media_util.rs` (including state-machine `quote_unsafe_json_integers`) | Ad-hoc crypto/time helpers & fragile integer regex |
| M3U8 Attribute & Master Parsing | 20,000-regex `#EXTINF` loops in `iptv.rs` & `downloader.rs` + duplicate `parse_m3u8_variants` in `speed_test.rs` | `src-tauri/src/m3u8.rs` (`extract_m3u_attr`, `parse_master_m3u8_variants`, `looks_like_m3u8_url`) | `speed_test::M3u8Variant`, `speed_test::parse_m3u8_variants`, hot-loop `#EXTINF` regexes |
| Subtitle & Episode Parsing | Divergent extension lists across `filename.rs`, `subtitle.rs`, `externalPlayers.ts` | Canonical 13-format subtitle & `[1122]` 4-digit episode registry in `filename.rs` + `src/lib/episodeUtils.ts` | Misnamed `src/lib/externalPlayers.ts` & divergent extension arrays |
| Danmaku Rendering & Match | Parallel ASS compiler (`compile_danmaku_to_ass`) + Canvas engine + duplicated 3-stage match in `PlayPage` & `DanmakuPanel` | Canonical display-rate `<DanmakuCanvas>` + `filter_and_sample_comments` (`danmaku.rs`) + `autoMatchAndLoadDanmaku` (`src/lib/danmakuService.ts`) | Entire ASS danmaku compiler (`compile_danmaku_to_ass`, `apply_danmaku_ass`, `ass_path`, `danmaku_sid`) & duplicate match pipelines |
| Episode URL Resolution | Duplicated 4-branch CMS/Script/TVBox/NetDisk URL resolvers in `PlayPage` & `DownloadEpisodeSelector` | `resolvePlaySessionEpisode` (`src/lib/episodeResolver.ts`, preserving custom HTTP headers) | Inline episode resolution branches |
| Player Chrome & History | Duplicated fullscreen/shortcuts/12s history autosave across `PlayPage`, `DuanjuPlayPage`, `LivePage`, `WebLivePage` | `src/hooks/useImmersivePlayer.ts` + `src/lib/playRecordService.ts` | Per-page duplicated player lifecycle & unmount hooks |
| VOD Card & Favorite Routing | Duplicated `CmsVideoItem -> VideoCard` & favorite click routing in `HomePage` & `LibraryPage` | `src/lib/vodMapper.ts` (`routeFavoriteItem`, `cmsItemToFavoriteInput`) | Duplicated card mapping & broken netdisk favorite fallback |
| Tauri Event & Storage Access | 11 files directly calling `@tauri-apps/*` (`listen()` race leaks) & scattered `localStorage` reads | `src/lib/tauri.ts` (`useTauriEvent` / `subscribeTauriEvent`) + `src/lib/storageKeys.ts` | Direct `@tauri-apps/*` and `localStorage` calls outside `src/lib/` |
| Modals, Escape Stack & Z-Index | 11 hand-rolled modals, conflicting capture/bubble `Escape` listeners, 14 magic z-indices (`z-50..z-[10010]`) | `<Modal>` (`createPortal` + LIFO `useStackedEscape`) + `Z_LAYERS` (`src/lib/zIndex.ts`) | All ad-hoc modal wrappers & magic `z-[100+]` classes |
| Multi-Select Batch State | 17 copy-pasted multi-select state machines across 16 `BatchActionBar` consumers | `useBatchSelection<T>` (`src/hooks/useBatchSelection.ts`) | >700 lines of duplicated selection boilerplate |
| Embedded Cutout CSS | Dual `html.prism-embedded-active` & `body.mpv-cutout-active` class toggles | Single `html.prism-embedded-active` contract | All `mpv-cutout-active` rules & toggles |
| Chinese Variant Conversion | Full `1.2 MB` `opencc-js` synchronous dictionary bundle | `opencc-js/core` + narrow dictionaries (`src/lib/opencc.ts`, `~115 kB` lazy chunks) | Full `opencc-js` import |
| Zero-Caller & Redundant IPC Surface | 27 dead or duplicate Tauri commands & `api.*` wrappers | 1:1 active command registry verified by `pnpm check:arch` | 27 dead/redundant Rust `#[tauri::command]` functions & TS `api.*` methods |

---

## 6. Automated Architectural Enforcement

All architectural invariants are continuously enforced by local gates and `.github/workflows/ci.yml`:
1. **`pnpm check:arch` (`scripts/check-architecture.mjs`)**:
   - Strict 1:1 Tauri IPC command parity between `src-tauri/src/lib.rs` and `src/lib/api.ts`, plus zero dead `api.*` wrappers.
   - Strict 6-layer unidirectional dependency DAG (`types < lib < store < hooks < components < pages`) and zero circular imports across all 116 TypeScript files.
   - Zero `@tauri-apps/*` imports outside `src/lib/{api,tauri}.ts` and zero `localStorage` usage outside `src/lib/{storageKeys,localSettings}.ts`.
   - Zero `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, arbitrary `z-[100+]` overlay classes outside `src/lib/zIndex.ts`, legacy `mpv-cutout-active` selectors, or full `opencc-js` imports.
   - Zero `.danger_accept_invalid_certs(true)`, zero `Policy::limited(...)` outside `http_client.rs`, and zero `println!`/`eprintln!`/`dbg!` across all 52 Rust production modules.
2. **`pnpm test` (`scripts/run-tests.mjs` + `tests/*.test.ts`)**:
   - Fast esbuild + `node --test` contract & domain unit suite (`16/16` tests) including 19-struct `DEFAULT_SETTINGS` <-> Rust `models.rs` JSON field parity and 47-key MoonTVPlus preference round-trip tests.
3. **`cargo clippy --lib --bins --tests --no-deps -- -D warnings` & `cargo test --lib`**:
   - Zero-warning Rust compilation and `105/105` unit & regression tests covering SSRF & M3U8 privilege monotonicity, singleflight RAII cancellation, trial-validated settings recovery, SQLite v0->v9 ledger consolidation, and transactional backup savepoint rollback.
