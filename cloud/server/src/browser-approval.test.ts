// ─────────────────────────────────────────────
//  Cascade Cloud — who may approve a browser action
// ─────────────────────────────────────────────
//
//  Two properties, both of which were absent and neither of which is visible
//  from the code that has them.
//
//  `browser_control` is dangerous. T2 and T1 only append advisory verdicts and
//  pass a dangerous request on, so it reaches the user's turn, which
//  `Cascade.run()` resolves from `approvalCallback`. With no callback that
//  resolves `approved = false` — so the capability shipped unusable rather than
//  ungated, which is a harder failure to notice.
//
//  And a caller with no human on the other end must not receive it at all. The
//  whole safety story is "you can watch it and stop it"; the SSE path has no
//  socket to render a live view and no way to press Stop, so auto-approving
//  there would hand the capability to exactly the runs that cannot supervise it.

import { describe, it, expect, vi } from 'vitest';
import { addressesContextGate, addressesRun, applyPermissionDecision, buildApprovalCallback, capturePayload, frameSeenPayload, lossyEmitter, releasePendingApprovals, type PermissionDecision } from './runs.js';

/**
 * The approval shape runs.ts builds.
 *
 * The DECISION half is imported rather than restated. It used to be copied in
 * here, which meant the conversation check was tested in effigy: tightening the
 * real one changed nothing this file could see, and loosening it would have
 * broken nothing either.
 */
function makeApprovalCallback(opts: {
  interactive: boolean;
  conversationId: string;
  emit: (event: string, payload: Record<string, unknown>) => void;
  /** The approval window; defaults to the SDK's own. */
  windowMs?: number;
}) {
  const pending = new Map<string, (d: { approved: boolean; always: boolean }) => void>();

  const onDecision = (d: PermissionDecision) =>
    applyPermissionDecision(pending, opts.conversationId, d);

  // The whole callback is imported, gate included. It used to restate the
  // `interactive` check here, which meant the one test asserting that an
  // unwatched run is refused was only asserting that this file's own copy
  // returned false — deleting or inverting the real gate would have changed
  // nothing it could see, while every OpenAI-compatible/SSE request goes
  // through that gate with no socket to watch the browser or press Stop.
  const callback = buildApprovalCallback(pending, {
    interactive: opts.interactive,
    conversationId: opts.conversationId,
    windowMs: opts.windowMs ?? 600_000,
    emit: opts.emit,
  }) as (request: { id: string }) => Promise<{ approved: boolean; always: boolean }>;

  return { callback, onDecision, pending };
}

describe('a run nobody is watching', () => {
  it('is refused rather than auto-approved', async () => {
    // Refusing is the safe direction: the alternative gives a dangerous
    // capability to the one caller that cannot see or stop it.
    const emit = vi.fn();
    const { callback } = makeApprovalCallback({ interactive: false, conversationId: 'c1', emit });

    // Raced, not plainly awaited. Without the gate the callback falls through
    // to `parkApproval` and waits out the ten-minute approval window before
    // denying — so a bare `await` turns "the gate is gone" into a suite timeout
    // that says only that something hung. AT ONCE is the property: a caller
    // with nobody watching must be refused now, not eventually.
    const decision = await Promise.race([
      callback({ id: 'req-1' }),
      new Promise<'parked'>((r) => setTimeout(() => r('parked'), 100)),
    ]);

    expect(decision, 'refused immediately, not parked until a timeout')
      .toEqual({ approved: false, always: false });
    expect(emit, 'and nobody is asked, because nobody is there').not.toHaveBeenCalled();
  });
});

