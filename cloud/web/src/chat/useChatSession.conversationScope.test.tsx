import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { useChatSession } from './useChatSession.js';
import { getMessages } from '../lib/api.js';

vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async () => ({ messages: [] })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));

/** A socket that records subscriptions and lets a test deliver server events. */
function fakeSocket() {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const sent: Array<{ event: string; payload: unknown }> = [];
  /** Emitted while down. Socket.IO would flush these on reconnect. */
  const buffered: Array<{ event: string; payload: unknown }> = [];
  const runAcks: Array<(a: unknown) => void> = [];
  /** Registrations and the connect, in the order they happened. */
  const order: string[] = [];
  const socket = {
    on(event: string, listener: (...args: unknown[]) => void) {
      order.push(`on:${event}`);
      let set = handlers.get(event);
      if (!set) { set = new Set(); handlers.set(event, set); }
      set.add(listener);
      return this;
    },
    off(event: string, listener: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(listener);
      return this;
    },
    connected: false,
    connect() { socket.connected = true; order.push('connect'); return this; },
    emit(event: string, payload: unknown, ack?: (a: unknown) => void) {
      // Socket.IO 4.x BUFFERS anything emitted while disconnected and delivers
      // it on reconnect. Modelled here because a fake that records every emit
      // cannot tell "sent" from "queued to be sent later" — and that difference
      // is the whole of the takeover's see-what-you-drive guarantee across a
      // transport gap. See socket.io/docs/v4/client-offline-behavior.
      if (!socket.connected) { buffered.push({ event, payload }); return this; }
      sent.push({ event, payload });
      if (event === 'chat:run' && ack) runAcks.push(ack);
      return this;
    },
  };
  return {
    order,
    sent,
    /** What Socket.IO is holding to deliver later. Should stay empty. */
    buffered,
    /** The transport drops, the way a flaky network does. */
    drop() { socket.connected = false; },
    /** And comes back, flushing whatever Socket.IO had queued. */
    restore() {
      socket.connected = true;
      sent.push(...buffered.splice(0, buffered.length));
    },
    /** Settle the in-flight run the way the server's `chat:run` ack does. */
    ackRun(conversationId: string) { runAcks.shift()?.({ conversationId, output: 'done' }); },
    /** The other ordinary ending: the run failed on this same socket. */
    failRun(error = 'the run failed') { runAcks.shift()?.({ error }); },
    fire(event: string, payload?: unknown) {
      for (const h of [...(handlers.get(event) ?? [])]) h(payload);
    },
    socket: socket as unknown as Socket,
  };
}

beforeEach(() => { vi.clearAllMocks(); });

// The first turn of a brand-new chat is the most common case there is: the
// server creates the conversation as the run starts and stamps its events with
// that new id, while this side does not learn the id until the run's closing
// ack. A filter that compares eagerly therefore compares `new-server-id` with
// `undefined` and drops everything — for the whole first run.
describe('useChatSession — conversation-scoped gates on a brand-new chat', () => {
  it('queues a tool approval whose id this chat has not learned yet', () => {
    // Dropping it is worse than having no gate: nothing renders, nobody
    // answers, and the server's approval callback parks until it times out and
    // denies — ten minutes of silence on the very first browser action.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    expect(view.result.current.conversationId).toBeUndefined();

    // A genuine first turn: this pane started the run, so it is the pane
    // entitled to adopt the id the server made for it. The fake never acks, so
    // the run stays in flight — which is the state under test.
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-created-by-the-server',
        requestId: 'req-1',
        toolName: 'browser_control',
        args: { action: 'click', selector: '#buy' },
      });
    });

    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-1']);
  });

  it('shows the live view for a run whose id this chat has not learned yet', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-created-by-the-server',
        taskId: 'task-1',
        liveViewUrl: 'https://viewer.example/s/abc',
        active: true,
      });
    });

    // The Stop button hangs off `browserActive`/`browserTaskId`, so losing this
    // loses the kill switch too.
    expect(view.result.current.browserActive).toBe(true);
    expect(view.result.current.browserTaskId).toBe('task-1');
    expect(view.result.current.browserLiveView).toBe('https://viewer.example/s/abc');
  });

  // The filter still has to do its job once the id IS known, which is the case
  // it was added for: one socket carries several conversations.
  it('still drops another conversation once this chat knows its own id', () => {
    const fake = fakeSocket();
    const view = renderHook(() =>
      useChatSession(fake.socket, [], 'general', undefined, 'conv-mine'));

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-someone-elses',
        requestId: 'req-2',
        toolName: 'browser_control',
      });
      fake.fire('browser:live-view', {
        conversationId: 'conv-someone-elses',
        taskId: 'task-2',
        liveViewUrl: 'https://viewer.example/s/xyz',
        active: true,
      });
    });

    expect(view.result.current.toolApprovals).toEqual([]);
    expect(view.result.current.browserActive).toBe(false);
    expect(view.result.current.browserLiveView).toBeUndefined();
  });
});

// One socket carries every conversation the user has open, and one hook
// instance serves the whole app — switching chats changes an id, it does not
// remount. So any state fed by socket events has to say WHICH conversation it
// belongs to, or the run you walked away from writes into the pane you walked
// into.
describe('useChatSession — switching conversations mid-run', () => {
  function liveView(conversationId: string, taskId: string, url: string) {
    return { conversationId, taskId, liveViewUrl: url, active: true };
  }

  it('keeps each conversation\'s browser panel with its own conversation', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a', 'https://viewer.example/a')); });
    expect(view.result.current.browserLiveView).toBe('https://viewer.example/a');
    expect(view.result.current.browserTaskId).toBe('task-a');

    // B has no browser of its own. Showing A's would hand this pane a live
    // bearer-capability URL for a session it is not watching, under a Stop
    // button that stops a run in another chat.
    act(() => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.browserActive).toBe(false);
    expect(view.result.current.browserLiveView).toBeUndefined();
    expect(view.result.current.browserTaskId).toBeUndefined();

    act(() => { fake.fire('browser:live-view', liveView('conv-b', 'task-b', 'https://viewer.example/b')); });
    expect(view.result.current.browserLiveView).toBe('https://viewer.example/b');
    expect(view.result.current.browserTaskId).toBe('task-b');

    // Back to A: its run never stopped, so its panel — and its kill switch —
    // have to still be there.
    act(() => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.browserLiveView).toBe('https://viewer.example/a');
    expect(view.result.current.browserTaskId).toBe('task-a');
  });

  it('stops the browser of the conversation on screen, and only that one', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a', 'https://viewer.example/a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b', 'https://viewer.example/b'));
    });
    act(() => { view.result.current.setConversationId('conv-b'); });
    act(() => { view.result.current.stopBrowser(); });

    const stops = fake.sent.filter((m) => m.event === 'browser:stop');
    expect(stops).toEqual([{ event: 'browser:stop', payload: { taskId: 'task-b' } }]);
    expect(view.result.current.browserActive).toBe(false);

    act(() => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.browserTaskId).toBe('task-a');
  });

  it('drops the panel when a run gives the browser up, without touching the others', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a', 'https://viewer.example/a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b', 'https://viewer.example/b'));
      // A's run is done with it.
      fake.fire('browser:live-view', { conversationId: 'conv-a', taskId: 'task-a', active: false });
    });
    expect(view.result.current.browserActive).toBe(false);

    act(() => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.browserTaskId).toBe('task-b');
  });

  it('holds an unanswered approval for the chat it belongs to', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-a', requestId: 'req-a', toolName: 'browser_control',
      });
    });
    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-a']);

    // Not answerable from another chat...
    act(() => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.toolApprovals).toEqual([]);

    // ...but not thrown away either: the run is still blocked on it, and
    // discarding it would leave the server's callback parked until its own
    // timeout denied it.
    act(() => { view.result.current.setConversationId('conv-a'); });
    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-a']);
  });

  it('answers a first-turn approval against the id the server created', () => {
    // The pane has no conversation id of its own yet, so without adopting the
    // one the event carried the decision would name no conversation at all and
    // the server could not match it to the waiting run.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-new', requestId: 'req-1', toolName: 'browser_control',
      });
    });
    act(() => { view.result.current.resolveToolApproval('req-1', true); });

    expect(fake.sent.filter((m) => m.event === 'permission:decide')).toEqual([
      { event: 'permission:decide', payload: { conversationId: 'conv-new', requestId: 'req-1', approved: true, always: false } },
    ]);
    expect(view.result.current.toolApprovals).toEqual([]);
  });

  it('shows a first-turn escalation instead of deadlocking on it', () => {
    // The same first-turn problem as the approval above, and the worst place
    // in the app to have it. An approval hidden this way merely goes
    // unanswered; an escalation BLOCKS the section, so the closing ack that
    // would have taught this pane the conversation id cannot arrive until the
    // gate settles — and the gate cannot settle because nothing rendered it.
    // The two wait on each other for the full five minutes and the section
    // fails.
    //
    // It only became reachable when this list started being filtered on read,
    // which is why the handler beside it was adopting and this one was not.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    expect(view.result.current.conversationId).toBeUndefined();

    act(() => { void view.result.current.send({ prompt: 'refactor the parser' }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'conv-new', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
    });

    expect(view.result.current.escalations.map((e) => e.requestId), 'visible on the first turn').toEqual(['e1']);

    // And answerable against the id the server made, which is the half that
    // makes it more than a rendering fix.
    act(() => { view.result.current.resolveEscalation('skip'); });
    expect(fake.sent.filter((m) => m.event === 'escalation:decide')).toEqual([
      { event: 'escalation:decide', payload: { conversationId: 'conv-new', requestId: 'e1', action: 'skip' } },
    ]);
  });
});

// New Chat is not "every conversation" — it is a pane with no conversation at
// all. The distinction matters because the thing being scoped is consent to a
// dangerous action.
describe('useChatSession — a blank New Chat pane', () => {
  it('does not offer another conversation\'s dangerous-tool prompt', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-a', requestId: 'req-a',
        toolName: 'browser_control', args: { action: 'click', selector: '#confirm-purchase' },
      });
    });
    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-a']);

    // App.newChat() does exactly this.
    act(() => { view.result.current.setConversationId(undefined); });

    // Showing it here would let someone approve a click in a run they are no
    // longer looking at, from a chat that has nothing to do with it.
    expect(view.result.current.toolApprovals).toEqual([]);
  });

  it('does not let a run left behind adopt the blank pane', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { view.result.current.setConversationId(undefined); });
    // A's run is still going and still emitting.
    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-a', taskId: 'task-a', liveViewUrl: 'https://viewer.example/a', active: true,
      });
      fake.fire('permission:user-required', {
        conversationId: 'conv-a', requestId: 'req-late', toolName: 'browser_control',
      });
    });

    // Adopting `conv-a` here would drag the whole run — its live view, its
    // Stop, its prompts — into the empty chat the user just opened.
    expect(view.result.current.browserActive).toBe(false);
    expect(view.result.current.browserLiveView).toBeUndefined();
    expect(view.result.current.toolApprovals).toEqual([]);
  });

  it('answers with the conversation the request came from, never the pane\'s', () => {
    // The pane must be showing something ELSE when the answer is sent, or the
    // two candidate ids are equal and the assertion cannot tell them apart —
    // which is what the first version of this test did, and it passed against
    // the bug. A click handler captured before a conversation switch and run
    // after it is the reachable version of this.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-a', requestId: 'req-a', toolName: 'browser_control',
      });
    });
    const deny = view.result.current.resolveToolApproval;
    act(() => { view.result.current.setConversationId('conv-b'); });
    act(() => { deny('req-a', false); });

    // `conv-b` here would deny A's browser click by naming a conversation that
    // has nothing to do with it — and the server, which used to accept a
    // decision whose id was merely absent, would resolve it by request id.
    expect(fake.sent.filter((m) => m.event === 'permission:decide')).toEqual([
      { event: 'permission:decide', payload: { conversationId: 'conv-a', requestId: 'req-a', approved: false, always: false } },
    ]);
  });

  it('sends nothing for a request that is no longer queued', () => {
    // A second click on a prompt already answered, or one pruned by its run
    // ending. Emitting again would name a conversation from the pane rather
    // than from the request, which is the bug this pair is about.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-a', requestId: 'req-a', toolName: 'browser_control',
      });
    });
    act(() => { view.result.current.resolveToolApproval('req-a', true); });
    act(() => { view.result.current.resolveToolApproval('req-a', true); });

    expect(fake.sent.filter((m) => m.event === 'permission:decide')).toHaveLength(1);
  });
});

