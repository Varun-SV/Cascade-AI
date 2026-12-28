import type { ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import { BookOpen, Bug, ChevronRight, FlaskConical, MessageSquare, PenLine } from 'lucide-react';
import { useAppSelector } from '../store/index.js';
import { ago, folderName } from '../lib/projects.js';
import { useChats } from '../lib/useChats.js';
import { CascadeMark } from './CascadeMark.js';

const IDEAS = [
  { label: 'Explain this project', icon: BookOpen, text: 'Read this project and explain how it is put together: its main parts, how they work with each other, and where to start reading.' },
  { label: 'Fix a bug', icon: Bug, text: 'Find and fix this bug, and add a test for it: ' },
  { label: 'Write tests', icon: FlaskConical, text: 'Write tests for the parts of this project that matter most and have none.' },
  { label: 'Write a draft', icon: PenLine, text: 'Write a first draft of ' },
];

/** The tiers' colours, flowing into each other: at the sides, where no words are. */
function Water() {
  const lines = Array.from({ length: 26 }, (_, n) => {
    const at = n / 25;
    const y = (x: number) => 118 + Math.sin(x * 5.2 + at * 1.5) * 46 * (1 - at * 0.75) + (at - 0.5) * 92 * Math.cos(x * Math.PI);
    return `M0 ${y(0).toFixed(1)}${Array.from({ length: 40 }, (__, i) => `L${(i + 1) * 25} ${y((i + 1) / 40).toFixed(1)}`).join('')}`;
  });
  return (
    <svg className="cx-water" viewBox="0 0 1000 240" preserveAspectRatio="none" aria-hidden>
      <defs><linearGradient id="cx-water"><stop offset="0%" stopColor="var(--t1)" stopOpacity="0.45" /><stop offset="24%" stopColor="var(--t2)" stopOpacity="0.1" /><stop offset="76%" stopColor="var(--t2)" stopOpacity="0.1" /><stop offset="100%" stopColor="var(--t3)" stopOpacity="0.45" /></linearGradient></defs>
      {lines.map((d, i) => <path key={i} d={d} fill="none" stroke="url(#cx-water)" strokeWidth="0.8" vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

/** An empty chat: the message box in the middle, ideas to start from, and the last chats. */
export function StartPage({ socket, onIdea, children }: { socket: Socket | null; onIdea: (text: string) => void; children: ReactNode }) {
  const { sessions, workspacePath } = useAppSelector((s) => s.app);
  const { openChat } = useChats(socket);
  const last = [...sessions].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 3);
  return (
    <div className="cx-thread" style={{ height: '100%' }}>
      <div className="cx-start">
        <Water />
        <div className="cx-lane">
          <div style={{ display: 'flex', justifyContent: 'center' }}><CascadeMark size={44} animate={false} /></div>
          <h1>What are we building{workspacePath ? ` in ${folderName(workspacePath)}` : ''}?</h1>
          {children}
          <div className="cx-ideas">
            {IDEAS.map(({ label, icon: Icon, text }) => <button key={label} type="button" onClick={() => onIdea(text)}><Icon size={14} /> {label}</button>)}
          </div>
          {last.length > 0 && (
            <section className="cx-last">
              <h2>Pick up where you left off</h2>
              {last.map((c) => (
                <button key={c.sessionId} type="button" className="cx-row" onClick={() => void openChat(c)}>
                  <MessageSquare size={16} />
                  <span className="cx-name">{c.title || 'Untitled chat'}<small>{[c.workspacePath && folderName(c.workspacePath), ago(c.updatedAt) === 'now' ? 'just now' : `${ago(c.updatedAt)} ago`].filter(Boolean).join(' · ')}</small></span>
                  <ChevronRight size={15} />
                </button>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
