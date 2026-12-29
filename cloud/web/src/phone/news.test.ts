import { describe, expect, it } from 'vitest';
import { beginningOf, forInbox, newsOf } from './news.js';

const chat = (id: string, updatedAt: number, over = {}) => ({ id, userId: 'u', title: id, createdAt: 0, updatedAt, ...over });

describe('what is new in the chats', () => {
  it('has what waits for the person first, then what is worked on, then what ended while they were away', () => {
    const chats = [
      chat('answered', 9, { unseen: true, said: '# Lisbon\n\nStart in **Alfama**.' }), chat('newer', 10, { unseen: true, said: 'Yes.' }), chat('read', 8),
      chat('failed', 7, { unseen: true, failed: true }), chat('asks', 1, { unseen: true, said: 'of before' }), chat('working', 2), chat('begun', 3),
    ];
    const news = newsOf(chats, [{ id: 'asks', status: 'Working…', asks: 'It has a question for you.' }, { id: 'working', status: 'Reading files', asks: null }, { id: 'begun', status: null, asks: null }]);
    expect(news.map((n) => [n.kind, n.chat.id, n.what])).toEqual([
      ['asks', 'asks', 'It has a question for you.'],
      ['working', 'begun', 'Working…'], ['working', 'working', 'Reading files'],
      ['failed', 'failed', 'The run stopped with a problem.'],
      ['answer', 'newer', 'Yes.'], ['answer', 'answered', 'Start in Alfama.'],
    ]);
    expect(forInbox(news).map((n) => n.chat.id)).toEqual(['asks', 'failed', 'newer', 'answered']);
  });

  it('shows how an answer begins, in plain words and without its title', () => {
    expect(beginningOf('<think>hm, 3 days</think># Plan\n\n![a](x.png)\n1. **Day one:** the [castle](https://x.example)\n2. `Belém`\n\n```sh\nrm -rf /\n```\n| a | b |\n|---|---|')).toBe('Day one: the castle Belém');
    // Nothing but a title, and one that was cut in the middle of its markup.
    expect(beginningOf('## Only a title')).toBe('Only a title');
    expect(beginningOf('See [the guide](https://x.exam')).toBe('See the guide');
    const long = beginningOf(`${'some words, '.repeat(30)}`);
    expect(long.length).toBeLessThanOrEqual(141);
    expect(long).toMatch(/some words, some…$/);
  });
});
