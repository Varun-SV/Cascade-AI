import { describe, expect, it } from 'vitest';
import { KeptFiles } from './kept';
import type { BrowserSandbox } from './sandbox';

describe('the files of a closed sandbox', () => {
  it('are still known as the user\'s, also one that a run had moved', async () => {
    const closed = { status: 'ready', files: async () => [{ path: 'hero.png', size: 1 }], read: async () => new Uint8Array([1]), given: async () => new Map([['mark', 'attached/me.png']]), dispose: () => {} } as unknown as BrowserSandbox;
    const kept = new KeptFiles();
    kept.take('chat', closed);
    expect([...await kept.of('chat')!.given!()]).toEqual([['mark', 'attached/me.png']]);
    const next = { status: 'ready', boot: async () => {}, call: async () => ({ ok: true, output: '' }), given: async () => new Map([['new', 'attached/new.png']]) } as unknown as BrowserSandbox;
    const back = kept.into('chat', next);
    await back.boot();
    expect([...await back.given!()]).toEqual([['mark', 'attached/me.png'], ['new', 'attached/new.png']]);
  });
});
