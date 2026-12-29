import { useState } from 'react';
import { Check, Code2, Undo2 } from 'lucide-react';
import { useAppDispatch, useAppSelector, openInCode, pickChange, setBeside, setBesideTab, setView } from '../store/index.js';
import { canUndo, keepChanges, kindOf, nameOf, numbered, pathIn, sumOf, undoAll, undoFile, whyNot, type FileChange } from '../lib/changes.js';
import { unsent } from '../lib/unsent.js';

const Lines = ({ of }: { of: Pick<FileChange, 'added' | 'removed'> }) => (
  <span className="cx-lines"><span className="is-added" aria-label={`${of.added} lines added`}>+{of.added}</span> <span className="is-removed" aria-label={`${of.removed} lines removed`}>−{of.removed}</span></span>
);

function Told({ change }: { change: FileChange }) {
  const kind = kindOf(change);
  return <>{kind && <span className="cx-chip">{kind}</span>}{!change.noText && <Lines of={change} />}</>;
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;

/** What the runs of this chat changed, line by line, to be kept, undone, or gone on with. */
export function ChangesPanel({ sessionId }: { sessionId: string | null }) {
  const dispatch = useAppDispatch();
  const { changes, changesFile, runActive, runSessionId, beside } = useAppSelector((s) => s.app);
  /** What is to be undone, once that is confirmed: one file, or all. */
  const [asking, setAsking] = useState<{ only?: FileChange } | null>(null);
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);

  const list = changes && changes.sessionId === sessionId ? changes.files : [];
  if (!sessionId || !list.length) {
    return (
      <div className="cx-changes">
        <p style={{ margin: 'auto', padding: 32, color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.55, textAlign: 'center' }}>
          {said && <span role="status" style={{ display: 'block', marginBottom: 10, color: 'var(--text)' }}>{said}</span>}
          What Cascade changes in your files is listed here, for you to keep or undo.
        </p>
      </div>
    );
  }
  const shown = list.find((c) => c.filePath === changesFile) ?? list[0]!;
  const running = runActive && runSessionId === sessionId;
  const undoable = list.filter(canUndo);
  const act = async (what: () => Promise<string>) => { setBusy(true); setAsking(null); setSaid(''); setSaid(await what()); setBusy(false); };
  const askForMore = () => {
    if (beside === 'wide') dispatch(setBeside('open'));
    if (!unsent.of(sessionId).text.trim()) unsent.set(sessionId, { text: `In ${pathIn(changes!.folder, shown.filePath)}: ` });
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>('.cx-column textarea');
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    });
  };
  const still = running ? 'Cascade is still working on these files' : undefined;

  return (
    <div className="cx-changes">
      <div className="cx-changes-sum">{files(list.length)} changed <Lines of={sumOf(list)} /></div>
      <div className="cx-changes-list" role="listbox" aria-label="Changed files">
        {list.map((c) => (
          <button key={c.filePath} type="button" role="option" aria-selected={c === shown} className="cx-row" title={c.filePath} onClick={() => { setAsking(null); setSaid(''); dispatch(pickChange(c.filePath)); }}>
            <span className="cx-name">{nameOf(c.filePath)} <small>{pathIn(changes!.folder, c.filePath).split('/').slice(0, -1).join('/')}</small></span>
            <Told change={c} />
          </button>
        ))}
      </div>

      <div className="cx-changes-file">
        <span className="cx-name" title={shown.filePath}>{pathIn(changes!.folder, shown.filePath)}</span>
        {!shown.gone && !shown.noText && <button type="button" className="cx-icon" aria-label="Open in the editor" title="Open in the editor" onClick={() => dispatch(openInCode(shown.filePath))}><Code2 size={15} /></button>}
        {list.length > 1 && <button type="button" className="cx-icon" aria-label="Keep this file" title={still ?? 'Keep this file'} disabled={busy || running} onClick={() => void act(() => keepChanges(sessionId, shown.filePath))}><Check size={15} /></button>}
        {canUndo(shown) && <button type="button" className="cx-icon" aria-label="Undo this file" title={runActive ? 'Not while Cascade is at work' : 'Undo this file'} disabled={busy || runActive} onClick={() => setAsking({ only: shown })}><Undo2 size={15} /></button>}
      </div>
      <div className="cx-diff" key={shown.filePath} tabIndex={0} aria-label={`What changed in ${nameOf(shown.filePath)}`}>
        {shown.linked && <p>This file shares its content with a second name (a hard link), which changed with it. Undoing would put only this one back, so it can’t be undone here.</p>}
        {whyNot(shown)
          ? <p>{whyNot(shown)}</p>
          : shown.parts.map((part, i) => (
            <div key={i} className="cx-part">
              {numbered(part).map((l, n) => (
                <div key={n} className={l.sign === '+' ? 'is-added' : l.sign === '-' ? 'is-removed' : undefined}>
                  <span className="cx-no">{l.was}</span><span className="cx-no">{l.is}</span><span className="cx-sign">{l.sign}</span><code>{l.text}</code>
                </div>
              ))}
            </div>
          ))}
        {shown.more && <p>There is more. Open the file in the editor to see all of it.</p>}
      </div>

      <div className="cx-changes-foot">
        {asking ? (
          <div role="alertdialog" aria-label="Undo" style={{ display: 'contents' }}>
            <span style={{ flex: 1, minWidth: 180 }}>
              {asking.only
                ? asking.only.edited ? `${nameOf(asking.only.filePath)} ${asking.only.unsure ? 'changed while a command was running, by it or by you' : 'was changed since'}. Undoing it takes that away too.` : `Put ${nameOf(asking.only.filePath)} back as it was before?`
                : `Put ${files(undoable.length)} back as they were before? Those that you may have changed since stay.`}
            </span>
            <button type="button" className="cx-btn" onClick={() => setAsking(null)}>Cancel</button>
            <button type="button" className="cx-btn is-no" autoFocus onClick={() => void act(() => (asking.only ? undoFile(sessionId, asking.only.filePath, asking.only.edited) : undoAll(sessionId)))}>Undo</button>
          </div>
        ) : (
          <>
            <span role="status" style={{ flex: '1 1 100%', color: 'var(--text-muted)' }}>{said || (running ? 'Cascade is still working. You can keep or undo this once it is done.' : '')}</span>
            <button type="button" className="cx-btn" onClick={askForMore}>Ask for changes</button>
            <span style={{ flex: 1 }} />
            {undoable.length > 0 && <button type="button" className="cx-btn" disabled={busy || runActive} title={runActive ? 'Not while Cascade is at work' : undefined} onClick={() => setAsking(undoable.length === 1 ? { only: undoable[0] } : {})}>{undoable.length > 1 ? 'Undo all' : 'Undo'}</button>}
            <button type="button" className="cx-btn is-main" disabled={busy || running} onClick={() => void act(async () => (await keepChanges(sessionId)) || 'Kept.')}>{list.length > 1 ? 'Keep all' : 'Keep'}</button>
          </>
        )}
      </div>
    </div>
  );
}

