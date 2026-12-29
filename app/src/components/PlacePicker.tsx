import { Box, Laptop, SquareTerminal } from 'lucide-react';
import { setPlace, useAppDispatch, useAppSelector } from '../store/index.js';
import { PLACES, usePlaces, type Place } from '../lib/places.js';
import { useOpened } from './Menu.js';

const ICONS: Record<Place, typeof Box> = { here: Laptop, python: Box, linux: SquareTerminal };

/** Where the work is done: on this computer, or in a sandbox that reaches nothing of it. Kept for the next message. */
export function PlacePicker({ compact }: { compact?: boolean }) {
  const dispatch = useAppDispatch();
  const place = useAppSelector((s) => s.app.place);
  const places = usePlaces();
  const { open, toggle, close, box } = useOpened<HTMLDivElement>();
  if (places.length < 2) return null;
  const Icon = ICONS[place];
  return (
    <div ref={box}>
      <button type="button" className="cx-icon" aria-haspopup="dialog" aria-expanded={open} aria-label={`Works in: ${PLACES[place].label}`} title="Where it works" style={place === 'here' ? undefined : { color: 'var(--accent)' }} onClick={toggle}>
        <Icon size={15} />{!compact && PLACES[place].label}
      </button>
      {open && (
        <div role="dialog" aria-label="Where it works" className="cx-menu cx-places">
          {places.map((p) => {
            const Its = ICONS[p];
            return (
              <button key={p} type="button" className="cx-row" aria-pressed={p === place} onClick={() => { dispatch(setPlace(p)); close(); }}>
                <Its size={16} /><span><b>{PLACES[p].label}</b><small>{PLACES[p].help}</small></span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
