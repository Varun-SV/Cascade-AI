// What a run says about which of the user's devices its browser is on (`browser:device`).
// A request going to a device nobody is watching (a `cascade relay serve` left running
// somewhere) used to be silent; this names it, or says why the run has no browser.

const KIND: Record<string, string> = { extension: 'Chrome extension', cli: 'Cascade CLI', desktop: 'desktop app' };

export interface BrowserDeviceNote { text: string; warn: boolean }

export function browserDeviceNote(e: unknown): BrowserDeviceNote | null {
  if (!e || typeof e !== 'object') return null;
  const p = e as { device?: { name?: unknown; kind?: unknown } | null; chosen?: { name?: unknown } };
  const clip = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : '');
  if (p.device && typeof p.device === 'object') {
    const name = clip(p.device.name);
    if (!name) return null;
    const kind = typeof p.device.kind === 'string' ? KIND[p.device.kind] : undefined;
    return { text: `This run's browser is on “${name}”${kind ? ` (${kind})` : ''}. Choose the device in Settings → Browser.`, warn: false };
  }
  if (p.device === null) {
    const chosen = clip(p.chosen?.name);
    // The server has a browser of its own, and the run uses it instead.
    const hosted = (e as { hosted?: unknown }).hosted === true;
    const outcome = hosted ? "this run uses this server's browser instead" : 'this run has no browser';
    return chosen
      ? { text: `“${chosen}”, the device chosen in Settings → Browser, isn't online, so ${outcome}. Open it, or choose another there.`, warn: true }
      : { text: `None of your paired devices is online, so ${outcome}. Open the Chrome extension, the desktop app or \`cascade relay serve\`, and check Settings → Environments.`, warn: true };
  }
  return null;
}
