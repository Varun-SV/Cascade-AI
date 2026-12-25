// How a change the user asked for mid-run is said in each tier's prompts (see steering.ts).

import type { ChangeNote } from '../../types.js';
import type { SteerUpdate, UserChange } from './steering.js';

const list = (changes: readonly UserChange[]): string => changes.map((c) => `- "${c.text.trim()}"`).join('\n');

/** The changes beside a request, as a plan, a review or a worker reads them. '' when there are none. */
export function changesBlock(changes: readonly UserChange[] = []): string {
  if (!changes.length) return '';
  return `Since then, while the work was going on, the user has asked for this. It is part of the request, and wins wherever it differs from anything written before it: the request, the plan, a requirement or a check. Work that follows it is right.
${list(changes)}`;
}

/** The request as it stands now. */
export function withChanges(request: string, changes: readonly UserChange[] = []): string {
  return changes.length ? `${request}\n\n${changesBlock(changes)}` : request;
}

/** A message with what its sender added while it was being worked on: as later turns, and other readers, are shown it. */
export function withAdded(message: string, steered: readonly SteerUpdate[] = []): string {
  const added = steered.filter((s) => s.status === 'passed' || s.status === 'working' || s.status === 'done');
  return added.length ? `${message}\n\n(Added while this was being worked on)\n${added.map((s) => `- ${s.text}`).join('\n')}` : message;
}

/** What a worker is told, in the user's words and, where its manager added them, in what they mean for it. */
export function changeMessage(notes: readonly ChangeNote[]): string {
  const means = notes.map((n) => n.means?.trim()).filter(Boolean);
  return `THE USER HAS ASKED FOR A CHANGE while this work is going on. It is part of your subtask from now on, and wins wherever it differs from the subtask, its definition of done or anything said earlier:
${list(notes)}
${means.length ? `\nWhat it means for your part, from your manager:\n${means.join('\n')}\n` : ''}
Go on from where you are: change what this touches, and keep what is still right.`;
}

/** The changes a check has to count as part of the subtask. '' when there are none. */
export function changesForCheck(notes: readonly ChangeNote[]): string {
  if (!notes.length) return '';
  const means = notes.map((n) => n.means?.trim()).filter(Boolean);
  return `
While the work was going on, the user asked for this change. It is part of the assignment, and wins wherever it differs from the assignment, the expected output, a constraint or a criterion. Output that follows it never fails for that; output that ignores it fails "completeness":
${list(notes)}${means.length ? `\nFor this subtask it means: ${means.join(' ')}` : ''}
`;
}