// The server denies every approval still parked when a run ends and clears its
// map in a `finally`, and it sends nothing to say so. Anything this side kept
// would be a prompt with no waiter behind it.
describe('useChatSession — approvals outliving their run', () => {
  it('drops a question nobody is waiting on once the run has settled', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-new', requestId: 'req-1', toolName: 'browser_control',
      });
    });
    expect(view.result.current.toolApprovals).toHaveLength(1);

    // The run ends — timed out, errored, or simply finished while the request
    // was being torn down.
    await act(async () => { fake.ackRun('conv-new'); });

    expect(view.result.current.toolApprovals).toEqual([]);
    // And it does not come back when the user revisits that conversation.
    act(() => { view.result.current.setConversationId(undefined); });
    act(() => { view.result.current.setConversationId('conv-new'); });
    expect(view.result.current.toolApprovals).toEqual([]);
  });

  it('takes the prompt down when the server says the window closed', () => {
    // The run is still going — this is not the terminal path. The SDK's
    // escalator has timed the decision out and denied it, so the buttons would
    // resolve a waiter that no longer exists on either side.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-new', requestId: 'req-1', toolName: 'browser_control',
      });
      fake.fire('permission:user-required', {
        conversationId: 'conv-new', requestId: 'req-2', toolName: 'browser_control',
      });
    });
    expect(view.result.current.toolApprovals).toHaveLength(2);

    act(() => {
      fake.fire('permission:resolved', {
        conversationId: 'conv-new', requestId: 'req-1', reason: 'timeout',
      });
    });

    // Only the one that expired. The other is still live.
    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-2']);
  });

  it('leaves another conversation\'s live question alone', async () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-new', requestId: 'req-1', toolName: 'browser_control',
      });
      fake.fire('permission:user-required', {
        conversationId: 'conv-other', requestId: 'req-2', toolName: 'browser_control',
      });
    });
    await act(async () => { fake.ackRun('conv-new'); });

    act(() => { view.result.current.setConversationId('conv-other'); });
    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-2']);
  });
});

// A run that fails is a run that has finished. The success ack does the whole
// ending — clears the adopted id, disarms first-turn adoption, drops questions
// nobody is waiting on — and the error ack returned before reaching any of it.
//
// `session:error` does not cover this: it deliberately ignores errors while the
// ack is still reachable, which is exactly the case on the same socket.
describe('useChatSession — a run that ends by failing', () => {
  it('does not leave a dangerous-tool prompt behind', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });

    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-new', requestId: 'req-1',
        toolName: 'browser_control', args: { action: 'click', selector: '#buy' },
      });
    });
    expect(view.result.current.toolApprovals).toHaveLength(1);

    act(() => { fake.failRun('the model provider rejected the request'); });

    expect(view.result.current.error).toContain('rejected');
    // The run is over. Its questions are not answerable, and offering them
    // invites a click that emits into nothing.
    expect(view.result.current.toolApprovals).toEqual([]);
  });

  it('does not leave first-turn adoption armed after the run is over', () => {
    // Still armed, the next event from ANY run — including one the user walked
    // away from — could name this pane's conversation.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));
    act(() => { void view.result.current.send({ prompt: 'open the page' }); });
    act(() => { fake.failRun(); });

    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-somewhere-else', taskId: 'task-x',
        liveViewUrl: 'https://viewer.example/x', active: true,
      });
    });

    expect(view.result.current.browserActive).toBe(false);
    expect(view.result.current.browserLiveView).toBeUndefined();
  });
});

// A held run survives a page reload — that is the point of holding it. But the
// browser panel and the consent prompt are one-shot events kept in React state,
// which a reload destroys, so the server replays them to the connection that
// takes the run over. This side has to be able to receive them.
describe('useChatSession — a page reloaded into a run already using a browser', () => {
  it('shows Complete Autonomous only on the chat with a confirmed run after reconnect', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'here'));
    const here = { runId: 'one', conversationId: 'here' };
    const there = { runId: 'two', conversationId: 'there', completeAutonomous: true };
    act(() => fake.fire('run:resumed', { active: 2, active_runs: [here, there] }));
    expect(view.result.current.completeActive).toBe(false);
    act(() => fake.fire('run:resumed', { active: 2, active_runs: [{ ...here, completeAutonomous: true }, there] }));
    expect(view.result.current.completeActive).toBe(true);
  });

  it('takes the browser panel and its Stop back', () => {
    // A fresh mount: no conversation id, nothing sent from here, and a run
    // already in flight that the server rebound to this connection.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1 }); });
    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-held', taskId: 'task-held',
        liveViewUrl: 'https://viewer.example/held', active: true,
      });
    });

    // Without this the page is attached to a run whose agent is driving a real
    // browser, with no way to watch it and no way to halt it.
    expect(view.result.current.browserActive).toBe(true);
    expect(view.result.current.browserTaskId).toBe('task-held');
    expect(view.result.current.browserLiveView).toBe('https://viewer.example/held');
  });

  it('takes a still-pending consent prompt back, answerable against its own run', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1 }); });
    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-held', requestId: 'req-held',
        toolName: 'browser_control', args: { action: 'click', selector: '#confirm' },
      });
    });
    expect(view.result.current.toolApprovals.map((a) => a.requestId)).toEqual(['req-held']);

    act(() => { view.result.current.resolveToolApproval('req-held', false); });
    expect(fake.sent.filter((m) => m.event === 'permission:decide')).toEqual([
      { event: 'permission:decide', payload: { conversationId: 'conv-held', requestId: 'req-held', approved: false, always: false } },
    ]);
  });

  it('does not let a resumed run rename a chat the user already had open', () => {
    // Adoption is for a pane with nothing to compare against. A pane that knows
    // its conversation must keep matching on it, or a background run's events
    // would land in the chat on screen.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-mine'));

    act(() => { fake.fire('run:resumed', { active: 1 }); });
    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-someone-elses', taskId: 'task-other',
        liveViewUrl: 'https://viewer.example/other', active: true,
      });
    });

    expect(view.result.current.browserActive).toBe(false);
    expect(view.result.current.conversationId).toBe('conv-mine');
  });
});

// The server names the resumed conversation in `run:resumed` itself, and only
// then replays that run's one-shot supervision events. The page must claim its
// id from the resume rather than infer it from whichever event lands next —
// that inference is what the ordering bug broke, and the events do not repeat.
describe('useChatSession — claiming a resumed run by name', () => {
  it('shows the browser panel for a run named in run:resumed', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['conv-held'] }); });
    expect(view.result.current.conversationId, 'the pane still shows "new chat"').toBeUndefined();

    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-held', taskId: 'task-held',
        liveViewUrl: 'https://viewer.example/held', active: true,
      });
    });

    expect(view.result.current.browserActive).toBe(true);
    expect(view.result.current.browserTaskId).toBe('task-held');
  });

  it('answers a replayed prompt against the run it belongs to', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['conv-held'] }); });
    act(() => {
      fake.fire('permission:user-required', {
        conversationId: 'conv-held', requestId: 'req-held', toolName: 'browser_control',
      });
    });
    act(() => { view.result.current.resolveToolApproval('req-held', false); });

    expect(fake.sent.filter((m) => m.event === 'permission:decide')).toEqual([
      { event: 'permission:decide', payload: { conversationId: 'conv-held', requestId: 'req-held', approved: false, always: false } },
    ]);
  });

  it('claims the run it was named, not whichever event arrives first', () => {
    // The discriminating case for claiming by name. With the ordering fixed,
    // the two happy-path tests above pass whether the id comes from
    // `run:resumed` or is inferred from the first replayed event — the ids are
    // the same, so they cannot tell the mechanisms apart.
    //
    // They differ when the first event to land belongs to something else: a
    // background run the server did not name in `active_conversations`.
    // Inferring would adopt THAT conversation and put its browser, and its
    // Stop button, in front of a user who never opened it.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['conv-held'] }); });
    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-other', taskId: 'task-other',
        liveViewUrl: 'https://viewer.example/other', active: true,
      });
    });

    expect(view.result.current.browserActive, 'not the one it was not named').toBe(false);

    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-held', taskId: 'task-held',
        liveViewUrl: 'https://viewer.example/held', active: true,
      });
    });
    expect(view.result.current.browserTaskId).toBe('task-held');
  });

  it('claims nothing when several runs resumed at once', () => {
    // Two concurrent runs means this pane cannot know which of them it is
    // showing. Picking one would put another conversation's browser — and its
    // Stop button — in front of the user.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['conv-a', 'conv-b'] }); });
    act(() => {
      fake.fire('browser:live-view', {
        conversationId: 'conv-a', taskId: 'task-a', liveViewUrl: 'https://viewer.example/a', active: true,
      });
    });

    expect(view.result.current.browserActive).toBe(false);
  });
});

// The server sends `run:resumed` the instant it accepts a connection, and the
// held run's live view and pending approval immediately behind it. All three
// are one-shot. If the socket can connect before this hook is listening, a
// reloaded page loses them for good — attached to a run still driving a real
// browser, with nothing to watch it by and no Stop.
describe('useChatSession — subscribing before connecting', () => {
  it('attaches every handshake handler before opening the connection', () => {
    const fake = fakeSocket();
    renderHook(() => useChatSession(fake.socket, [], 'general'));

    const connectedAt = fake.order.indexOf('connect');
    expect(connectedAt, 'the hook is what opens the socket').toBeGreaterThan(-1);

    // The three the reconnect handshake delivers. Each must already be
    // listening when the connection opens — `App` calls getSocket() during
    // render, so an auto-connecting socket would be in flight while React was
    // still committing and this effect had not run.
    for (const event of ['run:resumed', 'browser:live-view', 'permission:user-required']) {
      const at = fake.order.indexOf(`on:${event}`);
      expect(at, `${event} must be subscribed`).toBeGreaterThan(-1);
      expect(at, `${event} must be subscribed before connect`).toBeLessThan(connectedAt);
    }
  });
});

