// ─────────────────────────────────────────────
//  Cascade AI — What in the REPL's transcript is the conversation
// ─────────────────────────────────────────────
//
//  The transcript shows slash commands and what they print beside the
//  conversation, but only prompts and the model's answers are turns of it:
//  they alone go to the model, are copied by /copy and re-planned by /replan.

import type { ConversationMessage, Message, StoredMessage } from '../../types.js';
import type { Checkpoint } from '../../core/checkpoints.js';
import { withAdded } from '../../core/steering/changes.js';

/** A transcript entry; `command` marks a slash command or its output, `added` a change to the request before it. */
export type TranscriptMessage = Message & { command?: boolean; added?: boolean };

/** A saved session's messages, as the transcript has them. */
export const fromStore = (saved: readonly StoredMessage[]): TranscriptMessage[] =>
  saved.map(({ id, role, content, timestamp, added }) => ({ id, role, content, timestamp, ...(added ? { added } : {}) }));

/** True for a prompt the person sent or an answer the model gave. */
export function isTurn(m: TranscriptMessage): m is TranscriptMessage & { role: 'user' | 'assistant' } {
  return !m.command && (m.role === 'user' || m.role === 'assistant');
}

/** The conversation as the model is given it: no slash commands, their output, errors or notices. */
export function conversationHistory(messages: TranscriptMessage[]): ConversationMessage[] {
  const turns = messages.filter(isTurn);
  return turns.flatMap((m, i) => {
    if (m.added) return [];
    const next = turns.findIndex((t, j) => j > i && !t.added);
    const added = m.role === 'user' ? turns.slice(i + 1, next < 0 ? undefined : next).map((t) => ({ id: t.id, text: t.content, status: 'done' as const })) : [];
    return [{ role: m.role, content: withAdded(m.content, added) }];
  });
}

/** The last prompt the person sent (not a slash command), with what they changed while it was worked on, or null. */
export function lastPrompt(messages: TranscriptMessage[]): string | null {
  const last = conversationHistory(messages).findLast((m) => m.role === 'user');
  return typeof last?.content === 'string' ? last.content : null;
}

/** The model's nth-last answer (1 = the last), or null. */
export function lastAnswer(messages: TranscriptMessage[], n = 1): TranscriptMessage | null {
  const answers = messages.filter((m) => isTurn(m) && m.role === 'assistant');
  return answers[answers.length - n] ?? null;
}

/** The session's title: its first prompt, or the placeholder before there is one. */
export function sessionTitleFrom(messages: TranscriptMessage[]): string {
  return messages.find((m) => isTurn(m) && m.role === 'user')?.content.slice(0, 72) ?? 'Cascade Session';
}

/**
 * How many of the newest runs /rollback undoes: this session's runs not yet
 * undone, counted from the newest while they are this session's. A run made
 * by another Cascade in the same project since stops the count there
 * (`blocked`), as /undo takes runs back newest first.
 */
export function rollbackCount(all: Checkpoint[], ours: ReadonlySet<number>): { count: number; blocked: number } {
  const open = all.filter((c) => !c.undone);
  const mine = open.filter((c) => ours.has(c.n)).length;
  let count = 0;
  for (let i = open.length - 1; i >= 0 && ours.has(open[i]!.n); i--) count++;
  return { count, blocked: mine - count };
}

/**
 * A stopped run's answer without the core's note that it was cut short
 * ("_(incomplete: Execution error: Run cancelled)_"): the REPL says it was
 * stopped in its own words.
 */
export function withoutCancelNote(text: string): string {
  // Found by position, not by one regex over the whole answer: an answer full
  // of "\n" or "_(incomplete: " made that one backtrack (CodeQL).
  const t = text.trimEnd();
  const OPEN = '_(incomplete: ';
  if (!t.endsWith(')_')) return t;
  const at = t.lastIndexOf(OPEN);
  if (at < 0) return t;
  const note = t.slice(at + OPEN.length, -2);
  if (note.includes(')') || !/\b(?:cancel(?:l)?ed|aborted)\b/i.test(note)) return t;
  return t.slice(0, at).trimEnd();
}

/** "$0.0004", "$0.012", "$1.25": enough places that a small spend doesn't read as zero. */
export function formatUsd(n: number): string {
  if (n === 0) return '$0';
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(4)}`;
}

/** The one-line receipt after a run; a stopped run is not "Done". */
export function formatRunReceipt(
  result: { durationMs: number; t2Results: Array<{ t3Results?: unknown[] }> },
  totalCostUsd: number,
  savings: { savedUsd: number; savedPct: number },
  stopped = false,
): string {
  const seconds = Math.max(1, Math.round(result.durationMs / 1000));
  const managers = result.t2Results.length;
  const workers = result.t2Results.reduce((sum, r) => sum + (r.t3Results?.length ?? 0), 0);
  const parts = [stopped ? `⊘ Stopped after ${seconds}s` : `✔ Done in ${seconds}s`];
  if (managers > 0) parts.push(`${managers} manager${managers !== 1 ? 's' : ''}`);
  if (workers > 0) parts.push(`${workers} worker${workers !== 1 ? 's' : ''}`);
  parts.push(`$${totalCostUsd.toFixed(4)}`);
  const line = parts.join(' · ');
  return savings.savedUsd > 0 && !stopped
    ? `${line} (saved $${savings.savedUsd.toFixed(4)} — ${savings.savedPct}% vs. all-T1)`
    : line;
}

/** The label of a tier's node in the cascade view, from its role (not "Initializing" for the whole run). */
export function rootLabel(role: 'T1' | 'T2' | 'T3'): string {
  return role === 'T1' ? 'Administrator' : role === 'T2' ? 'Manager' : 'Worker';
}
