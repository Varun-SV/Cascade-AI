// ─────────────────────────────────────────────
//  Cascade AI — T1 review verdicts
// ─────────────────────────────────────────────
//
//  The reviewer used to answer "REJECTED: <prose>", and that prose went
//  straight into `currentAction` — a one-line status field. Every surface
//  truncates it (the CLI at 38, 42, 45, 60 and 80 characters; the run drawer
//  with a CSS clamp) except the web chat's status button, which renders its
//  label unclamped: a 780-character paragraph appeared beside a chevron sized
//  for a sentence.
//
//  Truncating there too would have been the wrong fix. That line is the only
//  explanation a user gets for why the run is repeating itself, so the answer
//  is to stop sending a paragraph where a verdict belongs: a short summary for
//  the status line, and the gaps as data for anything with room to show them.

/** One thing the reviewer says is missing. */
export interface ReviewGap {
  /** A single sentence naming the gap. */
  title: string;
  /** Optional elaboration, when the reviewer gave one. */
  detail?: string;
  /** Section titles this gap was found in, when the reviewer attributed it. */
  sections?: string[];
}

/** What a review pass concluded. */
export interface ReviewVerdict {
  approved: boolean;
  /** It gave no verdict: the work goes on as it is, and is not one that was found right. */
  unfinished?: true;
  /** It turned on a section that failed and nothing else: the rest has not been looked at. */
  failedOnly?: true;
  /** What they asked for that it could not see, as the work was too long to show whole: neither right nor wrong. */
  unseen?: string[];
  /** One line, safe to put in a status field. Absent when approved. */
  summary?: string;
  gaps: ReviewGap[];
  /**
   * The verdict as prose, for the correction prompt — which needs the full
   * detail, not the summary. Assembled from the parts rather than kept
   * separately so the two cannot disagree.
   */
  reason?: string;
}

/** A review that could not be done, or broke off. No pass is spent on what it did not say. */
export const UNFINISHED: ReviewVerdict = { approved: true, unfinished: true, gaps: [] };

/** Asked once of a review that broke off after what it looked for. */
export const VERDICT_PROMPT = 'You stopped before your verdict. Give it now, from what you found: APPROVED, or REJECTED in the shape you were given, and nothing else.';

/** In place of the work, where there is no room for it beside what was found in it. */
export const WORK_LEFT_OUT = 'You have read it. It is left out here: go by what you found in it.';

/** Cap on the status-line summary. Long enough to be specific, short enough to sit in a chip. */
const SUMMARY_MAX = 120;

/**
 * Tighter cap for the summary WHEN it shares the status line with the gap
 * count and pass counter. Chosen so the assembled line still fits the
 * 80-character status bar: the longest tail (` — 12 gaps, pass 9 of 9`) is 23
 * characters, and 56 + 23 leaves a character in hand.
 */
const STATUS_SUMMARY_MAX = 56;

/**
 * The final review: whether the work answers the request. `sections` is each section's work;
 * `earlier`, what the last review found, when this one follows a fix pass; `more`, anything else
 * that decides it.
 *
 * Asked as "a strict QA reviewer" whether the outputs "fully satisfy" the request, models found
 * something to reject in nearly any work: a post that was there, a page that was too long, parts
 * that were not yet one document. Each such rejection costs a fix pass. So it has to look for each
 * thing before it says that it is missing, and is told what is no fault.
 */
