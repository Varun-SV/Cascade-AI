// Whether this device can turn speech into text by itself.

export interface SpeechSupport { supported: boolean; reason: string }

interface Env {
  isSecureContext?: boolean;
  navigator?: {
    userAgent?: string;
    maxTouchPoints?: number;
    deviceMemory?: number;
    gpu?: unknown;
    mediaDevices?: { getUserMedia?: unknown };
  };
}

export function detectSpeechSupport(env: Env = globalThis as unknown as Env): SpeechSupport {
  const nav = env.navigator;
  if (!nav) return { supported: false, reason: 'no browser environment' };
  if (env.isSecureContext === false) {
    return { supported: false, reason: 'browsers only allow the microphone on https:// pages and on localhost' };
  }
  if (!nav.mediaDevices?.getUserMedia) return { supported: false, reason: 'this browser gives pages no microphone' };
  // An iPad asks for desktop sites as a Mac, but no Mac has a touchscreen.
  const phone = /Android|iPhone|iPad|iPod/.test(nav.userAgent ?? '')
    || (/Macintosh/.test(nav.userAgent ?? '') && (nav.maxTouchPoints ?? 0) > 1);
  if (phone) return { supported: false, reason: 'the model is too big for a phone or tablet; use the microphone on its keyboard' };
  // Chrome only, and rounded to 0.25, 0.5, 1, 2, 4 or more.
  if (nav.deviceMemory && nav.deviceMemory < 4) return { supported: false, reason: 'it needs at least 4 GB of memory' };
  return { supported: true, reason: nav.gpu ? 'runs on the GPU' : 'runs on the processor, which takes about as long as you spoke' };
}