// A run can finish while nobody is connected. Its terminal event went to a dead
// socket, so the reconnect payload is the only thing that still knows both the
// answer's conversation and whether it failed.
describe('useChatSession — a run that finished during the reload gap', () => {
  it('adopts and reloads the conversation on a fresh mount', () => {
    // Fresh mount: nothing sent from here, `busy` is just React state at false.
    // The active-run branch does not apply, and returning early on "not busy"
    // dropped the report entirely — an empty chat, nothing reloaded.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => {
      fake.fire('run:resumed', { active: 0, finished: [{ conversationId: 'conv-held' }] });
    });

    expect(view.result.current.conversationId).toBe('conv-held');
  });

  it('surfaces the error when that run failed', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => {
      fake.fire('run:resumed', {
        active: 0,
        finished: [{ conversationId: 'conv-held', error: 'the provider rejected the request' }],
      });
    });

    expect(view.result.current.conversationId).toBe('conv-held');
    expect(view.result.current.error).toContain('rejected');
  });

  it('claims nothing when several conversations finished', () => {
    // The same non-guessing rule as a multi-run resume: this pane cannot know
    // which of them it is, and picking one drops somebody else's chat into it.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => {
      fake.fire('run:resumed', {
        active: 0,
        finished: [{ conversationId: 'conv-a' }, { conversationId: 'conv-b' }],
      });
    });

    expect(view.result.current.conversationId).toBeUndefined();
  });

  it('does not yank a pane that is already showing another conversation', () => {
    const fake = fakeSocket();
    const view = renderHook(() =>
      useChatSession(fake.socket, [], 'general', undefined, 'conv-mine'));

    act(() => {
      fake.fire('run:resumed', { active: 0, finished: [{ conversationId: 'conv-somewhere-else' }] });
    });

    expect(view.result.current.conversationId).toBe('conv-mine');
  });
});

