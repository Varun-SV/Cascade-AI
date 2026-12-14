// Edges of several runs in one window: a send cancelled while it waits for the on-device
// classifier, and a resumed run (no ack coming) ending while another chat's run goes on.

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
// The on-device classifier on, and slow: a send waits for it until the test lets it go.
let releaseClassifier: (v: null) => void = () => {};
let classifierOn = false;
vi.mock('../lib/prefs.js', async (orig) => ({ ...(await orig<typeof import('../lib/prefs.js')>()), localModelEnabled: () => classifierOn }));
vi.mock('../lib/localModel/capability.js', () => ({ detectLocalModelCapability: () => ({ supported: true }) }));
vi.mock('../lib/localModel/classifier.js', () => ({ classifyLocalComplexity: () => new Promise((r) => { releaseClassifier = r; }) }));

function fakeSocket() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const sent: Array<{ event: string; payload: Record<string, unknown> }> = [];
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
    emit(event: string, payload?: unknown) { sent.push({ event, payload: (payload ?? {}) as Record<string, unknown> }); return this; },
  };
  return {
    sent,
    fire(event: string, payload?: unknown) { for (const h of [...(handlers.get(event) ?? [])]) h(payload); },
    socket: socket as unknown as Socket,
  };
}

describe('several runs in one window: edges', () => {
  it('stays busy for a running chat when a send in another chat is cancelled before it goes out', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    // Chat B's send waits for the classifier; Stop there cancels it.
    classifierOn = true;
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    expect(view.result.current.busyHere).toBe(true);
    act(() => { view.result.current.stop(); });
    classifierOn = false;
    releaseClassifier(null);
    // The story is still going: the window is busy, and chat A still shows it with its Stop.
    expect(view.result.current.busy).toBe(true);
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.busyHere).toBe(true);
    expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1);
  });

  it('retires a resumed run when it ends, while another chat\'s run goes on', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-b'));
    // After a reconnect: chat A's run is live and has no ack coming.
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['conv-a'], active_runs: [{ runId: 'run-a', conversationId: 'conv-a' }], finished: [] });
    });
    expect(view.result.current.busy).toBe(true);
    // A run in chat B, started here.
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    expect(view.result.current.runCount).toBe(2);
    // A ends by its terminal event.
    act(() => { fake.fire('session:complete', { conversationId: 'conv-a', runId: 'run-a' }); });
    expect(view.result.current.runCount).toBe(1);
    expect(view.result.current.runningConversationIds).toEqual(['conv-b']);
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.busyHere).toBe(false);
  });
});
