// One window can run several chats at once (up to the plan's limit, which the server
// enforces). Each run keeps its own records, status line and answer, and ending one
// leaves the others going.

import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { useChatSession } from './useChatSession.js';

vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async () => ({ messages: [] })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));
vi.mock('../lib/prefs.js', async (orig) => ({ ...(await orig<typeof import('../lib/prefs.js')>()), localModelEnabled: () => false }));

function fakeSocket() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const runs: Array<{ payload: Record<string, unknown>; ack: (a: unknown) => void }> = [];
  const socket = {
    connected: true,
    on(event: string, listener: (...args: unknown[]) => void) {
      let set = handlers.get(event);
      if (!set) { set = new Set(); handlers.set(event, set); }
      set.add(listener);
      return this;
    },
    off(event: string, listener: (...args: unknown[]) => void) { handlers.get(event)?.delete(listener); return this; },
    connect() { return this; },
    emit(event: string, payload?: unknown, ack?: (a: unknown) => void) {
      if (event === 'chat:run' && ack) runs.push({ payload: payload as Record<string, unknown>, ack });
      return this;
    },
  };
  return {
    runs,
    fire(event: string, payload?: unknown) { for (const h of [...(handlers.get(event) ?? [])]) h(payload); },
    runId(i: number) { return runs[i]!.payload['runId'] as string; },
    ack(i: number, conversationId: string, output = 'done') { runs[i]!.ack({ conversationId, output }); },
    socket: socket as unknown as Socket,
  };
}

async function twoChatsRunning() {
  const fake = fakeSocket();
  const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
  act(() => { void view.result.current.send({ prompt: 'a story' }); });
  await waitFor(() => expect(fake.runs).toHaveLength(1));
  await act(async () => { view.result.current.setConversationId('conv-b'); });
  act(() => { view.result.current.loadMessages([]); });
  act(() => { void view.result.current.send({ prompt: 'a poem' }); });
  await waitFor(() => expect(fake.runs).toHaveLength(2));
  return { fake, view };
}

