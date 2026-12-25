import { useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Send, Network, Eraser } from 'lucide-react';
import { messageSent } from '@cascade/speech';
import { DictationButton, DictationStatus, useDictation } from '../components/Dictation.js';
import { AgentGraph } from '../components/AgentGraph.js';
import { NodeDetailPanel } from '../components/NodeDetailPanel.js';
import { HelpButton } from '../help/HelpButton.js';
import { useAppDispatch, useAppSelector, setForceTier, dismissCompletedNodes } from '../store/index.js';
import { standing } from '@cascade/steering';
import { useAsk } from '../lib/useAsk.js';
import { UpNextList } from '../components/SaidList.js';
import { DEPTHS, DEPTH_HINT, type ForceTier } from '../lib/depth.js';

const TIERS: { id: string; label: string; color: string }[] = [
  { id: 'T1', label: 'Planner', color: 'var(--t1)' },
  { id: 'T2', label: 'Manager', color: 'var(--t2)' },
  { id: 'T3', label: 'Worker',  color: 'var(--t3)' },
];

export function CockpitView({ socket }: { socket: Socket | null }) {
  const dispatch = useAppDispatch();
  const [prompt, setPrompt] = useState('');
  const [focused, setFocused] = useState(false);
  const { ask, say, setCourse, takeBack, sendWaiting, running, saidHere } = useAsk(socket);
  const asked = saidHere.filter((s) => s.status !== 'next');
  const allAgents = useAppSelector((s) => s.app.agents);
  const dismissedNodeIds = useAppSelector((s) => s.app.dismissedNodeIds);
  const messages = useAppSelector((s) => s.app.messages);
  const { activeSessionId, sessionId, forceTier } = useAppSelector((s) => s.app);
  const currentSessionId = activeSessionId ?? sessionId;
  // Scope the graph to the session actually open — a brand-new chat has no
  // session id anything is tagged with yet (clean graph for free), and
  // switching back to an existing chat shows only its own nodes instead of
  // every node from every past run in this app instance.
  const agents = allAgents.filter((a) => a.sessionId === currentSessionId && !dismissedNodeIds.includes(a.id));
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const hasCleanableNodes = agents.some((a) => a.status === 'COMPLETED' || a.status === 'FAILED' || a.status === 'ESCALATED' || a.status === 'BLOCKED');

  const boxRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(prompt, setPrompt, boxRef, currentSessionId ?? '');

  const submit = () => {
    if (!canSend) return;
    messageSent(dictation.takeDictated());
    const text = prompt.trim();
    setPrompt('');
    // Kept in the shared transcript, so it shows here (just above the graph) and in the Chat view.
    if (running) say(text); else ask(text, { model: 'auto' });
  };

  const canSend = !!prompt.trim() && !!socket && !dictation.pending;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Header */}
      <div style={{
        height: 35, padding: '0 16px', borderBottom: '1px solid var(--border)',
        background: 'var(--bg-surface)',
        display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0,
      }}>
        <Network size={14} style={{ color: 'var(--accent)' }} />
        <span style={{ fontWeight: 700, fontSize: 12, letterSpacing: '-0.1px' }}>Mission Control</span>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', gap: 12, marginRight: 4 }}>
          {TIERS.map((t) => (
            <span key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10, color: 'var(--text-muted)' }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: t.color }} />
              <b style={{ color: t.color, fontWeight: 700 }}>{t.id}</b> {t.label}
            </span>
          ))}
        </div>
        {hasCleanableNodes && (
          <button
            onClick={() => currentSessionId && dispatch(dismissCompletedNodes(currentSessionId))}
            title="Hide finished nodes from this session's graph"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              background: 'var(--bg-overlay)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)',
              color: 'var(--text-muted)', padding: '4px 8px', fontSize: 10.5, cursor: 'pointer',
            }}
          >
            <Eraser size={11} /> Clean up session
          </button>
        )}
        <HelpButton context="cockpit" />
      </div>

      {/* Inline echo of the latest prompt so cockpit sends are never invisible. */}
      {lastUser && (
        <div style={{ padding: '6px 16px', borderBottom: '1px solid var(--border)', background: 'var(--bg-base)', display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <span style={{ color: 'var(--accent)', fontWeight: 700, fontSize: 11 }}>You</span>
          <span style={{ flex: 1, fontSize: 11.5, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lastUser.content}</span>
          <span style={{ fontSize: 10.5, color: 'var(--text-dim)' }}>· full reply in Chat</span>
        </div>
      )}

      {/* Agent graph area with dot-grid background */}
      <div className="agent-graph" style={{
        flex: 1, overflow: 'hidden', position: 'relative',
        backgroundImage: 'radial-gradient(circle, var(--border-strong) 1px, transparent 1px)',
        backgroundSize: '22px 22px',
        backgroundColor: 'var(--bg-base)',
      }}>
        {agents.length === 0 ? (
          <div style={{
            position: 'absolute', inset: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexDirection: 'column', padding: 24,
            animation: 'fadeIn 0.4s cubic-bezier(0.16, 1, 0.3, 1)',
          }}>
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              flexDirection: 'column', gap: 16, padding: '32px 40px',
              background: 'linear-gradient(145deg, rgba(var(--accent-rgb), 0.02), rgba(var(--accent-rgb), 0.08))',
              border: '1px solid rgba(var(--accent-rgb), 0.2)',
              borderRadius: 'var(--radius-lg)',
              boxShadow: '0 8px 32px rgba(0,0,0,0.05), inset 0 1px 1px rgba(255,255,255,0.05)',
              backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
            }}>
              <div style={{
                position: 'relative', width: 72, height: 72, borderRadius: '24px',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'linear-gradient(135deg, var(--accent), var(--accent-2))', color: '#fff',
                boxShadow: '0 12px 24px rgba(var(--accent-rgb), 0.3), inset 0 2px 4px rgba(255,255,255,0.2)',
              }}>
                <div style={{
                  position: 'absolute', inset: -10, borderRadius: 'inherit',
                  background: 'var(--accent)', opacity: 0.2, filter: 'blur(16px)',
                  animation: 'pulse 3s ease-in-out infinite'
                }} />
                <Network size={34} style={{ filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.2))' }} />
              </div>
              <div style={{ textAlign: 'center', marginTop: 4 }}>
                <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', marginBottom: 8, letterSpacing: '-0.3px' }}>Awaiting Assignment</div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)', maxWidth: 280, lineHeight: 1.5 }}>Describe a task below to orchestrate the AI agent hierarchy and watch them work.</div>
              </div>
            </div>
          </div>
        ) : (
          <AgentGraph agents={agents} />
        )}
        <NodeDetailPanel />
      </div>

      {/* Changes asked for while the run works, and what goes after it. */}
      {asked.length > 0 && (
        <div role="status" style={{ padding: '6px 12px', borderTop: '1px solid var(--border)', background: 'var(--bg-base)', display: 'flex', flexDirection: 'column', gap: 4, maxHeight: '20vh', overflowY: 'auto', flexShrink: 0 }}>
          {asked.map((s) => (
            <div key={s.id} style={{ display: 'flex', gap: 8, fontSize: 11.5 }}>
              <span title={s.text} style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' }}>{s.text}</span>
              <span style={{ flexShrink: 0, color: 'var(--text-dim)' }}>{standing(s)}</span>
            </div>
          ))}
        </div>
      )}
      <UpNextList items={saidHere} onNow={(id) => setCourse(id, 'change')} onSend={sendWaiting} onRemove={takeBack} />

      {dictation.supported && <DictationStatus />}
      {/* Task input bar */}
      <div className="task-input-bar" style={{
        height: 50, padding: '0 12px',
        borderTop: '1px solid var(--border)',
        background: 'var(--bg-surface)',
        display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0,
      }}>
        <select
          value={forceTier}
          onChange={(e) => dispatch(setForceTier(e.target.value as ForceTier))}
          aria-label="Depth"
          title={`Depth. ${DEPTH_HINT}`}
          style={{
            flexShrink: 0, background: 'var(--bg-overlay)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)', color: 'var(--text)', padding: '5px 6px', fontSize: 11.5, outline: 'none',
          }}
        >
          {DEPTHS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
        </select>
        <textarea
          ref={boxRef}
          value={prompt}
          readOnly={dictation.pending}
          onChange={(e) => setPrompt(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.shiftKey) return;
            if (dictation.onKey(e.key)) e.preventDefault();
            else if (e.key === 'Enter') { e.preventDefault(); submit(); }
          }}
          placeholder={running ? 'Change something, or say what comes next' : 'Describe the task for Cascade…  (Enter · Shift+Enter for newline)'}
          rows={1}
          style={{
            flex: 1, resize: 'none', background: 'var(--bg-overlay)',
            border: `1px solid ${focused ? 'var(--accent)' : 'var(--border)'}`,
            borderRadius: 'var(--radius-sm)',
            color: 'var(--text)', padding: '6px 10px', fontSize: 12.5,
            fontFamily: 'inherit', outline: 'none', lineHeight: 1.5,
            boxShadow: focused ? 'var(--glow-accent)' : 'none',
            transition: 'border-color var(--dur), box-shadow var(--dur)',
          }}
        />
        <DictationButton control={dictation} size={30} icon={13} />
        <button
          onClick={submit}
          disabled={!canSend}
          title="Submit task"
          style={{
            width: 30, height: 30,
            background: canSend ? 'linear-gradient(135deg, var(--accent), var(--accent-2))' : 'var(--bg-raised)',
            color: canSend ? '#fff' : 'var(--text-dim)',
            border: canSend ? 'none' : '1px solid var(--border)', borderRadius: 'var(--radius-sm)',
            cursor: canSend ? 'pointer' : 'default',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0,
            transition: 'background var(--dur), transform var(--dur)',
          }}
          onMouseEnter={(e) => { if (canSend) (e.currentTarget as HTMLElement).style.transform = 'translateY(-1px)'; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.transform = 'none'; }}
        >
          <Send size={13} />
        </button>
      </div>
    </div>
  );
}
