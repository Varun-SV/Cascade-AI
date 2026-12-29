import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserSandbox } from './sandbox';
import { MAX_SANDBOXES, adoptRunSandbox, holdSandbox, keptFilesOf, ownedSandbox, resetSandboxesForTest, sandboxesInApp } from './tab';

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

describe('a sandbox a run is using', () => {
  it('is never closed to make room: under cache pressure the idle ones go, and it goes only once its run lets go', () => {
    const busy = ownedSandbox('python', { chat: 'long-chat' })!;
    const release = holdSandbox(busy);
    // Other chats run in sequence while the long one is still open.
    for (let i = 0; i < MAX_SANDBOXES + 2; i++) ownedSandbox('python', { chat: `other-${i}` });
    expect(made[0]!.dispose).not.toHaveBeenCalled();
    expect(ownedSandbox('python', { chat: 'long-chat' }, false)).toBe(busy);
    // Its run ends; it is now the least recently used idle one beyond the cap... once others push it out.
    release();
    for (let i = 0; i < MAX_SANDBOXES; i++) ownedSandbox('python', { chat: `later-${i}` });
    expect(made[0]!.dispose).toHaveBeenCalled();
  });

  it('keeps the tab over the cap while every sandbox is in use, and trims back when runs end', () => {
    const releases = Array.from({ length: MAX_SANDBOXES + 1 }, (_, i) => holdSandbox(ownedSandbox('python', { chat: `c${i}` })!));
    expect(made.every((s) => !s.dispose.mock.calls.length)).toBe(true);
    releases[0]!();
    expect(made[0]!.dispose).toHaveBeenCalled();
    expect(made.slice(1).every((s) => !s.dispose.mock.calls.length)).toBe(true);
  });

  it('replaced while in use (a first turn adopted into a chat that had one), it is closed when its run lets go', () => {
    const old = ownedSandbox('python', { chat: 'conv-a' })!;
    const release = holdSandbox(old);
    ownedSandbox('python', { run: 'r1' });
    adoptRunSandbox('r1', 'conv-a');
    expect(made[0]!.dispose).not.toHaveBeenCalled();
    release();
    expect(made[0]!.dispose).toHaveBeenCalled();
  });
});

describe('the sandbox a run just asked for', () => {
  it('is not closed to make room even when every other one is in use', () => {
    for (let i = 0; i < MAX_SANDBOXES; i++) holdSandbox(ownedSandbox('python', { chat: `busy-${i}` })!);
    const fresh = ownedSandbox('python', { chat: 'new-chat' })!;
    expect((fresh as unknown as { dispose: ReturnType<typeof vi.fn> }).dispose).not.toHaveBeenCalled();
    expect(ownedSandbox('python', { chat: 'new-chat' }, false)).toBe(fresh);
  });
});

describe('a chat with both runtimes', () => {
  it('keeps a Python sandbox and a Linux VM apart, each handed over from the first turn', () => {
    const py = ownedSandbox('python', { run: 'r1' });
    const vm = ownedSandbox('linux', { run: 'r1' });
    expect(py).not.toBe(vm);
    adoptRunSandbox('r1', 'conv-a');
    expect(ownedSandbox('python', { chat: 'conv-a' }, false)).toBe(py);
    expect(ownedSandbox('linux', { chat: 'conv-a' }, false)).toBe(vm);
  });

  it('keeps at most one idle Linux VM, without touching the Python sandboxes', () => {
    const vmA = ownedSandbox('linux', { chat: 'a' });
    ownedSandbox('python', { chat: 'a' });
    const vmB = ownedSandbox('linux', { chat: 'b' });
    expect(ownedSandbox('linux', { chat: 'a' }, false)).toBeNull();
    expect(ownedSandbox('linux', { chat: 'b' }, false)).toBe(vmB);
    expect(ownedSandbox('python', { chat: 'a' }, false)).not.toBeNull();
    expect(vmA).not.toBe(vmB);
  });
});