export function finalReviewPrompt(request: string, sections: string, { earlier = [], more = '', files = '', cut = false }: { earlier?: readonly ReviewGap[]; more?: string; /** What the run has put into files (review-files.ts). */ files?: string; /** Some of the work is not shown whole. */ cut?: boolean } = {}): string {
  return `You check finished work against what a person asked for, before it goes to them.

WHAT THEY ASKED FOR:
<request>
${request}
</request>

WHAT WAS MADE, section by section:
<made>
${sections}
</made>
${files ? `
${files}
` : ''}
After you, all of it is put together into one answer. So it is no fault that parts are in separate sections, that something is there twice (the later one counts), or that nothing is assembled yet.

Take the things they asked for one at a time and look for each in the work. Then decide:
- APPROVED when each is there and right. Work that does what was asked is approved, also when you would have done it differently.
- REJECTED only when something they asked for is nowhere in the work, is wrong, or contradicts another part, such as another price or name for the same thing.
Never reject for style, wording, layout, a length that is near enough, something that could be added or would be nice, or a file that could not be saved when what goes in it is here.
A section marked as user-skipped above is accepted as-is by the user's own choice: treat it as satisfied, not as a gap.${more}${cut ? CUT_NOTE : ''}
${earlier.length ? `
An earlier check found what follows, and the sections named "Fix …" were made for it. They replace what they redo of the sections before them:
${earlier.map((g, i) => `${i + 1}. ${g.title}${g.detail ? ` ${g.detail}` : ''}`).join('\n')}
See whether each of these is right now. Reject again only for one that is not, or for something the fix broke: what the earlier check let pass, stands.
` : ''}
${REVIEW_FORMAT_INSTRUCTIONS}`;
}

const CUT_NOTE = `
Some of the work is too long to show whole, and says how much was left out. When you find no sign of something in what you see, and it could be in what was left out, write "CHECK: <the thing> → not shown" for it. Do not reject for it, and do not call it right. When everything else is there and right, the verdict is APPROVED.`;

/** The reviewer's requested answer: what it found first, which a verdict given first would only have to justify. */
export const REVIEW_FORMAT_INSTRUCTIONS = `Reply in exactly this shape. First one line for each thing they asked for, with the words, names or figures of the work that show it, copied from where they stand, or what is wrong:

CHECK: <the thing> → "<copied from the work>", or <what is wrong>

Then, when nothing is wrong:

APPROVED

And otherwise:

REJECTED
Summary: <one sentence, at most 15 words, saying what is wrong overall>
- <a single sentence naming one thing that is missing or wrong> || <comma-separated section titles it applies to, or "all"> || <one sentence of detail: what they asked for, and what the work has instead>
- <the next one, same shape>

List at most 6, most important first. Keep every line on one line.`;

