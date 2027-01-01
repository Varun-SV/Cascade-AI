import { describe, expect, it, vi } from 'vitest';
import { gate, plan as makePlan, start } from '../test-support/engine.js';
import { PermissionEscalator } from './escalator.js';
import type { PermissionRequest } from '../../types.js';

describe('Complete Autonomous', () => {
  it('runs an otherwise prompted command once, then asks again on the same engine', async () => {
    let command = true;
    const { cascade, of } = await start('T3', {
      work: (a) => {
        if (a.system.includes('proposed command')) return 'Would publish the branch.';
        if (!command) return 'Done.';
        command = false;
        return { toolCalls: [{ id: 'push', name: 'shell', input: { command: 'git push' } }] };
      },
    }, { hold: true, config: {
      commandSummaries: true, autonomy: 'manual',
      tools: { enabledTools: ['shell'], commands: 'ask', shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
    } });
    const shell = cascade.getToolRegistry().getTool('shell')!;
    const ran = vi.fn(async () => 'stub');
    shell.execute = ran;
    const approvalCallback = vi.fn(async () => false);
    const prompt = 'Publish the branch.';
    await cascade.run({ prompt, completeAutonomous: true, approvalCallback });
    expect(ran).toHaveBeenCalledOnce();
    expect(approvalCallback).not.toHaveBeenCalled();
    expect(of('work', (a) => a.system.includes('proposed command'))).toHaveLength(0);
    expect(cascade.getDecisionLog().some((d) => /Complete Autonomous.*shell/.test(d.detail))).toBe(true);
    expect(cascade.getAutonomy()).toBe('manual');
    command = true;
    await cascade.run({ prompt, approvalCallback });
    expect(approvalCallback).toHaveBeenCalledOnce();
    expect(ran).toHaveBeenCalledOnce();
  });

  it('keeps the commands-off setting in force even after the run has permission', async () => {
    const { cascade, asked } = await start('T3', {
      work: (a) => a.nth === 1 ? { toolCalls: [{ id: 'echo', name: 'shell', input: { command: 'echo harmless' } }] } : 'Done.',
    }, { hold: true, config: {
      tools: { enabledTools: ['shell'], commands: 'never', shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
    } });
    const approvalCallback = vi.fn(async () => true);
    await cascade.run({ prompt: 'Run echo', completeAutonomous: true, approvalCallback });
    expect(approvalCallback).not.toHaveBeenCalled();
    expect(asked.some((a) => a.all.includes('Commands are turned off'))).toBe(true);
  });

  it('does not wait for a plan or a clarification, or lend the grant to another task', async () => {
    const first = gate();
    const release = gate();
    const { cascade } = await start('T1', {
      plan: async () => { first.open(); await release.passed; return makePlan(); },
    }, { hold: true, config: { planApproval: 'all' } });
    const plan = vi.fn(() => cascade.resolvePlanApproval(true));
    cascade.on('plan:approval-required', plan);
    const ask = vi.fn(() => cascade.resolveClarification([]));
    cascade.on('clarification:required', ask);
    const run = cascade.run({ prompt: 'Write the plan', completeAutonomous: true });
    await first.passed;
    try {
      await cascade.askUser([]);
      expect(ask).not.toHaveBeenCalled();
      await expect(cascade.run({ prompt: 'Another request' })).rejects.toThrow(/already running/);
    } finally { release.open(); }
    await run;
    expect(plan).not.toHaveBeenCalled();
    await expect(cascade.run({ prompt: 'Background task', completeAutonomous: true, interactiveApprovals: false })).rejects.toThrow(/interactive/);
  });

  it('honours cancellation and does not grant access to the personal browser or untrusted delegates', async () => {
    const permission = new PermissionEscalator();
    const log = vi.fn();
    permission.setCompleteAutonomous(log, () => true);
    const req: PermissionRequest = {
      id: 'one', toolName: 'shell', requestedBy: 'worker', parentT2Id: 'm', isDangerous: true, input: {},
      subtaskContext: '', sectionContext: '', forceReprompt: true,
    };
    expect((await permission.requestPermission(req)).approved).toBe(true);
    expect((await permission.requestPermission(req, AbortSignal.abort())).approved).toBe(false);
    expect((await permission.requestPermission({ ...req, askPerson: true })).approved).toBe(false);
    expect((await permission.requestPermission({ ...req, toolName: 'browser_control' })).approved).toBe(false);
    expect((await permission.requestPermission({ ...req, requestedBy: 'dynamic_tool:untrusted' })).approved).toBe(false);
    permission.cancelAllPending();
    expect((await permission.requestPermission(req)).approved).toBe(false);
  });
});
