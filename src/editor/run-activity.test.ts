import { describe, expect, it } from 'vitest';
import { RunActivity, type ActivityFrame } from './run-activity.js';

describe('opt-in chat activity', () => {
  it('sends state changes and explicit public summary deltas, never arbitrary fields', () => {
    const seen: ActivityFrame[] = [];
    const activity = new RunActivity(frame => seen.push(frame));
    const worker = { tierId: 'internal id', role: 'T3', parentId: 'private parent' };
    activity.take('tier:status', { ...worker, status: 'ACTIVE', label: 'hidden file name',
      currentAction: 'Starting subtask: hidden task', model: 'https://private/model', output: 'private' });
    for (let i = 0; i < 100; i++) activity.take('tier:thinking', { ...worker, done: false, text: 'private' });
    activity.take('tier:thinking', { ...worker, done: true, text: 'hidden whole call', summaryDelta: 'private' });
    activity.take('tier:status', { ...worker, status: 'FAILED', model: 'sk-hidden' });
    activity.take('tier:thinking', { ...worker, text: 'private', summaryDelta: 'late' });
    expect(seen.map(e => [e.status, e.thinking])).toEqual([
      ['ACTIVE', false], ['ACTIVE', true], ['ACTIVE', false], ['FAILED', false],
    ]);
    expect(seen[0]).toMatchObject({ id: 1, parent: 2, role: 'T3', phase: 'working' });
    expect(JSON.stringify(seen)).not.toMatch(/internal|hidden|private|late/);
  });

  it('caps summaries, ignores synthetic completions and gives the fast route a single agent', () => {
    const seen: ActivityFrame[] = [];
    const activity = new RunActivity(frame => seen.push(frame));
    activity.take('tier:status', { tierId: 'fast', role: 'T2', status: 'ACTIVE', model: 'example:fast' });
    activity.take('stream:token', { tierId: 'fast', primary: true, text: 'raw', summaryDelta: 'public' });
    activity.take('stream:token', { tierId: 'fast', primary: true, summaryDelta: 'X'.repeat(20000) });
    activity.take('tier:status', { tierId: 'fast', role: 'T2', status: 'COMPLETED', model: 'example:served' });
    activity.take('tier:status', { tierId: 't2-root', role: 'T2', status: 'COMPLETED' });
    expect(seen.map(f => f.role)).toEqual(['Fast', 'Fast', 'Fast', 'Fast']);
    expect(seen.map(f => f.summaryDelta).join('')).toBe('public' + 'X'.repeat(11994));
    expect(seen.at(-1)).toMatchObject({ id: 1, model: 'example:served', status: 'COMPLETED', thinking: false });
  });
});
