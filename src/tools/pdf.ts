// ─────────────────────────────────────────────
//  Cascade AI — PDF Tool
// ─────────────────────────────────────────────

import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import type { ToolExecuteOptions } from '../types.js';
import { BaseTool } from './base.js';
import { resolveInWorkspace } from './utils/workspace-path.js';

export class PDFCreateTool extends BaseTool {
  readonly name = 'pdf_create';
  readonly description = 'Create a PDF document from text or markdown: # ## ### headings, - and 1. lists, **bold**, *italic*, `code` and ``` blocks are rendered as formatting, not printed as symbols. Auto-paginates; set maxPages to fit it on that many pages. The title is printed once: don\'t repeat it as the first heading.';
  readonly inputSchema = {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path to save the PDF file' },
      content: { type: 'string', description: 'The text or markdown content to include in the PDF' },
      title: { type: 'string', description: 'Optional title for the document' },
      maxPages: { type: 'number', description: 'Fit the document on at most this many pages (e.g. 1 for "a one-page PDF"): the text is set smaller, down to a readable minimum, until it fits.' },
    },
    required: ['path', 'content'],
  };

  isDangerous(): boolean { return true; }

  async execute(input: Record<string, unknown>, options: ToolExecuteOptions): Promise<string> {
    const filePath = input['path'] as string;
    const content = input['content'] as string;
    const title = input['title'] as string | undefined;
    const rawMax = Number(input['maxPages']);
    const maxPages = Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : undefined;
    // In the workspace, like every file tool: not wherever the process
    // happens to be running, which in the desktop app or the server is not it.
    const absPath = resolveInWorkspace(this.workspaceRoot, filePath);

    // Ensure directory exists
    const dir = path.dirname(absPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // A page limit is met by setting the text smaller, measured before anything is written:
    // a worker asked for "a one-page PDF" otherwise rewrote its text again and again, then
    // reached for hand-written reportlab code that failed.
    let size = BODY_SIZE;
    if (maxPages) {
      while (size > MIN_BODY_SIZE && countPages(content, title, size) > maxPages) size = Math.max(MIN_BODY_SIZE, size - 0.5);
    }

    return new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({ margin: 50 });
        const stream = fs.createWriteStream(absPath);
        // Said in the result, so a "one page" request is checked without
        // another tool call (a worker rewrote a PDF seven times, reading its
        // page count with pdfinfo after each one).
        let pages = 1;
        doc.on('pageAdded', () => { pages += 1; });

        doc.pipe(stream);
        layOut(doc, content, title, size);
        doc.end();

        stream.on('finish', () => {
          const shrunk = size < BODY_SIZE ? `, text set at ${size}pt to fit` : '';
          const over = maxPages && pages > maxPages
            ? ` It is still ${pages} pages at the smallest readable size, over the ${maxPages}-page limit: shorten the content to fit.`
            : '';
          resolve(`Successfully created PDF at ${filePath} (${pages} page${pages === 1 ? '' : 's'}${shrunk}, ${content.length} characters).${over}`);
        });

        stream.on('error', (err) => {
          reject(new Error(`Failed to write PDF: ${err.message}`));
        });
      } catch (err) {
        reject(err);
      }
    });
  }
}

const BODY_SIZE = 12;
/** Below this the page stops being readable when printed. */
const MIN_BODY_SIZE = 8;

const FONT = { body: 'Helvetica', bold: 'Helvetica-Bold', italic: 'Helvetica-Oblique', boldItalic: 'Helvetica-BoldOblique', code: 'Courier' } as const;

// ── The markdown it reads ──
//
// The subset documents are written in: #/##/### headings, - * + and 1. lists
// (nested by indent), **bold**, *italic*, `code` spans, ``` fences, > quotes,
// --- rules and blank-line paragraphs. Anything else is text.

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'item'; marker: string; depth: number; text: string }
  | { kind: 'code'; lines: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' };

export interface Span { text: string; bold?: boolean; italic?: boolean; code?: boolean }

export function parseMarkdown(content: string): Block[] {
  const blocks: Block[] = [];
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'paragraph', text: para.join(' ') });
    if (quote.length) blocks.push({ kind: 'quote', text: quote.join(' ') });
    para = []; quote = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++) code.push(lines[i]!);
      blocks.push({ kind: 'code', lines: code });
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { flush(); blocks.push({ kind: 'heading', level: Math.min(3, heading[1]!.length) as 1 | 2 | 3, text: heading[2]! }); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); blocks.push({ kind: 'rule' }); continue; }
    const item = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    // "…the count reached\n100. That was…": a number opening a line mid-paragraph is text.
    if (item && !(para.length && /^\d/.test(item[2]!))) {
      flush();
      const depth = Math.min(4, Math.floor(item[1]!.replace(/\t/g, '    ').length / 2));
      const marker = /^\d/.test(item[2]!) ? `${item[2]!.replace(')', '.')}` : '•';
      blocks.push({ kind: 'item', marker, depth, text: item[3]! });
      continue;
    }
    const q = /^\s*>\s?(.*)$/.exec(line);
    if (q) { if (para.length) flush(); quote.push(q[1]!); continue; }
    // A list item's wrapped continuation line.
    const last = blocks[blocks.length - 1];
    if (!para.length && !quote.length && last?.kind === 'item' && /^\s+\S/.test(line)) { last.text += ` ${line.trim()}`; continue; }
    if (quote.length) flush();
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** **bold**, *italic* / _italic_ and `code` spans; the markers themselves are not printed. */
export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  // *italic* only where the asterisks flank text: not after a letter or digit and
  // before a non-space, closed after a non-space and not before a letter or digit.
  // "src/*/index.ts or *.md" and "2*3*4" stay as written.
  const re = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|__([^_]+?)__|(?<![\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?![\w*])|(?<![\w])_([^_\s][^_]*?)_(?![\w])/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) spans.push({ text: text.slice(at, m.index) });
    if (m[2] !== undefined) spans.push({ text: m[2], code: true });
    else if (m[3] !== undefined || m[4] !== undefined) spans.push(...parseInline(m[3] ?? m[4]!).map((s) => ({ ...s, bold: true })));
    else spans.push(...parseInline(m[5] ?? m[6]!).map((s) => ({ ...s, italic: true })));
    at = m.index + m[0].length;
  }
  if (at < text.length) spans.push({ text: text.slice(at) });
  return spans.filter((s) => s.text.length);
}

