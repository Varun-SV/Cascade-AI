// A new chat learns its id when the server has saved it (`run:conversation`), at the
// start of its first run, not from the closing acknowledgement: so it is listed and
// named while the answer is being written.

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
    emit(event: string, payload?: unknown) { sent.push({ event, payload: (payload ?? {}) as Record<string, unknown> }); return this; },
  };
  return {
    sent,
    fire(event: string, payload?: unknown) { for (const h of [...(handlers.get(event) ?? [])]) h(payload); },
    socket: socket as unknown as Socket,
  };
}

async function startFirstTurn() {
  const fake = fakeSocket();
  const named = vi.fn();
  const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => undefined, named));
  act(() => { view.result.current.send({ prompt: 'Make me a PDF of stories' }); });
  await waitFor(() => expect(fake.sent.some((e) => e.event === 'chat:run')).toBe(true));
  const runId = fake.sent.find((e) => e.event === 'chat:run')!.payload['runId'] as string;
  return { fake, named, view, runId };
}

describe('a new chat, while its first run works', () => {
  it('learns its id as soon as the server has saved it', async () => {
    const { fake, named, view, runId } = await startFirstTurn();
    expect(view.result.current.activeConversation).toBeUndefined();
    act(() => { fake.fire('run:conversation', { conversationId: 'conv-new', runId, title: 'Pdf of stories' }); });
    // Before any answer: the run is still going.
    expect(view.result.current.busy).toBe(true);
    expect(named).toHaveBeenCalledWith('conv-new', undefined, runId);
    expect(view.result.current.activeConversation).toBe('conv-new');
  });

  it("ignores another run's chat", async () => {
    const { fake, named, view } = await startFirstTurn();
    act(() => { fake.fire('run:conversation', { conversationId: 'someone-elses', runId: 'not-this-tab' }); });
    expect(view.result.current.activeConversation).toBeUndefined();
    expect(named).not.toHaveBeenCalled();
  });
});
