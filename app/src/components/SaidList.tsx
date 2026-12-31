import type { CSSProperties } from 'react';
import { Check, Clock, CornerDownRight, Loader2, X } from 'lucide-react';
import { standing, type Said, type SaidHere } from '@cascade/steering';

const quiet: CSSProperties = { background: 'none', border: 'none', padding: 0, color: 'var(--text-muted)', fontSize: 11, fontFamily: 'inherit', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 };

/** What the user asked to have changed while the answer is being written, and where each stands. */
export function SaidInChat({ items, onLater }: { items: readonly Said[]; onLater?: (id: string) => void }) {
  return items.filter((s) => s.status !== 'next').map((s) => (
    <div key={s.id} style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
      <div style={{ maxWidth: '82%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'var(--accent-soft)', color: 'var(--text)', borderRadius: 'var(--radius-md)', padding: '8px 12px', fontSize: 13 }}>{s.text}</div>
      {s.status === 'answered' ? (
        <div role={onLater ? 'status' : undefined} style={{ alignSelf: 'flex-start', maxWidth: '100%', overflowWrap: 'anywhere', color: 'var(--text)', fontSize: 13, lineHeight: 1.6 }}>{standing(s)}</div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--text-muted)' }}>
          <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            {s.status === 'done' || s.status === 'noted' ? <Check size={12} /> : s.status === 'passed' ? <CornerDownRight size={12} /> : <Loader2 size={12} style={{ animation: 'spin 1s linear infinite' }} />}
            {standing(s)}
          </span>
          {onLater && (s.status === 'sorting' || s.status === 'passed' || s.status === 'noted') && <button type="button" style={quiet} onClick={() => onLater(s.id)}>{s.status === 'noted' ? 'Send it after this run' : 'After this run instead'}</button>}
        </div>
      )}
    </div>
  ));
}

/** What goes once the run is over, in order. */
export function UpNextList({ items, onNow, onSend, onRemove }: { items: readonly SaidHere[]; onNow: (id: string) => void; onSend: (id: string) => void; onRemove: (id: string) => void }) {
  const next = items.filter((s) => s.status === 'next');
  if (!next.length) return null;
  return (
    <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg-surface)', flexShrink: 0 }}>
      <div style={{ fontSize: 10.5, color: 'var(--text-dim)', marginBottom: 4 }} aria-hidden="true">Up next</div>
      <ul aria-label="Up next" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '30vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
        {next.map((s) => (
          <li key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text)' }}>
            <Clock size={12} style={{ flexShrink: 0, color: 'var(--text-dim)' }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span title={s.text} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.text}</span>
              {s.late && <span style={{ display: 'block', fontSize: 10.5, color: 'var(--text-dim)' }}>Came too late for this answer</span>}
            </span>
            {!s.waiting && !s.late && <button type="button" style={quiet} onClick={() => onNow(s.id)}>Use it now</button>}
            {s.waiting === 'asks' && <button type="button" style={quiet} onClick={() => onSend(s.id)}>Send</button>}
            <button type="button" aria-label={`Remove: ${s.text.slice(0, 60)}`} title="Remove" onClick={() => onRemove(s.id)} style={{ ...quiet, display: 'flex' }}><X size={13} /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
