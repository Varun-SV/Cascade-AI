// Words while they are being spoken. The model reads whole pieces of sound, not a stream, so
// the piece being spoken is read again and again, each reading replacing the last, until it is
// closed at a pause. What is closed is never read again, so a long recording costs no more.

import { SAMPLE_RATE } from './features.js';
import { MAX_SEGMENT_SECONDS, audibleSeconds, pauseToCutAt } from './segments.js';

export interface LiveSource {
  /** The 16 kHz samples recorded so far, from this position on. */
  read(from: number): Promise<Float32Array>;
  /** `last`: the recording is over, and this is what is left of it. */
  transcribe(samples: Float32Array, last: boolean): Promise<string>;
  /** Everything said so far. The end of it may still change. */
  onText(text: string): void;
}

/** The rest between two readings of the same piece. */
const REST_MS = 500;
/**
 * Reading a piece that is still being spoken is work thrown away. It is done only where
 * reading takes less than this share of the time the sound lasts, which a GPU does with ease;
 * elsewhere the words come a piece at a time, at each pause.
 */
const FAST_ENOUGH = 0.25;
/**
 * People pause in the middle of a sentence too. Closed there, the rest would begin like a new
 * sentence, so such a piece stays open until it is this long.
 */
const LONG_ENOUGH = SAMPLE_RATE * 15;
const SENTENCE_END = /[.!?…]["'”’»)\]]*$/;
/** Pauses nearer to each other than this are the same one. */
const SAME_PAUSE = SAMPLE_RATE * 0.5;
/** With less to hear than this, the model makes something up. */
const SHORTEST_SECONDS = 2;

export class LiveTranscript {
  private readonly closed: string[] = [];
  private open = '';
  private from = 0;
  /** The last pause the piece was read up to. */
  private tried = 0;
  private fast = true;
  private reading = false;
  private stopped = false;
  private wake: () => void = () => {};
  private loop: Promise<void> | null = null;

  constructor(private readonly source: LiveSource, private readonly now: () => number = () => performance.now()) {}

  get text(): string {
    return [...this.closed, this.open].filter(Boolean).join(' ');
  }

  /** A reading is going on that will take a while yet: it cannot be interrupted, only ended with the model. */
  get busy(): boolean {
    return this.reading && !this.fast;
  }

  /** Settles when it is stopped, or fails when a piece could not be read. */
  start(): Promise<void> {
    this.loop ??= this.run();
    return this.loop;
  }

  /** The recording has ended: reads what is left, and gives back all of it. */
  async finish(): Promise<string> {
    this.stop();
    await this.loop;
    const rest = await this.source.read(this.from);
    this.open = rest.length > 0 ? await this.source.transcribe(rest, true) : '';
    return this.text;
  }

  stop(): void {
    this.stopped = true;
    this.wake();
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      const samples = await this.source.read(this.from);
      if (this.stopped) return;
      const cut = pauseToCutAt(samples);
      const tooLong = samples.length > MAX_SEGMENT_SECONDS * SAMPLE_RATE;
      if (cut > 0 && (tooLong || this.from + cut > this.tried + SAME_PAUSE)) {
        const text = await this.read(samples.subarray(0, cut));
        this.tried = this.from + cut;
        if (!text || SENTENCE_END.test(text) || cut >= LONG_ENOUGH || tooLong) {
          this.from += cut;
          this.closed.push(text);
          this.open = '';
        } else if (!this.fast) {
          this.open = text; // a fast reading has gone past this pause already
        }
        if (!this.stopped) this.source.onText(this.text);
        continue; // there may be more behind it
      }
      if (this.fast && audibleSeconds(samples) >= SHORTEST_SECONDS) {
        const text = await this.read(samples);
        if (text !== this.open && !this.stopped) {
          this.open = text;
          this.source.onText(this.text);
        }
      }
      if (this.stopped) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, REST_MS);
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  }

  private async read(samples: Float32Array): Promise<string> {
    const began = this.now();
    this.reading = true;
    const text = await this.source.transcribe(samples, false).finally(() => { this.reading = false; });
    // Very short pieces say more about the fixed costs than about the speed.
    const seconds = Math.max(2, samples.length / SAMPLE_RATE);
    this.fast = (this.now() - began) / 1000 < seconds * FAST_ENOUGH;
    return text;
  }
}
