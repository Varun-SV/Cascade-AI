// ─────────────────────────────────────────────
//  Cascade AI — dictation: speak instead of typing
// ─────────────────────────────────────────────
//
//  The microphone button's whole life, without any interface: download the model once,
//  record, transcribe, hand over the text. The web and desktop apps each draw their own
//  button on top (React's useSyncExternalStore takes `subscribe` and `state` as they are).

import { createSpeechEngine, type SpeechEngine } from './engine.js';
import { startRecording, type Recording, type StartRecording } from './recorder.js';
import { isModelDownloaded, removeModel } from './store.js';

export type DictationState =
  | { stage: 'idle' }
  /** The model is not on this device: ask before downloading it. */
  | { stage: 'needs-model' }
  | { stage: 'downloading'; share: number }
  | { stage: 'starting' }
  | { stage: 'recording'; level: number; startedAt: number }
  | { stage: 'transcribing'; share: number }
  | { stage: 'failed'; message: string };

/** A forgotten microphone does not record for ever. */
export const MAX_RECORDING_MS = 10 * 60_000;
export const NOTHING_HEARD = 'Nothing was heard. Check that the right microphone is chosen and not muted.';

export interface DictationDeps {
  engine?: SpeechEngine;
  record?: StartRecording;
  isDownloaded?: () => Promise<boolean>;
  now?: () => number;
}

export class Dictation {
  private current: DictationState = { stage: 'idle' };
  private readonly listeners = new Set<() => void>();
  private recording: Recording | null = null;
  private limit: ReturnType<typeof setTimeout> | undefined;
  /** Goes up with every start and cancel, so what an abandoned step brings back is dropped. */
  private turn = 0;
  /** The message box the words go to. */
  private onText: ((text: string) => void) | null = null;
  private readonly engine: SpeechEngine;
  private readonly record: StartRecording;
  private readonly isDownloaded: () => Promise<boolean>;
  private readonly now: () => number;

  constructor(deps: DictationDeps = {}) {
    this.engine = deps.engine ?? createSpeechEngine();
    this.record = deps.record ?? startRecording;
    this.isDownloaded = deps.isDownloaded ?? isModelDownloaded;
    this.now = deps.now ?? Date.now;
  }

  readonly state = (): DictationState => this.current;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /**
   * Sends the words to a message box, until the returned function is called. A box that goes
   * away takes its recording with it, but not a download: that one is for every box.
   */
  readonly attach = (onText: (text: string) => void): (() => void) => {
    this.onText = onText;
    return () => {
      if (this.onText !== onText) return;
      this.onText = null;
      if (this.current.stage !== 'downloading') this.cancel();
    };
  };

  /** Deletes the model from this device. */
  async forgetModel(): Promise<void> {
    this.cancel();
    this.engine.stop();
    await removeModel();
  }

  /** Starts listening, or asks for the model first when it is not here yet. */
  async start(): Promise<void> {
    if (!['idle', 'failed', 'needs-model'].includes(this.current.stage)) return;
    const turn = ++this.turn;
    this.set({ stage: 'starting' });
    if (!(await this.isDownloaded())) {
      if (turn === this.turn) this.set({ stage: 'needs-model' });
      return;
    }
    if (turn !== this.turn) return;
    // Loading takes a few seconds; do it while the user talks. A failure shows on finishing.
    this.engine.load().catch(() => {});
    try {
      const recording = await this.record({
        onLevel: (level) => {
          if (turn === this.turn && this.current.stage === 'recording') this.set({ ...this.current, level });
        },
        onLost: () => { if (turn === this.turn) void this.finish(); },
      });
      if (turn !== this.turn) { recording.discard(); return; }
      this.recording = recording;
      this.limit = setTimeout(() => void this.finish(), MAX_RECORDING_MS);
      this.set({ stage: 'recording', level: 0, startedAt: this.now() });
    } catch (e) {
      if (turn === this.turn) this.fail(e);
    }
  }

  /** Stops listening and turns what was said into text. */
  async finish(): Promise<void> {
    const recording = this.recording;
    if (!recording) return;
    const turn = this.turn;
    this.recording = null;
    clearTimeout(this.limit);
    this.set({ stage: 'transcribing', share: 0 });
    try {
      const samples = await recording.stop();
      if (turn !== this.turn) return;
      const text = await this.engine.transcribe(samples, (share) => {
        if (turn === this.turn) this.set({ stage: 'transcribing', share });
      });
      if (turn !== this.turn) return;
      if (!text) { this.set({ stage: 'failed', message: NOTHING_HEARD }); return; }
      this.set({ stage: 'idle' });
      this.onText?.(text);
    } catch (e) {
      if (turn === this.turn) this.fail(e);
    }
  }

  /** Downloads the model. It does not start listening by itself: minutes may have gone by. */
  async download(): Promise<void> {
    if (this.current.stage === 'downloading') return;
    const turn = ++this.turn;
    this.set({ stage: 'downloading', share: 0 });
    // Ask the browser not to clear it out when space runs low. It may say no.
    void globalThis.navigator?.storage?.persist?.().catch(() => false);
    try {
      await this.engine.download((share) => { if (turn === this.turn) this.set({ stage: 'downloading', share }); });
      if (turn === this.turn) this.set({ stage: 'idle' });
    } catch (e) {
      if (turn === this.turn) this.fail(e);
    }
  }

  /** Drops whatever is going on: the question, the download, the recording or the text. */
  cancel(): void {
    const { stage } = this.current;
    if (stage === 'idle') return;
    this.turn++;
    clearTimeout(this.limit);
    this.recording?.discard();
    this.recording = null;
    if (stage === 'downloading' || stage === 'transcribing') this.engine.stop();
    this.set({ stage: 'idle' });
  }

  private fail(e: unknown): void {
    this.set({ stage: 'failed', message: e instanceof Error ? e.message : String(e) });
  }

  private set(next: DictationState): void {
    this.current = next;
    for (const listener of this.listeners) listener();
  }
}

let shared: Dictation | null = null;
/** The page's dictation: there is one microphone, one download and one loaded model. */
export function pageDictation(): Dictation {
  shared ??= new Dictation();
  return shared;
}
