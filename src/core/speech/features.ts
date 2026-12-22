// The model's input: a log-mel spectrogram, computed the way NVIDIA NeMo's
// AudioToMelSpectrogramPreprocessor does at inference (no dither). Any drift from it
// shows up as wrong words, so features.test.ts holds it to NeMo's own output.

export const SAMPLE_RATE = 16_000;
export const MEL_BINS = 128;

const N_FFT = 512;
const WINDOW = 400;
const HOP = 160;
const PREEMPHASIS = 0.97;
const LOG_GUARD = 2 ** -24;
const STD_GUARD = 1e-5;
const FREQS = N_FFT / 2 + 1;

/** A symmetric Hann window, centred in the FFT frame. */
const hann = (() => {
  const w = new Float64Array(N_FFT);
  const offset = (N_FFT - WINDOW) / 2;
  for (let i = 0; i < WINDOW; i++) w[offset + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1));
  return w;
})();

// Slaney's mel scale: linear to 1 kHz, logarithmic above.
const LOG_START_MEL = 1000 / (200 / 3);
const LOG_STEP = Math.log(6.4) / 27;
const hzToMel = (hz: number) => (hz < 1000 ? hz / (200 / 3) : LOG_START_MEL + Math.log(hz / 1000) / LOG_STEP);
const melToHz = (mel: number) => (mel < LOG_START_MEL ? mel * (200 / 3) : 1000 * Math.exp(LOG_STEP * (mel - LOG_START_MEL)));

/** Triangular filters with Slaney's area normalisation: each one's first FFT bin and its weights. */
const filters = (() => {
  const top = hzToMel(SAMPLE_RATE / 2);
  const edges = Array.from({ length: MEL_BINS + 2 }, (_, i) => melToHz((top * i) / (MEL_BINS + 1)));
  return Array.from({ length: MEL_BINS }, (_, m) => {
    const [lo, mid, hi] = [edges[m]!, edges[m + 1]!, edges[m + 2]!];
    const area = 2 / (hi - lo);
    let start = -1;
    const weights: number[] = [];
    for (let k = 0; k < FREQS; k++) {
      const hz = (k * SAMPLE_RATE) / N_FFT;
      const w = Math.min((hz - lo) / (mid - lo), (hi - hz) / (hi - mid));
      if (w <= 0) continue;
      if (start < 0) start = k;
      weights.push(w * area);
    }
    return { start: Math.max(start, 0), weights: Float64Array.from(weights) };
  });
})();

const bitReversed = Uint16Array.from({ length: N_FFT }, (_, i) => {
  let r = 0;
  for (let bit = 1, x = i; bit < N_FFT; bit <<= 1, x >>= 1) r = (r << 1) | (x & 1);
  return r;
});
const cos = Float64Array.from({ length: N_FFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N_FFT));
const sin = Float64Array.from({ length: N_FFT / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / N_FFT));

/** In-place radix-2 FFT; the input is already in bit-reversed order. */
function fft(re: Float64Array, im: Float64Array): void {
  for (let size = 2; size <= N_FFT; size <<= 1) {
    const half = size >> 1;
    const step = N_FFT / size;
    for (let at = 0; at < N_FFT; at += size) {
      for (let j = 0; j < half; j++) {
        const [a, b] = [at + j, at + j + half];
        const [wr, wi] = [cos[j * step]!, sin[j * step]!];
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
      }
    }
  }
}

export interface MelFeatures {
  /** MEL_BINS rows of `frames` values, row after row. */
  data: Float32Array;
  frames: number;
}

/** Log-mel features of 16 kHz mono samples, each band normalised to mean 0, deviation 1. */
export function melFeatures(samples: Float32Array): MelFeatures {
  const frames = Math.max(1, Math.floor(samples.length / HOP));
  const data = new Float32Array(MEL_BINS * frames);
  const emphasised = new Float64Array(samples.length + N_FFT); // N_FFT/2 of silence at each end
  for (let i = 0; i < samples.length; i++) {
    emphasised[N_FFT / 2 + i] = samples[i]! - (i > 0 ? PREEMPHASIS * samples[i - 1]! : 0);
  }
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  const power = new Float64Array(FREQS);
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < N_FFT; i++) re[bitReversed[i]!] = emphasised[t * HOP + i]! * hann[i]!;
    im.fill(0);
    fft(re, im);
    for (let k = 0; k < FREQS; k++) power[k] = re[k]! * re[k]! + im[k]! * im[k]!;
    for (let m = 0; m < MEL_BINS; m++) {
      const { start, weights } = filters[m]!;
      let sum = 0;
      for (let k = 0; k < weights.length; k++) sum += weights[k]! * power[start + k]!;
      data[m * frames + t] = Math.log(sum + LOG_GUARD);
    }
  }
  for (let m = 0; m < MEL_BINS; m++) {
    const row = data.subarray(m * frames, (m + 1) * frames);
    let mean = 0;
    for (const v of row) mean += v;
    mean /= frames;
    let variance = 0;
    for (const v of row) variance += (v - mean) ** 2;
    const std = Math.sqrt(variance / Math.max(1, frames - 1)) + STD_GUARD;
    for (let t = 0; t < frames; t++) row[t] = (row[t]! - mean) / std;
  }
  return { data, frames };
}

/** Speech sits between about -60 and -15 dBFS; spread that over 0 to 1. */
export function loudness(block: Float32Array): number {
  let sum = 0;
  for (const s of block) sum += s * s;
  const db = 10 * Math.log10(sum / block.length + 1e-10);
  return Math.min(1, Math.max(0, (db + 60) / 45));
}