// Frames are the same routing problem as the live view, but arriving many times
// a second: one socket, several chats, and a picture of somebody else's page is
// a worse failure than a blank panel — it is a plausible-looking lie about what
// the agent is doing.
describe('useChatSession — frames of the agent\'s browser', () => {
  function liveView(conversationId: string, taskId: string, url?: string) {
    return { conversationId, taskId, liveViewUrl: url, active: true };
  }
  function frame(conversationId: string, taskId: string, data: string, generation = 1) {
    return { conversationId, taskId, data, width: 1280, height: 800, generation };
  }

  it('stops being driveable the moment the socket goes down', () => {
    // A takeover survives a transport gap: the server holds the lease across
    // the reconnect grace and the remote page keeps changing, but no frames can
    // reach this client. Left alone, the last JPEG stayed an interactive `<img>`
    // — and Socket.IO buffers what the person does against it and delivers it
    // on reconnect, so the click lands on whatever the page became.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'BEFORE', 4));
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: true, confirmed: true,
      });
    });
    expect(view.result.current.browserFrame?.data).toBe('BEFORE');
    expect(view.result.current.browserConfirmed).toBe(true);

    act(() => { fake.drop(); fake.fire('disconnect'); });

    // The evidence of sight is gone, so the panel has nothing to drive.
    expect(view.result.current.browserFrame, 'no picture of a page nobody can see').toBeUndefined();
    expect(view.result.current.browserStreaming).toBe(false);
    expect(view.result.current.browserConfirmed).toBe(false);
    // But the hold is NOT invented away — it really does survive on the server,
    // and a client that decided its own ownership would be the failure this
    // panel exists to prevent, in the other direction.
    expect(view.result.current.browserHuman, 'the takeover is still theirs').toBe(true);

    // Anything they try now must not even reach the send buffer.
    act(() => {
      view.result.current.sendBrowserInput({ kind: 'text', text: 'secret' });
      view.result.current.setBrowserCapture(false);
    });
    expect(fake.sent.filter((m) => m.event === 'browser:input')).toHaveLength(0);
    expect(fake.sent.filter((m) => m.event === 'browser:capture')).toHaveLength(0);
    expect(fake.buffered, 'and Socket.IO is holding nothing to deliver later').toHaveLength(0);
  });

  it('starts a new viewing boundary when the socket comes back', () => {
    // The watch effect keys on the socket OBJECT, which survives a reconnect,
    // so it never re-runs — and the server, having received no unwatch, keeps
    // streaming to the rebound transport as though nothing happened. Something
    // has to invalidate the receipt this view gave before the gap.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'BEFORE', 4));
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: true, confirmed: true,
      });
    });

    act(() => { fake.drop(); fake.fire('disconnect'); });
    act(() => { fake.restore(); fake.fire('connect'); });

    // Unwatch AND watch, in that order: a bare watch takes the server's
    // reconnect branch, which keeps the existing screencast, and an idle page
    // would then never repaint — leaving the panel inert with no way back.
    const watching = fake.sent
      .filter((m) => m.event === 'browser:unwatch' || m.event === 'browser:watch')
      .map((m) => m.event);
    expect(watching.slice(-2)).toEqual(['browser:unwatch', 'browser:watch']);

    // Still not driveable: the boundary is new and nothing has been seen yet.
    expect(view.result.current.browserFrame).toBeUndefined();
    expect(view.result.current.browserConfirmed).toBe(false);

    // Only a picture from the NEW watch, confirmed, brings the surface back.
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'AFTER', 5));
      view.result.current.markBrowserFrameShown('task-a', 5);
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: true, confirmed: true,
      });
    });
    expect(view.result.current.browserFrame?.data).toBe('AFTER');
    expect(view.result.current.browserConfirmed).toBe(true);
    expect(
      fake.sent.filter((m) => m.event === 'browser:frame-seen').map((m) => m.payload),
      'and the new watch is what got confirmed',
    ).toContainEqual({ taskId: 'task-a', generation: 5 });

    act(() => { view.result.current.sendBrowserInput({ kind: 'text', text: 'ok' }); });
    expect(fake.sent.filter((m) => m.event === 'browser:input')).toHaveLength(1);
  });

  it('tells the server it actually has the picture, once per watch', () => {
    // Frames go out lossy — dropped, not queued, when the transport is not
    // writable — so handing one to the socket establishes nothing about what
    // arrived. Hiding the page is gated on this receipt instead, which is what
    // stops an honest stale client, whose Hide is still wired to `streaming`,
    // asking for a blind typing surface over a page it never received.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'AAAA', 7));
    });

    const seen = () => fake.sent.filter((m) => m.event === 'browser:frame-seen');
    // What the rendered <img> reports on `load` — the frame arriving is not
    // itself the receipt, which is the point of the test below this one.
    act(() => { view.result.current.markBrowserFrameShown('task-a', 7); });
    expect(seen().map((m) => m.payload)).toEqual([{ taskId: 'task-a', generation: 7 }]);

    // Once per WATCH, not per frame: a busy page repaints constantly and every
    // repaint fires `load` again, so this would otherwise spend a reliable
    // round trip on each of them.
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'BBBB', 7));
      view.result.current.markBrowserFrameShown('task-a', 7);
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'CCCC', 7));
      view.result.current.markBrowserFrameShown('task-a', 7);
    });
    expect(seen(), 'the same watch is confirmed once').toHaveLength(1);

    // A new watch is a new thing to confirm — the previous receipt names a
    // generation the server has already superseded.
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'DDDD', 8));
      view.result.current.markBrowserFrameShown('task-a', 8);
    });
    expect(seen().map((m) => m.payload)).toEqual([
      { taskId: 'task-a', generation: 7 },
      { taskId: 'task-a', generation: 8 },
    ]);
  });

  it('does not hand back a stale picture when a conversation is returned to', () => {
    // A view is kept per conversation so switching chats and back does not throw
    // the run's panel away — but what came back with it was a JPEG of a page
    // from before the switch, and `driving` alone is what makes that image
    // interactive. A hold survives a switch, so the person returned to a
    // minutes-old picture they could still click, over a page that had moved
    // on. Round 14's stale-and-interactive failure, reached through the switch
    // instead of through the socket.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'BEFORE', 3));
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: true, confirmed: true,
      });
    });
    expect(view.result.current.browserFrame?.data).toBe('BEFORE');

    // Away, and back. The page went on changing the whole time.
    act(() => { view.result.current.setConversationId('conv-b'); });
    act(() => { view.result.current.setConversationId('conv-a'); });

    expect(view.result.current.browserFrame, 'the picture from before the switch is gone').toBeUndefined();
    expect(view.result.current.browserConfirmed, 'and this watch has confirmed nothing').toBe(false);
    // The hold is the SERVER's to end, and it did not end. A client deciding its
    // own ownership is the one thing this panel never does.
    expect(view.result.current.browserHuman, 'the hold survives the switch').toBe(true);

    // What the new boundary supplies is what can be driven.
    act(() => { fake.fire('browser:frame', frame('conv-a', 'task-a', 'AFTER', 4)); });
    expect(view.result.current.browserFrame?.data).toBe('AFTER');
  });

  it('promotes the older active browser when the newer run gives its browser up', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-old', 'https://viewer.example/old'));
    });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-old', 'OLD-BEFORE', 3));
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-old', human: true, capturing: true, confirmed: true,
      });
      fake.fire('browser:live-view', liveView('conv-a', 'task-new', 'https://viewer.example/new'));
    });
    expect(view.result.current.browserTaskId).toBe('task-new');

    // A late picture from the old watch must not be banked while its task is
    // hidden. Promotion needs a new viewing boundary, not a cached JPEG.
    act(() => { fake.fire('browser:frame', frame('conv-a', 'task-old', 'LATE-OLD', 3)); });

    act(() => {
      fake.fire('browser:live-view', { conversationId: 'conv-a', taskId: 'task-new', active: false });
    });

    expect(view.result.current.browserActive, 'the older browser is still active').toBe(true);
    expect(view.result.current.browserTaskId).toBe('task-old');
    expect(view.result.current.browserLiveView).toBe('https://viewer.example/old');
    expect(view.result.current.browserHuman, 'ownership state survives while the task is hidden').toBe(true);
    expect(view.result.current.browserFrame, 'but stale sight evidence does not').toBeUndefined();
    expect(view.result.current.browserConfirmed).toBe(false);

    // The promoted task is watched again and can supply a fresh picture.
    act(() => {
      fake.fire('browser:watching', { conversationId: 'conv-a', taskId: 'task-old', streaming: true });
      fake.fire('browser:frame', frame('conv-a', 'task-old', 'OLD-FRESH', 4));
    });
    expect(view.result.current.browserStreaming).toBe(true);
    expect(view.result.current.browserFrame?.data).toBe('OLD-FRESH');
  });

  it('keeps the newer run\'s panel when the older one gives its browser up', () => {
    // One conversation can have two runs overlapping, and the socket carries
    // both. A later `active: true` replaces the entry with the newer task; the
    // older run's eventual withdrawal named a conversation and was applied to
    // whatever was in that slot — taking away the live view and the Stop button
    // of a browser that is still running.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-old'));
      fake.fire('browser:live-view', liveView('conv-a', 'task-new'));
    });
    expect(view.result.current.browserTaskId).toBe('task-new');

    act(() => {
      fake.fire('browser:live-view', { conversationId: 'conv-a', taskId: 'task-old', active: false });
    });
    expect(view.result.current.browserTaskId, 'the newer browser is still there').toBe('task-new');
    expect(view.result.current.browserActive, 'and can still be stopped').toBe(true);

    // Its own withdrawal still closes it.
    act(() => {
      fake.fire('browser:live-view', { conversationId: 'conv-a', taskId: 'task-new', active: false });
    });
    expect(view.result.current.browserTaskId, 'a run giving up its own browser closes the panel').toBeUndefined();
  });

  it('does not retarget a delayed image receipt to the browser now on screen', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'AAAA', 1));
      fake.fire('browser:live-view', liveView('conv-a', 'task-b'));
      fake.fire('browser:frame', frame('conv-a', 'task-b', 'BBBB', 1));
    });
    expect(view.result.current.browserTaskId).toBe('task-b');

    // A's <img> finished decoding after B replaced it. Both first watches use
    // generation 1, so reading only the CURRENT task here would falsely confirm
    // B even though B's JPEG has never loaded.
    act(() => { view.result.current.markBrowserFrameShown('task-a', 1); });
    expect(fake.sent.filter((m) => m.event === 'browser:frame-seen')).toHaveLength(0);

    // B's own image load is the first thing allowed to confirm B.
    act(() => { view.result.current.markBrowserFrameShown('task-b', 1); });
    expect(fake.sent.filter((m) => m.event === 'browser:frame-seen').map((m) => m.payload))
      .toEqual([{ taskId: 'task-b', generation: 1 }]);
  });

  it('confirms each run\'s own first watch, even though they are numbered alike', () => {
    // A watch generation counts from zero inside its own run, so the first watch
    // of every run is generation 1. Deduplicating the receipt on that number
    // alone read B's first watch as one already reported — and a generation
    // holds still for the life of a watch, so nothing later would send it
    // either. B streamed frames while the server held `confirmed` false and
    // went on refusing Hide.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    // The receipt is reported from a render — the image's `load` — so it has to
    // follow the render that told this pane which task it is showing.
    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'AAAA', 1));
    });
    act(() => { view.result.current.markBrowserFrameShown('task-a', 1); });

    act(() => {
      fake.fire('browser:live-view', liveView('conv-b', 'task-b'));
      view.result.current.setConversationId('conv-b');
    });
    act(() => { fake.fire('browser:frame', frame('conv-b', 'task-b', 'BBBB', 1)); });
    act(() => { view.result.current.markBrowserFrameShown('task-b', 1); });

    expect(fake.sent.filter((m) => m.event === 'browser:frame-seen').map((m) => m.payload))
      .toEqual([
        { taskId: 'task-a', generation: 1 },
        { taskId: 'task-b', generation: 1 },
      ]);
  });

  it('drops a refusal once the person does something else', () => {
    // A refusal that changes none of `human`/`capturing`/`confirmed` — an
    // unsupported key, say — is followed by silence, because `announceControl`
    // dedupes on exactly that state and success is deliberately unacknowledged.
    // So "that key cannot be sent" sat on the panel for the rest of the
    // takeover while every click after it worked.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    act(() => {
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: true, confirmed: true,
      });
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', detail: 'That key cannot be sent to the page.',
      });
    });
    expect(view.result.current.browserNotice).toBe('That key cannot be sent to the page.');

    act(() => { view.result.current.sendBrowserInput({ kind: 'click', x: 0.5, y: 0.5 }); });
    expect(view.result.current.browserNotice, 'the next thing they do clears it').toBeUndefined();
  });

  it('does not confirm a frame that arrived but was never rendered', () => {
    // Round 9's argument, one layer further down. The receipt used to be sent
    // from an effect keyed on the frame entering React state, which proves the
    // socket delivered bytes and nothing about whether they became a picture.
    // A slow client — or one handed a JPEG it cannot decode — would confirm a
    // page it has never shown anybody, and the confirmation is precisely what
    // opens Hide and the blind keyboard surface.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    act(() => { fake.fire('browser:frame', frame('conv-a', 'task-a', 'UNDECODABLE', 9)); });

    expect(view.result.current.browserFrame?.data, 'the bytes did arrive').toBe('UNDECODABLE');
    expect(
      fake.sent.filter((m) => m.event === 'browser:frame-seen'),
      'but nothing has said it rendered, so nothing is confirmed',
    ).toHaveLength(0);

    // The image reporting its own `load` is the only thing that confirms it.
    act(() => { view.result.current.markBrowserFrameShown('task-a', 9); });
    expect(fake.sent.filter((m) => m.event === 'browser:frame-seen').map((m) => m.payload))
      .toEqual([{ taskId: 'task-a', generation: 9 }]);
  });

  it('does not confirm a picture it discarded', () => {
    // The routing guards run first: a frame this pane refused is not a frame
    // it received, and confirming it would vouch for a page nobody was shown.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-second'));
      // A late frame from the run this pane has replaced, and one naming no run.
      fake.fire('browser:frame', frame('conv-a', 'task-first', 'STALE', 3));
      fake.fire('browser:frame', { conversationId: 'conv-a', data: 'ORPHAN', width: 1, height: 1, generation: 4 });
    });

    // The receipt half of this test was DELETED rather than kept. It asserted
    // that neither frame was confirmed, and once the receipt moved to the
    // image's own `load` there is no image for a discarded frame, so nothing
    // in this test could call it and the assertion could no longer fail. The
    // property it was reaching for — a frame that arrives is not a frame that
    // was seen — is pinned above, where it can.
    expect(view.result.current.browserFrame, 'neither was shown').toBeUndefined();
  });

  it('shows each conversation the frames of its own browser', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    // Frames in a LATER act than the live view, deliberately. Beginning a watch
    // drops the evidence of sight for that task, and in production a frame
    // cannot precede the request to watch — the server streams nothing until
    // asked. Delivering both in one batch models an order that cannot happen.
    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b'));
    });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'AAAA'));
      fake.fire('browser:frame', frame('conv-b', 'task-b', 'BBBB'));
    });

    expect(view.result.current.browserFrame?.data).toBe('AAAA');
    // Switching redraws B's viewing boundary, so B's picture from before the
    // switch goes with it — a JPEG of a page that has since moved on must not
    // come back as something the person can click.
    act(() => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.browserFrame, 'the stale one does not come back').toBeUndefined();
    act(() => { fake.fire('browser:frame', frame('conv-b', 'task-b', 'BBBB')); });
    expect(view.result.current.browserFrame?.data, 'and B still sees only its own').toBe('BBBB');
  });

  it('keeps only the newest frame', () => {
    // A queue would spend memory rendering something already untrue, and the
    // server acks per frame precisely so a slow client falls behind by dropping
    // pictures rather than by growing a backlog.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'OLD'));
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'NEW'));
    });

    expect(view.result.current.browserFrame).toEqual({ data: 'NEW', width: 1280, height: 800, generation: 1 });
  });

  it('ignores a frame for a run this pane has no browser for', () => {
    // A frame outliving its run must not rebuild the panel: that would put a
    // Stop button on screen for a browser nobody holds, and the user would be
    // watching a still picture of a session that has already been closed.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:frame', frame('conv-a', 'task-gone', 'LATE')); });

    expect(view.result.current.browserActive).toBe(false);
    expect(view.result.current.browserFrame).toBeUndefined();
  });

  it('ignores a frame from a different run in the same conversation', () => {
    // Second run in the same chat: the panel exists, so the "no view" guard
    // above does not fire, and only the task id separates the new browser's
    // frames from the previous one's still in flight.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-second')); });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-second', 'MINE'));
      fake.fire('browser:frame', frame('conv-a', 'task-first', 'STALE'));
    });

    expect(view.result.current.browserFrame?.data).toBe('MINE');
  });

  it('drops the picture when capture is paused', () => {
    // Hiding the page has to actually hide it. Keeping the last frame on
    // screen would show a page that may have changed since — the stale-picture
    // failure, dressed up as a working panel.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    act(() => {
      fake.fire('browser:frame', frame('conv-a', 'task-a', 'BEFORE'));
      fake.fire('browser:control', { conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: true });
    });
    expect(view.result.current.browserFrame?.data).toBe('BEFORE');

    act(() => {
      fake.fire('browser:control', { conversationId: 'conv-a', taskId: 'task-a', human: true, capturing: false });
    });
    expect(view.result.current.browserFrame, 'nothing to look at while it is paused').toBeUndefined();
    expect(view.result.current.browserCapturing).toBe(false);
  });

  it('ignores a browser message that names no run at all', () => {
    // The guard used to reject only when BOTH ids were present and differed,
    // so an untagged message landed in whichever pane was on screen. This
    // server always names the run, which is exactly why an unnamed message is
    // not something to route on a guess — and a picture of someone else's page
    // is worse than no picture.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:frame', { conversationId: 'conv-a', data: 'ORPHAN', width: 1, height: 1 });
      fake.fire('browser:watching', { conversationId: 'conv-a', streaming: true });
      fake.fire('browser:control', { conversationId: 'conv-a', human: true });
    });

    expect(view.result.current.browserFrame).toBeUndefined();
    expect(view.result.current.browserStreaming).toBe(false);
    expect(view.result.current.browserHuman).toBe(false);
  });

  it('records that the server actually started streaming, per conversation', () => {
    // Asking to watch and being watched are different facts: a provider that
    // refuses the screencast leaves the panel blank, and only the server's
    // answer distinguishes "waiting for the first frame" from "never coming".
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b'));
    });
    // The server's answer follows the request, as it does on the wire.
    act(() => {
      fake.fire('browser:watching', { conversationId: 'conv-b', taskId: 'task-b', streaming: true });
    });

    // B's stream is B's. Borrowing it here would promise frames that are being
    // sent to another pane, and this one would wait for them forever.
    expect(view.result.current.browserStreaming, 'not another chat\'s stream').toBe(false);

    // Switching redraws B's boundary — which unwatches and watches again, so the
    // answer B gave to the PREVIOUS request stops being true and is dropped
    // with the rest of the evidence of sight. The server answers the new one.
    act(() => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.browserStreaming, 'the previous answer does not carry over').toBe(false);
    act(() => {
      fake.fire('browser:watching', { conversationId: 'conv-b', taskId: 'task-b', streaming: true });
    });
    expect(view.result.current.browserStreaming).toBe(true);
  });

  it('ignores a watching reply about a run this conversation has replaced', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-second'));
      fake.fire('browser:watching', { conversationId: 'conv-a', taskId: 'task-first', streaming: true });
    });

    // The previous run's stream says nothing about this one's, and claiming it
    // does turns "waiting for the first frame" into a permanent lie.
    expect(view.result.current.browserStreaming).toBe(false);
  });

  it('follows who holds each conversation\'s page', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b'));
      fake.fire('browser:control', { conversationId: 'conv-b', taskId: 'task-b', human: true });
    });
    expect(view.result.current.browserHuman, 'not another chat\'s takeover').toBe(false);

    act(() => { view.result.current.setConversationId('conv-b'); });
    expect(view.result.current.browserHuman).toBe(true);
  });

  it('does not take control away over a refusal', () => {
    // A refusal is not a statement about who holds the page: an unknown key is
    // refused while the user still has it, and reading that as a loss of
    // control would close their panel over a keystroke.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:control', { conversationId: 'conv-a', taskId: 'task-a', human: true });
      fake.fire('browser:control', {
        conversationId: 'conv-a', taskId: 'task-a', detail: 'That key cannot be sent to the page.',
      });
    });

    expect(view.result.current.browserHuman).toBe(true);
    expect(view.result.current.browserNotice).toMatch(/cannot be sent/i);

    // And the next statement of ownership clears it, so a refusal does not
    // outlive the situation it described.
    act(() => {
      fake.fire('browser:control', { conversationId: 'conv-a', taskId: 'task-a', human: false });
    });
    expect(view.result.current.browserHuman).toBe(false);
    expect(view.result.current.browserNotice).toBeUndefined();
  });

  it('drives the browser this pane is showing, and only with its own run id', () => {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    // No browser yet: every control is a no-op rather than an event the server
    // would have to decide about.
    act(() => {
      view.result.current.takeOverBrowser();
      view.result.current.sendBrowserInput({ kind: 'text', text: 'hello' });
    });
    expect(fake.sent.filter((m) => m.event.startsWith('browser:'))).toEqual([]);

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b'));
    });
    act(() => { view.result.current.setConversationId('conv-b'); });
    act(() => {
      view.result.current.takeOverBrowser();
      view.result.current.sendBrowserInput({ kind: 'click', x: 0.5, y: 0.5 });
      view.result.current.setBrowserCapture(false);
      view.result.current.handBackBrowser();
    });

    expect(fake.sent.filter((m) => ['browser:take-over', 'browser:input', 'browser:capture', 'browser:hand-back']
      .includes(m.event)))
      .toEqual([
        { event: 'browser:take-over', payload: { taskId: 'task-b' } },
        { event: 'browser:input', payload: { taskId: 'task-b', event: { kind: 'click', x: 0.5, y: 0.5 } } },
        { event: 'browser:capture', payload: { taskId: 'task-b', on: false } },
        { event: 'browser:hand-back', payload: { taskId: 'task-b' } },
      ]);
  });

  it('watches the browser on screen, and stops watching when it leaves', () => {
    // Frames cost the operator money to encode and ship, so the stream follows
    // what is actually being looked at rather than what happens to be running.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    act(() => {
      fake.fire('browser:live-view', liveView('conv-a', 'task-a'));
      fake.fire('browser:live-view', liveView('conv-b', 'task-b'));
    });
    expect(fake.sent.filter((m) => m.event === 'browser:watch'))
      .toEqual([{ event: 'browser:watch', payload: { taskId: 'task-a' } }]);

    act(() => { view.result.current.setConversationId('conv-b'); });
    // B's browser, and A's stream shut off. The unwatch for B is the leading
    // half of its own viewing boundary, not a second thought about A.
    expect(fake.sent
      .filter((m) => m.event === 'browser:unwatch' || m.event === 'browser:watch')
      .map((m) => [m.event, (m.payload as { taskId: string }).taskId]))
      .toEqual([
        ['browser:unwatch', 'task-a'], ['browser:watch', 'task-a'],
        ['browser:unwatch', 'task-a'], ['browser:unwatch', 'task-b'], ['browser:watch', 'task-b'],
      ]);
  });

  it('starts a new viewing boundary on a page that reloaded into a live run', async () => {
    // A reload gets a brand-new socket; the run's screencast on the server is
    // not new. Nothing there stops watching when a socket drops, so it outlived
    // the previous page unwatched and the run is simply re-pointed at this
    // connection with the stream still attached.
    //
    // The connect handler cannot deal with that: a reloaded page learns its
    // task id from the REPLAYED live view, which lands well after `connect`.
    // So this falls to the watch effect — and a bare watch there takes the
    // server's reconnect branch, which keeps the surviving screencast. CDP
    // frames being adaptive, an idle page then repaints for nobody and the
    // panel stays blank for the life of the run.
    const fake = fakeSocket();
    renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'conv-a'));

    // Awaited: `connect` also kicks off the conversation reload, and letting it
    // settle here keeps this test about watching rather than about React.
    await act(async () => { fake.fire('connect'); });
    expect(fake.sent.filter((m) => m.event === 'browser:watch'),
      'nothing is watched on connect — the replay has not arrived yet').toHaveLength(0);

    act(() => { fake.fire('browser:live-view', liveView('conv-a', 'task-a')); });
    expect(fake.sent
      .filter((m) => m.event === 'browser:unwatch' || m.event === 'browser:watch')
      .map((m) => m.event), 'the replayed run is re-watched from scratch, not resumed')
      .toEqual(['browser:unwatch', 'browser:watch']);
  });
});

