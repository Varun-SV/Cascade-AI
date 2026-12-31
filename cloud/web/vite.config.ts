import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { linuxVm } from './linux-vm';

// The Office document parser + renderers are shared with the SDK's
// `generate_document` tool (see src/core/documents). Aliased rather than copied
// so cloud/web and desktop/CLI can never disagree about what a chart block or a
// Markdown slide deck means. The module is deliberately DOM-free and Node-free,
// so it bundles for the browser unchanged.
const documents = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/core/documents/index.ts',
);
// The chat's Markdown preparation (maths delimiters), shared the same way with
// the desktop renderer so the two chat surfaces agree on what is maths.
const markdown = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/core/markdown/index.ts',
);

// The browser sandbox's Python is not served by the app: it runs on a site of its own
// (vite.runner.config.ts builds that runner, cloud/server/src/runner.ts serves it).

// Dictation (speech to text on this device), shared with the desktop renderer.
const speech = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/core/speech/browser/index.ts',
);

// Where each provider gives out its keys, shared with the CLI and the desktop app.
const keyPages = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/providers/key-pages.ts',
);
// Signing in to OpenRouter, shared the same way.
const openrouter = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/auth/openrouter/browser.ts',
);

// How a message to a run going on stands, in words, shared with the CLI and the desktop app.
const steering = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../src/core/steering/standing.ts',
);

// Staying at the end of an answer while it is written, shared with the desktop app.
const follow = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/core/markdown/browser/follow.ts');
const preview = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/preview/browser/index.ts');

export default defineConfig({
  plugins: [react(), linuxVm()],
  worker: { format: 'es' },
  resolve: {
    alias: { '@cascade/documents': documents, '@cascade/markdown': markdown, '@cascade/follow': follow, '@cascade/preview': preview, '@cascade/speech': speech, '@cascade/key-pages': keyPages, '@cascade/openrouter': openrouter, '@cascade/steering': steering },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8787', changeOrigin: true },
      '/auth': { target: 'http://localhost:8787', changeOrigin: true },
      '/socket.io': { target: 'http://localhost:8787', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
