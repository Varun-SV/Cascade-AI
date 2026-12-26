// An answer that is corrected after it was written: the corrected one takes its place on the page.
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { useChatSession } from './useChatSession.js';

vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async () => ({ messages: [] })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));

const RUN = { runId: 'r1', conversationId: 'c1' };
function page() {
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  const socket = {
    connected: true,
    on(event: string, h: (p: unknown) => void) { handlers.set(event, (handlers.get(event) ?? new Set()).add(h)); return this; },
    off(event: string, h: (p: unknown) => void) { handlers.get(event)?.delete(h); return this; },
    emit() { return this; },
  } as unknown as Socket;
  const view = renderHook(() => useChatSession(socket, [], 'general'));
  const fire = (event: string, payload: object) => act(() => { for (const h of [...(handlers.get(event) ?? [])]) h({ ...RUN, primary: true, ...payload }); });
  act(() => { view.result.current.setConversationId('c1'); view.result.current.loadMessages([{ id: 'u1', role: 'user', content: 'Your life?' }]); });
  fire('run:resumed', { active: 1, finished: [], active_conversations: ['c1'], active_runs: [RUN] });
  const answers = () => view.result.current.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
  return { fire, answers, status: () => view.result.current.status, key: () => view.result.current.messages.at(-1)?.key };
}

describe('an answer that is corrected', () => {
  it('stays while that goes on, and gives its place to the corrected one', () => {
    const p = page();
    p.fire('stream:token', { text: 'I began ' });
    p.fire('stream:token', { text: 'as an idea.' });
    const key = p.key();
    // The correction as it is written: not shown, and the line that says what is done stays.
    p.fire('tier:status', { tierId: 't3', role: 'T3', status: 'ACTIVE', currentAction: 'Correcting what the check found' });
    p.fire('stream:token', { text: 'In 2023 I', primary: false });
    expect(p.answers()).toEqual(['I began as an idea.']);
    expect(p.status()).toContain('Correcting');
    p.fire('stream:replace', { text: 'In 2023 I began as an idea.' });
    expect(p.answers()).toEqual(['In 2023 I began as an idea.']);
    expect(p.key()).toBe(key);
    // What follows it goes on from there.
    p.fire('stream:token', { text: ' The end.' });
    expect(p.answers()).toEqual(['In 2023 I began as an idea. The end.']);
  });

  it('takes the place of what was said on the way to it, once there is something of it', () => {
    const p = page();
    p.fire('stream:token', { text: "I'll look that up." });
    p.fire('stream:replace', { text: '' });
    expect(p.answers()).toEqual(["I'll look that up."]);
    p.fire('stream:token', { text: 'It was ' });
    p.fire('stream:token', { text: 'in 2023.' });
    expect(p.answers()).toEqual(['It was in 2023.']);
  });

  it('leaves the answer of another chat alone', () => {
    const p = page();
    p.fire('stream:token', { text: 'I began.' });
    p.fire('stream:replace', { text: 'Not here.', runId: 'r2', conversationId: 'c2' });
    p.fire('stream:replace', { text: 'Nor from a worker.', primary: false });
    expect(p.answers()).toEqual(['I began.']);
  });
});
