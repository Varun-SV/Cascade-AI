// pdf_create said "text or markdown" and printed markdown as it was typed: in a
// one-page PDF the title came twice, "# Heading" was printed with its #, and
// "- " bullets were justified, indented paragraphs starting with a dash.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFCreateTool, countPages, parseInline, parseMarkdown } from './pdf.js';

async function textOf(file: string): Promise<{ text: string; pages: number }> {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(file)));
  const out = await extractText(pdf, { mergePages: true });
  return { text: String(out.text), pages: out.totalPages };
}

async function make(input: Record<string, unknown>): Promise<{ result: string; text: string; pages: number }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-pdf-md-'));
  try {
    const tool = new PDFCreateTool();
    tool.setWorkspaceRoot(root);
    const result = await tool.execute({ path: 'doc.pdf', ...input }, {} as never);
    return { result, ...(await textOf(path.join(root, 'doc.pdf'))) };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const doc = [
  '# Study plan',
  '',
  'A **four-week** plan for learning `SQL`.',
  '',
  '## Week 1',
  '- Install SQLite',
  '- Practise SELECT and WHERE',
  '  on the sample data',
  '',
  '### Checklist',
  '1. Read chapter one',
  '2. Write three queries',
  '',
  '```',
  'SELECT * FROM t;',
  '```',
].join('\n');

describe('pdf_create markdown', () => {
  it('parses the markdown subset into blocks', () => {
    const blocks = parseMarkdown(doc);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'heading', 'item', 'item', 'heading', 'item', 'item', 'code']);
    expect(blocks[4]).toMatchObject({ kind: 'item', marker: '•', text: 'Practise SELECT and WHERE on the sample data' });
    expect(blocks[6]).toMatchObject({ kind: 'item', marker: '1.' });
    expect(parseInline('a **b** `c` *d*')).toEqual([
      { text: 'a ' }, { text: 'b', bold: true }, { text: ' ' }, { text: 'c', code: true }, { text: ' ' }, { text: 'd', italic: true },
    ]);
  });

  it('prints headings and bullets without their markdown markers', async () => {
    const { text } = await make({ content: doc });
    expect(text).toContain('Study plan');
    expect(text).toContain('Week 1');
    expect(text).toContain('Install SQLite');
    expect(text).toContain('four-week');
    expect(text).toContain('SELECT * FROM t;');
    expect(text).not.toMatch(/#/);
    expect(text).not.toMatch(/(^|\s)- Install/);
    expect(text).not.toContain('**');
    expect(text).not.toContain('`');
    expect(text).toContain('•');
  });

  it('prints the title once when the content opens with it as a heading', async () => {
    const { text } = await make({ content: doc, title: 'Study Plan' });
    expect(text.match(/study plan/gi)).toHaveLength(1);
  });

  it('still fits maxPages, measured with the same layout it writes', async () => {
    const long = Array.from({ length: 4 }, (_, w) => `## Week ${w + 1}\n` + Array.from({ length: 6 }, (_, d) => `- Day ${d + 1}: practise **SELECT**, JOIN and GROUP BY on a small sample database, then write three queries of your own.`).join('\n')).join('\n\n');
    expect(countPages(long, 'SQL in 4 weeks', 12)).toBeGreaterThan(1);
    const fitted = await make({ content: long, title: 'SQL in 4 weeks', maxPages: 1 });
    expect(fitted.result).toMatch(/\(1 page, text set at/);
    expect(fitted.pages).toBe(1);
  });
});

describe('markdown that is not formatting stays as written', () => {
  it('asterisks in globs and arithmetic are printed, not taken for italics', () => {
    const text = (s: string) => parseInline(s).map((x) => x.text).join('');
    expect(text('match src/*/index.ts or *.md')).toBe('match src/*/index.ts or *.md');
    expect(text('2*3*4 = 24')).toBe('2*3*4 = 24');
    expect(parseInline('an *important* word')).toEqual([{ text: 'an ' }, { text: 'important', italic: true }, { text: ' word' }]);
  });

  it('a number opening a line inside a paragraph is not a list item', () => {
    const blocks = parseMarkdown('The count reached\n100. That was the most.\n\n1. first\n2. second');
    expect(blocks[0]).toEqual({ kind: 'paragraph', text: 'The count reached 100. That was the most.' });
    expect(blocks.filter((b) => b.kind === 'item')).toHaveLength(2);
  });
});