const IN_CARD = 4;

/** Under the answer: what came of it in the files, and the way to look at it. */
export function ChangesCard({ sessionId }: { sessionId: string }) {
  const dispatch = useAppDispatch();
  const changes = useAppSelector((s) => s.app.changes);
  if (changes?.sessionId !== sessionId || !changes.files.length) return null;
  // Beside the chat, also where this card stands beside the code.
  const look = (filePath: string | null) => { dispatch(setView('chat')); dispatch(pickChange(filePath)); dispatch(setBesideTab('changes')); dispatch(setBeside('open')); };
  return (
    <section className="cx-result" aria-label="Changed files">
      <header><strong>{files(changes.files.length)} changed</strong> <Lines of={sumOf(changes.files)} /></header>
      {changes.files.slice(0, IN_CARD).map((c) => (
        <button key={c.filePath} type="button" title={c.filePath} onClick={() => look(c.filePath)}><span className="cx-name">{pathIn(changes.folder, c.filePath)}</span><Told change={c} /></button>
      ))}
      <footer>
        <span>{changes.files.length > IN_CARD && `and ${changes.files.length - IN_CARD} more`}</span>
        <button type="button" className="cx-btn is-main" onClick={() => look(null)}>Review changes</button>
      </footer>
    </section>
  );
}
