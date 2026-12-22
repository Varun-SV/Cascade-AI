import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { SPEECH_MODEL, type SpeechModelFile } from '../model.js';
import { createSpeechEngine } from '../engine.js';
import { insertSpoken, intoBox } from '../insert.js';
import { recordingClock } from '../wording.js';
import { downloadModel, hasModelFiles, isModelDownloaded } from './store.js';
import { detectSpeechSupport } from './support.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('insertSpoken', () => {
  it('spaces the words from their neighbours', () => {
    expect(insertSpoken('', 0, 0, 'Hi.')).toEqual({ text: 'Hi.', caret: 3 });
    expect(insertSpoken('Fix', 3, 3, 'the bug')).toEqual({ text: 'Fix the bug', caret: 11 });
    expect(insertSpoken('Fix now', 3, 3, 'it')).toEqual({ text: 'Fix it now', caret: 6 });
    expect(insertSpoken('Fix, now', 3, 3, 'it').text).toBe('Fix it, now');
    expect(insertSpoken('Line\n', 5, 5, 'two').text).toBe('Line\ntwo');
  });
  it('replaces a selection', () => {
    expect(insertSpoken('Fix THIS now', 4, 8, 'that').text).toBe('Fix that now');
  });
});

describe('detectSpeechSupport', () => {
  const mediaDevices = { getUserMedia: () => {} };
  const on = (navigator: object, isSecureContext = true) => detectSpeechSupport({ isSecureContext, navigator: { mediaDevices, ...navigator } });
  it('is offered on a computer, with or without WebGPU', () => {
    expect(on({ gpu: {}, deviceMemory: 8 }).supported).toBe(true);
    expect(on({}).supported).toBe(true);
  });
  it('is not offered where it cannot work, and says why', () => {
    expect(on({}, false).reason).toContain('https://');
    expect(on({ mediaDevices: undefined }).supported).toBe(false);
    expect(on({ deviceMemory: 2 }).reason).toContain('4 GB');
    expect(on({ userAgent: 'Mozilla/5.0 (Linux; Android 16) Mobile' }).reason).toContain('keyboard');
    expect(on({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 5 }).supported).toBe(false);
    expect(on({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 }).supported).toBe(true);
  });
});

describe('downloadModel', () => {
  const content = new Map<string, Uint8Array<ArrayBuffer>>();
  /** Small files in place of the model's, and a cache in memory. */
  function stub() {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
    content.clear();
    for (const [name, file] of Object.entries(SPEECH_MODEL.files) as Array<[string, SpeechModelFile]>) {
      const bytes = new TextEncoder().encode(`the ${name} file`) as Uint8Array<ArrayBuffer>;
      content.set(SPEECH_MODEL.baseUrl + file.path, bytes);
      vi.spyOn(file, 'bytes', 'get').mockReturnValue(bytes.length);
      vi.spyOn(file, 'sha256', 'get').mockReturnValue(createHash('sha256').update(bytes).digest('hex'));
    }
    const kept = new Map<string, Response>();
    const cache = {
      match: async (url: string) => kept.get(url)?.clone(),
      put: async (url: string, res: Response) => { kept.set(url, res); },
      keys: async () => [...kept.keys()].map((url) => ({ url })),
      delete: async (req: { url: string }) => kept.delete(req.url),
    };
    vi.stubGlobal('caches', { open: async () => cache, has: async () => kept.size > 0 });
    return kept;
  }

  // The pinned sizes and hashes are plain properties; make them something a spy can stand in for.
  for (const file of Object.values(SPEECH_MODEL.files) as SpeechModelFile[]) {
    for (const key of ['bytes', 'sha256'] as const) {
      const value = file[key];
      Object.defineProperty(file, key, { get: () => value, configurable: true });
    }
  }

  it('keeps every file, and drops those of an older version', async () => {
    const kept = stub();
    kept.set('https://huggingface.co/old/model', new Response('old'));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(content.get(url))));
    expect(await isModelDownloaded()).toBe(false);
    await downloadModel(() => {});
    expect(await isModelDownloaded()).toBe(true);
    expect([...kept.keys()].sort()).toEqual([...content.keys()].sort());
  });

  it('knows of the part that came before a download was given up', async () => {
    stub();
    expect(await hasModelFiles()).toBe(false);
    const last = Object.values(SPEECH_MODEL.files).at(-1)!;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url.endsWith(last.path) ? content.get(url)!.map(() => 0) : content.get(url))));
    await expect(downloadModel(() => {})).rejects.toThrow('damaged');
    expect(await isModelDownloaded()).toBe(false);
    expect(await hasModelFiles()).toBe(true);
  });

  it('goes on from where a dropped connection left off', async () => {
    const kept = stub();
    const ranges: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { headers?: { Range?: string } }) => {
      const all = content.get(url)!;
      const range = init.headers?.Range;
      if (range) { ranges.push(range); return new Response(all.slice(Number(/\d+/.exec(range)![0])), { status: 206 }); }
      return new Response(all.slice(0, 5)); // cut off
    }));
    await downloadModel(() => {});
    expect(ranges).toEqual(Array(4).fill('bytes=5-'));
    expect(new Uint8Array(await kept.get(SPEECH_MODEL.baseUrl + 'vocab.txt')!.arrayBuffer())).toEqual(content.get(SPEECH_MODEL.baseUrl + 'vocab.txt'));
  });

  it('gives up on a server that starts over and stops at the same place every time', async () => {
    vi.useFakeTimers();
    stub();
    const fetching = vi.fn(async (url: string) => new Response(content.get(url)!.slice(0, 5)));
    vi.stubGlobal('fetch', fetching);
    const failed = expect(downloadModel(() => {})).rejects.toThrow(/could not be downloaded/);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetching.mock.calls.length).toBeLessThan(10);
    await failed;
  });

  it('never keeps a file that is not the one it asked for', async () => {
    const kept = stub();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(content.get(url)!.map((b) => b ^ 1) as Uint8Array<ArrayBuffer>)));
    await expect(downloadModel(() => {})).rejects.toThrow(/damaged/);
    expect(kept.size).toBe(0);
  });
});

