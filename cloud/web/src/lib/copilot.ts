import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProviderConfig } from './types.js';

/** A person's own GitHub Copilot plan, as the server tells of it: a name and states, never a token. */
export interface CopilotView {
  offered: boolean;
  /** Who is connected, or was until the sign-in ran out. */
  login: string | null;
  ready: boolean;
  /** Connected, and the server is still fetching GitHub's kit. */
  preparing: boolean;
  /** Connected, but the kit could not be fetched. It is tried again with the next run. */
  failed?: boolean;
}
const NONE: CopilotView = { offered: false, login: null, ready: false, preparing: false };
/** Whether runs in this browser use it. Kept here like the keys, so each device has its own say. */
const OFF = 'cascade-cloud-copilot-off';

async function ask<T>(path: string, method = 'GET'): Promise<T> {
  const res = await fetch(path, { method, credentials: 'include' });
  const body = await res.json().catch(() => null) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? 'The server could not answer just now.');
  return body;
}
export const copilotLeft = (): Promise<string[]> => ask<{ left: string[] }>('/api/copilot/left').then((r) => r.left);

export interface Copilot {
  view: CopilotView;
  on: boolean;
  setOn: (on: boolean) => void;
  disconnect: () => Promise<void>;
}

/** What GitHub's redirect came back with, once: the address is cleaned of it. */
export function takeCopilotReturn(): 'connected' | 'cancelled' | 'failed' | null {
  const params = new URLSearchParams(window.location.search);
  const how = params.get('copilot');
  if (how === null) return null;
  params.delete('copilot');
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${params.size ? `?${params}` : ''}${window.location.hash}`);
  return how === 'connected' || how === 'cancelled' ? how : 'failed';
}

export function useCopilot(offered: boolean): Copilot {
  const [view, setView] = useState<CopilotView>(NONE);
  const [on, setOnState] = useState(() => localStorage.getItem(OFF) === null);
  const latest = useRef(0);
  const refresh = useCallback(async (): Promise<void> => {
    const mine = ++latest.current;
    const next = await ask<CopilotView>('/api/copilot').catch(() => null);
    if (next && mine === latest.current) setView(next);
  }, []);
  useEffect(() => { if (offered) void refresh(); }, [offered, refresh]);
  // While the kit arrives, which takes some seconds, it is asked again.
  useEffect(() => {
    if (!view.preparing) return;
    const timer = setInterval(() => void refresh(), 2500);
    return () => clearInterval(timer);
  }, [view.preparing, refresh]);
  return {
    view, on,
    setOn: (next) => { setOnState(next); if (next) localStorage.removeItem(OFF); else localStorage.setItem(OFF, '1'); },
    disconnect: async () => { latest.current++; setView(await ask<CopilotView>('/api/copilot', 'DELETE')); },
  };
}

export const isConnected = (view: CopilotView): boolean => view.ready || view.preparing || view.failed === true;

/** What a run is sent: the keys of this browser, and, where it is connected and on, that Copilot may be used. Whose, the server knows. */
export const withCopilot = (keys: ProviderConfig[], { view, on }: Pick<Copilot, 'view' | 'on'>): ProviderConfig[] =>
  on && isConnected(view) ? [...keys, { type: 'copilot' }] : keys;
