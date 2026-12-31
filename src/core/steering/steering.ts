// ─────────────────────────────────────────────
//  Cascade AI — Messages sent while a run is going on
// ─────────────────────────────────────────────
//
//  A progress question gets a snapshot. Other requests change the work or go next. A small
//  model says which, and whose part of the work a change touches. The change goes to those
//  managers, who work out what it means for each of their workers (adjust.ts). The administrator
//  is told at once, and again when it is in, so every check from then on counts it as part of the
//  request: work that follows it is not a mistake.
//
//  A message this run can no longer take in is never lost: it comes back as the next one to run.

import { randomUUID } from 'node:crypto';
import { parseModelJson } from '../../utils/json-extract.js';
import { boundOriginalRequest } from '../tiers/original-request.js';
import { tookIn } from './standing.js';
import { asksForStatus, LiveStatus } from './status.js';

/** Something the user asked to have changed while the run was going on. */
export interface UserChange {
  id: string;
  /** Their own words. */
  text: string;
}

/** Where a message sent mid-run stands. */
export interface SteerUpdate extends UserChange {
  /**
   * `sorting`: being read. `passed`: a change, handed to whoever it is for. `working`: they have
   * started on it. `done`: worked in. `next`: not for this run; the host sends it when the run is over.
   * `noted`: it asks for nothing ("great"), so nothing is done about it, now or then.
   * `answered`: a question about progress, answered here without changing or queuing work.
   */
  status: 'sorting' | 'passed' | 'working' | 'done' | 'next' | 'noted' | 'answered';
  /** The run's progress when the question was answered. */
  answer?: string;
  /** Who has it, by the titles on screen. Absent where one agent does the whole run. */
  to?: string[];
  /** Meant for this run, which could no longer take it in. */
  late?: boolean;
}

/** How a message sent mid-run is to be taken, where the user or their app says so. */
export interface SteerOptions {
  /** A name for it, for its updates to go by. The name of one sent before sets a new course for that one. */
  id?: string;
  /** `change`: it is for this run; only whose part it touches is worked out. `next`: it waits for the run to end. */
  as?: 'change' | 'next';
}

/** A part of the work going on, as the model that sorts messages sees it. */
export interface WorkPart {
  id: string;
  title: string;
  about: string;
  state: 'waiting' | 'working' | 'done';
}

/** The tier at the top of a run: it takes changes in and passes them on. */
export interface Steerable {
  /** The parts a change can go to; none while they are still being planned. */
  workParts(): WorkPart[];
  /** A change the user asked for, and the parts it touches (none: they are not planned yet). */
  takeChange(change: UserChange, parts: readonly string[]): unknown;
}

interface Entry extends SteerUpdate {
  /** The parts it went to that have not said it is in. */
  waitingOn: Set<string>;
  /** Something was made from it already, such as the run's tests: it stays, though nobody may have started on it yet. */
  held?: boolean;
}

/** The one part of a run done by a single agent or manager. */
export const WHOLE_RUN = 'all';

const STATES: Record<WorkPart['state'], string> = { waiting: 'not started', working: 'being worked on', done: 'finished' };
const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

/** The most a message can say that the small model calls a thank-you: a longer one is not taken for that. */
const MAX_BARE = 60;
const CHEERS = /[\u{1F44D}\u{1F44C}\u{1F64F}\u{2764}\u{1F4AF}\u{1F389}\u{1F44F}\u{1F64C}\u{1F600}-\u{1F604}\u{1F60A}\u{1F60D}\u{1F642}\u{1F929}\u{1F973}\u{1F525}\u{2705}\u{2728}][\u{1F3FB}-\u{1F3FF}\u{FE0F}]*/gu;
const PLEASED = /^(?:(?:ok|okay|k|kk|fine|great|nice|cool|perfect|awesome|excellent|amazing|wonderful|lovely|brilliant|fantastic|super|good|wow|yay|cheers|noted|understood|gotcha|got it|all good|well done|(?:sounds|looks|very) (?:good|great|nice)|(?:good|great|nice|excellent|amazing) (?:job|work|one)|that s (?:good|great|nice|perfect|fine)|(?:many )?thanks(?: a lot| a million| so much| again)?|thank you(?: very much| so much| again)?|thx|ty|tysm)(?:\s+|$))+$/;

