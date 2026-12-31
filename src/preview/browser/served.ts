// The page that `cascade preview` serves (src/preview/serve.ts): the preview of the folder, the
// window in which a run looks at it, and the way back to the terminal. A bundle of its own (tsup).

import { lookAtPage } from './look.js';
import type { SiteFiles } from './site.js';
import { mountViewer } from './viewer.js';

const here = new URL('.', location.href).href;
const { start, hidden } = document.body.dataset;

const files = (look?: string): SiteFiles => {
  const get = async (what: string, more: Record<string, string> = {}): Promise<Response> => {
    const res = await fetch(`${here}${what}?${new URLSearchParams({ ...more, ...(look ? { look } : {}) }).toString()}`);
    if (!res.ok) throw new Error((await res.text()).slice(0, 300) || 'Cascade in the terminal has ended.');
    return res;
  };
  return {
    files: async () => await (await get('files')).json() as Array<{ path: string; size: number }>,
    read: async (path) => new Uint8Array(await (await get('read', { path })).arrayBuffer()),
    ...(look ? {
      preview,
      offline: async () => {
        try { return await (await get('offline')).json() !== false; }
        catch { return true; }
      },
    } : {}),
  };
};
const tell = (what: string, body: unknown): Promise<Response> => fetch(here + what, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const place = document.getElementById('site')!;
const said = document.getElementById('said')!;
const say = (text: string): void => { said.textContent = text; said.hidden = !text; };
const source = files();
const viewer = hidden ? null : mountViewer(place, {
  source, ...(start ? { start } : {}),
  onAsk: (text) => { void tell('ask', { text }).then(async (r) => say(await r.text()), () => say('Cascade in the terminal has ended.')); },
});

function showing(): string {
  const state = viewer?.view.state();
  return !document.hidden && state?.page && state.made?.page === state.page ? state.page : '';
}

// The visible page owns the user's choices. A look still reads every file under its own permissions.
function preview(entry: string): object | undefined {
  if (entry && showing() === entry) return source;
}

const events = new EventSource(`${here}events`);
if (viewer) {
  let tab = '', last = '', revision = 0;
  const report = (force = false) => {
    const path = showing();
    if (!tab || (!force && path === last)) return;
    last = path;
    void tell('showing', { tab, path, revision: ++revision }).catch(() => undefined);
  };
  events.addEventListener('tab', (e) => { tab = e.data as string; report(true); });
  viewer.view.subscribe(() => report());
  document.addEventListener('visibilitychange', () => report());
  window.addEventListener('focus', () => report(true));
}
events.addEventListener('changed', () => viewer?.view.refresh());
events.addEventListener('look', (e) => {
  const { look, path, ...input } = JSON.parse(e.data as string) as { look: string; path: string } & Record<string, unknown>;
  lookAtPage(files(look), path, input).then(
    (snap) => tell('looked', { look, ok: true, output: JSON.stringify(snap) }),
    (err: unknown) => tell('looked', { look, ok: false, error: err instanceof Error ? err.message : String(err) }),
  ).catch(() => undefined);
});
events.onerror = () => { if (events.readyState === EventSource.CLOSED) say('Cascade in the terminal has ended. Start the preview again to go on.'); };
let opened = false;
events.onopen = () => {
  say('');
  // File events missed while reconnecting are not replayed.
  if (opened) viewer?.view.refresh();
  opened = true;
};
