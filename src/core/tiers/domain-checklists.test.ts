import { describe, expect, it } from 'vitest';
import { checklistRules, checklistsFor } from './domain-checklists.js';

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