/** Trim, collapse whitespace, and cut to `max` on a word boundary where possible. */
function tidy(text: string, max = 0): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!max || flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:]$/, '')}…`;
}

/**
 * Split a `a, b` / `a; b` section list into titles. Empty for "all".
 *
 * Both rules here exist because a section title is ordinary English and the
 * old ones read it as syntax:
 *
 * - Splitting on ` and ` invented two sections out of one real title —
 *   "Research and Development" became "Research" and "Development", neither of
 *   which is in the plan. A conjunction is far more often part of a title than
 *   between two of them, so punctuation is now the only separator. The cost is
 *   that a reviewer writing "Alpha and Beta" for two sections gets one label
 *   instead of two; a slightly odd label beats a pair of invented ones.
 * - `/^all\b/` discarded the attribution of any title merely STARTING with
 *   "All", such as "All Hands Migration", reporting a gap against every
 *   section instead of the one it was found in. Only the bare wildcard counts.
 */
function parseSections(raw: string): string[] | undefined {
  const flat = tidy(raw);
  if (!flat || /^all(\s+sections)?$/i.test(flat) || flat === '-') return undefined;
  const parts = flat.split(/[;,]/).map((s) => tidy(s)).filter(Boolean);
  return parts.length ? parts : undefined;
}

const NOT_SHOWN = /^not shown\b/i;

/** Whether what a check says it found is a fault: not the words of the work alone, or more is said to them. */
const foundWrong = (found: string): boolean => !NOT_SHOWN.test(found)
  && (!/^["'“”„«]/.test(found) || /\b(instead|but|not|no|wrong|should|asked|missing|differs?|contradicts?)\b/i.test(found.replace(/["“][^"”]*["”]/g, ' ').replace(/\bnot (?:fully )?(?:shown|visible|verifiable|verified)\b/gi, ' ')));

const LITTLE_WORDS = new Set(['the', 'and', 'our', 'for', 'has', 'have', 'that', 'with', 'its', 'they', 'are', 'say', 'says', 'was', 'were', 'not', 'missing', 'asked']);
const telling = (text: string): Set<string> => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => /\d/.test(w) || (w.length > 2 && !LITTLE_WORDS.has(w))));

interface Check { thing: string; found: string }

const checksIn = (text: string): Check[] =>
  [...text.matchAll(/^\W*check\s*:\s*(.+?)\s*(?:→|->|=>)\s*(.*)$/gim)].map((m) => ({ thing: tidy(m[1]!, SUMMARY_MAX), found: m[2]! }));

/**
 * What a review found, in as many characters as there are for it: what is wrong or was not shown
 * always, then what is right while it fits. Null when even the first does not: a verdict given
 * without it could pass a fault that was seen.
 */
export function findingsWithin(said: string, room: number): string | null {
  if (said.length <= room) return said;
  const lines = said.split('\n').filter((l) => l.trim());
  const right = (line: string) => { const [check] = checksIn(line); return !!check && !NOT_SHOWN.test(check.found) && !foundWrong(check.found); };
  let left = room - 50 - lines.filter((l) => !right(l)).reduce((n, l) => n + l.length + 1, 0);
  if (left < 0) return null;
  const kept = lines.filter((l) => !right(l) || (left -= l.length + 1) >= 0);
  return `${kept.join('\n')}\n(${lines.length - kept.length} more were found, and right.)`;
}

/** How much of a check a gap names, from 0 to 1: of the thing, or of what was found wrong with it. */
function shareNamed(gap: ReviewGap, check: Check): number {
  const named = telling(`${gap.title} ${gap.detail ?? ''}`);
  const share = (text: string) => { const words = [...telling(text)]; return words.length ? words.filter((w) => named.has(w)).length / words.length : 0; };
  return Math.max(share(check.thing), foundWrong(check.found) ? share(check.found) : 0);
}

/** Whether a gap is about something that was not shown: it names at least half of that, and less of anything that was. */
function isAboutUnseen(gap: ReviewGap, checks: readonly Check[]): boolean {
  const best = (shown: boolean) => Math.max(0, ...checks.filter((c) => NOT_SHOWN.test(c.found) !== shown).map((c) => shareNamed(gap, c)));
  return best(false) >= 0.5 && best(false) > best(true);
}

/**
 * Read the reviewer's answer into a verdict.
 *
 * Deliberately forgiving. A model told to answer in a shape will sometimes
 * answer in prose regardless, and the fallback matters as much as the happy
 * path: it must NOT put the whole paragraph in `summary`, because that field
 * goes on the status line and would reproduce the exact bug this replaces.
 * So prose becomes a first-sentence summary plus one gap carrying the rest.
 */
export function parseReviewResponse(raw: string): ReviewVerdict {
  // The verdict comes after what it looked for.
  const all = raw.trim();
  const verdict = /^\W*(?:verdict\W*)?(approved|rejected)\b/im.exec(all);
  const checks = checksIn(all);
  const unseen = checks.filter((c) => NOT_SHOWN.test(c.found)).map((c) => c.thing);
  const passed: ReviewVerdict = { approved: true, gaps: [], ...(unseen.length ? { unseen } : {}) };
  if (verdict?.[1]!.toLowerCase() === 'approved') return passed;
  // None at all: a model that thought or looked up to its limit. An empty reply was taken for a
  // rejection, with a pass for nothing it said.
  if (!verdict && (!all || /^\W*check\s*:/i.test(all))) return UNFINISHED;
  const text = verdict ? all.slice(verdict.index).replace(/^\W*(?:verdict\W*)?/i, '') : all;

  const body = text.replace(/^rejected\s*:?\s*/i, '').trim();
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);

  const gaps: ReviewGap[] = [];
  let summary = '';

  for (const line of lines) {
    const summaryMatch = line.match(/^summary\s*:\s*(.+)$/i);
    if (summaryMatch && !summary) {
      summary = tidy(summaryMatch[1]!, SUMMARY_MAX);
      continue;
    }
    // A bullet or a numbered item. Both are what models actually produce, so
    // both are accepted rather than only the one that was asked for.
    const bulletMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (!bulletMatch) continue;
    const [titlePart, sectionPart, detailPart] = bulletMatch[1]!.split('||');
    const title = tidy(titlePart ?? '');
    if (!title) continue;
    const gap: ReviewGap = { title };
    const sections = sectionPart ? parseSections(sectionPart) : undefined;
    if (sections) gap.sections = sections;
    const detail = detailPart ? tidy(detailPart) : '';
    if (detail) gap.detail = detail;
    gaps.push(gap);
  }

  // Prose fallback: no bullets came back at all.
  if (gaps.length === 0) {
    const firstSentence = body.split(/(?<=[.!?])\s/)[0] ?? body;
    summary = summary || tidy(firstSentence, SUMMARY_MAX);
    const rest = tidy(body);
    if (rest) gaps.push({ title: rest.length > 400 ? tidy(rest, 400) : rest });
  }

  // Told not to reject for what it could not see, a model does so all the same. A fix pass for that
  // would redo what may be right. Only a gap that is plainly about one of those things is let go of,
  // and none of them unless the gaps that are left name each thing a check found wrong: more than
  // half of it, since one word in common can be about something else.
  if (unseen.length) {
    const seen = gaps.filter((g) => !isAboutUnseen(g, checks));
    if (checks.every((c) => !foundWrong(c.found) || seen.some((g) => shareNamed(g, c) > 0.5))) {
      if (!seen.length) return passed;
      if (seen.length < gaps.length) {
        gaps.splice(0, gaps.length, ...seen);
        summary = '';
      }
    }
  }

  // A rejection with nothing in it — an empty or truncated response that got as
  // far as "REJECTED". Left alone this produced `approved: false` with zero
  // gaps and the summary "0 things are missing": the orchestrator spent a
  // corrective pass on a reason that said nothing, while the client read zero
  // gaps as an approval and cleared the card. A generic gap keeps the two in
  // agreement, and a wasted pass (capped at maxReplanPasses) is a safer
  // failure than approving output the reviewer meant to reject.
  if (gaps.length === 0) {
    gaps.push({ title: 'The reviewer rejected the output without saying what was wrong.' });
  }

  if (!summary) {
    summary = tidy(gaps[0]!.title, SUMMARY_MAX);
  }

  return { approved: false, summary, gaps, reason: verdictToProse(summary, gaps) };
}

/** The verdict as the correction prompt wants it — full detail, not the summary. */
function verdictToProse(summary: string, gaps: ReviewGap[]): string {
  const lines = gaps.map((g, i) => {
    const where = g.sections?.length ? ` (in: ${g.sections.join(', ')})` : '';
    const detail = g.detail ? ` ${g.detail}` : '';
    return `${i + 1}. ${g.title}${where}${detail}`;
  });
  return [summary, ...lines].filter(Boolean).join('\n');
}

/**
 * The one-line form for a status field.
 *
 * This is what replaces the paragraph. It has to survive an 80-character
 * budget in the CLI and still say something specific.
 */
export function reviewStatusLine(verdict: ReviewVerdict, pass: number, maxPasses: number): string {
  const n = verdict.gaps.length;
  const what = n === 1 ? '1 gap' : `${n} gaps`;
  // The summary LEADS, and that ordering is the point of including it.
  //
  // Only the web chat renders the structured verdict as a card; the CLI, the
  // local dashboard and the desktop run drawer show `currentAction` and
  // nothing else. Reporting a count and a pass number told those three that
  // the run was repeating but not why — strictly less than the paragraph this
  // replaced, which at least named the problem before it was cut off. The
  // summary is already bounded (SUMMARY_MAX) and is re-bounded tighter here so
  // the whole line still fits the 80-character status bar; the CLI's agent
  // tree cuts at 38, so whatever goes first is the part most people read.
  const summary = verdict.summary ? tidy(verdict.summary, STATUS_SUMMARY_MAX) : '';
  return summary
    ? `${summary} — ${what}, pass ${pass} of ${maxPasses}`
    : `Review found ${what} — replanning, pass ${pass} of ${maxPasses}`;
}
