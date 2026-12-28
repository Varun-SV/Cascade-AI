import { Eraser, Maximize2, Minimize2, Radio, X } from 'lucide-react';
import { useAppDispatch, useAppSelector, dismissCompletedNodes, openBottomTab, setBeside, type AgentNode } from '../store/index.js';
import { AgentGraph } from './AgentGraph.js';
import { HelpButton } from '../help/HelpButton.js';
import { NodeDetailPanel } from './NodeDetailPanel.js';

const over = (a: AgentNode): boolean => a.status !== 'ACTIVE' && a.status !== 'IDLE';

/** Who works on this chat, beside it: the graph, and below it the one that was picked. */
export function AgentsPanel({ agents, sessionId }: { agents: AgentNode[]; sessionId: string | null }) {
  const dispatch = useAppDispatch();
  const wide = useAppSelector((s) => s.app.beside === 'wide');
  const messages = useAppSelector((s) => s.app.commsEvents.length);
  const done = agents.filter(over).length;
  return (
    <aside className={`cx-beside${wide ? ' is-wide' : ''}`} aria-label="Agents">
      <div className="cx-beside-top">
        Agents
        {agents.length > 0 && <span className="cx-chip" style={{ fontWeight: 450 }}>{done === agents.length ? `${agents.length} done` : `${done} of ${agents.length} done`}</span>}
        <span style={{ flex: 1 }} />
        {done > 0 && <button type="button" className="cx-icon" aria-label="Hide those that are done" title="Hide those that are done" onClick={() => sessionId && dispatch(dismissCompletedNodes(sessionId))}><Eraser size={15} /></button>}
        <button type="button" className="cx-icon" aria-label="What they tell each other" title="What they tell each other" onClick={() => dispatch(openBottomTab('comms'))}><Radio size={15} />{messages > 0 && messages}</button>
        <HelpButton context="how-tiers-work" />
        <button type="button" className="cx-icon" aria-pressed={wide} aria-label={wide ? 'Beside the chat' : 'Over the whole window'} title={wide ? 'Beside the chat' : 'Over the whole window'} onClick={() => dispatch(setBeside(wide ? 'open' : 'wide'))}>{wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button type="button" className="cx-icon" aria-label="Close" title="Close" onClick={() => dispatch(setBeside('closed'))}><X size={16} /></button>
      </div>
      <div className="cx-graph agent-graph">
        {agents.length > 0
          ? <AgentGraph agents={agents} />
          : <p style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 32, color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.55, textAlign: 'center' }}>Those who work on your request will be here: one for a short question, a whole team for a large job.</p>}
      </div>
      <NodeDetailPanel />
    </aside>
  );
}
