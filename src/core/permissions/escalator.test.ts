// ─────────────────────────────────────────────
//  Cascade AI — PermissionEscalator Tests
// ─────────────────────────────────────────────

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PermissionEscalator } from './escalator.js';
import type { PermissionRequest, PermissionDecision } from '../../types.js';

/** Drain the microtask queue enough for async evaluators to resolve */
function flushPromises(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeRequest(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: 'req-001',
    requestedBy: 't3-worker-1',
    parentT2Id: 't2-manager-1',
    toolName: 'file_write',
    input: { path: '/workspace/output.md' },
    isDangerous: false,
    subtaskContext: 'Write summary report',
    sectionContext: 'Generate documentation',
    ...overrides,
  };
}

function makeDecision(approved: boolean, decidedBy: 'T2' | 'T1' | 'USER' = 'T2'): PermissionDecision {
  return { requestId: 'req-001', approved, always: true, decidedBy };
}

describe('PermissionEscalator', () => {
  let escalator: PermissionEscalator;

  beforeEach(() => {
    // Advice on: these drive T2's and T1's evaluators, which by default aren't asked about a dangerous call.
    escalator = new PermissionEscalator(600_000, false, true);
  });

  // ── Safe tool auto-approve ─────────────────

  it('reviews only a command that actually needs an answer, without giving the reviewer a vote', async () => {
    const auto = new PermissionEscalator(600_000, true, false, true);
    const review = vi.fn().mockResolvedValue('Removes the build folder.');
    auto.setCommandReviewer(review);
    const asks: PermissionRequest[] = [];
    auto.on('permission:user-required', (q: PermissionRequest) => {
      asks.push(q);
      auto.resolveUserDecision(q.id, false, true);
    });
    const cmd = () => makeRequest({ toolName: 'shell', input: { command: 'rm -r build' }, isDangerous: true, risk: { level: 'risky', category: 'delete', reason: 'deletes build' } });
    expect((await auto.requestPermission({ ...cmd(), risk: { level: 'safe', reason: 'reads' } })).approved).toBe(true);
    expect(review).not.toHaveBeenCalled();
    expect((await auto.requestPermission(cmd())).approved).toBe(false);
    expect(asks[0]).toMatchObject({ commandSummary: 'Removes the build folder.', input: cmd().input, risk: cmd().risk });
    expect((await auto.requestPermission(cmd())).approved).toBe(false);
    expect(asks).toHaveLength(1);
    await auto.requestPermission({ ...cmd(), localOnly: true, forceReprompt: true });
    await auto.requestPermission(makeRequest({ toolName: 'file_delete', isDangerous: true }));
    expect(asks.slice(1).map((q) => q.commandSummary)).toEqual([undefined, undefined]);
    expect(review).toHaveBeenCalledTimes(1);
  });

  it('withdraws a pending review on cancellation and never shows a late question', async () => {
    let finish!: (summary: string) => void;
    const review = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    escalator.setCommandReviewer(review);
    const ask = vi.fn();
    escalator.on('permission:user-required', ask);
    const decision = escalator.requestPermission(makeRequest({ toolName: 'shell', isDangerous: true }));
    await flushPromises();
    expect(ask).not.toHaveBeenCalled();
    escalator.cancelAllPending();
    expect((await decision).approved).toBe(false);
    finish('Too late.');
    await flushPromises();
    expect(ask).not.toHaveBeenCalled();
  });

  it('still asks on a failed review and gives the person their full decision time', async () => {
    vi.useFakeTimers();
    try {
      const gate = new PermissionEscalator(100, true);
      gate.setCommandReviewer(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); throw new Error('offline'); });
      const ask = vi.fn();
      gate.on('permission:user-required', ask);
      const pending = gate.requestPermission(makeRequest({ toolName: 'git', isDangerous: true }));
      await vi.advanceTimersByTimeAsync(150);
      expect(ask).toHaveBeenCalledOnce();
      expect(gate.hasPendingUserDecisions()).toBe(true);
      await vi.advanceTimersByTimeAsync(100);
      expect((await pending).approved).toBe(false);
      expect(ask.mock.calls[0]![1]?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('auto-approves file_read without calling T2 or T1', async () => {
    const t2 = vi.fn().mockResolvedValue(makeDecision(true));
    const t1 = vi.fn().mockResolvedValue(makeDecision(true));
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);

    const req = makeRequest({ toolName: 'file_read', isDangerous: false });
    const decision = await escalator.requestPermission(req);

    expect(decision.approved).toBe(true);
    expect(decision.decidedBy).toBe('T2');
    expect(t2).not.toHaveBeenCalled();
    expect(t1).not.toHaveBeenCalled();
  });

  it('auto-approves git_status without calling T2 or T1', async () => {
    const t2 = vi.fn().mockResolvedValue(makeDecision(true));
    escalator.setT2Evaluator(t2 as any);

    const req = makeRequest({ toolName: 'git_status', isDangerous: false });
    const decision = await escalator.requestPermission(req);

    expect(decision.approved).toBe(true);
    expect(t2).not.toHaveBeenCalled();
  });

  // ── Session cache ──────────────────────────

  it('returns cached decision on second identical request', async () => {
    const t2 = vi.fn().mockResolvedValue(makeDecision(true, 'T2'));
    escalator.setT2Evaluator(t2 as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    await escalator.requestPermission(req);
    expect(t2).toHaveBeenCalledTimes(1);

    // Second request for same T2 + toolName should hit cache
    const second = await escalator.requestPermission({ ...req, id: 'req-002' });
    expect(t2).toHaveBeenCalledTimes(1);
    expect(second.approved).toBe(true);
    expect(second.reasoning).toContain('Cached');
  });

  // ── T2 approves ────────────────────────────

  it('T2 approves dangerous tool without escalating to T1', async () => {
    const t2 = vi.fn().mockResolvedValue(makeDecision(true, 'T2'));
    const t1 = vi.fn();
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const decision = await escalator.requestPermission(req);

    expect(decision.approved).toBe(true);
    expect(decision.decidedBy).toBe('T2');
    expect(t1).not.toHaveBeenCalled();
  });

  // ── T2 uncertain → T1 approves ────────────

  it('escalates to T1 when T2 returns null', async () => {
    const t2 = vi.fn().mockResolvedValue(null);
    const t1 = vi.fn().mockResolvedValue({
      requestId: 'req-001',
      approved: true,
      always: true,
      decidedBy: 'T1' as const,
      reasoning: 'Consistent with task goal',
    });
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const decision = await escalator.requestPermission(req);

    expect(t2).toHaveBeenCalledOnce();
    expect(t1).toHaveBeenCalledOnce();
    expect(decision.approved).toBe(true);
    expect(decision.decidedBy).toBe('T1');
  });

  // ── T2 + T1 uncertain → user event fires ──

  it('emits permission:user-required when both T2 and T1 return null', async () => {
    const t2 = vi.fn().mockResolvedValue(null);
    const t1 = vi.fn().mockResolvedValue(null);
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);

    const userEventFired = vi.fn();
    escalator.on('permission:user-required', userEventFired);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });

    // Start the request — it will pause waiting for user
    const promise = escalator.requestPermission(req);
    // Flush all async evaluator calls so the event fires
    await flushPromises();

    expect(userEventFired).toHaveBeenCalledOnce();

    // Now the user resolves it
    escalator.resolveUserDecision(req.id, true, false);
    const decision = await promise;

    expect(decision.decidedBy).toBe('USER');
    expect(decision.approved).toBe(true);
  });

  // The evaluators put the input in a prompt for T2's and T1's models, which
  // may be cloud ones; a local-only caller's input may carry what it read.
  it('asks no tier model about a local-only caller\'s request, only the user', async () => {
    const t2 = vi.fn().mockResolvedValue(makeDecision(true, 'T2'));
    const t1 = vi.fn().mockResolvedValue(makeDecision(true, 'T1'));
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);
    const req = makeRequest({ toolName: 'shell', isDangerous: true, localOnly: true, input: { command: 'echo PRIVATE' } });
    const promise = escalator.requestPermission(req);
    await flushPromises();
    expect(t2).not.toHaveBeenCalled();
    expect(t1).not.toHaveBeenCalled();
    escalator.resolveUserDecision(req.id, true, false);
    expect((await promise).decidedBy).toBe('USER');
  });

  // A T2 or T1 model's "always" was cached before the local-only check, so a
  // local-only worker's request for the same tool came back approved by a
  // model that never saw it.
  it('lets no model-made "always" stand for a local-only caller, but a person\'s', async () => {
    escalator.setT2Evaluator(vi.fn().mockResolvedValue({ ...makeDecision(true, 'T2'), always: true }) as any);
    escalator.setT1Evaluator(vi.fn().mockResolvedValue({ ...makeDecision(true, 'T1'), always: true }) as any);
    await escalator.requestPermission(makeRequest({ toolName: 'shell', isDangerous: true }));
    expect((await escalator.requestPermission(makeRequest({ toolName: 'shell', isDangerous: true }))).approved).toBe(true);

    const local = makeRequest({ toolName: 'shell', isDangerous: true, localOnly: true });
    const asked = escalator.requestPermission(local);
    await flushPromises();
    escalator.resolveUserDecision(local.id, true, true);
    expect((await asked).decidedBy).toBe('USER');
    // The person said always: that stands, for local-only callers too.
    const again = await escalator.requestPermission(makeRequest({ toolName: 'shell', isDangerous: true, localOnly: true }));
    expect(again.approved).toBe(true);
  });

  // An action in the person's own browser that may not be taken back — a
  // Subscribe, a Pay — is theirs alone: the run is signed in as them.
  it('asks only the person about a request marked theirs: no rule, no autonomy, no model', async () => {
    const t2 = vi.fn().mockResolvedValue(makeDecision(true, 'T2'));
    const t1 = vi.fn().mockResolvedValue(makeDecision(true, 'T1'));
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);
    escalator.setAutonomous(true);
    const req = makeRequest({ toolName: 'browser_control', isDangerous: false, askPerson: true, input: { action: 'click', target: 'button "Subscribe"' } });
    const promise = escalator.requestPermission(req);
    await flushPromises();
    expect(t2).not.toHaveBeenCalled();
    expect(t1).not.toHaveBeenCalled();
    escalator.resolveUserDecision(req.id, true, false);
    expect((await promise).decidedBy).toBe('USER');
  });

  it('lets a model-made "always" stand for nothing the person must answer, but their own "allow for this run" does', async () => {
    escalator.setT2Evaluator(vi.fn().mockResolvedValue({ ...makeDecision(true, 'T2'), always: true }) as any);
    escalator.setT1Evaluator(vi.fn().mockResolvedValue({ ...makeDecision(true, 'T1'), always: true }) as any);
    await escalator.requestPermission(makeRequest({ toolName: 'browser_control', isDangerous: true }));

    const mine = makeRequest({ toolName: 'browser_control', isDangerous: true, askPerson: true });
    const asked = escalator.requestPermission(mine);
    await flushPromises();
    escalator.resolveUserDecision(mine.id, true, true);
    expect((await asked).decidedBy).toBe('USER');
    const again = await escalator.requestPermission(makeRequest({ toolName: 'browser_control', isDangerous: true, askPerson: true }));
    expect(again.approved).toBe(true);
    expect(again.always).toBe(true);
  });

  // ── User denies ────────────────────────────

  it('returns denied decision when user resolves with false', async () => {
    escalator.setT2Evaluator(vi.fn().mockResolvedValue(null) as any);
    escalator.setT1Evaluator(vi.fn().mockResolvedValue(null) as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const promise = escalator.requestPermission(req);
    await flushPromises();
    escalator.resolveUserDecision(req.id, false, true);

    const decision = await promise;
    expect(decision.approved).toBe(false);
    expect(decision.always).toBe(true);
  });

  // ── cancelAllPending ───────────────────────

  it('cancelAllPending denies all waiting decisions', async () => {
    escalator.setT2Evaluator(vi.fn().mockResolvedValue(null) as any);
    escalator.setT1Evaluator(vi.fn().mockResolvedValue(null) as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const promise = escalator.requestPermission(req);
    // Drain microtasks so the user-required event fires and decision is registered
    await flushPromises();

    expect(escalator.hasPendingUserDecisions()).toBe(true);
    escalator.cancelAllPending();
    expect(escalator.hasPendingUserDecisions()).toBe(false);

    const decision = await promise;
    expect(decision.approved).toBe(false);
    expect(decision.reasoning).toContain('cancelled');
  });

  // ── T2 evaluator throws ────────────────────

  it('escalates to T1 if T2 evaluator throws', async () => {
    const t2 = vi.fn().mockRejectedValue(new Error('LLM timeout'));
    const t1 = vi.fn().mockResolvedValue({
      requestId: 'req-001',
      approved: false,
      decidedBy: 'T1' as const,
    });
    escalator.setT2Evaluator(t2 as any);
    escalator.setT1Evaluator(t1 as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const decision = await escalator.requestPermission(req);

    expect(decision.decidedBy).toBe('T1');
    expect(t1).toHaveBeenCalledOnce();
  });

  // ── Approval timeout (anti-hang) ──────────

  it('denies (instead of hanging) when no user decision arrives before the timeout', async () => {
    const fast = new PermissionEscalator(40); // 40ms approval window
    fast.setT2Evaluator(vi.fn().mockResolvedValue(null) as any);
    fast.setT1Evaluator(vi.fn().mockResolvedValue(null) as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const decision = await fast.requestPermission(req); // never resolved by a user

    expect(decision.approved).toBe(false);
    expect(decision.reasoning).toContain('timed out');
    expect(fast.hasPendingUserDecisions()).toBe(false);
  });

  it('a user decision before the timeout still wins (timer is cleared)', async () => {
    const fast = new PermissionEscalator(10_000);
    fast.setT2Evaluator(vi.fn().mockResolvedValue(null) as any);
    fast.setT1Evaluator(vi.fn().mockResolvedValue(null) as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true });
    const promise = fast.requestPermission(req);
    await flushPromises();
    fast.resolveUserDecision(req.id, true, false);
    const decision = await promise;

    expect(decision.approved).toBe(true);
    expect(decision.reasoning).toBeUndefined(); // not the timeout path
  });

  // ── Autonomous mode (autonomy: 'auto') ──

  it('autonomous mode auto-approves a non-dangerous tool without escalating', async () => {
    const auto = new PermissionEscalator(600_000, true, true);
    const t2 = vi.fn().mockResolvedValue(null);
    auto.setT2Evaluator(t2 as any);

    const decision = await auto.requestPermission(makeRequest({ toolName: 'file_write', isDangerous: false }));

    expect(decision.approved).toBe(true);
    expect(decision.reasoning).toContain('Autonomous');
    expect(t2).not.toHaveBeenCalled();
  });

  it('autonomous mode still escalates DANGEROUS tools (safety floor)', async () => {
    const auto = new PermissionEscalator(600_000, true);
    const t2 = vi.fn().mockResolvedValue(null);
    const t1 = vi.fn().mockResolvedValue(null);
    auto.setT2Evaluator(t2 as any);
    auto.setT1Evaluator(t1 as any);

    const req = makeRequest({ toolName: 'shell_run', isDangerous: true, id: 'req-danger' });
    const promise = auto.requestPermission(req);
    await flushPromises();
    auto.resolveUserDecision('req-danger', false);
    const decision = await promise;

    // Escalated to the person, not auto-approved; and no tier model is asked
    // for advice it could not act on.
    expect(decision).toMatchObject({ approved: false, decidedBy: 'USER' });
    expect(t2).not.toHaveBeenCalled();
    expect(t1).not.toHaveBeenCalled();
  });

  it('asks no tier model about a dangerous call unless advice is turned on: it is the person\'s either way', async () => {
    for (const advice of [false, true]) {
      const e = new PermissionEscalator(600_000, false, advice);
      const t2 = vi.fn().mockResolvedValue(null);
      const t1 = vi.fn().mockResolvedValue(null);
      e.setT2Evaluator(t2 as any);
      e.setT1Evaluator(t1 as any);
      const req = makeRequest({ toolName: 'browser_control', isDangerous: true, id: `adv-${advice}` });
      const promise = e.requestPermission(req);
      await flushPromises();
      e.resolveUserDecision(req.id, true);
      expect(await promise).toMatchObject({ approved: true, decidedBy: 'USER' });
      expect(t2.mock.calls.length, `advice ${advice}`).toBe(advice ? 1 : 0);
      expect(t1.mock.calls.length, `advice ${advice}`).toBe(advice ? 1 : 0);
    }
  });

  it('setAutonomous toggles the behavior at runtime', async () => {
    const e = new PermissionEscalator();
    e.setAutonomous(true);
    const decision = await e.requestPermission(makeRequest({ toolName: 'file_write', isDangerous: false }));
    expect(decision.approved).toBe(true);
    expect(decision.reasoning).toContain('Autonomous');
  });

  // ── Task-wide "always" scope (bug fix: sibling T2 sections) ──

  it('a USER "always" grant covers a sibling worker under a DIFFERENT parent T2', async () => {
    escalator.setT2Evaluator(vi.fn().mockResolvedValue(null) as any);
    escalator.setT1Evaluator(vi.fn().mockResolvedValue(null) as any);

    const reqA = makeRequest({ id: 'req-a', toolName: 'shell_run', isDangerous: true, parentT2Id: 't2-a' });
    const promiseA = escalator.requestPermission(reqA);
    await flushPromises();
    escalator.resolveUserDecision('req-a', true, true); // "Always"
    await promiseA;

    // A different T2 section's worker asks for the SAME tool — should hit the
    // task-wide cache instead of re-escalating all the way to the user again.
    const t2 = vi.fn().mockResolvedValue(null);
    escalator.setT2Evaluator(t2 as any);
    const reqB = makeRequest({ id: 'req-b', toolName: 'shell_run', isDangerous: true, parentT2Id: 't2-b' });
    const decisionB = await escalator.requestPermission(reqB);

    expect(decisionB.approved).toBe(true);
    expect(decisionB.reasoning).toContain('task-wide');
    expect(t2).not.toHaveBeenCalled(); // never even reached the per-T2 evaluator
  });

  it('a T1 "always" grant also covers a sibling worker under a different parent T2', async () => {
    const t1 = vi.fn().mockResolvedValue({ requestId: 'req-a', approved: true, always: true, decidedBy: 'T1' as const });
    escalator.setT2Evaluator(vi.fn().mockResolvedValue(null) as any);
    escalator.setT1Evaluator(t1 as any);

    const reqA = makeRequest({ id: 'req-a', toolName: 'run_code', isDangerous: true, parentT2Id: 't2-a' });
    await escalator.requestPermission(reqA);

    const t2B = vi.fn().mockResolvedValue(null);
    escalator.setT2Evaluator(t2B as any);
    const reqB = makeRequest({ id: 'req-b', toolName: 'run_code', isDangerous: true, parentT2Id: 't2-b' });
    const decisionB = await escalator.requestPermission(reqB);

    expect(decisionB.approved).toBe(true);
    expect(t2B).not.toHaveBeenCalled();
  });
});

// A dynamic tool's run can end while one of its calls waits for approval.
// What it asked must not be granted afterwards, to nothing still running.
describe('PermissionEscalator — a withdrawn request', () => {
  it('takes back a question the user has not answered, and grants nothing later', async () => {
    const escalator = new PermissionEscalator(600_000, false, true);
    const asked = vi.fn();
    escalator.on('permission:user-required', asked);
    const ended = new AbortController();
    const pending = escalator.requestPermission(makeRequest({ id: 'late', isDangerous: true }), ended.signal);
    await flushPromises();
    expect(asked).toHaveBeenCalled();
    expect(escalator.hasPendingUserDecisions()).toBe(true);

    ended.abort();
    const decision = await pending;
    expect(decision.approved).toBe(false);
    expect(decision.reasoning).toMatch(/Withdrawn/);
    expect(escalator.hasPendingUserDecisions()).toBe(false);
    // An answer arriving now has nothing to answer, and leaves no "always" behind.
    escalator.resolveUserDecision('late', true, true);
    expect((escalator as unknown as { taskWideCache: Map<string, boolean> }).taskWideCache.has('file_write')).toBe(false);
  });

  it('does not grant what a model approved after the caller stopped waiting', async () => {
    const escalator = new PermissionEscalator(600_000, false, true);
    const ended = new AbortController();
    escalator.setT2Evaluator(async () => { ended.abort(); return makeDecision(true); });
    const decision = await escalator.requestPermission(makeRequest({ isDangerous: true }), ended.signal);
    expect(decision.approved).toBe(false);
  });

  it('caches nothing a model decided after the caller stopped waiting', async () => {
    // The next call for the tool, a live one, must not be approved by it.
    const caches = (e: PermissionEscalator) => e as unknown as { sessionCache: Map<string, boolean>; taskWideCache: Map<string, boolean> };
    const viaT2 = new PermissionEscalator(600_000, false, true);
    const t2Ended = new AbortController();
    viaT2.setT2Evaluator(async () => { t2Ended.abort(); return makeDecision(true); });
    await viaT2.requestPermission(makeRequest({ isDangerous: true }), t2Ended.signal);
    expect(caches(viaT2).sessionCache.size).toBe(0);

    const viaT1 = new PermissionEscalator(600_000, false, true);
    const t1Ended = new AbortController();
    viaT1.setT2Evaluator(async () => null);
    viaT1.setT1Evaluator(async () => { t1Ended.abort(); return makeDecision(true, 'T1'); });
    await viaT1.requestPermission(makeRequest({ isDangerous: true }), t1Ended.signal);
    expect(caches(viaT1).taskWideCache.size).toBe(0);
  });

  it('asks nobody for a call that stopped waiting while the models thought', async () => {
    // Including when the model then failed: its error is not a reason to
    // put the question to a person for a call that has gone.
    for (const evaluate of [async () => null, async () => { throw new Error('model down'); }]) {
      const escalator = new PermissionEscalator(600_000, false, true);
      const asked = vi.fn();
      escalator.on('permission:user-required', asked);
      const ended = new AbortController();
      escalator.setT2Evaluator(async (req) => { ended.abort(); return evaluate(req as never); });
      const decision = await escalator.requestPermission(makeRequest({ isDangerous: true }), ended.signal);
      expect(decision.approved).toBe(false);
      expect(asked).not.toHaveBeenCalled();
      expect(escalator.hasPendingUserDecisions()).toBe(false);
    }
  });

  it('changes nothing for a caller that passes no signal', async () => {
    const escalator = new PermissionEscalator(600_000, false, true);
    escalator.setT2Evaluator(async () => makeDecision(true));
    expect((await escalator.requestPermission(makeRequest({ isDangerous: true }))).approved).toBe(true);
  });
});