describe('a parked section belongs to the chat that parked it', () => {
  it('shows only the sections for the conversation on screen', async () => {
    // One socket carries concurrent runs for several conversations. The modal
    // renders the whole queue now, so an unfiltered list would put a background
    // run's sections into the window for the chat you are looking at.
    //
    // Filtered on READ, like clarifications: switching chats must not strand a
    // run, so the request stays queued and re-appears when you come back.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });

    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));
    expect(view.result.current.escalations[0]?.requestId, 'this chat only').toBe('e1');
  });

  it('skips only what the window showed, not another conversation\'s work', async () => {
    // Closing the window is a statement about the sections in it. Skipping a
    // background conversation's section on the strength of it would silently
    // accept partial output in a run nobody was looking at.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    act(() => { view.result.current.skipAllEscalations(); });

    const decided = fake.sent.filter((e) => e.event === 'escalation:decide') as Array<{ event: string; payload: Record<string, unknown> }>;
    expect(decided.map((d) => d.payload['requestId']), 'the other run is untouched').toEqual(['e1']);
  });

  it('leaves the other conversation\'s section answerable after the window is dismissed', async () => {
    // The other half of the test above, and the half that was missing: the
    // loop emitted only for the visible sections while the reset cleared the
    // WHOLE queue. That is worse than never filtering at all — B's request is
    // gone from this client with no decision ever sent for it, so nothing can
    // bring it back and nothing answers it. It stays parked on the server
    // until its deadline and then fails the section, which is the exact
    // outcome the filter was added to prevent.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    act(() => { view.result.current.skipAllEscalations(); });
    expect(view.result.current.escalations, 'this chat is clear').toEqual([]);

    // Go to B. Its section was never decided, so it must still be there.
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations.map((e) => e.requestId), 'still waiting to be answered').toEqual(['e2']);

    act(() => { view.result.current.resolveEscalation('retry'); });
    expect(fake.sent.filter((m) => m.event === 'escalation:decide')).toEqual([
      { event: 'escalation:decide', payload: { conversationId: 'convo-A', requestId: 'e1', action: 'skip' } },
      { event: 'escalation:decide', payload: { conversationId: 'convo-B', requestId: 'e2', action: 'retry' } },
    ]);
  });
});

