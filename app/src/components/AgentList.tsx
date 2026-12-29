import { useAppDispatch, useAppSelector, selectNode, type AgentNode } from '../store/index.js';
import { STANDS, TierMark } from './AgentGraph.js';

function Row({ agent }: { agent: AgentNode }) {
  const dispatch = useAppDispatch();
  const chosen = useAppSelector((s) => s.app.selectedNodeId === agent.id);
  const stands = STANDS[agent.status] ?? STANDS.IDLE;
  const Mark = stands.icon;
  const working = agent.status === 'ACTIVE';
  return (
    <button type="button" className="cx-worker" aria-pressed={chosen} title={agent.label} onClick={() => dispatch(selectNode(chosen ? null : agent.id))}>
      {agent.tier !== 'T3' && <TierMark tier={agent.tier} />}
      <span style={{ flex: 1, minWidth: 0 }}><strong>{agent.label}</strong>{working && agent.currentAction && <small>{agent.currentAction}</small>}</span>
      <span style={{ color: stands.color }}><Mark size={14} aria-hidden className={working ? 'spin' : undefined} style={{ animationDuration: '2.4s' }} /> {stands.word}{working && agent.progressPct !== undefined && ` ${agent.progressPct}%`}</span>
    </button>
  );
}

/** A large team by its sections, where a graph would be too small to read: each manager with their workers. */
export function AgentList({ agents }: { agents: AgentNode[] }) {
  const managers = agents.filter((a) => a.tier === 'T2');
  const under = (m: AgentNode) => agents.filter((a) => a.tier === 'T3' && a.parentId === m.id);
  const alone = agents.filter((a) => a.tier === 'T3' && !managers.some((m) => m.id === a.parentId));
  return (
    <div className="cx-team">
      {agents.filter((a) => a.tier === 'T1').map((a) => <section key={a.id} className="is-all"><Row agent={a} /></section>)}
      {managers.map((m) => <section key={m.id} aria-label={m.label}><Row agent={m} />{under(m).map((a) => <Row key={a.id} agent={a} />)}</section>)}
      {alone.length > 0 && <section>{alone.map((a) => <Row key={a.id} agent={a} />)}</section>}
    </div>
  );
}
