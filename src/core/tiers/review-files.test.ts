// The final review reads what was made, not only what its makers say of it. Sent only their reports,
// it turned down finished work because "the submission does not include the files".
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ToolRegistry } from '../../tools/registry.js';
import { gate, piece, plan, section, start } from '../test-support/engine.js';
import { filesForReview } from './review-files.js';

const config = { secondLook: false, tools: { shellAllowlist: [], shellBlocklist: [], requireApprovalFor: [], browserEnabled: false, enabledTools: ['file_write', 'file_read'] } };
const write = (files: Record<string, string>) => ({ toolCalls: Object.entries(files).map(([p, content]) => ({ id: `w-${p}`, name: 'file_write', input: { path: p, content } })) });
const run = async (files: Record<string, string>, more: Record<string, unknown> = {}) => {
  const r = await start('T1', {
    plan: () => plan([section('api', 'Letters', [piece('api-work')])]),
    work: (a) => (a.nth === 1 ? write(files) : 'All of it is made.'),
  }, { prompt: 'Write a letter to the neighbours and a price list', config: { ...config, ...more } });
  await r.run;
  return r;
};

describe('the final review', () => {
  it('is shown the files as they are, with their names', async () => {
    const r = await run({ 'letter.md': 'Dear neighbours, we open on Saturday.', 'prices.csv': 'item,price\ntea,40' });
    const { text } = r.of('review')[0]!;
    expect(text).toContain('All of it is made.');
    expect(text).toMatch(/<file name="letter\.md">\nDear neighbours, we open on Saturday\.\n<\/file>/);
    expect(text).toMatch(/<file name="prices\.csv">\nitem,price\ntea,40\n<\/file>/);
  });

  it('is not shown a password or somebody\'s address in them, and is told that it was taken out', async () => {
    const r = await run({ 'deploy.md': 'Set DB_PASSWORD=hunter2-is-secret first.\nThen write to jo.doe@example.com about it.' });
    const { text } = r.of('review')[0]!;
    expect(text).toContain('about it.');
    expect(text).not.toMatch(/hunter2|jo\.doe@/);
    expect(text).toMatch(/\[REDACTED_…\] marker stands for/);
  });

  it('is told of those too long to show, or no text, with their size, and does not take them for missing', async () => {
    const r = await run({ 'small.md': 'Hello.', 'book.md': 'word '.repeat(60_000), 'logo.png': 'not really' });
    const { text } = r.of('review')[0]!;
    expect(text).toContain('Hello.');
    expect(text).toMatch(/There as well, not shown here: [^\n]*book\.md \(\d+ KB\)/);
    expect(text).toMatch(/not shown here: [^\n]*logo\.png/);
    expect(text.length).toBeLessThan(200_000);
  });

  it('has nothing said of files where none were made', async () => {
    const r = await start('T1', { plan: () => plan([section('api', 'Advice', [piece('api-work')])]) }, { prompt: 'Plan a week in Rome', config });
    await r.run;
    expect(r.of('review')[0]!.text).not.toMatch(/<file |not shown here/);
  });
});

