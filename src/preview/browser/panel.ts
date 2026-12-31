// The preview in a panel of VS Code (vscode/preview.js), which gives it the project's files as they are
// in the editor. A bundle of its own: `npm run build` in vscode/.

import type { SiteFiles } from './site.js';
import { mountViewer } from './viewer.js';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const code = acquireVsCodeApi();

const waiting = new Map<number, { ok(value: unknown): void; no(error: Error): void }>();
let count = 0;
const ask = <T,>(type: string, more: object = {}): Promise<T> => new Promise<T>((ok, no) => {
  const id = ++count;
  waiting.set(id, { ok: ok as (value: unknown) => void, no });
  code.postMessage({ type, id, ...more });
});
const source: SiteFiles = {
  files: () => ask('files'),
  read: async (path) => new Uint8Array(await ask<ArrayBuffer | Uint8Array>('read', { path })),
};

const site = document.getElementById('site')!;
const { view } = mountViewer(site, {
  source, start: document.body.dataset['start'],
  onAsk: (text) => code.postMessage({ type: 'ask', text, page: view.state().page }),
  onOpen: (url) => code.postMessage({ type: 'open', url }),
});

window.addEventListener('message', (e: MessageEvent) => {
  // The previewed page is in a frame in a frame, and speaks to this window as well: it is no source of these.
  for (let w: Window | null = e.source as Window | null, n = 0; w && n < 4; w = w.parent === w ? null : w.parent, n++) if (w === window && n > 0) return;
  const m = e.data as { type?: string; id?: number; value?: unknown; error?: string; page?: string } | null;
  if (m?.type === 'changed') view.refresh();
  if (m?.type === 'show' && typeof m.page === 'string') {
    view.choose(m.page);
  }
  if (m?.type === 'answer' && typeof m.id === 'number') {
    const one = waiting.get(m.id);
    waiting.delete(m.id);
    if (typeof m.error === 'string') one?.no(new Error(m.error)); else one?.ok(m.value);
  }
});
