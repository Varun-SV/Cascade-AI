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
 * to add: no request, or a description that already contains it (a run with
 * one worker, or the Moderate route's manager, is handed the request as its
 * description).
 *
 * `request` is the whole request, never an already cut copy: the check that
 * the description contains it is made on the whole text, and the request is
 * cut here, once, for the prompt. Comparing a cut copy failed for any request
 * over the limit (the description cannot contain the omission note), and
 * cutting a cut copy added a second note with a wrong count.
 */
export function originalRequestBlock(request: string | undefined, description: string, audience: 'worker' | 'manager'): string {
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
