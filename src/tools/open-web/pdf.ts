// ─────────────────────────────────────────────
//  Cascade AI — Reading a PDF as text
// ─────────────────────────────────────────────
//
//  Text extraction with `unpdf` (MIT; a serverless build of Mozilla's pdf.js,
//  pure JS, no native code). The PDF is parsed in memory: nothing is written
//  to disk, no scripts run, no network is touched.

import { MAX_HTML_CHARS } from './html.js';

/** The magic number every PDF starts with. */
export function isPdfBytes(bytes: Uint8Array): boolean {
  const head = '%PDF-';
  if (bytes.length < head.length) return false;
  for (let i = 0; i < head.length; i++) if (bytes[i] !== head.charCodeAt(i)) return false;
  return true;
}

/** Why a PDF gave no text: said plainly to the model. */
export class PdfTextError extends Error {}

export interface PdfText {
  title: string;
  /** Pages' text, each after a `--- page N ---` marker, capped like an HTML page's. */
  text: string;
  pages: number;
  /** The text was longer than is kept. */
  cut: boolean;
}

/** Text of a PDF's pages, marked by page. Throws PdfTextError when it can't be read or holds no text. */
export async function readPdf(bytes: Uint8Array): Promise<PdfText> {
  let pages: string[];
  let title = '';
  try {
    const { getDocumentProxy, extractText, getMeta } = await import('unpdf');
    // pdf.js takes ownership of the buffer: give it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const out = await extractText(pdf, { mergePages: false });
    pages = out.text;
    try {
      const meta = await getMeta(pdf);
      const t = (meta.info as unknown as Record<string, unknown> | undefined)?.['Title'];
      if (typeof t === 'string') title = t.trim();
    } catch { /* a title is a nicety */ }
  } catch (err) {
    throw new PdfTextError(`the PDF could not be read (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!pages.some((p) => p.trim())) {
    throw new PdfTextError('this PDF has no text in it: it may be scanned images, which Cascade cannot read');
  }
  let text = '';
  let cut = false;
  for (let i = 0; i < pages.length; i++) {
    const block = `--- page ${i + 1} ---\n${pages[i]!.trim()}\n\n`;
    if (text.length + block.length > MAX_HTML_CHARS) {
      text += block.slice(0, Math.max(0, MAX_HTML_CHARS - text.length));
      cut = true;
      break;
    }
    text += block;
  }
  return { title, text: text.trimEnd(), pages: pages.length, cut };
}
