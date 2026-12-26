// An answer that is written again, because its check found something or because it is put together from
// several workers' answers, is written by a model that may leave out what is not words: a picture that was
// made for it, a chart, a file it links to. Asked to keep them it mostly does. This sees to the rest.

import type { T3Result } from '../../types.js';

type Kind = 'picture' | 'chart' | 'file';
interface Item {
  kind: Kind;
  /** Two with the same are the same one. */
  key: string;
  /** What a picture shows or a file is called. */
  label: string;
  /** Its lines, with the caption right under a picture. */
  text: string;
  /** The line it begins at. */
  line: number;
}

/** Where a picture or link leads, as Markdown has it: in angle brackets, or without spaces and its parentheses in pairs. Then perhaps a title. */
const TO = String.raw`\(\s*(?:<([^<>]*)>|((?:\\.|[^()\s<\\]|\((?:\\.|[^()\s\\])*\))+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)`;
const PICTURE = new RegExp(String.raw`(?<!\\)!\[([^[\]]*)\]${TO}`, 'g');
const LINK = new RegExp(String.raw`(?<![!\\])\[([^[\]]+)\]${TO}`, 'g');
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w-]*)/;
const DRAWN = new Set(['chart', 'mermaid']);
const DOCUMENT = /\.(?:pdf|docx?|pptx?|xlsx?|odt|epub|html?|md|tex)$/i;
/** A line without the code in it, which only shows how something is written. As long as before. */
const withoutCode = (line: string): string => line.replace(/(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)/g, (code) => ' '.repeat(code.length));
/** An address without the backslashes that Markdown has before some signs. */
const plain = (address = ''): string => address.replace(/\\([!-/:-@[-`{-~])/g, '$1');
/** A file's name as it is called, not as an address has it. */
function nameOf(address: string): string {
  const name = address.split(/[\\/]/).at(-1)!;
  try { return decodeURIComponent(name); } catch { return name; }
}
const onTheWeb = (address: string): boolean => /^(?:https?:)?\/\//i.test(address);
/** A file, not a page or a place in this one: `stories.pdf`, `/api/files/abc`. */
const isFile = (address: string): boolean => !onTheWeb(address) && !/^(?:#|mailto:|tel:)/i.test(address) && (/\.\w{1,8}$/.test(address) || address.startsWith('/api/files/'));

/** The lines of an answer, each with the marks that opened the block of code it is in. */
function linesOf(answer: string): Array<{ text: string; fenced: string }> {
  let fence = '';
  return answer.split('\n').map((text) => {
    const mark = FENCE.exec(text)?.[1];
    if (fence) {
      const fenced = fence;
      if (mark && mark.startsWith(fence) && !text.trim().slice(mark.length).trim()) fence = '';
      return { text, fenced };
    }
    if (mark) fence = mark;
    return { text, fenced: fence };
  });
}

function itemsIn(answer: string): Item[] {
  const lines = linesOf(answer);
  const items: Item[] = [];
  for (let i = 0; i < lines.length; i++) {
    const { text, fenced } = lines[i]!;
    if (fenced) {
      let end = i;
      while (end + 1 < lines.length && lines[end + 1]!.fenced && !(end > i && /^\s*(?:`{3,}|~{3,})\s*$/.test(lines[end]!.text))) end++;
      if (DRAWN.has(FENCE.exec(text)?.[2]?.toLowerCase() ?? '')) {
        const block = lines.slice(i, end + 1).map((l) => l.text).join('\n');
        items.push({ kind: 'chart', key: block.replace(/\s+/g, ' ').trim(), label: '', text: block, line: i });
      }
      i = end;
      continue;
    }
    const caption = lines[i + 1]?.text.trim() ?? '';
    const read = withoutCode(text);
    /** As it stands there, with any code in what it is called. */
    const asWritten = (match: RegExpMatchArray): string => text.slice(match.index, match.index! + match[0].length);
    for (const match of read.matchAll(PICTURE)) {
      const [whole, label = '', address] = [asWritten(match), match[1], plain(match[2] ?? match[3])];
      const alone = text.trim() === whole;
      items.push({ kind: 'picture', key: address, label, line: i, text: alone && /^([*_])[^*_].*\1$/.test(caption) ? `${whole}\n${caption}` : whole });
    }
    for (const match of read.matchAll(LINK)) {
      const [label = '', address] = [match[1], plain(match[2] ?? match[3])];
      if (isFile(address)) items.push({ kind: 'file', key: address, label, text: asWritten(match), line: i });
    }
  }
  return items.filter((item, i) => items.findIndex((other) => other.kind === item.kind && other.key === item.key) === i);
}

