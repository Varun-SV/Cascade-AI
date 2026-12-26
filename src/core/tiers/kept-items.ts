// An answer that is written again, because its check found something or because it is put together from
// several workers' answers, is written by a model that may leave out what is not words: a picture that was
// made for it, a chart, a file it links to. Asked to keep them it mostly does. This sees to the rest.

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

const PICTURE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)[^)]*\)/g;
const LINK = /(?<!!)\[([^\]]+)\]\(\s*<?([^)\s>]+)[^)]*\)/g;
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w-]*)/;
const DRAWN = new Set(['chart', 'mermaid']);
const DOCUMENT = /\w\.(?:pdf|docx?|pptx?|xlsx?|odt|epub|html?|md|tex)\b/i;
const onTheWeb = (address: string): boolean => /^(?:https?:)?\/\//i.test(address);
/** A file, not a page or a place in this one: `stories.pdf`, `/api/files/abc`. */
const isFile = (address: string): boolean => !onTheWeb(address) && !/^(?:#|mailto:|tel:)/i.test(address) && (/\.\w{1,8}$/.test(address) || address.startsWith('/api/files/'));

/** The lines of an answer, each with whether it is inside a block of code. */
function linesOf(answer: string): Array<{ text: string; fenced: boolean }> {
  let fence = '';
  return answer.split('\n').map((text) => {
    const mark = FENCE.exec(text)?.[1];
    if (fence) {
      if (mark && mark.startsWith(fence) && !text.trim().slice(mark.length).trim()) fence = '';
      return { text, fenced: true };
    }
    if (mark) fence = mark;
    return { text, fenced: !!mark };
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
    for (const [whole, label = '', address = ''] of text.matchAll(PICTURE)) {
      const alone = text.trim() === whole;
      items.push({ kind: 'picture', key: address, label, line: i, text: alone && /^([*_])[^*_].*\1$/.test(caption) ? `${whole}\n${caption}` : whole });
    }
    for (const [whole, label = '', address = ''] of text.matchAll(LINK)) {
      if (isFile(address)) items.push({ kind: 'file', key: address, label, text: whole, line: i });
    }
  }
  return items.filter((item, i) => items.findIndex((other) => other.kind === item.kind && other.key === item.key) === i);
}

type Lines = ReturnType<typeof linesOf>;
const HEADING = /^#{1,6}\s/;
/** The end of the paragraph, list, table or block of code that begins or goes on at a line. */
function endOf(lines: Lines, at: number): number {
  let i = at;
  while (i + 1 < lines.length && (lines[i + 1]!.fenced || lines[i + 1]!.text.trim())) i++;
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
  /**
   * Put together from the answers of several, of which not all was meant to go in: only the charts, and the
   * pictures that were made or fetched for it. Neither where the work is a document: they are in that.
   */
  fromSeveral?: boolean;
}

const ABOUT: Record<Kind, RegExp> = {
  picture: /\b(?:images?|pictures?|photos?|illustrations?|visuals?|screenshots?)\b/i,
  chart: /\b(?:charts?|graphs?|diagrams?|plots?|visuals?|mermaid)\b/i,
  file: /\b(?:files?|links?|documents?|downloads?)\b/i,
};

/**
 * `after` with the pictures, charts and files of `before` that it has lost, each where it stood: under the
 * same heading or paragraph, or at the end. As many as are missing in number: one that was replaced by
 * another is not missing.
 */
export function keepItems(before: string, after: string, { because = '', fromSeveral = false }: Keep = {}): string {
  const had = itemsIn(before);
  if (!had.length || !after.trim() || (fromSeveral && DOCUMENT.test(after))) return after;
  const has = itemsIn(after);
  const lost = (['picture', 'chart', 'file'] as const).flatMap((kind) => {
    if (ABOUT[kind].test(because) || (fromSeveral && kind === 'file')) return [];
    const [old, now] = [had, has].map((items) => items.filter((item) => item.kind === kind)) as [Item[], Item[]];
    const gone = old.filter((item) => !now.some((other) => other.key === item.key)
      && !(kind === 'picture' && fromSeveral && onTheWeb(item.key))
      // Named without a link, it is there all the same.
      && !(kind === 'file' && after.includes(item.key.split('/').at(-1)!)));
    // One of the same name in its place is that one, made anew.
    const named = gone.filter((item) => !item.label || !now.some((other) => other.label === item.label));
    return named.slice(0, Math.max(0, old.length - now.length));
  });
  if (!lost.length) return after;

  const old = linesOf(before);
  const lines = linesOf(after);
  const put = new Map<number, string[]>();
  for (const item of lost.sort((a, b) => a.line - b.line)) {
    let at = -1;
    let from = -1;
    for (let i = item.line - 1; i >= 0 && at < 0; i--) {
      const text = old[i]!.text.trim();
      if (text && !old[i]!.fenced) at = lines.findIndex((l) => !l.fenced && l.text.trim() === text);
      if (at >= 0) from = i;
    }
    // The same words are higher up where those right above it were changed: then as many paragraphs down as it was, within their part.
    let under = at < 0 ? lines.length - 1 : endOf(lines, at);
    for (let i = at < 0 ? item.line : nextFrom(old, endOf(old, from)); i < item.line; i = nextFrom(old, endOf(old, i))) {
      const next = nextFrom(lines, under);
      if (next >= lines.length || HEADING.test(lines[next]!.text)) break;
      under = endOf(lines, next);
    }
    put.set(under, [...(put.get(under) ?? []), item.text]);
  }
  return lines.flatMap(({ text }, i) => [text, ...(put.get(i) ?? []).flatMap((item) => ['', item])]).join('\n');
}

/**
 * What was put back into `answer`, when that is all that sets it apart from what was written: the pictures
 * and charts alone, for a reader whose text cannot be taken back. Nothing when its words differ too.
 */
export function putBackInto(written: string, answer: string): string | undefined {
  const had = new Set(itemsIn(written).map((item) => `${item.kind} ${item.key}`));
  const items = itemsIn(answer).filter((item) => !had.has(`${item.kind} ${item.key}`));
  const without = items.sort((a, b) => b.line - a.line).reduce((lines, item) => {
    const size = item.text.split('\n').length;
    // On lines of its own, and the empty one above.
    return lines.slice(item.line, item.line + size).join('\n') === item.text && !lines[item.line - 1]?.trim()
      ? [...lines.slice(0, item.line - 1), ...lines.slice(item.line + size)] : lines;
  }, answer.split('\n')).join('\n');
  return items.length && without === written ? items.reverse().map((item) => item.text).join('\n\n') : undefined;
}
