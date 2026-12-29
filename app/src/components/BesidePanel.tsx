import { useState } from 'react';
import { Eraser, FileDiff, List, Maximize2, Minimize2, Network, Radio, X } from 'lucide-react';
import { useAppDispatch, useAppSelector, dismissCompletedNodes, openBottomTab, setBeside, setBesideTab, type AgentNode } from '../store/index.js';
import { AgentGraph } from './AgentGraph.js';
import { AgentList } from './AgentList.js';
import { ChangesPanel } from './ChangesPanel.js';
import { HelpButton } from '../help/HelpButton.js';
import { NodeDetailPanel } from './NodeDetailPanel.js';

const over = (a: AgentNode): boolean => a.status !== 'ACTIVE' && a.status !== 'IDLE';
/** More than these are too small to read in a graph. */
const IN_GRAPH = 6;

/** Beside the chat, or in its place: who works on it, and what they changed. */
export function BesidePanel({ agents, sessionId }: { agents: AgentNode[]; sessionId: string | null }) {
  const dispatch = useAppDispatch();
  const { beside, besideTab: tab, changes } = useAppSelector((s) => s.app);
  const wide = beside === 'wide';
  const changed = changes?.sessionId === sessionId ? changes.files.length : 0;
  const tabs = [
    { id: 'agents' as const, label: 'Agents', icon: Network, count: agents.length },
    { id: 'changes' as const, label: 'Changes', icon: FileDiff, count: changed },
  ];
  return (
    <aside className={`cx-beside${wide ? ' is-wide' : ''}`} aria-label={tab === 'agents' ? 'Agents' : 'Changes'}>
      <div className="cx-beside-top">
        <div role="tablist" aria-label="Beside the chat" className="cx-tabs">
          {tabs.map(({ id, label, icon: Icon, count }) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} aria-label={count ? `${label}, ${count}` : label} onClick={() => dispatch(setBesideTab(id))}><Icon size={15} /> {label} {count > 0 && <span className="cx-chip">{count}</span>}</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" className="cx-icon" aria-pressed={wide} aria-label={wide ? 'Beside the chat' : 'Over the whole window'} title={wide ? 'Beside the chat' : 'Over the whole window'} onClick={() => dispatch(setBeside(wide ? 'open' : 'wide'))}>{wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
        <button type="button" className="cx-icon" aria-label="Close" title="Close" onClick={() => dispatch(setBeside('closed'))}><X size={16} /></button>
      </div>
      {tab === 'agents' ? <Agents agents={agents} sessionId={sessionId} /> : <ChangesPanel sessionId={sessionId} />}
    </aside>
  );
}

/** Who works on this chat, as a graph or by section, and below that the one that was picked. */
function Agents({ agents, sessionId }: { agents: AgentNode[]; sessionId: string | null }) {
  const dispatch = useAppDispatch();
  const messages = useAppSelector((s) => s.app.commsEvents.length);
  /** As the person wants it; by itself, a graph of a few and a list of many. */
  const [as, setAs] = useState<'graph' | 'list' | null>(null);
  const list = as ? as === 'list' : agents.length > IN_GRAPH;
  const done = agents.filter(over).length;
  if (!agents.length) return <p style={{ margin: 'auto', padding: 32, color: 'var(--text-muted)', fontSize: 13, lineHeight: 1.55, textAlign: 'center' }}>Those who work on your request will be here: one for a short question, a whole team for a large job.</p>;
  return (
    <>
      <div className="cx-beside-bar">
        <span>{done === agents.length ? 'All done' : `${done} of ${agents.length} done`}</span>
        <span style={{ flex: 1 }} />
        {done > 0 && <button type="button" className="cx-icon" aria-label="Hide those that are done" title="Hide those that are done" onClick={() => sessionId && dispatch(dismissCompletedNodes(sessionId))}><Eraser size={15} /></button>}
        <button type="button" className="cx-icon" aria-label="What they tell each other" title="What they tell each other" onClick={() => dispatch(openBottomTab('comms'))}><Radio size={15} />{messages > 0 && messages}</button>
        {agents.length > 1 && <button type="button" className="cx-icon" aria-label={list ? 'Show as a graph' : 'Show as a list'} title={list ? 'Show as a graph' : 'Show as a list'} onClick={() => setAs(list ? 'graph' : 'list')}>{list ? <Network size={15} /> : <List size={15} />}</button>}
        <HelpButton context="how-tiers-work" />
      </div>
      {list ? <AgentList agents={agents} /> : <div className="cx-graph agent-graph"><AgentGraph agents={agents} /></div>}
      <NodeDetailPanel />
    </>
  );
}
