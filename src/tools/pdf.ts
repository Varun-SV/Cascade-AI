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
  readonly description = 'Create a PDF document from text or markdown. Supports basic formatting and auto-pagination; set maxPages to fit it on that many pages.';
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

/** The document's text, at a body size; everything else in proportion. */
function layOut(doc: PDFKit.PDFDocument, content: string, title: string | undefined, size: number): void {
  const k = size / BODY_SIZE;
  if (title) {
    doc.info['Title'] = title;
    doc.fontSize(24 * k).text(title, { align: 'center' });
    doc.moveDown();
  }
  doc.fontSize(size).text(content, {
    align: 'justify',
    indent: 20 * k,
    paragraphGap: 10 * k,
    lineGap: 5 * k,
  });
}

/** How many pages the document takes at a body size, laid out but not written. */
function countPages(content: string, title: string | undefined, size: number): number {
  const doc = new PDFDocument({ margin: 50 });
  let pages = 1;
  doc.on('pageAdded', () => { pages += 1; });
  layOut(doc, content, title, size);
  doc.end();
  return pages;
}
