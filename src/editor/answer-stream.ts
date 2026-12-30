// ─────────────────────────────────────────────
//  Cascade AI — An answer on its way to an app: over /v1, or from `cascade editor`
// ─────────────────────────────────────────────

import { putBackInto } from '../core/tiers/kept-items.js';
import { ReasoningStream } from '../utils/reasoning.js';

/**
 * The presenter's words without its thinking. It may wrap that in <think> blocks, which can be
 * split between chunks: those stay apart even if the tier also gives a public summary.
 */
export class AnswerStream {
  private visible = new ReasoningStream();
  private skippingThought = false;
  /** All that has gone out. */
  sent = '';

  constructor(private readonly send: (text: string) => void) {}

  push(text: string, begins?: 'marked' | 'unmarked'): void {
    // Another reply may think first as well, after words on the way ("I'll look that up").
    // Where that can be without a tag, nothing goes out until it is clear which it is: what
    // is sent cannot be taken back. All of it comes at the end if that never shows.
    if (begins) this.visible = new ReasoningStream(begins === 'unmarked');
    const part = this.visible.push(text);
    if (part.reasoning) this.skippingThought = true;
    const words = this.skippingThought && !this.sent ? part.answer.trimStart() : part.answer;
    if (!words) return;
    this.sent += words;
    this.send(words);
  }
}

/**
 * How the streamed deltas relate to the run's authoritative `output`, and
 * therefore how the stream is allowed to end.
 *
 * Live tokens come from the presenter tier (`primary: true`) — the user-facing
 * answer — while `output` is what the run returned and what was persisted. In
 * practice they are identical: every presenter path streams exactly the chunks
 * it then returns. But "in practice" is not a contract, so the stream is
 * checked rather than trusted.
 *
 * The three outcomes are deliberately NOT collapsed into "send a correcting
 * delta". SSE has no operation that retracts bytes already emitted: for
 * `streamed = "Hello there"` and `output = "Hello world."`, appending from the
 * common prefix makes a normal SDK client assemble `"Hello thereworld."` and
 * then read `finish_reason: "stop"` — corrupted output reported as success,
 * which is worse than a visible failure. So divergence terminates the stream
 * with an error and the caller finds out.
 */
export type StreamReconciliation =
  /** The stream already carries the whole answer. */
  | { kind: 'complete' }
  /** The answer extends what streamed; appending is genuinely correct here. */
  | { kind: 'append'; text: string }
  /** Bytes were emitted that are not a prefix of the answer. Unrepairable. */
  | { kind: 'diverged' };

export function reconcileStream(streamed: string, output: string): StreamReconciliation {
  if (output === streamed) return { kind: 'complete' };
  if (output.startsWith(streamed)) return { kind: 'append', text: output.slice(streamed.length) };
  // Pictures and charts the last pass had left out stand between its paragraphs: here they come under them.
  const putBack = putBackInto(streamed, output);
  if (putBack) return { kind: 'append', text: `\n\n${putBack}` };
  return { kind: 'diverged' };
}
