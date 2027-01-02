import { useEffect, useRef, useState } from 'react';
import type { ProviderConfig } from './types.js';

type Account = { login: string | null; ready: boolean; offered: boolean };
const OFF = 'cascade-cloud-huggingface-off:';

async function request<T>(path = '', method = 'GET'): Promise<T> {
  const res = await fetch('/api/huggingface' + path, { method, credentials: 'include', cache: 'no-store' });
  if (!res.ok) throw new Error('Could not reach Hugging Face. Try again or reconnect.');
  return res.json() as Promise<T>;
}
export const fetchHuggingFaceModels = () => request<{ models: { name: string }[] }>('/models');

export function useHuggingFace(offered: boolean, user: string) {
  const [account, accountChanged] = useState<Account | null>(null);
  const [on, change] = useState(() => !localStorage.getItem(OFF + user));
  const [failed, failedChanged] = useState(false);
  const latest = useRef(0);
  useEffect(() => {
    if (!offered) return;
    function refresh() {
      const mine = ++latest.current;
      void request<Account>().then(view => {
        if (mine === latest.current) { accountChanged(view); failedChanged(false); }
      }, () => { if (mine === latest.current) { accountChanged(null); failedChanged(true); } });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => { latest.current++; window.removeEventListener('focus', refresh); };
  }, [offered, user]);
  return {
    offered, account, failed, on,
    setOn(value: boolean) {
      change(value);
      if (value) localStorage.removeItem(OFF + user);
      else localStorage.setItem(OFF + user, '1');
    },
    async disconnect() {
      const { revoked } = await request<{ revoked: boolean }>('', 'DELETE');
      latest.current++;
      accountChanged({ offered, login: null, ready: false });
      return revoked;
    },
  };
}
export type HuggingFace = ReturnType<typeof useHuggingFace>;

// Only this marker goes to the interactive run. No plan row in keys or sync.
export function withHuggingFace(keys: ProviderConfig[], hf: Pick<HuggingFace, 'offered' | 'account' | 'on'>): ProviderConfig[] {
  const other = keys.filter(p => p.type !== 'huggingface');
  return hf.offered && hf.on && hf.account?.ready ? [...other, { type: 'huggingface' }] : other;
}
