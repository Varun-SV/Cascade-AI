import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveAnswer } from './live-answer.js';

function terminal(root = 'T1') {
  let screen = '';
  const answer = new LiveAnswer(() => root, { append: (text) => { screen += text; }, replace: (text) => { screen = text; } });
  /** What is on screen once everything that waits is drawn. */
  const later = () => { vi.advanceTimersByTime(60); return screen; };
  return { answer, later, now: () => screen };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('the answer in the terminal', () => {
  it('stays as it is while the root corrects it, however long that takes, and then gives its place', () => {
    const { answer, later } = terminal('T1');
    answer.token({ text: 'I began ', tierId: 'T1', primary: true });
    answer.token({ text: 'as an idea.', tierId: 'T1', primary: true });
    expect(later()).toBe('I began as an idea.');
    // The correction as it is written, by the same tier.
    answer.token({ text: 'In 2023 ', tierId: 'T1', primary: false });
    expect(later()).toBe('I began as an idea.');
    answer.token({ text: 'I began', tierId: 'T1', primary: false });
    expect(later()).toBe('I began as an idea.');
    answer.replace({ text: 'In 2023 I began as an idea.', tierId: 'T1', primary: true });
    expect(later()).toBe('In 2023 I began as an idea.');
  });

  it('takes the place of what was said on the way, also what was not drawn yet', () => {
    const { answer, later } = terminal();
    answer.token({ text: "I'll look ", primary: true });
    later();
    answer.token({ text: 'that up.', primary: true });
    answer.replace({ text: '', primary: true });
    answer.token({ text: 'It was in 2023.', primary: true });
    expect(later()).toBe('It was in 2023.');
  });

  it('has the words of the tier that says they are the answer, or else of the root', () => {
    const { answer, later } = terminal('t3-root');
    answer.token({ text: 'fast ', tierId: 'fast', primary: true });
    answer.token({ text: 'a worker ', tierId: 'T3_1a2b3c4d', primary: false });
    answer.token({ text: 'another ', tierId: 'T3_5e6f7a8b' });
    answer.token({ text: 'root', tierId: 't3-root' });
    expect(later()).toBe('fast root');
  });

  it('is drawn at once at the end, and nothing after it was stopped', () => {
    const { answer, later, now } = terminal();
    answer.token({ text: 'All', primary: true });
    answer.flush();
    expect(now()).toBe('All');
    answer.token({ text: ' of it', primary: true });
    answer.stop();
    expect(later()).toBe('All');
  });
});
