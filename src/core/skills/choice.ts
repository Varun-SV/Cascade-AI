/**
 * The skills a run may choose from by itself: for each section and each piece of work the one
 * that fits, or none.
 *
 * Whoever plans the work is shown them, by name and what they are for, and names one where it
 * clearly fits. Only an agent that was given one reads its instructions, so the number of skills
 * a person has changes little about what a run costs. Of very many, those with the most words
 * in common with the request are shown.
 */
import type { SkillOffer } from '../../types.js';
import { partialTagTail, splitReasoning } from '../../utils/reasoning.js';

/**
 * A line each. Five were shown at first, picked by their words, then thirty. Measured with 14 and
 * with 40 skills and real models: the model took the right one nearly every time it was in the
 * list, and where none was taken though one would have fitted, the list had mostly left it out.
 * "Is this function all right to go live?" shares no word with "Reviews code for bugs".
 */
export const SKILLS_SHOWN = 60;

/** So many a single worker may work by, each in its own part. */
export const SKILLS_AT_ONCE = 3;

/** What a plan says of work that needs none though its section has one. */
const NONE = 'none';

const COMMON = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'you', 'your', 'our', 'can', 'please', 'make', 'use', 'when', 'what', 'how', 'any', 'all', 'one', 'its', 'has', 'have', 'not', 'but', 'about', 'skill',
  'in', 'on', 'of', 'to', 'is', 'it', 'be', 'as', 'at', 'by', 'or', 'an', 'do', 'if', 'me', 'my', 'we', 'us', 'so', 'no', 'up']);

/** One form for several: "queries" and "query", "notes" and "note", "writing" and "write". */
const stem = (w: string): string => (w.length < 4 ? w
  : w.replace(/ies$/, 'y').replace(/(?<=s|x|z|ch|sh)es$/, '').replace(/(?<=[^s])s$/, '').replace(/ing$/, '').replace(/e$/, ''));

function words(text: string): Set<string> {
  const found = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(found.filter((w) => w.length > 1 && !COMMON.has(w)).map(stem));
}

export interface ShownSkill { key: string; skill: SkillOffer }

export class SkillChoice {
  private readonly all: Array<ShownSkill & { words: Set<string>; name: Set<string> }>;
  private readonly noted = new Set<string>();
  private readonly usedOnes = new Set<SkillOffer>();

  /** `skills`: the most used first. `asked`: the person's own words. `onUse` is told once for each piece of work done by one. */
  constructor(skills: readonly SkillOffer[], private readonly asked = '', private readonly onUse: (skill: SkillOffer, title: string) => void = () => {}) {
    this.all = skills.filter((s) => s.instructions.trim() && s.name.trim())
      .map((skill, i) => ({ key: `k${i + 1}`, skill, words: words(`${skill.name} ${skill.description}`), name: words(skill.name) }));
  }

  /** The few to choose from, for all that was asked or this part of it. A word few skills have says more than one that many do. */
  fitting(part = ''): ShownSkill[] {
    const asked = words(`${this.asked}\n${part}`);
    const weight = (w: string) => Math.log(1 + this.all.length / this.all.filter((s) => s.words.has(w)).length);
    const score = (s: typeof this.all[number]) => [...s.words].reduce((sum, w) => (asked.has(w) ? sum + weight(w) * (s.name.has(w) ? 2 : 1) : sum), 0);
    // Sorting keeps the order given among those alike, so the most used fill the rest.
    return this.all.map((s) => ({ s, score: score(s) })).sort((a, b) => b.score - a.score).slice(0, SKILLS_SHOWN)
      .map(({ s: { key, skill } }) => ({ key, skill }));
  }

  /** The list, for a prompt. Empty when there is nothing to choose from. */
  block(part = ''): string {
    return this.fitting(part).map(({ key, skill }) => `- ${key}: ${line(skill.name, 80)}${skill.description.trim() ? ` (${line(skill.description, 200)})` : ''}`).join('\n');
  }

