import { describe, expect, it } from 'vitest';
import { start } from '../test-support/engine.js';
import type { ApprovalRequest, PermissionRequest } from '../../types.js';

describe('command summaries during a real approval round trip', () => {
  it.each([
    { enabled: true, interactive: true, reviewed: true },
    { enabled: false, interactive: true, reviewed: false },
    { enabled: true, interactive: false, reviewed: false },
  ])('auto mode, opt-in $enabled, interactive $interactive', async ({ enabled, interactive, reviewed }) => {
    const command = 'git push -u origin feature';
    const summary = 'Publishes the feature branch to origin and sets its upstream.';
    const { cascade, of } = await start('T3', {
      work: (a) => {
        if (a.system.includes('proposed command')) return summary;
        return a.nth === 1 ? { toolCalls: [{ id: 'push', name: 'shell', input: { command } }] } : 'The command was declined.';
      },
    }, { hold: true, config: {
      commandSummaries: enabled, autonomy: 'auto',
      tools: { enabledTools: ['shell'], shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false },
    } });
    const events: PermissionRequest[] = [];
    const prompts: ApprovalRequest[] = [];
    let decisionSignal: AbortSignal | undefined;
    cascade.on('permission:user-required', (req: PermissionRequest) => events.push(req));
    const tool = cascade.getToolRegistry().getTool('shell')!;
    let ran = false;
    tool.execute = async () => { ran = true; return 'stub'; };
    await cascade.run({
      prompt: 'Publish the feature branch.', undoable: true, interactiveApprovals: interactive,
      approvalCallback: async (req, signal) => { prompts.push(req); decisionSignal = signal; return false; },
    });
    expect(ran).toBe(false);
    expect(prompts).toHaveLength(1);
    expect(decisionSignal?.aborted).toBe(true);
    expect(events).toHaveLength(1);
    expect(prompts[0]?.input['command']).toBe(command);
    expect(prompts[0]?.commandSummary).toBe(reviewed ? summary : undefined);
    expect(events[0]?.commandSummary).toBe(prompts[0]?.commandSummary);
    expect(of('work', (a) => a.system.includes('proposed command'))).toHaveLength(reviewed ? 1 : 0);
  });
});
