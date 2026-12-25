/**
 * The files a run made, for the final review to read.
 *
 * A worker says what it did, not what is in the files. Asked whether everything was there, the
 * review answered that "the submission does not include the files", and work that was finished and
 * right was planned and done a second time.
 */
import { readGuardedWorkspaceFile, type GuardedFile } from '../../tools/utils/guarded-read.js';
import type { GuardedWriteHost } from '../../tools/utils/guarded-write.js';
import { RedactionLayer } from '../audit/redaction.js';

/** All of them together, and one of them: a longer one is named with its size. */
const MOST = 60_000;
const ONE = 20_000;
const MOST_NAMES = 60;
const AT_ONCE = 16;
const NAMES_ROOM = 4_000;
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
  const look = async (names: readonly string[], max: number) => {
    const found: Array<{ name: string } & GuardedFile> = [];
    // A few at a time: with hundreds open at once some can't be, and would be missing without a word.
    for (let i = 0; i < names.length; i += AT_ONCE) {
      await Promise.all(names.slice(i, i + AT_ONCE).map(async (name) => {
        const file = await readGuardedWorkspaceFile(host, name, TEXT.test(name) ? max : -1);
        if (file) found.push({ name, ...file });
      }));
    }
    return found.sort((a, b) => a.bytes - b.bytes || (a.name < b.name ? -1 : 1));
  };
  const text = new Within(most);
  if (!text.add(HEADING)) return '';
  const named: string[] = elsewhere ? [...theirs] : [];
  // Names are told of files that don't fit: some room is kept for them.
  const forNames = Math.min(NAMES_ROOM, Math.floor(most / 3));
  let any = named.length > 0;
  for (const { name, bytes, text: content } of elsewhere ? [] : await look(theirs, Math.min(ONE, most))) {
    // As a worker's answer on its way up: its model may be another provider's than the one that wrote it.
    if (content !== undefined && text.add(`<file name="${name}">\n${RedactionLayer.redact(content).trimEnd()}\n</file>`, forNames)) any = true;
    else named.push(`${name} (${size(bytes)})`);
  }
  const others = elsewhere ? [...maybe] : (await look(maybe, -1)).map((f) => f.name);
  if (!any && !named.length && !others.length) return '';
  text.addNames('There as well, not shown here: ', named, '. They are not missing: go by what the sections say of them.', others.length ? Math.floor(forNames / 2) : 0);
  text.addNames("These changed while a script of theirs ran. They may be theirs, or may be somebody else's who works in the same folder: ", others, '. Go by what the sections say, and do not hold them against the work.');
  return text.toString();
}

const HEADING = 'THE FILES they made or changed, as they are in the workspace now. Go by these where a section only says what it did. A [REDACTED_…] marker stands for a password or somebody\'s details, taken out here and not missing in the file:';

/** Text of at most so many characters, all that joins its parts included. */
class Within {
  private readonly parts: string[] = [];
  private used = 0;
  constructor(private readonly most: number) {}

  /** Add it if it fits, with `keep` characters left over. */
  add(part: string, keep = 0): boolean {
    const more = part.length + (this.parts.length ? 1 : 0);
    if (this.used + more + keep > this.most) return false;
    this.parts.push(part);
    this.used += more;
    return true;
  }

  /** As many of the names as fit between the two, and how many more there are. */
  addNames(before: string, names: readonly string[], after: string, keep = 0): void {
    for (let n = Math.min(names.length, MOST_NAMES); n > 0; n = Math.floor(n / 2)) {
      const rest = names.length - n;
      if (this.add(`${before}${names.slice(0, n).join(', ')}${rest ? `, and ${rest} more` : ''}${after}`, keep)) return;
    }
    if (names.length) this.add(`${before}${names.length} files${after}`, keep);
  }

  toString(): string { return this.parts.join('\n'); }
}
