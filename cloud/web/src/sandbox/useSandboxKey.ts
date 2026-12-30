import { useCallback, useSyncExternalStore } from 'react';
import type { BrowserSandbox } from './sandbox.js';

const ids = new WeakMap<object, number>();
let last = 0;
const idOf = (sandbox: object): number => { const id = ids.get(sandbox) ?? ++last; ids.set(sandbox, id); return id; };

/**
 * A key for what shows a sandbox: another one for each sandbox and each of its lives. Nothing of one chat's may
 * stay when another's cannot be shown, nor of files that went with a restart, which a read alone can bring about.
 */
export function useSandboxKey(sandbox: Pick<BrowserSandbox, 'life'> & Partial<Pick<BrowserSandbox, 'onStatus'>> | null): string {
  const subscribe = useCallback((fn: () => void) => sandbox?.onStatus?.(() => fn()) ?? (() => {}), [sandbox]);
  const life = useSyncExternalStore(subscribe, () => sandbox?.life ?? 0);
  return sandbox ? `${idOf(sandbox)}:${life}` : '';
}
