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

/** The agents of one chat that are to be seen. */
export function agentsOf(agents: readonly AgentNode[], sessionId: string | null, hidden: readonly string[] = []): AgentNode[] {
  return sessionId ? agents.filter((a) => a.sessionId === sessionId && !hidden.includes(a.id)) : [];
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
 * Whether the agents stand beside the chat. By itself for a run that several work on; one agent is
 * told of in the chat. What the person chose for this chat goes before that.
 */
export type Beside = 'auto' | 'open' | 'closed';
export const isBeside = (chosen: Beside, agentCount: number): boolean => chosen === 'open' || (chosen === 'auto' && agentCount > 1);
