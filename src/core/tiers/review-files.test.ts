// The final review reads what was made, not only what its makers say of it. Sent only their reports,
// it turned down finished work because "the submission does not include the files".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { piece, plan, section, start } from '../test-support/engine.js';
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

it('files on another machine are named, and one of the same name here is not read in their place', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-files-'));
  try {
    fs.writeFileSync(path.join(dir, 'notes.md'), 'of this machine');
    expect(await filesForReview(dir, ['notes.md', 'app.py'], 9_000, true)).toMatch(/not shown here: notes\.md, app\.py\. They are not missing/);
    expect(await filesForReview(dir, ['notes.md', 'app.py'], 9_000, true)).not.toContain('of this machine');
    expect(await filesForReview(dir, ['notes.md', 'app.py'], 9_000)).toMatch(/of this machine[^]*<\/file>$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
