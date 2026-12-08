import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserSandbox } from './sandbox';
import { MAX_SANDBOXES, adoptRunSandbox, ownedSandbox, resetSandboxesForTest } from './tab';

let made: Array<BrowserSandbox & { dispose: ReturnType<typeof vi.fn> }> = [];
beforeEach(() => {
  // jsdom has no Worker; the sandboxes here are fakes, so a stand-in will do.
  vi.stubGlobal('Worker', class {});
  made = [];
  resetSandboxesForTest(() => {
    const s = { runtime: 'python', dispose: vi.fn() } as unknown as BrowserSandbox & { dispose: ReturnType<typeof vi.fn> };
    made.push(s);
    return s;
  });
});

describe('one sandbox per chat', () => {
  it('gives each chat its own sandbox, and the same one to its later runs', () => {
    const a = ownedSandbox('python', { chat: 'conv-a', run: 'r1' });
    const b = ownedSandbox('python', { chat: 'conv-b', run: 'r2' });
    expect(a).not.toBe(b);
    expect(ownedSandbox('python', { chat: 'conv-a', run: 'r3' })).toBe(a);
  });

  it('keeps a first turn\'s sandbox under its run, and hands it to the chat once the run is named', () => {
    const first = ownedSandbox('python', { run: 'r1' });
    adoptRunSandbox('r1', 'conv-new');
    expect(ownedSandbox('python', { chat: 'conv-new', run: 'r2' })).toBe(first);
    // Another new chat's first turn starts empty.
    expect(ownedSandbox('python', { run: 'r9' })).not.toBe(first);
  });

  it('binds a delayed first-turn open to the run that started it, whatever chat is on screen by then', () => {
    // The user is in chat B, starts a new chat, and goes back to B before the first turn's open arrives.
    const b = ownedSandbox('python', { chat: 'conv-b', run: 'rb' })!;
    const firstTurn = ownedSandbox('python', { run: 'r-new' })!; // the open names no chat, only its run
    expect(firstTurn).not.toBe(b);
    // A later run in B still gets B's sandbox, not the first turn's.
    expect(ownedSandbox('python', { chat: 'conv-b', run: 'rb2' })).toBe(b);
    // The first turn is named: its files follow it, and B's stay B's.
    adoptRunSandbox('r-new', 'conv-new');
    expect(ownedSandbox('python', { chat: 'conv-new', run: 'r-new2' })).toBe(firstTurn);
    expect(ownedSandbox('python', { chat: 'conv-b', run: 'rb3' })).toBe(b);
  });

  it('shows a first turn\'s files while it runs: the run card looks up by run before the chat has an id', () => {
    const first = ownedSandbox('python', { run: 'r1' });
    expect(ownedSandbox('python', { chat: undefined, run: 'r1' }, false)).toBe(first);
  });

  it('keeps at most a few, closing the least recently used', () => {
    ownedSandbox('python', { chat: 'c0' });
    for (let i = 1; i <= MAX_SANDBOXES; i++) ownedSandbox('python', { chat: `c${i}` });
    expect(made[0]!.dispose).toHaveBeenCalled();
    expect(ownedSandbox('python', { chat: 'c0' }, false)).toBeNull();
  });

  it('only looks, without making one, when asked not to create; and makes none with no owner', () => {
    expect(ownedSandbox('python', { chat: 'conv-x' }, false)).toBeNull();
    expect(ownedSandbox('python', {})).toBeNull();
    expect(made).toHaveLength(0);
  });
});
