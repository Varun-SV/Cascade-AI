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

export function plainFileLinks(answer: string): string {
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
