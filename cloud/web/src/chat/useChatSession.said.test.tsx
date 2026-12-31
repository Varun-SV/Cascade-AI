// Saying something to a run that is going on: it goes to that run, stands as the server says it
// does, and what the run could not take in goes next once the chat is free.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { useChatSession, type ChatMessage } from './useChatSession.js';
import { getMessages } from '../lib/api.js';

let saved: unknown[] = [];
vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async () => ({ messages: saved })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));
vi.mock('../lib/prefs.js', async (orig) => ({ ...(await orig<typeof import('../lib/prefs.js')>()), localModelEnabled: () => false }));

function fakeSocket() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const runs: Array<{ payload: Record<string, unknown>; ack: (a: unknown) => void }> = [];
  const sent: Array<[string, Record<string, unknown>]> = [];
  const socket = {
    connected: true,
    on(event: string, fn: (...args: unknown[]) => void) { (handlers.get(event) ?? handlers.set(event, new Set()).get(event)!).add(fn); return this; },
    off(event: string, fn: (...args: unknown[]) => void) { handlers.get(event)?.delete(fn); return this; },
    connect() { return this; },
    emit(event: string, payload?: unknown, ack?: (a: unknown) => void) {
      if (event === 'chat:run' && ack) runs.push({ payload: payload as Record<string, unknown>, ack });
      else sent.push([event, payload as Record<string, unknown>]);
      return this;
    },
  };
  const fire = (event: string, payload?: unknown) => { for (const h of [...(handlers.get(event) ?? [])]) h(payload); };
  return {
    runs, sent, fire, socket: socket as unknown as Socket,
    said: () => sent.filter(([e]) => e === 'chat:steer').map(([, p]) => p),
    stands: (i: number, id: unknown, status: string, more = {}) => fire('chat:steered', { runId: runs[i]!.payload['runId'], conversationId: 'c1', id, text: 'x', status, ...more }),
    /** The run ends as the server ends one: its own event, then the answer to the page that began it. */
    end: (i: number, steered: unknown[] = [], more: Record<string, unknown> = {}) => {
      fire('session:complete', { runId: runs[i]!.payload['runId'], conversationId: 'c1', result: { steered }, cancelled: false, ...more });
      runs[i]!.ack({ conversationId: 'c1', output: 'done', steered, cancelled: false, ...more });
    },
  };
}

async function running(prompt = 'Build it in Go') {
  const fake = fakeSocket();
  const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'c1'));
  act(() => { view.result.current.send({ prompt }); });
  await waitFor(() => expect(fake.runs).toHaveLength(1));
  return { fake, view, chat: () => view.result.current };
}