describe('createSpeechEngine', () => {
  class FakeWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: Array<{ id: number; type: string }> = [];
    terminate = vi.fn();
    postMessage(m: { id: number; type: string }) { this.sent.push(m); }
  }
  function setup() {
    const workers: FakeWorker[] = [];
    const engine = createSpeechEngine(() => { const w = new FakeWorker(); workers.push(w); return w as unknown as Worker; });
    return { workers, engine };
  }

  it('matches each answer to its question', async () => {
    const { workers, engine } = setup();
    const shares: number[] = [];
    const loading = engine.load();
    const text = engine.transcribe(new Float32Array(1), (s) => shares.push(s));
    const [load, ask] = workers[0]!.sent;
    workers[0]!.onmessage!({ data: { id: ask!.id, type: 'progress', share: 0.5 } });
    workers[0]!.onmessage!({ data: { id: ask!.id, type: 'done', text: 'hi' } });
    workers[0]!.onmessage!({ data: { id: load!.id, type: 'failed', message: 'no memory' } });
    await expect(text).resolves.toBe('hi');
    await expect(loading).rejects.toThrow('no memory');
    expect(shares).toEqual([0.5]);
    expect(workers).toHaveLength(1);
  });

  it('gives the memory back when unused, and starts again when needed', async () => {
    vi.useFakeTimers();
    const { workers, engine } = setup();
    const loading = engine.load();
    workers[0]!.onmessage!({ data: { id: workers[0]!.sent[0]!.id, type: 'done' } });
    await loading;
    vi.advanceTimersByTime(10 * 60_000);
    expect(workers[0]!.terminate).toHaveBeenCalled();
    engine.load().catch(() => {});
    expect(workers).toHaveLength(2);
  });

  it('does not leave anyone waiting when the worker dies', async () => {
    const { workers, engine } = setup();
    const text = engine.transcribe(new Float32Array(1), () => {});
    workers[0]!.onerror!();
    await expect(text).rejects.toThrow(/stopped working/);
  });
});

describe('intoBox', () => {
  const setup = () => {
    let text = 'Fix now';
    let caret: number | undefined;
    const target = intoBox({ read: () => ({ text, start: 3, end: 3 }), write: (t, c) => { text = t; caret = c; } });
    target.begin();
    return { target, text: () => text, caret: () => caret };
  };

  it('replaces the words it wrote before rather than adding to them', () => {
    const t = setup();
    t.target.words('the bag');
    t.target.words('the bug');
    expect(t.text()).toBe('Fix the bug now');
    expect(t.caret()).toBeUndefined(); // the cursor is left alone until the words are final
    t.target.end(true);
    expect(t.caret()).toBe('Fix the bug'.length);
  });

  it('puts the box back as it was when dropped', () => {
    const t = setup();
    t.target.words('the bug');
    t.target.end(false);
    expect(t.text()).toBe('Fix now');
  });
});

it('counts up while recording, and says how long is left near the limit', () => {
  expect(recordingClock(65_000)).toBe('1:05');
  expect(recordingClock(8 * 60_000)).toBe('8:00');
  expect(recordingClock(9 * 60_000 + 15_000)).toBe('0:45 left');
});
