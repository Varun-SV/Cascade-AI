// ─────────────────────────────────────────────
//  Cascade AI — dictation in the terminal
// ─────────────────────────────────────────────

import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SPEECH_MODEL, SPEECH_MODEL_BYTES } from '../../core/speech/model.js';
import type { SpeechAnswer } from './speech-worker.js';

export { downloadSpeechModel, isSpeechModelHere, removeSpeechModel } from './model-files.js';
export { recordMicrophone, type MicRecording } from './record.js';

export const MODEL_SIZE = `${Math.round(SPEECH_MODEL_BYTES / 1_000_000)} MB`;
export const ABOUT_MODEL =
  `Your voice is turned into text on this computer and never uploaded. That takes a speech model, ${SPEECH_MODEL.name}, `
  + `downloaded once from Hugging Face (${MODEL_SIZE}). It understands English and 24 other European languages.`;
export const NOTHING_HEARD = 'Nothing was heard. Check that the right microphone is chosen and not muted.';
/** A forgotten microphone does not record for ever. */
export const MAX_RECORDING_MS = 10 * 60_000;
/** The loaded model holds about a gigabyte: let go of it when nobody has spoken for a while. */
const IDLE_MS = 5 * 60_000;

const workerPath = () => fileURLToPath(new URL('./speech-worker.js', import.meta.url));

export class SpeechProcess {
  private child: ChildProcess | null = null;
  private idle: NodeJS.Timeout | undefined;

  constructor(private readonly start: () => ChildProcess = () => {
    if (!existsSync(workerPath())) throw new Error('This copy of Cascade was built without dictation.');
    return fork(workerPath(), [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] });
  }) {}

  /** Starts loading the model, so that it is ready when the user stops talking. */
  warm(): void {
    if (!this.child) this.running().send('load');
  }

  async transcribe(samples: Float32Array): Promise<string> {
    clearTimeout(this.idle);
    const child = this.running();
    const answer = await new Promise<SpeechAnswer>((resolve) => {
      const settle = (a: SpeechAnswer) => {
        child.off('message', settle);
        child.off('exit', died);
        resolve(a);
      };
      const died = () => settle({ error: 'The speech model stopped working. This computer may be out of memory.' });
      child.on('message', settle);
      child.on('exit', died);
      child.send(samples, (e) => { if (e) died(); });
    });
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    this.idle.unref();
    if ('error' in answer) throw new Error(answer.error);
    return answer.text;
  }

  stop(): void {
    clearTimeout(this.idle);
    this.child?.kill();
    this.child = null;
  }

  private running(): ChildProcess {
    if (this.child) return this.child;
    const child = this.start();
    this.child = child;
    child.once('exit', () => { if (this.child === child) this.child = null; });
    // It must not keep Cascade open once everything else is done.
    child.unref();
    child.channel?.unref();
    return child;
  }
}