  /** What a model wrote, as one of the keys or 'none', or undefined when it is neither. */
  key(said: unknown): string | undefined {
    if (typeof said !== 'string') return undefined;
    const what = said.trim().toLowerCase();
    if (what === NONE) return NONE;
    // A key is what was asked for. A person may have named another skill just so.
    return (this.all.find((s) => s.key === what) ?? this.all.find((s) => s.skill.name.trim().toLowerCase() === what))?.key;
  }

  get(key: string | undefined): SkillOffer | undefined {
    return this.all.find((s) => s.key === key)?.skill;
  }

  /** An agent works by this one from now on. */
  use(key: string | undefined, title: string): SkillOffer | undefined {
    const skill = this.get(key);
    if (skill) this.usedOnes.add(skill);
    if (skill && !this.noted.has(`${key} ${title}`)) {
      this.noted.add(`${key} ${title}`);
      this.onUse(skill, title);
    }
    return skill;
  }

  /** Those that some of the work was done by so far. */
  used(): SkillOffer[] {
    return [...this.usedOnes];
  }
}

/** The one all of the work was done by, if there is one: then whoever writes the whole keeps to it. */
export function sharedSkill(parts: ReadonlyArray<ReadonlyArray<SkillOffer | undefined>>): SkillOffer | undefined {
  const all = parts.flat();
  return all.every((s) => s === all[0]) ? all[0] : undefined;
}

const line = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max).trimEnd()}…` : one;
};

/** How a planner is asked to choose, or '' without a choice. */
export function choiceRule(choice: SkillChoice | undefined, forWhat: 'plan' | 'section', part = ''): string {
  const list = choice?.block(part);
  if (!list) return '';
  return `
SKILLS the user has, each a way of doing some kind of work. ${forWhat === 'plan'
    ? 'Where one clearly fits a whole section, add "skill": "<key>" to that section: its manager and workers then follow it. Where one fits only one subtask, add it to that subtask instead; "skill": "none" on a subtask leaves it out of its section\'s.'
    : 'Where one clearly fits a subtask, add "skill": "<key>" to it: its worker then follows it.'} Choose by what a skill is for. Most work needs none: leave the field out when in doubt, and never plan work because of a skill.
${list}
`;
}

/** The instructions, for the agent that works by them. */
export function skillBlock(...skills: Array<SkillOffer | undefined>): string {
  return skills.flatMap((skill) => (skill ? [`
How the user wants work of this kind done (their skill "${line(skill.name, 80)}"). Follow it in how you do the part of the work it is for, and how you write that part down. Whatever else is asked for, do that as well, in full, as you would without it: where the skill says "only" or "nothing else", it speaks of its own part. It adds no work of its own, and what the request asks for wins wherever the two differ:
<skill>
${skill.instructions.trim()}
</skill>
That was for its own part. Whatever else was asked for is still to be done, in full.
`] : [])).join('');
}

/** For whoever checks one agent's work: what was done as told is not a fault. */
export function skillForCheck(...skills: SkillOffer[]): string {
  if (!skills.length) return '';
  const one = (skill: SkillOffer) => `<skill name="${line(skill.name, 80).replaceAll('"', "'")}">
${skill.instructions.trim()}
</skill>
`;
  return `How it was to be done, by ${skills.length > 1 ? 'these skills' : 'this skill'} of the user's. In the part of the work that a skill is for, form, length, language and tone are right where they follow it. Anything else the assignment asks for has to be there all the same: left out because a skill says "only" or "nothing else", it fails "completeness".
${skills.map(one).join('')}`;
}

/** For whoever writes the whole from parts done by different skills, before such a part. By name: the instructions would be taken for all of it. */
export function partNote(skill: SkillOffer | undefined): string {
  return skill ? `[Written the way the user wants such work, by their skill "${line(skill.name, 80)}": goes into the whole as it is.]\n` : '';
}

/** What that means, for its instructions. */
export const KEEP_PARTS = '- A part marked as written by a skill of the user\'s goes in as it is: keep its form, length, language and tone, also where the rest is written differently. Do not carry them over to the other parts, and leave the mark out';

/** For whoever goes over finished work: by which skills it was done. */
export function followsNote(skills: ReadonlyArray<SkillOffer | undefined>): string {
  const names = [...new Set(skills.flatMap((s) => (s ? [`"${line(s.name, 80)}"${s.description.trim() ? ` (${line(s.description, 200)})` : ''}`] : [])))];
  return names.length ? `\n[Done by the user's own way of doing such work: ${names.join(', ')}. Its form, length, language and tone follow that and are right as they are.]` : '';
}

