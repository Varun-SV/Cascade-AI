import { describe, expect, it } from 'vitest';
import { unsent, writtenIn } from './unsent.js';

const picture = { id: 'f1', kind: 'image' as const, mime: 'image/png', filename: null };
const draft = { sessionId: 'a', prompt: 'open these', attachments: [picture] };

describe('a message not sent yet', () => {
  it('is its chat\'s alone', () => {
    unsent.set('a', { text: 'for a', files: [picture] });
    unsent.set('b', { text: 'for b' });
    expect([unsent.of('a'), unsent.of('b'), unsent.of('c')]).toMatchObject([{ text: 'for a', files: [picture] }, { text: 'for b', files: [] }, { text: '', files: [] }]);
  });

  it('is filled with a draft that waits in its chat once, and what is made of that stays', () => {
    expect(unsent.lacks('d', undefined)).toBe(false);
    expect(unsent.lacks('d', draft)).toBe(true);
    unsent.set('d', { text: draft.prompt, files: draft.attachments, draft });
    unsent.set('d', { text: 'open these, and sort them' });
    expect(unsent.lacks('d', draft)).toBe(false);
    // One handed over again is another.
    expect(unsent.lacks('d', { ...draft })).toBe(true);
  });

  it('goes along from one new chat to the next', () => {
    const app = { activeSessionId: null, sessionId: 'x1', messages: [], sessions: [], composerDrafts: {} };
    expect(writtenIn(app)).toBe('new');
    expect(writtenIn({ ...app, sessionId: 'x2' })).toBe('new');
    expect(writtenIn({ ...app, composerDrafts: { x1: draft } })).toBe('x1');
    expect(writtenIn({ ...app, messages: [{ id: '1', role: 'user', content: 'hi', timestamp: 0 }] })).toBe('x1');
    expect(writtenIn({ ...app, sessions: [{ sessionId: 'x1' }] as never })).toBe('x1');
  });
});
