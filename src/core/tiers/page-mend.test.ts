import { describe, expect, it, vi } from 'vitest';
import { withChanges } from '../steering/changes.js';
import { start } from '../test-support/engine.js';
import { remoteWorkspaceMedia } from '../../workspace/remote-media.js';
import { leftNote, mendSubtask, pageFaults, sameFaults, touchesPages, type WebPages } from './page-mend.js';

const pages = (all: Record<string, string[] | Error>): WebPages => ({
  list: async () => Object.keys(all),
  check: async (page) => { const r = all[page]!; if (r instanceof Error) throw r; return r; },
});

describe('the web pages of a run', () => {
  it('are opened where one may have changed', () => {
    expect(touchesPages(['src/a.css'], false)).toBe(true);
    expect(touchesPages(['index.html'], false)).toBe(true);
    expect(touchesPages(['a.py', 'README.md'], false)).toBe(false);
    expect(touchesPages([], true)).toBe(true);
  });

  it('are told of with what is wrong in each, and one that cannot be opened is no fault', async () => {
    expect(await pageFaults(pages({ 'a.html': [], 'b.html': ['x\n  is  not defined'], 'c.html': new Error('no browser') }), [])).toEqual([{ page: 'b.html', faults: ['x is not defined'] }]);
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}.html`, Array.from({ length: 40 }, (_, k) => `f${k}`)]));
    const found = await pageFaults(pages(many), []);
    expect([found.length, found[0]!.faults.length]).toEqual([8, 12]);
  });

  it('go to a worker with the request, and with a word if the last try did nothing', () => {
    const faults = [{ page: 'b.html', faults: ['x is not defined'] }];
    const first = mendSubtask(faults, 'A bakery site', 1, false);
    expect(first.description).toContain('b.html\n- x is not defined');
    expect(first.description).toContain('A bakery site');
    expect(first.description).not.toContain('last attempt');
    expect(mendSubtask(faults, '', 2, true).description).toContain('The last attempt did not change this');
    expect(sameFaults(faults, [{ page: 'b.html', faults: ['x is not defined'] }])).toBe(true);
    expect(sameFaults(faults, [])).toBe(false);
  });

  it('are told of plainly where something is left', () => {
    expect(leftNote([{ page: 'b.html', faults: ['`x` fails'] }])).toBe("**Not everything in the web page works yet.** I opened it and tried to put this right, without success:\n\n- `b.html`: 'x' fails");
  });

  it('rechecks known failures before new pages and only flags repairs still unverified', async () => {
    const pending = new Set(['fixed.html', 'missing.html', 'broken.html']);
    const extra = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${i}.html`, []]));
    const faults = await pageFaults(pages({ ...extra, 'fixed.html': [], 'broken.html': ['still broken'] }), [], undefined, pending);
    expect([...pending]).toEqual(['missing.html']);
    expect(leftNote(faults, true, pending)).toContain('still broken');
    expect(leftNote(faults, true, pending)).toContain('missing.html');
  });

  it('keep the latest instructions and changes when the conversation is long', () => {
    const request = withChanges(`Build a bakery site. ${'Earlier conversation. '.repeat(500)}\nLatest user message:\nUse the new menu.`, [{ id: 'c', text: 'Keep the order button blue.' }]);
    const { description } = mendSubtask([], request, 1, false);
    expect(description).toContain('Build a bakery site.');
    expect(description).toContain('Use the new menu.');
    expect(description).toContain('Keep the order button blue.');
  });
});

// Use the real run with the test provider and a stand-in for the browser.
const siteRun = (repairScript = false) => start('T3', {
  work: (a) => {
    if (a.nth === 1) return { toolCalls: [{ id: 'write', name: 'file_write', input: { path: 'index.html', content: '<p>Menu</p>' } }] };
    if (repairScript && a.nth === 3) return { toolCalls: [{ id: 'fix', name: 'file_write', input: { path: 'shared.js', content: 'showMenu()' } }] };
    return 'Made the menu.';
  },
}, { hold: true, config: { tools: { enabledTools: ['file_write'], requireApprovalFor: [], shellAllowlist: [], shellBlocklist: [], browserEnabled: false } } });
const run = { prompt: 'Save a menu as index.html.', approvalCallback: async () => ({ approved: true, always: true }) };

describe('checking the pages before handing them over', () => {
  it.each(['_pages', '_snapshot', 'missing faults'])('reports an unverified repair when the recheck fails (%s)', async (failure) => {
    const { cascade } = await siteRun();
    let attempts = 0;
    const { pages } = remoteWorkspaceMedia({ request: async (tool) => {
      if (tool === '_pages') attempts++;
      if (attempts > 1 && tool === failure) throw new Error('Browser disconnected');
      if (tool === '_pages') return '["index.html"]';
      return attempts === 1 ? '{"faults":["x is not defined"]}' : '{}';
    } });
    cascade.setRemoteWorkspaceMedia({ pages });
    const result = await cascade.run(run);
    expect(result.output).toContain('could not verify');
    expect(result.output).toContain('index.html');
    expect(attempts).toBe(2);
  });

  it('checks pages affected by a shared script changed during the repair', async () => {
    const { cascade } = await siteRun(true);
    let repaired = false;
    cascade.setRemoteWorkspaceMedia({ pages: {
      list: async (touched) => {
        repaired = touched.includes('shared.js');
        return repaired ? ['index.html', 'other.html'] : ['index.html'];
      },
      check: async (page) => page === 'other.html' ? ['showMenu is not defined'] : repaired ? [] : ['missing shared.js'],
    } });
    const result = await cascade.run(run);
    expect(result.output).toContain('other.html');
    expect(result.output).toContain('showMenu is not defined');
    expect(result.output).not.toContain('missing shared.js');
  });

  it.each(['list', 'check'])('honors cancellation during %s even when the browser returns no errors', async (when) => {
    const { cascade } = await siteRun();
    const stop = new AbortController();
    const cancelled = vi.fn();
    cascade.on('run:cancelled', cancelled);
    cascade.setRemoteWorkspaceMedia({ pages: {
      list: async () => { if (when === 'list') { stop.abort(); return []; } return ['index.html']; },
      check: async () => { stop.abort(); throw new Error('The page check was cancelled.'); },
    } });
    await cascade.run({ ...run, signal: stop.signal });
    expect(stop.signal.aborted).toBe(true);
    expect(cancelled).toHaveBeenCalledWith(expect.objectContaining({ partialOutput: 'Made the menu.' }));
  });

  it('reports a fault without claiming a repair when the budget only allows wrapping up', async () => {
    const { cascade, router } = await siteRun();
    cascade.setRemoteWorkspaceMedia({ pages: {
      list: async () => ['index.html'],
      check: async () => { router['isWrappingUp'] = () => true; return ['x is not defined']; },
    } });
    const result = await cascade.run(run);
    expect(result.output).toContain('x is not defined');
    expect(result.output).not.toContain('tried to put this right');
  });
});
