/**
 * The files a run made, for the final review to read.
 *
 * A worker says what it did, not what is in the files. Asked whether everything was there, the
 * review answered that "the submission does not include the files", and work that was finished and
 * right was planned and done a second time.
 */
import { readGuardedWorkspaceFile } from '../../tools/utils/guarded-read.js';
import type { GuardedWriteHost } from '../../tools/utils/guarded-write.js';

/** All of them together, and one of them: a longer one is named with its size. */
const MOST = 60_000;
const ONE = 20_000;
const MOST_NAMES = 60;
const TEXT = /\.(md|markdown|txt|rst|adoc|csv|tsv|json|jsonl|ya?ml|toml|ini|xml|svg|html?|css|scss|py|js|mjs|cjs|ts|mts|cts|tsx|jsx|vue|svelte|go|rs|java|kts?|scala|cs|fs|rb|php|swift|c|cc|cpp|h|hpp|m|sh|bash|ps1|sql|r|jl|lua|dart|exs?|pl|hs|tex|graphql|proto|tf)$|(^|\/)(Dockerfile|Makefile|LICENSE)$/i;

const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`);

/** `theirs`: known to be the run's, or in its plan. `maybe`: changed while a script of the run ran. */
export interface FilesOfRun {
  theirs: readonly string[];
  maybe: readonly string[];
}

/**
 * What the review is shown of them, the short ones first, in `room` characters. '' where there are
 * none. Read as the file tools read, so nothing protected gets into the prompt, not even by name
 * (readGuardedWorkspaceFile). What may be somebody else's is named, and not read. On another
 * machine they are all only named: a file here that has the same name is another one.
 */
export async function filesForReview(host: GuardedWriteHost, { theirs, maybe }: FilesOfRun, room: number): Promise<string> {
  const elsewhere = host.getTool?.('file_write')?.remote === true;
  const most = Math.min(MOST, room);
  const look = async (names: readonly string[], max: number) => (await Promise.all(names.map(async (name) => {
    const file = await readGuardedWorkspaceFile(host, name, TEXT.test(name) ? max : -1);
    return file ? [{ name, ...file }] : [];
  }))).flat().sort((a, b) => a.bytes - b.bytes);
  let left = most;
  const shown: string[] = [];
  const named: string[] = elsewhere ? [...theirs] : [];
  for (const { name, bytes, text } of elsewhere ? [] : await look(theirs, Math.min(ONE, most))) {
    if (text === undefined || text.length > left) { named.push(`${name} (${size(bytes)})`); continue; }
    shown.push(`<file name="${name}">\n${text.trimEnd()}\n</file>`);
    left -= text.length;
  }
  const others = elsewhere ? [...maybe] : (await look(maybe, -1)).map((f) => f.name);
  if (!shown.length && !named.length && !others.length) return '';
  const list = (names: readonly string[]) => `${names.slice(0, MOST_NAMES).join(', ')}${names.length > MOST_NAMES ? `, and ${names.length - MOST_NAMES} more` : ''}`;
  return [
    'THE FILES they made or changed, as they are in the workspace now. Go by these where a section only says what it did:',
    ...shown,
    ...(named.length ? [`There as well, not shown here: ${list(named)}. They are not missing: go by what the sections say of them.`] : []),
    ...(others.length ? [`These changed while a script of theirs ran. They may be theirs, or may be somebody else's who works in the same folder: ${list(others)}. Go by what the sections say, and do not hold them against the work.`] : []),
  ].join('\n');
}
