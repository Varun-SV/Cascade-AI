// A long answer piped from `cascade run` must arrive whole. process.exit()
// does not wait for a pipe: a child process here writes a large answer to a
// pipe the parent reads slowly, then ends through exitWhenFlushed.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const tsx = path.resolve(here, '../../node_modules/.bin/tsx');

describe('exitWhenFlushed', () => {
  it('a 4 MB answer written to a slow pipe arrives whole, with the exit code', async () => {
    const script = `
      import { exitWhenFlushed } from ${JSON.stringify(path.join(here, 'headless.ts'))};
      const line = 'x'.repeat(1023) + '\\n';
      process.stdout.write(line.repeat(4096));
      process.stdout.write('END\\n');
      exitWhenFlushed(3);
    `;
    const child = spawn(tsx, ['--eval', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.pause();
    let bytes = 0;
    let tail = '';
    // Read slowly: the child's writes back up, as into a busy `jq`.
    await new Promise((r) => setTimeout(r, 300));
    child.stdout.on('data', (b: Buffer) => { bytes += b.length; tail = (tail + b.toString()).slice(-8); });
    child.stdout.resume();
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(code).toBe(3);
    expect(bytes).toBe(4096 * 1024 + 4);
    expect(tail.endsWith('END\n')).toBe(true);
  }, 30_000);
});
