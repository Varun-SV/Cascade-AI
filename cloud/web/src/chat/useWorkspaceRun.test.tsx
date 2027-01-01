import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';

const fetchWorkspaceDevices = vi.fn();
vi.mock('../lib/api.js', () => ({ fetchWorkspaceDevices: (...a: unknown[]) => fetchWorkspaceDevices(...a) }));
import { useWorkspaceRun } from './useWorkspaceRun.js';

function fakeSocket() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    fire(event: string, payload?: unknown) { for (const h of [...(handlers.get(event) ?? [])]) h(payload); },
    socket: {
      on(event: string, l: (...a: unknown[]) => void) { let s = handlers.get(event); if (!s) { s = new Set(); handlers.set(event, s); } s.add(l); return this; },
      off(event: string, l: (...a: unknown[]) => void) { handlers.get(event)?.delete(l); return this; },
    } as unknown as Socket,
  };
}

beforeEach(() => {
  fetchWorkspaceDevices.mockReset();
  fetchWorkspaceDevices.mockResolvedValue({ devices: [{ id: 'd1', name: 'Work PC', online: true }] });
});

describe('useWorkspaceRun', () => {
  it('shows a command review only on the matching wait, even on the same worker', async () => {
    const fake = fakeSocket();
    const { result } = renderHook(() => useWorkspaceRun(fake.socket, true, 'c1', true));
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    const call = { conversationId: 'c1', runId: 'r1', tool: 'shell', worker: 'T3-1' };
    act(() => {
      fake.fire('workspace:attached', { ...call, label: 'project', device: { id: 'd1', name: 'Work PC' } });
      fake.fire('workspace:waiting', { ...call, reviewId: 'old' });
      fake.fire('workspace:review', { ...call, reviewId: 'old', ended: true });
      fake.fire('workspace:waiting', { ...call, reviewId: 'new' });
      fake.fire('workspace:review', { ...call, reviewId: 'old', commandSummary: 'Stale reply.' });
      fake.fire('workspace:review', { ...call, reviewId: 'new', runId: 'other', commandSummary: 'Unrelated reply.' });
    });
    expect(result.current.view?.waiting).toEqual([{ tool: 'shell', worker: 'T3-1', reviewId: 'new' }]);
    act(() => {
      fake.fire('workspace:review', { ...call, reviewId: 'new', commandSummary: 'Removes files.' });
      fake.fire('workspace:result', { ...call, id: 'old-result', ok: true });
    });
    expect(result.current.view?.waiting?.[0]?.commandSummary).toBe('Removes files.');
    act(() => fake.fire('workspace:review', { ...call, reviewId: 'new', ended: true }));
    expect(result.current.view?.waitingTool).toBeUndefined();
  });

  it('does nothing, and asks for nothing, when the server has no workspace relay', () => {
    const fake = fakeSocket();
    const { result } = renderHook(() => useWorkspaceRun(fake.socket, false, 'c1', false));
    act(() => result.current.select('d1'));
    expect(fetchWorkspaceDevices).not.toHaveBeenCalled();
    expect(result.current.workspaceDeviceId).toBeUndefined();
    expect(result.current.enabled).toBe(false);
  });

  it('reads the devices, remembers the choice per conversation, and sends it only for that conversation', async () => {
    const fake = fakeSocket();
    const { result, rerender } = renderHook(({ c }) => useWorkspaceRun(fake.socket, true, c, false), { initialProps: { c: 'c1' as string | undefined } });
    await waitFor(() => expect(result.current.devices).toHaveLength(1));
    expect(result.current.workspaceDeviceId).toBeUndefined();
    act(() => result.current.select('d1'));
    expect(result.current.workspaceDeviceId).toBe('d1');
    rerender({ c: 'c2' });
    expect(result.current.workspaceDeviceId).toBeUndefined();
    rerender({ c: 'c1' });
    expect(result.current.workspaceDeviceId).toBe('d1');
    act(() => result.current.select(undefined));
    expect(result.current.workspaceDeviceId).toBeUndefined();
  });

  it('re-reads the list when asked (the picker opening)', async () => {
    const fake = fakeSocket();
    const { result } = renderHook(() => useWorkspaceRun(fake.socket, true, 'c1', false));
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    fetchWorkspaceDevices.mockResolvedValue({ devices: [{ id: 'd1', name: 'Work PC', online: false }] });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.devices[0]!.online).toBe(false));
    expect(fetchWorkspaceDevices).toHaveBeenCalledTimes(2);
  });

  it('a first message carries the blank chat\'s choice to the conversation the server names', async () => {
    const fake = fakeSocket();
    const { result, rerender } = renderHook(({ c, busy }) => useWorkspaceRun(fake.socket, true, c, busy), { initialProps: { c: undefined as string | undefined, busy: false } });
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    act(() => result.current.select('d1'));
    rerender({ c: undefined, busy: true });
    expect(result.current.awaitingConsent).toBe(true);
    // Opening another chat while that run starts carries nothing there.
    rerender({ c: 'existing', busy: true });
    expect(result.current.selected).toBeUndefined();
    // The run's own conversation, as the chat session reports it, gets its desktop.
    act(() => result.current.adoptFirstTurn('new-convo', 'd1'));
    rerender({ c: 'new-convo', busy: true });
    expect(result.current.selected).toBe('d1');
    rerender({ c: undefined, busy: false });
    expect(result.current.selected).toBeUndefined();
  });

  it('waits for consent until the workspace attaches, then shows the run and its changed files', async () => {
    const fake = fakeSocket();
    const { result, rerender } = renderHook(({ busy }) => useWorkspaceRun(fake.socket, true, 'c1', busy), { initialProps: { busy: false } });
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    act(() => result.current.select('d1'));
    rerender({ busy: true });
    expect(result.current.awaitingConsent).toBe(true);
    expect(result.current.awaitingDeviceName).toBe('Work PC');
    act(() => fake.fire('workspace:attached', { conversationId: 'c1', runId: 'r1', label: 'proj', device: { id: 'd1', name: 'Work PC' }, tools: ['file_write'] }));
    expect(result.current.awaitingConsent).toBe(false);
    act(() => {
      fake.fire('workspace:call', { conversationId: 'c1', runId: 'r1', id: 'k1', tool: 'file_write', change: { kind: 'write', path: 'a.txt', content: 'x' } });
      fake.fire('workspace:waiting', { conversationId: 'c1', runId: 'r1', tool: 'file_write', worker: 'T3-1', label: 'proj', device: { id: 'd1', name: 'Work PC' } });
      // Another conversation's event does not land here.
      fake.fire('workspace:waiting', { conversationId: 'other', runId: 'r9', tool: 'shell' });
    });
    expect(result.current.view?.changes.map((f) => f.path)).toEqual(['a.txt']);
    expect(result.current.view?.waitingTool).toBe('file_write');
    act(() => fake.fire('workspace:result', { conversationId: 'c1', runId: 'r1', id: 'k1', tool: 'file_write', ok: true, worker: 'T3-1' }));
    expect(result.current.view?.waitingTool).toBeUndefined();
    // The run ending clears a wait the server never answered.
    act(() => fake.fire('workspace:waiting', { conversationId: 'c1', runId: 'r1', tool: 'file_delete' }));
    rerender({ busy: false });
    expect(result.current.view?.waitingTool).toBeUndefined();
  });

  it("the consent notice belongs to the run's own chat and computer, not to whichever chat is open", async () => {
    const fake = fakeSocket();
    const { result, rerender } = renderHook(({ c, busy }) => useWorkspaceRun(fake.socket, true, c, busy), { initialProps: { c: 'A' as string, busy: false } });
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    // B is set to a desktop; A's run goes to Cloud.
    rerender({ c: 'B', busy: false });
    act(() => result.current.select('d1'));
    rerender({ c: 'A', busy: false });
    rerender({ c: 'A', busy: true });
    expect(result.current.awaitingConsent).toBe(false);
    // Looking at B while A's run goes: B's computer was never asked.
    rerender({ c: 'B', busy: true });
    expect(result.current.awaitingConsent).toBe(false);
    rerender({ c: 'B', busy: false });
    // Now B's run asks d1, and the notice stays with B.
    rerender({ c: 'B', busy: true });
    expect(result.current.awaitingConsent).toBe(true);
    expect(result.current.awaitingDeviceName).toBe('Work PC');
    rerender({ c: 'A', busy: true });
    expect(result.current.awaitingConsent).toBe(false);
    rerender({ c: 'B', busy: true });
    act(() => fake.fire('workspace:attached', { conversationId: 'B', runId: 'r2', label: 'proj', device: { id: 'd1', name: 'Work PC' }, tools: ['file_read'] }));
    expect(result.current.awaitingConsent).toBe(false);
  });

  it("a new chat's first run shows its workspace while it runs, though the page has no id for the chat yet", async () => {
    const fake = fakeSocket();
    const { result, rerender } = renderHook(({ c, busy }) => useWorkspaceRun(fake.socket, true, c, busy), { initialProps: { c: undefined as string | undefined, busy: false } });
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    act(() => result.current.select('d1'));
    rerender({ c: undefined, busy: true });
    act(() => {
      fake.fire('workspace:attached', { conversationId: 'srv-1', runId: 'r1', label: 'proj', device: { id: 'd1', name: 'Work PC' }, tools: ['file_write'] });
      fake.fire('workspace:waiting', { conversationId: 'srv-1', runId: 'r1', tool: 'shell', worker: 'T3-1' });
    });
    expect(result.current.awaitingConsent).toBe(false);
    expect(result.current.view?.label).toBe('proj');
    expect(result.current.view?.waitingTool).toBe('shell');
    // Another blank chat opened meanwhile isn't this run's: once its run ends, it shows nothing.
    rerender({ c: undefined, busy: false });
    expect(result.current.view).toBeUndefined();
    rerender({ c: 'srv-1', busy: false });
    expect(result.current.view?.label).toBe('proj');
  });

  it("keeps a reload's replay that arrives before the config says workspaces are on", async () => {
    const fake = fakeSocket();
    const { result, rerender } = renderHook(({ on }) => useWorkspaceRun(fake.socket, on, 'c1', true), { initialProps: { on: false } });
    act(() => {
      fake.fire('workspace:attached', { conversationId: 'c1', runId: 'r1', label: 'proj', device: { id: 'd1', name: 'Work PC' }, tools: ['file_write'] });
      fake.fire('workspace:waiting', { conversationId: 'c1', runId: 'r1', tool: 'shell', worker: 'T3-1' });
    });
    expect(result.current.view).toBeUndefined();
    rerender({ on: true });
    expect(result.current.view?.label).toBe('proj');
    expect(result.current.view?.waitingTool).toBe('shell');
  });

  it('stops listening when unmounted', async () => {
    const fake = fakeSocket();
    const { result, unmount } = renderHook(() => useWorkspaceRun(fake.socket, true, 'c1', true));
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    unmount();
    expect(() => fake.fire('workspace:attached', { runId: 'r', label: 'l', device: { id: 'd', name: 'n' } })).not.toThrow();
  });

  it('asks for consent for a chat started while another chat is running', async () => {
    const fake = fakeSocket();
    type P = { c: string | undefined; busy: boolean; lastStart: { key: string; seq: number } | null; busyHere: boolean };
    const { result, rerender } = renderHook(
      ({ c, busy, lastStart, busyHere }: P) => useWorkspaceRun(fake.socket, true, c, busy, false, { lastStart, busyHere }),
      { initialProps: { c: 'a', busy: false, lastStart: null, busyHere: false } as P },
    );
    await waitFor(() => expect(result.current.devicesKnown).toBe(true));
    // Chat A runs in the cloud.
    rerender({ c: 'a', busy: true, lastStart: { key: 'a', seq: 1 }, busyHere: true });
    expect(result.current.awaitingConsent).toBe(false);
    // Chat B, on the work computer, starts while A is still running.
    rerender({ c: 'b', busy: true, lastStart: { key: 'a', seq: 1 }, busyHere: false });
    act(() => result.current.select('d1'));
    rerender({ c: 'b', busy: true, lastStart: { key: 'b', seq: 2 }, busyHere: true });
    expect(result.current.awaitingConsent).toBe(true);
    expect(result.current.awaitingDeviceName).toBe('Work PC');
    // A shows nothing of it.
    rerender({ c: 'a', busy: true, lastStart: { key: 'b', seq: 2 }, busyHere: true });
    expect(result.current.awaitingConsent).toBe(false);
    // B's computer answers.
    act(() => { fake.fire('workspace:attached', { conversationId: 'b', runId: 'rb', label: 'proj', device: { id: 'd1', name: 'Work PC' }, tools: ['file_read'] }); });
    rerender({ c: 'b', busy: true, lastStart: { key: 'b', seq: 2 }, busyHere: true });
    expect(result.current.awaitingConsent).toBe(false);
  });
});

