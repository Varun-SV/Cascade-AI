import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { useChatSession } from './useChatSession.js';
import { setCommandSummaries, setThinkingLevel } from '../lib/prefs.js';

vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async () => ({ messages: [] })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));

function fakeSocket() {
  const sent: Array<{ event: string; payload: Record<string, unknown> }> = [];
  return {
    sent,
    socket: {
      connected: true,
      on() { return this; },
      off() { return this; },
      emit(event: string, payload?: unknown) { sent.push({ event, payload: (payload ?? {}) as Record<string, unknown> }); return this; },
    } as unknown as Socket,
  };
}
const lastRun = (fake: ReturnType<typeof fakeSocket>) => fake.sent.filter((e) => e.event === 'chat:run').at(-1)?.payload;

afterEach(() => localStorage.clear());

it('sends the confirmed mode only for a direct run in the workspace shown, with no command review', async () => {
  const fake = fakeSocket();
  const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, () => 'sandbox:python', undefined, undefined, 'first'));
  setCommandSummaries('first', true);
  const completeIn = { chat: '', place: 'sandbox:python' };
  act(() => { view.result.current.send({ prompt: 'stale', completeIn: { ...completeIn, place: 'cloud' } }); });
  act(() => { view.result.current.send({ prompt: 'queued', completeIn, waited: 'later' }); });
  expect(lastRun(fake)).toBeUndefined();
  act(() => { view.result.current.send({ prompt: 'direct', completeIn }); });
  await waitFor(() => expect(lastRun(fake)).toMatchObject({ prompt: 'direct', completeAutonomous: true, sandbox: 'python' }));
  expect(lastRun(fake)?.['commandSummaries']).toBeUndefined();
  expect(view.result.current.completeActive).toBe(true);
});

it.each(['first', 'second', undefined])('only uses the signed-in account’s command summary consent (%s)', async (userId) => {
  const fake = fakeSocket();
  const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, undefined, true, undefined, undefined, undefined, userId));
  setCommandSummaries('first', true);
  act(() => { view.result.current.send({ prompt: 'update my project' }); });
  await waitFor(() => expect(lastRun(fake)).toBeDefined());
  expect(lastRun(fake)?.['commandSummaries']).toBe(userId === 'first' ? true : undefined);
});

describe("the run's thinking level", () => {
  it('goes with the message to the server', async () => {
    setThinkingLevel('low');
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { view.result.current.send({ prompt: 'plan the migration' }); });
    await waitFor(() => expect(lastRun(fake)).toBeDefined());
    expect(lastRun(fake)?.['thinking']).toBe('low');
  });

  it('is the one this tab chose, even after another tab saves a different one', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { view.result.current.setThinking('off'); });
    expect(localStorage.getItem('cascade-cloud-thinking-level')).toBe('off'); // kept for the next visit
    localStorage.setItem('cascade-cloud-thinking-level', 'high'); // another tab
    act(() => { view.result.current.send({ prompt: 'quick question' }); });
    await waitFor(() => expect(lastRun(fake)).toBeDefined());
    expect(lastRun(fake)?.['thinking']).toBe('off');
  });

  it('is left out for auto, the server default', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { view.result.current.send({ prompt: 'hello' }); });
    await waitFor(() => expect(lastRun(fake)).toBeDefined());
    expect(lastRun(fake)?.['thinking']).toBeUndefined();
  });
});
