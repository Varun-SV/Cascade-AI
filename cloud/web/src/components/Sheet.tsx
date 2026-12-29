import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, X } from 'lucide-react';
import { useBackStep } from '../lib/back.js';

interface Props {
  /** The sheet's heading, and its accessible name. */
  title: string;
  onClose: () => void;
  /** Shown as a back arrow before the title: a sheet that has stepped into one of its parts. */
  onBack?: () => void;
  children: ReactNode;
}

/**
 * A bottom sheet for a phone: a panel that rises from the bottom over a dimmed page, where
 * a desktop shows a popover menu. Tapping the dimmed page, the close button or Escape
 * closes it; the page behind does not scroll while it is open. Rendered into <body>, so
 * no overflow-hidden ancestor clips it.
 */
export default function Sheet({ title, onClose, onBack, children }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  useBackStep(true, onClose);
  useBackStep(!!onBack, () => onBack?.());

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onKey);
    panel.current?.focus();
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex flex-col justify-end">
      <div data-testid="sheet-scrim" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative flex max-h-[85dvh] flex-col rounded-t-[22px] bg-card pb-[max(12px,env(safe-area-inset-bottom))] outline-none"
        style={{ boxShadow: '0 -1px 0 rgb(var(--c-elev) / 0.17), 0 -20px 40px rgb(0 0 0 / 0.35)' }}
      >
        <div className="mx-auto mb-1 mt-2.5 h-[5px] w-10 shrink-0 rounded-full bg-elev/25" aria-hidden="true" />
        <div className="flex shrink-0 items-center px-4 pb-1 pt-1">
          {onBack && (
            <button type="button" aria-label="Back" onClick={onBack} className="cz-ib -ml-1.5 mr-1">
              <ChevronLeft size={20} />
            </button>
          )}
          <h2 className="m-0 flex-1 text-[16px] font-semibold text-ink-50">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="cz-ib"><X size={18} /></button>
        </div>
        <div className="cz-sheet min-h-0 overflow-y-auto px-2 pb-2">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
