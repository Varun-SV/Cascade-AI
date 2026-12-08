// ─────────────────────────────────────────────
//  Cascade AI — Section escalation policy
// ─────────────────────────────────────────────

import { describe, expect, it } from 'vitest';
import { sectionNeedsDecision, settledEscalationStatus, composeRootSectionOutput, summaryLeadsRootAnswer, joinWorkerOutputs, isInternalTaskLabel, unrecoverableIssue, escalationCannotRecover } from './escalation-policy.js';
import type { T3Result, T2Result } from '../../types.js';

function result(status: T3Result['status'], output = ''): T3Result {
  return {
    subtaskId: `s-${status}-${output.length}`,
    subtaskTitle: 'sub',
    status,
    output,
    issues: [],
  } as T3Result;
}

describe('sectionNeedsDecision', () => {
  it('asks when the only worker escalated', () => {
    expect(sectionNeedsDecision([result('ESCALATED', 'half a thing')])).toBe(true);
  });

  it('asks when SOME workers escalated and others finished', () => {
    // The regression this exists for: determineStatus checks `some(COMPLETED)`
    // before it checks ESCALATED, so this section reports PARTIAL. Gating the
    // prompt on that aggregate status skipped the question entirely — the
    // worker asked, and nobody was ever shown it.
    expect(sectionNeedsDecision([result('COMPLETED', 'done'), result('ESCALATED', 'stuck')])).toBe(true);
  });

  it('asks even when the rest failed rather than completed', () => {
    expect(sectionNeedsDecision([result('FAILED'), result('ESCALATED', 'stuck')])).toBe(true);
  });

  it('does not ask when nothing escalated', () => {
    expect(sectionNeedsDecision([result('COMPLETED', 'a'), result('FAILED')])).toBe(false);
    expect(sectionNeedsDecision([])).toBe(false);
  });
});

describe('settledEscalationStatus', () => {
  it('never returns ESCALATED', () => {
    // T1 compiles every section whose status is not FAILED, so a section left
    // ESCALATED passes through as if it had finished — the dead end this whole
    // feature removes. Whatever the outcome, the status must be terminal.
    const cases: T3Result[][] = [
      [result('ESCALATED', 'work')],
      [result('ESCALATED')],
      [result('COMPLETED', 'done'), result('ESCALATED', 'stuck')],
      [],
    ];
    for (const c of cases) {
      expect(['PARTIAL', 'FAILED']).toContain(settledEscalationStatus(c));
    }
  });

  it('keeps a section alive when an escalated worker produced something', () => {
    // "Skip" means keep what the section produced. FAILED would drop it from
    // the compile entirely — discarding exactly the work the user chose to
    // keep, which is what the one-worker case used to do.
    expect(settledEscalationStatus([result('ESCALATED', 'a partial answer')])).toBe('PARTIAL');
  });

  it('keeps a section alive when another worker completed', () => {
    expect(settledEscalationStatus([result('COMPLETED', 'done'), result('ESCALATED')])).toBe('PARTIAL');
  });

  it('fails only when there is genuinely nothing to keep', () => {
    expect(settledEscalationStatus([result('ESCALATED')])).toBe('FAILED');
    expect(settledEscalationStatus([result('FAILED'), result('ESCALATED')])).toBe('FAILED');
    expect(settledEscalationStatus([])).toBe('FAILED');
  });
});

describe('summaryLeadsRootAnswer', () => {
  it('holds when any worker finished, whatever its siblings did', () => {
    expect(summaryLeadsRootAnswer([result('COMPLETED', 'done')])).toBe(true);
    expect(summaryLeadsRootAnswer([result('COMPLETED', 'done'), result('ESCALATED', 'partial')])).toBe(true);
  });

  it('does not hold when nothing finished — escalated work alone is returned as itself, not summarised', () => {
    // The unanswered one-worker escalation: its work is real, but the run's
    // answer is that work and the reason, so a summary must not stream.
    expect(summaryLeadsRootAnswer([result('ESCALATED', 'partial work')])).toBe(false);
    expect(summaryLeadsRootAnswer([result('FAILED'), result('ESCALATED', 'partial')])).toBe(false);
    expect(summaryLeadsRootAnswer([])).toBe(false);
  });
});

