// ─────────────────────────────────────────────
//  Cascade AI — dictation in the terminal
// ─────────────────────────────────────────────

import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Dictation } from '../../core/speech/dictation.js';
import { createSpeechEngine, type SpeechEngine, type SpeechWorker } from '../../core/speech/engine.js';
import type { WorkerReply } from '../../core/speech/serve.js';
import { downloadSpeechModel, isSpeechModelHere, removeSpeechModel } from './model-files.js';
import { recordMicrophone } from './record.js';

/** The speech process, seen as the worker the engine expects. */
function forkSpeechWorker(): SpeechWorker {
  const file = fileURLToPath(new URL('./speech-worker.js', import.meta.url));
  if (!existsSync(file)) throw new Error('This copy of Cascade was built without dictation.');
  const child = fork(file, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] });
  const worker: SpeechWorker = {
    onmessage: null,
    onerror: null,
    postMessage: (request) => { child.send(request, (e) => { if (e) worker.onerror?.(); }); },
    terminate() {
      worker.onerror = null;
      child.kill();
    },
  };
  child.on('message', (data) => worker.onmessage?.({ data: data as WorkerReply }));
  child.on('error', () => worker.onerror?.());
  child.on('exit', () => worker.onerror?.());
  // It must not keep Cascade open once everything else is done.
  child.unref();
  child.channel?.unref();
  return worker;
}

function terminalEngine(): SpeechEngine {
  const engine = createSpeechEngine(forkSpeechWorker);
  let downloading: AbortController | null = null;
  return {
    ...engine,
    async download(onProgress) {
      const abort = downloading = new AbortController();
      let shown = -1;
      await downloadSpeechModel((share) => {
        // Every redraw is the whole screen: only when there is something new to read.
        const percent = Math.floor(share * 100);
        if (percent !== shown) { shown = percent; onProgress(share); }
      }, abort.signal);
    },
    stop() {
      downloading?.abort();
      downloading = null;
      engine.stop();
    },
  };
}

let shared: Dictation | null = null;
export function terminalDictation(): Dictation {
  shared ??= new Dictation({
    engine: terminalEngine(), record: recordMicrophone, isDownloaded: isSpeechModelHere, removeModel: removeSpeechModel,
  });
  return shared;
}