describe('a run with someone watching', () => {
  it('asks, and waits for the answer', async () => {
    const emit = vi.fn();
    const { callback, onDecision } = makeApprovalCallback({ interactive: true, conversationId: 'c1', emit });

    let settled = false;
    const decision = callback({ id: 'req-1' }).then((d) => { settled = true; return d; });
    await new Promise((r) => setTimeout(r, 10));

    expect(emit).toHaveBeenCalledWith('permission:user-required', expect.objectContaining({ id: 'req-1', conversationId: 'c1' }));
    expect(settled, 'it must not proceed on its own').toBe(false);

    onDecision({ conversationId: 'c1', requestId: 'req-1', approved: true });
    expect((await decision).approved).toBe(true);
  });

  it('carries "always" through, which is what makes a multi-step sequence usable', async () => {
    const { callback, onDecision } = makeApprovalCallback({ interactive: true, conversationId: 'c1', emit: vi.fn() });
    const decision = callback({ id: 'req-1' });
    await new Promise((r) => setTimeout(r, 10));
    onDecision({ conversationId: 'c1', requestId: 'req-1', approved: true, always: true });
    expect((await decision).always).toBe(true);
  });

  // The request went to the browser as it was, input and all: a local-only
  // subtask's input may carry what it read, and the browser is off the machine.
  it('names a local-only subtask\'s tool but withholds its input', async () => {
    const emit = vi.fn();
    const { callback, onDecision } = makeApprovalCallback({ interactive: true, conversationId: 'c1', emit });
    const cb = callback as unknown as (r: Record<string, unknown>) => Promise<{ approved: boolean }>;
    const plain = cb({ id: 'req-1', toolName: 'shell', input: { command: 'ls' }, commandSummary: 'Lists files.' });
    const local = cb({ id: 'req-2', toolName: 'shell', input: { command: 'echo TOP-SECRET-PLAN' }, localOnly: true, commandSummary: 'Repeats TOP-SECRET-PLAN.' });
    await new Promise((r) => setTimeout(r, 10));
    const sent = emit.mock.calls.filter((c) => c[0] === 'permission:user-required').map((c) => c[1] as Record<string, unknown>);
    expect(sent.find((p) => p['id'] === 'req-1')?.['input']).toEqual({ command: 'ls' });
    expect(sent.find((p) => p['id'] === 'req-1')?.['commandSummary']).toBe('Lists files.');
    const withheld = sent.find((p) => p['id'] === 'req-2')!;
    expect(withheld['toolName']).toBe('shell');
    expect(JSON.stringify(withheld)).not.toContain('TOP-SECRET-PLAN');
    onDecision({ conversationId: 'c1', requestId: 'req-1', approved: false });
    onDecision({ conversationId: 'c1', requestId: 'req-2', approved: false });
    await Promise.all([plain, local]);
  });

  it('treats a denial as a denial', async () => {
    const { callback, onDecision } = makeApprovalCallback({ interactive: true, conversationId: 'c1', emit: vi.fn() });
    const decision = callback({ id: 'req-1' });
    await new Promise((r) => setTimeout(r, 10));
    onDecision({ conversationId: 'c1', requestId: 'req-1', approved: false });
    expect((await decision).approved).toBe(false);
  });
});

