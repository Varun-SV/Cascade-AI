// What dictation says, shared so the web and desktop apps say the same.

import { MAX_RECORDING_MS } from './dictation.js';
import { SPEECH_MODEL, SPEECH_MODEL_BYTES } from '../model.js';

export const MODEL_SIZE = `${Math.round(SPEECH_MODEL_BYTES / 1_000_000)} MB`;
export const DOWNLOAD_QUESTION =
  `Your voice is turned into text on this device and never uploaded. That takes a speech model, ${SPEECH_MODEL.name}, `
  + `downloaded once from Hugging Face (${MODEL_SIZE}). It understands English and 24 other European languages.`;

export const percent = (share: number): string => `${Math.floor(share * 100)}%`;

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** How long it has been, and near the limit how long there is left, so that it never ends without warning. */
export function recordingClock(ms: number): string {
  const left = MAX_RECORDING_MS - ms;
  return left <= 60_000 ? `${clock(left)} left` : clock(ms);
}
