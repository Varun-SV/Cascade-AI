import { describe, it, expect } from 'vitest';
import { linkedLocalFiles, localFilePath, namedLocalFiles } from './localFileLinks.js';

describe('localFilePath', () => {
  it('reads a relative link as a file in the run\'s workspace', () => {
    expect(localFilePath('stories.pdf')).toBe('stories.pdf');
    expect(localFilePath('./out/stories.pdf')).toBe('out/stories.pdf');
    expect(localFilePath('my%20stories.pdf')).toBe('my stories.pdf');
    expect(localFilePath('agents.md#top')).toBe('agents.md');
  });

  it('reads a sandbox: link and a path in the sandbox\'s home folder as workspace files', () => {
    expect(localFilePath('sandbox:stories.pdf')).toBe('stories.pdf');
    expect(localFilePath('sandbox:/home/sandbox/stories.pdf')).toBe('stories.pdf');
    expect(localFilePath('sandbox:/tmp/x.csv')).toBe('/tmp/x.csv');
    expect(localFilePath('/home/sandbox/report.csv')).toBe('report.csv');
  });

  it('leaves real links alone: web addresses, site paths, anchors', () => {
    for (const href of ['https://example.com/a.pdf', 'mailto:a@example.com', '/api/files/abc', '//cdn.example.com/x.js', '#section', '?q=1', '', undefined]) {
      expect(localFilePath(href)).toBeNull();
    }
  });
});

describe('linkedLocalFiles', () => {
  it('lists the workspace files a reply links to, once each, in order, and skips pictures and web links', () => {
    const md = [
      'Here is [the stories](stories.pdf) and [the notes](./notes.md "notes").',
      'Again: [stories](stories.pdf). A [site](https://example.com/a.pdf) and [an anchor](#x).',
      '![cover](cover.png) and [data](<sandbox:/home/sandbox/out/data.csv>)',
    ].join('\n');
    expect(linkedLocalFiles(md)).toEqual(['stories.pdf', 'notes.md', 'out/data.csv']);
    expect(linkedLocalFiles('No links here.')).toEqual([]);
  });

  it('counts only what renders as a link: never a link written inside code', () => {
    const md = [
      'To link a file, write `[example](report.txt)`.',
      '',
      '```md',
      '[also an example](notes.md)',
      '```',
      '',
      '    [indented code](old.csv)',
      '',
      'The real one is [the report][r].',
      '',
      '[r]: final.pdf',
    ].join('\n');
    expect(linkedLocalFiles(md)).toEqual(['final.pdf']);
  });
});

describe('files a reply names in backticks', () => {
  it('takes paths with a file name and extension, each once, in order', () => {
    const md = 'Here is `out/photos.zip`, made from `make_zip.py`. Again: `out/photos.zip`, and `/home/sandbox/chart.png`, `./notes.md`.';
    expect(namedLocalFiles(md)).toEqual(['out/photos.zip', 'make_zip.py', 'chart.png', 'notes.md']);
  });

  it('leaves out what is not a file path: words, commands, URLs and code blocks', () => {
    const md = [
      'Run `npm install`, set `x = 1`, open `https://example.com/a.pdf`, see `README` and `.env`.',
      '',
      '```',
      'not-inline.zip',
      '```',
    ].join('\n');
    expect(namedLocalFiles(md)).toEqual([]);
  });

  it('keeps a name as written: # ? and %20 are part of a file name, not a URL', () => {
    expect(namedLocalFiles('Saved `out/Q1#summary.pdf`, `what?.txt` and `out/100%20complete.pdf`.')).toEqual([
      'out/Q1#summary.pdf', 'what?.txt', 'out/100%20complete.pdf',
    ]);
  });

  it('takes names with spaces and any letters: the sandbox decides whether they are files', () => {
    expect(namedLocalFiles('Saved `out/Annual Report.pdf` and `résumé.pdf`; ran `python3 make.py`.')).toEqual([
      'out/Annual Report.pdf', 'résumé.pdf', 'python3 make.py',
    ]);
  });
});
