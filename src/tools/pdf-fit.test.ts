// Reliability round 6: a worker asked for "a one-page PDF" rewrote its text three times,
// then tried hand-written reportlab code that crashed twice. pdf_create can now fit it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFCreateTool } from './pdf.js';

const plan = Array.from({ length: 4 }, (_, w) => `Week ${w + 1}\n` + Array.from({ length: 5 }, (_, d) => `- Day ${d + 1}: practise SELECT, JOIN and GROUP BY on a small sample database, then write three queries of your own.`).join('\n')).join('\n\n');

describe('pdf_create maxPages', () => {
  const make = async (input: Record<string, unknown>): Promise<string> => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-pdf-'));
    try {
      const tool = new PDFCreateTool();
      tool.setWorkspaceRoot(root);
      return await tool.execute({ path: 'plan.pdf', ...input }, {} as never);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  };

  it('fits text that would run onto a second page on one, smaller', async () => {
    expect(await make({ content: plan, title: 'SQL in 4 weeks' })).toMatch(/\([2-9] pages,/);
    const fitted = await make({ content: plan, title: 'SQL in 4 weeks', maxPages: 1 });
    expect(fitted).toMatch(/\(1 page, text set at \d+(\.5)?pt to fit,/);
  });

  it('leaves text that already fits at the normal size', async () => {
    expect(await make({ content: 'One line.', maxPages: 1 })).toMatch(/\(1 page, 9 characters\)/);
  });

  it('says so when even the smallest readable size is over the limit', async () => {
    const out = await make({ content: plan.repeat(6), maxPages: 1 });
    expect(out).toMatch(/over the 1-page limit: shorten the content to fit/);
  });
});
