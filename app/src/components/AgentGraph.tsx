import { useEffect, useMemo } from 'react';
import ReactFlow, {
  Controls, useReactFlow, useStore,
  type Node, type Edge, type NodeTypes, type NodeMouseHandler,
  Handle, Position,
} from 'reactflow';
import 'reactflow/dist/style.css';
import { Check, CircleDashed, Clock, Hammer, ListTree, Network, SkipForward, TriangleAlert, X } from 'lucide-react';
import { useAppDispatch, useAppSelector, selectNode, type AgentNode } from '../store/index.js';

const TIER_COLORS: Record<string, string> = { T1: 'var(--t1)', T2: 'var(--t2)', T3: 'var(--t3)' };
/** The planner, a manager, a worker. */
export const TIER_ICON = { T1: ListTree, T2: Network, T3: Hammer } as const;

/** How each stands, in a word and a mark: never by colour alone. */
export const STANDS: Record<AgentNode['status'], { word: string; icon: typeof Check; color: string }> = {
  ACTIVE: { word: 'Working', icon: CircleDashed, color: 'var(--accent)' },
  COMPLETED: { word: 'Done', icon: Check, color: 'var(--success)' },
  FAILED: { word: 'Failed', icon: X, color: 'var(--danger)' },
  ESCALATED: { word: 'Needs a decision', icon: TriangleAlert, color: 'var(--warn)' },
  // Muted, deliberately not the error red — skipped is not broken.
  BLOCKED: { word: 'Skipped', icon: SkipForward, color: 'var(--text-dim)' },
  IDLE: { word: 'Waiting', icon: Clock, color: 'var(--text-dim)' },
};

export function TierMark({ tier }: { tier: AgentNode['tier'] }) {
  const Icon = TIER_ICON[tier] ?? Hammer;
  return <span className={`cx-tier ${tier}`} title={tier === 'T1' ? 'Planner' : tier === 'T2' ? 'Manager' : 'Worker'}><Icon size={15} /></span>;
}

function AgentNodeCard({ data, selected }: { data: AgentNode; selected?: boolean }) {
  const stands = STANDS[data.status] ?? STANDS.IDLE;
  const Mark = stands.icon;
  return (
    <div className={`cx-agent${selected ? ' is-chosen' : ''}`}>
      <Handle type="target" position={Position.Top} />
      <div>
        <TierMark tier={data.tier} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <strong title={data.label}>{data.label}</strong>
          <small title={data.currentAction}>{data.status === 'ACTIVE' && data.currentAction ? data.currentAction : stands.word}</small>
        </span>
        <Mark size={14} className={data.status === 'ACTIVE' ? 'spin' : undefined} style={{ flexShrink: 0, color: stands.color, animationDuration: '2.4s' }} aria-label={stands.word} />
      </div>
      {data.status === 'ACTIVE' && data.progressPct !== undefined && <div className="cx-bar"><div style={{ width: `${data.progressPct}%` }} /></div>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const NODE_TYPES: NodeTypes = { agent: AgentNodeCard };

const TIER_Y: Record<string, number> = { T1: 40, T2: 170, T3: 300 };
const H_GAP = 208;
const CENTER_X = 600;

export function AgentGraph({ agents }: { agents: AgentNode[] }) {
  const dispatch = useAppDispatch();
  const selectedNodeId = useAppSelector((s) => s.app.selectedNodeId);
  const peerEdges = useAppSelector((s) => s.app.peerEdges);
  const onNodeClick: NodeMouseHandler = (_e, node) => dispatch(selectNode(node.id));

  const nodes: Node[] = useMemo(() => {
    const byTier = { T1: [] as AgentNode[], T2: [] as AgentNode[], T3: [] as AgentNode[] };
    for (const a of agents) byTier[a.tier]?.push(a);
    return agents.map((a) => {
      const group = byTier[a.tier];
      const idx = group.indexOf(a);
      const count = group.length;
      const x = CENTER_X - ((count - 1) * H_GAP) / 2 + idx * H_GAP;
      return {
        id: a.id, type: 'agent', position: { x, y: TIER_Y[a.tier] ?? 40 }, data: a,
        selected: a.id === selectedNodeId,
      };
    });
  }, [agents, selectedNodeId]);

  const edges: Edge[] = useMemo(() => {
    const hierarchy: Edge[] = agents
      .filter((a) => a.parentId)
      .map((a) => ({
        id: `${a.parentId}-${a.id}`,
        source: a.parentId!,
        target: a.id,
        style: { stroke: TIER_COLORS[a.tier] ?? 'var(--accent)', strokeWidth: 1.5, opacity: 0.7 },
        animated: a.status === 'ACTIVE',
      }));
    // Transient peer edges (T3↔T3 / T2↔T2). Broadcasts (toId '*') are skipped
    // as edges — they'd have no single target — and just show in node detail.
    const known = new Set(agents.map((a) => a.id));
    const peers: Edge[] = peerEdges
      .filter((e) => e.toId !== '*' && known.has(e.fromId) && known.has(e.toId))
      .map((e) => ({
        id: `peer-${e.id}`,
        source: e.fromId,
        target: e.toId,
        animated: true,
        style: { stroke: 'var(--accent)', strokeWidth: 2, strokeDasharray: '4 3', opacity: 0.9 },
      }));
    return [...hierarchy, ...peers];
  }, [agents, peerEdges]);

  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={NODE_TYPES}
      onNodeClick={onNodeClick}
      fitView
      fitViewOptions={{ padding: 0.12, maxZoom: 1 }}
      minZoom={0.15}
      maxZoom={1.6}
      nodesConnectable={false}
      proOptions={{ hideAttribution: true }}
      style={{ background: 'transparent' }}
    >
      <Refit count={agents.length} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

/** All of them stay in sight as more join, and when the panel gets another size. */
function Refit({ count }: { count: number }) {
  const { fitView } = useReactFlow();
  const width = useStore((st) => st.width);
  const height = useStore((st) => st.height);
  useEffect(() => {
    const t = setTimeout(() => fitView({ padding: 0.12, maxZoom: 1, duration: 250 }), 60);
    return () => clearTimeout(t);
  }, [count, width, height, fitView]);
  return null;
}
