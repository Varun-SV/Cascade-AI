// A run going on is heard until it is over, whichever session is on screen, and also when it ended
// while the window's line to its server was down.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { answerGrew, loadTranscript, runEnded, runShown, runStarted, saidChanged, store, type ChatMessage } from '../store/index.js';
import { leaveSession, openSession, runOver, runWasOver } from '../utils/sessionLoad.js';
import { goesNow } from './goes-now.js';

const app = () => store.getState().app;
const question: ChatMessage = { id: 'q', role: 'user', content: 'Write a novel', timestamp: 1 };
let saved: Record<string, Array<{ role: string; content: string }>> = {};
let sent: string[] = [];
const socket = { emit: (event: string, d: { sessionId: string }) => { sent.push(`${event} ${d.sessionId}`); } } as unknown as Socket;
const say = (id: string, text: string) => store.dispatch(saidChanged({ type: 'say', said: { id, text, sessionId: 'novel', status: 'next' } }));
const goes = () => goesNow(app())?.id;

beforeEach(() => {
  store.dispatch(runEnded());
  for (const { id } of app().said) store.dispatch(saidChanged({ type: 'gone', id }));
  store.dispatch(loadTranscript({ sessionId: 'novel', messages: [question] }));
  saved = { novel: [question, { role: 'assistant', content: 'All of it' }], other: [] };
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ ok: true, json: async () => ({ messages: (saved[url.split('/').at(-1)!] ?? []).map((m, i) => ({ id: `${i}`, timestamp: '2026-12-25T00:00:00Z', ...m })) }) })));
});

describe('a run going on in a session that is not on screen', () => {
  it('is still heard after the window that came back to it goes to another session, until it is over', async () => {
    store.dispatch(runShown({ sessionId: 'novel', text: 'Chapter one.', agents: [], thinking: [] })); // a reloaded window
    await openSession(socket, 'other');
    expect(sent).toEqual(['join:session other']);
    store.dispatch(runEnded());
    runOver(socket, 'novel');
    expect(sent.at(-1)).toBe('leave:session novel');
  });

  it('is left at once when nothing is going on in it, and never while it is the one on screen', async () => {
    await openSession(socket, 'other');
    expect(sent).toEqual(['leave:session novel', 'join:session other']);
    sent = [];
    runOver(socket, 'other');
    expect(sent).toEqual([]);
    store.dispatch(runStarted({ sessionId: 'other' }));
    leaveSession(socket, 'other'); // New chat, during it
    expect(sent).toEqual([]);
  });
});

describe('what waits in a session that is not on screen', () => {
  it('goes when that one is opened, once its own messages are there, and never into the one shown before', async () => {
    store.dispatch(loadTranscript({ sessionId: 'other', messages: [] }));
    store.dispatch(saidChanged({ type: 'say', said: { id: 'm1', text: 'Then a sequel', sessionId: 'novel', status: 'next', waiting: 'goes' } }));
    expect(goes()).toBeUndefined();
    const opening = openSession(socket, 'novel');
    expect([app().activeSessionId, app().sessionId, goes()]).toEqual(['novel', 'other', undefined]);
    await opening;
    expect([app().sessionId, goesNow(app())]).toEqual(['novel', expect.objectContaining({ id: 'm1', sessionId: 'novel' })]);
  });
});

describe('a run that ended while the window was cut off', () => {
  beforeEach(() => {
    store.dispatch(runStarted({ sessionId: 'novel' }));
    store.dispatch(answerGrew({ sessionId: 'novel', text: 'Chapter one. ' }));
    say('m1', 'Then a sequel');
  });

  it('is over here too: its answer is the saved one, and what waited for it goes', async () => {
    const steered = [{ id: 'm0', text: 'Make it sad', status: 'done' as const }, { id: 'm1', text: 'Then a sequel', status: 'next' as const }];
    saved['novel'] = [question, { role: 'user', content: 'Make it sad' }, { role: 'assistant', content: 'All of it, sad' }];
    const done = runWasOver(socket, { sessionId: 'novel', ended: 'well', steered });
    expect(goes()).toBeUndefined(); // not before the answer it follows is there
    await done;
    expect(app().messages.map((m) => m.content)).toEqual(['Write a novel', 'Make it sad', 'All of it, sad']);
    expect([app().runActive, goes()]).toEqual([false, 'm1']);
  });

  it('asks about what waited when it was stopped, failed, or nobody can say', async () => {
    for (const ended of ['stopped', 'failed', undefined] as const) {
      store.dispatch(runStarted({ sessionId: 'novel' }));
      await runWasOver(socket, { sessionId: 'novel', ended });
      expect([app().runActive, goes(), app().said.map((s) => s.waiting)], `${ended}`).toEqual([false, undefined, ['asks']]);
    }
  });

  it('takes back a run of its own that another window had started long before', async () => {
    // As it sends what waited: the message, an empty answer, and a run going on.
    store.dispatch(runEnded());
    store.dispatch(loadTranscript({ sessionId: 'novel', messages: [question, { id: 'x', role: 'user', content: 'Then a sequel', timestamp: 2 }, { id: 'y', role: 'assistant', content: '', timestamp: 2, streaming: true }] }));
    store.dispatch(runStarted({ sessionId: 'novel' }));
    saved['novel'] = [question, { role: 'assistant', content: 'All of it' }, { role: 'user', content: 'Then a sequel' }, { role: 'assistant', content: 'The sequel' }];
    await runWasOver(socket, { sessionId: 'novel', ended: 'well' });
    expect([app().runActive, app().messages.map((m) => m.content)]).toEqual([false, ['Write a novel', 'All of it', 'Then a sequel', 'The sequel']]);
  });

  it('leaves another run, and one that is going on, alone', async () => {
    await runWasOver(socket, { sessionId: 'other', ended: 'well' });
    expect([app().runActive, app().messages.at(-1)!.content]).toEqual([true, 'Chapter one. ']);
  });

  it('is over though its session cannot be read: the words so far stay', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    await runWasOver(socket, { sessionId: 'novel', ended: 'well' });
    expect(app().messages.at(-1)).toMatchObject({ content: 'Chapter one. ', streaming: false });
  });
});
