import { describe, expect, it } from 'vitest';
import type { T2ToT3Assignment } from '../../types.js';
import { readAdjustment, type Piece } from './adjust.js';
import { changeMessage, withChanges } from './changes.js';
import { Steering, asksForNothing, readRoute, sortPrompt, type SteerUpdate, type WorkPart } from './steering.js';

const parts: WorkPart[] = [{ id: 's1', title: 'Backend', about: 'x', state: 'working' }, { id: 's2', title: 'Docs', about: 'y', state: 'done' }];

describe('what the small model said about a message', () => {
  it('can recognize a pure progress question, but not one that also names parts to change', () => {
    expect(sortPrompt('Build it', [], parts, 'How far along?')).toContain('"status"');
    expect(readRoute('{"kind":"status","for":[]}', parts)).toBe('status');
    expect(readRoute('{"kind":"status","for":["s1"]}', parts)).toBeNull();
  });

  it('is read from its JSON, with what it wraps around it', () => {
    expect(readRoute('{"wants":"Rust","kind":"change","for":["s1"]}', parts)).toEqual(['s1']);
    expect(readRoute('Sure!\n```json\n{"kind":"next","for":[]}\n```', parts)).toBe('next');
    expect(readRoute('{"kind":"change","for":"s2"}', parts)).toEqual(['s2']);
    expect(readRoute('{"wants":"nothing","kind":"none","for":[]}', parts)).toBe('none');
  });

  it('is everyone\'s when it names no part there is, and nothing when it says neither', () => {
    expect(readRoute('{"kind":"change","for":["s9"]}', parts)).toEqual(['s1', 's2']);
    expect(readRoute('{"kind":"change"}', [])).toEqual([]);
    expect(readRoute('{"kind":"maybe"}', parts)).toBeNull();
    expect(readRoute('Backend', parts)).toBeNull();
  });

  it('comes from the request, what was asked since, and where each part stands', () => {
    const prompt = sortPrompt('Build it', [{ id: '1', text: 'in Rust' }], parts, 'No, Go');
    expect(prompt).toMatch(/Build it[\s\S]*- in Rust[\s\S]*\[s1\] Backend \(being worked on\)[\s\S]*\[s2\] Docs \(finished\)[\s\S]*No, Go/);
    expect(prompt.length).toBeLessThan(3_500);
    expect(sortPrompt('x'.repeat(50_000), [], parts, 'y'.repeat(50_000)).length).toBeLessThan(12_000);
  });
});

describe('a message that is only thanks, praise or an OK', () => {
  it.each(['Thanks!', 'thank you so much', 'OK', 'ok, great - thanks a lot!', 'That’s perfect 👍🏽', 'looks good', 'Great work, thank you.', '🎉', '❤️'])('is known without a model: %s', (text) => { expect(asksForNothing(text)).toBe(true); });
  it.each(['', '...', 'Thanks, then compare the outputs', 'good?', 'ok?', 'is this good', 'make it great', 'ok do it', 'great but shorter', 'no thanks to the intro', 'thanks 2', '🛑', 'fine tune it', 'nice font please', 'merci'])('is not taken for that: "%s"', (text) => { expect(asksForNothing(text)).toBe(false); });
});

describe('an update on the current run', () => {
  it('uses only recent display information, with no tool details or raw output, and keeps past replies as they were', () => {
    const s = new Steering('Build it', async () => 'unused');
    const first = s.take('Status?');
    expect(first.answer).toMatch(/getting started/i);
    const t1 = { tierId: 'a', role: 'T1', label: 'Administrator', status: 'ACTIVE', currentAction: 'Analyzing task and planning execution' } as const;
    s.progress.take(t1);
    expect(s.take('Status?').answer).toMatch(/planning/i);
    const worker = { tierId: 'w', role: 'T3', label: 'Tests\n\x1b[31mfor login\x1b[0m', status: 'ACTIVE', currentAction: 'Using tool: private-tool', output: 'raw output' } as const;
    s.progress.take(worker);
    const tool = s.take('Status?');
    expect(tool.answer).toMatch(/Tests for login.*using a tool/);
    expect(tool.answer).not.toMatch(/private-tool|raw output|\x1b/);
    s.progress.take({ ...worker, status: 'COMPLETED' });
    s.progress.take({ ...worker, tierId: 'w2', status: 'BLOCKED' });
    s.progress.take({ ...worker, tierId: 'w3', status: 'FAILED' });
    s.progress.take({ ...t1, currentAction: 'Compiling final output' });
    expect(s.take('Status?').answer).toMatch(/final answer.*1 worker finished, 1 blocked, 1 failed/);
    expect(s.updates()[2]).toEqual(tool);
    expect(s.take('Status?', { id: tool.id, as: 'next' })).toEqual(tool);
    expect(s.withdraw(tool.id)).toBe(false);
    expect(s.changes()).toEqual([]);
    expect(s.open().size).toBe(0);
    expect(new Steering('New run', async () => '').take('Status?').answer).toBe(first.answer);
  });

  it('keeps a large team brief and redacts sensitive labels', () => {
    const s = new Steering('Build it', async () => '');
    for (let i = 0; i < 100; i++) s.progress.take({
      tierId: String(i), role: i < 10 ? 'T2' : 'T3', label: 'password=private-value ' + 'x'.repeat(1000), status: 'ACTIVE',
    });
    const { answer } = s.take('Status?');
    expect(answer).toMatch(/9 managers and 89 workers/);
    expect(answer).not.toContain('private-value');
    expect(answer!.length).toBeLessThan(300);
  });

  it('refuses a status classification when the sorter saw only part of the request', async () => {
    const s = new Steering('Build it', async () => '{"kind":"status","for":[]}');
    s.take('Status? ' + 'x'.repeat(5000));
    await s.settled();
    expect(s.updates()[0]?.status).toBe('next');
  });

  it.each(['Status?', 'Any progress?', 'Update?', 'What is happening currently?', 'What’s going on right now?', 'What is the current situation?', 'How far along are we?', 'What are the managers and workers doing?', 'Please give me a quick update.', 'What’s the status of this run?', 'Can I get a quick status update?'])('is immediate even while the answer is being written: %s', (text) => {
    const s = new Steering('Build it', async () => 'unused');
    s.close();
    const update = s.take(text);
    expect(update).toMatchObject({ status: 'answered', answer: expect.stringMatching(/answer/i) });
    expect(s.stands(update.id)).toBe(false);
    expect(s.changes()).toEqual([]);
    expect(s.take(text, { id: update.id })).toEqual(update);
    expect(s.updates()).toEqual([update]);
  });

  it('keeps mixed requests, questions about the result and explicit routes on their usual course', async () => {
    const taken: string[] = [];
    const s = new Steering('Build it', async (prompt) => prompt.includes('What is it made of?') ? '{"kind":"next"}' : '{"kind":"change","for":["s1"]}');
    s.attach({ workParts: () => parts, takeChange: ({ text }) => taken.push(text) });
    const changes = ['Add a status page', 'What’s going on? Also add tests', 'Give me a status update and fix the logo'];
    for (const text of changes) s.take(text);
    s.take('Status?', { as: 'change' });
    s.take('What is it made of?');
    s.take('Status?', { as: 'next' });
    await s.settled();
    expect(taken).toEqual([...changes, 'Status?']);
    expect(s.updates().slice(-2).map((u) => u.status)).toEqual(['next', 'next']);
  });
});

