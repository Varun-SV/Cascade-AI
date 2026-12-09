// A new chat's title until a better one is made: the request itself, minus the way people
// open one. The first 80 characters of the message ("Hi, can you create me a pdf file,
// consisting of…") made a sidebar of near-identical rows.

const MAX_WORDS = 8;
const MAX_CHARS = 60;
/** Enough of the first line to find a title in; the rest is never looked at. */
const MAX_SCAN = 400;

/** Openings that say nothing about the chat: a greeting, then a polite way of asking. */
const GREETING = /^(?:hi|hello|hey|hiya|yo|good (?:morning|afternoon|evening)|greetings)\b[\s,!.]*(?:there\b[\s,!.]*)?/i;
const ASKING = /^(?:(?:can|could|would|will) you\s+(?:please\s+)?|please\s+|i (?:want|need|would like) (?:you )?to\s+|i(?:'d| would) like (?:you )?to\s+|help me (?:to\s+)?)/i;
const MAKING = /^(?:create|make|write|generate|build|give|prepare|draft|produce)\s+(?:me\s+|us\s+)?(?:a\s+|an\s+|some\s+)?/i;

/**
 * Drops trailing spaces and punctuation. A loop, not /[\s?!.,:;]+$/: on a long run of
 * them that does not reach the end, that pattern retries from every position and slows
 * to a crawl, and this runs on whatever a user sends.
 */
function trimTrailing(s: string, marks: string): string {
  let end = s.length;
  while (end > 0 && (marks.includes(s[end - 1]) || /\s/.test(s[end - 1]))) end--;
  return s.slice(0, end);
}

/**
 * The title a chat starts with: the request's first line with a greeting, "can you" and
 * "create me a" taken off, cut to a few words, with its first letter upper case.
 * "Hi, can you create me a pdf file, consisting of short stories for children" becomes
 * "Pdf file, consisting of short stories for children". Never empty: when nothing is
 * left, the message's own start is used, and a blank message is "New chat".
 */
export function defaultChatTitle(prompt: string): string {
  const line = (prompt.split('\n').find((l) => l.trim()) ?? '').slice(0, MAX_SCAN).trim().replace(/\s+/g, ' ');
  let t = line.replace(GREETING, '');
  // "please can you…", "can you please…": take off what asks, as often as it repeats.
  for (let i = 0; i < 3; i++) t = t.replace(ASKING, '');
  const made = t.replace(MAKING, '');
  // Keep the verb when it is all there is ("write a haiku" → "Haiku", not "").
  if (made.trim()) t = made;
  t = trimTrailing(t, '?!.,:;').trim();
  // A message of only punctuation ("?") trims to nothing: keep it as typed, and give a
  // blank one a name, so the sidebar never shows an empty row.
  if (!t) t = trimTrailing(line, '?!.,:;').trim() || line || 'New chat';
  const words = t.split(' ');
  let out = words.slice(0, MAX_WORDS).join(' ');
  if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS).replace(/\s+\S*$/, '') || out.slice(0, MAX_CHARS);
  if (words.length > MAX_WORDS || out.length < t.length) out = trimTrailing(out, ',;:') + '…';
  return out.charAt(0).toUpperCase() + out.slice(1);
}