describe('a sandbox that a run asks for', () => {
  const offer = { conversationId: 'c1', runId: 'r1', requestId: 'q1', runtime: 'python', why: 'to draw the chart' };
  const attached = { conversationId: 'c1', runId: 'r1', label: 'Python sandbox in this browser', device: { id: 'sandbox', name: 'this browser' } };
  const setup = (start: { c: string | undefined; busy: boolean } = { c: 'c1', busy: true }) => {
    const fake = fakeSocket();
    const emit = vi.fn();
    Object.assign(fake.socket, { emit });
    const hook = renderHook(({ c, busy }) => useWorkspaceRun(fake.socket, false, c, busy, true, undefined, ['python']), { initialProps: start });
    return { ...fake, ...hook, emit };
  };

  it('is what a chat without a choice has, and the Cloud can be chosen in its place', () => {
    const { result } = setup({ c: 'c1', busy: false });
    expect([result.current.selected, result.current.environment]).toEqual([undefined, 'auto:python']);
    act(() => result.current.select('cloud'));
    expect(result.current.environment).toBe('cloud');
    act(() => result.current.select(undefined));
    expect(result.current.environment).toBe('auto:python');
  });

  it('is turned on with the button, and the chat then stays in it', () => {
    const { result, fire, emit } = setup();
    act(() => fire('sandbox:offer', offer));
    expect(result.current.offer).toMatchObject({ runtime: 'python', why: 'to draw the chart', state: 'asking' });
    expect(result.current.asksForSandbox('c1')).toBe(true);
    act(() => result.current.answerOffer(true));
    expect(emit).toHaveBeenCalledWith('sandbox:answer', { requestId: 'q1', conversationId: 'c1', on: true });
    expect([result.current.offer?.state, result.current.asksForSandbox('c1')]).toEqual(['starting', false]);
    // Pressed twice, said once.
    act(() => result.current.answerOffer(true));
    expect(emit).toHaveBeenCalledTimes(1);
    act(() => { fire('sandbox:offer-closed', { conversationId: 'c1', requestId: 'q1', outcome: 'on' }); fire('workspace:attached', attached); });
    expect([result.current.offer, result.current.environment]).toEqual([undefined, 'sandbox:python']);
  });

  it('goes away with a no, and is asked for again another time', () => {
    const { result, fire, emit } = setup();
    act(() => fire('sandbox:offer', offer));
    act(() => result.current.answerOffer(false));
    expect(emit).toHaveBeenCalledWith('sandbox:answer', { requestId: 'q1', conversationId: 'c1', on: false });
    expect([result.current.offer, result.current.environment]).toEqual([undefined, 'auto:python']);
    act(() => fire('sandbox:offer', { ...offer, requestId: 'q2' }));
    expect(result.current.offer?.requestId).toBe('q2');
  });

  it('says that it did not start, or that nobody turned it on, until the next message', () => {
    const { result, fire, rerender } = setup();
    act(() => { fire('sandbox:offer', offer); fire('sandbox:not-started', { conversationId: 'c1', runtime: 'python', error: 'No room.' }); });
    expect(result.current.offer).toMatchObject({ state: 'failed', error: 'No room.' });
    expect(result.current.environment).toBe('auto:python');
    rerender({ c: 'c1', busy: false });
    expect(result.current.offer?.state).toBe('failed');
    rerender({ c: 'c1', busy: true });
    expect(result.current.offer).toBeUndefined();
    act(() => { fire('sandbox:offer', offer); fire('sandbox:offer-closed', { conversationId: 'c1', requestId: 'q1', outcome: 'timeout' }); });
    expect(result.current.offer?.state).toBe('late');
  });

  it('takes the card down after a reconnect, when the time ran out meanwhile, also once the button was pressed', () => {
    const { result, fire } = setup();
    act(() => fire('sandbox:offer', offer));
    act(() => result.current.answerOffer(true)); // it goes nowhere: the server listens no longer
    expect(result.current.offer?.state).toBe('starting');
    act(() => fire('sandbox:offer-closed', { ...offer, outcome: 'timeout' }));
    expect(result.current.offer?.state).toBe('late');
    act(() => result.current.answerOffer(true));
    expect(result.current.offer?.state).toBe('late');
  });

  it('is in the sandbox that was turned on after a reload, when all of it is told at once', () => {
    const { result, fire } = setup();
    act(() => { fire('sandbox:offer-closed', { ...offer, outcome: 'on' }); fire('workspace:attached', attached); });
    expect([result.current.offer, result.current.environment]).toEqual([undefined, 'sandbox:python']);
  });

  it('asks nobody any more once the run is over, and nobody in another chat', () => {
    const { result, fire, rerender } = setup();
    act(() => fire('sandbox:offer', offer));
    rerender({ c: 'c2', busy: true });
    expect(result.current.offer).toBeUndefined();
    rerender({ c: 'c1', busy: false });
    expect(result.current.offer).toBeUndefined();
  });

  it('shows in a blank chat during its first turn, before it has a name', () => {
    const { result, fire, rerender } = setup({ c: undefined, busy: false });
    rerender({ c: undefined, busy: true });
    act(() => fire('sandbox:offer', { ...offer, conversationId: 'new' }));
    expect(result.current.offer?.state).toBe('asking');
    act(() => { result.current.answerOffer(true); fire('workspace:attached', { ...attached, conversationId: 'new' }); });
    act(() => result.current.adoptFirstTurn('new', 'auto:python'));
    rerender({ c: 'new', busy: true });
    expect(result.current.environment).toBe('sandbox:python');
  });
});
