// Opt-in, in-browser conversation titler. The heavy WebLLM engine lives in the
// shared engine module and is imported lazily (only when the user has enabled
// the feature and a title is needed), so it never touches the initial bundle.
// The prompt-building and output-cleaning are pure functions kept separate for
// unit testing.
import { getEngine, isEngineWarm, LOCAL_MODEL_ID, type EngineProgress } from './engine.js';

// Kept as an alias for backwards compatibility with existing imports/tests.
export const TITLE_MODEL_ID = LOCAL_MODEL_ID;
export { isEngineWarm };

const MAX_TITLE_WORDS = 8;
const MAX_TITLE_CHARS = 60;

/**
 * Builds the single-turn prompt that asks the model for a short title. With no answer
 * yet (a chat titled while its first run works) it titles the request alone.
 */
export function buildTitlePrompt(firstUser: string, firstAssistant: string): string {
  const answered = firstAssistant.trim().length > 0;
  const convo = (answered ? `User: ${firstUser}\n\nAssistant: ${firstAssistant}` : `User: ${firstUser}`).slice(0, 1500);
  return (
    `Write a short, specific title (3 to 6 words) for ${answered ? 'the conversation below' : 'a chat that starts with the request below'}. ` +
    'Output ONLY the title text — no quotes, no trailing punctuation, no prefix like "Title:".\n\n' +
    convo
  );
}

/**
 * Lines a small model writes around a title instead of the title: "Sure, here's a specific
 * title that captures…", "Here is a short title:". Kept as a title, the sidebar showed them.
 * Each part is narrow enough to leave real titles alone: a word like "sure", "ok" or "great"
 * counts only with the punctuation of a reply after it ("Sure,", "Great!") or on its own, so
 * "Oklahoma Travel Guide" and "Great Gatsby Themes" stay; "here's…" counts only when it
 * offers a title, so "Here Comes the Sun lyrics" and "Here Is New York" stay.
 */
const CHATTER = new RegExp(
  '^(?:' + [
    // An interjection, then a reply's punctuation or nothing.
    "(?:sure|okay|ok|certainly|of course|absolutely|great|alright|got it)(?:\\s*[,!.:;\u2014\u2013-]|\\s*$)",
    // Offering a title: "Here's a short title…", "Here are three options", "Here's one:".
    "here(?:'s|\u2019s| is| are)\\s+(?:(?:a|an|the|my|some|two|three|a few|\\d+)\\s.*\\b(?:titles?|names?|options?|suggestions?|ideas?)\\b|(?:one|it)\\s*[:!.])",
    "i(?: would|'d|\u2019d) (?:suggest|go with|recommend)\\b",
    "how about\\s*(?:[:\"\u201c`*]|something like\\b)",
    'a (?:short|good|possible|concise|catchy|specific) (?:title|name)\\b',
  ].join('|') + ')',
  'i',
);

/** Normalizes raw model output into a clean, bounded title (or '' if unusable). */
export function cleanTitle(raw: string): string {
  const lines = (raw ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  let t = '';
  for (const line of lines) {
    // A quoted title anywhere on the line is the title: `Here's one: "Weekend Trip Plan"`.
    // Double or curly quotes, backticks or bold: never an apostrophe, which "here's" has.
    const quoted = line.match(/"([^"\n]{3,80})"|“([^”\n]{3,80})”|`([^`\n]{3,80})`|\*\*([^*\n]{3,80})\*\*/);
    const inQuotes = quoted ? quoted.slice(1).find(Boolean) : undefined;
    if (inQuotes && (CHATTER.test(line) || /title/i.test(line))) { t = inQuotes; break; }
    // `Here's a short title: Weekend Trip Plan` — what follows the colon.
    const afterColon = CHATTER.test(line) ? line.match(/:\s*(\S.*)$/) : null;
    if (afterColon) { t = afterColon[1]!; break; }
    // A line that is only chatter ("Sure, here's a specific title that captures it")
    // is not the title: look at the next one.
    if (CHATTER.test(line)) continue;
    t = line;
    break;
  }
  // Strip a leading "Title:" label and surrounding quotes/backticks.
  t = t.replace(/^\s*title\s*:\s*/i, '');
  t = t.replace(/^["'`*“”]+|["'`*“”]+$/g, '').trim();
  t = t.replace(/[.\s]+$/g, '').trim();
  if (!t || CHATTER.test(t)) return '';
  const words = t.split(/\s+/).slice(0, MAX_TITLE_WORDS);
  return words.join(' ').slice(0, MAX_TITLE_CHARS);
}

// Progress shape re-exported under the titler's historical name.
export type TitleProgress = EngineProgress;

/**
 * Generate a title for a conversation from its first user + assistant turns.
 * Returns '' on any failure — callers keep the existing title on empty.
 */
export async function generateLocalTitle(
  firstUser: string,
  firstAssistant: string,
  onProgress?: (p: TitleProgress) => void,
): Promise<string> {
  try {
    const engine = await getEngine(onProgress);
    onProgress?.({ stage: 'generating' });
    const reply = await engine.chat.completions.create({
      messages: [{ role: 'user', content: buildTitlePrompt(firstUser, firstAssistant) }],
      max_tokens: 24,
      temperature: 0.3,
    });
    return cleanTitle(reply.choices[0]?.message?.content ?? '');
  } catch {
    return '';
  }
}
