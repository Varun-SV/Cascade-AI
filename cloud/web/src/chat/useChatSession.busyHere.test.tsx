// A run belongs to the chat it works in. The pane can carry a run while the user looks
// at another chat (a New chat opened mid-run, or another chat from the sidebar), and that
// chat must not show the run's progress or Stop as its own.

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
  const sent: Array<{ event: string; payload: Record<string, unknown>; ack?: (a: unknown) => void }> = [];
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
    emit(event: string, payload?: unknown, ack?: (a: unknown) => void) { sent.push({ event, payload: (payload ?? {}) as Record<string, unknown>, ...(ack ? { ack } : {}) }); return this; },
  };
  return {
    sent,
    fire(event: string, payload?: unknown) { for (const h of [...(handlers.get(event) ?? [])]) h(payload); },
    ack(conversationId: string) { sent.find((e) => e.event === 'chat:run')?.ack?.({ conversationId, output: 'done' }); },
    socket: socket as unknown as Socket,
  };
}

describe('whether the chat on screen is the one working', () => {
  it('follows the chat the run is in: not the one the user moved to, and again on return', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'write me a story' }); });
    await waitFor(() => expect(fake.sent.some((e) => e.event === 'chat:run')).toBe(true));
    expect(view.result.current.busyHere).toBe(true);

    // A New chat: the pane still carries the run, the blank chat is not working.
    await act(async () => { view.result.current.setConversationId(undefined); });
    expect(view.result.current.busy).toBe(true);
    expect(view.result.current.busyHere).toBe(false);
    // Another existing chat: the same.
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.busyHere).toBe(false);
    // Back to the chat the run is in: working again.
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.busyHere).toBe(true);

    act(() => { fake.ack('conv-a'); });
    await waitFor(() => expect(view.result.current.busy).toBe(false));
    expect(view.result.current.busyHere).toBe(false);
  });

  it('counts a first turn as the blank chat\'s until it is named, then as its own chat\'s', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => undefined, vi.fn()));
    act(() => { void view.result.current.send({ prompt: 'Hi, write me a story' }); });
    await waitFor(() => expect(fake.sent.some((e) => e.event === 'chat:run')).toBe(true));
    // Started on a blank pane and not named yet: this chat is the one working.
    expect(view.result.current.busyHere).toBe(true);
    const runId = fake.sent.find((e) => e.event === 'chat:run')!.payload['runId'] as string;
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-story', runId, title: 'A story' }); });
    expect(view.result.current.activeConversation).toBe('conv-story');
    expect(view.result.current.busyHere).toBe(true);

    // New chat, the case reported: the blank chat shows nothing of the story's run.
    await act(async () => { view.result.current.setConversationId(undefined); });
    expect(view.result.current.busy).toBe(true);
    expect(view.result.current.busyHere).toBe(false);
    // And opening the story chat again shows its run.
    await act(async () => { view.result.current.setConversationId('conv-story'); });
    expect(view.result.current.busyHere).toBe(true);
  });

  it('leaves the chat the user moved to alone when the run in the other chat finishes', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'write me a story' }); });
    await waitFor(() => expect(fake.sent.some((e) => e.event === 'chat:run')).toBe(true));
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    act(() => { view.result.current.loadMessages([{ id: 'b1', role: 'user', content: 'a question in B' }]); });
    act(() => { fake.ack('conv-a'); });
    await waitFor(() => expect(view.result.current.busy).toBe(false));
    expect(view.result.current.conversationId).toBe('conv-b');
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['a question in B']);
  });
});
