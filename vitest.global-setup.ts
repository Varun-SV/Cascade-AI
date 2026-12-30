// The WebAssembly sandbox runs agent-written tools on a worker thread, which
// loads its script with plain Node — Vitest's TypeScript transform does not
// reach it. From the source tree that script would be wasm-sandbox-worker.ts,
// which loads only where Node strips types itself. So, as the build writes
// dist/wasm-sandbox-worker.cjs beside the bundle, the suite writes the worker
// bundle beside its source (src/tools/sandbox/wasm-sandbox.ts looks there
// first), and removes it when the run ends.
//
// Two runs in one checkout (two shards at once, or a run beside a watch) share
// that file: it is put in place whole, and the last of them removes it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsup';

const dir = fileURLToPath(new URL('./src/tools/sandbox/', import.meta.url));
const bundle = `${dir}wasm-sandbox-worker.cjs`;
/** Each run that uses the bundle has a folder of its own beside it, named by its process: the runs share nothing else. */
const RUN = 'wasm-sandbox-worker.run-';
const mine = `${dir}${RUN}${process.pid}`;

export async function setup(): Promise<void> {
  fs.mkdirSync(mine, { recursive: true });
  await build({
    config: false,
    entry: { 'wasm-sandbox-worker': `${dir}wasm-sandbox-worker.ts` },
    outDir: mine,
    format: ['cjs'],
    platform: 'node',
    target: 'node20',
    noExternal: [/.*/],
    dts: false,
    clean: false,
    sourcemap: false,
    splitting: false,
    silent: true,
  });
  const built = path.join(mine, 'wasm-sandbox-worker.cjs');
  if (!fs.existsSync(built)) throw new Error(`the sandbox worker bundle was not written to ${built}`);
  fs.renameSync(built, bundle);
}

export function teardown(): void {
  fs.rmSync(mine, { recursive: true, force: true });
  const others = fs.readdirSync(dir).filter((name) => name.startsWith(RUN));
  if (others.some((name) => alive(Number(name.slice(RUN.length))))) return;
  // What is left is of runs that were killed.
  for (const name of others) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  fs.rmSync(bundle, { force: true });
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
