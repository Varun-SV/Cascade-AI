import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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

// The Linux VM sandbox's image (vm/ in the repository: a small Alpine Linux for v86),
// built by CI and published as a release; vm-image.json pins the release and each
// file's SHA-256. Downloaded at build time into the bundle, at /vm/<tag>/, so the site
// serves it like Pyodide. Without it (no network, a file that does not match) the build
// still succeeds and the Linux VM is not offered: __LINUX_VM__ is null.
// CASCADE_VM_IMAGE_DIR: a folder that already holds the files (an offline build).
const vmManifest = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'vm-image.json'), 'utf8')) as {
  tag: string; url: string; files: Record<string, string>;
};
const vmCache = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'node_modules/.cache/cascade-linux-vm', vmManifest.tag);
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

async function vmImageFiles(): Promise<string | null> {
  if (process.env.VITEST || process.env.CASCADE_VM_IMAGE === 'off') return null;
  const from = process.env.CASCADE_VM_IMAGE_DIR;
  fs.mkdirSync(vmCache, { recursive: true });
  for (const [name, want] of Object.entries(vmManifest.files)) {
    const dest = path.join(vmCache, name);
    if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === want) continue;
    let bytes: Buffer;
    try {
      if (from) bytes = fs.readFileSync(path.join(from, name));
      else {
        const res = await fetch(vmManifest.url + name);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        bytes = Buffer.from(await res.arrayBuffer());
      }
    } catch (e) {
      console.warn(`[linux-vm] ${name} could not be fetched (${e instanceof Error ? e.message : String(e)}): the Linux VM sandbox is left out of this build.`);
      return null;
    }
    if (sha256(bytes) !== want) {
      console.warn(`[linux-vm] ${name} does not match vm-image.json: the Linux VM sandbox is left out of this build.`);
      return null;
    }
    fs.writeFileSync(dest, bytes);
  }
  return `/vm/${vmManifest.tag}/`;
}

function linuxVm(): Plugin {
  let base: string | null = null;
  return {
    name: 'cascade-linux-vm',
    async config() {
      base = await vmImageFiles();
      return { define: { __LINUX_VM_BASE__: JSON.stringify(base) } };
    },
    configureServer(server) {
      server.middlewares.use(`/vm/${vmManifest.tag}/`, (req, res, next) => {
        const name = (req.url ?? '').split('?')[0]!.replace(/^\//, '');
        if (!base || !(name in vmManifest.files)) return next();
        res.setHeader('Content-Type', 'application/octet-stream');
        fs.createReadStream(path.join(vmCache, name)).pipe(res);
      });
    },
    generateBundle() {
      if (!base) return;
      for (const name of Object.keys(vmManifest.files)) {
        this.emitFile({ type: 'asset', fileName: `vm/${vmManifest.tag}/${name}`, source: fs.readFileSync(path.join(vmCache, name)) });
      }
    },
  };
}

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

export default defineConfig({
  plugins: [react(), linuxVm()],
  worker: { format: 'es' },
  resolve: {
    alias: { '@cascade/documents': documents, '@cascade/markdown': markdown, '@cascade/follow': follow, '@cascade/speech': speech, '@cascade/key-pages': keyPages, '@cascade/openrouter': openrouter, '@cascade/steering': steering },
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
