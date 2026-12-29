import { useRef } from 'react';
import { X } from 'lucide-react';
import { useFollowEnd } from '@cascade/follow';
import { useAppDispatch, useAppSelector, selectNode } from '../store/index.js';
import { STANDS, TierMark } from './AgentGraph.js';

/**
 * The stream without its `<think>` blocks, which the Thinking section shows.
 * An unclosed block at the end is thinking still under way.
 */
function withoutThinking(stream: string): string {
  return stream.replace(/<think>[\s\S]*?<\/think>\s*/gi, '').replace(/<think>[\s\S]*$/i, '').trim();
}

/**
 * Live detail for the agent selected in the graph, below it — its role,
 * status, current action, accumulated output stream, and recent peer messages.
 * Fixes "click a node, see nothing": every tier's stream is captured
 * (appendAgentStream) even though only the presenter reaches the chat.
 */
export function NodeDetailPanel() {
  const dispatch = useAppDispatch();
  const selectedId = useAppSelector((s) => s.app.selectedNodeId);
  const node = useAppSelector((s) => s.app.agents.find((a) => a.id === s.app.selectedNodeId));
  const peerEdges = useAppSelector((s) => s.app.peerEdges);
  const here = useAppSelector((s) => s.app.activeSessionId ?? s.app.sessionId);
  const agents = useAppSelector((s) => s.app.agents);
  const nameOf = (id: string): string => (id === '*' ? 'all' : agents.find((a) => a.id === id)?.label ?? id);
  const streamRef = useRef<HTMLDivElement>(null);
  const thinkingRef = useRef<HTMLDivElement>(null);

  useFollowEnd(streamRef, selectedId);
  useFollowEnd(thinkingRef, selectedId);

  // One of another chat's is not told of here.
  if (!selectedId || !node || node.sessionId !== here) return null;

  const nodePeers = peerEdges.filter((e) => e.fromId === node.id || e.toId === node.id).slice(-8).reverse();
  const stands = STANDS[node.status] ?? STANDS.IDLE;

  return (
    <section className="cx-detail" aria-label={node.label}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 12px 4px 18px' }}>
        <TierMark tier={node.tier} />
        <span className="cx-name" style={{ fontSize: 13.5, fontWeight: 580 }} title={node.label}>{node.label}</span>
        <span style={{ color: stands.color, fontSize: 12.5 }}>{stands.word}{node.status === 'ACTIVE' && node.progressPct !== undefined ? ` · ${node.progressPct}%` : ''}</span>
        <button type="button" className="cx-icon" aria-label="Close" title="Close" onClick={() => dispatch(selectNode(null))}><X size={15} /></button>
      </div>
      {(node.model || (node.status === 'ACTIVE' && node.currentAction)) && (
        <div style={{ padding: '0 18px 4px', color: 'var(--text-muted)', fontSize: 12.5, lineHeight: 1.5 }}>
          {node.model && <div title="The model this agent works with" style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>{node.model}</div>}
          {node.status === 'ACTIVE' && node.currentAction}
        </div>
      )}

      {node.thinking && (
        <>
          <h3>{node.status === 'ACTIVE' ? 'Thinking…' : 'What it thought'}</h3>
          <div ref={thinkingRef} className="cx-detail-text" style={{ maxHeight: '38%', color: 'var(--text-muted)' }}><div>{node.thinking}</div></div>
        </>
      )}
      <h3>What it wrote</h3>
      <div ref={streamRef} className="cx-detail-text" style={{ flex: 1 }}>
        <div>{withoutThinking(node.stream ?? '') || <span style={{ color: 'var(--text-muted)' }}>Nothing yet.</span>}</div>
      </div>

      {nodePeers.length > 0 && (
        <>
          <h3>With other agents</h3>
          <div className="cx-detail-text" style={{ maxHeight: 110, flexShrink: 0 }}>
            {nodePeers.map((e) => <div key={e.id} className="cx-name">{e.fromId === node.id ? `To ${nameOf(e.toId)}` : `From ${nameOf(e.fromId)}`}{e.syncType ? `: ${e.syncType.toLowerCase().replace(/_/g, ' ')}` : ''}</div>)}
          </div>
        </>
      )}
    </section>
  );
}
