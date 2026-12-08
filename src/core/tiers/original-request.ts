/**
 * The user's original request, as managers and workers see it.
 *
 * A worker used to get only its slice of the plan (title, description,
 * acceptance checks) and a one-to-three-sentence brief written by the
 * planner. Anything the planner left out of the brief, such as a status code
 * the user named or a field's exact spelling, never reached the worker that
 * wrote the code, so parts built in parallel could each pass their own checks
 * and still not match what the user asked for. Every manager and worker now
 * also gets the request itself, marked as context, so it can check names,
 * formats and behaviour against the source rather than against a summary.
 */

/** Longest request passed down whole. Longer ones keep their start and end. */
export const ORIGINAL_REQUEST_MAX_CHARS = 8_000;

/**
 * The request, cut to at most ORIGINAL_REQUEST_MAX_CHARS. A cut keeps the
 * start and a longer end: a request carrying earlier conversation puts the
 * latest message last, and that is the part the run is doing.
 */
export function boundOriginalRequest(request: string, max = ORIGINAL_REQUEST_MAX_CHARS): string {
  const text = request.trim();
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.3);
  const tail = max - head;
  const omitted = text.length - head - tail;
  return `${text.slice(0, head)}\n[… ${omitted} characters of the request left out here …]\n${text.slice(text.length - tail)}`;
}

/** Whitespace-insensitive form, to tell whether a description already is the request. */
function squash(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The block a manager's or worker's prompt gets, or '' when there is nothing
 * to add.
 *
 * The request part is left out when there is no request, or when the
 * description already contains it (a run with one worker, or the Moderate
 * route's manager, is handed the request as its description).
 *
 * `request` is the whole request, never an already cut copy: the check that
 * the description contains it is made on the whole text, and the request is
 * cut here, once, for the prompt. Comparing a cut copy failed for any request
 * over the limit (the description cannot contain the omission note), and
 * cutting a cut copy added a second note with a wrong count.
 *
 * `implied` is the planner's list of unstated requirements
 * (implied-requirements.ts). It goes in a block of its own, after the request
 * and marked as below it: it never takes from the request's own limit, which
 * keeps a near-limit request whole and the end of a long one (the latest
 * instructions) as long as before.
 */
export function originalRequestBlock(
  request: string | undefined,
  description: string,
  audience: 'worker' | 'manager',
  implied: readonly string[] = [],
): string {
  return requestPart(request, description, audience) + plannerNotesPart(implied, audience);
}

function requestPart(request: string | undefined, description: string, audience: 'worker' | 'manager'): string {
  if (!request?.trim()) return '';
  if (squash(description).includes(squash(request))) return '';
  const bounded = boundOriginalRequest(request);
  const scope = audience === 'worker'
    ? 'Do only your subtask below. Use the request to keep names, formats, status codes and behaviour exactly as the user specified them; where your subtask and the request disagree on such a detail, follow the request.'
    : 'Plan only your section below. Use the request to copy names, formats, status codes and behaviour into the subtasks exactly as the user specified them.';
  return `The user's original request, for context. ${scope}
<original_request>
${bounded}
</original_request>
`;
}

/** The longest planner list shown: MAX_IMPLIED_REQUIREMENTS short sentences, with room to spare. */
const PLANNER_NOTES_MAX_CHARS = 3_000;

function plannerNotesPart(implied: readonly string[], audience: 'worker' | 'manager'): string {
  const lines: string[] = [];
  let used = 0;
  for (const item of implied) {
    const line = `- ${item.replace(/\s+/g, ' ').trim()}`;
    if (line.length <= 2 || used + line.length > PLANNER_NOTES_MAX_CHARS) continue;
    lines.push(line);
    used += line.length + 1;
  }
  if (!lines.length) return '';
  const use = audience === 'worker' ? 'Where your subtask touches one, follow it' : 'Carry the ones your section touches into its subtasks';
  return `Unstated requirements the planner added: not from the user, and never above the request. ${use}; where one conflicts with the request or your subtask, the request and the subtask win.
<planner_notes>
${lines.join('\n')}
</planner_notes>
`;
}
