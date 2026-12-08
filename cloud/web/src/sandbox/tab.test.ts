import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserSandbox } from './sandbox';
import { MAX_SANDBOXES, adoptNewChatSandbox, chatSandbox, dropNewChatSandbox, resetSandboxesForTest } from './tab';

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
    const a = chatSandbox('python', 'conv-a');
    const b = chatSandbox('python', 'conv-b');
    expect(a).not.toBe(b);
    expect(chatSandbox('python', 'conv-a')).toBe(a);
  });

  it('hands a new chat\'s sandbox to the chat once it has an id: its files follow it, and nobody else\'s', () => {
    const fresh = chatSandbox('python', undefined);
    adoptNewChatSandbox('conv-new');
    expect(chatSandbox('python', 'conv-new')).toBe(fresh);
    // The next new chat starts empty.
    expect(chatSandbox('python', undefined)).not.toBe(fresh);
  });

  it('drops a new chat\'s sandbox that never got an id when the user starts another', () => {
    const orphan = chatSandbox('python', undefined)!;
    dropNewChatSandbox();
    expect(made[0]!.dispose).toHaveBeenCalled();
    expect(chatSandbox('python', undefined)).not.toBe(orphan);
  });

  it('keeps at most a few, closing the least recently used', () => {
    const first = chatSandbox('python', 'c0');
    for (let i = 1; i <= MAX_SANDBOXES; i++) chatSandbox('python', `c${i}`);
    expect(made[0]!.dispose).toHaveBeenCalled();
    expect(chatSandbox('python', 'c0', false)).toBeNull();
    expect(first).toBe(made[0]);
  });

  it('only looks, without making one, when asked not to create', () => {
    expect(chatSandbox('python', 'conv-x', false)).toBeNull();
    expect(made).toHaveLength(0);
  });
});
