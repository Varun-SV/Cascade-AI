import { defineConfig } from 'tsup';
import { cpSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// Read the published version once, at build time, and bake it into the bundle so
// CASCADE_VERSION (src/constants.ts) always matches package.json — no more drift.
const pkg = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf-8'),
) as { version: string };

// Native / optional modules that must never be bundled: they either ship a
// `.node` binary or are dynamically imported with a graceful fallback. SQLite is
// Node's own (node:sqlite, src/utils/sqlite.ts), so there is no database module
// to ship; keytar/playwright/fsevents/node-notifier are
// optional and degrade gracefully when absent. sharp (report images) loads its
// platform's libvips binary from @img/*: shipped beside the desktop core too,
// and when it's missing find_image / annotate_image say so instead of failing.
const NATIVE_EXTERNAL = [
  'sharp',
  'isolated-vm',
  'playwright',
  'fsevents',
  'keytar',
  'node-notifier',
];

// Bundle everything for the desktop backend EXCEPT these native/optional
// modules. We express this as a single `noExternal` negative-lookahead so the
// excluded names fall back to tsup's default auto-external behavior — `external`
// alone does not win over `noExternal: [/.*/]` in this tsup version, and a
// blanket noExternal pulled Playwright's unresolvable internals into the bundle.
const DESKTOP_KEEP_EXTERNAL = [
  'sharp',
  'isolated-vm',
  'playwright',
  'playwright-core',
  'chromium-bidi',
  'fsevents',
  'keytar',
  'node-notifier',
];
const DESKTOP_NO_EXTERNAL = new RegExp(
  `^(?!(?:${DESKTOP_KEEP_EXTERNAL.join('|')})(?:/|$)).+`,
);

export default defineConfig([
  // ── npm package + CLI ──────────────────────────────────────────────────────
  // Dependencies stay EXTERNAL: when installed from npm they live in the user's
  // node_modules, so bundling them would just bloat the package.
  {
    entry: { index: 'src/index.ts', cli: 'src/cli/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: true,
    splitting: false,
    treeshake: true,
    target: 'node20',
    external: NATIVE_EXTERNAL,
    define: {
      'process.env.CASCADE_BUILD_VERSION': JSON.stringify(pkg.version),
    },
    esbuildOptions(options) {
      options.jsx = 'automatic';
    },
    banner: {
      js: '// Cascade AI — Multi-tier AI Orchestration System',
    },
  },

  // ── Self-contained backend for the desktop app ───────────────────────────────
  // The Electron app embeds this as `cascade-core`. Unlike the npm package it has
  // NO node_modules to resolve `require`s from, so we BUNDLE every JS dependency
  // (glob, express, socket.io, provider SDKs, …) into one file. Only the native /
  // optional modules above stay external — sharp is shipped alongside, the rest
  // degrade gracefully. Without this the embedded backend failed at the
  // first `require('glob')` and the desktop app sat permanently "offline".
  {
    entry: { 'desktop-core': 'src/index.ts' },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap: false,
    splitting: false,
    treeshake: true,
    target: 'node20',
    noExternal: [DESKTOP_NO_EXTERNAL], // bundle all JS deps except the native/optional ones
    external: DESKTOP_KEEP_EXTERNAL,
    define: {
      'process.env.CASCADE_BUILD_VERSION': JSON.stringify(pkg.version),
    },
    esbuildOptions(options) {
      options.jsx = 'automatic';
    },
    banner: {
      js: '// Cascade AI — embedded desktop backend (self-contained bundle)',
    },
  },

  // ── The WebAssembly sandbox's worker ─────────────────────────────────────────
  // Agent-written tools run in QuickJS inside a worker thread, which loads this
  // file by path (src/tools/sandbox/wasm-sandbox.ts) — so it is a bundle of its own,
  // QuickJS and its inlined WebAssembly included, that runs with no
  // node_modules. It lands beside index/desktop-core, and the desktop app ships
  // every .cjs in dist beside its core, so every install has it.
  {
    entry: { 'wasm-sandbox-worker': 'src/tools/sandbox/wasm-sandbox-worker.ts' },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap: false,
    splitting: false,
    treeshake: true,
    target: 'node20',
    noExternal: [/.*/],
    banner: {
      js: '// Cascade AI — the WebAssembly sandbox for agent-written tools (worker)',
    },
  },

  // ── The page of `cascade preview` ────────────────────────────────────────────
  // Browser code, given out by the terminal's own small server (src/preview/serve.ts).
  {
    entry: { 'preview-page': 'src/preview/browser/served.ts' },
    format: ['iife'],
    platform: 'browser',
    dts: false,
    clean: false,
    sourcemap: false,
    splitting: false,
    minify: true,
    target: 'es2022',
    noExternal: [/.*/],
  },

  // ── Dictation's speech worker ───────────────────────────────────────────────
  // Forked by path (src/cli/dictation/index.ts). The ONNX runtime is bundled in and
  // only the one WebAssembly build it uses is copied beside it: the npm package
  // carries every variant, 150 MB of them.
  {
    entry: { 'speech-worker': 'src/cli/dictation/speech-worker.ts' },
    format: ['esm'],
    dts: false,
    clean: false,
    sourcemap: false,
    splitting: false,
    treeshake: true,
    target: 'node20',
    noExternal: [/.*/],
    onSuccess: async () => {
      const from = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));
      for (const name of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) cpSync(path.join(from, name), path.join('dist/ort', name));
    },
    banner: {
      js: '// Cascade AI — dictation: the speech model (worker)',
    },
  },
]);
