// What a run came to, in one line: who worked, for how long, and what it cost.

import type { AgentNode, WhyReport } from '../store/index.js';

export function lasted(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Money, to the first figures that say something. `atLeast`: part of it ran on a model without a known price. */
export function money(usd: number, atLeast = false): string {
  const said = usd <= 0 ? '$0' : usd < 0.001 ? '<$0.001' : usd < 0.1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
  return atLeast ? `${said}+` : said;
}

export const tokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/**
 * Whether this tells of an agent. The end of a run that had no planner is told once more under a name
 * nobody has (`t3-root`), after its worker or manager has said so: counted, a quick answer had two.
 */
export const isSomeone = ({ tierId, label }: { tierId: string; label?: string }): boolean => !!label || !/^t[23]-root$/.test(tierId);

/** Who worked on the last run of a chat, and how many on the one before it. */
export interface Crew { ids: string[]; before: number }

/** The agents of a chat's last run that are to be seen. Where no run was begun here, all that are known of it. */
export function agentsOf(agents: readonly AgentNode[], sessionId: string | null, crew?: Crew, hidden: readonly string[] = []): AgentNode[] {
  return sessionId ? agents.filter((a) => a.sessionId === sessionId && (!crew || crew.ids.includes(a.id)) && !hidden.includes(a.id)) : [];
}

/** "4 agents worked for 1m 24s": the parts that are known, and nothing where there is none. */
export function runLine(agentCount: number, report: Pick<WhyReport, 'durationMs' | 'totalCostUsd'> | undefined, atLeast = false): string {
  const who = agentCount > 1 ? `${agentCount} agents` : agentCount === 1 ? '1 agent' : '';
  const time = report?.durationMs ? lasted(report.durationMs) : '';
  const work = who && time ? `${who} worked for ${time}` : who ? `${who} worked` : time ? `Took ${time}` : '';
  return [work, report ? money(report.totalCostUsd, atLeast) : ''].filter(Boolean).join(' · ');
}

const TIERS = { T1: 0, T2: 1, T3: 2 };
/**
 * What the run is doing now, by the one who writes its answer: the topmost agent at work. Once there
 * are words of the answer they speak for themselves, but for a check or a correction of them.
 */
export function doingNow(agents: readonly AgentNode[], hasAnswer: boolean): string | undefined {
  const lead = agents.filter((a) => a.status === 'ACTIVE' && a.currentAction).sort((a, b) => TIERS[a.tier] - TIERS[b.tier])[0];
  const action = lead?.currentAction?.replace(/^Working: /, '').trim();
  return action && (!hasAnswer || /\b(?:check|test|correct|review|verif)/i.test(action)) ? action : undefined;
}

/**
 * Whether the agents stand beside the chat, or have its place (`wide`). By themselves for a run that
 * several work on; one agent is told of in the chat. A run that gets under way after one of several
 * leaves them there until it is over, so that they don't come and go. What the person chose for this
 * chat goes before that.
 */
export type Beside = 'auto' | 'open' | 'closed' | 'wide';
export const isBeside = (chosen: Beside, agentCount: number, before = 0): boolean => chosen === 'open' || chosen === 'wide' || (chosen === 'auto' && Math.max(agentCount, before) > 1);
