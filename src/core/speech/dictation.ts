// ─────────────────────────────────────────────
//  Cascade AI — dictation: speak instead of typing
// ─────────────────────────────────────────────
//
//  The microphone button's whole life, without any interface: download the model once,
//  record, hand over the words as they are spoken. The web and desktop apps and the
//  terminal each bring their own microphone and draw their own button on top (React's
//  useSyncExternalStore takes `subscribe` and `state` as they are).

import type { SpeechEngine } from './engine.js';
import type { DictationTarget } from './insert.js';
import { LiveTranscript } from './live.js';

export interface Recording {
  /** The 16 kHz samples so far, from this position on. Works after stop() too. */
  read(from: number): Promise<Float32Array>;
  /** Turns the microphone off; read() has the very last of it once this is done. */
  stop(): Promise<void>;
}
export interface RecorderEvents {
  /** How loud it is now, 0 to 1, several times a second. */
  onLevel: (level: number) => void;
  /** The microphone went away (unplugged, or its permission was taken back). */
  onLost: () => void;
}
export type StartRecording = (events: RecorderEvents) => Promise<Recording>;

export type DictationState =
  | { stage: 'idle' }
  /** The model is not on this device: ask before downloading it. */
  | { stage: 'needs-model' }
  | { stage: 'downloading'; share: number }
  | { stage: 'starting' }
  /** `levels`: how loud it was lately, 0 to 1 each, the newest last. */
  | { stage: 'recording'; levels: readonly number[]; startedAt: number }
  | { stage: 'transcribing'; share: number }
  | { stage: 'failed'; message: string };

/** A forgotten microphone does not record for ever. */
export const MAX_RECORDING_MS = 10 * 60_000;
const WAVE_BARS = 32;
export const NOTHING_HEARD = 'Nothing was heard. Check that the right microphone is chosen and not muted.';

export interface DictationDeps {
  engine: SpeechEngine;
  record: StartRecording;
  isDownloaded: () => Promise<boolean>;
  /** Deletes the model from this device. */
  removeModel: () => Promise<void>;
  now?: () => number;
}

/** Turns the microphone off for a recording nobody wants: how well it was saved is of no matter then. */
function discard(recording: Recording): void {
  recording.stop().catch(() => {});
}

export class Dictation {
  private current: DictationState = { stage: 'idle' };
  private readonly listeners = new Set<() => void>();
  private recording: Recording | null = null;
  private limit: ReturnType<typeof setTimeout> | undefined;
  /** Goes up with every start and cancel, so what an abandoned step brings back is dropped. */
  private turn = 0;
  /** The message box the words go to. */
  private target: DictationTarget | null = null;
  private live: LiveTranscript | null = null;
  private readonly engine: SpeechEngine;
  private readonly record: StartRecording;
  private readonly isDownloaded: () => Promise<boolean>;
  private readonly removeModel: () => Promise<void>;
  private readonly now: () => number;

  constructor(deps: DictationDeps) {
    this.engine = deps.engine;
    this.record = deps.record;
    this.isDownloaded = deps.isDownloaded;
    this.removeModel = deps.removeModel;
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
  readonly attach = (target: DictationTarget): (() => void) => {
    this.target = target;
    return () => {
      if (this.target !== target) return;
      this.leave();
      this.target = null;
    };
  };

  /** Deletes the model from this device. */
  async forgetModel(): Promise<void> {
    this.cancel();
    this.engine.stop();
    await this.removeModel();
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
    // Loading takes a few seconds; do it while the user talks.
    const loading = this.engine.load();
    loading.catch(() => {});
    try {
      const recording = await this.record({
        onLevel: (level) => {
          if (turn === this.turn && this.current.stage === 'recording') {
            this.set({ ...this.current, levels: [...this.current.levels.slice(1), level] });
          }
        },
        onLost: () => { if (turn === this.turn) void this.finish(); },
      });
      if (turn !== this.turn) { discard(recording); return; }
      this.recording = recording;
      this.limit = setTimeout(() => void this.finish(), MAX_RECORDING_MS);
      this.target?.begin();
      this.set({ stage: 'recording', levels: new Array<number>(WAVE_BARS).fill(0), startedAt: this.now() });
      const live = new LiveTranscript({
        read: (from) => recording.read(from),
        transcribe: async (samples, last) => {
          await loading;
          // Dropped while the sound or the model was on its way: starting now would be for nobody.
          if (turn !== this.turn) throw new Error('Stopped.');
          return this.engine.transcribe(samples, (share) => {
            if (last && turn === this.turn) this.set({ stage: 'transcribing', share });
          });
        },
        onText: (text) => { if (turn === this.turn) this.target?.words(text); },
      });
      this.live = live;
      await loading; // so that the first reading is not timed with the loading in it
      if (turn !== this.turn || this.current.stage !== 'recording') return;
      live.start().catch((e) => {
        // Once it is finishing, finish() reports it.
        if (turn === this.turn && this.current.stage === 'recording') this.fail(e);
      });
    } catch (e) {
      if (turn === this.turn) this.fail(e);
    }
  }

  /** Stops listening and settles the last words. */
  async finish(): Promise<void> {
    const { recording, live } = this;
    if (!recording || !live) return;
    const turn = this.turn;
    this.recording = null;
    clearTimeout(this.limit);
    this.set({ stage: 'transcribing', share: 0 });
    try {
      await recording.stop();
      if (turn !== this.turn) return;
      const text = await live.finish();
      if (turn !== this.turn) return;
      if (!text) { this.fail(new Error(NOTHING_HEARD)); return; }
      this.target?.words(text);
      this.target?.end(true);
      this.live = null; // and the sound with it
      this.set({ stage: 'idle' });
    } catch (e) {
      if (turn === this.turn) this.fail(e);
    }
  }

  /** Downloads the model. It does not start listening by itself: minutes may have gone by. */
  async download(): Promise<void> {
    if (this.current.stage === 'downloading') return;
    const turn = ++this.turn;
    this.set({ stage: 'downloading', share: 0 });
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
    const busy = this.live?.busy;
    this.release();
    this.target?.end(false);
    // A slow reading would keep the processor busy for words nobody wants, and the next
    // dictation waiting. A quick one is not worth loading the model again.
    if (stage === 'downloading' || stage === 'transcribing' || busy) this.engine.stop();
    this.set({ stage: 'idle' });
  }

  /**
   * The message box now belongs to something else (another chat, say): what was being said was
   * not meant for that. A download is no one message's, so it goes on.
   */
  leave(): void {
    if (this.current.stage !== 'downloading') this.cancel();
  }

  private release(): void {
    clearTimeout(this.limit);
    this.live?.stop();
    this.live = null;
    if (this.recording) discard(this.recording);
    this.recording = null;
  }

  /** The words that did arrive are kept: they are worth more than a tidy box. */
  private fail(e: unknown): void {
    this.release();
    this.target?.end(true);
    this.set({ stage: 'failed', message: e instanceof Error ? e.message : String(e) });
  }

  private set(next: DictationState): void {
    this.current = next;
    for (const listener of this.listeners) listener();
  }
}
