import { useEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Pencil, Trash2 } from 'lucide-react';
import Sheet from '../components/Sheet.js';
import { MenuRows } from '../components/Menu.js';

/** How far a swiped row slides: the width of its Rename and Delete buttons. */
export const REVEAL = 136;
const LONG_PRESS_MS = 500;
/** A move under this many pixels is still a tap. */
const SLOP = 8;

interface Props {
  title: string;
  active: boolean;
  /** Whether this row is the one swiped open; only one is at a time. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: () => void;
  onRename: (title: string) => void | Promise<void>;
  onDelete: () => void;
  /** The running dot or the finished check, shown at the row's end. */
  mark?: ReactNode;
  /** A second line, and when it was last used. */
  sub?: string | undefined;
  when?: string | undefined;
}

/**
 * A chat in the list on a phone. Tap opens it. Swipe it left to show Rename and Delete,
 * or press and hold it for the same choices in a sheet. Screen readers and keyboards
 * reach those choices from a "Chat options" button that is otherwise hidden.
 */
export default function PhoneChatRow({ title, active, open, onOpenChange, onSelect, onRename, onDelete, mark, sub, when }: Props) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [sheet, setSheet] = useState<null | 'actions' | 'rename'>(null);
  const gesture = useRef<{ x: number; y: number; base: number; axis: 'none' | 'x' | 'y'; pressed: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The click that ends a swipe or a long press must not also open the chat. The flag
  // belongs to that one gesture: a swipe's release is captured by the row, so its click
  // (if the browser makes one) may land on the row rather than the chat's button and never
  // clear it. It is cleared on the next press and just after the release, so a later tap
  // or a keyboard Enter is never eaten.
  const swallowClick = useRef(false);
  const clearSwallow = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => { if (!dragging) setOffset(open ? -REVEAL : 0); }, [open, dragging]);
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(clearSwallow.current); }, []);

  function down(e: React.PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    clearTimeout(clearSwallow.current);
    swallowClick.current = false;
    gesture.current = { x: e.clientX, y: e.clientY, base: open ? -REVEAL : 0, axis: 'none', pressed: false };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const g = gesture.current;
      if (!g || g.axis !== 'none') return;
      g.pressed = true;
      swallowClick.current = true;
      onOpenChange(false);
      setSheet('actions');
    }, LONG_PRESS_MS);
  }

  function move(e: React.PointerEvent) {
    const g = gesture.current;
    if (!g || g.pressed) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (g.axis === 'none') {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      clearTimeout(timer.current);
      g.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (g.axis === 'x') {
        setDragging(true);
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      }
    }
    if (g.axis === 'x') setOffset(Math.max(-REVEAL, Math.min(0, g.base + dx)));
  }

  function up() {
    clearTimeout(timer.current);
    const g = gesture.current;
    gesture.current = null;
    if (g?.axis === 'x') {
      swallowClick.current = true;
      setDragging(false);
      onOpenChange(offset < -REVEAL / 2);
    }
    // The gesture's own click, if any, comes straight after this release.
    if (swallowClick.current) {
      clearTimeout(clearSwallow.current);
      clearSwallow.current = setTimeout(() => { swallowClick.current = false; }, 0);
    }
  }

  function click() {
    if (swallowClick.current) { swallowClick.current = false; return; }
    if (open) { onOpenChange(false); return; }
    onSelect();
  }

  const shown = offset < 0;

  return (
    <div className="relative overflow-hidden rounded-[10px]">
      {shown && (
        <div className="absolute inset-y-0 right-0 flex" style={{ width: REVEAL }}>
          <button
            type="button"
            onClick={() => { onOpenChange(false); setSheet('rename'); }}
            className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-[rgb(71_80_96)] text-[12px] font-semibold text-white"
          >
            <Pencil size={15} /> Rename
          </button>
          <button
            type="button"
            onClick={() => { onOpenChange(false); onDelete(); }}
            className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-[rgb(196_62_52)] text-[12px] font-semibold text-white"
          >
            <Trash2 size={15} /> Delete
          </button>
        </div>
      )}
      <div
        className={clsx(
          'relative flex min-h-[48px] items-center bg-paper',
          !dragging && 'transition-transform duration-200 ease-out',
        )}
        style={{ transform: offset ? `translateX(${offset}px)` : undefined, touchAction: 'pan-y' }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => { if (sheet) e.preventDefault(); }}
      >
        <button
          type="button"
          onClick={click}
          aria-current={active ? 'page' : undefined}
          className={clsx(
            'min-h-[48px] min-w-0 flex-1 select-none rounded-[10px] px-3 py-1.5 text-left text-[15px] text-ink-50 [-webkit-touch-callout:none]',
          )}
        >
          <span className="block truncate">{title}</span>
          {sub && <span className="block truncate text-[13px] text-ink-400">{sub}</span>}
        </button>
        {mark}
        {when && <span className="shrink-0 pl-1 pr-3 text-[12.5px] text-ink-500">{when}</span>}
        <button type="button" className="sr-only" onClick={() => setSheet('actions')}>
          Chat options
        </button>
      </div>

      {sheet === 'actions' && (
        <Sheet title={title} onClose={() => setSheet(null)}>
          <MenuRows
            onClose={() => setSheet(null)}
            items={[
              { kind: 'action', label: 'Rename', icon: <Pencil size={17} />, onSelect: () => setSheet('rename') },
              { kind: 'action', label: 'Delete', icon: <Trash2 size={17} />, danger: true, onSelect: onDelete },
            ]}
          />
        </Sheet>
      )}
      {sheet === 'rename' && (
        <RenameSheet title={title} onClose={() => setSheet(null)} onSave={onRename} />
      )}
    </div>
  );
}

function RenameSheet({ title, onClose, onSave }: { title: string; onClose: () => void; onSave: (title: string) => void | Promise<void> }) {
  const [value, setValue] = useState(title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.select(); }, []);
  const next = value.trim();
  return (
    <Sheet title="Rename chat" onClose={onClose}>
      <form
        className="flex flex-col gap-3 px-2 pb-1 pt-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!next || next === title) { onClose(); return; }
          onClose();
          void onSave(next);
        }}
      >
        <input
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Chat name"
          maxLength={120}
          autoComplete="off"
          className="h-11 rounded-xl bg-sunk px-3 text-[15px] text-ink-50 outline-none ring-1 ring-elev/20 focus:ring-accent-400"
        />
        <button
          type="submit"
          disabled={!next}
          className="h-11 rounded-xl bg-accent-500 text-[15px] font-semibold text-white disabled:opacity-50"
        >
          Save
        </button>
      </form>
    </Sheet>
  );
}
