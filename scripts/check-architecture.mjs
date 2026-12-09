#!/usr/bin/env node
/**
 * PrismPlay Architectural Fitness & Invariant Verification Gate (`pnpm check:arch`)
 *
 * Enforces the 7 target engineering properties automatically in local dev and CI:
 *   1. 1:1 IPC Command Parity (`src-tauri/src/lib.rs` <-> `src/lib/api.ts`)
 *   2. Zero Dead IPC Wrappers (every `api.<method>` must have >= 1 call site in `src/`)
 *   3. Platform Adapter Isolation (`@tauri-apps/*` allowed ONLY in `src/lib/{api,tauri}.ts`)
 *   4. Storage SSoT Isolation (`localStorage` allowed ONLY in `src/lib/{storageKeys,localSettings}.ts`)
 *   5. Strict Type & Escape-Hatch Hygiene (0 `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`)
 *   6. UI Layering, Cutout & Bundle Hygiene (0 legacy `mpv-cutout-active`, 0 ad-hoc `z-[99..]`/`z-[100..]`, 0 root `opencc-js` imports)
 *   7. Unidirectional Layering & Acyclic Dependency Graph across `src/{types,lib,hooks,store}`
 *   8. Rust Security & Observability Hygiene (0 `danger_accept_invalid_certs(true)`, 0 `println!`/`eprintln!`/`dbg!` in production Rust)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'src');
const RUST_SRC_DIR = path.join(ROOT, 'src-tauri', 'src');

const violations = [];

function rel(filePath) {
  return path.relative(ROOT, filePath).replace(/\\/g, '/');
}

function walkFiles(dir, exts) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/.*$/gm, '');
}

const tsFiles = walkFiles(SRC_DIR, ['.ts', '.tsx']);
const rsFiles = walkFiles(RUST_SRC_DIR, ['.rs']);

// ── 1 & 2. 1:1 IPC Command Parity & Zero Dead `api.*` Wrappers ───────────────
const libRsPath = path.join(RUST_SRC_DIR, 'lib.rs');
const apiTsPath = path.join(SRC_DIR, 'lib', 'api.ts');
const libRsSource = fs.readFileSync(libRsPath, 'utf8');
const apiTsSource = fs.readFileSync(apiTsPath, 'utf8');

const handlerMatch = libRsSource.match(/tauri::generate_handler!\[([\s\S]*?)\]/);
if (!handlerMatch) {
  violations.push('[IPC] Could not locate `tauri::generate_handler![...]` in src-tauri/src/lib.rs');
} else {
  const handlerBody = stripJsComments(handlerMatch[1]);
  const rustCommands = new Set(
    handlerBody
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((item) => {
        const parts = item.split('::');
        return parts[parts.length - 1].trim();
      })
      .filter(Boolean)
  );

  const apiClean = stripJsComments(apiTsSource);
  const tsInvokedCommands = new Set();
  for (const m of apiClean.matchAll(/\binvoke(?:\s*<[\s\S]*?>)?\s*\(\s*['"]([a-z0-9_]+)['"]/g)) {
    tsInvokedCommands.add(m[1]);
  }

  for (const cmd of rustCommands) {
    if (!tsInvokedCommands.has(cmd)) {
      violations.push(
        `[IPC Parity] Rust command \`${cmd}\` in src-tauri/src/lib.rs has no wrapper in src/lib/api.ts`
      );
    }
  }
  for (const cmd of tsInvokedCommands) {
    if (!rustCommands.has(cmd)) {
      violations.push(
        `[IPC Parity] Frontend command \`${cmd}\` in src/lib/api.ts is not registered in src-tauri/src/lib.rs`
      );
    }
  }

  // Extract top-level method names inside `export const api = { ... };`
  const apiObjStart = apiClean.indexOf('export const api = {');
  if (apiObjStart < 0) {
    violations.push('[IPC] Could not locate `export const api = {` in src/lib/api.ts');
  } else {
    const apiBody = apiClean.slice(apiObjStart);
    const apiMethods = [];
    for (const m of apiBody.matchAll(/^ {2}([a-zA-Z0-9_]+)\s*:\s*\(/gm)) {
      apiMethods.push(m[1]);
    }

    const otherTsSources = tsFiles
      .filter((f) => f !== apiTsPath)
      .map((f) => stripJsComments(fs.readFileSync(f, 'utf8')))
      .join('\n');

    for (const method of apiMethods) {
      const callRegex = new RegExp(`\\bapi\\s*\\.\\s*${method}\\b`);
      if (!callRegex.test(otherTsSources)) {
        violations.push(
          `[Dead IPC Wrapper] \`api.${method}\` in src/lib/api.ts has 0 call sites across src/`
        );
      }
    }
  }
}

// ── 3, 4, 5, 6. Frontend Isolation, Type & Design System Invariants ──────────
const ALLOWED_TAURI_IMPORT_FILES = new Set(['src/lib/api.ts', 'src/lib/tauri.ts']);
const ALLOWED_LOCAL_STORAGE_FILES = new Set([
  'src/lib/storageKeys.ts',
  'src/lib/localSettings.ts',
]);

for (const file of tsFiles) {
  const relPath = rel(file);
  const raw = fs.readFileSync(file, 'utf8');
  const clean = stripJsComments(raw);

  // 3. @tauri-apps/* isolation
  if (!ALLOWED_TAURI_IMPORT_FILES.has(relPath) && /['"]@tauri-apps\//.test(clean)) {
    violations.push(
      `[Platform Isolation] ${relPath} imports @tauri-apps/* directly (use src/lib/tauri.ts or src/lib/api.ts)`
    );
  }

  // 4. localStorage SSoT isolation
  if (!ALLOWED_LOCAL_STORAGE_FILES.has(relPath) && /\blocalStorage\b/.test(clean)) {
    violations.push(
      `[Storage SSoT] ${relPath} accesses localStorage directly (use AppSettings or src/lib/storageKeys.ts)`
    );
  }

  // 5. Type & escape-hatch hygiene
  for (const directive of ['@ts-ignore', '@ts-expect-error', '@ts-nocheck']) {
    if (raw.includes(directive)) {
      violations.push(`[Type Hygiene] ${relPath} contains forbidden directive \`${directive}\``);
    }
  }
  if (/(?::\s*any\b|\bas\s+any\b|<\s*any\s*>)/.test(clean)) {
    violations.push(`[Type Hygiene] ${relPath} contains forbidden \`any\` type escape`);
  }

  // 6. UI layering, cutout & bundle hygiene
  if (raw.includes('mpv-cutout-active')) {
    violations.push(
      `[Cutout SSoT] ${relPath} references legacy \`mpv-cutout-active\` (use \`html.prism-embedded-active\`)`
    );
  }
  if (relPath !== 'src/lib/zIndex.ts' && /\bz-\[(?:99\d\d|1\d{4,})\]/.test(raw)) {
    violations.push(
      `[Z-Index SSoT] ${relPath} uses magic high z-index class (use Z_LAYERS from src/lib/zIndex.ts)`
    );
  }
  if (/['"]opencc-js['"]/.test(clean)) {
    violations.push(
      `[Bundle Hygiene] ${relPath} imports full \`opencc-js\` bundle (use modular \`opencc-js/core\` via src/lib/opencc.ts)`
    );
  }
}

// ── 7. Unidirectional Layering & Acyclic Dependency Graph ────────────────────
function resolveImportTarget(fromFile, spec) {
  let candidate = null;
  if (spec.startsWith('@/')) {
    candidate = path.join(SRC_DIR, spec.slice(2));
  } else if (spec.startsWith('./') || spec.startsWith('../')) {
    candidate = path.resolve(path.dirname(fromFile), spec);
  } else {
    return null;
  }

  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const full = `${candidate}${ext}`;
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return full;
    }
  }
  return null;
}

function getLayer(relPath) {
  if (relPath.startsWith('src/types/')) return 'types';
  if (relPath.startsWith('src/lib/')) return 'lib';
  if (relPath.startsWith('src/store/')) return 'store';
  if (relPath.startsWith('src/hooks/')) return 'hooks';
  if (relPath.startsWith('src/components/')) return 'components';
  if (relPath.startsWith('src/pages/')) return 'pages';
  return 'app';
}

const LAYER_RANK = {
  types: 0,
  lib: 1,
  store: 2,
  hooks: 3,
  components: 4,
  pages: 5,
  app: 6,
};

const graph = new Map();

for (const file of tsFiles) {
  if (file.endsWith('.d.ts')) continue;
  const relFrom = rel(file);
  const fromLayer = getLayer(relFrom);
  const clean = stripJsComments(fs.readFileSync(file, 'utf8'));

  const edges = [];
  const importSpecs = [];
  for (const m of clean.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
    importSpecs.push(m[1]);
  }
  for (const m of clean.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    importSpecs.push(m[1]);
  }

  for (const spec of importSpecs) {
    const target = resolveImportTarget(file, spec);
    if (!target) continue;
    const relTo = rel(target);
    const toLayer = getLayer(relTo);

    if (
      (fromLayer === 'types' && LAYER_RANK[toLayer] > LAYER_RANK.types) ||
      (fromLayer === 'lib' && LAYER_RANK[toLayer] > LAYER_RANK.lib) ||
      (fromLayer === 'store' && LAYER_RANK[toLayer] > LAYER_RANK.store) ||
      (fromLayer === 'hooks' && LAYER_RANK[toLayer] > LAYER_RANK.hooks)
    ) {
      violations.push(
        `[Layering Violation] ${relFrom} (${fromLayer}) must not import upward layer ${relTo} (${toLayer})`
      );
    }

    if (['types', 'lib', 'store', 'hooks'].includes(fromLayer) &&
        ['types', 'lib', 'store', 'hooks'].includes(toLayer) &&
        relFrom !== relTo) {
      edges.push(relTo);
    }
  }
  if (['types', 'lib', 'store', 'hooks'].includes(fromLayer)) {
    graph.set(relFrom, edges);
  }
}

// Detect cycles in core layers (`types`, `lib`, `store`, `hooks`)
const visitState = new Map(); // 0 = unvisited, 1 = visiting, 2 = done
const stack = [];
const reportedCycles = new Set();

function dfs(node) {
  visitState.set(node, 1);
  stack.push(node);
  for (const next of graph.get(node) || []) {
    const st = visitState.get(next) || 0;
    if (st === 0) {
      dfs(next);
    } else if (st === 1) {
      const idx = stack.indexOf(next);
      const cycle = [...stack.slice(idx), next];
      const sig = [...cycle].sort().join('|');
      if (!reportedCycles.has(sig)) {
        reportedCycles.add(sig);
        violations.push(`[Import Cycle] ${cycle.join(' -> ')}`);
      }
    }
  }
  stack.pop();
  visitState.set(node, 2);
}

for (const node of graph.keys()) {
  if ((visitState.get(node) || 0) === 0) {
    dfs(node);
  }
}

// ── 8. Rust Security & Observability Hygiene ─────────────────────────────────
for (const file of rsFiles) {
  const relPath = rel(file);
  const raw = fs.readFileSync(file, 'utf8');
  // Strip everything from `#[cfg(test)]` onward (unit test modules at bottom of file)
  const prodPart = raw.split('#[cfg(test)]')[0];
  const cleanProd = stripJsComments(prodPart);

  if (/danger_accept_invalid_certs\s*\(\s*true\s*\)/.test(cleanProd)) {
    violations.push(
      `[Rust TLS Security] ${relPath} disables TLS certificate verification via danger_accept_invalid_certs(true)`
    );
  }
  if (/\b(?:println|eprintln|dbg)!\s*\(/.test(cleanProd)) {
    violations.push(
      `[Rust Observability] ${relPath} uses println!/eprintln!/dbg! in non-test code (use tracing macros)`
    );
  }
}

if (violations.length > 0) {
  console.error(`\n❌ Architectural fitness check failed with ${violations.length} violation(s):\n`);
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  console.error('');
  process.exit(1);
}

console.log(
  `✅ Architectural fitness check passed (${tsFiles.length} TS/TSX files, ${rsFiles.length} Rust files, 0 violations).`
);
