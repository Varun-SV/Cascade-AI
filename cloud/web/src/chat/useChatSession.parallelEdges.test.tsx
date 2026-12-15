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

  it('stops the run in the chat on screen, not another chat\'s waiting send', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    const storyRun = fake.sent.find((e) => e.event === 'chat:run')!.payload['runId'];
    classifierOn = true;
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    act(() => { view.result.current.stop(); });
    expect(fake.sent.filter((e) => e.event === 'chat:stop').map((e) => e.payload['runIds'])).toEqual([[storyRun]]);
    // The poem's send was not cancelled: it goes out once classified.
    classifierOn = false;
    await act(async () => { releaseClassifier(null); await Promise.resolve(); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(2));
    expect(fake.sent.filter((e) => e.event === 'chat:run')[1]!.payload['conversationId']).toBe('conv-b');
  });

  it('keeps another chat\'s waiting send when a resumed run ends', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-b'));
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['conv-a'], active_runs: [{ runId: 'run-a', conversationId: 'conv-a' }], finished: [] });
    });
    classifierOn = true;
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    act(() => { fake.fire('session:complete', { conversationId: 'conv-a', runId: 'run-a' }); });
    expect(view.result.current.busy).toBe(true);
    expect(view.result.current.messages.map((m) => m.content)).toContain('a poem');
    classifierOn = false;
    await act(async () => { releaseClassifier(null); await Promise.resolve(); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
  });

  it('does not hand a blank chat running its own first turn to a resumed run that ends', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => undefined, vi.fn()));
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['conv-a'], active_runs: [{ runId: 'run-a', conversationId: 'conv-a' }], finished: [] });
    });
    // A reloaded blank pane adopts its one resumed run; the user then opens a New chat.
    await act(async () => { view.result.current.setConversationId(undefined); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    act(() => { fake.fire('session:complete', { conversationId: 'conv-a', runId: 'run-a' }); });
    // Still the poem's blank chat, still working on it.
    expect(view.result.current.activeConversation).toBeUndefined();
    expect(view.result.current.busyHere).toBe(true);
  });

  it('stays busy for a running chat when another chat\'s message is refused as too large', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    // Small enough as typed, too large once every backslash is escaped for the wire.
    act(() => { void view.result.current.send({ prompt: '\\'.repeat(1_000_000) }); });
    expect(view.result.current.error).toBeTruthy();
    expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1);
    expect(view.result.current.busy).toBe(true);
    await act(async () => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.busyHere).toBe(true);
  });

  it('keeps a first turn counted when another run\'s late ack follows its terminal event', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-b', true, () => undefined, vi.fn()));
    // A was resumed after a reconnect: no ack is coming for it, and endings come by event.
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['conv-a'], active_runs: [{ runId: 'run-a', conversationId: 'conv-a' }], finished: [] });
    });
    await act(async () => { view.result.current.setConversationId('conv-b'); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    // A New chat starts C, a first turn not named yet.
    await act(async () => { view.result.current.setConversationId(undefined); });
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(2));
    const runs = fake.sent.filter((e) => e.event === 'chat:run');
    // B ends by its terminal event, then its ack arrives late.
    act(() => { fake.fire('session:complete', { conversationId: 'conv-b', runId: runs[0]!.payload['runId'] }); });
    act(() => { runs[0]!.ack?.({ conversationId: 'conv-b', output: 'done' }); });
    // A ends too. C is still going, in the chat on screen.
    act(() => { fake.fire('session:complete', { conversationId: 'conv-a', runId: 'run-a' }); });
    expect(view.result.current.busy).toBe(true);
    expect(view.result.current.busyHere).toBe(true);
    expect(view.result.current.runCount).toBe(1);
  });

  it('does not hand a blank chat whose first message is still waiting to a resumed run that ends', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => undefined, vi.fn()));
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['conv-a'], active_runs: [{ runId: 'run-a', conversationId: 'conv-a' }], finished: [] });
    });
    await act(async () => { view.result.current.setConversationId(undefined); });
    classifierOn = true;
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    act(() => { fake.fire('session:complete', { conversationId: 'conv-a', runId: 'run-a' }); });
    expect(view.result.current.activeConversation).toBeUndefined();
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['a poem']);
    classifierOn = false;
    await act(async () => { releaseClassifier(null); await Promise.resolve(); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    expect(fake.sent.find((e) => e.event === 'chat:run')!.payload['conversationId']).toBeUndefined();
    expect(view.result.current.busyHere).toBe(true);
  });

  it('keeps a newer blank chat when an earlier first turn\'s late ack follows its terminal event', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-x', true, () => undefined, vi.fn()));
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: ['conv-x'], active_runs: [{ runId: 'run-x', conversationId: 'conv-x' }], finished: [] });
    });
    // First turn A, named.
    await act(async () => { view.result.current.setConversationId(undefined); });
    act(() => { void view.result.current.send({ prompt: 'a story' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(1));
    const runA = fake.sent.filter((e) => e.event === 'chat:run')[0]!;
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-a', runId: runA.payload['runId'] }); });
    // First turn B in a New chat, not named yet.
    await act(async () => { view.result.current.setConversationId(undefined); });
    act(() => { void view.result.current.send({ prompt: 'a poem' }); });
    await waitFor(() => expect(fake.sent.filter((e) => e.event === 'chat:run')).toHaveLength(2));
    const runB = fake.sent.filter((e) => e.event === 'chat:run')[1]!;
    // A ends by its terminal event, then its late ack.
    act(() => { fake.fire('session:complete', { conversationId: 'conv-a', runId: runA.payload['runId'] }); });
    act(() => { runA.ack?.({ conversationId: 'conv-a', output: 'the story' }); });
    expect(view.result.current.activeConversation).toBeUndefined();
    expect(view.result.current.messages.map((m) => m.content)).not.toContain('the story');
    // B is still this blank chat's, and adopts its id when named.
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-b', runId: runB.payload['runId'] }); });
    expect(view.result.current.activeConversation).toBe('conv-b');
    expect(view.result.current.busyHere).toBe(true);
  });
});
