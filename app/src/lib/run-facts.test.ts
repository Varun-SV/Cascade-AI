import { describe, expect, it } from 'vitest';
import type { AgentNode } from '../store/index.js';
import { agentsOf, doingNow, isBeside, lasted, money, runLine, tokens } from './run-facts.js';

describe('what a run came to', () => {
  it('is one line of what is known', () => {
    expect(runLine(4, { durationMs: 84_000, totalCostUsd: 0.0312 })).toBe('4 agents worked for 1m 24s · $0.031');
    expect(runLine(1, { durationMs: 3_400, totalCostUsd: 0 })).toBe('1 agent worked for 3s · $0');
    expect(runLine(0, { durationMs: 900, totalCostUsd: 0.0004 })).toBe('Took 1s · <$0.001');
    expect(runLine(3, undefined)).toBe('3 agents worked');
    expect(runLine(0, undefined)).toBe('');
    // Part of it ran on a model without a price.
    expect(runLine(2, { totalCostUsd: 0.2 }, true)).toBe('2 agents worked · $0.20+');
  });

  it('says times, money and tokens shortly', () => {
    expect([lasted(59_400), lasted(59_600), lasted(3_600_000), lasted(5_460_000)]).toEqual(['59s', '1m 0s', '1h 0m', '1h 31m']);
    expect([money(0.05), money(1.234), money(0.0999)]).toEqual(['$0.050', '$1.23', '$0.100']);
    expect([tokens(950), tokens(4920), tokens(1_250_000)]).toEqual(['950', '4.9k', '1.3M']);
  });
});

describe('what a run is doing', () => {
  const at = (tier: AgentNode['tier'], currentAction: string, status: AgentNode['status'] = 'ACTIVE'): AgentNode => ({ id: tier + currentAction, tier, label: 'x', status, currentAction });

  it('is what its topmost agent at work does', () => {
    expect(doingNow([at('T3', 'Using tool: grep'), at('T2', 'Working: Splitting the work'), at('T1', 'Planning', 'COMPLETED')], false)).toBe('Splitting the work');
    expect(doingNow([], false)).toBeUndefined();
  });

  it('is said under words of the answer only while these are checked or corrected', () => {
    expect(doingNow([at('T3', 'Working: Direct Request')], true)).toBeUndefined();
    expect(doingNow([at('T3', 'Self-testing output…')], true)).toBe('Self-testing output…');
    expect(doingNow([at('T3', 'Correcting what the check found')], true)).toBe('Correcting what the check found');
  });
});

describe('the agents beside a chat', () => {
  const agent = (id: string, sessionId?: string): AgentNode => ({ id, tier: 'T3', label: id, status: 'COMPLETED', sessionId });

  it('are its own, but for those put away', () => {
    expect(agentsOf([agent('a', 's'), agent('b', 's'), agent('c', 'other'), agent('d')], 's', undefined, ['b']).map((a) => a.id)).toEqual(['a']);
    // Of its last run, where that is known.
    expect(agentsOf([agent('a', 's'), agent('b', 's')], 's', { ids: ['b'], before: 3 }).map((a) => a.id)).toEqual(['b']);
    expect(agentsOf([agent('a', 's')], 's', { ids: [], before: 1 })).toEqual([]);
    expect(agentsOf([agent('d')], null)).toEqual([]);
  });

  it('stand there by themselves once there are several, unless the person chose otherwise', () => {
    expect([isBeside('auto', 0), isBeside('auto', 1), isBeside('auto', 2)]).toEqual([false, false, true]);
    expect([isBeside('closed', 9), isBeside('open', 1), isBeside('wide', 0)]).toEqual([false, true, true]);
    // They were there for the run before: this one, just begun, does not send them away.
    expect([isBeside('auto', 0, 4), isBeside('auto', 1, 1), isBeside('closed', 1, 4)]).toEqual([true, false, false]);
  });
});
