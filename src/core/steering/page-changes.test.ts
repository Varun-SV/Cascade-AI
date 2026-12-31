import { describe, expect, it } from 'vitest';
import { piece, start } from '../test-support/engine.js';

const change = 'Make the menu blue';
const fault = 'openMenu is not defined';

describe('a change requested while checking a page', () => {
  it.each(['T3', 'T2', 'T1'] as const)('reaches the repair worker once after %s', async (tier) => {
    let sent = false;
    let checks = 0;
    const { cascade, of } = await start(tier, {
      split: () => JSON.stringify([piece('menu')]),
      work: (a) => {
        if (a.nth === 1) return { toolCalls: [{ id: 'write', name: 'file_write', input: { path: 'index.html', content: '<p>Menu</p>' } }] };
        if (a.all.includes(fault) && !sent) {
          sent = true;
          cascade.steer(change, { as: 'change' });
        }
        return 'Made the menu.';
      },
    }, { hold: true, config: { tools: { enabledTools: ['file_write'], requireApprovalFor: [], shellAllowlist: [], shellBlocklist: [], browserEnabled: false } } });
    cascade.setRemoteWorkspaceMedia({ pages: {
      list: async () => ['index.html'],
      check: async () => {
        if (++checks > 1) return tier === 'T3' && checks === 2 ? [fault] : [];
        if (tier === 'T3') {
          sent = true;
          cascade.steer(change, { as: 'change' });
        }
        return [fault];
      },
    } });
    const result = await cascade.run({ prompt: 'Save a menu as index.html.', approvalCallback: async () => ({ approved: true, always: true }) });
    expect(sent).toBe(true);
    expect(result.steered).toEqual([expect.objectContaining({ text: change, status: 'done' })]);
    const told = of('work', (a) => a.text.includes(change));
    expect(told).toHaveLength(tier === 'T3' ? 2 : 1);
    for (const { text } of told) expect(text.split(change)).toHaveLength(2);
    expect(told[0]!.all).toContain(fault);
  });
});