/**
 * Whether a message is only thanks, praise or an OK. The plain ones are known without a model, so
 * also while the answer is being written, when none is asked. For the rest the small model says so.
 */
export function asksForNothing(text: string): boolean {
  const words = text.toLowerCase().replace(CHEERS, ' ').replace(/[^\p{L}\p{N}?\s]/gu, ' ').trim().replace(/\s+/g, ' ');
  return words ? PLEASED.test(words) : text.search(CHEERS) >= 0;
}

export class Steering {
  readonly progress = new LiveStatus();
  private entries: Entry[] = [];
  private root?: Steerable;
  private over = false;
  /** Messages are read one after another: a later one may be about an earlier one. */
  private reading: Promise<void> = Promise.resolve();

  constructor(
    /** What the run was asked to do. */
    public request: string,
    /** Asks the small model, or the strongest one where the small one said nothing usable. */
    private readonly ask: (prompt: string, strong: boolean) => Promise<string>,
    private readonly say: (update: SteerUpdate) => void = () => {},
  ) {}

  /** The tier that takes changes in, from now on. */
  attach(root: Steerable): void {
    this.root = root;
    this.planned();
  }

  /**
   * The answer is in, but a browser check may call for another worker. Keep what was
   * already read in the request. New changes wait for attach(), or go next if the
   * page needs no repair. Nothing more should go to the tier that handed in.
   */
  beginPageCheck(): void {
    this.close();
    this.root = undefined;
    this.over = false;
  }

  isRoot(worker: Steerable): boolean {
    return this.root === worker;
  }

  /** A message from the user, or a new course for one they sent before. */
  take(text: string, { id = randomUUID(), as }: SteerOptions = {}): SteerUpdate {
    const known = this.entries.find((e) => e.id === id);
    // Someone has started on it, it is on that course already, or the run is over: it stays as it is.
    const stays = (e: Entry) => e.held || e.status === 'working' || e.status === 'done' || e.status === 'answered' || (e.status !== 'noted' && (this.over || (as === 'next') === (e.status === 'next')));
    if (known && (!as || stays(known))) {
      this.say(shown(known));
      return shown(known);
    }
    // This read doesn't join the chain of changes, even when another message is still being sorted.
    let status: Entry['status'] = this.over || as === 'next' ? 'next' : 'sorting';
    if (!as && asksForStatus(text)) status = 'answered';
    else if (!as && asksForNothing(text)) status = 'noted';
    const entry: Entry = { id, text: known?.text ?? text, status, waitingOn: new Set() };
    if (status === 'answered') entry.answer = this.progress.answer(this.over);
    // A new one in its place: whoever was reading the old one finds it gone.
    if (known) this.entries = this.entries.map((e) => (e === known ? entry : e));
    else this.entries.push(entry);
    this.say(shown(entry));
    if (entry.status === 'sorting') this.sortLater(entry, as === 'change');
    return shown(entry);
  }

