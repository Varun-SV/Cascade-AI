/**
 * Links to a file of the project, as some models write them: `sandbox:/mnt/data/report.md`. That
 * place is another product's. Here they lead nowhere, while the file is in the project.
 */
const START = '](sandbox:/';
/** Longer than any path that a link has. It also keeps the search for its end short. */
const MOST = 500;

/** The file in the project that `target` (what comes after `sandbox:/`) means, or null. */
function inProject(target: string): string | null {
  if (/\s/.test(target)) return null;
  const parts = target.split('/');
  const place = parts[0] === 'workspace' ? 1 : (parts[0] === 'mnt' && parts[1] === 'data') || parts[0] === 'home' ? 2 : 0;
  const file = parts.slice(place);
  return place && file.join('') && !file.includes('..') ? file.join('/') : null;
}

function inText(answer: string): string {
  let out = '';
  let at = 0;
  for (let i = answer.indexOf(START); i >= 0; i = answer.indexOf(START, at)) {
    const from = i + START.length;
    const rest = answer.slice(from, from + MOST);
    const end = rest.indexOf(')');
    const file = end < 0 ? null : inProject(rest.slice(0, end));
    out += answer.slice(at, i) + (file === null ? START : `](${file})`);
    at = file === null ? from : from + end + 1;
  }
  return out + answer.slice(at);
}

/** A line, but for the code in it: between two equally long rows of backticks. */
function inLine(line: string): string {
  if (!line.includes(START)) return line;
  let out = '';
  let from = 0;
  const rows = [...line.matchAll(/`+/g)];
  // For each row the next one of its length, found from the end in one go.
  const next = new Map<number, number>();
  const partner = rows.map(() => -1);
  for (let i = rows.length - 1; i >= 0; i--) { partner[i] = next.get(rows[i]![0].length) ?? -1; next.set(rows[i]![0].length, i); }
  for (let i = 0; i < rows.length; i++) {
    const to = partner[i]!;
    if (to < 0) continue;
    const begin = rows[i]!.index;
    const end = rows[to]!.index + rows[to]![0].length;
    // A code's name that is itself the text of a link is no reason to leave the link.
    out += inText(line.slice(from, begin)) + line.slice(begin, end);
    from = end;
    i = to;
  }
  return out + inText(line.slice(from));
}

/** The answer with such links led to the file. What stands in code, a block or in a line, is meant as it is. */
export function plainFileLinks(answer: string): string {
  if (!answer.includes(START)) return answer;
  let fence = '';
  return answer.split('\n').map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ''; return line; }
    if (mark) { fence = mark; return line; }
    return inLine(line);
  }).join('\n');
}