/** What the only worker of a run is told of them. */
export function offerToWorker(choice: SkillChoice | undefined, tool: string | undefined): string {
  const list = tool && choice?.block();
  return list ? `
SKILLS the user has, each a way of doing some kind of work. If one clearly fits what is asked, or a part of it, call ${tool} with its key before you start, and follow what it says there. Where several parts have one each, call it for each. Most work needs none: when in doubt, go on without, and say nothing about them.
${list}
` : '';
}

/** A quick answer is one call without tools. It asks for a skill by saying this in the place of an answer, and is asked again. */
const ASK = '[[skill:';
/** What may stand around it: a space, or the marks of code, bold and a quotation. */
const AROUND = ' \n\r\t`*"\'';
const THOUGHT = '</think>';

/** What a quick answer is told of them. */
export function offerToQuickAnswer(choice: SkillChoice | undefined): string {
  const list = choice?.block();
  return list ? `

SKILLS the user has, each a way of doing some kind of work. If one clearly fits what is asked, reply with only ${ASK}<key>]], such as ${ASK}k1]], and nothing else: you are then given its instructions and asked again. Most questions need none: when in doubt, answer, and say nothing about skills.
${list}` : '';
}

/** The skill that a reply asks for, as it names it. One it only thought about is not asked for. */
export function askedFor(reply: string): string | undefined {
  return /\[\[skill:([^\]\n]*)\]\]/i.exec(splitReasoning(reply).answer)?.[1]!.trim();
}

/**
 * A quick answer as it comes in, without the asking for a skill: whatever may be the beginning
 * of that is held back, wherever it stands. What was shown can't be taken back from a caller of the SDK.
 */
export class HeldReply {
  private held = '';

  /** What can be shown now. */
  push(text: string): string {
    this.held += text;
    const low = this.held.toLowerCase();
    let at = low.indexOf(ASK);
    // Named in what it thought.
    for (let end = low.indexOf(THOUGHT, at); at >= 0 && end >= 0; end = low.indexOf(THOUGHT, at)) at = low.indexOf(ASK, end);
    let cut = at >= 0 ? at : low.length - partialTagTail(low, ASK);
    while (cut > 0 && AROUND.includes(low[cut - 1]!)) cut--;
    const now = this.held.slice(0, cut);
    this.held = this.held.slice(cut);
    return now;
  }

  /** What is left of it, when it was an answer after all. */
  rest(): string {
    const all = this.held;
    this.held = '';
    return all;
  }
}

/**
 * The second reply, after what was shown of the first. A model whose template opens its thinking
 * closes it again: of two such closes the first would be taken for the end of all of it, and the
 * second thinking for the answer. So that one is left out.
 */
export class SecondReply {
  private held = '';
  private waits: boolean;

  constructor(shown: string) {
    this.waits = shown.toLowerCase().includes(THOUGHT) && !shown.toLowerCase().includes('<think>');
  }

  push(text: string): string {
    if (!this.waits) return text;
    this.held += text;
    const end = this.held.toLowerCase().indexOf(THOUGHT);
    if (end < 0) return '';
    this.waits = false;
    this.held = this.held.slice(end + THOUGHT.length);
    return this.rest();
  }

  rest(): string {
    const all = this.held;
    this.held = '';
    return all;
  }
}

/** The only worker of a run has nobody to choose for it: it takes one up itself. */
export function useSkillTool(keys: readonly string[], taken: ReadonlySet<string>) {
  // A host may have a tool of its own by that name, which stays what it is.
  let name = 'use_skill';
  while (taken.has(name)) name = `cascade_${name}`;
  return {
    name,
    description: 'Read the instructions of one of the user\'s skills listed in your first message, to do this work the way it says. Only when one clearly fits what is asked, or a part of it. Call it before you start, once for each skill you need.',
    inputSchema: { type: 'object', properties: { skill: { type: 'string', enum: [...keys], description: 'The key of the skill, as listed.' } }, required: ['skill'] },
  };
}
