// Answers read aloud, with the voices the device already has. Only those that work on the
// device are used: Chrome also lists some that send the text to Google to be spoken.

const SCRIPTS: Array<[RegExp, string]> = [
  [/[\u0900-\u097F]/g, 'hi'], [/[\u0B80-\u0BFF]/g, 'ta'], [/[\u0C00-\u0C7F]/g, 'te'], [/[\u0980-\u09FF]/g, 'bn'],
  [/[\u0A80-\u0AFF]/g, 'gu'], [/[\u0C80-\u0CFF]/g, 'kn'], [/[\u0D00-\u0D7F]/g, 'ml'], [/[\u0A00-\u0A7F]/g, 'pa'],
  [/[\u0600-\u06FF]/g, 'ar'], [/[\u0400-\u04FF]/g, 'ru'], [/[\u0370-\u03FF]/g, 'el'], [/[\u0590-\u05FF]/g, 'he'],
  [/[\u0E00-\u0E7F]/g, 'th'], [/[\u3040-\u30FF]/g, 'ja'], [/[\uAC00-\uD7AF]/g, 'ko'], [/[\u4E00-\u9FFF]/g, 'zh'],
];
/** The languages above, none of which is written in Latin letters. */
const OTHER_SCRIPTS = new Set(SCRIPTS.map(([, lang]) => lang));

/** Which language a piece of text is in, as far as its letters tell; `own` is the person's. */
export function languageOf(text: string, own: string): string {
  let best = '';
  let most = 0;
  for (const [letters, lang] of SCRIPTS) {
    const n = text.match(letters)?.length ?? 0;
    if (n > most) { most = n; best = lang; }
  }
  const latin = text.match(/[A-Za-z\u00C0-\u024F]/g)?.length ?? 0;
  const base = own.split('-')[0]!.toLowerCase();
  // Letters shared by several languages (Hindi and Marathi, Russian and Ukrainian): the person's own, if it is one.
  if (most > latin) return ({ hi: ['mr', 'ne'], ru: ['uk', 'bg', 'sr'], ar: ['fa', 'ur'] } as Record<string, string[]>)[best]?.includes(base) ? own : best;
  return OTHER_SCRIPTS.has(base) || !base ? 'en' : own;
}

