import { describe, expect, it } from 'vitest';
import { checklistRules, checklistsFor, latestMessage, looksLikeBuildRequest } from './domain-checklists.js';

describe('built-in checklists', () => {
  it('match the kinds of work a request mentions', () => {
    const kinds = checklistsFor('An expense tool where managers approve claims; people are not careful with forms; monthly report endpoint').map((c) => c.kind);
    expect(kinds).toEqual(expect.arrayContaining(['money', 'approvals and permissions', 'input people type', 'dates and scheduling', 'web APIs']));
  });

  it('give nothing for a request in no listed kind of work', () => {
    expect(checklistsFor('Write a haiku about autumn leaves')).toEqual([]);
    expect(checklistRules('Write a haiku about autumn leaves')).toEqual([]);
  });

  it('carry concrete, checkable rules', () => {
    const rules = checklistRules('Track invoice payments');
    expect(rules).toContain('Money is stored and added exactly (integer cents or decimals), never as floating point, and totals add up to the cent');
  });
});

describe('looksLikeBuildRequest', () => {
  it('is true for a request to build or change something', () => {
    for (const r of ['Build us an expense tool with manager approvals', 'Can you create a payments API?', 'Please fix the invoice totals', 'Add a refund endpoint to the billing service']) {
      expect(looksLikeBuildRequest(r)).toBe(true);
    }
  });

  it('is false for a question or an explanation, whatever words it uses', () => {
    for (const r of ['Explain how the payments API works and summarise its error codes', 'How does the approval flow handle managers?', 'What is the best way to store money amounts?', 'Compare these two billing providers', 'Summarise the invoices table']) {
      expect(looksLikeBuildRequest(r)).toBe(false);
    }
  });

  it('reads the latest message of a request that carries earlier conversation', () => {
    expect(looksLikeBuildRequest('Recent conversation (for context):\nUser: build a payments API\n\nLatest user message:\nexplain how its refunds work')).toBe(false);
  });
});

describe('looksLikeBuildRequest on hostile input', () => {
  it('stays fast on a long run of newlines', () => {
    const started = Date.now();
    expect(looksLikeBuildRequest(`\n${'\n'.repeat(200_000)}x`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('latestMessage', () => {
  it('is the part after the latest-message marker, or the whole request', () => {
    expect(latestMessage('Recent conversation:\nUser: payments\n\nLatest user message:\nbuild a formatter').trim()).toBe('build a formatter');
    expect(latestMessage('build a formatter')).toBe('build a formatter');
  });
});


describe('craftNotes', () => {
  it('gives notes for stories and for illustrated documents, from what the request asks for', async () => {
    const { craftNotes } = await import('./domain-checklists.js');
    const stories = craftNotes('Hi, can you create me a pdf file, consisting of short stories for children');
    expect(stories.join('\n')).toMatch(/fresh/);
    expect(stories.join('\n')).toMatch(/do not end by stating the moral/);
    expect(stories.join('\n')).toMatch(/look at every page or picture you made/);
    const book = craftNotes('can you create a picture book for me');
    expect(book.join('\n')).toMatch(/generate_image/);
    expect(book.join('\n')).toMatch(/Save the deliverable once/);
  });

  it('gives none for other work, or for user stories in software', async () => {
    const { craftNotes } = await import('./domain-checklists.js');
    expect(craftNotes('Build a REST API for invoices')).toEqual([]);
    expect(craftNotes('Write user stories for the login page')).toEqual([]);
  });

  it('reads only the latest message of a request that carries earlier conversation', async () => {
    const { craftNotes } = await import('./domain-checklists.js');
    expect(craftNotes('Earlier: tell me a bedtime story\n\nLatest user message:\nfix the failing test')).toEqual([]);
  });
});
