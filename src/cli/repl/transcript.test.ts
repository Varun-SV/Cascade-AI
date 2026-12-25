import { describe, expect, it } from 'vitest';
import type { Checkpoint } from '../../core/checkpoints.js';
import {
  conversationHistory, formatRunReceipt, formatUsd, lastAnswer, lastPrompt, rollbackCount, rootLabel, sessionTitleFrom, withoutCancelNote,
  type TranscriptMessage,
} from './transcript.js';

let id = 0;
const msg = (role: TranscriptMessage['role'], content: string, command = false): TranscriptMessage =>
  ({ id: String(++id), role, content, timestamp: '2026-12-01T00:00:00Z', ...(command ? { command: true } : {}) });

// A session as the REPL holds it: a prompt, its answer, then slash commands and their output.
const session = (): TranscriptMessage[] => [
  msg('user', 'Write a haiku about rain'),
  msg('assistant', 'Soft rain on the roof'),
  msg('system', '✔ Done in 3s · $0.0004'),
  msg('user', '/cost', true),
  msg('assistant', 'Session cost: $0.0004', true),
  msg('user', '/why', true),
  msg('assistant', 'Decision trail for the last run', true),
  msg('error', 'Something failed'),
];

describe('slash commands are not conversation turns', () => {
  it('sends only prompts and answers to the model', () => {
    expect(conversationHistory(session())).toEqual([
      { role: 'user', content: 'Write a haiku about rain' },
      { role: 'assistant', content: 'Soft rain on the roof' },
    ]);
  });

  it('/replan takes the last prompt, not the last slash command', () => {
    const s = [...session(), msg('user', '/replan shorter', true)];
    expect(lastPrompt(s)).toBe('Write a haiku about rain');
    expect(lastPrompt([msg('user', '/help', true)])).toBeNull();
  });

  it('/copy takes the model\'s last answer, not a command\'s output', () => {
    expect(lastAnswer(session())?.content).toBe('Soft rain on the roof');
    const two = [msg('user', 'a'), msg('assistant', 'first'), msg('user', 'b'), msg('assistant', 'second'), msg('assistant', '/help output', true)];
    expect(lastAnswer(two, 1)?.content).toBe('second');
    expect(lastAnswer(two, 2)?.content).toBe('first');
    expect(lastAnswer(two, 3)).toBeNull();
  });

  it('names the session after its first prompt, not a command', () => {
    expect(sessionTitleFrom([msg('user', '/help', true), msg('user', 'Fix the build')])).toBe('Fix the build');
    expect(sessionTitleFrom([msg('user', '/help', true)])).toBe('Cascade Session');
  });
});

describe('/rollback', () => {
  const cp = (n: number, undone = false): Checkpoint => ({ n, label: `run ${n}`, at: '2026-12-01T00:00:00Z', before: 'x', after: 'y', ...(undone ? { undone } : {}) });

  it('counts this session\'s runs that are not undone yet, newest first', () => {
    expect(rollbackCount([cp(1), cp(2), cp(3)], new Set([2, 3]))).toEqual({ count: 2, blocked: 0 });
    // One already undone with /undo: only the other is left.
    expect(rollbackCount([cp(1), cp(2), cp(3, true)], new Set([2, 3]))).toEqual({ count: 1, blocked: 0 });
    expect(rollbackCount([cp(1)], new Set())).toEqual({ count: 0, blocked: 0 });
  });

  it('stops at a run another Cascade made since', () => {
    expect(rollbackCount([cp(1), cp(2), cp(3), cp(4)], new Set([1, 2, 4]))).toEqual({ count: 1, blocked: 2 });
    expect(rollbackCount([cp(1), cp(2)], new Set([1]))).toEqual({ count: 0, blocked: 1 });
  });
});

describe('TUI wording', () => {
  it('shows a small spend with enough places to be seen', () => {
    expect(formatUsd(0.0004)).toBe('$0.0004');
    expect(formatUsd(0.0123)).toBe('$0.012');
    expect(formatUsd(1.5)).toBe('$1.50');
    expect(formatUsd(0)).toBe('$0');
  });

  it('a stopped run is "Stopped", not "Done", and keeps its text without the raw note', () => {
    const r = { durationMs: 12_000, t2Results: [] };
    expect(formatRunReceipt(r, 0.0004, { savedUsd: 0, savedPct: 0 })).toBe('✔ Done in 12s · $0.0004');
    expect(formatRunReceipt(r, 0.0004, { savedUsd: 0, savedPct: 0 }, true)).toBe('⊘ Stopped after 12s · $0.0004');
    expect(withoutCancelNote('Half an answer\n\n_(incomplete: Execution error: Run cancelled)_')).toBe('Half an answer');
    expect(withoutCancelNote('_(incomplete: Execution error: Run cancelled)_')).toBe('');
    expect(withoutCancelNote('Done.\n\n_(incomplete: one section failed)_')).toBe('Done.\n\n_(incomplete: one section failed)_');
    // Linear on input made to make a regex backtrack.
    const t0 = Date.now();
    withoutCancelNote(`${'\n'.repeat(100_000)}x`);
    withoutCancelNote(`${'_(incomplete: '.repeat(20_000)}x`);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(withoutCancelNote('An answer\n\n_(incomplete: a test failed)_')).toBe('An answer\n\n_(incomplete: a test failed)_');
  });

  it('labels the root tier by its role', () => {
    expect(rootLabel('T1')).toBe('Administrator');
    expect(rootLabel('T3')).toBe('Worker');
  });
});

describe('what was asked for while a run was going', () => {
  const during = (): TranscriptMessage[] => [
    msg('user', 'Write a guide'), { ...msg('user', 'For small flats'), added: true }, { ...msg('user', 'With pictures'), added: true }, msg('assistant', 'The guide'), msg('user', 'Thanks'),
  ];

  it('is part of the request it changed, for the next model that reads it', () => {
    expect(conversationHistory(during())).toEqual([
      { role: 'user', content: 'Write a guide\n\n(Added while this was being worked on)\n- For small flats\n- With pictures' }, { role: 'assistant', content: 'The guide' }, { role: 'user', content: 'Thanks' },
    ]);
  });

  it('is part of the prompt it changed when that is asked for again, and none of its own', () => {
    expect(lastPrompt(during().slice(0, 4))).toBe('Write a guide\n\n(Added while this was being worked on)\n- For small flats\n- With pictures');
    expect(lastPrompt(during())).toBe('Thanks');
  });
});
