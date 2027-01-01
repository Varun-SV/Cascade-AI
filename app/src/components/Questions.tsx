import { useState } from 'react';
import { whoAsks, wishOf } from '../lib/asked.js';
import type { Socket } from 'socket.io-client';
import { ShieldAlert } from 'lucide-react';
import {
  useAppDispatch, useAppSelector, dequeueApproval, setBeside, setShowContinue, setShowPalette, setShowWhyPanel, setView,
  type AppState,
} from '../store/index.js';
import { useChats } from '../lib/useChats.js';
import { openSession } from '../utils/sessionLoad.js';
import { PlanQuestion } from './PlanQuestion.js';
import { SectionQuestion } from './SectionQuestion.js';

/** What a run waits for, one at a time: its plan, a section that stopped, or leave to use a tool. */
export type Asked = { kind: 'section' | 'plan' | 'tool'; sessionId?: string };
export function askedNow(app: Pick<AppState, 'pendingEscalations' | 'pendingPlan' | 'pendingApprovals'>, where: (sessionId?: string) => boolean = () => true): Asked | null {
  // A section comes first: it is the only one that goes on without an answer to its loss.
  const section = app.pendingEscalations.find((e) => where(e.sessionId));
  if (section) return { kind: 'section', sessionId: section.sessionId };
  if (app.pendingPlan && where(app.pendingPlan.sessionId)) return { kind: 'plan', sessionId: app.pendingPlan.sessionId };
  const tool = app.pendingApprovals.find((a) => where(a.sessionId));
  return tool ? { kind: 'tool', sessionId: tool.sessionId } : null;
}

/** The chat a question belongs to is on screen, with nothing over it: it is asked there. */
export function askedInChat(app: AppState): boolean {
  const chat = (app.view === 'chat' && app.beside !== 'wide') || (app.view === 'code' && app.codeChatVisible);
  return chat && !app.showSettings && !app.showPalette && !app.showContinue && !app.showWhyPanel;
}

/** `keys`: whether a key pressed anywhere is for this one. With two to be seen, it is for the one of the chat on screen. */
const Question = ({ kind, sessionId, socket, keys }: Asked & { socket: Socket | null; keys: boolean }) => (
  kind === 'section' ? <SectionQuestion socket={socket} sessionId={sessionId} keys={keys} /> : kind === 'plan' ? <PlanQuestion socket={socket} /> : <ToolQuestion socket={socket} sessionId={sessionId} />
);

/** Those of the chat on screen, over its message box. */
export function QuestionInChat({ socket }: { socket: Socket | null }) {
  const app = useAppSelector((s) => s.app);
  const here = app.activeSessionId ?? app.sessionId;
  const asked = askedInChat(app) ? askedNow(app, (id) => !id || id === here) : null;
  return asked && <Question {...asked} socket={socket} keys />;
}

/** All others, over whatever is on screen: a run that waits must never do so unseen. */
export function QuestionInCorner({ socket }: { socket: Socket | null }) {
  const dispatch = useAppDispatch();
  const { openChat } = useChats(socket);
  const app = useAppSelector((s) => s.app);
  const here = app.activeSessionId ?? app.sessionId;
  const inChat = (id?: string) => askedInChat(app) && (!id || id === here);
  const asked = askedNow(app, (id) => !inChat(id));
  if (!asked) return null;
  const chat = asked.sessionId ? app.sessions.find((s) => s.sessionId === asked.sessionId) : undefined;
  const elsewhere = asked.sessionId && asked.sessionId !== here;
  // To its chat, with nothing left over it.
  const goThere = () => {
    dispatch(setShowPalette(false)); dispatch(setShowContinue(false)); dispatch(setShowWhyPanel(false));
    dispatch(setView('chat'));
    if (app.beside === 'wide') dispatch(setBeside('open'));
    if (elsewhere) void (chat ? openChat(chat) : openSession(socket, asked.sessionId!));
  };
  return (
    <div className="cx-corner">
      <div className="cx-q" style={{ maxHeight: 'none', overflow: 'visible' }}>
        {/* Not from the settings: what was changed there and not saved would be lost. */}
        {!app.showSettings && (
          <button
            type="button" className="cx-row" style={{ minHeight: 38, padding: '0 17px', borderRadius: '14px 14px 0 0', borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: 12.5 }}
            onClick={goThere}
          >
            <span className="cx-dot is-asking" /><span className="cx-name">{chat?.title || 'Your chat'} is waiting</span><span style={{ color: 'var(--accent)' }}>Open</span>
          </button>
        )}
        <div style={{ margin: -1 }}><Question {...asked} socket={socket} keys={!askedNow(app, inChat)} /></div>
      </div>
    </div>
  );
}