describe('something said while a run is going on', () => {
  it('shows an immediate status answer and never sends it as a new task', async () => {
    const { fake, chat } = await running();
    const text = 'What are the workers doing?';
    act(() => { chat().say(text); });
    const id = fake.said()[0]!['id'];
    const reply = { id, text, status: 'answered', answer: 'A worker is checking the tests.' };
    act(() => { fake.stands(0, id, reply.status, reply); });
    expect(chat().said).toEqual([reply]);
    expect([chat().upNext, chat().busyHere]).toEqual([[], true]);
    saved = [{ id: 'u1', role: 'user', content: 'Build it in Go' }, { id: 'a1', role: 'assistant', content: 'done', steered: [reply] }];
    await act(async () => { fake.end(0, [reply]); });
    await waitFor(() => expect(chat().messages.at(-1)?.steered).toEqual([reply]));
    expect([chat().said, chat().upNext, chat().nextToGo]).toEqual([[], [], null]);
    expect(fake.runs).toHaveLength(1);
  });

  it('goes to that run, and stands as the server says', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Use Rust'); });
    const [sent] = fake.said();
    expect(sent).toEqual({ runId: fake.runs[0]!.payload['runId'], id: expect.any(String), text: 'Use Rust' });
    expect(chat().said).toEqual([expect.objectContaining({ text: 'Use Rust', status: 'sorting' })]);
    act(() => { fake.stands(0, sent!['id'], 'working', { text: 'Use Rust', to: ['Backend'] }); });
    expect(chat().said).toEqual([expect.objectContaining({ text: 'Use Rust', status: 'working', to: ['Backend'] })]);
    // It is not a second run, nor a message of its own in the chat.
    expect(fake.runs).toHaveLength(1);
    expect(chat().messages.map((m) => m.content)).toEqual(['Build it in Go']);
  });

  it('is shown with the answer it went into once that is there', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Use Rust'); });
    const done = { id: fake.said()[0]!['id'], text: 'Use Rust', status: 'done', to: ['Backend'] };
    saved = [];
    await act(async () => { fake.end(0, [done]); });
    expect(chat().said).toEqual([]);
    expect(chat().upNext).toEqual([]);
    saved = [{ id: 'u1', role: 'user', content: 'Build it in Go' }, { id: 'a1', role: 'assistant', content: 'done', steered: [done] }];
    await act(async () => { chat().setConversationId('c1'); });
  });

  it('waits for the run to end when it is not for it, and is then the next to go', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Then a tweet'); });
    const id = fake.said()[0]!['id'];
    act(() => { fake.stands(0, id, 'next', { text: 'Then a tweet' }); });
    expect(chat().said).toEqual([]);
    expect(chat().upNext).toEqual([expect.objectContaining({ id, text: 'Then a tweet' })]);
    expect(chat().nextToGo).toBeNull(); // the run is still going
    const left = [{ id, text: 'Then a tweet', status: 'next' }];
    saved = [{ id: 'u1', role: 'user', content: 'Build it in Go' }, { id: 'a1', role: 'assistant', content: 'done', steered: left }];
    await act(async () => { fake.end(0, left); });
    await waitFor(() => expect(chat().nextToGo).toMatchObject({ id, text: 'Then a tweet' }));
    expect(chat().upNext).toHaveLength(1); // once, though the saved answer has it too
    // Its turn is the server's to save, and takes it off that answer.
    act(() => { chat().send({ prompt: chat().claimWaiting(id as string)!, waited: id as string }); });
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    expect(fake.runs[1]!.payload).toMatchObject({ prompt: 'Then a tweet', waited: id });
    expect(chat().upNext).toEqual([]);
    act(() => { fake.fire('chat:unsteered', { runId: fake.runs[1]!.payload['runId'], conversationId: 'c1', id }); });
    await act(async () => { fake.end(1, []); });
    expect(chat().upNext).toEqual([]);
    expect(fake.sent.filter(([e]) => e === 'chat:unsteer')).toEqual([]);
  });

  /** One run that ended well, with `texts` waiting for after it. */
  async function waiting(...texts: string[]) {
    const r = await running();
    act(() => { for (const t of texts) r.chat().say(t); });
    const left = r.fake.said().map((s) => ({ id: s['id'] as string, text: s['text'], status: 'next' }));
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: left }];
    await act(async () => { r.fake.end(0, left); });
    await waitFor(() => expect(r.chat().nextToGo?.id).toBe(left[0]!.id));
    const send = (id: string) => act(() => { r.chat().send({ prompt: r.chat().claimWaiting(id)!, waited: id }); });
    return { ...r, ids: left.map((s) => s.id), send };
  }

  it('is not lost when its own run is refused, nor are those behind it: it asks, and is never sent again by itself', async () => {
    const { fake, chat, ids: [a, b], send } = await waiting('Then a tweet', 'And a poster');
    send(a!);
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    expect(chat().claimWaiting(a!)).toBeUndefined(); // it is on its way
    // The plan's limit, say: an answer to the page, and nothing else.
    await act(async () => { fake.runs[1]!.ack({ error: 'You have used today\'s runs.' }); });
    expect(chat().error).toMatch(/today/);
    expect(chat().upNext).toEqual([expect.objectContaining({ id: a, waiting: 'asks' }), expect.objectContaining({ id: b, waiting: 'asks' })]);
    expect(chat().nextToGo).toBeNull();
    expect(chat().messages.map((m) => m.content)).toEqual(['x', 'done']); // the turn that never was is not shown as one
    send(a!);
    await waitFor(() => expect(fake.runs).toHaveLength(3));
    act(() => { fake.fire('chat:unsteered', { runId: fake.runs[2]!.payload['runId'], conversationId: 'c1', id: a }); });
    expect(chat().upNext.map((s) => s.id)).toEqual([b]);
  });

  it('that another tab has sent already goes from the list, and the chat is shown as it is saved', async () => {
    const { fake, chat, ids: [a], send } = await waiting('Then a tweet');
    send(a!);
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    const runId = fake.runs[1]!.payload['runId'];
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done' }, { id: 'u2', role: 'user', content: 'Then a tweet' }, { id: 'a2', role: 'assistant', content: 'the tweet' }];
    await act(async () => {
      fake.fire('chat:unsteered', { runId, conversationId: 'c1', id: a });
      fake.fire('session:error', { runId, conversationId: 'c1', error: 'sent already' });
      fake.runs[1]!.ack({ error: 'This message was sent already.' });
    });
    await waitFor(() => expect(chat().messages.map((m) => m.content)).toEqual(['x', 'done', 'Then a tweet', 'the tweet']));
    expect([chat().upNext, chat().nextToGo, chat().busyHere]).toEqual([[], null, false]);
    expect(chat().error).toMatch(/sent already/);
  });

  it('that asks for nothing starts nothing after the run', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('merci !'); });
    const id = fake.said()[0]!['id'];
    act(() => { fake.stands(0, id, 'noted', { text: 'merci !' }); });
    expect([chat().said.map((s) => s.status), chat().upNext]).toEqual([['noted'], []]);
    const steered = [{ id, text: 'merci !', status: 'noted' }];
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered }];
    await act(async () => { fake.end(0, steered); });
    await waitFor(() => expect(chat().messages).toHaveLength(2));
    expect([chat().said, chat().upNext, chat().nextToGo]).toEqual([[], [], null]);
    expect(fake.runs).toHaveLength(1);
  });

  it('is not lost, nor sent twice, when sending it stops short on this page', async () => {
    const { fake, chat, ids: [a] } = await waiting('Then a tweet');
    // A dialog asks something first: until it is answered nothing else goes.
    let text: string | undefined;
    act(() => { text = chat().claimWaiting(a!); });
    expect(text).toBe('Then a tweet');
    expect(chat().nextToGo).toBeNull();
    expect(chat().claimWaiting(a!)).toBeUndefined();
    act(() => { chat().holdWaiting(a!); }); // it was closed
    expect([chat().upNext, chat().nextToGo]).toEqual([[expect.objectContaining({ id: a, waiting: 'asks' })], null]);
    // Too long to be sent at all.
    act(() => { chat().send({ prompt: 'x'.repeat(3_000_000), waited: chat().claimWaiting(a!) && a }); });
    expect(chat().upNext).toEqual([expect.objectContaining({ id: a, waiting: 'asks' })]);
    expect(fake.runs).toHaveLength(1);
  });

  /** The page is cut off, and told afterwards how things stand. */
  const back = (fake: ReturnType<typeof fakeSocket>, finished: unknown[], live: string[] = []) => act(async () => {
    fake.fire('run:resumed', { active: live.length, active_conversations: live.map(() => 'c1'), active_runs: live.map((runId) => ({ runId, conversationId: 'c1' })), finished });
  });

  it('is not sent again when it went into an answer that was finished while the page was cut off', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Use Rust'); });
    const done = [{ id: fake.said()[0]!['id'], text: 'Use Rust', status: 'done' }];
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: done }];
    await back(fake, [{ runId: fake.runs[0]!.payload['runId'], conversationId: 'c1', steered: done }]);
    await waitFor(() => expect(chat().messages).toHaveLength(2));
    expect([chat().said, chat().upNext, chat().nextToGo]).toEqual([[], [], null]);
  });

  it('asks when the run was stopped while the page was cut off, and is told apart from another run\'s in the same chat', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Then a tweet'); });
    const mine = fake.runs[0]!.payload['runId'] as string;
    act(() => { fake.stands(0, fake.said()[0]!['id'], 'next', { text: 'Then a tweet' }); });
    act(() => { fake.fire('chat:steered', { runId: 'r-other', conversationId: 'c1', id: 'o1', text: 'Then a poster', status: 'next' }); });
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'so far' }];
    await back(fake, [
      { runId: mine, conversationId: 'c1', cancelled: true, steered: [{ id: fake.said()[0]!['id'], text: 'Then a tweet', status: 'next' }] },
      { runId: 'r-other', conversationId: 'c1', steered: [{ id: 'o1', text: 'Then a poster', status: 'next' }] },
    ]);
    await waitFor(() => expect(chat().upNext.map((s) => [s.text, s.waiting])).toEqual([['Then a tweet', 'asks'], ['Then a poster', 'goes']]));
  });

  it('is not lost with a run that failed while the page was cut off, though it had been handed on already', async () => {
    for (const status of ['passed', 'working']) {
      const { fake, chat } = await running();
      act(() => { chat().say('Use Rust'); });
      const id = fake.said()[0]!['id'];
      act(() => { fake.stands(0, id, status, { text: 'Use Rust', to: ['Backend'] }); });
      saved = [{ id: 'u1', role: 'user', content: 'x' }]; // a failed run saves no answer
      await back(fake, [{ runId: fake.runs[0]!.payload['runId'], conversationId: 'c1', error: 'no credit' }]);
      await waitFor(() => expect(chat().upNext, status).toEqual([expect.objectContaining({ id, text: 'Use Rust', waiting: 'asks' })]));
      expect(chat().nextToGo).toBeNull();
    }
  });

  it('asks when nobody can say how the run ended, until the saved answer does', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Use Rust'); chat().say('Then a tweet'); });
    const [rust, tweet] = fake.said().map((s) => s['id'] as string);
    let arrive!: () => void;
    const answer = { id: 'a1', role: 'assistant', content: 'done', steered: [{ id: rust, text: 'Use Rust', status: 'done' }, { id: tweet, text: 'Then a tweet', status: 'next' }] };
    vi.mocked(getMessages).mockImplementationOnce(() => new Promise((r) => { arrive = () => r({ messages: [{ id: 'u1', role: 'user', content: 'x' }, answer] } as never); }));
    await back(fake, []);
    expect([chat().upNext.map((s) => s.waiting), chat().nextToGo]).toEqual([['asks', 'asks'], null]);
    await act(async () => { arrive(); });
    await waitFor(() => expect(chat().upNext.map((s) => [s.id, s.waiting])).toEqual([[tweet, 'asks']]));
  });

  it('waits again when its run is refused after the page was cut off and is back, with no other word than that', async () => {
    const { fake, chat, ids: [a], send } = await waiting('Then a tweet');
    send(a!);
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    const runId = fake.runs[1]!.payload['runId'] as string;
    await back(fake, [], [runId]);
    expect(chat().upNext).toEqual([]);
    await act(async () => { fake.fire('session:error', { runId, conversationId: 'c1', error: 'Your computer did not answer.' }); });
    await waitFor(() => expect(chat().upNext).toEqual([expect.objectContaining({ id: a, waiting: 'asks' })]));
    expect([chat().busyHere, chat().error]).toEqual([false, 'Your computer did not answer.']);
  });

  it('that was on its way when the page was cut off is gone if its turn was saved, and waits if it was not', async () => {
    for (const saidSo of [true, false]) {
      const { fake, chat, ids: [a], send } = await waiting('Then a tweet');
      send(a!);
      await waitFor(() => expect(fake.runs).toHaveLength(2));
      const runId = fake.runs[1]!.payload['runId'];
      await back(fake, [saidSo ? { runId, conversationId: 'c1', unsteered: [a] } : { runId, conversationId: 'c1', error: 'refused' }]);
      await waitFor(() => expect(chat().upNext.map((s) => s.waiting), `${saidSo}`).toEqual(saidSo ? [] : ['asks']));
    }
  });

  it('that the server never heard of is not lost either', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Use Rust'); });
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done' }];
    await act(async () => { fake.end(0, []); });
    await waitFor(() => expect(chat().nextToGo).toMatchObject({ text: 'Use Rust' }));
  });

  it('is asked about first when the run was stopped or failed', async () => {
    for (const how of ['stopped', 'failed']) {
      const { fake, chat } = await running();
      act(() => { chat().say('Then a tweet'); });
      const id = fake.said()[0]!['id'];
      act(() => { fake.stands(0, id, 'next', { text: 'Then a tweet' }); });
      saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'so far' }];
      await act(async () => {
        if (how === 'stopped') fake.end(0, [{ id, text: 'Then a tweet', status: 'next' }], { cancelled: true });
        else { fake.fire('session:error', { runId: fake.runs[0]!.payload['runId'], conversationId: 'c1', error: 'no' }); fake.runs[0]!.ack({ error: 'no' }); }
      });
      await waitFor(() => expect(chat().upNext).toEqual([expect.objectContaining({ id, waiting: 'asks' })]));
      expect(chat().nextToGo).toBeNull();
    }
  });

  it('can be given another course, or taken back', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Use Rust'); });
    const id = fake.said()[0]!['id'] as string;
    act(() => { chat().setCourse(id, 'next'); });
    expect(fake.said()[1]).toEqual({ runId: fake.runs[0]!.payload['runId'], id, text: 'Use Rust', as: 'next' });
    act(() => { chat().takeBack(id); });
    expect(fake.sent.at(-1)).toEqual(['chat:unsteer', { runId: fake.runs[0]!.payload['runId'], id }]);
    expect(chat().said).toHaveLength(1); // until the server says it is in time
    act(() => { fake.fire('chat:unsteered', { runId: fake.runs[0]!.payload['runId'], id }); });
    expect(chat().said).toEqual([]);
  });

  it('keeps its place behind the next run when there are several', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('First'); chat().say('Second'); });
    const [a, b] = fake.said().map((s) => s['id'] as string);
    const left = [{ id: a, text: 'First', status: 'next' }, { id: b, text: 'Second', status: 'next' }];
    act(() => { for (const s of left) fake.stands(0, s.id, 'next', { text: s.text }); });
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: left }];
    await act(async () => { fake.end(0, left); });
    await waitFor(() => expect(chat().nextToGo?.id).toBe(a));
    act(() => { chat().send({ prompt: chat().claimWaiting(a!)!, waited: a }); });
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    // The server keeps it with the run now going, so it is not lost with this page.
    expect(fake.said().at(-1)).toEqual({ runId: fake.runs[1]!.payload['runId'], id: b, text: 'Second', as: 'next' });
    expect(chat().upNext.map((s) => s.id)).toEqual([b]);
  });

  it('belongs to its own chat', async () => {
    const { fake, view, chat } = await running();
    act(() => { chat().say('Use Rust'); });
    await act(async () => { view.result.current.setConversationId('c2'); });
    expect(chat().said).toEqual([]);
    act(() => { fake.stands(0, fake.said()[0]!['id'], 'next', { text: 'Use Rust' }); });
    expect(chat().upNext).toEqual([]);
    await act(async () => { view.result.current.setConversationId('c1'); });
    expect(chat().upNext).toHaveLength(1);
  });

  it('is there again on a page that was reloaded, during the run and after it', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'c1'));
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['c1'], active_runs: [{ runId: 'r9', conversationId: 'c1' }] });
      fake.fire('chat:steered', { runId: 'r9', conversationId: 'c1', id: 's1', text: 'Use Rust', status: 'working' });
    });
    expect(view.result.current.said).toEqual([expect.objectContaining({ id: 's1', status: 'working' })]);

    const after = fakeSocket();
    const later = renderHook(() => useChatSession(after.socket, [], 'general', undefined, 'c1'));
    const chat: ChatMessage[] = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: [{ id: 's1', text: 'Use Rust', status: 'done' }, { id: 's2', text: 'Then a tweet', status: 'next' }] }];
    act(() => { later.result.current.loadMessages(chat); });
    // Not sent by itself: it may have been waiting for days.
    expect(later.result.current.upNext).toEqual([expect.objectContaining({ id: 's2', waiting: 'asks' })]);
    expect(later.result.current.nextToGo).toBeNull();
    act(() => { later.result.current.takeBack('s2'); });
    expect(later.result.current.upNext).toEqual([]);
    expect(after.sent.at(-1)).toEqual(['chat:unsteer', { conversationId: 'c1', id: 's2' }]);
  });

  it('is there again on a page reloaded after a run that failed, which has no answer to stand with', () => {
    const after = fakeSocket();
    const later = renderHook(() => useChatSession(after.socket, [], 'general', undefined, 'c1'));
    const chat: ChatMessage[] = [
      { id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: [{ id: 's2', text: 'And a poster', status: 'next' }] },
      { id: 'u2', role: 'user', content: 'Then a tweet' }, // went, and failed
    ];
    act(() => { later.result.current.loadMessages(chat); });
    expect(later.result.current.upNext).toEqual([expect.objectContaining({ id: 's2', waiting: 'asks' })]);
    // Another tab has taken it back, or sent it.
    act(() => { after.fire('chat:unsteered', { conversationId: 'c1', id: 's2' }); });
    expect(later.result.current.upNext).toEqual([]);
    act(() => { later.result.current.takeBack('s2'); });
    expect(after.sent.filter(([e]) => e === 'chat:unsteer')).toEqual([]);
  });

  it('is taken back everywhere when its run had no answer to keep it with', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Then a tweet'); });
    const id = fake.said()[0]!['id'] as string;
    saved = [{ id: 'u1', role: 'user', content: 'Build it in Go' }];
    await act(async () => {
      fake.fire('session:error', { runId: fake.runs[0]!.payload['runId'], conversationId: 'c1', error: 'It failed.' });
      fake.runs[0]!.ack({ error: 'It failed.' });
    });
    expect(chat().upNext).toEqual([expect.objectContaining({ id, waiting: 'asks' })]);
    act(() => { chat().takeBack(id); });
    expect(chat().upNext).toEqual([]);
    expect(fake.sent.at(-1)).toEqual(['chat:unsteer', { conversationId: 'c1', id }]);
  });

  it('waits for the answer it is to follow, which is fetched again when that fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 400 });
    try {
      const { fake, chat } = await running();
      act(() => { chat().say('Then a tweet'); });
      const id = fake.said()[0]!['id'];
      const left = [{ id, text: 'Then a tweet', status: 'next' }];
      saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'the answer', steered: left }];
      // Cut off and back again: the answer reaches this page only with the saved chat.
      act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['c1'], active_runs: [{ runId: fake.runs[0]!.payload['runId'], conversationId: 'c1' }] }); });
      vi.mocked(getMessages).mockRejectedValueOnce(new Error('Too many requests. Slow down.'));
      await act(async () => { fake.fire('session:complete', { runId: fake.runs[0]!.payload['runId'], conversationId: 'c1', result: { steered: left } }); });
      expect(chat().nextToGo).toBeNull();
      await waitFor(() => expect(chat().messages.map((m) => m.content)).toEqual(['x', 'the answer']), { timeout: 4000 });
      expect(chat().nextToGo).toMatchObject({ id });
    } finally { vi.useRealTimers(); }
  });

  it('goes next though the run ended while the page was cut off', async () => {
    const { fake, chat } = await running();
    act(() => { chat().say('Then a tweet'); });
    const id = fake.said()[0]!['id'];
    act(() => { fake.stands(0, id, 'next', { text: 'Then a tweet' }); });
    saved = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: [{ id, text: 'Then a tweet', status: 'next' }] }];
    await act(async () => { fake.fire('run:resumed', { active: 0, active_conversations: [], active_runs: [], finished: [{ runId: fake.runs[0]!.payload['runId'], conversationId: 'c1', steered: [{ id, text: 'Then a tweet', status: 'next' }] }] }); });
    await waitFor(() => expect(chat().nextToGo).toMatchObject({ id }));
  });
});
