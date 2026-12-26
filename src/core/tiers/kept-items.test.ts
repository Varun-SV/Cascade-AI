import { describe, expect, it } from 'vitest';
import { keepItems, keepItemsOf, putBackInto } from './kept-items.js';

const STORY = `# My life

I began as an idea.

![Me at my desk](/api/files/desk.png)
*Drawn for this page*

## Work

Then I went to work.

\`\`\`chart:bar
year,jobs
2023,4
\`\`\`

All of it is in [my-life.pdf](my-life.pdf).`;

describe('what an answer shows besides its words', () => {
  it('is put back where it stood when the answer written anew has lost it', () => {
    const anew = `# My life

I was switched on in 2023.

I began as an idea.

## Work

Then I went to work, and stayed.`;
    expect(keepItems(STORY, anew, { made: ['out/my-life.pdf'] })).toBe(`# My life

I was switched on in 2023.

I began as an idea.

![Me at my desk](/api/files/desk.png)
*Drawn for this page*

## Work

Then I went to work, and stayed.

\`\`\`chart:bar
year,jobs
2023,4
\`\`\`

[my-life.pdf](my-life.pdf)`);
  });

  it('goes to the end where nothing around it is left', () => {
    expect(keepItems('One.\n\n![a](a.png)', 'All of it is different now.')).toBe('All of it is different now.\n\n![a](a.png)');
  });

  it('is not put back beside what took its place', () => {
    for (const anew of [
      STORY.replace('/api/files/desk.png', '/api/files/better.png'), // made again
      STORY.replace('2023,4', '2023,5'), // with the right figures
      STORY.replace(/my-life\.pdf/g, 'life-2.pdf'),
      STORY,
    ]) expect(keepItems(STORY, anew, { made: ['my-life.pdf', 'life-2.pdf'] })).toBe(anew);
    // Two, of which one was made again and called the same: only the other is missing.
    expect(keepItems('![cat](1.png)\n\n![dog](2.png)', '![cat](3.png)')).toBe('![cat](3.png)\n\n![dog](2.png)');
  });

  it('stays out when the check was about it, and only then', () => {
    const anew = '# My life\n\nI began as an idea.';
    expect(keepItems(STORY, anew, { because: 'The picture shows somebody else.' })).not.toContain('desk.png');
    expect(keepItems(STORY, anew, { because: 'The picture shows somebody else.' })).toContain('chart:bar');
    expect(keepItems(STORY, anew, { because: 'It never says when it was switched on.' })).toContain('desk.png');
  });

  it('is not what stands in an example, on a web page, or in a link to one', () => {
    const with_ = 'Write it like this:\n\n```md\n![alt](picture.png)\n[a](file.pdf)\n```\n\nSee [the docs](https://example.com/guide.html) and [below](#more).';
    expect(keepItems(with_, 'Short.')).toBe('Short.');
    expect(keepItems('![logo](https://example.com/logo.png)', 'Short.', { fromSeveral: true })).toBe('Short.');
    expect(keepItems('![logo](https://example.com/logo.png)', 'Short.')).toContain('logo.png');
  });

  it('leaves out a file the new answer names in another way, and all of them where several answers become one', () => {
    const before = 'I changed [store.ts](src/store.ts) and [db.ts](src/db.ts).';
    const made = ['src/store.ts', 'src/db.ts'];
    expect(keepItems(before, 'Changed: `src/store.ts`.', { made })).toBe('Changed: `src/store.ts`.\n\n[db.ts](src/db.ts)');
    expect(keepItems(before, 'All done.', { made, fromSeveral: true })).toBe('All done.');
    // One it only read, and pointed to.
    expect(keepItems(before, 'All done.', { made: ['src/store.ts'] })).toBe('All done.\n\n[store.ts](src/store.ts)');
    expect(keepItems(`${before}\n\n![plan](plan.png)`, 'All done.', { fromSeveral: true })).toBe('All done.\n\n![plan](plan.png)');
  });

  it('goes back to its own part where several have a heading of the same name', () => {
    const chart = (n: number) => `\`\`\`chart:line\nyear,people\n2020,${n}\n\`\`\``;
    const city = (name: string, words: string, more = '') => `# ${name}\n\n## Population\n\n${words}${more}`;
    const before = `${city('Paris', 'It fell.', `\n\n${chart(1)}`)}\n\n${city('London', 'It rose.', `\n\n${chart(2)}`)}`;
    const anew = `${city('Paris', 'It has fallen.')}\n\n${city('London', 'It has risen.')}`;
    expect(keepItems(before, anew)).toBe(`${city('Paris', 'It has fallen.', `\n\n${chart(1)}`)}\n\n${city('London', 'It has risen.', `\n\n${chart(2)}`)}`);
    // Its part has another name, and its heading is there twice: not in somebody else's.
    const renamed = `${city('Paris', 'It has fallen.')}\n\n${city('Greater London', 'It has risen.')}`;
    expect(keepItems(before, renamed)).toBe(`${city('Paris', 'It has fallen.', `\n\n${chart(1)}`)}\n\n${city('Greater London', 'It has risen.', `\n\n${chart(2)}`)}`);
  });

  it('is not a link to a file that failed its check, by whatever words', () => {
    const before = 'Download [the report](out/annual%20report.pdf) and [the sheet](out/sheet.xlsx).';
    const anew = 'I could not make all of it.';
    for (const why of ['Artifact is empty: out/annual report.pdf', 'PDF artifact looks too small to be valid: out/annual report.pdf']) {
      expect(keepItems(before, anew, { because: why, made: ['out/annual report.pdf', 'out/sheet.xlsx'] })).toBe(`${anew}\n\n[the sheet](out/sheet.xlsx)`);
    }
    expect(keepItems('![me](out/me.png)', anew, { because: 'Artifact is empty: out/me.png' })).toBe(anew);
  });

  it('is not Markdown that is shown, within a line or escaped', () => {
    for (const before of ['To embed a picture, write `![alt](picture.png)`.', 'Or ``[a `b`](file.pdf)`` for a file.', 'Write \\![alt\\](picture.png) or \\[a](file.pdf).']) {
      expect(keepItems(before, 'Use its syntax.', { made: ['file.pdf'] })).toBe('Use its syntax.');
    }
    // What stands beside it is one.
    expect(keepItems('Not `![a](a.png)` but ![the `b` one](b.png)', 'Look.')).toBe('Look.\n\n![the `b` one](b.png)');
  });

  it('is a picture also where that is a link', () => {
    expect(keepItems('[![plan](plan.png)](plan.pdf)', 'Look.')).toBe('Look.\n\n![plan](plan.png)');
  });

  it('is on top again when it was', () => {
    expect(keepItems('![me](me.png)\n\n![you](you.png)\n\nIt is us.\n\n# More\n\nWords.', 'That is us.\n\n# More\n\nWords.')).toBe('![me](me.png)\n\n![you](you.png)\n\nThat is us.\n\n# More\n\nWords.');
    // Not of an answer put together from several: the first one's picture is not all of theirs.
    expect(keepItems('![me](me.png)\n\nMe.', 'All of us.', { fromSeveral: true })).toBe('All of us.\n\n![me](me.png)');
  });

  it('stays above the next heading where no empty line is before that', () => {
    const before = '# Paris\nIt fell.\n\n![paris](1.png)\n# London\nIt rose.\n\n![london](2.png)';
    expect(keepItems(before, '# Paris\nIt has fallen.\n# London\nIt has risen.')).toBe('# Paris\nIt has fallen.\n\n![paris](1.png)\n\n# London\nIt has risen.\n\n![london](2.png)');
  });

  it('is whole, whatever its address looks like', () => {
    for (const picture of ['![Plot](out/plot(1).png)', '![Plot](<out/my plot (1).png>)', '![Plot](out/plot.png "Sales (2025)")', '![Plot](out/plot\\(1\\).png)']) {
      expect(keepItems(`One.\n\n${picture}`, 'Two.')).toBe(`Two.\n\n${picture}`);
    }
    expect(keepItems('It is [here](out/report(1).pdf) (new).', 'Done.', { made: ['out/report(1).pdf'] })).toBe('Done.\n\n[here](out/report(1).pdf)');
  });

  it('goes to the second of two headings in one part when it was there', () => {
    const before = '# Cities\n\n## Notes\n\nOne.\n\n## Notes\n\nTwo.\n\n![two](2.png)';
    expect(keepItems(before, '# Cities\n\n## Notes\n\n1.\n\n## Notes\n\n2.\n\n## End\n\nDone.')).toBe('# Cities\n\n## Notes\n\n1.\n\n## Notes\n\n2.\n\n![two](2.png)\n\n## End\n\nDone.');
  });

  it('is not a chart whose figures were doubted', () => {
    const anew = STORY.replace(/```chart[\s\S]*?```/, 'How many jobs it was is not known.');
    expect(keepItems(STORY, anew, { because: 'correctness The jobs per year are invented.' })).toBe(anew);
    expect(keepItems(STORY, anew, { because: 'completeness It never says when it was switched on.' })).toContain('chart:bar');
  });

  it('does not break into a list, a table or a block of code', () => {
    const before = 'Steps:\n- one\n- two\n\n![p](p.png)\n\nEnd.';
    expect(keepItems(before, 'Steps:\n- one\n- two\n- three\n\nEnd.')).toBe('Steps:\n- one\n- two\n- three\n\n![p](p.png)\n\nEnd.');
    // Nor into one that was cut off.
    expect(keepItems('One.\n\nMore.\n\n![p](p.png)', 'Two:\n\n```sh\nls')).toBe('Two:\n\n```sh\nls\n```\n\n![p](p.png)');
    expect(keepItems('Run:\n\n![p](p.png)', 'Run:\n```sh\na\n\nb\n```\n\nDone.')).toBe('Run:\n```sh\na\n\nb\n```\n\n![p](p.png)\n\nDone.');
  });
});