/** What there is to say of a Markdown answer: no code, no addresses, no marks. */
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g, '\n')
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    .replace(/<?https?:\/\/[^\s>)]+>?/g, '')
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, '') // a table's rule, or one across the page
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, cells: string) => `${cells.split('|').map((c) => c.trim()).filter(Boolean).join(', ')}.`)
    .replace(/^[ \t]*(#{1,6}|>|[-*+]|\d{1,3}[.)])[ \t]+(\[[ xX]\][ \t]+)?/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s.,;:!?)])/gm, '$1$2')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n')
    .trim();
}

const LONGEST = 220;
/**
 * A sentence or a line at a time: browsers go silent in the middle of a long text, and a long
 * one could not be stopped at once.
 */
export function sentences(text: string): string[] {
  return text.split('\n').flatMap((line) => line.match(/.+?(?:[.!?…。！？।]+["'”’)\]]*(?=\s|$)|[。！？।]|$)/gu) ?? []).flatMap((s) => {
    const parts: string[] = [];
    let rest = s.trim();
    while (rest.length > LONGEST) {
      const at = Math.max(rest.lastIndexOf(', ', LONGEST), rest.lastIndexOf('; ', LONGEST));
      const cut = at > 40 ? at + 1 : rest.lastIndexOf(' ', LONGEST) > 0 ? rest.lastIndexOf(' ', LONGEST) : LONGEST;
      parts.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    return [...parts, rest].filter((p) => /[\p{L}\p{N}]/u.test(p));
  });
}

type Voice = Pick<SpeechSynthesisVoice, 'lang' | 'localService' | 'default'>;
/** The device's voice for a language: the very variety if it has it (en-IN), or any. */
export function voiceFor<V extends Voice>(voices: readonly V[], lang: string): V | undefined {
  const tag = (l: string) => l.replace('_', '-').toLowerCase();
  const fit = voices.filter((v) => v.localService && tag(v.lang).split('-')[0] === tag(lang).split('-')[0]);
  return fit.find((v) => tag(v.lang) === tag(lang)) ?? fit.find((v) => v.default) ?? fit[0];
}

export interface AloudState {
  /** The answer being read, as it was given: an answer's id can still change once it is complete. */
  reading: string | null;
  problem: { answer: string; message: string } | null;
}

export class ReadAloud {
  private current: AloudState = { reading: null, problem: null };
  private readonly listeners = new Set<() => void>();
  private turn = 0;

  constructor(
    private readonly synth: SpeechSynthesis | undefined = globalThis.speechSynthesis,
    private readonly own: () => string = () => globalThis.navigator?.language ?? 'en',
  ) {}

  readonly supported = (): boolean => this.synth !== undefined;
  readonly state = (): AloudState => this.current;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** Reads an answer from its start; another one being read gives way. */
  async read(answer: string): Promise<void> {
    const { synth } = this;
    if (!synth) return;
    this.stop();
    const turn = this.turn;
    const text = speakable(answer);
    const pieces = sentences(text);
    if (pieces.length === 0) { this.set({ reading: null, problem: { answer, message: 'There is nothing to read aloud in this answer.' } }); return; }
    this.set({ reading: answer, problem: null });
    const voices = await loadVoices(synth);
    if (turn !== this.turn) return;
    const main = languageOf(text, this.own());
    if (!voiceFor(voices, main)) {
      this.set({ reading: null, problem: { answer, message: `This device has no voice for ${languageName(main)}. You can add one in its system settings.` } });
      return;
    }
    for (const piece of pieces) {
      if (turn !== this.turn) return;
      // A sentence in another script gets its own voice, if there is one.
      const lang = languageOf(piece, main);
      const voice = voiceFor(voices, lang) ?? voiceFor(voices, main)!;
      const ok = await new Promise<boolean>((resolve) => {
        const u = new SpeechSynthesisUtterance(piece);
        u.voice = voice;
        u.lang = voice.lang;
        u.onend = () => resolve(true);
        u.onerror = () => resolve(false);
        synth.speak(u);
      });
      if (turn !== this.turn) return;
      if (!ok) { this.set({ reading: null, problem: { answer, message: 'The voice stopped working. Try again.' } }); return; }
    }
    this.set({ reading: null, problem: null });
  }

  stop(): void {
    this.turn++;
    if (this.current.reading !== null) this.synth?.cancel();
    if (this.current.reading !== null || this.current.problem) this.set({ reading: null, problem: null });
  }

  private set(next: AloudState): void {
    this.current = next;
    for (const listener of this.listeners) listener();
  }
}

/** Some browsers have the list only a moment after they are first asked. */
async function loadVoices(synth: SpeechSynthesis): Promise<SpeechSynthesisVoice[]> {
  const now = synth.getVoices();
  if (now.length > 0) return now;
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); synth.removeEventListener('voiceschanged', done); resolve(synth.getVoices()); };
    const timer = setTimeout(done, 1500);
    synth.addEventListener('voiceschanged', done);
  });
}

function languageName(lang: string): string {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) ?? lang; } catch { return lang; }
}

let shared: ReadAloud | null = null;
/** The page's voice: one answer is read at a time. */
export function pageVoice(): ReadAloud {
  shared ??= new ReadAloud();
  return shared;
}

// ── Reading without being asked each time ──

/** When an answer is read by itself: never, when its message was dictated, or always. */
export type AutoRead = 'never' | 'dictated' | 'always';
const AUTO_KEY = 'cascade-read-aloud';

export function autoRead(): AutoRead {
  try {
    const v = localStorage.getItem(AUTO_KEY);
    return v === 'dictated' || v === 'always' ? v : 'never';
  } catch { return 'never'; }
}
export function setAutoRead(v: AutoRead): void {
  try { localStorage.setItem(AUTO_KEY, v); } catch { /* it lasts as long as the page then */ }
}

let awaited = false;
/** A message is on its way: whether its answer is to be read. Anything being read stops for it. */
export function messageSent(dictated: boolean): void {
  pageVoice().stop();
  const when = autoRead();
  awaited = when === 'always' || (when === 'dictated' && dictated);
}
/** Another chat is opened: what is read, or was to be, belongs to the one left. */
export function chatLeft(): void {
  awaited = false;
  pageVoice().stop();
}
/** An answer the person watched arrive is complete: read it if that was wanted. */
export function answerArrived(answer: string): void {
  if (!awaited) return;
  awaited = false;
  void pageVoice().read(answer);
}
