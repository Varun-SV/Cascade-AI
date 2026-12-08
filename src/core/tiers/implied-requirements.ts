/**
 * Unstated requirements: the rules a careful engineer follows even though the
 * request never says them.
 *
 * Measured on a business-style brief ("an expense tool for our studio, it
 * should behave like proper finance software"), every run, a model on its own
 * and Cascade alike, accepted expenses dated in 2099: nobody said a past
 * expense can't be in the future, so nobody checked. A planner is the one
 * place that can think about this before anything is built, so a Thorough
 * (T1) run now asks once, before planning, for the requirements a careful
 * professional would add, written as checks. They travel with the request: the
 * plan is made from them, every manager and worker sees them with the request
 * (original-request.ts), and the reviewer holds the result to them.
 */

import { checklistsFor, latestMessage } from './domain-checklists.js';

/** At most this many: a short list a reviewer can check, not a second spec. */
export const MAX_IMPLIED_REQUIREMENTS = 10;
const MAX_REQUIREMENT_CHARS = 220;

/** The one prompt that asks for them. */
export function impliedRequirementsPrompt(request: string): string {
  return `Here is a request someone gave us:

<request>
${request}
</request>

List the requirements a careful senior professional would follow for this request even though it does not state them: the things the person would be upset to find missing. For software, think of input that must be refused, who may do what, money and number handling, data that must not be lost, dates and limits, and error behaviour.

Rules:
- Each one is a single concrete, checkable sentence (for example "An expense dated in the future is refused").
- Only what this request implies. Add no features, change none of its stated names or formats, and leave out anything the request already says.
- Nothing that contradicts the request, and nothing that narrows what it asks for: if the person needs to see, get or do something (a report over everyone, an export of all records), no rule may limit who can or how much. Say where each rule applies rather than stating it for everything.
- At most ${MAX_IMPLIED_REQUIREMENTS}, most important first.
- If the request is a question, a piece of writing, research, or anything where no such rules apply, return an empty list.
${seedRules(request)}
Reply with only a JSON array of strings, e.g. ["...", "..."] or [].`;
}

/** The built-in checklists for the kinds of work the request mentions (domain-checklists.ts), as a starting point. */
function seedRules(request: string): string {
  // Topics from the latest message only: an earlier turn's subject is not this request's.
  const lists = checklistsFor(latestMessage(request));
  if (!lists.length) return '';
  return `
Common rules for the kinds of work this request mentions, as a starting point: keep the ones this request implies (in its own terms), drop the rest, and add what they miss.
${lists.map((l) => `${l.kind}:\n${l.rules.map((r) => `- ${r}`).join('\n')}`).join('\n')}
`;
}

/** The list from the model's reply: strings only, deduplicated, capped. Nothing usable gives []. */
export function parseImpliedRequirements(reply: string): string[] {
  const start = reply.indexOf('[');
  const end = reply.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const text = item.replace(/\s+/g, ' ').trim().slice(0, MAX_REQUIREMENT_CHARS);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= MAX_IMPLIED_REQUIREMENTS) break;
  }
  return out;
}

/**
 * The request with the requirements after it, marked as the planner's: the
 * text the plan is made from, the workers see, and the reviewer checks
 * against. The request as given, unchanged, when there are none.
 */
export function withImpliedRequirements(request: string, requirements: readonly string[]): string {
  if (!requirements.length) return request;
  return `${request}

Unstated requirements (added by the planner: a careful engineer would follow these though the request does not say them; where one conflicts with the request, the request wins):
${requirements.map((r) => `- ${r}`).join('\n')}`;
}
