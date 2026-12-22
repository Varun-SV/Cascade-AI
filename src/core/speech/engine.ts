// The app's side of the speech worker, which keeps the model off the thread that draws.

import type { WorkerReply, WorkerRequest } from './serve.js';

/** A web worker, or a process standing in for one. */
export interface SpeechWorker {
  postMessage(request: WorkerRequest): void;
  terminate(): void;
  onmessage: ((event: { data: WorkerReply }) => void) | null;
  /** It died. */
  onerror: (() => void) | null;
}

/** What dictation needs of the model; the tests stand in for it. */
export interface SpeechEngine {
  download(onProgress: (share: number) => void): Promise<void>;
  load(): Promise<void>;
  transcribe(samples: Float32Array, onProgress: (share: number) => void): Promise<string>;
  /** Stops whatever is going on and gives back the memory. The next call starts afresh. */
  stop(): void;
}

/** The loaded model holds several hundred MB: let go of it when nobody has spoken for a while. */
const IDLE_MS = 5 * 60_000;

type Request = WorkerRequest extends infer R ? R extends { id: number } ? Omit<R, 'id'> : never : never;
interface Waiting { resolve: (text?: string) => void; reject: (e: Error) => void; onProgress?: (share: number) => void }

export function createSpeechEngine(spawn: () => SpeechWorker): SpeechEngine {
  let worker: SpeechWorker | null = null;
  let nextId = 1;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Map<number, Waiting>();

  const stop = (reason = 'Stopped.') => {
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    const left = [...waiting.values()];
    waiting.clear();
    for (const w of left) w.reject(new Error(reason));
  };

  const call = (request: Request, onProgress?: (share: number) => void) => new Promise<string | undefined>((resolve, reject) => {
    clearTimeout(idle);
    if (!worker) {
      worker = spawn();
      worker.onmessage = ({ data }) => {
        const w = waiting.get(data.id);
        if (!w) return;
        if (data.type === 'progress') { w.onProgress?.(data.share); return; }
        waiting.delete(data.id);
        if (waiting.size === 0) {
          idle = setTimeout(() => stop(), IDLE_MS);
          // In the terminal, it must not keep Cascade open.
          (idle as { unref?: () => void }).unref?.();
        }
        if (data.type === 'done') w.resolve(data.text);
        else w.reject(new Error(data.message));
      };
      worker.onerror = () => stop('The speech model stopped working. This device may be out of memory.');
    }
    const id = nextId++;
    waiting.set(id, { resolve, reject, ...(onProgress ? { onProgress } : {}) });
    worker.postMessage({ ...request, id });
  });

  return {
    download: async (onProgress) => { await call({ type: 'download' }, onProgress); },
    load: async () => { await call({ type: 'load' }); },
    transcribe: async (samples, onProgress) => (await call({ type: 'transcribe', samples }, onProgress)) ?? '',
    stop: () => stop(),
  };
}
