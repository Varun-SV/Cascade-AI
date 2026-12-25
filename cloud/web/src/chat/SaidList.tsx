// What the user said to a run while it was going on: in its place in the chat, with where it stands,
// and, above the box, what goes once the run is over.

import { Check, Clock, CornerDownRight, Loader2, X } from 'lucide-react';
import type { Said, UpNext } from './useSaid.js';

const MAX_NAME = 47;
const quoted = (title: string): string => `“${title.length > MAX_NAME ? `${title.slice(0, MAX_NAME).trimEnd()}…` : title}”`;
function names(to: readonly string[]): string {
  const all = to.map(quoted);
  return all.length > 2 ? `${all.slice(0, 2).join(', ')} and ${all.length - 2} more` : all.join(' and ');
}

/** Where a message stands, in words. `over`: the run it was said to has ended. */
export function standing(s: Said, over = false): string {
  const who = s.to?.length ? names(s.to) : '';
  if (s.status === 'sorting') return 'Reading it…';
  if (s.status === 'done') return who ? `Worked in by ${who}` : 'Worked in';
  if (over) return `${who ? `Passed to ${who}` : 'Passed on'}. Check the answer for it`;
  if (s.status === 'working') return who ? `${who} ${s.to!.length > 1 ? 'are' : 'is'} working it in` : 'Being worked in';
  return who ? `Passed to ${who}` : 'Passed on';
}

/** The changes asked for while an answer was being written, between the request and that answer. */
export function SaidInChat({ items, live = false, onLater }: { items: readonly Said[]; live?: boolean; onLater?: (id: string) => void }) {
  const changes = items.filter((s) => s.status !== 'next');
  if (!changes.length) return null;
  return (
    <div className={`flex flex-col gap-3 ${live ? '' : 'mb-[26px]'}`}>
      {changes.map((s) => (
        <div key={s.id} data-role="said" className="flex w-full flex-col items-end gap-1">
          <div className="max-w-[min(82%,600px)] whitespace-pre-wrap rounded-[14px] bg-bubble px-[15px] py-2.5 text-[15px] text-ink-50 [overflow-wrap:anywhere]">{s.text}</div>
          <div className="flex max-w-[min(100%,600px)] flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-[12.5px] text-ink-400">
            <span role={live ? 'status' : undefined} className="inline-flex min-w-0 items-center gap-1.5">
              {s.status === 'done' ? <Check size={13} className="shrink-0" aria-hidden="true" />
                : live && s.status !== 'passed' ? <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
                  : <CornerDownRight size={13} className="shrink-0" aria-hidden="true" />}
              <span className="[overflow-wrap:anywhere]">{standing(s, !live)}</span>
            </span>
            {live && onLater && (s.status === 'sorting' || s.status === 'passed') && (
              <button type="button" onClick={() => onLater(s.id)} className="rounded-md text-ink-300 underline decoration-elev/30 underline-offset-2 hover:text-ink-50">After this run instead</button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What goes next in this chat, in order. */
export function UpNextList({ items, onNow, onSend, onRemove }: {
  items: readonly UpNext[];
  /** It is for the run going on, after all. */
  onNow: (id: string) => void;
  onSend: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="rounded-xl bg-elev/[0.04] px-3 py-2">
      <div className="mb-1 text-[12px] text-ink-400" aria-hidden="true">Up next</div>
      <ul aria-label="Up next" className="m-0 flex max-h-[30vh] list-none flex-col gap-1 overflow-y-auto p-0">
        {items.map((s) => (
          <li key={s.id} className="flex min-h-7 items-center gap-2 text-[13.5px] text-ink-200">
            <Clock size={14} className="shrink-0 text-ink-500" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate" title={s.text}>{s.text}</span>
              {s.late && <span className="block text-[12px] text-ink-500">Came too late for this answer</span>}
            </span>
            {!s.waiting && !s.late && <button type="button" onClick={() => onNow(s.id)} className="cz-btn cz-btn-ghost cz-btn-sm shrink-0">Use it now</button>}
            {s.waiting === 'asks' && <button type="button" onClick={() => onSend(s.id)} className="cz-btn cz-btn-ghost cz-btn-sm shrink-0">Send</button>}
            <button type="button" aria-label={`Remove: ${s.text.slice(0, 60)}`} title="Remove" onClick={() => onRemove(s.id)} className="cz-ib cz-ib-sm shrink-0"><X size={14} /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