type Lines = ReturnType<typeof linesOf>;
const HEADING = /^#{1,6}\s/;
/** The headings each line stands under, itself included where it is one. The second of the same name in a part is another one. */
function pathsOf(lines: Lines): string[] {
  const under: Array<{ level: number; text: string }> = [];
  const times = new Map<string, number>();
  return lines.map(({ text, fenced }) => {
    const level = fenced ? 0 : /^(#{1,6})\s/.exec(text)?.[1]?.length ?? 0;
    if (level) {
      while (under.length && under.at(-1)!.level >= level) under.pop();
      const path = [...under.map((h) => h.text), text.trim()].join('\n');
      times.set(path, (times.get(path) ?? 0) + 1);
      under.push({ level, text: `${text.trim()}\t${times.get(path)}` });
    }
    return under.map((h) => `${h.text}\n`).join('');
  });
}
/** The end of the paragraph, list, table or block of code that begins or goes on at a line. */
function endOf(lines: Lines, at: number): number {
  let i = at;
  while (i + 1 < lines.length && (lines[i + 1]!.fenced || (lines[i + 1]!.text.trim() && !HEADING.test(lines[i + 1]!.text)))) i++;
  return i;
}
/** Where the next one begins. */
function nextFrom(lines: Lines, end: number): number {
  let i = end + 1;
  while (i < lines.length && !lines[i]!.text.trim()) i++;
  return i;
}

export interface Keep {
  /** What the new answer was told about the old one. A picture it was to change, or do without, is not put back. */
  because?: string;
  /** The files that were made for this answer. A link to another one only says where something is written. */
  made?: Iterable<string>;
  /**
   * Put together from the answers of several, of which not all was meant to go in: only the charts, and the
   * pictures that were made or fetched for it.
   */
  fromSeveral?: boolean;
}

const ABOUT: Record<Kind, RegExp> = {
  picture: /\b(?:images?|pictures?|photos?|illustrations?|visuals?|screenshots?)\b/i,
  // It states something, as a sentence does: one whose figures were doubted is not brought back.
  chart: /\b(?:charts?|graphs?|diagrams?|plots?|visuals?|mermaid|correctness|figures?|numbers?|data|values?|percent\w*|unsupported|unverified|invented|wrong|incorrect|inaccurate)\b|%/i,
  file: /\b(?:files?|links?|documents?|downloads?)\b/i,
};

/**
 * `after` with the pictures, charts and files of `before` that it has lost, each where it stood: under the
 * same heading or paragraph, or at the end. As many as are missing in number: one that was replaced by
 * another is not missing.
 */
export function keepItems(before: string, after: string, { because = '', made = [], fromSeveral = false }: Keep = {}): string {
  const had = itemsIn(before);
  if (!had.length || !after.trim()) return after;
  const has = itemsIn(after);
  const names = new Set([...made].map(nameOf));
  const lost = (['picture', 'chart', 'file'] as const).flatMap((kind) => {
    if (ABOUT[kind].test(because) || (fromSeveral && kind === 'file')) return [];
    const [old, now] = [had, has].map((items) => items.filter((item) => item.kind === kind)) as [Item[], Item[]];
    const gone = old.filter((item) => !now.some((other) => other.key === item.key)
      && !(kind === 'picture' && fromSeveral && onTheWeb(item.key))
      && !(kind === 'file' && !names.has(nameOf(item.key)) && !item.key.startsWith('/api/files/'))
      // Its own check failed: it is empty, or no such file.
      && !(kind !== 'chart' && because.includes(nameOf(item.key)))
      // Named without a link, it is there all the same.
      && !(kind === 'file' && after.includes(nameOf(item.key))));
    // One of the same name in its place is that one, made anew.
    const named = gone.filter((item) => !item.label || !now.some((other) => other.label === item.label));
    return named.slice(0, Math.max(0, old.length - now.length));
  });
  if (!lost.length) return after;

  const old = linesOf(before);
  // Cut off in a block of code, it is closed first: nothing goes into that.
  const open = linesOf(`${after}\n`).at(-1)!.fenced;
  const lines = linesOf(open ? `${after}\n${open}` : after);
  const [oldPaths, paths] = [pathsOf(old), pathsOf(lines)];
  /** Where a line of the old answer is in the new one: in the same part of it, or wherever it is the only one of its kind. */
  const again = (i: number): number => {
    const text = old[i]!.text.trim();
    if (!text || old[i]!.fenced) return -1;
    const places = lines.flatMap((l, n) => (!l.fenced && l.text.trim() === text ? [n] : []));
    const same = places.find((n) => paths[n] === oldPaths[i]);
    return same ?? (places.length === 1 && old.filter((l) => !l.fenced && l.text.trim() === text).length === 1 ? places[0]! : -1);
  };
  /** The lines of what is missing and stood by itself: no paragraph to count. */
  const gone = new Set(lost.filter((item) => old[item.line]!.text.trim() === item.text.split('\n')[0]!.trim()).map((item) => item.line));
  const put = new Map<number, string[]>();
  for (const item of lost.sort((a, b) => a.line - b.line)) {
    /** The paragraphs between two lines of the old answer. */
    const between = (from: number, to: number): number => {
      let count = 0;
      for (let i = nextFrom(old, from); i < to; i = nextFrom(old, endOf(old, i))) if (!gone.has(i)) count++;
      return count;
    };
    let at = -1;
    let down = 0;
    for (let i = item.line - 1; i >= 0 && at < 0; i--) {
      // In its own part, or one that has it: what stands before that is about something else.
      if (oldPaths[item.line]!.startsWith(oldPaths[i]!)) at = again(i);
      // The same words are higher up where those right above it were changed: then as many paragraphs down as it was.
      if (at >= 0) down = between(endOf(old, i), item.line);
    }
    let under = at < 0 ? -1 : endOf(lines, at);
    // Before any heading, that is from the top.
    if (at < 0 && !oldPaths[item.line] && !fromSeveral) down = between(-1, item.line) + (gone.has(item.line) ? 0 : 1);
    const onTop = at < 0 && !oldPaths[item.line] && !fromSeveral && down === 0;
    for (; down > 0; down--) {
      const next = nextFrom(lines, under);
      if (next >= lines.length || HEADING.test(lines[next]!.text)) break; // within its part
      under = endOf(lines, next);
    }
    // Its part is not there any more.
    if (under < 0 && !onTop) under = lines.length - 1;
    put.set(under, [...(put.get(under) ?? []), item.text]);
  }
  const itemsAt = (i: number): string[] => (put.get(i) ?? []).flatMap((text) => ['', text]);
  const top = itemsAt(-1).slice(1);
  return [...top, ...(top.length ? [''] : []), ...lines.flatMap(({ text }, i) => {
    const items = itemsAt(i);
    return [text, ...items, ...(items.length && lines[i + 1]?.text.trim() ? [''] : [])];
  })].join('\n');
}

/**
 * An answer written from the work of several, with the pictures and charts of that work it has lost. Only of
 * work that passed its check: what did not, the answer may have left out for that. And nothing where the
 * result is a document this run wrote: they were made for that.
 */
export function keepItemsOf(results: ReadonlyArray<Pick<T3Result, 'status' | 'output' | 'wrote'>>, answer: string): string {
  const documents = results.flatMap((r) => r.wrote ?? []).filter((file) => DOCUMENT.test(file));
  if (documents.some((file) => answer.includes(nameOf(file)))) return answer;
  const passed = results.flatMap((r) => (r.status === 'COMPLETED' && typeof r.output === 'string' ? [r.output] : []));
  return keepItems(passed.join('\n\n'), answer, { fromSeveral: true });
}

/**
 * What was put back into `answer`, when that is all that sets it apart from what was written: the pictures
 * and charts alone, for a reader whose text cannot be taken back. Nothing when its words differ too.
 */
export function putBackInto(written: string, answer: string): string | undefined {
  const had = new Set(itemsIn(written).map((item) => `${item.kind} ${item.key}`));
  const items = itemsIn(answer).filter((item) => !had.has(`${item.kind} ${item.key}`));
  /** Empty lines are no difference. */
  const solid = (text: string): string => text.split('\n').filter((line) => line.trim()).join('\n');
  const without = items.sort((a, b) => b.line - a.line).reduce((lines, item) => {
    const size = item.text.split('\n').length;
    // On lines of its own, not within one.
    return lines.slice(item.line, item.line + size).join('\n') === item.text ? [...lines.slice(0, item.line), ...lines.slice(item.line + size)] : lines;
  }, answer.split('\n')).join('\n');
  return items.length && solid(without) === solid(written) ? items.reverse().map((item) => item.text).join('\n\n') : undefined;
}
