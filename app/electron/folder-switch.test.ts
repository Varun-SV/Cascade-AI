import { describe, expect, it } from 'vitest';
import { createFolderSwitch } from './folder-switch.js';

function app(over: { load?: (folder: string) => Promise<string>; problem?: (folder: string) => string | null } = {}) {
  let inUse = '/a';
  const used: string[] = [];
  const open = createFolderSwitch<string>({
    inUse: () => inUse,
    load: over.load ?? (async (folder) => `settings of ${folder}`),
    use: (folder, settings) => { inUse = folder; used.push(settings); },
  }, over.problem ?? (() => null));
  return { open, used, inUse: () => inUse };
}

describe('opening another folder', () => {
  it('goes to work there by its own settings', async () => {
    const { open, used, inUse } = app();
    expect(await open('/b')).toEqual({ ok: true });
    expect([inUse(), used]).toEqual(['/b', ['settings of /b']]);
  });

  it('does nothing for the one that is open', async () => {
    const { open, used } = app();
    expect(await open('/a')).toEqual({ ok: true });
    expect(used).toEqual([]);
  });

  it('stays where it was, and says why, when that one is gone or its settings do not load', async () => {
    const gone = app({ problem: () => 'The folder /b is not there.' });
    expect(await gone.open('/b')).toEqual({ ok: false, error: 'The folder /b is not there.' });
    const broken = app({ load: async (f) => { if (f === '/b') throw new Error('Unexpected token'); return f; } });
    const result = await broken.open('/b');
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/stays in the folder it was in: Unexpected token/) });
    expect([gone.inUse(), broken.inUse(), broken.used]).toEqual(['/a', '/a', []]);
    expect(await broken.open('/c')).toEqual({ ok: true }); // and the next one opens
  });

  it('ends in the last one chosen, however long the one before takes to load', async () => {
    let slow!: () => void;
    const waits = new Promise<void>((r) => { slow = r; });
    const { open, inUse } = app({ load: async (f) => { if (f === '/b') await waits; return f; } });
    const both = [open('/b'), open('/c')];
    slow();
    await Promise.all(both);
    expect(inUse()).toBe('/c');
  });
});