describe('what a manager said about a change', () => {
  const pieces = ['a', 'b'].map((id): Piece => ({ state: 'working', assignment: { subtaskId: id, subtaskTitle: id, description: id, expectedOutput: 'x', constraints: [], peerT3Ids: [], parentT2: 't' } as T2ToT3Assignment }));

  it('is read piece by piece, and names it does not know are dropped', () => {
    const { tell, add } = readAdjustment('{"pieces":[{"id":"a","instructions":"In Rust."},{"id":"z","instructions":"?"}],"add":[{"title":"Bench","description":"Measure it","dependsOn":["a","z"]},{"title":"empty"}]}', pieces);
    expect([...tell]).toEqual([['a', 'In Rust.']]);
    expect(add).toEqual([{ subtaskTitle: 'Bench', description: 'Measure it', expectedOutput: 'The work described', dependsOn: ['a'] }]);
  });

  it('is everyone hearing it when it gives the change to nobody, or cannot be read', () => {
    for (const reply of ['{"pieces":[],"add":[]}', 'I would tell a.', '[]']) expect([...readAdjustment(reply, pieces).tell.keys()]).toEqual(['a', 'b']);
  });
});

describe('a change in a prompt', () => {
  it('leaves a request without one as it was', () => {
    expect(withChanges('Build it', [])).toBe('Build it');
    expect(withChanges('Build it', [{ id: '1', text: 'in Rust' }])).toMatch(/^Build it\n\nSince then[\s\S]*wins[\s\S]*- "in Rust"$/);
  });

  it('is told in the user\'s words, then in what they mean for that worker', () => {
    expect(changeMessage([{ id: '1', text: 'in Rust' }])).not.toContain('your manager');
    expect(changeMessage([{ id: '1', text: 'in Rust', means: 'Use axum.' }])).toMatch(/- "in Rust"[\s\S]*from your manager:\nUse axum\./);
  });
});

describe('the messages of a run', () => {
  it('say what becomes of each, and end with the run', async () => {
    const said: SteerUpdate[] = [];
    const s = new Steering('Build it', async () => '{"kind":"change","for":["s1","s2"]}', (u) => said.push(u));
    const taken: unknown[] = [];
    s.attach({ workParts: () => parts, takeChange: (...a) => taken.push(a) });
    const { id } = s.take('in Rust');
    await s.settled();
    expect(taken).toEqual([[{ id, text: 'in Rust' }, ['s1', 's2']]]);
    s.read([id]);
    s.workedIn(id, 's1');
    expect(s.updates()[0]!.status).toBe('working'); // Docs has not said so yet
    s.workedIn(id, 's2');
    expect(said.map((u) => u.status)).toEqual(['sorting', 'passed', 'working', 'done']);
    expect(said.at(-1)!.to).toEqual(['Backend', 'Docs']);
    s.close();
    expect(s.take('more').status).toBe('next');
    expect(s.changes()).toEqual([{ id, text: 'in Rust' }]);
  });
});

describe('a run that ends with a change something was made from already', () => {
  it('keeps it with the parts that lack it, and leaves only what nobody started on for later', async () => {
    const s = new Steering('Build it', async () => '{"kind":"change","for":["s1","s2"]}');
    s.attach({ workParts: () => parts, takeChange: () => {} });
    for (const id of ['tested', 'plain']) s.take(id, { id });
    await s.settled();
    await s.testWith(['tested'], async () => 'the tests');
    s.workedIn('tested', 's2');
    s.close();
    expect(s.updates().map((u) => [u.id, u.status, u.late])).toEqual([['tested', 'working', undefined], ['plain', 'next', true]]);
    expect(s.changes().map((c) => c.id)).toEqual(['tested']);
    expect([...s.open()]).toEqual([['s1', [{ id: 'tested', text: 'tested' }]]]);
  });
});
