// The Python sandbox's runner (runner/): a page served on a site of its own by the
// server (cloud/server/src/runner.ts), built into dist-runner/.
//
// Everything Python needs is in that build, served from the runner's own origin, so its
// CSP can deny every other host:
//   - Pyodide's core, from the installed `pyodide` package;
//   - a curated set of packages (APPROVED_PACKAGES and what they depend on), each file
//     checked against the sha256 in that package's pyodide-lock.json before it is kept;
//   - a trimmed pyodide-lock.json naming only those, so Pyodide loads nothing else and
//     checks each file's sha256 again as it loads it.
// There is no package proxy and no fetch of anything else at run time.
//
// The package files are downloaded once from Pyodide's release on jsDelivr (the same
// version) and cached in node_modules/.cache. CASCADE_PYODIDE_PACKAGES_DIR names a
// folder that already holds them (an offline build); CASCADE_PYODIDE_PACKAGES=off builds
// the core alone, with no packages.

import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const pyodideDir = path.dirname(createRequire(import.meta.url).resolve('pyodide/pyodide.mjs'));
const pyodideVersion = (JSON.parse(fs.readFileSync(path.join(pyodideDir, 'package.json'), 'utf8')) as { version: string }).version;
const declared = /PYODIDE_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(here, 'src/sandbox/pyodideVersion.ts'), 'utf8'))?.[1];
if (declared !== pyodideVersion) {
  throw new Error(`src/sandbox/pyodideVersion.ts says Pyodide ${declared}, but ${pyodideVersion} is installed: make them match.`);
}

const CORE_FILES = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip'];
/** The packages the sandbox offers (lock names); their dependencies come with them. */
export const APPROVED_PACKAGES = ['numpy', 'pandas', 'scipy', 'matplotlib', 'pillow', 'scikit-learn'];
const CDN = `https://cdn.jsdelivr.net/pyodide/v${pyodideVersion}/full/`;

interface LockPackage { name: string; file_name: string; sha256: string; depends: string[]; package_type?: string }
interface Lock { info: unknown; packages: Record<string, LockPackage>; [k: string]: unknown }

/** `names` and everything they depend on, by lock key. Throws on a name the lock does not have. */
export function packageClosure(lock: Lock, names: readonly string[]): string[] {
  const seen = new Set<string>();
  const visit = (key: string) => {
    const k = key.toLowerCase();
    if (seen.has(k)) return;
    const pkg = lock.packages[k];
    if (!pkg) throw new Error(`Pyodide ${pyodideVersion} has no package "${key}".`);
    seen.add(k);
    for (const d of pkg.depends) visit(d);
  };
  for (const n of names) visit(n);
  return [...seen].sort();
}

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function packageFile(pkg: LockPackage, cacheDir: string, offlineDir: string | undefined): Promise<Buffer> {
  if (!/^[A-Za-z0-9_.+-]+$/.test(pkg.file_name)) throw new Error(`Unexpected file name in Pyodide's lock: ${pkg.file_name}`);
  const fromDir = offlineDir ?? cacheDir;
  const local = path.join(fromDir, pkg.file_name);
  if (fs.existsSync(local)) {
    const b = fs.readFileSync(local);
    if (sha256(b) === pkg.sha256) return b;
    if (offlineDir) throw new Error(`${local} does not match the sha256 in Pyodide's lock.`);
  } else if (offlineDir) {
    throw new Error(`${pkg.file_name} is not in CASCADE_PYODIDE_PACKAGES_DIR (${offlineDir}).`);
  }
  const res = await fetch(`${CDN}${pkg.file_name}`);
  if (!res.ok) throw new Error(`Could not download ${pkg.file_name}: HTTP ${res.status}`);
  const b = Buffer.from(await res.arrayBuffer());
  if (sha256(b) !== pkg.sha256) throw new Error(`${pkg.file_name} from ${CDN} does not match the sha256 in Pyodide's lock: refusing it.`);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(local, b);
  return b;
}

/** Files that shrink when compressed (the wheels and the stdlib are zip files already). */
const COMPRESSIBLE = /\.(wasm|mjs|js|json)$/;

/**
 * Brotli and gzip copies beside a file, sent by the server to a browser that accepts them
 * (runner.ts): the runner's WebAssembly goes from 9.6 MB to 2.7 MB per first download.
 */
function compressedCopies(fileName: string, source: Buffer | string): Array<{ fileName: string; source: Buffer }> {
  if (!COMPRESSIBLE.test(fileName)) return [];
  const buf = Buffer.isBuffer(source) ? source : Buffer.from(source);
  return [
    { fileName: `${fileName}.br`, source: zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }) },
    { fileName: `${fileName}.gz`, source: zlib.gzipSync(buf, { level: 9 }) },
  ];
}

function pyodideRunnerFiles(compress: boolean): Plugin {
  const base = `pyodide/v${pyodideVersion}/`;
  return {
    name: 'cascade-pyodide-runner-files',
    apply: 'build',
    async generateBundle() {
      const emit = (fileName: string, source: Buffer | string) => {
        this.emitFile({ type: 'asset', fileName, source });
        if (compress) for (const c of compressedCopies(fileName, source)) this.emitFile({ type: 'asset', ...c });
      };
      for (const name of CORE_FILES) emit(`${base}${name}`, fs.readFileSync(path.join(pyodideDir, name)));
      const lock = JSON.parse(fs.readFileSync(path.join(pyodideDir, 'pyodide-lock.json'), 'utf8')) as Lock;
      const off = ['0', 'false', 'off', 'no'].includes((process.env.CASCADE_PYODIDE_PACKAGES ?? '').trim().toLowerCase());
      const keys = off ? [] : packageClosure(lock, APPROVED_PACKAGES);
      const cacheDir = path.join(here, 'node_modules/.cache/cascade-pyodide-packages', pyodideVersion);
      const offlineDir = process.env.CASCADE_PYODIDE_PACKAGES_DIR?.trim() || undefined;
      const kept: Record<string, LockPackage> = {};
      for (const key of keys) {
        const pkg = lock.packages[key]!;
        emit(`${base}${pkg.file_name}`, await packageFile(pkg, cacheDir, offlineDir));
        kept[key] = pkg;
      }
      emit(`${base}pyodide-lock.json`, JSON.stringify({ ...lock, packages: kept }));
    },
  };
}

/** The runner's build: the website serves compressed copies beside the files, the desktop app has them on disk. */
export const runnerConfig = ({ outDir, compress }: { outDir: string; compress: boolean }) => defineConfig({
  root: path.join(here, 'runner'),
  base: '/',
  publicDir: false,
  plugins: [pyodideRunnerFiles(compress)],
  worker: { format: 'es' },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    // Nothing inlined as a data: URL: the runner's CSP allows its own files only.
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: { input: path.join(here, 'runner/runner.html') },
  },
});

export default runnerConfig({ outDir: path.join(here, 'dist-runner'), compress: true });
