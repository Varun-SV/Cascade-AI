// The worker's side of engine.ts: the model, loaded once and asked one thing at a time.

import { transcribe, type SpeechRuntime } from './recognizer.js';

export type WorkerRequest =
  | { id: number; type: 'download' }
  | { id: number; type: 'load' }
  | { id: number; type: 'transcribe'; samples: Float32Array };
export type WorkerReply =
  | { id: number; type: 'progress'; share: number }
  | { id: number; type: 'done'; text?: string }
  | { id: number; type: 'failed'; message: string };

export interface SpeechWorkerDeps {
  create: () => Promise<SpeechRuntime>;
  download: (onProgress: (share: number) => void) => Promise<void>;
  reply: (message: WorkerReply) => void;
}

/** What to do with each request. */
export function serveSpeech({ create, download, reply }: SpeechWorkerDeps): (request: WorkerRequest) => void {
  let runtime: Promise<SpeechRuntime> | null = null;
  const load = () => {
    runtime ??= create().catch((e: unknown) => { runtime = null; throw e; });
    return runtime;
  };
  const handle = async (request: WorkerRequest): Promise<void> => {
    const { id } = request;
    const progress = (share: number) => reply({ id, type: 'progress', share });
    try {
      if (request.type === 'download') {
        await download(progress);
        reply({ id, type: 'done' });
      } else if (request.type === 'load') {
        await load();
        reply({ id, type: 'done' });
      } else {
        const text = await transcribe(await load(), request.samples, { onProgress: (_text, share) => progress(share) });
        reply({ id, type: 'done', text });
      }
    } catch (e) {
      reply({ id, type: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  };
  // One at a time: a session cannot run twice at once, and a dictation that was cancelled may
  // still be read when the next one starts.
  let queue = Promise.resolve();
  return (request) => { queue = queue.then(() => handle(request)); };
}
