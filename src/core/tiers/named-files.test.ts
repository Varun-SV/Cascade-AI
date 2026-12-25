// What a request names is not always to be made, and a search that is down is no reason to give up:
// both ended work that could be done, or left files nobody asked for (seen on a SWE-bench task).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '../../tools/registry.js';
import { FAIL, PASS, start } from '../test-support/engine.js';

afterEach(() => { vi.restoreAllMocks(); });

const BUG = 'Fix this bug in the parser.\n\nSteps to reproduce:\n- `docs/conf.py`:\n  extensions = []\n- open `_build/index.html`';
const files = { tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_write', 'file_list'] } };
const write = (p: string, content: string) => ({ toolCalls: [{ id: `w-${p}`, name: 'file_write', input: { path: p, content } }] });

describe('a file the request names, and nobody planned', () => {
  it('is not made when the request only mentions it: asked about once, and then left', async () => {
    const r = await start('T3', { work: (a) => (a.nth === 1 ? 'Fixed.' : 'Fixed. Those files are only in the steps to reproduce.') }, { prompt: BUG, config: files });
    const result = await r.run;
    expect(r.of('work')).toHaveLength(2);
    expect(r.of('work')[1]!.text).toMatch(/docs\/conf\.py[\s\S]*only mentioned/);
    expect(result.output).toContain('only in the steps to reproduce');
    expect(fs.existsSync(path.join(r.dir, 'docs'))).toBe(false);
  });

  it('is made when that was forgotten', async () => {
    const r = await start('T3', { work: (a) => (a.nth === 1 ? 'Here you go.' : a.text.includes('only mentioned') ? write('notes.md', 'Bring water.') : 'It is in notes.md.') }, { prompt: 'Write a packing list and save it as notes.md', config: files });
    const result = await r.run;
    expect(fs.readFileSync(path.join(r.dir, 'notes.md'), 'utf8')).toBe('Bring water.');
    expect(result.output).toBe('It is in notes.md.');
  });
});

it('is told to the self-check when it was not made: an answer that only says so does not pass', async () => {
  const r = await start('T3', {
    work: (a) => (a.text.startsWith('The following output failed') ? write('notes.md', 'Bring water.') : a.all.includes('The following output failed') ? 'Now it is in notes.md.' : 'Saved notes.md.'),
    check: (a) => (/Named in the request, and not in the workspace: notes\.md/.test(a.text) ? '{"completeness":"fail","correctness":"pass","compliance":"pass","notes":"notes.md was asked for and is not there"}' : '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}'),
  }, { prompt: 'Write a packing list and save it as notes.md', config: files });
  const result = await r.run;
  expect(r.of('check')[0]!.text).toMatch(/Named in the request, and not in the workspace: notes\.md[\s\S]*merely mentions/);
  expect(fs.readFileSync(path.join(r.dir, 'notes.md'), 'utf8')).toBe('Bring water.');
  expect(r.of('check').at(-1)!.text).not.toContain('not in the workspace');
  expect(result.output).toBe('Now it is in notes.md.');
});

it('a file that was made and is broken is still demanded, whatever the worker says of it', async () => {
  const r = await start('T3', {
    work: (a) => (a.nth === 1 ? write('report.docx', 'Just text.') : 'The report is ready.'),
    check: () => '{"completeness":"pass","correctness":"pass","compliance":"pass","notes":""}',
  }, { prompt: 'Write our report and save it as report.docx', config: files });
  const result = await r.run;
  expect(r.of('work', (a) => /not a valid Office file/.test(a.text)).length).toBeGreaterThan(0);
  expect(r.of('work').every((a) => !a.text.includes('only mentioned'))).toBe(true);
  expect(result.t2Results.flatMap((t) => t.t3Results).every((t) => t.status === 'COMPLETED') && result.t2Results.length > 0).toBe(false);
});

describe('a web search that cannot be reached', () => {
  it('does not end the work: it goes on without, says so where it matters, and is not offered it again', async () => {
    const real = ToolRegistry.prototype.execute;
    const search = vi.spyOn(ToolRegistry.prototype, 'execute').mockImplementation(function (this: ToolRegistry, name, ...rest) {
      return name === 'web_search' ? Promise.reject(Object.assign(new Error('Web search for "sqlite" found nothing across all backends:\n  • duckduckgo: failed (fetch failed)'), { systemic: true })) : real.call(this, name, ...rest);
    });
    const r = await start('T3', { work: (a) => (a.nth === 1 ? { toolCalls: [{ id: 's', name: 'web_search', input: { query: 'sqlite' } }] } : 'Built from what I know.') }, {
      prompt: 'Look up how a SQLite transaction works and explain it', config: { tools: { ...files.tools, enabledTools: ['web_search'] } },
    });
    const result = await r.run;
    expect(result.output).toBe('Built from what I know.');
    expect(search.mock.calls.filter(([name]) => name === 'web_search')).toHaveLength(1);
    const [first, second] = r.of('work');
    expect(first!.tools).toContain('web_search');
    expect(second!.tools ?? []).not.toContain('web_search');
    expect(second!.text).toMatch(/fetch failed[\s\S]*Go on without it[\s\S]*could not look up/);
  });

  it('is not tried again when it is called all the same, in the same step or a later one', async () => {
    const real = ToolRegistry.prototype.execute;
    const search = vi.spyOn(ToolRegistry.prototype, 'execute').mockImplementation(function (this: ToolRegistry, name, ...rest) {
      return name === 'web_search' ? Promise.reject(Object.assign(new Error('nothing across all backends'), { systemic: true })) : real.call(this, name, ...rest);
    });
    const ask = (id: string) => ({ id, name: 'web_search', input: { query: id } });
    const r = await start('T3', { work: (a) => (a.nth === 1 ? { toolCalls: [ask('one'), ask('two')] } : a.nth === 2 ? { toolCalls: [ask('three')] } : 'Built from what I know.') }, {
      prompt: 'Look up how a SQLite transaction works and explain it', config: { tools: { ...files.tools, enabledTools: ['web_search'] } },
    });
    expect((await r.run).output).toBe('Built from what I know.');
    expect(search.mock.calls.filter(([name]) => name === 'web_search')).toHaveLength(1);
    expect(r.of('work').every((a, i) => i === 0 || !(a.tools ?? []).includes('web_search'))).toBe(true);
  });
});

it('after a correction the answer is the whole one again, and not a note on what was corrected', async () => {
  const r = await start('T3', {
    work: (a) => (a.text.startsWith('The following output failed') ? 'The list is in notes.md: water, bread, a map.' : 'Bring water.'),
    check: (a) => (a.nth === 1 ? FAIL('there is no map on the list') : PASS),
  }, { prompt: 'What should I pack for a day in the mountains?', config: files });
  await r.run;
  const asked = r.of('work').at(-1)!.text;
  expect(asked).toContain('there is no map on the list');
  expect(asked).toMatch(/whole answer again[^]*has not seen the one before[^]*othing about this check/);
});