describe('the pictures and charts of several workers', () => {
  const work = (output: string, more: object = {}) => ({ status: 'COMPLETED' as const, output, ...more });
  const chart = '```chart:bar\nyear,revenue\n2025,9\n```';

  it('are kept in the answer written from them, but not of work that failed its check', () => {
    const answer = 'The revenue could not be verified.';
    expect(keepItemsOf([work('![plan](plan.png)'), work(`Revenue:\n\n${chart}`, { status: 'ESCALATED' })], answer)).toBe(`${answer}\n\n![plan](plan.png)`);
    expect(keepItemsOf([work(chart)], answer)).toContain(chart);
  });

  it('stay in the document that was made of them, and not in one that is only mentioned', () => {
    const cover = work('![cover](/api/files/cover.png)');
    const ready = 'Your deck is ready: lisbon.pptx.';
    expect(keepItemsOf([cover, work('Done.', { wrote: ['out/lisbon.pptx'] })], ready)).toBe(ready);
    expect(keepItemsOf([cover, work('Done.', { wrote: ['src/store.ts'] })], 'It is described in README.md.')).toContain('cover.png');
  });
});

describe('what was put back into an answer', () => {
  const written = '# Lisbon\n\nSeven hills.\n\n## Trams\n\nThey go up.';
  const from = '# Lisbon\n\n![hills](/api/files/1.png)\n*From the river*\n\n## Trams\n\nThey go up.\n\n```chart:bar\nline,km\n28,7\n```';

  it('is told apart from its words', () => {
    const answer = keepItems(from, written, { fromSeveral: true });
    expect(answer).not.toBe(written);
    expect(putBackInto(written, answer)).toBe('![hills](/api/files/1.png)\n*From the river*\n\n```chart:bar\nline,km\n28,7\n```');
  });

  it('is found also above a heading that has no empty line before it', () => {
    const tight = '# Paris\nIt fell.\n# London\nIt rose.';
    expect(putBackInto(tight, keepItems('# Paris\nIt fell.\n\n![p](p.png)\n# London', tight))).toBe('![p](p.png)');
    expect(putBackInto('It fell.', '![p](p.png)\n\nIt fell.')).toBe('![p](p.png)');
  });

  it('is nothing where the words differ, or nothing was missing', () => {
    expect(putBackInto(written, keepItems(from, written).replace('Seven', 'Eight'))).toBeUndefined();
    expect(putBackInto(written, written)).toBeUndefined();
    expect(putBackInto('Hello there', 'Hello world.')).toBeUndefined();
  });
});
