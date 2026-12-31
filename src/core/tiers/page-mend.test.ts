import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { withChanges } from '../steering/changes.js';
import { start } from '../test-support/engine.js';
import { BaseTool } from '../../tools/base.js';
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
  it.each(['file_delete', 'run_code', 'scratch', 'missing', 'settings', 'protected'])('checks only confirmed local dependency removals (%s)', async (mode) => {
    const file = mode === 'settings' ? 'site/package.json' : 'site/app.js';
    const command = mode === 'run_code' || mode === 'protected';
    const { cascade, dir } = await start('T3', {
      work: (a) => {
        if (mode === 'scratch' && a.nth === 1) return { toolCalls: [{ id: 'write', name: 'file_write', input: { path: file, content: 'scratch' } }] };
        if (a.nth === (mode === 'scratch' ? 2 : 1)) return { toolCalls: [command
          ? { id: 'remove', name: 'run_code', input: { language: 'python', code: 'import os; os.remove("site/app.js")' } }
          : { id: 'remove', name: 'file_delete', input: { path: file } }] };
        return 'Done.';
      },
    }, { hold: true, config: { tools: { enabledTools: ['file_delete', 'file_write'], requireApprovalFor: [], shellAllowlist: [], shellBlocklist: [], browserEnabled: false } } });
    const abs = path.join(dir, file);
    fs.mkdirSync(path.dirname(abs));
    if (mode !== 'scratch' && mode !== 'missing') fs.writeFileSync(abs, 'old');
    const tools = cascade.getToolRegistry();
    if (command) tools.register(new class extends BaseTool {
      readonly name = 'run_code';
      readonly description = 'run_code';
      readonly inputSchema = { type: 'object' };
      async execute() { fs.unlinkSync(abs); return 'Done.'; }
    }());
    if (mode === 'protected') tools.protectFiles([abs]);
    const list = vi.fn(async (touched: readonly string[]) => touched.includes(file) ? ['site/about.html'] : []);
    const check = vi.fn(async () => []);
    cascade.setRemoteWorkspaceMedia({ pages: { list, check } });
    const result = await cascade.run({ ...run, prompt: 'Remove the obsolete script and keep the site working.' });
    expect(fs.existsSync(abs)).toBe(false);
    expect(result.took).toEqual(command ? [file] : []);
    if (mode === 'file_delete' || mode === 'run_code') {
      expect(list.mock.calls[0]?.[0]).toEqual([file]);
      expect(check).toHaveBeenCalledOnce();
      expect(result.wrote).not.toContain(file);
    } else expect(list).not.toHaveBeenCalled();
  });

  it.each(['read-only', 'tracking unsupported', 'page written', 'mixed writes', 'failed after write', 'failed without write'])('only repairs affected pages after remote Python (%s)', async (mode) => {
    const mixed = mode === 'mixed writes';
    const failed = mode.startsWith('failed');
    const changed = mixed || mode === 'page written' || mode === 'failed after write';
    const page = mixed ? 'contact.html' : 'index.html';
    const action = changed ? `open("${page}", "w").write("<script>showMenu()</script>")` : 'print(sum([2, 3]))';
    const code = failed ? action + '; raise Exception("later step failed")' : action;
    const fault = 'showMenu is not defined';
    const python = vi.fn(async () => failed ? 'Execution failed: later step failed' : changed ? `Wrote ${page}` : '5');
    const write = vi.fn(async (input: Record<string, unknown>) => `Saved ${input.path}`);
    const fixed = () => write.mock.calls.some(([input]) => input.path === page);
    const { cascade, of } = await start('T3', {
      work: (a) => {
        if (mixed && a.nth === 1) return { toolCalls: [{ id: 'index', name: 'file_write', input: { path: 'index.html', content: '<p>Home</p>' } }] };
        if (a.nth === (mixed ? 2 : 1)) return { toolCalls: [{ id: 'python', name: 'run_code', input: { language: 'python', code } }] };
        if (a.all.includes(fault) && !fixed()) {
          return { toolCalls: [{ id: 'repair', name: 'file_write', input: { path: page, content: '<p>Menu</p>' } }] };
        }
        return changed ? 'Created the menu.' : 'The sum is 5.';
      },
    }, { hold: true });
    for (const [name, execute] of [['run_code', python], ['file_write', write]] as const) {
      cascade.getToolRegistry().register(new class extends BaseTool {
        readonly name = name;
        readonly description = name;
        readonly inputSchema = { type: 'object' };
        override readonly remote = true;
        execute = execute;
      }());
    }
    // The workspace contains a broken page even when the user only asked for a sum.
    const list = vi.fn(async (touched: readonly string[]) => touched.length ? [...touched] : ['index.html', 'unrelated.html']);
    const check = vi.fn(async (path: string) => path === page && !fixed() ? [fault] : []);
    cascade.setRemoteWorkspaceMedia({ pages: {
      ...(mode === 'tracking unsupported' ? {} : { scriptChanges: async () => changed ? [page] : [] }),
      list, check,
    } });
    const prompt = mixed ? 'Write index.html and create contact.html with Python.' : changed ? 'Create index.html with Python.' : 'Use Python to add 2 and 3.';
    await cascade.run({ ...run, prompt });
    expect(python).toHaveBeenCalledTimes(1);
    if (changed) {
      expect(new Set(list.mock.calls[0]?.[0])).toEqual(new Set(mixed ? ['index.html', 'contact.html'] : ['index.html']));
      expect(check.mock.calls.map(([path]) => path)).not.toContain('unrelated.html');
      expect(fixed()).toBe(true);
    } else {
      expect(write).not.toHaveBeenCalled();
      expect(of('work', (a) => a.all.includes(fault))).toHaveLength(0);
      expect(list).not.toHaveBeenCalled();
    }
  });

  it.each(['_pages', '_snapshot', 'missing faults'])('reports an unverified repair when the recheck fails (%s)', async (failure) => {
    const { cascade } = await siteRun();
    let attempts = 0;
    const { pages } = remoteWorkspaceMedia({ scriptCalled: false, request: async (tool) => {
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
