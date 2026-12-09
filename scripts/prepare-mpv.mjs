#!/usr/bin/env node
/**
 * Stage embedded `libmpv` (and non-host-driver dependencies) into `src-tauri/resources/mpv/`
 * so `pnpm tauri build` bundles the player directly inside the installer package.
 *
 * Environment overrides:
 *   SKIP_BUNDLE_MPV=1           Skip staging (use system libmpv fallback during local dev).
 *   MPV_LIB_DIR=/custom/dir     Prefer libmpv + companion libs from this directory (e.g. slim CI build).
 *   MPV_BUNDLE_MODE=slim|portable
 *                               Linux only (default: slim). `slim` skips SONAMEs already linked by
 *                               host WebKitGTK to avoid ~65 MiB duplication; `portable` skips only
 *                               core glibc/GPU/display/audio host libraries.
 *   --force                     Re-stage even if `.manifest.json` matches the current libmpv.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'src-tauri', 'resources', 'mpv');
const MANIFEST_PATH = path.join(OUT_DIR, '.manifest.json');
const FORCE = process.argv.includes('--force');

const LINUX_HOST_EXCLUDE_PREFIXES = [
  // Core C/C++/OpenMP runtime & loader
  'linux-vdso',
  'ld-linux',
  'libc.so',
  'libm.so',
  'libmvec.so',
  'libdl.so',
  'librt.so',
  'libpthread.so',
  'libresolv.so',
  'libnsl.so',
  'libutil.so',
  'libanl.so',
  'libstdc++.so',
  'libgcc_s.so',
  'libgomp.so',
  // GPU / OpenGL / EGL / Vulkan / DRM / hwdec drivers (MUST come from host!)
  'libGL.so',
  'libGLX.so',
  'libGLdispatch.so',
  'libEGL.so',
  'libGLESv',
  'libOpenGL.so',
  'libvulkan.so',
  'libdrm',
  'libgbm.so',
  'libnvidia',
  'libcuda',
  'libnvcuvid',
  'libva.so',
  'libva-drm.so',
  'libva-wayland.so',
  'libva-x11.so',
  'libvdpau.so',
  // Display servers (Wayland / X11)
  'libwayland-',
  'libX11',
  'libXext',
  'libXfixes',
  'libXrandr',
  'libXrender',
  'libXcursor',
  'libXi',
  'libXinerama',
  'libXdamage',
  'libXcomposite',
  'libXxf86vm',
  'libxcb',
  'libXau',
  'libXdmcp',
  'libxkbcommon',
  'libXss',
  'libXpresent',
  'libXv',
  'libICE',
  'libSM',
  // Host audio daemons
  'libasound.so',
  'libpulse',
  'libpipewire',
  'libjack',
  'libsndio',
  // Core OS / GLib / font / TLS libraries
  'libdbus-',
  'libsystemd',
  'libudev',
  'libcap.so',
  'libglib-2.0',
  'libgobject-2.0',
  'libgio-2.0',
  'libgmodule-2.0',
  'libgthread-2.0',
  'libffi.so',
  'libpcre',
  'libfontconfig',
  'libfreetype',
  'libexpat',
  'libharfbuzz',
  'libfribidi',
  'libz.so',
  'libbz2.so',
  'liblzma.so',
  'libzstd.so',
  'libssl.so',
  'libcrypto.so',
  'libcurl.so',
  'libmount.so',
  'libblkid.so',
  'libuuid.so',
  'libgcrypt',
  'libgpg-error',
  'libp11-kit',
  'libcom_err',
  'libkrb5',
  'libgssapi',
  'libkeyutils',
];

function ensureOutDir() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

function cleanStagedBinaries() {
  if (!fs.existsSync(OUT_DIR)) return;
  for (const entry of fs.readdirSync(OUT_DIR)) {
    if (entry === 'README.txt' || entry === '.gitkeep') continue;
    fs.rmSync(path.join(OUT_DIR, entry), { force: true, recursive: true });
  }
}

function tryExec(cmd, args, extraEnv) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
    });
  } catch {
    return null;
  }
}

function hasCommand(cmd) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  return tryExec(probe, [cmd]) !== null;
}

function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeManifest(data) {
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function findLinuxLib(soname) {
  const customDir = process.env.MPV_LIB_DIR?.trim();
  if (customDir) {
    const p = path.join(customDir, soname);
    if (fs.existsSync(p)) return p;
  }
  const ldOut = tryExec('ldconfig', ['-p']);
  if (ldOut) {
    const archHint = process.arch === 'arm64' ? 'AArch64' : 'x86-64';
    const matches = [];
    for (const line of ldOut.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith(`${soname} `)) continue;
      const arrow = trimmed.lastIndexOf('=>');
      if (arrow === -1) continue;
      const target = trimmed.slice(arrow + 2).trim();
      if (fs.existsSync(target)) {
        matches.push({ target, preferred: trimmed.includes(archHint) });
      }
    }
    const pref = matches.find((m) => m.preferred) || matches[0];
    if (pref) return pref.target;
  }
  const dirs = [
    '/usr/lib',
    '/usr/lib64',
    '/usr/lib/x86_64-linux-gnu',
    '/usr/lib/aarch64-linux-gnu',
    '/usr/local/lib',
  ];
  for (const dir of dirs) {
    const p = path.join(dir, soname);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function parseLddOutput(output) {
  const libs = new Map(); // soname/basename -> { path, rawName }
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.includes('not found') || line.startsWith('statically linked')) continue;
    const arrowIdx = line.indexOf('=>');
    if (arrowIdx !== -1) {
      const rawName = line.slice(0, arrowIdx).trim();
      const rest = line.slice(arrowIdx + 2).trim();
      const target = rest.split(/\s+/)[0];
      if (target && target.startsWith('/') && fs.existsSync(target)) {
        const base = path.basename(rawName);
        if (!libs.has(base)) libs.set(base, { path: target, rawName });
      }
    } else if (line.startsWith('/')) {
      const target = line.split(/\s+/)[0];
      if (target && fs.existsSync(target)) {
        const base = path.basename(target);
        if (!libs.has(base)) libs.set(base, { path: target, rawName: target });
      }
    }
  }
  return libs;
}

function readNeededEntries(elfPath) {
  const out = tryExec('patchelf', ['--print-needed', elfPath]);
  if (out) {
    return out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const rOut = tryExec('readelf', ['-d', elfPath]);
  if (!rOut) return [];
  const needed = [];
  for (const line of rOut.split('\n')) {
    if (!line.includes('(NEEDED)')) continue;
    const m = line.match(/\[([^\]]+)\]/);
    if (m) needed.push(m[1]);
  }
  return needed;
}

function shouldExcludeLinuxLib(name, hostWebkitDeps) {
  if (hostWebkitDeps.has(name)) return true;
  return LINUX_HOST_EXCLUDE_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function stageLinux() {
  const mode = (process.env.MPV_BUNDLE_MODE || 'slim').trim().toLowerCase();
  const libmpvPath = findLinuxLib('libmpv.so.2') || findLinuxLib('libmpv.so.1') || findLinuxLib('libmpv.so');
  if (!libmpvPath) {
    console.warn(
      '[prepare-mpv] Warning: libmpv.so.2 not found on this machine; skipping bundle staging.\n' +
        '  Install mpv (e.g. `sudo pacman -S mpv` / `sudo apt install libmpv2`) or set MPV_LIB_DIR.'
    );
    return;
  }

  const realMpv = fs.realpathSync(libmpvPath);
  const stat = fs.statSync(realMpv);
  const entryName = path.basename(libmpvPath);
  const customDir = process.env.MPV_LIB_DIR?.trim() || '';
  const prev = readManifest();
  if (
    !FORCE &&
    prev &&
    prev.platform === 'linux' &&
    prev.arch === process.arch &&
    prev.mode === mode &&
    (prev.customDir || '') === customDir &&
    prev.sourceRealPath === realMpv &&
    prev.sourceSize === stat.size &&
    prev.sourceMtimeMs === stat.mtimeMs &&
    fs.existsSync(path.join(OUT_DIR, entryName))
  ) {
    console.log(
      `[prepare-mpv] Up to date (${prev.fileCount} libs, ${formatMiB(prev.totalBytes)}, mode=${mode}).`
    );
    return;
  }

  const hostWebkitDeps = new Set();
  if (mode === 'slim' && !customDir) {
    const hostGuiSonames = ['libwebkit2gtk-4.1.so.0', 'libgtk-3.so.0', 'librsvg-2.so.2'];
    for (const soname of hostGuiSonames) {
      const resolved = findLinuxLib(soname);
      if (!resolved) continue;
      hostWebkitDeps.add(soname);
      const out = tryExec('ldd', [resolved]);
      if (out) {
        for (const depName of parseLddOutput(out).keys()) {
          hostWebkitDeps.add(depName);
        }
      }
    }
  }

  const lddEnv = customDir
    ? {
        LD_LIBRARY_PATH: [customDir, process.env.LD_LIBRARY_PATH]
          .filter(Boolean)
          .join(path.delimiter),
      }
    : undefined;
  const lddOut = tryExec('ldd', [realMpv], lddEnv);
  if (!lddOut) {
    throw new Error(`Failed to run ldd on ${realMpv}`);
  }
  const deps = parseLddOutput(lddOut);
  const toCopy = new Map(); // dstName -> realSrcPath
  toCopy.set(entryName, realMpv);

  for (const [depBase, info] of deps.entries()) {
    if (depBase === entryName) continue;
    if (shouldExcludeLinuxLib(depBase, hostWebkitDeps)) continue;
    toCopy.set(depBase, fs.realpathSync(info.path));
  }

  cleanStagedBinaries();
  const canStrip = hasCommand('strip');
  let totalBytes = 0;
  const copiedFiles = [];
  for (const [dstName, srcReal] of toCopy.entries()) {
    const dst = path.join(OUT_DIR, dstName);
    fs.copyFileSync(srcReal, dst);
    fs.chmodSync(dst, 0o755);
    if (canStrip) {
      tryExec('strip', ['--strip-unneeded', dst]);
    }
    totalBytes += fs.statSync(dst).size;
    copiedFiles.push(dst);
  }

  if (hasCommand('patchelf')) {
    for (const file of copiedFiles) {
      const needed = readNeededEntries(file);
      for (const entry of needed) {
        if (entry.startsWith('/')) {
          const base = path.basename(entry);
          if (toCopy.has(base)) {
            tryExec('patchelf', ['--replace-needed', entry, base, file]);
          }
        }
      }
      // Use DT_RPATH ($ORIGIN) with --force-rpath so transitive dlopen dependencies also resolve locally
      tryExec('patchelf', ['--force-rpath', '--set-rpath', '$ORIGIN', file]);
    }
  } else {
    console.warn(
      '[prepare-mpv] Warning: `patchelf` not found; bundled .so files will rely on system library search paths.'
    );
  }

  writeManifest({
    platform: 'linux',
    arch: process.arch,
    mode,
    customDir,
    entry: entryName,
    sourceRealPath: realMpv,
    sourceSize: stat.size,
    sourceMtimeMs: stat.mtimeMs,
    fileCount: copiedFiles.length,
    totalBytes,
    stagedAt: new Date().toISOString(),
  });
  console.log(
    `[prepare-mpv] Bundled ${copiedFiles.length} libraries (${formatMiB(totalBytes)}, mode=${mode}) -> src-tauri/resources/mpv/`
  );
}

function stageMacOS() {
  const customDir = process.env.MPV_LIB_DIR?.trim();
  const candidates = [
    ...(customDir ? [path.join(customDir, 'libmpv.2.dylib'), path.join(customDir, 'libmpv.dylib')] : []),
    '/opt/homebrew/lib/libmpv.2.dylib',
    '/usr/local/lib/libmpv.2.dylib',
    '/opt/local/lib/libmpv.2.dylib',
    '/Applications/mpv.app/Contents/MacOS/lib/libmpv.2.dylib',
  ];
  const src = candidates.find((p) => fs.existsSync(p));
  if (!src) {
    console.warn('[prepare-mpv] Warning: libmpv.2.dylib not found; skipping bundle staging.');
    return;
  }

  const realMpv = fs.realpathSync(src);
  const stat = fs.statSync(realMpv);
  const prev = readManifest();
  if (
    !FORCE &&
    prev &&
    prev.platform === 'darwin' &&
    prev.arch === process.arch &&
    (prev.customDir || '') === (customDir || '') &&
    prev.sourceRealPath === realMpv &&
    prev.sourceSize === stat.size &&
    prev.sourceMtimeMs === stat.mtimeMs &&
    fs.existsSync(path.join(OUT_DIR, 'libmpv.2.dylib'))
  ) {
    console.log(`[prepare-mpv] Up to date (${prev.fileCount} dylibs, ${formatMiB(prev.totalBytes)}).`);
    return;
  }

  cleanStagedBinaries();
  const queue = [{ src: realMpv, dstName: 'libmpv.2.dylib' }];
  const visited = new Map(); // dstName -> origPaths[]
  const copied = [];

  while (queue.length > 0) {
    const item = queue.shift();
    if (visited.has(item.dstName)) continue;
    visited.set(item.dstName, true);

    const dst = path.join(OUT_DIR, item.dstName);
    fs.copyFileSync(item.src, dst);
    fs.chmodSync(dst, 0o755);
    copied.push({ dst, dstName: item.dstName, srcDir: path.dirname(item.src) });

    const otool = tryExec('otool', ['-L', item.src]);
    if (!otool) continue;
    for (const line of otool.split('\n').slice(1)) {
      const dep = line.trim().split(/\s+/)[0];
      if (!dep || dep.startsWith('/System/Library/') || dep.startsWith('/usr/lib/')) continue;
      let resolved = dep;
      if (dep.startsWith('@loader_path/') || dep.startsWith('@executable_path/')) {
        resolved = path.resolve(path.dirname(item.src), dep.split('/').slice(1).join('/'));
      } else if (dep.startsWith('@rpath/')) {
        const name = dep.slice('@rpath/'.length);
        const search = [
          path.dirname(item.src),
          ...(customDir ? [customDir] : []),
          '/opt/homebrew/lib',
          '/usr/local/lib',
          '/opt/local/lib',
        ];
        resolved = search.map((d) => path.join(d, name)).find((p) => fs.existsSync(p)) || '';
      }
      if (!resolved || !fs.existsSync(resolved)) continue;
      const realDep = fs.realpathSync(resolved);
      const depBase = path.basename(dep);
      if (!visited.has(depBase)) {
        queue.push({ src: realDep, dstName: depBase });
      }
    }
  }

  if (hasCommand('install_name_tool')) {
    for (const item of copied) {
      tryExec('install_name_tool', ['-id', `@loader_path/${item.dstName}`, item.dst]);
      const otool = tryExec('otool', ['-L', item.dst]);
      if (!otool) continue;
      for (const line of otool.split('\n').slice(1)) {
        const dep = line.trim().split(/\s+/)[0];
        if (!dep || dep.startsWith('/System/Library/') || dep.startsWith('/usr/lib/')) continue;
        const depBase = path.basename(dep);
        if (visited.has(depBase)) {
          tryExec('install_name_tool', ['-change', dep, `@loader_path/${depBase}`, item.dst]);
        }
      }
      if (hasCommand('codesign')) {
        tryExec('codesign', ['--force', '--sign', '-', item.dst]);
      }
    }
  }

  const totalBytes = copied.reduce((acc, c) => acc + fs.statSync(c.dst).size, 0);
  writeManifest({
    platform: 'darwin',
    arch: process.arch,
    customDir: customDir || '',
    entry: 'libmpv.2.dylib',
    sourceRealPath: realMpv,
    sourceSize: stat.size,
    sourceMtimeMs: stat.mtimeMs,
    fileCount: copied.length,
    totalBytes,
    stagedAt: new Date().toISOString(),
  });
  console.log(`[prepare-mpv] Bundled ${copied.length} dylibs (${formatMiB(totalBytes)}) -> src-tauri/resources/mpv/`);
}

function stageWindows() {
  const customDir = process.env.MPV_LIB_DIR?.trim();
  const localAppData = process.env.LOCALAPPDATA || '';
  const userProfile = process.env.USERPROFILE || '';
  const searchDirs = [
    ...(customDir ? [customDir] : []),
    'C:\\Program Files\\mpv',
    'C:\\mpv',
    ...(localAppData ? [path.join(localAppData, 'Programs', 'mpv')] : []),
    ...(userProfile ? [path.join(userProfile, 'scoop', 'apps', 'mpv', 'current')] : []),
  ];

  let foundPath = null;
  let foundDir = null;
  for (const dir of searchDirs) {
    for (const name of ['libmpv-2.dll', 'mpv-2.dll']) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) {
        foundPath = p;
        foundDir = dir;
        break;
      }
    }
    if (foundPath) break;
  }

  if (!foundPath || !foundDir) {
    console.warn(
      '[prepare-mpv] Warning: libmpv-2.dll not found; set MPV_LIB_DIR to bundle libmpv inside the Windows installer.'
    );
    return;
  }

  const stat = fs.statSync(foundPath);
  const entryName = path.basename(foundPath);
  const prev = readManifest();
  if (
    !FORCE &&
    prev &&
    prev.platform === 'win32' &&
    prev.arch === process.arch &&
    (prev.customDir || '') === (customDir || '') &&
    prev.sourceRealPath === foundPath &&
    prev.sourceSize === stat.size &&
    prev.sourceMtimeMs === stat.mtimeMs &&
    fs.existsSync(path.join(OUT_DIR, entryName))
  ) {
    console.log(`[prepare-mpv] Up to date (${prev.fileCount} DLLs, ${formatMiB(prev.totalBytes)}).`);
    return;
  }

  cleanStagedBinaries();
  const WIN_EXCLUDE_DLL_PREFIXES = ['d3dcompiler_', 'dxcompiler', 'dxil', 'opengl32', 'vulkan-1'];
  const dlls = fs
    .readdirSync(foundDir)
    .filter((f) => {
      const lower = f.toLowerCase();
      if (!lower.endsWith('.dll')) return false;
      if (!customDir && WIN_EXCLUDE_DLL_PREFIXES.some((p) => lower.startsWith(p))) return false;
      return true;
    })
    .map((f) => path.join(foundDir, f));
  if (dlls.length === 0) {
    dlls.push(foundPath);
  }

  let totalBytes = 0;
  for (const dll of dlls) {
    const dst = path.join(OUT_DIR, path.basename(dll));
    fs.copyFileSync(dll, dst);
    totalBytes += fs.statSync(dst).size;
  }

  writeManifest({
    platform: 'win32',
    arch: process.arch,
    customDir: customDir || '',
    entry: entryName,
    sourceRealPath: foundPath,
    sourceSize: stat.size,
    sourceMtimeMs: stat.mtimeMs,
    fileCount: dlls.length,
    totalBytes,
    stagedAt: new Date().toISOString(),
  });
  console.log(`[prepare-mpv] Bundled ${dlls.length} DLL(s) (${formatMiB(totalBytes)}) -> src-tauri/resources/mpv/`);
}

function main() {
  ensureOutDir();
  if (process.env.SKIP_BUNDLE_MPV === '1') {
    console.log('[prepare-mpv] SKIP_BUNDLE_MPV=1; skipping libmpv staging.');
    return;
  }
  if (process.platform === 'linux') {
    stageLinux();
  } else if (process.platform === 'darwin') {
    stageMacOS();
  } else if (process.platform === 'win32') {
    stageWindows();
  } else {
    console.log(`[prepare-mpv] Unsupported platform: ${process.platform}`);
  }
}

main();