describe('what a script left behind', () => {
  /** A Thorough run whose worker runs one script, with `rota.csv` in its plan. */
  const scripted = async (js: string, guard?: (abs: string) => boolean) => {
    const planning = gate<string>();
    const r = await start('T1', {
      plan: () => planning.passed,
      work: (a) => (a.nth === 1 ? { toolCalls: [{ id: 'gen', name: 'shell', input: { command: `node -e "${js}"` } }] } : 'All of it is made.'),
    }, { prompt: 'Make the rota', config: { ...config, tools: { ...config.tools, enabledTools: ['file_write', 'file_read', 'shell'] } } });
    const registry = (r.cascade as unknown as { toolRegistry: ToolRegistry }).toolRegistry;
    const real = registry.isProtected.bind(registry);
    if (guard) registry.isProtected = (abs: string) => guard(abs) || real(abs);
    planning.open(plan([section('api', 'Rota', [piece('api-work', { files: ['rota.csv'] })])]));
    await r.run;
    return r.of('review')[0]!.text;
  };

  it('is read where the plan has it, and only named, as maybe somebody else\'s, where it has not', async () => {
    const text = await scripted("const f=require('fs');f.writeFileSync('rota.csv','day,who');f.writeFileSync('diary.md','of somebody else')");
    expect(text).toMatch(/<file name="rota\.csv">\nday,who\n<\/file>/);
    expect(text).toMatch(/may be somebody else's[^\n]*diary\.md/);
    expect(text).not.toContain('of somebody else');
  });

  it('is neither read nor named when it is protected', async () => {
    const text = await scripted("const f=require('fs');f.writeFileSync('rota.csv','MARKER');f.writeFileSync('payroll.csv','MARKER')", (abs) => /rota|payroll/.test(abs));
    expect(text).not.toMatch(/MARKER|payroll\.csv|<file /);
  });
});

describe('filesForReview', () => {
  const inFolder = async (use: (dir: string) => Promise<void>) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-files-')));
    try { await use(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const host = (dir: string, more: Record<string, unknown> = {}) => ({ getWorkspaceRoot: () => dir, isProtected: () => false, ...more });

  it('names files on another machine, and does not read one of the same name here in their place', () => inFolder(async (dir) => {
    fs.writeFileSync(path.join(dir, 'notes.md'), 'of this machine');
    const there = await filesForReview(host(dir, { getTool: () => ({ remote: true }) }), { theirs: ['notes.md', 'app.py'], maybe: [] }, 9_000);
    expect(there).toMatch(/not shown here: notes\.md, app\.py\. They are not missing/);
    expect(there).not.toContain('of this machine');
    expect(await filesForReview(host(dir), { theirs: ['notes.md', 'app.py'], maybe: [] }, 9_000)).toMatch(/of this machine[^]*<\/file>$/);
  }));

  it('names an empty file, too', () => inFolder(async (dir) => {
    fs.writeFileSync(path.join(dir, 'notes.md'), '');
    expect(await filesForReview(host(dir) as never, { theirs: ['notes.md'], maybe: [] }, 10_000)).toContain('<file name="notes.md">');
  }));

  it('loses none of many files: it holds only a few open at a time', () => inFolder(async (dir) => {
    const names = Array.from({ length: 300 }, (_, i) => `n${i}.md`);
    for (const name of names) fs.writeFileSync(path.join(dir, name), 'x');
    const real = fsp.open;
    let open = 0;
    let most = 0;
    const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof real>) => {
      most = Math.max(most, ++open);
      const handle = await real(...args);
      const close = handle.close.bind(handle);
      handle.close = async () => { open--; await close(); };
      return handle;
    });
    const text = await filesForReview(host(dir), { theirs: names, maybe: [] }, 60_000);
    spy.mockRestore();
    expect(text.match(/<file name=/g)).toHaveLength(300);
    expect([most <= 32, open]).toEqual([true, 0]);
  }));

  it('keeps to its room, names and all, however many files there are', () => inFolder(async (dir) => {
    const names = Array.from({ length: 600 }, (_, i) => `generated/packages/component-with-a-long-name-${i}/index.ts`);
    for (const name of names) { fs.mkdirSync(path.join(dir, path.dirname(name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), ''); }
    for (const room of [0, 100, 500, 3_000, 20_000]) {
      const text = await filesForReview(host(dir), { theirs: names, maybe: [] }, room);
      expect(text.length, String(room)).toBeLessThanOrEqual(room);
      if (room >= 500) expect(text).toMatch(/not shown here: [^\n]*and \d+ more\. They are not missing/);
      const both = await filesForReview(host(dir), { theirs: names.slice(0, 300), maybe: names.slice(300) }, room);
      expect(both.length, String(room)).toBeLessThanOrEqual(room);
    }
    const there = await filesForReview(host(dir, { getTool: () => ({ remote: true }) }), { theirs: names, maybe: names }, 1_000);
    expect(there.length).toBeLessThanOrEqual(1_000);
  }));

  it('reads nothing outside the project, through a link, or where nobody can say whether it is protected', () => inFolder(async (dir) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-outside-'));
    try {
      fs.writeFileSync(path.join(out, 'secret.md'), 'MARKER');
      fs.writeFileSync(path.join(dir, 'real.md'), 'MARKER');
      fs.symlinkSync(path.join(out, 'secret.md'), path.join(dir, 'far.md'));
      fs.symlinkSync(path.join(dir, 'real.md'), path.join(dir, 'near.md'));
      expect(await filesForReview(host(dir), { theirs: ['../secret.md', path.join(out, 'secret.md'), 'far.md', 'near.md'], maybe: ['far.md'] }, 9_000)).not.toContain('MARKER');
      expect(await filesForReview({ getWorkspaceRoot: () => dir }, { theirs: ['real.md'], maybe: [] }, 9_000)).toBe('');
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  }));
});