function plain(text: string): string {
  return parseInline(text).map((s) => s.text).join('').trim();
}

/** The same text, ignoring case, spacing and markup: a heading that repeats the title. */
function sameText(a: string, b: string): boolean {
  const norm = (s: string) => plain(s).toLowerCase().replace(/\s+/g, ' ').trim();
  return norm(a) === norm(b);
}

/** The document's text, at a body size; everything else in proportion. */
function layOut(doc: PDFKit.PDFDocument, content: string, title: string | undefined, size: number): void {
  const k = size / BODY_SIZE;
  const left = doc.page.margins.left;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  let blocks = parseMarkdown(content);
  // The title once: a document that opens with it as a heading doesn't print it twice.
  const first = blocks[0];
  const docTitle = title?.trim() || (first?.kind === 'heading' && first.level === 1 ? plain(first.text) : undefined);
  if (docTitle) doc.info['Title'] = docTitle;
  if (title?.trim()) {
    if (first?.kind === 'heading' && sameText(first.text, title)) blocks = blocks.slice(1);
    doc.font(FONT.bold).fontSize(22 * k).text(title.trim(), left, doc.y, { width, align: 'center' });
    doc.moveDown(0.6);
  }

  const fontFor = (s: Span) => s.code ? FONT.code : s.bold && s.italic ? FONT.boldItalic : s.bold ? FONT.bold : s.italic ? FONT.italic : FONT.body;
  /** Writes spans as one paragraph at x, in `w`, continuing across font changes. */
  const write = (spans: Span[], x: number, w: number, opts: PDFKit.Mixins.TextOptions, fontSize: number, base: Partial<Span> = {}) => {
    const all = spans.length ? spans : [{ text: '' }];
    all.forEach((span, i) => {
      const s = { ...base, ...span };
      doc.font(fontFor(s)).fontSize(s.code ? fontSize * 0.92 : fontSize);
      const last = i === all.length - 1;
      if (i === 0) doc.text(span.text, x, doc.y, { ...opts, width: w, continued: !last });
      else doc.text(span.text, { ...opts, continued: !last });
    });
  };
  /** Starts a new page when fewer than `lines` lines are left, so a heading or bullet is not stranded. */
  const keep = (lines: number, fontSize: number) => {
    const bottom = doc.page.height - doc.page.margins.bottom;
    if (doc.y + lines * fontSize * 1.4 > bottom) doc.addPage();
  };

  blocks.forEach((b, i) => {
    const gap = 6 * k;
    switch (b.kind) {
      case 'heading': {
        const hs = (b.level === 1 ? 18 : b.level === 2 ? 15 : 13) * k;
        if (i > 0) doc.moveDown(0.4);
        keep(3, hs);
        write(parseInline(b.text), left, width, { lineGap: 2 * k }, hs, { bold: true });
        doc.y += gap * 0.6;
        break;
      }
      case 'paragraph':
        write(parseInline(b.text), left, width, { align: 'justify', lineGap: 3 * k }, size);
        doc.y += gap;
        break;
      case 'quote':
        write(parseInline(b.text), left + 18 * k, width - 18 * k, { lineGap: 3 * k }, size, { italic: true });
        doc.y += gap;
        break;
      case 'item': {
        // A hanging indent: the bullet in its own column, the text wrapping under the text.
        const indent = left + b.depth * 16 * k;
        const hang = (b.marker === '•' ? 12 : 20) * k;
        keep(1, size);
        const y = doc.y;
        doc.font(FONT.body).fontSize(size).text(b.marker, indent, y, { width: hang, lineBreak: false });
        doc.y = y;
        write(parseInline(b.text), indent + hang, width - (indent - left) - hang, { lineGap: 2 * k }, size);
        const next = blocks[i + 1];
        doc.y += next?.kind === 'item' ? 2 * k : gap;
        break;
      }
      case 'code': {
        const cs = size * 0.85;
        doc.font(FONT.code).fontSize(cs).text(b.lines.join('\n') || ' ', left + 12 * k, doc.y, { width: width - 12 * k, lineGap: 1.5 * k });
        doc.y += gap;
        break;
      }
      case 'rule': {
        keep(1, size);
        const y = doc.y + gap / 2;
        doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).strokeColor('#999999').stroke().strokeColor('#000000');
        doc.y = y + gap;
        break;
      }
    }
    doc.x = left;
  });
}

/** How many pages the document takes at a body size, laid out (exactly as written) but not saved. */
export function countPages(content: string, title: string | undefined, size: number): number {
  const doc = new PDFDocument({ margin: 50 });
  let pages = 1;
  doc.on('pageAdded', () => { pages += 1; });
  layOut(doc, content, title, size);
  doc.end();
  return pages;
}