const FIRST_LINES = 200;
const VERDICT = { approve: { says: 'would allow it', color: 'var(--success)' }, deny: { says: 'would not', color: 'var(--danger)' }, unsure: { says: 'is not sure', color: 'var(--text-muted)' } } as const;

/**
 * A tool that can change or cost something waits for the person: no agent allows it by itself. Those
 * above the one that asks have said what they think of it. Answered over `permission:decision`.
 * No key answers it, but on its own buttons: the person may be typing right below it.
 */
function ToolQuestion({ socket, sessionId }: { socket: Socket | null; sessionId?: string }) {
  const dispatch = useAppDispatch();
  const { pendingApprovals, agents, workspacePath } = useAppSelector((s) => s.app);
  /** The question of which all lines are shown. */
  const [whole, setWhole] = useState<string | null>(null);
  const mine = pendingApprovals.filter((a) => a.sessionId === sessionId);
  const ask = mine[0];
  if (!ask) return null;
  const decide = (approved: boolean, always = false) => {
    socket?.emit('permission:decision', { requestId: ask.id, approved, always });
    dispatch(dequeueApproval(ask.id));
  };
  const { does, what, all, lines, typed, rest } = wishOf(ask.toolName, ask.input, workspacePath ?? '');
  // A long one in part at first. What there is to allow can all be looked at.
  const more = whole === ask.id ? 0 : Math.max(0, lines.length - FIRST_LINES);
  return (
    <section key={ask.id} className="cx-q" role="alertdialog" aria-label={`Allow ${ask.toolName}?`}>
      <div className="cx-q-in">
        <div className="cx-q-head"><ShieldAlert size={17} /> Allow this?{mine.length > 1 && <small>{mine.length - 1} more after it</small>}</div>
        <p><b>{whoAsks(ask, agents)}</b> wants to {does}{what && <> <b className="cx-what">{what}</b></>}.</p>
        {typed && <pre>{typed}</pre>}
        {lines.length > 0 && (
          <div className="cx-diff" tabIndex={0} aria-label="What it would change">
            <div className="cx-part">
              {(more ? lines.slice(0, FIRST_LINES) : lines).map((l, i) => <div key={i} className={l[0] === '+' ? 'is-added' : 'is-removed'}><span className="cx-sign">{l[0]}</span><code>{l.slice(1)}</code></div>)}
            </div>
            {more > 0 && <p><button type="button" className="cx-btn" onClick={() => setWhole(ask.id)}>Show the other {more} lines</button></p>}
          </div>
        )}
        {rest && <pre>{rest}</pre>}
        {ask.commandSummary && <p style={{ overflowWrap: 'anywhere' }}><b>AI summary</b> <bdi>{ask.commandSummary}</bdi></p>}
        {ask.because && <p className="cx-q-why">Why it asks: {ask.because}.</p>}
        {ask.unrecorded && !ask.because && <p className="cx-q-why">Auto mode asks about every change here, because Cascade could not record this folder first, to be able to undo it: {ask.unrecorded}.</p>}
        {!!ask.trail?.length && (
          <ul>
            {ask.trail.map((t, i) => <li key={i}>{t.tier === 'T1' ? 'The planner' : 'The manager'} <span style={{ color: VERDICT[t.verdict]?.color }}>{VERDICT[t.verdict]?.says ?? t.verdict}</span>{t.reason ? `: ${t.reason}` : ''}</li>)}
          </ul>
        )}
        <div className="cx-q-acts">
          <button type="button" className="cx-btn is-no" onClick={() => decide(false)}>Deny</button>
          <button type="button" className="cx-btn" title={`Every further use of ${ask.toolName} goes ahead without asking, until this run is over`} onClick={() => decide(true, true)}>Allow {all} for this run</button>
          <button type="button" className="cx-btn is-main" onClick={() => decide(true)}>Allow once</button>
        </div>
      </div>
    </section>
  );
}
