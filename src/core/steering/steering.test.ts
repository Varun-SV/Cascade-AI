import { describe, expect, it } from 'vitest';
import type { T2ToT3Assignment } from '../../types.js';
import { readAdjustment, type Piece } from './adjust.js';
import { changeMessage, withChanges } from './changes.js';
import { Steering, asksForNothing, readRoute, sortPrompt, type SteerUpdate, type WorkPart } from './steering.js';

const parts: WorkPart[] = [{ id: 's1', title: 'Backend', about: 'x', state: 'working' }, { id: 's2', title: 'Docs', about: 'y', state: 'done' }];

describe('what the small model said about a message', () => {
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
