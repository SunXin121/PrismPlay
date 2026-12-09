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
1. **SQLite Schema & User Data Compatibility**: Existing user databases (`prismplay.db`, `PRAGMA user_version` v0 through v8) must open and upgrade without data loss.
2. **Backup & Migration Compatibility**: Both `"prismplay-desktop-backup"` v2 JSON documents and legacy **MoonTVPlus Web** export packs / 47-key local preference snapshots must continue to import/export cleanly.
3. **External Protocol & Packaging**: `prismplay://` deep links, `scripts/prepare-mpv.mjs` dynamic library staging, and `.github/workflows/release.yml` 4-target release matrix (`linux-x64`, `macos-arm64`, `macos-x64`, `windows-x64`) must remain intact.

---

## 2. Layered Dependency Architecture

Strict unidirectional dependency flow (`Upper Layer -> Lower Layer`; zero upward or lateral circular dependencies):

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ F4: Pages & Feature Views (src/pages/*)                                 │
│     Compose domain components & hooks; zero raw @tauri-apps/* or SQL    │
├─────────────────────────────────────────────────────────────────────────┤
│ F3: Domain & UI Components (src/components/{ui,layout,player,media,...})│
│     Canonical <Modal>, <Drawer>, <Select>, <BatchActionBar>, Player UI  │
├─────────────────────────────────────────────────────────────────────────┤
│ F2: State Stores & Domain Hooks/Services (src/store/*, src/hooks/*)     │
│     Scoped React Contexts (Toast, Viewport, Downloads, App) + Services  │
├─────────────────────────────────────────────────────────────────────────┤
│ F1: Contracts, Pure Domain Libs & Tauri Adapters (src/types/*, src/lib/*)│
│     api.ts (sole invoke boundary), tauri.ts (sole event/dialog/window), │
│     storageKeys.ts + localSettings.ts (sole localStorage boundary)      │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ Tauri v2 Typed IPC (Commands & Events)
┌───────────────────────────────────▼─────────────────────────────────────┐
│ B4: Application State & IPC Command Layer (state.rs, commands/*)        │
│     Thin validation/wiring over deep domain services; 1:1 with api.ts   │
├─────────────────────────────────────────────────────────────────────────┤
│ B3: Domain Services (proxy/, mpv, embedded_mpv/, netdisk/, quark,       │
│     cms/, script_engine/, tvbox/, danmaku/, downloader/, iptv/,         │
│     web_live, douban/, tmdb, anime_schedule/, scheduler, migration...)  │
├─────────────────────────────────────────────────────────────────────────┤
│ B2: Domain Models & Persistence (models/*, db/*)                        │
│     AppSettings Single Source of Truth, transactional SQLite WAL repos  │
├─────────────────────────────────────────────────────────────────────────┤
│ B1: Foundation & Security Infrastructure (error, ssrf, http_client,     │
│     media_util, filename, m3u8)                                         │
│     Canonical AppError, SSRF/header guards, HTTP client builders, codecs│
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. State Ownership Map (Single Source of Truth)

| Domain Concept | Authoritative Owner (SSoT) | Persistence | Read / Sync Rules |
|---|---|---|---|
| Global User Configuration | `AppSettings` (`models/settings.rs`) | SQLite `app_settings` (`id = 1`) | Loaded via non-destructive JSON merge over `AppSettings::default()`. Mirrored in TS via `settingsDefaults.ts` (enforced by parity test). MoonTVPlus 47-key local preferences map bidirectionally onto `AppSettings` instead of maintaining a disconnected shadow store. |
| Custom Discover Categories | `AppSettings.custom_categories` | SQLite `app_settings` | Legacy `global_kv["sources:custom_categories"]` merged & retired so deletions in Settings never resurrect. |
| CMS Video Sources | `video_sources` table | SQLite `video_sources` | `sort_order` column + `AppSettings.sources.video_source_order` kept transactionally consistent via source service. |
| JS Source Scripts | `source_scripts` table | SQLite `source_scripts` | Managed via `ScriptEngineService` + `db`. |
| Ad Filter Config | `AppSettings.sources.ad_filter` | SQLite `app_settings` | Cached in `AdFilterService`; refreshed on every `save_settings`, `migration_import`, and `factory_reset`. |
| IPTV & Web Live Sources | `iptv_sources` & `web_live_sources` tables | SQLite relational tables | Config-imported live stubs sync directly into `iptv_sources`. |
| Play History & Episode Progress | `play_records` table | SQLite `play_records` | Written via canonical `playRecordService` (episode start, 12s playback autosave, and player unmount across VOD, NetDisk, Duanju, IPTV, and WebLive). |
| Favorites & Update Badges | `favorites` table | SQLite `favorites` | Mutated via `save_favorite` / `remove_favorite` / `update_checker`. |
| NetDisk Temp Transfer Ledger | `saved_quark_files` & `netdisk_saved_files` | SQLite tables | Managed by LRU cleanup policies per provider. |
| Scheduled Task Runtime State | `TaskScheduler` (`scheduler:task:<id>`) | SQLite `global_kv` | Subscription `auto_update` flag synchronized bidirectionally with `config_subscription` task enabled state. |
| UI Ephemeral Chrome Prefs | `storageKeys.ts` (`prismplay_*`) | `localStorage` | Strictly limited to pure browser chrome flags (`prismplay_sidebar_collapsed`, `prismplay_announcement_ack_version`). |
| High-Frequency Playback Telemetry | `MpvController` / `LocalProxyServer` -> `PlayerViewportContext` | In-memory only | `mpv:state`, `proxy:stats`, and `videoCutout` isolated from main `AppContext` to prevent full-tree React re-renders. |
| Active Play & Danmaku Caches | Ref-backed bounded LRU in session store | In-memory (`UnifiedPlaySession`) | Unified around `UnifiedPlaySession`; cleared on `reloadAllData()` / `factory_reset`. |
| Download Queue State | `DownloadManager` -> `DownloadStoreContext` | SQLite `download_tasks` | Single frontend subscription shared by `DownloadBubble` and `DownloadsPage`. |

---

## 4. Technology Stack Inventory (Canonical Choices)

| Capability | Canonical Technology | Rule |
|---|---|---|
| Desktop Shell & IPC | Tauri 2 (`@tauri-apps/api` v2) | All `invoke` calls go through `src/lib/api.ts`; all events/dialogs/window/opener calls go through `src/lib/tauri.ts`. |
| Frontend UI & Styling | React 18 + TypeScript 5 (`strict` + `noUnusedLocals` + `noUnusedParameters`) + Tailwind CSS 3 + CSS Custom Properties | Use canonical UI primitives (`Modal`, `Drawer`, `ConfirmDialog`, `Select`, `CapsuleSwitch`, `Toast`) and centralized z-index tokens. |
| Chinese Variant Conversion | Lightweight / backend-assisted Chinese S<->T conversion | Avoid synchronous or unnecessary 1.2 MB full-locale `opencc-js` bundle loads. |
| Backend Async & HTTP | Tokio + Axum 0.8 + Reqwest 0.12 (`rustls-tls`) | Construct clients via `http_client.rs`; enforce `ssrf::parse_proxy_url` and `ssrf::sanitize_header_value` on untrusted/remote URLs; never use `.danger_accept_invalid_certs(true)` globally. |
| Persistence | `rusqlite` 0.32 (bundled SQLite, WAL mode) | Multi-write mutations must execute inside explicit SQLite transactions. |
| Media Playback | Embedded `libmpv` C FFI + JSON IPC | Canvas overlay is the active danmaku renderer for embedded playback. |
| Embedded Scripting | `rquickjs` 0.15 | 64 MiB memory cap, execution deadline, `Rc` inside single-threaded JS context, and mandatory SSRF protection on `__host_fetch`. |
| Logging & Diagnostics | `tracing` + `tracing-subscriber` | Zero `println!`/`eprintln!`; background failures logged at `warn!`/`error!`, never silently dropped at `debug!` or `let _ =`. |