describe('in the desktop app, where files stay until it is closed', () => {
  /** A Linux VM of which there can be only one, with files in memory. */
  const inMemory = () => {
    const disk = new Map<string, Uint8Array>();
    let status = 'idle';
    const vm = {
      runtime: 'linux', label: 'x', tools: [], get status() { return status; },
      boot: vi.fn(async () => { status = 'ready'; }),
      call: async (_: string, i: Record<string, string>) => {
        if (i['path'] === 'too-large.bin' && vms.length > 2) return { ok: false, error: 'too large' };
        disk.set(i['path']!, Uint8Array.from(atob(i['content']!), (c) => c.charCodeAt(0)));
        return { ok: true, output: '' };
      },
      files: async () => (status === 'ready' ? [...disk].map(([path, b]) => ({ path, size: b.length })) : []),
      // One of them takes the whole VM down with it.
      read: async (path: string) => { if (path === 'hangs') status = 'idle'; if (path === 'broken' || path === 'hangs') throw new Error('no'); if (status !== 'ready') throw new Error('it was started again, and is empty'); return disk.get(path)!; },
      onStatus: () => () => {}, dispose: vi.fn(() => { status = 'idle'; disk.clear(); }),
    };
    vms.push(vm as unknown as (typeof vms)[number]);
    return vm as unknown as BrowserSandbox;
  };
  let vms: Array<BrowserSandbox & { dispose: ReturnType<typeof vi.fn> }> = [];
  const write = (s: BrowserSandbox, path: string, text: string) => s.call('file_write', { path, content: btoa(text), encoding: 'base64' });
  const names = async (from: Pick<BrowserSandbox, 'files'> | null) => (await from?.files())?.map((f) => f.path);

  it('keeps those of a sandbox closed for another chat\'s, and puts them back when its chat goes on', async () => {
    vms = [];
    resetSandboxesForTest(inMemory);
    sandboxesInApp(null);
    const first = ownedSandbox('linux', { chat: 'a' })!;
    await first.boot();
    for (const [path, text] of [['out/sum.csv', '1234'], ['broken', 'x'], ['too-large.bin', 'many']] as const) await write(first, path, text);
    await ownedSandbox('linux', { chat: 'b' })!.boot();
    // Not there any more, but to be had: all that could be read.
    expect(ownedSandbox('linux', { chat: 'a' }, false)).toBeNull();
    expect(await names(keptFilesOf('linux', 'a'))).toEqual(['out/sum.csv', 'too-large.bin']);
    expect(new TextDecoder().decode(await keptFilesOf('linux', 'a')!.read('out/sum.csv'))).toBe('1234');
    expect(vms[0]!.dispose).toHaveBeenCalledOnce();
    expect(keptFilesOf('linux', 'b')).toBeNull();
    // Its next message finds them. What does not go in again stays where it can be saved.
    const again = ownedSandbox('linux', { chat: 'a' })!;
    expect(again).toBe(ownedSandbox('linux', { chat: 'a' }));
    await again.boot();
    expect([await names(again), await names(keptFilesOf('linux', 'a'))]).toEqual([['out/sum.csv'], ['too-large.bin']]);
    expect(new TextDecoder().decode(await again.read('out/sum.csv'))).toBe('1234');
  });

  it('says which files could not be kept, and takes the small ones before one that may bring it down', async () => {
    vms = [];
    resetSandboxesForTest(inMemory);
    sandboxesInApp(null);
    const first = ownedSandbox('linux', { chat: 'a' })!;
    await first.boot();
    for (const [path, text] of [['larger-still', 'x'.repeat(300)], ['hangs', 'x'.repeat(200)], ['broken', 'xy'], ['sum.csv', '1234']] as const) await write(first, path, text);
    await ownedSandbox('linux', { chat: 'b' })!.boot();
    const kept = keptFilesOf('linux', 'a')!;
    expect([await names(kept), await kept.lost!()]).toEqual([['sum.csv'], ['broken', 'hangs', 'larger-still']]);
    // Also when the chat has its sandbox again, where they are not.
    await ownedSandbox('linux', { chat: 'a' })!.boot();
    expect([await names(keptFilesOf('linux', 'a')), await keptFilesOf('linux', 'a')!.lost!()]).toEqual([[], ['broken', 'hangs', 'larger-still']]);
  });

  it('keeps the whole of a file that went back only in part, until there is a newer one', async () => {
    vms = [];
    // A write of the report breaks off in the middle, and what it left can't be deleted either.
    let breaks = true;
    resetSandboxesForTest(() => {
      const vm = inMemory();
      const { call } = vm;
      const second = vms.length > 1;
      return Object.assign(vm, { call: async (tool: string, i: Record<string, unknown>) => {
        if (tool === 'file_delete') return { ok: false, error: 'no' };
        if (!second || !breaks || i['path'] !== 'report.txt') return call(tool, i);
        await call(tool, { ...i, content: btoa('the wh') });
        return { ok: false, error: 'No space left on device' };
      } });
    });
    sandboxesInApp(null);
    const read = async () => new TextDecoder().decode(await keptFilesOf('linux', 'a')!.read('report.txt'));
    const makeRoom = async () => { await ownedSandbox('linux', { chat: 'b' })!.boot(); };
    const first = ownedSandbox('linux', { chat: 'a' })!;
    await first.boot();
    await write(first, 'report.txt', 'the whole report');
    await makeRoom();
    const again = ownedSandbox('linux', { chat: 'a' })!;
    await again.boot();
    expect(new TextDecoder().decode(await again.read('report.txt'))).toBe('the wh');
    await makeRoom();
    expect(await read()).toBe('the whole report');
    // The run wrote it anew this time: that is the one to keep.
    const third = ownedSandbox('linux', { chat: 'a' })!;
    await third.boot();
    breaks = false;
    await write(third, 'report.txt', 'another report');
    await makeRoom();
    expect([await read(), await keptFilesOf('linux', 'a')!.lost!()]).toEqual(['another report', []]);
  });

  it('keeps the older version of a file whose newer one can\'t be read, and says so', async () => {
    vms = [];
    resetSandboxesForTest(inMemory);
    sandboxesInApp(null);
    const first = ownedSandbox('linux', { chat: 'a' })!;
    await first.boot();
    await write(first, 'too-large.bin', 'old');
    await ownedSandbox('linux', { chat: 'b' })!.boot();
    // It does not go in again (the third VM refuses it), and what is made there under its name can't be read.
    const again = ownedSandbox('linux', { chat: 'a' })!;
    await again.boot();
    Object.assign(vms[2]!, { files: async () => [{ path: 'too-large.bin', size: 9 }], read: async () => { throw new Error('no'); } });
    await ownedSandbox('linux', { chat: 'b' })!.boot();
    const kept = keptFilesOf('linux', 'a')!;
    expect([new TextDecoder().decode(await kept.read('too-large.bin')), await kept.lost!()]).toEqual(['old', ['too-large.bin (an earlier version is kept)']]);
  });
});