  /** Take a message back before anyone has started on it. */
  withdraw(id: string): boolean {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry || entry.held || entry.status === 'working' || entry.status === 'done' || entry.status === 'answered') return false;
    this.entries = this.entries.filter((e) => e !== entry);
    return true;
  }

  /** Whether a change still stands: the user may have taken it back, or put it off. */
  stands(id: string): boolean {
    return this.entries.some((e) => e.id === id && (e.status === 'sorting' || tookIn(e)));
  }

  /** What the user has asked to have changed so far, in order: part of the request. */
  changes(): UserChange[] {
    return this.entries.filter(tookIn).map(({ id, text }) => ({ id, text }));
  }

  /** What each part of the work has yet to work in, of what is being worked in now. */
  open(): Map<string, UserChange[]> {
    const parts = new Map<string, UserChange[]>();
    for (const { id, text, status, waitingOn } of this.entries) {
      if (status === 'working') for (const part of waitingOn) parts.set(part, [...(parts.get(part) ?? []), { id, text }]);
    }
    return parts;
  }

  /** The work has been planned: a change that came before that can go to whoever it is for. */
  planned(): void {
    if (!this.root?.workParts().length) return;
    for (const entry of this.entries) if (entry.status === 'passed' && !entry.waitingOn.size) this.sortLater(entry, true);
  }

  /** Someone doing the work has read these. Returns those nobody had read before. */
  read(ids: readonly string[]): string[] {
    const fresh = this.entries.filter((e) => e.status === 'passed' && ids.includes(e.id));
    for (const entry of fresh) this.move(entry, 'working');
    return fresh.map((e) => e.id);
  }

  /**
   * Plan with these. Its reader puts them into other words, out of which nothing could take them
   * again, so they count as read from the start; unless no plan comes of it.
   */
  async planWith<T>(ids: readonly string[], plan: () => Promise<T>): Promise<T> {
    const fresh = this.read(ids);
    try {
      return await plan();
    } catch (err) {
      for (const entry of this.entries) if (entry.status === 'working' && fresh.includes(entry.id)) this.move(entry, 'passed');
      throw err;
    }
  }

  /** Something was made from these that none of them can be taken out of again: they stay. Undone by what this returns. */
  hold(ids: readonly string[]): () => void {
    const fresh = this.entries.filter((e) => ids.includes(e.id) && !e.held);
    const set = (held: boolean) => { for (const entry of fresh) { entry.held = held; this.say(shown(entry)); } };
    set(true);
    return () => set(false);
  }

  /** Write the run's tests with these, unless none come of it. Whose part each is, is still to be said: see `planned`. */
  async testWith<T>(ids: readonly string[], write: () => Promise<T | null>): Promise<T | null> {
    const letGo = this.hold(ids);
    let tests: T | null = null;
    try {
      return tests = await write();
    } finally {
      if (!tests) letGo();
    }
  }

  /** A part says a change is in. */
  workedIn(id: string, part: string): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry?.waitingOn.delete(part) || entry.waitingOn.size) return;
    if (entry.status === 'passed' || entry.status === 'working') this.move(entry, 'done');
  }

  /** Resolves when every message so far has been read. */
  async settled(): Promise<void> {
    for (let r = this.reading; ; r = this.reading) {
      await r;
      if (r === this.reading) return;
    }
  }

  /**
   * The answer is being written, or the run has ended: what nobody has started on is for the next run.
   * One that something was made from stays, though not all of it is in: it is not to be done over.
   */
  close(): void {
    if (this.over) return;
    this.over = true;
    for (const entry of this.entries) {
      if (entry.held && entry.status === 'passed') this.move(entry, 'working');
      else if (entry.status === 'sorting' || entry.status === 'passed') this.move(entry, 'next', { late: true, to: undefined });
      else if (entry.status === 'working' && !entry.waitingOn.size) this.move(entry, 'done');
    }
  }

  updates(): SteerUpdate[] {
    return this.entries.map(shown);
  }

  private move(entry: Entry, status: Entry['status'], more: Partial<Entry> = {}): void {
    Object.assign(entry, { status }, more);
    this.say(shown(entry));
  }

  private sortLater(entry: Entry, sure: boolean): void {
    this.reading = this.reading.then(() => this.sort(entry, sure)).catch(() => undefined);
  }

  private async sort(entry: Entry, sure: boolean): Promise<void> {
    // A sort started before close() can return during a later page check.
    const gone = () => this.over || entry.status === 'next' || !this.entries.includes(entry);
    if (gone()) return;
    let parts = this.root?.workParts() ?? [];
    let route = await this.route(entry, parts, sure);
    if (gone()) return;
    if (route === 'status') { this.move(entry, 'answered', { answer: this.progress.answer(this.over) }); return; }
    if (route === 'next' || route === 'none') { this.move(entry, route === 'none' ? 'noted' : 'next'); return; }
    // Planned while it was being read: now it can be said whose it is.
    if (!parts.length && (parts = this.root?.workParts() ?? []).length) {
      route = await this.route(entry, parts, true);
      if (gone()) return;
    }
    const to = parts.filter((p) => route.includes(p.id));
    for (const p of to) entry.waitingOn.add(p.id);
    this.move(entry, 'passed', parts.length > 1 ? { to: to.map((p) => p.title) } : {});
    this.root?.takeChange({ id: entry.id, text: entry.text }, to.map((p) => p.id));
  }

  /** Whose part a message touches, or that it is for the next run, or for nobody. */
  private async route(entry: Entry, parts: readonly WorkPart[], sure: boolean): Promise<string[] | 'next' | 'none' | 'status'> {
    if (sure && parts.length <= 1) return parts.map((p) => p.id);
    const earlier = this.changes().filter((c) => c.id !== entry.id);
    const prompt = sortPrompt(this.request, earlier, parts, entry.text, sure);
    for (const strong of [false, true]) {
      const said = readRoute(await this.ask(prompt, strong).catch(() => ''), parts);
      if (typeof said === 'string' && sure) break;
      // Never discard instructions the sorter didn't see in a shortened message.
      if (said === 'status' && entry.text.length > 4_000) return 'next';
      // Never on the small model's word alone: what may ask for something goes next.
      if (said === 'none' && (entry.text.length > MAX_BARE || /[?？؟]/.test(entry.text))) return 'next';
      if (said) return said;
    }
    // Nobody could say. For this run, on the user's word: everyone hears it. Otherwise it waits
    // its turn, which is never wrong, only slower.
    return sure ? parts.map((p) => p.id) : 'next';
  }
}

