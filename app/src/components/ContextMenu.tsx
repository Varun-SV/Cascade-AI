import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Socket } from 'socket.io-client';
import { ClipboardPaste, Copy, ExternalLink, Link, Scissors, Search, Settings, SquarePen, TextSelect } from 'lucide-react';
import { openOnWeb } from '../lib/docs.js';
import { useChats } from '../lib/useChats.js';
import { setShowPalette, setShowSettings, useAppDispatch } from '../store/index.js';
import { Menu, type Choice } from './Menu.js';

interface Asked { x: number; y: number; label: string; choices: Choice[] }
let asked: Asked | null = null;
const watching = new Set<() => void>();
const ask = (next: Asked | null): void => { asked = next; for (const tell of watching) tell(); };

const watch = (tell: () => void): (() => void) => { watching.add(tell); return () => { watching.delete(tell); }; };
/** Whether one is open: the page of the built-in browser lies over everything of the window, and has to make way. */
export const useContextMenuOpen = (): boolean => useSyncExternalStore(watch, () => asked !== null);

/** Opens a menu where the right button was pressed. */
export function menuAt(e: { clientX: number; clientY: number; preventDefault(): void }, label: string, choices: Choice[]): void {
  e.preventDefault();
  ask({ x: e.clientX, y: e.clientY, label, choices });
}

type Field = HTMLInputElement | HTMLTextAreaElement;
/** What is typed into, but not a tick box and the like. */
const fieldAt = (at: Element): Field | null => {
  const field = at.closest<Field>('input, textarea');
  return field && (field instanceof HTMLTextAreaElement || /^(text|search|url|email|password|number|tel)$/.test(field.type)) ? field : null;
};
const copy = (text: string) => (): void => { void navigator.clipboard.writeText(text); };

/** What can be done with what is under the pointer, wherever there is no menu of its own. */
function choicesFor(at: Element, chosen: string, general: Choice[]): [string, Choice[]] {
  const field = fieldAt(at);
  if (field) {
    // The system does it, as for the keys: into the field, with its undo. A password is never copied out of one.
    const edit = (what: 'cut' | 'copy' | 'paste' | 'selectAll') => (): void => { field.focus(); void window.cascade?.edit?.(what); };
    const some = field.type !== 'password' && !!chosen;
    const free = !field.readOnly && !field.disabled;
    return ['Text', [
      ...(some && free ? [{ label: 'Cut', icon: <Scissors size={15} />, run: edit('cut') }] : []),
      ...(some ? [{ label: 'Copy', icon: <Copy size={15} />, run: edit('copy') }] : []),
      ...(free ? [{ label: 'Paste', icon: <ClipboardPaste size={15} />, run: edit('paste') }] : []),
      ...(field.value ? [{ label: 'Select all', icon: <TextSelect size={15} />, run: edit('selectAll') }] : []),
    ]];
  }
  const link = at.closest<HTMLAnchorElement>('a[href]')?.getAttribute('href') ?? '';
  const web = /^https?:/i.test(link);
  const here: Choice[] = [
    ...(chosen ? [{ label: 'Copy', icon: <Copy size={15} />, run: copy(chosen) }] : []),
    ...(web ? [{ label: 'Open in your browser', icon: <ExternalLink size={15} />, run: () => openOnWeb(link) }, { label: 'Copy the address', icon: <Link size={15} />, run: copy(link) }] : []),
  ];
  return here.length ? ['Here', here] : ['Cascade', general];
}

/** The app's own menu for the right button. Once in the window. */
export function ContextMenu({ socket }: { socket: Socket | null }) {
  const now = useSyncExternalStore(watch, () => asked);
  const dispatch = useAppDispatch();
  const { newChat } = useChats(socket);
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: 0, top: 0 });
  const general = useRef<Choice[]>([]);
  general.current = [
    { label: 'New chat', icon: <SquarePen size={15} />, run: newChat },
    { label: 'Search', icon: <Search size={15} />, run: () => dispatch(setShowPalette(true)) },
    { label: 'Settings', icon: <Settings size={15} />, run: () => dispatch(setShowSettings(true)) },
  ];

  useEffect(() => {
    const open = (e: MouseEvent) => {
      const at = e.target;
      // The editor, the files and whatever else has a menu of its own took it already; the terminal keeps the button for itself.
      if (e.defaultPrevented || !(at instanceof Element) || at.closest('.monaco-editor, .xterm')) return;
      if (at.closest('.cx-menu')) { e.preventDefault(); return; }
      const field = fieldAt(at);
      const words = getSelection();
      // What is chosen elsewhere has nothing to do with where the button was pressed.
      const chosen = field ? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0) : words?.containsNode(at, true) ? String(words).trim() : '';
      const [label, choices] = choicesFor(at, chosen, at.closest('[role="dialog"], [role="alertdialog"]') ? [] : general.current);
      if (choices.length) menuAt(e, label, choices); else e.preventDefault();
    };
    window.addEventListener('contextmenu', open);
    return () => window.removeEventListener('contextmenu', open);
  }, []);

  useEffect(() => {
    if (!now) return;
    const back = document.activeElement;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) ask(null); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      ask(null);
      if (back instanceof HTMLElement) back.focus();
    };
    const gone = () => ask(null);
    document.addEventListener('mousedown', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', gone);
    window.addEventListener('resize', gone);
    document.addEventListener('wheel', gone, { passive: true });
    return () => {
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', gone);
      window.removeEventListener('resize', gone);
      document.removeEventListener('wheel', gone);
    };
  }, [now]);

  // All of it in the window, whichever corner it was asked for in.
  useLayoutEffect(() => {
    if (!now) return;
    const menu = box.current?.firstElementChild?.getBoundingClientRect();
    setPlace({ left: Math.max(6, Math.min(now.x, innerWidth - (menu?.width ?? 0) - 6)), top: Math.max(6, Math.min(now.y, innerHeight - (menu?.height ?? 0) - 6)) });
  }, [now]);

  if (!now) return null;
  return <div ref={box}><Menu key={`${now.x} ${now.y} ${now.label}`} label={now.label} choices={now.choices} onDone={() => ask(null)} style={{ position: 'fixed', zIndex: 1200, ...place }} /></div>;
}