// The same rule as the dismissal above, reached through the THREE other doors
// that end a run. Each of them used to empty the whole queue, so a background
// conversation's live section vanished with no decision ever sent for it — the
// dismissal path was fixed and these were not, because the rule was written at
// the door instead of where the queue lives.
describe('a run ending takes down its own gates and nobody else\'s', () => {
  /** A pane on `convo-A` with a run in flight and two conversations parked. */
  function twoParked(initial?: string) {
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, initial));
    act(() => { void view.result.current.send({ prompt: 'refactor the parser' }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    return { fake, view };
  }

  /** What survived, seen from B's pane. */
  const stillParkedInB = (view: ReturnType<typeof twoParked>['view']) => {
    act(() => { view.result.current.setConversationId('convo-B'); });
    return view.result.current.escalations.map((e) => e.requestId);
  };

  it('leaves another conversation parked when this run acks', async () => {
    const { fake, view } = twoParked('convo-A');
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    act(() => { fake.ackRun('convo-A'); });

    expect(stillParkedInB(view), 'B is still waiting on a person').toEqual(['e2']);
    act(() => { view.result.current.resolveEscalation('retry'); });
    expect(fake.sent.filter((m) => m.event === 'escalation:decide')).toEqual([
      { event: 'escalation:decide', payload: { conversationId: 'convo-B', requestId: 'e2', action: 'retry' } },
    ]);
  });

  it('leaves another conversation parked when this run fails', async () => {
    // The error ack is a separate branch with its own cleanup, so it is its own
    // door — and it was clearing the queue before the branch even split.
    const { fake, view } = twoParked('convo-A');
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    act(() => { fake.failRun('the run failed'); });

    expect(view.result.current.error).toBe('the run failed');
    expect(stillParkedInB(view), 'B did not fail').toEqual(['e2']);
  });

  it('leaves another conversation parked when this run ends without its ack', async () => {
    // `finishWithoutAck` — the reconnect ending, where the ack went to a socket
    // that no longer exists.
    const { fake, view } = twoParked('convo-A');
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    act(() => { fake.fire('run:resumed', { active: 0 }); });

    await waitFor(() => expect(view.result.current.escalations).toHaveLength(0));
    expect(stillParkedInB(view), 'B is untouched by A ending').toEqual(['e2']);
  });

  it('still clears a first turn whose conversation it never learned', async () => {
    // The case that makes the no-id ending a CASE rather than a no-op. This
    // pane never learned an id, so nothing scoped can name what it is holding
    // — and an entry naming no conversation cannot be answered by any run,
    // because the server requires an exact id on every answer. It goes; a
    // keyed one belonging to somebody else does not.
    const { fake, view } = twoParked(undefined);
    act(() => {
      fake.fire('escalation:decision-required', {
        requestId: 'e-unkeyed', sectionId: 's3', issues: [], timeoutMs: 300_000,
      });
    });
    await waitFor(() => expect(view.result.current.escalations.map((e) => e.requestId)).toContain('e-unkeyed'));

    act(() => { fake.fire('run:resumed', { active: 0 }); });

    await waitFor(() => expect(
      view.result.current.escalations.map((e) => e.requestId),
      'the unanswerable one is gone',
    ).not.toContain('e-unkeyed'));
    expect(stillParkedInB(view), 'and a real conversation keeps its section').toEqual(['e2']);
  });

  it('settles the conversation the run was FOR when an error ack names none', async () => {
    // The error ack is `{ error }` and carries no conversation id, so the
    // ending has to get one from somewhere. Reading "whatever this pane is
    // showing" answers a different question with the same shape: leave the
    // chat while the run is in flight and it names the conversation you moved
    // TO. A's failure then took down B's live gates and left A's standing —
    // precisely inverted.
    const { fake, view } = twoParked('convo-A');
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    // Away, while A is still running.
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations.map((e) => e.requestId)).toEqual(['e2']);

    act(() => { fake.failRun('the run failed'); });

    expect(view.result.current.escalations.map((e) => e.requestId), 'B is untouched').toEqual(['e2']);
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'and A, which failed, is settled').toEqual([]);
  });

  it('keeps a first turn\'s adopted id through a navigation, and settles it', async () => {
    // This assertion USED TO BE the opposite, and the weaker version was the
    // finding. A first turn adopts its server-minted id into the ref that
    // routes arriving events, and leaving the chat deliberately clears that —
    // so the ending could name nothing and settled nothing, which I recorded
    // as an acceptable cost.
    //
    // It is not one. Where a clarification and an escalation are both taken
    // down by their own closure events, a dangerous-tool approval released by
    // teardown had no such event: the prompt survived its run, invisible while
    // the user was elsewhere and back on screen the moment they reopened that
    // conversation, offering Allow/Deny for a call nobody is waiting on.
    //
    // So the run's origin is now kept separately from the routing id and
    // outlives navigation — it answers "whose gates does this ending settle",
    // which does not change because somebody opened another chat.
    const { fake, view } = twoParked(undefined);
    // Adoption already happened, from the first event that named itself — so
    // the pane is showing A and B's section is filtered out of it.
    await waitFor(() => expect(view.result.current.escalations.map((e) => e.requestId)).toEqual(['e1']));

    // Away, while the first turn is still running.
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations.map((e) => e.requestId)).toEqual(['e2']);

    act(() => { fake.failRun('the run failed'); });

    expect(view.result.current.escalations.map((e) => e.requestId), 'B is untouched').toEqual(['e2']);
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'and the run that failed is settled').toEqual([]);
  });

  it('learns the origin of a run it inherited, rather than only one it started', async () => {
    // A page that reloads into a live run gets it from `run:resumed`, not from
    // `runChat` — so nothing had set an origin for it. And the ending that
    // needs one is exactly the ack-less ending this path exists for: a run that
    // finishes between its ack packet being lost and its socket's `disconnect`
    // landing is already out of `activeRuns`, so the resume reports `active: 0`
    // with an EMPTY `finished` and no id anywhere.
    //
    // Nothing then settled and nothing reloaded: the answer sat on disk and the
    // page never went and got it.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    // Inherited, and uniquely identified — so the pane can claim it.
    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A'] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    await waitFor(() => expect(view.result.current.escalations.map((e) => e.requestId)).toEqual(['e1']));

    vi.mocked(getMessages).mockClear();
    // The reported shape: nothing running, and nothing named.
    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    await waitFor(() => expect(view.result.current.escalations, 'the inherited run is settled').toEqual([]));
    expect(vi.mocked(getMessages).mock.calls.map((c) => c[0]), 'and its answer is fetched').toEqual(['convo-A']);
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations.map((e) => e.requestId), 'B is untouched').toEqual(['e2']);
  });

  it('does not let an inherited run overwrite the origin of one this pane started', async () => {
    // The `??=` rather than `=`, and the reason for it. A pane that started its
    // own run already knows whose it is; a reconnect arriving after the user
    // moved to another chat would otherwise replace A's origin with B and
    // re-create, through this path, the bug the origin exists to fix.
    const { fake, view } = twoParked('convo-A');
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    act(() => { view.result.current.setConversationId('convo-B'); });
    act(() => { fake.fire('run:resumed', { active: 1 }); });
    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    expect(view.result.current.escalations.map((e) => e.requestId), 'B keeps its section').toEqual(['e2']);
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'and A, whose run ended, is settled').toEqual([]);
  });

  it('takes the origin from the run the resume NAMED, not the chat on screen', async () => {
    // Start A, move to B, reload. The replacement page has B on screen and A on
    // the wire, and `active_conversations` is the only thing here that knows
    // it. Reading the pane first was the same mistake the origin exists to fix,
    // one level in: the fresh mount would record B and then settle B — and
    // reload B — for a run in A.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-B'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A'] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    await waitFor(() => expect(view.result.current.escalations.map((e) => e.requestId)).toEqual(['e2']));

    vi.mocked(getMessages).mockClear();
    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    // And NOT reloaded, which is the two fixes meeting. Settling A's gates is
    // right; pulling A's transcript into a pane showing B would be the yank the
    // adoption guard exists to stop. A's answer is fetched when the user goes
    // back to it — the sibling test above covers the case where the pane IS
    // showing the run that ended, and there the reload does happen.
    expect(vi.mocked(getMessages), 'B\'s transcript is not replaced').not.toHaveBeenCalled();
    expect(view.result.current.escalations.map((e) => e.requestId), 'B is on screen and untouched').toEqual(['e2']);
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'and A is what gets settled').toEqual([]);
  });

  it('settles every run the resume named, not whichever one it picked', async () => {
    // This assertion used to be the weaker one — that several concurrent runs
    // meant claiming NOTHING, on the reasoning that settling the wrong
    // conversation beats settling none. That was a false choice: the report
    // that ends them carries no id precisely because it ends them ALL, so
    // keeping every named origin settles exactly the runs this pane is
    // answerable for and guesses about none of them.
    //
    // Picking one was the actual harm. The ack-less ending clears the shared
    // busy and ack-lost state whichever conversation it chose, so the runs it
    // did not choose were left holding approvals, questionnaires and parked
    // sections with nothing that would ever come back for them.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A', 'convo-B'] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'A is settled').toEqual([]);
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations, 'and so is B, which used to be left behind').toEqual([]);
  });

  it('leaves no origin behind when the send is refused before it goes out', async () => {
    // The origin used to be recorded at the top of `runChat`, before the
    // authoritative frame-size check. A send that check rejects emits nothing
    // and will never end — but it left this pane's conversation sitting in the
    // origin, so the next run INHERITED through a reconnect found it occupied
    // and an ack-less ending settled the conversation of a send that never
    // happened, while the run that really ended went unreconciled.
    //
    // A payload of backslashes is the case the two checks exist to separate:
    // the raw text is under the limit and its JSON encoding is not.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-X'));

    act(() => { void view.result.current.send({ prompt: '\\'.repeat(1_000_000) }); });
    expect(fake.sent.filter((m) => m.event === 'chat:run'), 'nothing went out').toEqual([]);
    expect(view.result.current.error, 'and the user was told why').toBeTruthy();

    // Now a run arrives that this pane did not start.
    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A'] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-X', requestId: 'ex', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    expect(
      view.result.current.escalations.map((e) => e.requestId),
      'the refused send did not settle the chat it was typed in',
    ).toEqual(['ex']);
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'the inherited run is what ended').toEqual([]);
  });

  it('keeps the other resumed runs alive when one of them ends by name', async () => {
    // A KEYED ending names one run; the no-id report ends every run this pane
    // carries, which is why it has no id to give. Treating them alike wiped the
    // whole origin set for a single `session:complete` — so the sibling lost
    // its origin, and then its OWN terminal event was refused by the ack-lost
    // guard that had just been cleared on its behalf. Its gates and its answer
    // were never reconciled, and the composer was free to start another run on
    // top of a live one.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A', 'convo-B'] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });

    // A ends by name. B is still running.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-A' }); });

    expect(view.result.current.busy, 'the pane is still carrying B').toBe(true);
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'A is settled').toEqual([]);
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations.map((e) => e.requestId), 'B is untouched').toEqual(['e2']);

    // And B's own ending is still heard, rather than refused by a flag cleared
    // on A's behalf.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-B' }); });
    expect(view.result.current.escalations, 'B is settled by its own event').toEqual([]);
    expect(view.result.current.busy, 'and only now is the composer free').toBe(false);
  });

  it('retires a finished run even while another is still active', async () => {
    // A resume reports BOTH: `active` names what is still running, `finished`
    // names what ended during the gap, and a pane carrying two runs easily gets
    // one of each. The active branch returned past the finished list — which
    // was survivable until the shared state started being released only when
    // the LAST origin goes. Then it is permanent: the survivor's ending removes
    // only itself, the set never empties, and `busy` sticks for the life of the
    // page.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A', 'convo-B'] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-B', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });

    // A finished in the gap; B is still going.
    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-B'], finished: [{ conversationId: 'convo-A' }] }); });

    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'A is settled by the report that named it').toEqual([]);
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.escalations.map((e) => e.requestId), 'B is untouched').toEqual(['e2']);
    expect(view.result.current.busy, 'and the pane is still carrying B').toBe(true);

    // The crux: B ending must now actually free the composer.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-B' }); });
    expect(view.result.current.busy, 'the last one out frees it').toBe(false);
  });

  it('streams a run\'s tokens into its own transcript and no other', async () => {
    // `stream:token` read no conversation at all, so with two runs resumed
    // together the second one's output appended to the bubble the first was
    // streaming into — somebody else's answer growing in the transcript on
    // screen.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A', 'convo-B'] }); });
    act(() => { fake.fire('stream:token', { conversationId: 'convo-A', text: 'mine' }); });
    act(() => { fake.fire('stream:token', { conversationId: 'convo-B', text: ' AND THEIRS' }); });

    const streaming = view.result.current.messages.filter((m) => m.streaming);
    expect(streaming.map((m) => m.content), 'only this chat\'s tokens').toEqual(['mine']);
  });

  it('takes down the context dialog of the run that ended, and only that one', async () => {
    // The last blocking gate that could not say whose question it was. Left up
    // after its run ended, answering it emitted a decision the sibling still
    // waiting at ITS context gate would take as its own — so a "no" to a
    // finished run compacted a live one.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['convo-A', 'convo-B'] }); });
    act(() => { fake.fire('context:approval-required', { conversationId: 'convo-A', inputTokens: 900_000 }); });
    // Filtered on read like every other gate, so a blank pane showing no
    // conversation is shown nobody's dialog. Open A to see A's.
    expect(view.result.current.contextApproval, 'not while the pane shows nothing').toBeNull();
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.contextApproval, 'A is asking').toBeTruthy();

    act(() => { fake.fire('session:complete', { conversationId: 'convo-A' }); });
    expect(view.result.current.contextApproval, 'and it goes when A does').toBeNull();

    // B's own question survives its sibling's ending, and is answered by name —
    // from B's own chat, since the dialog you answer is the one you are shown.
    act(() => { fake.fire('context:approval-required', { conversationId: 'convo-B', inputTokens: 900_000 }); });
    expect(view.result.current.contextApproval, 'not visible from A').toBeNull();
    act(() => { view.result.current.setConversationId('convo-B'); });
    expect(view.result.current.contextApproval, 'B is still asking').toBeTruthy();
    act(() => { view.result.current.resolveContextApproval(false); });
    expect(fake.sent.filter((m) => m.event === 'context:decision')).toEqual([
      { event: 'context:decision', payload: { approved: false, conversationId: 'convo-B' } },
    ]);
  });

  it('stays busy for a live run it cannot name', async () => {
    // `active_conversations` is NOT the whole of `active`: the server drops
    // runs whose conversation id is not known yet, which on a reloaded first
    // turn is exactly the run being recovered. So the origin set can be empty
    // while a run is genuinely live — and "the set is empty" is what releases
    // the shared state. Processing the finished sibling then freed the composer
    // over a run that was still going, whose own terminal event the cleared
    // ack-lost flag would have discarded.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    // One live run the server could not name, plus one that ended in the gap.
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: [], finished: [{ conversationId: 'convo-A' }] });
    });

    expect(view.result.current.busy, 'the unnamed run is still running').toBe(true);

    // And it is still heard from when it finally names itself.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-live' }); });
    expect(view.result.current.busy, 'only now is the composer free').toBe(false);
  });

  it('does not wipe a live unnamed run\'s answer when a sibling finishes', async () => {
    // The sharper half of the same fault, and the one a busy flag cannot show.
    // `finishWithoutAck` releases the STREAMING BUBBLE along with the rest of
    // the shared state — so a resume carrying a live run it cannot name plus a
    // finished sibling took the live run's answer off screen mid-stream, while
    // the run went on producing it.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    // A live run with no id of its own, streaming into the blank pane — the
    // first-turn exception exists precisely for this.
    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: [] }); });
    act(() => { fake.fire('stream:token', { text: 'half an answer' }); });
    expect(view.result.current.messages.map((m) => m.content)).toEqual(['half an answer']);

    // A sibling that ended during the gap is reported alongside it.
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: [], finished: [{ conversationId: 'convo-A' }] });
    });

    expect(
      view.result.current.messages.map((m) => m.content),
      'the live run keeps the answer it is still writing',
    ).toEqual(['half an answer']);
  });

  it('drops tokens when it deliberately refused to adopt any conversation', async () => {
    // The first-turn exception lets tokens through before this pane knows its
    // id — the server tags events with an id the ack has not delivered yet. But
    // `run:resumed` creates the OTHER no-id state on purpose: several runs came
    // back and the pane claimed none of them. Accepting everything there
    // concatenated two runs' answers into one buffer and one blank transcript.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['convo-A', 'convo-B'] }); });
    expect(view.result.current.conversationId, 'claimed nothing, by design').toBeUndefined();

    act(() => { fake.fire('stream:token', { conversationId: 'convo-A', text: 'from A' }); });
    act(() => { fake.fire('stream:token', { conversationId: 'convo-B', text: ' and from B' }); });

    expect(view.result.current.messages, 'neither run wrote into the blank pane').toEqual([]);
  });

  it('does not put a background run\'s failure in front of the chat on screen', async () => {
    // Every other event in this hook is filtered by conversation, and an error
    // banner is the most conspicuous thing it has. A resume reporting a failed
    // background run put its message in front of somebody watching a different
    // run succeed — and with several finished entries, whichever was processed
    // last simply won.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-B'));

    act(() => {
      fake.fire('run:resumed', {
        active: 1,
        active_conversations: ['convo-B'],
        finished: [{ conversationId: 'convo-A', error: 'the background run failed' }],
      });
    });

    expect(view.result.current.error, 'not this chat\'s failure to report').toBeNull();
    // Settled all the same — the banner is the only thing that is scoped.
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'A is still cleaned up').toEqual([]);
  });

  it('does not let a live background failure replace the banner of the run on screen', async () => {
    // The resume's `finished` list got this rule and the LIVE terminal path did
    // not — so a background run failing while both were still going replaced
    // the banner of the run the user was actually watching.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-B'));

    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['convo-A', 'convo-B'] }); });
    act(() => { fake.fire('session:error', { conversationId: 'convo-A', error: 'the background run failed' }); });

    expect(view.result.current.error, 'not this chat\'s failure to report').toBeNull();
    expect(view.result.current.busy, 'and B is still going').toBe(true);
    // Settled all the same — only the banner is scoped.
    act(() => { view.result.current.setConversationId('convo-A'); });
    expect(view.result.current.escalations, 'A is cleaned up').toEqual([]);
  });

  it('forgets a run the resume no longer reports as live', async () => {
    // A run can end between the transport dying and the server processing
    // `disconnect`: it leaves `activeRuns` before either list is built, so it
    // appears in NEITHER `active_conversations` nor `finished`. Keeping the
    // previous origin set whenever it was non-empty left it there forever — the
    // sibling's ending removed only the sibling, the set never emptied, and the
    // composer stayed busy until a reload.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['convo-A', 'convo-B'] }); });
    expect(view.result.current.busy).toBe(true);

    // Reconnect. A is simply gone — not active, not finished.
    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-B'] }); });

    // B's own ending must now free the composer, with nothing left behind.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-B' }); });
    expect(view.result.current.busy, 'the last one out frees it').toBe(false);
  });

  it('adopts nothing when several runs ended and the pane has no conversation', async () => {
    // Settling every run is a fact; deciding which transcript to SHOW is still
    // a guess, and the pane refuses it for the same reason `active_conversations`
    // refuses to adopt one of several.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { fake.fire('run:resumed', { active: 1, active_conversations: ['convo-A', 'convo-B'] }); });
    vi.mocked(getMessages).mockClear();
    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    expect(view.result.current.conversationId, 'no chat was picked for the pane').toBeUndefined();
    expect(vi.mocked(getMessages), 'and no transcript was loaded into it').not.toHaveBeenCalled();
  });

  it('does not pull a run\'s transcript into the chat the user moved to', async () => {
    // `finishWithoutAck` adopts as well as settles, and those are two
    // questions. Now that the ending names the run rather than the pane,
    // adopting unconditionally would be the mirror bug: A ending would drag
    // this pane back out of B.
    const { fake, view } = twoParked('convo-A');
    await waitFor(() => expect(view.result.current.escalations).toHaveLength(1));

    // `session:complete` only finalises once the ack is known lost, and
    // `run:resumed` with a live run is what says so. Without this the handler
    // returns immediately and the test asserts nothing — which is how it first
    // passed with the fix reverted.
    act(() => { fake.fire('run:resumed', { active: 1 }); });
    act(() => { view.result.current.setConversationId('convo-B'); });
    act(() => { fake.fire('session:complete', { conversationId: 'convo-A' }); });

    expect(view.result.current.conversationId, 'still where the user put it').toBe('convo-B');
    expect(view.result.current.escalations.map((e) => e.requestId), 'and B keeps its section').toEqual(['e2']);
  });

  it('streams only the run this pane is showing, not its sibling on the same chat', async () => {
    // Conversation scoping was right between chats and blind within one. Two
    // runs on the same conversation both passed the token filter, so their
    // answers were appended to the single streaming bubble a token at a time
    // and the user watched two replies interleave into one.
    //
    // Dropped rather than buffered, on the rule this handler already follows
    // for another chat's tokens: the pane renders ONE transcript, so a second
    // run's output has nowhere to go in it.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => { void view.result.current.send({ prompt: 'refactor the parser' }); });
    const mine = (fake.sent.find((m) => m.event === 'chat:run')?.payload as Record<string, unknown>)['runId'] as string;
    expect(typeof mine, 'the run went out named').toBe('string');

    act(() => {
      fake.fire('stream:token', { conversationId: 'convo-A', runId: mine, text: 'mine ' });
      fake.fire('stream:token', { conversationId: 'convo-A', runId: 'some-other-run', text: 'THEIRS ' });
      fake.fire('stream:token', { conversationId: 'convo-A', runId: mine, text: 'again' });
    });

    const streamed = view.result.current.messages.filter((m) => m.streaming).map((m) => m.content).join('');
    expect(streamed, 'one answer, not two spliced together').toBe('mine again');
  });

  it('answers the context gate of one run without answering its sibling\'s', async () => {
    // Two runs in one conversation both register a decision handler on the
    // shared socket, and a conversation-addressed answer satisfied both — one
    // Approve resolved two gates, compacting a run nobody had said yes to. The
    // client made it unanswerable as well as ambiguous: the prompts were
    // collapsed by conversation before anyone saw the second one.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('context:approval-required', {
        conversationId: 'convo-A', runId: 'run-1', inputTokens: 400_000, estChunks: 7,
      });
      fake.fire('context:approval-required', {
        conversationId: 'convo-A', runId: 'run-2', inputTokens: 900_000, estChunks: 12,
      });
    });

    // TWO questions, where the conversation key kept only the first.
    expect(view.result.current.contextApproval?.runId, 'the first is asked first').toBe('run-1');

    act(() => { view.result.current.resolveContextApproval(true); });

    const decisions = fake.sent.filter((m) => m.event === 'context:decision').map((m) => m.payload as Record<string, unknown>);
    expect(decisions, 'one decision went out').toHaveLength(1);
    expect(decisions[0]?.['runId'], 'and it names the run it answers').toBe('run-1');
    expect(view.result.current.contextApproval?.runId, 'the sibling is still asking').toBe('run-2');
  });

  it('takes the exact live set from a resume that names every run', async () => {
    // `active_conversations` drops runs whose conversation is unknown, so a
    // client had to infer the difference from `active` — and could not tell an
    // empty list from nothing to say. A previous resume naming A beside an
    // unnamed B, with A gone by the next reconnect, reports `active: 1` and
    // names nobody: A stayed in the map, the unnamed count came out zero, and
    // B's own ending discharged neither. The composer was disabled for the life
    // of the page.
    //
    // `active_runs` is one entry per run, so there is nothing left to infer and
    // an empty list is a statement.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    // A named, B not.
    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }, { runId: 'run-b' }],
        finished: [],
      });
    });
    expect(view.result.current.busy, 'two runs are live').toBe(true);

    // A is gone by the next reconnect, and the server can name nobody.
    act(() => {
      fake.fire('run:resumed', { active: 1, active_conversations: [], active_runs: [{ runId: 'run-b' }], finished: [] });
    });

    // B ends by name. With A stranded in the map this could never free the pane.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-B' }); });

    expect(view.result.current.busy, 'the run that ended is the run that was counted').toBe(false);
  });

  it('stays busy when one of two runs on a conversation finishes during the gap', async () => {
    // A regression the run id introduced. `active_runs` is active-only and
    // authoritative, so it was used to rebuild the origins wholesale — and then
    // the separate `finished` list was handed to `finishWithoutAck` anyway.
    // The two name CONVERSATIONS, so with A finished and B live on the same
    // one, A's entry removed B's: the pane declared itself idle, cleared the
    // lost-ack flag that was B's only remaining way to end, and freed the
    // composer to start another run on top of one still writing its answer.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 1,
        active_conversations: ['convo-A'],
        // B is live on convo-A; A finished during the gap, on the same chat.
        active_runs: [{ runId: 'run-b', conversationId: 'convo-A' }],
        finished: [{ conversationId: 'convo-A' }],
      });
    });

    expect(view.result.current.busy, 'B is still running').toBe(true);

    // And B's own ending is still the thing that frees the pane.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-A' }); });
    expect(view.result.current.busy, 'the live run ended it').toBe(false);
  });

  it('drops tokens it cannot attribute rather than interleaving them', async () => {
    // The run filter was one slot that emptied whenever it could not pick — and
    // empty meant "no run filter", so it fell straight back to the conversation
    // address that matches both runs. It degraded OPEN in precisely the
    // multi-run case it was written for, and the interleaved bubble came back.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    // Two runs, same conversation, neither distinguishable as "the one shown".
    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A', 'convo-A'],
        active_runs: [{ runId: 'run-1', conversationId: 'convo-A' }, { runId: 'run-2', conversationId: 'convo-A' }],
        finished: [],
      });
    });

    act(() => {
      fake.fire('stream:token', { conversationId: 'convo-A', runId: 'run-1', text: 'one ' });
      fake.fire('stream:token', { conversationId: 'convo-A', runId: 'run-2', text: 'two ' });
    });

    expect(
      view.result.current.messages.filter((m) => m.streaming),
      'neither answer is written, rather than both spliced together',
    ).toEqual([]);
  });

  it('names every run it is showing when Stop is pressed', async () => {
    // Falling back to the conversation when the pane could not pick a single
    // run was the same hole through the other door: the fallback is the address
    // that matches BOTH runs, so the server's conversation loop aborted the
    // sibling exactly as it had before the run id existed. One Stop button in
    // one chat honestly means all of that chat's runs — so it says so, by name.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A', 'convo-A'],
        active_runs: [{ runId: 'run-1', conversationId: 'convo-A' }, { runId: 'run-2', conversationId: 'convo-A' }],
        finished: [],
      });
    });
    act(() => { view.result.current.stop(); });

    const stop = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stop[0]?.['runIds'], 'both runs named, none left to a loose address').toEqual(['run-1', 'run-2']);
  });

  it('names the run in this chat when another chat is also running', async () => {
    // The first version asked for exactly one run IN TOTAL, which was needlessly
    // blind: two runs in DIFFERENT chats left the pane unable to name either, so
    // it fell back to the conversation for a case it could have answered
    // exactly. Narrowing by conversation first makes the ambiguous case rare.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A', 'convo-B'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }, { runId: 'run-b', conversationId: 'convo-B' }],
        finished: [],
      });
    });
    act(() => { view.result.current.stop(); });

    const stop = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stop[0]?.['runIds'], 'only this chat\'s run').toEqual(['run-a']);

    // And its tokens still stream, because one candidate is not ambiguous.
    act(() => { fake.fire('stream:token', { conversationId: 'convo-A', runId: 'run-a', text: 'mine' }); });
    expect(
      view.result.current.messages.filter((m) => m.streaming).map((m) => m.content),
      'a run this pane can name still streams',
    ).toEqual(['mine']);
  });

  it('does not put an unattributable run on this pane\'s Stop button', async () => {
    // The candidate filter admitted runs the server could not place, on the
    // grounds that a first-turn run has no conversation yet. That pulled
    // STRANGERS in: with this pane's run for A beside somebody's unattributed
    // run B, both became candidates — and Stop names every candidate, exactly,
    // by id. Pressing Stop in A therefore aborted B. That is worse than the
    // loose address it replaced, because a conversation filter would never have
    // matched B at all.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }, { runId: 'run-b' }],
        finished: [],
      });
    });
    act(() => { view.result.current.stop(); });

    const stop = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stop[0]?.['runIds'], 'only the run this pane can actually claim').toEqual(['run-a']);

    // And the stranger is still CARRIED — being carried and being shown are
    // different questions, so the pane stays busy for work it cannot claim.
    expect(view.result.current.busy, 'still busy for both').toBe(true);
  });

  it('claims nothing on a blank pane with several runs to choose from', async () => {
    // `!mine` short-circuited the whole filter, which made a blank pane the
    // owner of every live run on the connection — so its Stop named all of them.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A', 'convo-B'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }, { runId: 'run-b', conversationId: 'convo-B' }],
        finished: [],
      });
    });
    act(() => { view.result.current.stop(); });

    const stop = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stop[0]?.['runIds'], 'a blank pane owns no run it cannot pick').toBeUndefined();
  });

  it('keeps a sibling\'s context question when one run compacts', async () => {
    // `context:approval-closed` was made run-aware and this sibling was not.
    // The transport stamps `runId` on every event a run emits, so this one has
    // always carried what it needed. Filtered by conversation, approving run-1
    // removed run-2's still-live question — and run-2 stayed blocked until its
    // own 120s gate timed out and proceeded on its own, billing a compaction
    // nobody agreed to.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('context:approval-required', { conversationId: 'convo-A', runId: 'run-1', estChunks: 7 });
      fake.fire('context:approval-required', { conversationId: 'convo-A', runId: 'run-2', estChunks: 12 });
    });
    act(() => { view.result.current.resolveContextApproval(true); });

    // run-1 compacts. run-2 has not been answered at all.
    act(() => { fake.fire('context:compacted', { conversationId: 'convo-A', runId: 'run-1', kind: 'input', chunks: 7 }); });

    expect(
      view.result.current.contextApprovals.map((a) => a.runId),
      'the sibling is still asking',
    ).toEqual(['run-2']);
  });

  it('shows every waiting context question, not just the first', async () => {
    // Each run's server-side gate starts its own 120-second timer when it asks,
    // and that gate resolves TRUE on timeout. A question queued behind a sibling
    // therefore had its deadline running while nobody could see it, and a billed
    // compaction proceeded on a confirmation that was never shown.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('context:approval-required', { conversationId: 'convo-A', runId: 'run-1', estChunks: 7 });
      fake.fire('context:approval-required', { conversationId: 'convo-A', runId: 'run-2', estChunks: 12 });
    });

    expect(
      view.result.current.contextApprovals.map((a) => a.runId),
      'both are surfaced, because both are expiring',
    ).toEqual(['run-1', 'run-2']);

    // And either can be answered directly, rather than only the one in front.
    act(() => { view.result.current.resolveContextApproval(false, view.result.current.contextApprovals[1]); });
    const decisions = fake.sent.filter((m) => m.event === 'context:decision').map((m) => m.payload as Record<string, unknown>);
    expect(decisions[0]?.['runId'], 'the one that was answered').toBe('run-2');
    expect(view.result.current.contextApprovals.map((a) => a.runId), 'the other still stands').toEqual(['run-1']);
  });

  it('follows the pane when the user navigates, in both directions', async () => {
    // The candidate list used to be the ANSWER, computed at `run:resumed`
    // against whatever conversation was on screen then — and
    // `selectConversation` moves the pane without recomputing it. So after
    // resuming A and B on A's pane and walking to B, the stored answer still
    // said A: Stop sent A's run id alongside B's conversation, the server gives
    // run ids precedence, and it aborted the run the user had just walked away
    // from while B carried on.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A', 'convo-B'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }, { runId: 'run-b', conversationId: 'convo-B' }],
        finished: [],
      });
    });

    act(() => { view.result.current.setConversationId('convo-B'); });
    act(() => { view.result.current.stop(); });

    const first = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(first[0]?.['runIds'], 'Stop in B means B').toEqual(['run-b']);

    // AND BACK. Deriving on read rather than clearing on navigation is what
    // keeps A addressable when the user returns to it — clearing forever would
    // have fixed the bug by losing the feature.
    act(() => { view.result.current.setConversationId('convo-A'); });
    act(() => { view.result.current.stop(); });

    const second = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(second[1]?.['runIds'], 'and going back makes A addressable again').toEqual(['run-a']);
  });

  it('streams the run belonging to the chat the user navigated to', async () => {
    // The mirror of the same staleness, and the one a Stop test would miss:
    // `onToken` consults the run filter BEFORE conversation scoping, so a
    // candidate list left pointing at A dropped B's own tokens as belonging to
    // some other run — on the screen showing B.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-A', 'convo-B'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }, { runId: 'run-b', conversationId: 'convo-B' }],
        finished: [],
      });
    });
    act(() => { view.result.current.setConversationId('convo-B'); });
    act(() => { fake.fire('stream:token', { conversationId: 'convo-B', runId: 'run-b', text: 'B is writing' }); });

    expect(
      view.result.current.messages.filter((m) => m.streaming).map((m) => m.content),
      'the chat on screen streams its own run',
    ).toEqual(['B is writing']);
  });

  it('names nothing when the user navigates to a chat with no run of its own', async () => {
    // `busy` is global to the pane, so a chat with nothing running can still
    // render a Stop button while another conversation's run keeps it busy.
    // Pressing it must not reach for whatever was last addressable.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => {
      fake.fire('run:resumed', {
        active: 1,
        active_conversations: ['convo-A'],
        active_runs: [{ runId: 'run-a', conversationId: 'convo-A' }],
        finished: [],
      });
    });
    act(() => { view.result.current.setConversationId('convo-quiet'); });
    act(() => { view.result.current.stop(); });

    const stop = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stop[0]?.['runIds'], 'a quiet chat speaks for no run').toBeUndefined();
    expect(stop[0]?.['conversationId'], 'and says which chat it meant').toBe('convo-quiet');
  });

  it('still lets a blank pane stop the run it started itself', async () => {
    // A first turn has no conversation on either side, so `mine` is the only
    // thing separating this pane's run from a stranger's. Deriving purely from
    // the conversation would have made a blank pane refuse to stop its own work.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general'));

    act(() => { void view.result.current.send({ prompt: 'refactor the parser' }); });
    const started = (fake.sent.find((m) => m.event === 'chat:run')?.payload as Record<string, unknown>)['runId'];

    // A background run exists too, so "exactly one live run" cannot be the rule.
    act(() => {
      fake.fire('run:resumed', {
        active: 2,
        active_conversations: ['convo-elsewhere'],
        active_runs: [{ runId: started as string }, { runId: 'run-stranger', conversationId: 'convo-elsewhere' }],
        finished: [],
      });
    });
    act(() => { view.result.current.stop(); });

    const stop = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stop[0]?.['runIds'], 'its own run, not the stranger\'s').toEqual([started]);
  });

  it('keeps a conversation\'s gates up while a second run on it is still going', async () => {
    // `runOriginsRef` was a SET, and two runs can share one conversation:
    // nothing on the server enforces one run per conversation, and
    // `active_conversations` is built by mapping over the runs, so it lists the
    // same id twice. A set could not tell the second from the first, so the
    // first to end took the id out and settled the conversation — the sibling's
    // questionnaires and parked sections vanished with no decision ever sent,
    // and it stayed blocked until the server timed it out.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    // TWO runs, one conversation. This is what the server reports for it.
    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['convo-A', 'convo-A'], finished: [] }); });
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e2', sectionId: 's2', issues: [], timeoutMs: 300_000,
      });
    });
    expect(view.result.current.escalations.map((e) => e.requestId)).toEqual(['e1', 'e2']);

    // One of them finishes. The other is still running on the same chat.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-A' }); });

    expect(
      view.result.current.escalations.map((e) => e.requestId),
      'the surviving run keeps both — nothing says which section was whose',
    ).toEqual(['e1', 'e2']);
    expect(view.result.current.busy, 'and the pane is still carrying a run').toBe(true);

    // And when the second one ends, the conversation really is settled.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-A' }); });
    expect(view.result.current.escalations, 'the last one out settles it').toEqual([]);
    expect(view.result.current.busy, 'and frees the composer').toBe(false);
  });

  it('does not put its own name on a run the resume never named', async () => {
    // An older server sends no `active_conversations`, and there used to be a
    // fallback here: record the pane's own conversation as the origin of
    // whatever is running, on the grounds that it is the only id available. It
    // is available, but it is not an ANSWER — a pane sitting on A while the
    // server carries a background run for B recorded B's run under A's name.
    //
    // `unnamedRunsRef` already covers this properly: a run nobody named is
    // counted rather than attributed, the pane stays busy on the strength of
    // the count, and the run's own terminal event — which does carry an id —
    // discharges it.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));
    act(() => {
      fake.fire('escalation:decision-required', {
        conversationId: 'convo-A', requestId: 'e1', sectionId: 's1', issues: [], timeoutMs: 300_000,
      });
    });

    // A run is going and the report does not say whose.
    act(() => { fake.fire('run:resumed', { active: 1, finished: [] }); });
    expect(view.result.current.busy, 'something is running').toBe(true);

    // It was B's, and it ends by name.
    act(() => { fake.fire('session:complete', { conversationId: 'convo-B' }); });

    expect(view.result.current.busy, 'the run that ended is the run that was counted').toBe(false);
    expect(view.result.current.escalations.map((e) => e.requestId), 'and A was never involved').toEqual(['e1']);
  });

  it('ends every run a resume reports finished, not the first of them', async () => {
    // The `active: 0` branch picked ONE entry — the first carrying an error, or
    // failing that the first of them — and a pane carrying two runs gets two
    // entries as easily as one. The chosen one was removed from the origins and
    // the other left standing, so the last-one-out release never fired and the
    // composer stayed disabled for the life of the page.
    //
    // Picking also bypassed `showsErrorFor`: preferring the entry WITH an error
    // made "a background run's failure in front of somebody watching a
    // different run" the likely outcome rather than the unlucky one.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => { fake.fire('run:resumed', { active: 2, active_conversations: ['convo-A', 'convo-B'], finished: [] }); });
    expect(view.result.current.busy, 'carrying two runs').toBe(true);

    act(() => {
      fake.fire('run:resumed', {
        active: 0,
        finished: [{ conversationId: 'convo-A' }, { conversationId: 'convo-B', error: 'B ran out of budget' }],
      });
    });

    expect(view.result.current.error, 'B\'s failure stayed in B').toBeNull();
    expect(view.result.current.busy, 'and both of them ended, so the composer is free').toBe(false);
    // The ending reloads a transcript; let it land inside `act` rather than
    // after the test has returned.
    await act(async () => { await Promise.resolve(); });
  });

  it('releases the composer when the resume names nothing at all', async () => {
    // The other half of that branch, and the one no id can reach: a run the
    // server never named is carried as a COUNT, so no keyed ending will ever
    // discharge it. `active: 0` says it is over; without an unkeyed ending to
    // say so too, the count stood and the composer stayed disabled.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));

    act(() => { fake.fire('run:resumed', { active: 1, finished: [] }); });
    expect(view.result.current.busy, 'a run nobody named is still a run').toBe(true);

    act(() => { fake.fire('run:resumed', { active: 0, finished: [] }); });

    expect(view.result.current.busy, 'and it is over when the server says so').toBe(false);
  });

  it('stops the run in the chat the button was pressed in', async () => {
    // One socket carries several runs, and `chat:stop` said nothing about which
    // one. The server aborted them all: a Stop pressed in this chat killed a
    // background run in another, which then acked with its partial output as
    // though that were the answer.
    const fake = fakeSocket();
    const view = renderHook(() => useChatSession(fake.socket, [], 'general', undefined, 'convo-A'));
    act(() => { void view.result.current.send({ prompt: 'refactor the parser' }); });
    expect(view.result.current.busy).toBe(true);

    act(() => { view.result.current.stop(); });

    const stops = fake.sent.filter((m) => m.event === 'chat:stop').map((m) => m.payload as Record<string, unknown>);
    expect(stops, 'one Stop went out').toHaveLength(1);
    // THE RUN, which is the address that distinguishes two runs in one chat.
    // Matched against the id that actually went out with `chat:run`, so this
    // pins that Stop names the run this pane started rather than merely that
    // some id is present.
    const started = fake.sent.find((m) => m.event === 'chat:run')?.payload as Record<string, unknown>;
    expect(stops[0]?.['runIds'], 'Stop names the run this pane started').toEqual([started?.['runId']]);
    expect(typeof started?.['runId'], 'and that run was named when it was sent').toBe('string');
    // And the conversation still goes, for a server that predates the run id.
    expect(stops[0]?.['conversationId'], 'the older address is still sent').toBe('convo-A');
  });
});
