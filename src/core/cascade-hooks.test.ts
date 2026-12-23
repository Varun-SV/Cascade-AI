import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cascade } from './cascade.js';
import { validateConfig } from '../config/validate.js';
import type { CascadeRunOptions, CascadeRunResult, HooksConfig } from '../types.js';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function setup(hooks: HooksConfig) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-task-hooks-')));
  made.push(dir);
  const cascade = new Cascade(validateConfig({ hooks }), dir);
  const runTask = vi.fn(async (_: CascadeRunOptions) => ({ output: 'done' }) as CascadeRunResult);
  (cascade as unknown as { runTask: typeof runTask }).runTask = runTask;
  return { cascade, runTask, read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8') };
}

describe.skipIf(process.platform === 'win32')('hooks around a task', () => {
  it('gives the task what the one before it prints, and tells the one after it how it went', async () => {
    const t = setup({ preTask: [{ command: 'echo "On branch main"' }], postTask: [{ command: 'printf "%s %s" "$CASCADE_STATUS" "$CASCADE_OUTPUT" > after' }] });
    expect((await t.cascade.run({ prompt: 'fix it' })).output).toBe('done');
    expect(t.runTask.mock.calls[0]![0]).toMatchObject({ prompt: 'fix it\n\n[Added by the user\'s preTask hook]\nOn branch main', routingPrompt: 'fix it' });
    expect(t.read('after')).toBe('completed done');
  });

  it('does not start a task the one before it refuses', async () => {
    const t = setup({ preTask: [{ name: 'hours', command: 'echo "outside working hours"; exit 3' }] });
    await expect(t.cascade.run({ prompt: 'x' })).rejects.toThrow('This task was not started: your preTask hook "hours" exited with 3: outside working hours');
    expect(t.runTask).not.toHaveBeenCalled();
  });

  it('keeps the task\'s own ending, whatever the one after it does', async () => {
    const t = setup({ postTask: [{ command: 'printf "%s" "$CASCADE_STATUS" > after; exit 1' }] });
    expect((await t.cascade.run({ prompt: 'x' })).output).toBe('done');
    t.runTask.mockRejectedValueOnce(new Error('no model'));
    await expect(t.cascade.run({ prompt: 'x' })).rejects.toThrow('no model');
    expect(t.read('after')).toBe('failed');
  });
});