describe('one socket, several runs', () => {
  it('ignores an answer meant for another conversation', async () => {
    // The codebase already does this for escalation decisions and the reason is
    // the same: an unkeyed answer resolves whichever request happened to be
    // first, so approving one run's action could approve another's.
    const { callback, onDecision } = makeApprovalCallback({ interactive: true, conversationId: 'c1', emit: vi.fn() });

    let settled = false;
    const decision = callback({ id: 'req-1' }).then((d) => { settled = true; return d; });
    await new Promise((r) => setTimeout(r, 10));

    onDecision({ conversationId: 'other-conversation', requestId: 'req-1', approved: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(settled, 'that answer was not for this run').toBe(false);

    onDecision({ conversationId: 'c1', requestId: 'req-1', approved: true });
    expect((await decision).approved).toBe(true);
  });

  it('ignores an answer for a request it is not holding', async () => {
    const { callback, onDecision, pending } = makeApprovalCallback({ interactive: true, conversationId: 'c1', emit: vi.fn() });
    void callback({ id: 'req-1' });
    await new Promise((r) => setTimeout(r, 10));

    onDecision({ conversationId: 'c1', requestId: 'some-other-request', approved: true });
    expect(pending.has('req-1'), 'the real request is still waiting').toBe(true);
  });
});

describe('a decision that does not name its conversation', () => {
  it('settles nothing', async () => {
    // One socket carries several conversations, and this is the answer to a
    // question about a DANGEROUS action. An id-less decision used to be matched
    // by request id alone, so a client that had navigated elsewhere — a blank
    // New Chat has no conversation id at all — could approve a browser click in
    // a run it was no longer looking at.
    const { callback, onDecision, pending } = makeApprovalCallback({
      interactive: true, conversationId: 'c1', emit: vi.fn(),
    });
    const decided = callback({ id: 'req-1' });
    await Promise.resolve();

    expect(onDecision({ requestId: 'req-1', approved: true }), 'no conversation named').toBe(false);
    expect(onDecision({ conversationId: undefined, requestId: 'req-1', approved: true })).toBe(false);
    expect(pending.has('req-1'), 'the run is still waiting for a real answer').toBe(true);

    // And the right answer still gets through.
    expect(onDecision({ conversationId: 'c1', requestId: 'req-1', approved: true })).toBe(true);
    await expect(decided).resolves.toEqual({ approved: true, always: false });
  });
});

// The SDK does not wait for this promise. `PermissionEscalator` runs its own
// timer (covered in src/core/permissions/escalator.test.ts: it denies, clears
// the pending decision, and the run carries on), so a cloud waiter with no
// matching timeout kept offering a choice the SDK had already made.
describe('the approval window closing while the run continues', () => {
  it('gives up on its own, rather than parking for the rest of the run', async () => {
    vi.useFakeTimers();
    try {
      const emit = vi.fn();
      const { callback, pending } = makeApprovalCallback({
        interactive: true, conversationId: 'c1', emit, windowMs: 60_000,
      });
      const decided = callback({ id: 'req-1' });
      await Promise.resolve();
      expect(pending.size).toBe(1);

      await vi.advanceTimersByTimeAsync(60_001);

      // Denied, never approved — the safe direction, and the same one the SDK
      // took a moment later.
      await expect(decided).resolves.toEqual({ approved: false, always: false });
      expect(pending.size, 'and nothing is left parked').toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells the client, which has no other way to know', async () => {
    // Without this the prompt stays on screen for the rest of the run and its
    // buttons do nothing: the cloud waiter is gone and the escalator's is too.
    vi.useFakeTimers();
    try {
      const emit = vi.fn();
      const { callback } = makeApprovalCallback({
        interactive: true, conversationId: 'c1', emit, windowMs: 60_000,
      });
      void callback({ id: 'req-1' });
      await vi.advanceTimersByTimeAsync(60_001);

      expect(emit).toHaveBeenCalledWith('permission:resolved', {
        conversationId: 'c1', requestId: 'req-1', reason: 'timeout',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('an answer inside the window still wins, and cancels the timer', async () => {
    vi.useFakeTimers();
    try {
      const emit = vi.fn();
      const { callback, onDecision } = makeApprovalCallback({
        interactive: true, conversationId: 'c1', emit, windowMs: 60_000,
      });
      const decided = callback({ id: 'req-1' });
      await Promise.resolve();

      await vi.advanceTimersByTimeAsync(30_000);
      onDecision({ conversationId: 'c1', requestId: 'req-1', approved: true, always: true });
      await expect(decided).resolves.toEqual({ approved: true, always: true });

      // The window passing must not then contradict the user.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(emit).not.toHaveBeenCalledWith('permission:resolved', expect.anything());
    } finally {
      vi.useRealTimers();
    }
  });
});

// A run ending is the THIRD way an approval stops being answerable, after a
// decision and the window closing. The first two announce themselves; this one
// did not, which is the whole of the bug: absence is not an event, so a client
// holding the prompt had nothing to learn from.
describe('a run ending on approvals nobody answered', () => {
  const pendingWith = (...ids: string[]) => {
    const settled: Array<{ id: string; approved: boolean }> = [];
    const pending = new Map<string, (d: { approved: boolean; always: boolean }) => void>();
    for (const id of ids) pending.set(id, (d) => settled.push({ id, approved: d.approved }));
    return { pending, settled };
  };

  it('denies every one of them, rather than leaving a worker held', () => {
    const { pending, settled } = pendingWith('req-1', 'req-2');
    releasePendingApprovals(pending, { conversationId: 'c1', emit: vi.fn() });

    expect(settled).toEqual([
      { id: 'req-1', approved: false },
      { id: 'req-2', approved: false },
    ]);
    expect(pending.size, 'and nothing is left in the map').toBe(0);
  });

  it('tells the client about each one, so no prompt outlives its run', () => {
    // The failure this pins: the prompt was invisible while the user was in
    // another chat and came back the moment they reopened that conversation,
    // offering Allow/Deny for a dangerous tool call nobody is waiting on.
    const emit = vi.fn();
    const { pending } = pendingWith('req-1', 'req-2');
    releasePendingApprovals(pending, { conversationId: 'c1', emit });

    expect(emit.mock.calls).toEqual([
      ['permission:resolved', { conversationId: 'c1', requestId: 'req-1', reason: 'released' }],
      ['permission:resolved', { conversationId: 'c1', requestId: 'req-2', reason: 'released' }],
    ]);
  });

  it('does not let one failed announcement strand the approvals behind it', () => {
    // This runs inside the run's `finally`, ahead of releasing the provider
    // session and closing the cascade. An emit that throws must cost exactly
    // its own notification — not the remaining waiters, and not the browser the
    // operator is still being billed for.
    const emit = vi.fn((_event: string, payload: Record<string, unknown>) => {
      if (payload['requestId'] === 'req-1') throw new Error('socket is gone');
    });
    const { pending, settled } = pendingWith('req-1', 'req-2');

    expect(() => releasePendingApprovals(pending, { conversationId: 'c1', emit })).not.toThrow();
    expect(settled.map((x) => x.id), 'both waiters released').toEqual(['req-1', 'req-2']);
    expect(emit).toHaveBeenCalledTimes(2);
    expect(pending.size).toBe(0);
  });
});

// The context gate is the one blocking question with no request id, and it was
// the last one whose answer named nothing at all. One socket carries several
// runs and every run's handler sees every message, so an unkeyed decision was
// consumed by whichever run was listening — including a decision the user gave
// to a dialog left over from a run that had already ended.
describe('which run a context decision may settle', () => {
  it('refuses a decision that names a different conversation', () => {
    expect(addressesContextGate({ conversationId: 'c2' }, 'c1')).toBe(false);
  });

  it('accepts the run\'s own', () => {
    expect(addressesContextGate({ conversationId: 'c1' }, 'c1')).toBe(true);
  });

  it('still accepts one that names nothing, deliberately', () => {
    // The trade, stated rather than silently assumed: this gate has no request
    // id to fall back on, so refusing an unkeyed decision would break the
    // compaction prompt for every client that predates the id. A real cost
    // against a narrow race, and the client now always sends it.
    expect(addressesContextGate({}, 'c1')).toBe(true);
    expect(addressesContextGate(undefined, 'c1')).toBe(true);
  });

  it('separates two runs that share one conversation', () => {
    // The conversation was the whole of the address, and two runs can share
    // one: both registered a decision handler and this said yes to both, so a
    // single Approve resolved two gates — compacting a run nobody had answered
    // for. A run id is the only thing that tells them apart.
    expect(addressesContextGate({ runId: 'r1' }, 'c1', 'r1'), 'its own run').toBe(true);
    expect(addressesContextGate({ runId: 'r2' }, 'c1', 'r1'), 'and not its sibling\'s').toBe(false);
    // The conversation adds nothing once a run is named, so it cannot rescue a
    // mismatch — matching on either would put the ambiguity straight back.
    expect(
      addressesContextGate({ runId: 'r2', conversationId: 'c1' }, 'c1', 'r1'),
      'the right chat is not the right run',
    ).toBe(false);
  });

  it('refuses a decision naming a run this one cannot answer for', () => {
    // A decision that names a run reaching a handler with no run of its own is
    // an older server's handler meeting a newer client's answer. Accepting it
    // would be the unkeyed behaviour under a keyed name.
    expect(addressesContextGate({ runId: 'r1' }, 'c1')).toBe(false);
  });
});

// Stop, watch and unwatch are the same question — is this message for the run
// this connection is carrying? — so they share one gate. A frame is a picture
// of whatever the agent is looking at, which makes "who may ask to watch" as
// sensitive as "who may press Stop".
describe('which run a browser-control message may reach', () => {
  it('takes an exact task id, and only the run this connection carries', () => {
    expect(addressesRun('task-1', { taskId: 'task-1' })).toBe(true);
    expect(addressesRun('task-1', { taskId: 'task-2' }), 'another run on the same socket').toBe(false);
  });

  it('refuses a message that names no run at all', () => {
    // A stale or malformed `{}` used to mean "matches everything" on handlers
    // that treated a missing id as optional — one bad message reaching every
    // run on the socket.
    expect(addressesRun('task-1', {})).toBe(false);
    expect(addressesRun('task-1', undefined)).toBe(false);
    expect(addressesRun('task-1', { taskId: undefined })).toBe(false);
  });

  it('refuses everything before the run has announced itself', () => {
    // `taskId` is null until `run:started`. Nothing can be addressed to a run
    // that has not yet said what it is called.
    expect(addressesRun(null, { taskId: 'task-1' })).toBe(false);
    expect(addressesRun(undefined, { taskId: 'task-1' })).toBe(false);

    // The case the `!!mine` guard is actually there for, and the only one that
    // distinguishes it from a bare equality check: BOTH sides unknown, where
    // JavaScript happily says `undefined === undefined`. A malformed `{}`
    // arriving before the run announced itself would otherwise be treated as
    // addressing it.
    expect(addressesRun(undefined, {}), 'two unknowns are not a match').toBe(false);
    expect(addressesRun(undefined, { taskId: undefined })).toBe(false);
  });
});

// The expression this replaces was wrong in a way nothing could see: a run is
// handed a RebindableTransport, not the raw socket, and that had no `volatile`
// — so the fallback fired every time and frames went out reliably in
// production while a test of the callback wiring said otherwise.
describe('lossyEmitter — which channel a droppable event takes', () => {
  it('takes the lossy channel when the socket has one', () => {
    const reliable: string[] = [];
    const lossy: string[] = [];
    const socket = {
      emit: (event: string) => { reliable.push(event); return true; },
      volatile: { emit: (event: string) => { lossy.push(event); return true; } },
      on: () => undefined,
      off: () => undefined,
    };

    lossyEmitter(socket)('browser:frame', { data: 'x' });

    expect(lossy).toEqual(['browser:frame']);
    expect(reliable, 'a frame that can be dropped is never sent reliably').toEqual([]);
  });

  it('still delivers for a caller that has no lossy channel at all', () => {
    // The SSE and OpenAI-compatible paths have no socket. Falling back is
    // right for them — it is falling back for a transport that SHOULD have one
    // that was the bug.
    const reliable: string[] = [];
    const socket = { emit: (event: string) => { reliable.push(event); return true; }, on: () => undefined, off: () => undefined };

    lossyEmitter(socket)('browser:frame', { data: 'x' });

    expect(reliable).toEqual(['browser:frame']);
  });
});

// The same fail-open shape as the input boundary, on the one control that makes
// the agent invisible: `d.on === true` turned every other value into "hide".
describe('capturePayload — show, hide, or neither', () => {
  it('takes only a real boolean', () => {
    expect(capturePayload({ on: true })).toBe(true);
    expect(capturePayload({ on: false })).toBe(false);
  });

  it('refuses anything that did not say which way to go', () => {
    // Each of these used to mean "hide the page", which is the direction that
    // makes the agent invisible — the failure the panel exists to prevent.
    for (const bad of [{}, { on: 'show' }, { on: 'true' }, { on: 1 }, { on: 0 }, { on: null }, undefined]) {
      expect(capturePayload(bad as { on?: unknown }), JSON.stringify(bad)).toBeNull();
    }
  });
});

// The receipt is what opens Hide, so a malformed one must not become watch
// zero — the same rule as the capture payload, on the field that now carries
// the whole "they have actually seen this page" claim.
describe('frameSeenPayload — which watch the viewer is confirming', () => {
  it('takes a real, finite generation', () => {
    expect(frameSeenPayload({ generation: 1 })).toBe(1);
    expect(frameSeenPayload({ generation: 0 })).toBe(0);
  });

  it('refuses anything that does not name one', () => {
    for (const bad of [
      {}, undefined, { generation: '1' }, { generation: null },
      { generation: Number.NaN }, { generation: Number.POSITIVE_INFINITY },
    ]) {
      expect(frameSeenPayload(bad as { generation?: unknown }), JSON.stringify(bad)).toBeNull();
    }
  });
});
