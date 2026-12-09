<div align="center">

<img src="src-tauri/icons/icon.png" width="112" height="112" alt="PrismPlay Logo" />

# PrismPlay

**跨平台原生多源与网盘桌面影音播放器**

*Cross-platform native multi-source & cloud-drive desktop media player built with Tauri 2, Rust, and embedded `libmpv`.*

[![Release](https://img.shields.io/github/v/release/SunXin121/PrismPlay?include_prereleases&style=flat-square&color=10b981)](https://github.com/SunXin121/PrismPlay/releases)
[![Release Build](https://img.shields.io/github/actions/workflow/status/SunXin121/PrismPlay/release.yml?style=flat-square&label=release%20build)](https://github.com/SunXin121/PrismPlay/actions/workflows/release.yml)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-0ea5e9?style=flat-square)](#平台支持)
[![Tauri](https://img.shields.io/badge/Tauri-2.x-24c8db?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-f97316?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![License](https://img.shields.io/github/license/SunXin121/PrismPlay?style=flat-square&color=6366f1)](LICENSE)

[核心特性](#核心特性) · [平台支持](#平台支持) · [安装下载](#安装下载) · [架构概览](#架构概览) · [快速上手](#快速上手) · [本地开发](#本地开发与打包) · [自动发布](#自动发布) · [免责声明](#免责声明)

</div>

---

## 简介

**PrismPlay** 是一款基于 **Tauri 2 + Rust + React** 构建的原生桌面影音客户端，界面设计灵感源自 [MoonTV / MoonTVPlus](https://github.com/mtvpls/MoonTVPlus)。

它内置 **Rust 本地滑动窗口多线程 Range 代理** 与 **`libmpv` 原生硬件解码引擎**，绕开浏览器解码与远程中转带宽限制，将网盘直连、盘搜验活、多源聚合、脚本扩展、TVBox 桥接、弹幕、电视与网络直播、影视刮削以及离线下载整合进统一、轻量的桌面体验中。

---

## 核心特性

### 播放与渲染引擎
- **原生内嵌 `libmpv` 播放器**：随安装包自动打包 `libmpv` 运行时（`resources/mpv/`），开箱即用；支持 MKV / M2TS / MP4 / HLS、HEVC 10-bit、AV1、HDR10、Dolby Vision（`libplacebo` 色调映射滤镜）、多音轨与内封/外挂字幕。
- **低内存 / 低显存默认调优**：自动识别 NVIDIA（`nvdec` + `cuda`）与 Intel / AMD（`auto-safe`）硬件解码，`rgb10_a2` 10-bit FBO、`swapchain-depth=1`，点播缓冲 `36 / 8 MiB`、直播缓冲 `12 / 2 MiB`，并在 Linux glibc 下主动回收空闲堆内存。
- **GLSL 实时画质超分**：内置 6 套动漫与高清画质增强着色器预设（`Mode A` / `Mode B` / `Mode C` / `Mode A+A` / `Mode B+B` / `Mode C+A`），按需热切换。
- **智能字幕挂载**：支持 `.ass` / `.ssa` / `.srt` / `.vtt` / `.sup` 格式，自动按双语 / 简中 / 繁中优先级排序并匹配外挂字幕。

### Rust 本地多线程 Range 代理
- **高速滑动窗口流水线**：`512 KiB` 快速首片起播 + 可配置分片大小与并发预取，队头分片到达即吐流，内置背压控制避免暂停时内存膨胀。
- **分层缓存与即时回收**：`4 MiB` 头尾元数据固定缓存（加速 MKV `Cues` / MP4 `moov` 解析与拖拽 Seek）+ `4 MiB` 热块 LRU，停播即自动清空。
- **Seek 瞬间中止与无感续签**：客户端断开即通过 `CancellationToken` 取消在途上游分片；遇到 `403` 直链过期时以 per-file singleflight 自动续签并重试。
- **实时遥测与安全隔离**：推送实时下载速率、活跃连接数、缓存命中率与续签次数；独立海报图片连接池（`24 MiB` 内存 LRU + `160 MiB` 7 天磁盘缓存）；全路由启用每进程随机 Token 鉴权与 SSRF 防护。

### 多网盘直连与 PanSou 盘搜
- **7 大网盘原生解析**：支持 **夸克网盘、UC 网盘、百度网盘、天翼云盘、123 云盘、移动云盘、115 网盘** 分享链接识别、目录浏览与直链播放。
- **夸克网盘深度增强**：
  - 完整分页递归列目录，支持直接粘贴整段分享文案自动提取链接、标题与提取码
  - Base58 无状态可恢复会话 ID，重启后仍可自动恢复
  - 播放时按需单集懒转存，按文件名与大小判重复用
  - 自动发现并挂载分享内的外挂字幕
  - 自动拦截响应 `Set-Cookie` 续期 `__puus` / `__pus` 并持久化
  - SQLite 临时转存台账 + LRU 自动清理（支持一键清理或按数量 / 容量上限自动回收）
- **PanSou 盘搜 & 批量验活**：兼容 `fish2018/pansou` API（支持 JWT 登录与 Token 缓存），支持高码率 / Remux / 杜比视界 / HDR 标签筛选，内置 **9 平台**免 Cookie 批量链接验活（夸克、UC、百度、阿里云盘、天翼、移动、115、123、迅雷）。

### 多源聚合、脚本引擎与 TVBox 桥接
- **CMS 资源站聚合**：支持流式并发搜索、多源测速择优、远程 `config.json` 配置订阅增量同步（保留本地自定义源）以及 HLS 广告分片过滤。
- **QuickJS 沙箱脚本引擎**：基于 `rquickjs` 内置 JS 源站脚本运行环境（`64 MiB` 内存上限与超时保护），支持应用内调试、日志查看及批量导入 / 导出。
- **TVBox 桥接 & 热门短剧**：支持接入 TVBox 桥接配置与仓库，并自动发现资源站内的短剧分类提供专属浏览与播放界面。

### 高刷新率弹幕系统
- 兼容 **DanDanPlay v2** 协议（内置源 + 自建 `danmu_api`），支持自动匹配、剧目记忆、手动纠偏、本地 SQLite 缓存、关键词与正则屏蔽以及进度条弹幕热力图。
- 基于显示器原生刷新率（60 / 120 / 144 Hz）的 **Canvas 弹幕叠加层** 零拖影渲染，支持播放中实时调节字号、速度、区域、不透明度与时间偏移，并与内封 / 外挂对白字幕无冲突共存。

### 直播、影视发现与离线下载
- **电视直播（IPTV）**：支持 M3U / TXT 订阅解析、同名频道多线路聚合与测速、XMLTV（含 `.gz` 压缩）EPG 节目单。
- **网络直播**：内置 **虎牙、哔哩哔哩、抖音** 直播间解析。
- **影视发现与元数据刮削**：支持 TMDB v3/v4（多 API Key 轮询、自定义反代、HTTP/SOCKS5 代理）、豆瓣榜单与短评、Bangumi 每日番剧放送表及多维度高级推荐。
- **离线下载**：支持直链与 HLS（含 AES-128 解密与广告分片过滤）并发下载队列、断点管理与离线剧集自动关联播放。
- **后台定时调度器**：定时执行缓存与临时转存清理、配置订阅拉取、IPTV 源刷新以及收藏追更检测（支持系统通知提醒）。

### 现代桌面体验
- **双色模式与 7 套主题**：浅色 / 深色自适应切换，内置默认主题、深蓝夜空、紫色梦境、翠绿森林、橙色日落、粉色糖果、青色海洋 7 套全变量主题。
- **高度可定制**：可折叠毛玻璃侧边栏、首页模块自定义、OpenCC 简繁转换、观看历史与分集进度记忆、收藏夹批量管理。
- **数据迁移与自定义协议**：支持完整配置 / 数据 JSON 备份恢复（兼容导入 MoonTVPlus Web 导出包），并支持 `prismplay://` URL Scheme 唤起。

---

## 平台支持

| 平台 | 架构 | 安装包格式 | 状态 | 说明 |
| :--- | :--- | :--- | :---: | :--- |
| **Linux** | `x86_64` | `.AppImage` / `.deb` / `.rpm` | ✅ 完整支持 | 支持 X11 / Wayland，原生 GTK + OpenGL `libmpv` 内嵌渲染，随包内置 `libmpv.so.2` |
| **macOS** | `arm64` (Apple Silicon) / `x64` (Intel) | `.dmg` | ✅ 原生支持 | 原生 `NSView` + `CAOpenGLLayer`（CGL / VideoToolbox 零拷贝）`libmpv` 内嵌渲染 + `WKWebView` 透明打孔，随包内置 `libmpv.2.dylib` |
| **Windows** | `x86_64` | `-setup.exe` (NSIS) / `.msi` | ✅ 原生支持 | 原生 D3D11 Render API + DirectComposition（`d3d11va` 零拷贝）`libmpv` 内嵌渲染 + WebView2 透明打孔（旧版 `libmpv-2.dll` 自动回退子窗口 `wid`），随包内置 `libmpv-2.dll` |

> **说明**：三端原生 `libmpv` 内嵌渲染宿主实现位于 [`src-tauri/src/embedded_mpv/`](src-tauri/src/embedded_mpv/)（`linux.rs` / `macos.rs` / `windows.rs` / `common.rs`）。

---

## 安装下载

前往 [**Releases 页面**](https://github.com/SunXin121/PrismPlay/releases) 下载对应平台的最新安装包：

- **Linux**：
  - **AppImage**：赋予执行权限后直接运行 `chmod +x PrismPlay_*.AppImage && ./PrismPlay_*.AppImage`
  - **Debian / Ubuntu**：`sudo apt install ./PrismPlay_*.deb`
  - **Fedora / openSUSE**：`sudo dnf install ./PrismPlay_*.rpm`
- **macOS**：打开对应架构的 `.dmg` 并拖入「应用程序」。由于当前未配置 Apple Developer 公证签名，首次打开如提示「已损坏」或「无法验证开发者」，可在终端执行：
  ```bash
  xattr -cr /Applications/PrismPlay.app
  ```
- **Windows**：运行 `PrismPlay_*_x64-setup.exe`（NSIS）或 `PrismPlay_*_x64_en-US.msi` 完成安装。

每次正式发布均附带 `SHA256SUMS.txt`，可用于校验安装包完整性：

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
```

---

## 架构概览

```text
┌──────────────────────────────────────────────────────────────────────┐
│                   React 18 + TypeScript + Tailwind UI                │
│   Pages · EmbeddedPlayerOverlay · Canvas Danmaku · Theme Engine      │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Tauri IPC Commands & Events
┌───────────────────────────────▼──────────────────────────────────────┐
│                     Tauri 2 + Rust Core Backend                      │
│  ┌────────────────────┐  ┌───────────────────┐  ┌─────────────────┐  │
│  │ Embedded libmpv    │  │ Local HTTP Proxy  │  │ SQLite (WAL)    │  │
│  │ OpenGL + JSON IPC  │◄─┤ Range / LRU / IMG │  │ Settings / DB   │  │
│  └────────────────────┘  └─────────┬─────────┘  └─────────────────┘  │
│  ┌─────────────────────────────────▼──────────────────────────────┐  │
│  │  NetDisk (7 providers) · PanSou & Pancheck · CMS & Ad Filter   │  │
│  │  QuickJS Script Engine · TVBox Bridge · IPTV / EPG · Web Live  │  │
│  │  Danmaku Engine · Anime4K GLSL · TMDB / Douban / Bangumi        │  │
│  └────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

<details>
<summary>查看核心目录结构</summary>

```text
.
├── .github/workflows/
│   └── release.yml            # Tag 触发的三端自动构建与 Release 发布工作流
├── scripts/
│   └── prepare-mpv.mjs        # 跨平台 libmpv 动态库收集、RPATH 重写与签名脚本
├── src/
│   ├── components/            # 播放器浮层、弹幕层、设置分区与通用 UI 组件
│   ├── lib/                   # Tauri API 封装、路由、主题系统、OpenCC 等工具
│   ├── pages/                 # 首页、发现、搜索、网盘、源站、直播、短剧、下载、播放、设置
│   ├── store/                 # 全局应用状态管理
│   └── types/                 # TypeScript 类型定义
└── src-tauri/
    ├── icons/                 # 多分辨率应用图标
    ├── resources/mpv/         # 打包阶段暂存的内嵌 libmpv 动态库目录
    ├── src/                   # Rust 后端服务、命令处理器与单元测试
    ├── Cargo.toml             # Rust 依赖配置
    └── tauri.conf.json        # Tauri 应用与打包配置
```

</details>

---

## 快速上手

1. 启动 **PrismPlay** 后，进入左侧 **「系统设置」** 按需配置：
   - **网盘账号**：在「夸克网盘」或「多网盘设置」中填入对应网盘的 Cookie / 凭证并点击校验。
   - **PanSou 盘搜**：填写 `fish2018/pansou` 服务地址（如启用鉴权可填写账号密码）。
   - **资源站与订阅**：添加苹果 CMS 接口、导入 JS 源站脚本、配置 TVBox 桥接或远程 `config.json` 订阅。
   - **TMDB 刮削**：填写 TMDB v3 API Key（支持逗号分隔多 Key 轮询）或 v4 Bearer Token；可按需配置反代或 HTTP/SOCKS5 代理。
   - **弹幕**：默认开箱即用，也可切换自建 `danmu_api` 地址。
2. 点击顶部快捷 **「链接播放」** 或在搜索框直接粘贴网盘分享链接 / 整段分享文案即可识别并起播。

### 常用播放器快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停 |
| `←` / `→` | 快退 / 快进 |
| `↑` / `↓` | 增大 / 减小音量 |
| `M` | 静音 / 取消静音 |
| `F` | 切换全屏 |

### 自定义 URL 协议

支持在「系统设置 → 系统管理」中注册 `prismplay://` 协议处理器，方便从浏览器或外部工具一键唤起：

```text
prismplay://play?url=<URL_ENCODED_LINK>&title=<OPTIONAL_TITLE>
prismplay://search?q=<KEYWORD>
prismplay://open?route=/live
```

---

## 技术栈

| 层面 | 技术选型 |
| :--- | :--- |
| 桌面框架 | [Tauri 2](https://v2.tauri.app/) |
| 前端 | React 18 · TypeScript 5 · Vite 6 · Tailwind CSS 3 · Lucide Icons · OpenCC-JS |
| 后端核心 | Rust 2021 · Tokio · Axum · Reqwest (`rustls`) · SQLite (`rusqlite` bundled) |
| 媒体播放 | `libmpv` (OpenGL Render API + JSON IPC) · 自定义 GLSL 着色器 |
| 脚本与解析 | `rquickjs` (QuickJS) · `scraper` · `quick-xml` · AES / RSA / Base58 |

---

## 本地开发与打包

### 环境要求

- **Node.js** ≥ 20（推荐 LTS）
- **pnpm** ≥ 10
- **Rust** ≥ 1.92（通过 [rustup](https://rustup.rs/) 安装 stable 工具链）

### 系统依赖

<details>
<summary><strong>Arch Linux</strong></summary>

```bash
sudo pacman -S mpv webkit2gtk-4.1 gtk3 librsvg libayatana-appindicator openssl patchelf rust pnpm
```

</details>

<details>
<summary><strong>Ubuntu / Debian (24.04+)</strong></summary>

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential curl wget file patchelf \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  librsvg2-dev libssl-dev libxdo-dev libmpv2
```

</details>

<details>
<summary><strong>macOS</strong></summary>

```bash
xcode-select --install
brew install mpv pnpm
```

</details>

<details>
<summary><strong>Windows</strong></summary>

安装 [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)、WebView2 Runtime（Windows 11 已预装）与 Rustup，然后安装 `pnpm`：

```powershell
winget install pnpm.pnpm
```

如需在 Windows 安装包中内嵌 `libmpv-2.dll`，可从 [shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake/releases) 下载 `mpv-dev-x86_64-*.7z` 解压后通过 `MPV_LIB_DIR` 指定目录。

</details>

### 常用命令

```bash
# 1. 克隆仓库并安装前端依赖
git clone https://github.com/SunXin121/PrismPlay.git
cd PrismPlay
pnpm install

# 2. 启动桌面端开发模式
pnpm tauri dev

# 3. 打包当前平台安装包（自动调用 prepare:mpv 内嵌 libmpv）
pnpm tauri build

# 4. 仅手动准备内嵌 libmpv 动态库
pnpm run prepare:mpv

# 5. 仅构建前端静态产物
pnpm build

# 6. 运行 Rust 单元测试
cd src-tauri && cargo test --lib
```

#### `prepare-mpv.mjs` 可选环境变量

| 变量 | 说明 |
| :--- | :--- |
| `SKIP_BUNDLE_MPV=1` | 跳过收集 `libmpv` 动态库（回退使用系统库） |
| `MPV_LIB_DIR=/path/to/dir` | 指定自定义 `libmpv` 及其依赖目录 |
| `MPV_BUNDLE_MODE=slim\|portable` | 仅 Linux（默认 `slim`）：`slim` 跳过宿主 WebKitGTK 已链接的共享库以减小包体；`portable` 仅跳过核心 glibc / GPU / 显示 / 音频宿主库 |

---

## 自动发布

仓库已配置 GitHub Actions 跨平台发布工作流（[`.github/workflows/release.yml`](.github/workflows/release.yml)）。

推送任意 `v*` 格式的版本标签后，流水线将自动完成以下操作：

1. 将本次构建的版本号同步为 Tag 版本（例如 `v0.2.0` → `0.2.0`，含 `-` 后缀如 `v0.2.0-beta.1` 自动标记为 Pre-release）。
2. 并行构建 **4 个目标产物**：
   - `ubuntu-24.04`（Linux x64）：`.AppImage` / `.deb` / `.rpm`
   - `macos-15`（macOS Apple Silicon `aarch64`）：`.dmg`
   - `macos-15-intel`（macOS Intel `x86_64`）：`.dmg`
   - `windows-latest`（Windows x64）：`-setup.exe` / `.msi`
3. 全部平台构建通过后，自动生成 `SHA256SUMS.txt` 并发布 GitHub Release（若任一平台失败则保留为草稿，避免对外暴露不完整版本）。

```bash
# 发布新版本示例
git tag v0.1.0
git push origin v0.1.0
```

> 也可在 GitHub 仓库的 **Actions → Release → Run workflow** 中手动触发试构建，产物将作为 Workflow Artifact 上传而不会创建 Release。

---

## 致谢

- [MoonTV / MoonTVPlus](https://github.com/mtvpls/MoonTVPlus) — 优秀的界面设计与生态兼容参考
- [Tauri](https://v2.tauri.app/) — 轻量、安全的跨平台桌面应用框架
- [mpv](https://mpv.io/) — 强大的开源跨平台媒体播放内核
- [PanSou](https://github.com/fish2018/pansou) — 开源网盘资源搜索 API 协议
- [shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake) — Windows 平台 `libmpv` 构建支持

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

> 注意：打包分发的二进制安装包可能随附 `libmpv` / FFmpeg 动态库，其对应的上游许可证条款（LGPL / GPL）请以各平台所打包的 `mpv` 构建版本为准。

## 免责声明

PrismPlay 仅作为一个**本地媒体播放器与技术工具**开源发布，项目本身**不提供、不托管、不存储、不分发**任何影视资源、直播源、网盘内容或第三方接口。用户所配置的一切外部数据源、脚本与账号凭证均由用户自行负责；请严格遵守当地法律法规，支持正版内容。
