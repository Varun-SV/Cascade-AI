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
/** A folder for each run that uses the bundle, named by its process. */
const runs = `${dir}.runs`;
const mine = path.join(runs, String(process.pid));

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
  if (fs.readdirSync(runs).some((pid) => alive(Number(pid)))) return;
  fs.rmSync(bundle, { force: true });
  fs.rmSync(runs, { recursive: true, force: true });
}

/** A run that was killed leaves its folder behind, and is not waited for. */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
