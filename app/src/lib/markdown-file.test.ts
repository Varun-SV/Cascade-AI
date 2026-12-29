import { describe, expect, it } from 'vitest';
import { besideFile, pageOf, sectionName, withoutHead } from './markdown-file.js';

describe('a Markdown file as a page', () => {
  it('finds the files its links and pictures name, and leaves what is on the web', () => {
    const from = '/home/v/cascade/docs/guide.md';
    for (const [link, to] of [
      ['logo.png', '/home/v/cascade/docs/logo.png'], ['./a%20b.md#top', '/home/v/cascade/docs/a b.md'], ['../README.md?x=1', '/home/v/cascade/README.md'],
      ['https://example.com/a.png', null], ['//example.com/a.png', null], ['mailto:a@example.com', null], ['data:image/png;base64,x', null], ['#top', null], ['/top.png', null], ['', null], ['%E0%A4%A', null],
    ] as const) expect([link, besideFile(from, link)]).toEqual([link, to]);
    expect(besideFile('C:\\work\\README.md', 'docs/logo.png')).toBe('C:\\work\\docs\\logo.png');
  });

  it('knows its headings by the names GitHub gives them, and leaves out the lines for programs', () => {
    expect([sectionName('How it works'), sectionName('What’s new?'), sectionName('Über `uns`')]).toEqual(['how-it-works', 'whats-new', 'über-uns']);
    expect(withoutHead('---\ntitle: x\n---\n# Hi')).toBe('# Hi');
    expect(withoutHead('# Hi\n\n---\n\nmore\n\n---\n')).toBe('# Hi\n\n---\n\nmore\n\n---\n');
  });

  it('has a word for GitHub\'s marks', () => {
    expect(pageOf('> [!NOTE]\n> Mind this.\n\n> [!warning]\n> And this.')).toBe('> **Note**\n> \n> Mind this.\n\n> **Warning**\n> \n> And this.');
    expect(pageOf('See `[!NOTE]` there.')).toBe('See `[!NOTE]` there.');
  });
});
