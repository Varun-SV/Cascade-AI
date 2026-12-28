import { useEffect, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Landmark, X, Undo2 } from 'lucide-react';
import { useAppDispatch, useAppSelector, setPendingPlan, type PendingPlan } from '../store/index.js';
import { money } from '../lib/run-facts.js';

/**
 * The boardroom: a Complex/Moderate run pauses here (planApproval in Settings)
 * before any manager or worker spawns. Shows T1's proposed org chart — the
 * sections, worker counts, and estimated cost — plus the automated reviewer's
 * critique when present. The user can drop sections, send a steering note
 * (T1 re-plans and re-asks), approve, or reject. Answers over `plan:decision`,
 * which resolves the run paused in Cascade.requestPlanApproval; an unanswered
 * plan auto-approves server-side after 2 minutes, matching the CLI.
 */
export function PlanQuestion({ socket }: { socket: Socket | null }) {
  const dispatch = useAppDispatch();
  const pending = useAppSelector((s) => s.app.pendingPlan);
  const [dropped, setDropped] = useState<Set<number>>(new Set());
  const [noteMode, setNoteMode] = useState(false);
  const [note, setNote] = useState('');

  // Reset per-plan editing state when a new plan arrives (re-plan rounds
  // deliver a fresh payload for the same session).
  useEffect(() => { setDropped(new Set()); setNoteMode(false); setNote(''); }, [pending?.taskId, pending?.plan]);

  if (!pending) return null;

  const sections = pending.plan.sections ?? [];
  const keptCount = sections.length - dropped.size;

  const decide = (approved: boolean, steerNote?: string) => {
    let editedPlan: PendingPlan['plan'] | undefined;
    if (approved && dropped.size > 0 && keptCount > 0) {
      editedPlan = { ...pending.plan, sections: sections.filter((_, i) => !dropped.has(i)) };
    }
    socket?.emit('plan:decision', {
      sessionId: pending.sessionId,
      approved,
      note: steerNote,
      editedPlan,
    });
    dispatch(setPendingPlan(null));
  };

  const toggleDrop = (i: number) => {
    setDropped((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else if (sections.length - next.size > 1) next.add(i); // never drop the last
      return next;
    });
  };

  return (
    <section className="cx-q" role="alertdialog" aria-label="Is this plan right?">
      <div className="cx-q-in">
        <div className="cx-q-head">
          <Landmark size={17} style={{ color: 'var(--accent)' }} /> Is this plan right?
          <small>Goes ahead by itself after 2 minutes</small>
        </div>
        {pending.plan.reasoning && <p>{pending.plan.reasoning}</p>}
        {pending.critique && <p style={{ padding: '9px 12px', borderRadius: 'var(--radius-md)', background: 'var(--warn-soft)', whiteSpace: 'pre-wrap' }}><b>A second opinion.</b> {pending.critique}</p>}

        <ol style={{ margin: '12px 0 0', padding: 0, listStyle: 'none', borderTop: '1px solid var(--border)' }}>
          {sections.map((s, i) => {
            const isDropped = dropped.has(i);
            const workers = s.t3Subtasks?.length ?? 0;
            return (
              <li key={`${s.sectionTitle}-${i}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ width: 16, flexShrink: 0, color: 'var(--text-dim)', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>
                <div style={{ flex: 1, minWidth: 0, opacity: isDropped ? 0.55 : 1 }}>
                  <div style={{ color: 'var(--text)', fontSize: 13, fontWeight: 550, textDecoration: isDropped ? 'line-through' : 'none' }}>
                    {s.sectionTitle}
                    {workers > 0 && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> · {workers} worker{workers !== 1 ? 's' : ''}</span>}
                  </div>
                  {s.description && <div style={{ marginTop: 2, color: 'var(--text-muted)', fontSize: 12.5, lineHeight: 1.45 }}>{s.description}</div>}
                </div>
                {sections.length > 1 && (
                  <button
                    type="button" className="cx-icon" onClick={() => toggleDrop(i)}
                    aria-label={`${isDropped ? 'Put back' : 'Leave out'}: ${s.sectionTitle}`} title={isDropped ? 'Put it back' : 'Leave it out'}
                  >
                    {isDropped ? <Undo2 size={14} /> : <X size={14} />}
                  </button>
                )}
              </li>
            );
          })}
        </ol>

        <p>
          {pending.summary
            ? <>It takes <b>{pending.summary}</b></>
            : <>It takes <b>{keptCount} manager{keptCount !== 1 ? 's' : ''}</b> and <b>{pending.t3Count} worker{pending.t3Count !== 1 ? 's' : ''}</b>, about <b>{money(pending.estCostUsd)}</b></>}
        </p>

        {noteMode ? (
          <>
            <input
              autoFocus
              value={note}
              aria-label="What should be different?"
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && note.trim()) { e.preventDefault(); decide(true, note.trim()); }
                else if (e.key === 'Escape') { e.preventDefault(); setNoteMode(false); setNote(''); }
              }}
              placeholder="What should be different? e.g. split step 2, add tests, no docs"
              style={{ width: '100%', height: 36, marginTop: 12, padding: '0 12px', background: 'var(--bg-base)', border: '1px solid var(--border-strong)', borderRadius: 'var(--radius-md)', color: 'var(--text)', font: 'inherit', fontSize: 13 }}
            />
            <div className="cx-q-acts">
              <button type="button" className="cx-btn" onClick={() => { setNoteMode(false); setNote(''); }}>Back</button>
              <button type="button" className="cx-btn is-main" disabled={!note.trim()} onClick={() => decide(true, note.trim())}>Plan again</button>
            </div>
          </>
        ) : (
          <div className="cx-q-acts">
            <button type="button" className="cx-btn is-no" onClick={() => decide(false)}>Stop the run</button>
            <button type="button" className="cx-btn" onClick={() => setNoteMode(true)}>Change it</button>
            <button type="button" className="cx-btn is-main" onClick={() => decide(true)}>{dropped.size > 0 ? `Go ahead with ${keptCount} of ${sections.length}` : 'Go ahead'}</button>
          </div>
        )}
      </div>
    </section>
  );
}
