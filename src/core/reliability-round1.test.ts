// Fixes from the first reliability round (a fixed set of everyday tasks run
// end to end, every failure traced to its cause). Each test names the failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { budgetTokens } from './router/index.js';
import { directAnswerPrompt } from './router/run-budget.js';
import { siteToHost } from '../tools/open-web/index.js';
import { FileListTool } from '../tools/file.js';
import { PDFCreateTool } from '../tools/pdf.js';
import type { ModelInfo } from '../types.js';

const SOL = {
  id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'openai', contextWindow: 1_050_000, maxOutputTokens: 128_000,
  inputCostPer1kTokens: 0.002, outputCostPer1kTokens: 0.01, cachedInputCostPer1kTokens: 0.0001,
  isVisionCapable: true, supportsStreaming: true, isLocal: false,
} as unknown as ModelInfo;

describe('the token budget counts cached input at its price (a cheap tool loop was cut short)', () => {
  it('counts cached input at the cached-to-input ratio, the rest whole', () => {
    // 10k input of which 9k cached at a twentieth, 500 output.
    expect(budgetTokens(SOL, { inputTokens: 10_000, outputTokens: 500, totalTokens: 10_500, estimatedCostUsd: 0, cachedInputTokens: 9_000 }))
      .toBe(10_500 - Math.round(9_000 * (1 - 0.05)));
  });
  it('counts every token whole with no cache hit, or no known cached rate', () => {
    expect(budgetTokens(SOL, { inputTokens: 10_000, outputTokens: 500, totalTokens: 10_500, estimatedCostUsd: 0 })).toBe(10_500);
    const unpriced = { ...SOL, id: 'mystery', cachedInputCostPer1kTokens: undefined } as unknown as ModelInfo;
    expect(budgetTokens(unpriced, { inputTokens: 10_000, outputTokens: 0, totalTokens: 10_000, estimatedCostUsd: 0, cachedInputTokens: 9_000 }))
      .toBeLessThanOrEqual(10_000);
  });
});

describe('the answer at wrap-up is written from the work done (it said a file it had made was never created)', () => {
  it('names the files written and the work, and forbids saying they were not created', () => {
    const prompt = directAnswerPrompt('write node.md', { done: '- file_write(node.md) → ok', written: ['node.md'] });
    expect(prompt).toContain('FILES THIS RUN WROTE');
    expect(prompt).toContain('- node.md');
    expect(prompt).toContain('file_write(node.md)');
    expect(prompt).toMatch(/never say it was not created/);
  });
  it('is the plain direct answer when nothing was done', () => {
    expect(directAnswerPrompt('hi')).toMatch(/^Answer this request directly/);
    expect(directAnswerPrompt('hi', { written: [] })).toMatch(/^Answer this request directly/);
  });
});

describe('site: with a path is cut to its host (the free engines answered with pages from anywhere)', () => {
  it('keeps the host, drops the path, leaves the rest', () => {
    expect(siteToHost('site:nodejs.org/en/blog/release latest Node.js')).toBe('site:nodejs.org latest Node.js');
    expect(siteToHost('site:https://duckdb.org/docs/stable concurrency')).toBe('site:duckdb.org concurrency');
    expect(siteToHost('site:sqlite.org wal')).toBe('site:sqlite.org wal');
    expect(siteToHost('no operators here')).toBe('no operators here');
  });
});

describe('file_list needs no path (a call without one was refused, though it lists the root)', () => {
  it('does not require path', () => {
    expect((new FileListTool().inputSchema as { required: string[] }).required).toEqual([]);
  });
});

describe('pdf_create says how many pages it wrote (a worker rewrote a PDF seven times to check)', () => {
  it('reports the page count', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-pdf-'));
    try {
      const tool = new PDFCreateTool();
      tool.setWorkspaceRoot(root);
      const short = await tool.execute({ path: 'a.pdf', content: 'One line.' }, {} as never);
      expect(short).toMatch(/\(1 page,/);
      const long = await tool.execute({ path: 'b.pdf', content: 'A line of text.\n'.repeat(400) }, {} as never);
      expect(long).toMatch(/\((\d+) pages,/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
