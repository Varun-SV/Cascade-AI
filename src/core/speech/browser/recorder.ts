// Records the microphone as 16 kHz mono samples, the only form the model takes.

import { SAMPLE_RATE } from '../features.js';

export interface Recording {
  /** The 16 kHz samples so far, from this position on. Works after stop() too. */
  read(from: number): Promise<Float32Array>;
  /** Turns the microphone off; read() has the very last of it once this is done. */
  stop(): Promise<void>;
}
export interface RecorderEvents {
  /** How loud it is now, 0 to 1, about 20 times a second. */
  onLevel: (level: number) => void;
  /** The microphone went away (unplugged, or its permission was taken back). */
  onLost: () => void;
}
export type StartRecording = (events: RecorderEvents) => Promise<Recording>;

// The audio thread's half. Plain JavaScript in a string, because an audio worklet is
// loaded from an address of its own, and bundlers do not agree on how to give it one.
const CAPTURE = `registerProcessor('cascade-capture', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.at = 0;
    // Asked for what it holds: a block that is not full yet, then null.
    this.port.onmessage = () => {
      this.port.postMessage(this.block.slice(0, this.at));
      this.port.postMessage(null);
      this.at = 0;
    };
  }
  process([input]) {
    const channel = input[0];
    if (channel) for (const sample of channel) {
      this.block[this.at++] = sample;
      if (this.at === this.block.length) { this.port.postMessage(this.block); this.at = 0; }
    }
    return true;
  }
});`;

/** A stopped audio thread never answers; the microphone goes off all the same. */
const FLUSH_MS = 250;

export const startRecording: StartRecording = async ({ onLevel, onLost }) => {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e) {
    throw new Error(microphoneProblem(e));
  }
  const blocks: Float32Array[] = [];
  let context: AudioContext | null = null;
  let capture: AudioWorkletNode;
  let flushed: () => void = () => {};
  const close = () => {
    for (const track of stream.getTracks()) track.stop();
    if (context && context.state !== 'closed') void context.close();
  };
  try {
    // The microphone's own rate: Firefox refuses to join a stream to a context at another.
    context = new AudioContext();
    const script = URL.createObjectURL(new Blob([CAPTURE], { type: 'text/javascript' }));
    try { await context.audioWorklet.addModule(script); } finally { URL.revokeObjectURL(script); }
    capture = new AudioWorkletNode(context, 'cascade-capture', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    capture.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (!data) { flushed(); return; }
      if (data.length === 0) return;
      blocks.push(data);
      onLevel(loudness(data));
    };
    context.createMediaStreamSource(stream).connect(capture);
    await context.resume();
  } catch (e) {
    close();
    throw e;
  }
  stream.getAudioTracks()[0]!.addEventListener('ended', onLost);
  const rate = context.sampleRate;
  return {
    read: (from) => resample(blocks, rate, Math.round((from * rate) / SAMPLE_RATE)),
    async stop() {
      for (const track of stream.getTracks()) track.stop();
      await new Promise<void>((resolve) => {
        flushed = resolve;
        setTimeout(resolve, FLUSH_MS);
        capture.port.postMessage('flush');
      });
      close();
    },
  };
};

/** Speech sits between about -60 and -15 dBFS; spread that over 0 to 1. */
function loudness(block: Float32Array): number {
  let sum = 0;
  for (const s of block) sum += s * s;
  const db = 10 * Math.log10(sum / block.length + 1e-10);
  return Math.min(1, Math.max(0, (db + 60) / 45));
}

/** The blocks from sample `from` on, at 16 kHz. */
async function resample(blocks: readonly Float32Array[], rate: number, from: number): Promise<Float32Array> {
  const length = blocks.reduce((n, b) => n + b.length, 0) - from;
  if (length <= 0) return new Float32Array(0);
  const offline = new OfflineAudioContext(1, Math.ceil((length * SAMPLE_RATE) / rate), SAMPLE_RATE);
  const buffer = offline.createBuffer(1, length, rate);
  const channel = buffer.getChannelData(0);
  let at = -from;
  for (const b of blocks) {
    if (at + b.length > 0) channel.set(at < 0 ? b.subarray(-at) : b, Math.max(0, at));
    at += b.length;
  }
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  return (await offline.startRendering()).getChannelData(0);
}

function microphoneProblem(e: unknown): string {
  const name = e instanceof Error || e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError') return 'Cascade isn\'t allowed to use the microphone. Allow it in your browser or system settings, then try again.';
  if (name === 'NotFoundError') return 'No microphone was found.';
  if (name === 'NotReadableError') return 'The microphone is in use by another app.';
  return `The microphone could not be started${e instanceof Error && e.message ? `: ${e.message}` : '.'}`;
}
