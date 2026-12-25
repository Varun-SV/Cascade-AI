/**
 * The files a run made, for the final review to read.
 *
 * A worker says what it did, not what is in the files. Asked whether everything was there, the
 * review answered that "the submission does not include the files", and work that was finished and
 * right was planned and done a second time.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

/** All of them together, and one of them: a longer one is named with its size. */
const MOST = 60_000;
const ONE = 20_000;
const MOST_NAMES = 60;
const TEXT = /\.(md|markdown|txt|rst|adoc|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|svg|html?|css|scss|py|js|mjs|cjs|ts|mts|cts|tsx|jsx|vue|svelte|go|rs|java|kts?|scala|cs|fs|rb|php|swift|c|cc|cpp|h|hpp|m|sh|bash|ps1|sql|r|jl|lua|dart|exs?|pl|hs|tex|graphql|proto|tf)$|(^|\/)(Dockerfile|Makefile|LICENSE)$/i;

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`);

/**
 * What the review is shown of them, the short ones first, in `room` characters. '' where there are
 * none. `elsewhere`: they are on another machine, and are only named. A file here that has the
 * same name is another one.
 */
export async function filesForReview(root: string, names: readonly string[], room: number, elsewhere = false): Promise<string> {
  const files = elsewhere ? [] : (await Promise.all(names.map(async (name) => {
    const stat = await fs.stat(path.resolve(root, name)).catch(() => null);
    return stat?.isFile() ? [{ name, bytes: stat.size }] : [];
  }))).flat().sort((a, b) => a.bytes - b.bytes);
  let left = Math.min(MOST, room);
  const shown: string[] = [];
  const named: string[] = elsewhere ? [...names] : [];
  for (const { name, bytes } of files) {
    const text = TEXT.test(name) && bytes <= Math.min(ONE, left) ? await fs.readFile(path.resolve(root, name), 'utf8').catch(() => null) : null;
    if (text === null) { named.push(`${name} (${size(bytes)})`); continue; }
    shown.push(`<file name="${name}">\n${text.trimEnd()}\n</file>`);
    left -= text.length;
  }
  if (!shown.length && !named.length) return '';
  return [
    'THE FILES they made or changed, as they are in the workspace now. Go by these where a section only says what it did:',
    ...shown,
    ...(named.length ? [`There as well, not shown here: ${named.slice(0, MOST_NAMES).join(', ')}${named.length > MOST_NAMES ? `, and ${named.length - MOST_NAMES} more` : ''}. They are not missing: go by what the sections say of them.`] : []),
  ].join('\n');
}
