import { useSyncExternalStore } from 'react';

/** Whether the page is in front of somebody: not in a background tab, nor on a locked phone. */
export function usePageVisible(): boolean {
  return useSyncExternalStore(
    (tell) => { document.addEventListener('visibilitychange', tell); return () => document.removeEventListener('visibilitychange', tell); },
    () => document.visibilityState !== 'hidden',
  );
}
