// Long recordings are transcribed a piece at a time, cut where the speaker pauses, so
// that no word is split and the memory a run needs does not grow with its length.

import { SAMPLE_RATE } from './features.js';

const WINDOW = SAMPLE_RATE / 50; // 20 ms
/** The longest piece given to the model at once. */
export const MAX_SEGMENT_SECONDS = 30;
/** How far back from that a pause is looked for. */
const SEARCH_SECONDS = 12;
/** A pause: the quietest stretch of this many windows (300 ms). */
const PAUSE_WINDOWS = 15;
/** Quieter than this throughout (about -56 dBFS) is a muted or missing microphone, not speech. */
const SILENCE_RMS = 0.0015;

function levels(samples: Float32Array): Float32Array {
  const out = new Float32Array(Math.ceil(samples.length / WINDOW));
  for (let w = 0; w < out.length; w++) {
    const end = Math.min(samples.length, (w + 1) * WINDOW);
    let sum = 0;
    for (let i = w * WINDOW; i < end; i++) sum += samples[i]! * samples[i]!;
    out[w] = Math.sqrt(sum / (end - w * WINDOW));
  }
  return out;
}

/** Whether nothing was picked up. The model invents short words for silence, so it is not asked. */
export function isSilent(samples: Float32Array): boolean {
  return levels(samples).every((l) => l < SILENCE_RMS);
}

/** How many seconds of it are not silence. */
export function audibleSeconds(samples: Float32Array): number {
  return (levels(samples).filter((l) => l >= SILENCE_RMS).length * WINDOW) / SAMPLE_RATE;
}

/** Cuts samples into pieces of at most MAX_SEGMENT_SECONDS, at the quietest pause near each end. */
export function splitAtPauses(samples: Float32Array, maxSeconds = MAX_SEGMENT_SECONDS): Float32Array[] {
  const max = Math.floor((maxSeconds * SAMPLE_RATE) / WINDOW);
  const search = Math.min(Math.floor((SEARCH_SECONDS * SAMPLE_RATE) / WINDOW), Math.floor(max / 2));
  const loud = levels(samples);
  const pieces: Float32Array[] = [];
  let from = 0;
  while (loud.length - from > max) {
    let best = from + max;
    let quietest = Infinity;
    for (let start = from + max - search; start + PAUSE_WINDOWS <= from + max; start++) {
      let sum = 0;
      for (let i = 0; i < PAUSE_WINDOWS; i++) sum += loud[start + i]!;
      // <=: of equally quiet places, the latest, so pieces stay long.
      if (sum <= quietest) { quietest = sum; best = start + Math.floor(PAUSE_WINDOWS / 2); }
    }
    pieces.push(samples.subarray(from * WINDOW, best * WINDOW));
    from = best;
  }
  pieces.push(samples.subarray(from * WINDOW));
  return pieces;
}

/** A piece shorter than this is left open at a pause: the model does better with some context. */
const MIN_CLOSED_SECONDS = 5;
/** A piece is closed at a pause at least this long: a breath between words is shorter. */
const CLOSING_PAUSE_WINDOWS = 25; // 500 ms
/** This much quieter than the speech around it is a pause, whatever the room's own noise. */
const PAUSE_SHARE = 0.15;

/**
 * Where the piece now being spoken could be closed: just inside its last real pause, or 0
 * when there is none yet. The place does not move while that pause goes on. A piece over the
 * limit always has one: failing a pause, the quietest place there is.
 */
export function pauseToCutAt(samples: Float32Array): number {
  const min = Math.floor((MIN_CLOSED_SECONDS * SAMPLE_RATE) / WINDOW);
  const loud = levels(samples);
  if (loud.length < min) return 0;
  const speech = Float32Array.from(loud).sort()[Math.floor(loud.length * 0.9)]!;
  const quiet = Math.max(SILENCE_RMS, speech * PAUSE_SHARE);
  const inside = Math.floor(CLOSING_PAUSE_WINDOWS / 2);
  for (let end = loud.length; end >= min;) {
    let start = end;
    while (start > 0 && loud[start - 1]! < quiet) start--;
    if (end - start >= CLOSING_PAUSE_WINDOWS) return Math.max(start + inside, min - inside) * WINDOW;
    end = Math.min(start, end - 1);
  }
  return samples.length > MAX_SEGMENT_SECONDS * SAMPLE_RATE ? splitAtPauses(samples)[0]!.length : 0;
}
