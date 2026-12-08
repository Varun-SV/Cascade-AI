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

// The browser sandbox's Python (src/sandbox): Pyodide's core, served by this site at
// /pyodide/v<version>/ rather than by a third-party CDN, so the sandbox starts wherever
// the app loads. Its packages (numpy, Pillow, ...) still come from Pyodide's CDN, on
// import. The version is in the path because the server caches these unhashed files
// as immutable: a new Pyodide gets new addresses, never a mix of old and new files.
const PYODIDE_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const pyodideDir = path.dirname(createRequire(import.meta.url).resolve('pyodide/pyodide.mjs'));
const pyodideVersion = (JSON.parse(fs.readFileSync(path.join(pyodideDir, 'package.json'), 'utf8')) as { version: string }).version;
const declared = /PYODIDE_VERSION = '([^']+)'/.exec(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'src/sandbox/sandbox.ts'), 'utf8'))?.[1];
if (declared !== pyodideVersion) {
  throw new Error(`src/sandbox/sandbox.ts says Pyodide ${declared}, but ${pyodideVersion} is installed: make them match, or its packages come from the wrong CDN folder.`);
}
const pyodideBase = `/pyodide/v${pyodideVersion}/`;
const MIME: Record<string, string> = { '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.zip': 'application/zip', '.json': 'application/json' };

function pyodideCore(): Plugin {
  return {
    name: 'cascade-pyodide-core',
    configureServer(server) {
      server.middlewares.use(pyodideBase, (req, res, next) => {
        const name = (req.url ?? '').split('?')[0]!.replace(/^\//, '');
        if (!PYODIDE_FILES.includes(name)) return next();
        res.setHeader('Content-Type', MIME[path.extname(name)] ?? 'application/octet-stream');
        fs.createReadStream(path.join(pyodideDir, name)).pipe(res);
      });
    },
    generateBundle() {
      for (const name of PYODIDE_FILES) {
        this.emitFile({ type: 'asset', fileName: `${pyodideBase.slice(1)}${name}`, source: fs.readFileSync(path.join(pyodideDir, name)) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), pyodideCore()],
  worker: { format: 'es' },
  resolve: {
    alias: { '@cascade/documents': documents, '@cascade/markdown': markdown },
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
