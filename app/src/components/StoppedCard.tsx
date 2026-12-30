// Why there is no answer, or only part of one, where that is looked for: in the chat, with what to do about it.

import { CircleAlert, Gauge, RotateCw, Undo2 } from 'lucide-react';
import { openSettingsAt, useAppDispatch, useAppSelector } from '../store/index.js';

const LIMITS = {
  day: ['Today’s limit is used up', 'Nothing that costs something is started in this project until midnight, or until you raise it.'],
  chat: ['This chat’s limit is used up', 'Raise it to go on here, or start a new chat.'],
  run: ['This run reached its limit', 'The answer covers what was done until then. For larger work, raise the limit for a run.'],
  tokens: ['This run reached its limit', 'It has used the most tokens one run may. The answer covers what was done until then.'],
} as const;

/** What a person can put right in the settings, by what the run says of it. */
const ofModels = (why: string): boolean => /\b(key|provider|credit|quota|billing|model|sign(ed)? in|settings)\b/i.test(why);

export function StoppedCard({ sessionId, onAgain }: { sessionId: string; onAgain?: () => void }) {
  const dispatch = useAppDispatch();
  const stop = useAppSelector((s) => s.app.stops[sessionId]);
  if (!stop) return null;
  const again = onAgain && <button type="button" className="cx-btn" onClick={onAgain}><RotateCw size={14} /> Try again</button>;
  if (stop.of !== 'failed') {
    const [title, says] = LIMITS[stop.of];
    return (
      <section className="cx-stop" role="status">
        <Gauge size={17} /><div><h3>{title}</h3><p>{says}</p>
          <footer><button type="button" className="cx-btn is-main" onClick={() => dispatch(openSettingsAt('budget'))}>Change the limit</button>{again}</footer></div>
      </section>
    );
  }
  return (
    <section className="cx-stop is-failed" role="alert">
      <CircleAlert size={17} /><div><h3>This didn’t work</h3><p>{stop.why || 'The run stopped, and gave no reason.'}</p>
        <footer>{again}{ofModels(stop.why) && <button type="button" className="cx-btn" onClick={() => dispatch(openSettingsAt('keys'))}>Look at the providers</button>}</footer></div>
    </section>
  );
}

/** What this run can't take back, told as it begins. Auto mode goes on: it is for the person to stop it, or not. */
export function UnrecordedCard({ sessionId }: { sessionId: string }) {
  const it = useAppSelector((s) => s.app.unrecorded[sessionId]);
  if (!it) return null;
  const more = it.count - it.files.length;
  return (
    <section className="cx-stop" role="status">
      <Undo2 size={17} /><div><h3>Some changes can’t be undone here</h3>
        <p>Cascade could not read {it.files.map((f, i) => <span key={f}>{i > 0 && ', '}<code>{f}</code></span>)}{more > 0 && ` and ${more} more`} before it began. It asks before a command that names {it.count === 1 ? 'this file' : 'one of them'}. A build or a test run goes ahead, and what that changes there stays.</p></div>
    </section>
  );
}
