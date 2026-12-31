// The preview as a page of its own, drawn without any framework. What a page of the site says is
// only ever set as text.

import type { SiteFiles, SiteState } from './site.js';
import { SiteView } from './site.js';

export interface ViewerOptions {
  source: SiteFiles;
  /** The page to begin with. */
  start?: string;
  /** What becomes of the words about a part of the page or its errors. */
  onAsk?: (text: string) => void;
  /** Opens an address on the web. Left out: in a new tab. */
  onOpen?: (url: string) => void;
}

const STYLE = `
.cp { display: flex; flex-direction: column; height: 100%; color: var(--cp-text, #1b1b1f); background: var(--cp-ground, #f7f6f3); font: 13px/1.5 system-ui, sans-serif }
.cp-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 10px; border-bottom: 1px solid var(--cp-line, #0002) }
.cp-bar > span { flex: 1; min-width: 0 }
.cp-bar strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550 }
.cp button, .cp select { padding: 4px 9px; border: 1px solid var(--cp-line, #0002); border-radius: 6px; color: inherit; background: var(--cp-button, #fff); font: inherit; cursor: pointer }
.cp select { min-width: 0; max-width: 50% }
.cp button[aria-pressed=true] { border-color: var(--cp-accent, #2f6fd1); color: var(--cp-accent, #2f6fd1) }
.cp :focus-visible { outline: 2px solid var(--cp-accent, #2f6fd1); outline-offset: 1px }
.cp-page { display: flex; flex: 1; justify-content: center; min-height: 0 }
.cp-page iframe { width: 100%; height: 100%; border: 0; background: #fff }
.cp-page.is-phone iframe { width: min(390px, 100%) }
.cp-said { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border-top: 1px solid var(--cp-line, #0002); overflow-wrap: anywhere }
.cp details { padding: 8px 12px; border-top: 1px solid var(--cp-line, #0002) }
.cp summary { cursor: pointer }
.cp ul { max-height: 30vh; overflow: auto; margin: 6px 0; padding: 0; list-style: none; font: 12px/1.6 ui-monospace, monospace; overflow-wrap: anywhere }
.cp-none { margin: auto; padding: 24px; text-align: center }
[hidden] { display: none !important }`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** Puts the preview into `into`. Say `refresh` when files may have changed. */
export function mountViewer(into: HTMLElement, { source, start, onAsk, onOpen }: ViewerOptions): { view: SiteView; dispose(): void } {
  const view = new SiteView(source, { requireChoice: true, ...(onAsk ? { onAsk } : {}) });
  const button = (text: string, act: () => void): HTMLButtonElement => { const b = el('button', text); b.type = 'button'; b.onclick = act; return b; };
  const root = el('section', '', 'cp');
  root.setAttribute('aria-label', 'Website preview');
  const bar = el('div', '', 'cp-bar');
  const pages = el('select');
  pages.setAttribute('aria-label', 'Page');
  pages.onchange = () => view.choose(pages.value);
  const name = el('strong');
  const pick = button('Change a part', () => view.point());
  pick.title = 'Click a part of the page to ask for a change to it';
  const phone = button('Phone', () => { const on = page.classList.toggle('is-phone'); phone.setAttribute('aria-pressed', String(on)); });
  phone.setAttribute('aria-pressed', 'false');
  bar.append(pages, name, el('span'), ...(onAsk ? [pick] : []), phone, button('Reload', () => view.reload()));
  const page = el('div', '', 'cp-page');
  const none = el('p', '', 'cp-none');
  const failed = el('div', '', 'cp-said');
  failed.setAttribute('role', 'alert');
  const blocked = el('div', '', 'cp-said');
  const asksFor = el('span');
  blocked.setAttribute('role', 'status');
  blocked.append(asksFor, button('Allow', () => view.allow()));
  const outside = el('div', '', 'cp-said');
  const leads = el('span');
  outside.setAttribute('role', 'status');
  outside.append(leads, button('Open', () => {
    const url = view.state().outside;
    if (url) { if (onOpen) onOpen(url); else window.open(url, '_blank', 'noopener,noreferrer'); }
    view.leave();
  }));
  const wrong = el('details');
  const many = el('summary');
  const list = el('ul');
  wrong.append(many, list, ...(onAsk ? [button('Ask to fix it', () => onAsk(view.complaint()))] : []));
  root.append(el('style', STYLE), bar, failed, page, blocked, outside, wrong);
  into.replaceChildren(root);

  // Undefined before the first draw. Null means the empty-folder notice is already visible.
  let shown: SiteState['made'] | undefined;
  let quiet: (() => void) | undefined;
  const draw = (): void => {
    const s = view.state();
    if (pages.dataset['all'] !== s.pages.join('\n')) {
      pages.dataset['all'] = s.pages.join('\n');
      pages.replaceChildren(...s.pages.map((p) => new Option(p, p)));
    }
    pages.hidden = s.pages.length === 0 || (s.pages.length === 1 && !!s.page);
    pages.value = s.page ?? '';
    name.hidden = !pages.hidden;
    name.textContent = s.page ?? '';
    pick.textContent = s.picking ? 'Click a part' : 'Change a part';
    pick.setAttribute('aria-pressed', String(s.picking));
    failed.hidden = !s.failed;
    failed.textContent = s.failed ?? '';
    blocked.hidden = !s.blocked.length;
    asksFor.textContent = `The page wants to load from ${s.blocked.join(', ')}. It could also send there what is in it: ${view.inIt().short}.`;
    asksFor.title = view.inIt().all;
    outside.hidden = !s.outside;
    leads.textContent = `This link leaves the preview: ${s.outside ?? ''}`;
    wrong.hidden = !s.wrong.length;
    many.textContent = s.wrong.length === 1 ? 'Something in the page went wrong' : `${s.wrong.length} things in the page went wrong`;
    list.replaceChildren(...s.wrong.map((w) => el('li', w)));
    pick.disabled = !s.made;
    none.textContent = s.failed ? 'Select a page or wait for the file to return.' : 'There is no web page here yet. As soon as there is an .html file, it is shown.';
    if (s.made === shown) return;
    shown = s.made;
    quiet?.();
    if (!s.made) { page.replaceChildren(none); return; }
    const frame = el('iframe');
    frame.title = `Preview of ${s.made.page}`;
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.srcdoc = s.made.srcdoc;
    page.replaceChildren(frame);
    quiet = view.hear(frame);
  };
  const stop = view.subscribe(draw);
  draw();
  if (start) view.choose(start); else view.refresh();
  return { view, dispose: () => { stop(); quiet?.(); view.dispose(); root.remove(); } };
}
