// The web and desktop apps' dictation: the shared state machine on what a browser has.

import { Dictation } from '../dictation.js';
import { createSpeechEngine, type SpeechWorker } from '../engine.js';
import { startRecording } from './recorder.js';
import { isModelDownloaded, removeModel } from './store.js';

let shared: Dictation | null = null;
/** The page's dictation: there is one microphone, one download and one loaded model. */
export function pageDictation(): Dictation {
  if (!shared) {
    const engine = createSpeechEngine(
      () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }) as unknown as SpeechWorker,
    );
    shared = new Dictation({
      engine: {
        ...engine,
        download(onProgress) {
          // Ask the browser not to clear it out when space runs low. It may say no.
          void navigator.storage?.persist?.().catch(() => false);
          return engine.download(onProgress);
        },
      },
      record: startRecording, isDownloaded: isModelDownloaded, removeModel,
    });
  }
  return shared;
}
