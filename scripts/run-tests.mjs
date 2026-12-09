#!/usr/bin/env node
/**
 * Zero-external-dependency TypeScript test runner powered by:
 *   1. `tsc --noEmit -p tsconfig.test.json` (strict static type-check of `src/` + `tests/`)
 *   2. Vite's bundled `esbuild` (instant `@/` alias bundling to ESM)
 *   3. Node's built-in `node --test` runner
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS_DIR = path.join(ROOT, 'tests');

const require = createRequire(path.join(ROOT, 'package.json'));
const vitePkgPath = require.resolve('vite/package.json');
const esbuildPath = require.resolve('esbuild', { paths: [path.dirname(vitePkgPath)] });
const esbuild = require(esbuildPath);

const tscBin = require.resolve('typescript/bin/tsc');

// 1. Strict TypeScript check on test suite
execFileSync(process.execPath, [tscBin, '--noEmit', '-p', path.join(ROOT, 'tsconfig.test.json')], {
  cwd: ROOT,
  stdio: 'inherit',
});

// 2. Discover `tests/**/*.test.ts`
function findTestFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...findTestFiles(full));
    } else if (entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out.sort();
}

const testEntries = findTestFiles(TESTS_DIR);
if (testEntries.length === 0) {
  console.error('No test files found under tests/*.test.ts');
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prismplay-tests-'));
try {
  await esbuild.build({
    entryPoints: testEntries,
    outdir: tmpDir,
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: 'inline',
    outExtension: { '.js': '.mjs' },
    alias: {
      '@': path.join(ROOT, 'src'),
    },
    define: {
      __PRISMPLAY_REPO_ROOT__: JSON.stringify(ROOT),
    },
    external: ['node:*'],
  });

  const builtFiles = findModuleFiles(tmpDir).filter((f) => f.endsWith('.test.mjs'));
  execFileSync(process.execPath, ['--test', ...builtFiles], {
    cwd: ROOT,
    stdio: 'inherit',
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function findModuleFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findModuleFiles(full));
    else if (entry.name.endsWith('.mjs')) out.push(full);
  }
  return out.sort();
}
