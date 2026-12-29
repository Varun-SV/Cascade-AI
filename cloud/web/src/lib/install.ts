// Cascade on the home screen: an icon of its own, no address bar, and on an iPhone or iPad the only way to be
// sent notifications. Android's browsers ask through the page; Safari has it in its Share menu alone.

import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event { prompt: () => Promise<unknown> }

/**
 * `installed`: opened from there. `offered`: a press installs it. `share`: by Safari's Share menu.
 * `menu`: by the browser's own menu, if it can at all.
 */
export type Install = 'installed' | 'offered' | 'share' | 'menu';

let event: InstallEvent | null = null;
let justInstalled = false;
const watching = new Set<() => void>();
const tell = (): void => { for (const w of watching) w(); };

/** Called as the page loads: the browser says it once, long before anything here is asked. */
export function watchInstall(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // no banner of its own over the page: Devices has a button
    event = e as InstallEvent;
    tell();
  });
  window.addEventListener('appinstalled', () => { event = null; justInstalled = true; tell(); });
}

/** An iPad says that it is a Mac, but no Mac has a touch screen. */
export const onApple = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export const isInstalled = (): boolean =>
  !!window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

const now = (): Install => (isInstalled() || justInstalled ? 'installed' : event ? 'offered' : onApple() ? 'share' : 'menu');

export const useInstall = (): Install => useSyncExternalStore((w) => { watching.add(w); return () => { watching.delete(w); }; }, now);

/** The browser asks the person. It can be asked once for each time that it offers it. */
export async function install(): Promise<void> {
  const asked = event;
  event = null;
  try { await asked?.prompt(); } finally { tell(); }
}