function shown({ id, text, status, answer, to, late, held }: Entry): SteerUpdate {
  return { id, text, status: held && status === 'passed' ? 'working' : status, ...(answer ? { answer } : {}), ...(to?.length ? { to } : {}), ...(late ? { late } : {}) };
}

export function sortPrompt(request: string, earlier: readonly UserChange[], parts: readonly WorkPart[], message: string, sure = false): string {
  return `A team is working on a request, and the user who made it has just sent another message.

THE REQUEST:
${boundOriginalRequest(request, 4_000)}
${earlier.length ? `
ASKED FOR SINCE:
${earlier.map((c) => `- ${oneLine(c.text, 500)}`).join('\n')}
` : ''}
THE WORK GOING ON:
${parts.length ? parts.map((p) => `[${p.id}] ${oneLine(p.title, 120)} (${STATES[p.state]}): ${oneLine(p.about, 300)}`).join('\n') : 'Still being planned.'}

THE NEW MESSAGE:
<message>
${boundOriginalRequest(message, 4_000)}
</message>

"wants" says in a few words what the user wants from this message.
${sure ? 'The message is for the work going on: "kind" is "change".' : `"kind" says what it is:
- "change": the result of the work above has to be different. The message corrects it, narrows or widens it, adds or drops a part of it, sets its style, or gives a fact it needs.
- "status": ONLY asks how this run is going or what the team is doing now, in any language. If it also asks for a change ("how far along, and fix the logo"), use "change". A question about the result, a status page, or a later update is not "status".
- "next": the result above stays as it is, and the message wants something else: another thing ("now do the same for cats"), a later step made from the finished result ("then print it", "turn it into slides after this", "send it to Ana when it is done"), or an answer to a question ("what is it made of?").
- "none": the message wants nothing. It only says thanks, or that it is fine. One that wants something beside that ("thanks, then compare them") is a "change" or "next".
A message that starts with "then", "next", "after that" or "now ... another", or says "afterwards" or "when it is done", is "next". Only an order inside the result itself ("first the name, then the price") is a "change".`}
"for" lists the parts, by id, whose own work has to be different because of the message: as few as cover it, whether they are finished or not. If it adds something no part covers, the one closest to it. Leave it empty for anything other than "change"${parts.length ? '' : ', and while the work is still being planned'}.

Reply with JSON only: {"wants": "<a few words>", "kind": ${sure ? '"change"' : '"change", "status", "next" or "none"'}, "for": ["<id>"]}`;
}

/** What the model said, or null when it cannot be read. A change it names no known part for is everyone's. */
export function readRoute(reply: string, parts: readonly WorkPart[]): string[] | 'next' | 'none' | 'status' | null {
  const said = parseModelJson<{ kind?: unknown; for?: unknown }>(reply, 'object');
  if (said?.kind === 'next' || said?.kind === 'none') return said.kind;
  if (said?.kind === 'status') return said.for === undefined || (Array.isArray(said.for) && !said.for.length) ? 'status' : null;
  if (said?.kind !== 'change') return null;
  const named = (Array.isArray(said.for) ? said.for : [said.for]).map(String);
  const known = parts.filter((p) => named.includes(p.id)).map((p) => p.id);
  return known.length ? known : parts.map((p) => p.id);
}