describe('several chats running in one window', () => {
  it('starts a run in another chat while the first is still going', async () => {
    const { fake, view } = await twoChatsRunning();
    expect(fake.runs.map((r) => r.payload['conversationId'])).toEqual(['conv-a', 'conv-b']);
    expect(view.result.current.busyHere).toBe(true);
    expect(view.result.current.runningConversationIds).toEqual(['conv-a', 'conv-b']);
  });

  it('refuses a second run in the same chat', async () => {
    const { fake, view } = await twoChatsRunning();
    act(() => { void view.result.current.send({ prompt: 'and another' }); });
    expect(fake.runs).toHaveLength(2);
  });

  it('shows each chat its own status line', async () => {
    const { fake, view } = await twoChatsRunning();
    act(() => {
      fake.fire('tier:status', { tierId: 'T3', role: 'T3', status: 'ACTIVE', label: 'Writing the story', conversationId: 'conv-a', runId: fake.runId(0) });
      fake.fire('tier:status', { tierId: 'T3', role: 'T3', status: 'ACTIVE', label: 'Writing the poem', conversationId: 'conv-b', runId: fake.runId(1) });
    });
    expect(view.result.current.status).toMatch(/poem/);
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.status).toMatch(/story/);
  });

  it('keeps each answer with its own run, and shows a chat its whole answer when it is opened again', async () => {
    const { fake, view } = await twoChatsRunning();
    act(() => {
      fake.fire('stream:token', { text: 'Once upon ', conversationId: 'conv-a', runId: fake.runId(0) });
      fake.fire('stream:token', { text: 'Roses are ', conversationId: 'conv-b', runId: fake.runId(1) });
    });
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['a poem', 'Roses are ']);
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    act(() => { view.result.current.loadMessages([{ id: 'u1', role: 'user', content: 'a story' }]); });
    act(() => { fake.fire('stream:token', { text: 'a time', conversationId: 'conv-a', runId: fake.runId(0) }); });
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['a story', 'Once upon a time']);
  });

  it('ends one run without ending the other', async () => {
    const { fake, view } = await twoChatsRunning();
    act(() => { fake.ack(0, 'conv-a'); });
    // The story's run is over; the poem's goes on, in the chat on screen.
    expect(view.result.current.busy).toBe(true);
    expect(view.result.current.busyHere).toBe(true);
    expect(view.result.current.conversationId).toBe('conv-b');
    expect(view.result.current.runningConversationIds).toEqual(['conv-b']);
    act(() => { fake.ack(1, 'conv-b', 'a poem'); });
    await waitFor(() => expect(view.result.current.busy).toBe(false));
    expect(view.result.current.runningConversationIds).toEqual([]);
  });

  it('stops only the run in the chat on screen', async () => {
    const fake = fakeSocket();
    const stops: unknown[] = [];
    const emit = fake.socket.emit.bind(fake.socket);
    (fake.socket as unknown as { emit: (...a: unknown[]) => unknown }).emit = (event: unknown, payload?: unknown, ack?: unknown) => {
      if (event === 'chat:stop') stops.push(payload);
      return (emit as (...a: unknown[]) => unknown)(event, payload, ack);
    };
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(1));
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    act(() => { view.result.current.stop(); });
    expect(JSON.stringify(stops)).toContain(fake.runId(1));
    expect(JSON.stringify(stops)).not.toContain(fake.runId(0));
  });

  it('lets a New chat opened before the first chat is named start its own run once it is', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => undefined, vi.fn()));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(1));
    // New chat at once, before the server has named the story's chat.
    await act(async () => { view.result.current.setConversationId(undefined); });
    expect(view.result.current.busyHere).toBe(false);
    expect(view.result.current.startWaits).toBe(true);
    // Named now: the run learns its chat; the blank chat stays blank and may start its own.
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-story', runId: fake.runId(0) }); });
    expect(view.result.current.activeConversation).toBeUndefined();
    expect(view.result.current.runningConversationIds).toEqual(['conv-story']);
    expect(view.result.current.startWaits).toBe(false);
    expect(view.result.current.runCount).toBe(1);
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    expect(view.result.current.runCount).toBe(2);
  });

  it('stops only a new blank chat\'s first turn, never the other chat\'s run, before the new one is named', async () => {
    const fake = fakeSocket();
    const stops: Array<Record<string, unknown>> = [];
    const emit = fake.socket.emit.bind(fake.socket);
    (fake.socket as unknown as { emit: (...a: unknown[]) => unknown }).emit = (event: unknown, payload?: unknown, ack?: unknown) => {
      if (event === 'chat:stop') stops.push(payload as Record<string, unknown>);
      return (emit as (...a: unknown[]) => unknown)(event, payload, ack);
    };
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(1));
    await act(async () => { view.result.current.setConversationId(undefined); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    // Not named yet: Stop here names the poem's run, and only it.
    act(() => { view.result.current.stop(); });
    expect(stops).toHaveLength(1);
    expect(stops[0]!['runIds']).toEqual([fake.runId(1)]);
  });

  it('lets an earlier first turn end without clearing a newer blank chat\'s wait for its name', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => undefined, vi.fn()));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(1));
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-story', runId: fake.runId(0) }); });
    await act(async () => { view.result.current.setConversationId(undefined); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.runs).toHaveLength(2));
    // The story ends before the poem's chat is named.
    act(() => { fake.ack(0, 'conv-story'); });
    // The poem is still this blank chat's first turn: named now, the chat adopts it.
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-poem', runId: fake.runId(1) }); });
    expect(view.result.current.activeConversation).toBe('conv-poem');
    expect(view.result.current.busyHere).toBe(true);
    act(() => { fake.fire('stream:token', { text: 'Roses', conversationId: 'conv-poem', runId: fake.runId(1) }); });
    expect(view.result.current.messages.at(-1)?.content).toBe('Roses');
  });
});
