import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Something that opens at a button: closed by Escape, a click elsewhere, or a choice in it. Keys go
 * back to the button then.
 */
export function useOpened<T extends HTMLElement>(): { open: boolean; toggle: () => void; close: () => void; box: React.RefObject<T | null> } {
  const [open, setOpen] = useState(false);
  const box = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key, true); };
  }, [open]);
  return { open, toggle: () => setOpen((o) => !o), close: () => setOpen(false), box };
}

export interface Choice { label: string; icon: ReactNode; run: () => void; bad?: boolean; apart?: boolean }

/** A list of things to do, walked with the arrow keys. */
export function Menu({ label, choices, onDone, style }: { label: string; choices: Choice[]; onDone: () => void; style?: React.CSSProperties }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.querySelector('button')?.focus(); }, []);
  const walk = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const all = [...(box.current?.querySelectorAll('button') ?? [])];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
  };
  return (
    <div ref={box} role="menu" aria-label={label} className="cx-menu" style={style} onKeyDown={walk}>
      {choices.map((c) => (
        <div key={c.label}>
          {c.apart && <hr />}
          <button type="button" role="menuitem" className={`cx-row${c.bad ? ' is-no' : ''}`} onClick={() => { onDone(); c.run(); }}>{c.icon}{c.label}</button>
        </div>
      ))}
    </div>
  );
}