describe('composeRootSectionOutput', () => {
  function t2(over: Partial<T2Result> = {}): Pick<T2Result, 'sectionSummary' | 'status' | 'issues'> {
    return { sectionSummary: 'Summary of the section', status: 'COMPLETED', issues: [], ...over };
  }

  it('returns the answer once — the section\'s answer, not the answer followed by the worker\'s copy of it', () => {
    // The regression: every Moderate answer was the T2 summary followed by
    // the worker's output, so "When did the Berlin Wall fall?" printed
    // 'The worker returned "1989" for the Direct Task. ...\n\n1989'.
    const out = composeRootSectionOutput(t2({ sectionSummary: '1989', status: 'COMPLETED' }), ['1989']);
    expect(out).toBe('1989');
  });

  it('falls back to the workers\' own outputs, each once, when the section has no answer text', () => {
    const out = composeRootSectionOutput(t2({ sectionSummary: '', status: 'COMPLETED' }), ['part A', 'part B', 'part A']);
    expect(out).toBe('part A\n\npart B');
  });

  it('appends the timeout reason when a sibling worker completed but T2 still reports FAILED', () => {
    // A Moderate section with one completed worker and one whose escalation
    // timed out reports T2 status FAILED (T2Manager's 'timeout' branch): the
    // reason must reach the user, or the answer reads as finished.
    const out = composeRootSectionOutput(
      t2({ sectionSummary: 'the other worker\'s finished output', status: 'FAILED', issues: ['Escalated, but no decision was received in time.'] }),
      ['the other worker\'s finished output'],
    );
    expect(out.match(/the other worker's finished output/g)).toHaveLength(1);
    expect(out).toContain('Escalated, but no decision was received in time.');
    expect(out).toContain('(incomplete:');
  });

  it('does not append anything when FAILED carries no issues', () => {
    const out = composeRootSectionOutput(t2({ status: 'FAILED', issues: [] }), ['output']);
    expect(out).toBe('Summary of the section');
  });

  it('does not append the failure note for a PARTIAL or COMPLETED status even with issues present', () => {
    // Only FAILED means the section didn't finish; PARTIAL/COMPLETED already
    // carry their own explanation through the normal summary text.
    const out = composeRootSectionOutput(t2({ status: 'PARTIAL', issues: ['a minor note'] }), ['output']);
    expect(out).not.toContain('(incomplete:');
  });
});

describe('joinWorkerOutputs', () => {
  it('keeps each output once, in order, with no labels', () => {
    expect(joinWorkerOutputs(['Step one.', '  ', 'Step two.', 'step   ONE.'])).toBe('Step one.\n\nStep two.');
  });

  it('drops an output another one already contains', () => {
    expect(joinWorkerOutputs(['1989', 'The Berlin Wall fell in 1989.'])).toBe('The Berlin Wall fell in 1989.');
  });

  it('keeps a short output that only appears inside another word or number', () => {
    expect(joinWorkerOutputs(['42', 'Processed 1420 rows'])).toBe('42\n\nProcessed 1420 rows');
  });
});

describe('isInternalTaskLabel', () => {
  it('recognises the root assignments\' slot names, and nothing a user would write', () => {
    expect(isInternalTaskLabel('Direct Task')).toBe(true);
    expect(isInternalTaskLabel('Direct Request')).toBe(true);
    expect(isInternalTaskLabel('Draft release notes')).toBe(false);
    expect(isInternalTaskLabel(undefined)).toBe(false);
  });
});

describe('unrecoverableIssue', () => {
  it('finds no credit left, and a refused key', () => {
    const quota = 'T2 execution error: Quota or billing limit reached on gpt-x. This will not recover on its own. Provider said: 429 You have no credits remaining.';
    expect(unrecoverableIssue(['a worker said the image is blurry', quota])).toBe(quota);
    const auth = 'Authentication failed on gpt-x. The API key is missing, expired, or lacks access to this model.';
    expect(unrecoverableIssue([auth])).toBe(auth);
  });
  it('leaves what a retry can fix: a rate limit, a missing model, ordinary doubts, a mention of an API key', () => {
    expect(unrecoverableIssue([
      'Rate limit hit on gpt-x. The provider is throttling requests.',
      'Model unavailable on gpt-x. The id may be wrong.',
      'Not sure which of two shapes is the animal.',
      'The script reads the API key from an environment variable.',
    ])).toBeUndefined();
    expect(unrecoverableIssue([])).toBeUndefined();
  });
});

describe('escalationCannotRecover', () => {
  const quota = 'Quota or billing limit reached on gpt-x. This will not recover on its own. Provider said: 429 You have no credits remaining.';
  const result = (status: T3Result['status'], issues: string[]) => ({ status, issues } as unknown as T3Result);

  it('says why when every escalated worker stopped on an error that will not clear', () => {
    expect(escalationCannotRecover([result('ESCALATED', [quota]), result('COMPLETED', [])])).toBe(quota);
    expect(escalationCannotRecover([result('ESCALATED', [quota]), result('ESCALATED', ['x', quota])])).toBe(quota);
  });
  it('leaves the question when any escalated worker can still be helped, whatever failed elsewhere', () => {
    // A FAILED worker's terminal error is not an escalated worker's answer.
    expect(escalationCannotRecover([result('FAILED', [quota]), result('ESCALATED', ['self-test failed: dates missing'])])).toBeUndefined();
    expect(escalationCannotRecover([result('ESCALATED', [quota]), result('ESCALATED', ['self-test failed'])])).toBeUndefined();
    expect(escalationCannotRecover([result('FAILED', [quota])])).toBeUndefined();
  });
});
