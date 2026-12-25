// Saying something to a run that is going on: it goes to that run, stands as the server says it
// does, and what the run could not take in goes next once the chat is free.
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { useChatSession, type ChatMessage } from './useChatSession.js';
import { dropSteered, getMessages } from '../lib/api.js';

let saved: unknown[] = [];
vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async () => ({ messages: saved })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
  dropSteered: vi.fn(async () => undefined),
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
    let text: string | undefined;
    act(() => { text = chat().takeWaiting(id as string); });
    expect(text).toBe('Then a tweet');
    expect(chat().upNext).toEqual([]);
    expect(dropSteered).toHaveBeenCalledWith('a1', id);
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
    act(() => { chat().send({ prompt: chat().takeWaiting(a!)! }); });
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

    const later = renderHook(() => useChatSession(fakeSocket().socket, [], 'general', undefined, 'c1'));
    const chat: ChatMessage[] = [{ id: 'u1', role: 'user', content: 'x' }, { id: 'a1', role: 'assistant', content: 'done', steered: [{ id: 's1', text: 'Use Rust', status: 'done' }, { id: 's2', text: 'Then a tweet', status: 'next' }] }];
    act(() => { later.result.current.loadMessages(chat); });
    // Not sent by itself: it may have been waiting for days.
    expect(later.result.current.upNext).toEqual([expect.objectContaining({ id: 's2', waiting: 'asks' })]);
    expect(later.result.current.nextToGo).toBeNull();
    act(() => { later.result.current.takeBack('s2'); });
    expect(later.result.current.upNext).toEqual([]);
    expect(dropSteered).toHaveBeenLastCalledWith('a1', 's2');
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
    await act(async () => { fake.fire('run:resumed', { active: 0, active_conversations: [], active_runs: [], finished: [{ conversationId: 'c1' }] }); });
    await waitFor(() => expect(chat().nextToGo).toMatchObject({ id }));
  });
});
