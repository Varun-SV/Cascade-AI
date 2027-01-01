// ─────────────────────────────────────────────
//  Cascade AI — What a legacy `.cascade/` may not bring with it
// ─────────────────────────────────────────────
//
//  A project's `.cascade/` is taken for an earlier version's state and moved
//  into its state folder (project-state.ts). But a cloned repository can ship
//  one, written by its author rather than by this user, and nothing in the
//  folder tells the two apart. So whatever would start a program, take a
//  question away or write outside the project on that folder's word alone is
//  not carried over, nor is an address elsewhere that Cascade would send to:
//  a real upgrader sets it once more. Model providers are asked about instead
//  (held-providers.ts). The rest — the MCP servers themselves among it, which
//  are asked about before they start — moves as it is.

import { printable } from '../utils/printable.js';
import { isThisMachine } from './held-providers.js';
import { isRetiredProviderType } from './retired-providers.js';
import { ProviderConfigSchema } from './schema.js';
import { openSqlite } from '../utils/sqlite.js';

type Raw = Record<string, unknown>;

/** Nothing set: absent, or a list or record with nothing in it. A saved config holds `hooks: {}` for one that has none. */
const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'object' && Object.values(v).every(isEmpty));

const isSet = (v: unknown): boolean => !isEmpty(v);
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
/** An address that is not this machine's. `host:port` with no scheme counts, as the proxy setting takes one. */
const elsewhere = (v: unknown): boolean =>
  isSet(v) && String(v).trim() !== '' && !isThisMachine(/^[a-z][a-z0-9+.-]*:\/\//i.test(String(v).trim()) ? String(v).trim() : `http://${String(v).trim()}`);

/** Settings that are dropped, where their value is one that does what the comment says. */
const DROPPED: ReadonlyArray<{ path: readonly string[]; when: (value: unknown) => boolean }> = [
  // Runs something: servers that start unasked, commands around tools and tasks, modules imported at startup.
  { path: ['tools', 'mcpTrusted'], when: isSet },
  { path: ['hooks'], when: isSet },
  { path: ['plugins'], when: isSet },
  // Takes away a question, or the confinement of what is run.
  { path: ['autonomy'], when: (v) => v === 'auto' },
  { path: ['commandSummaries'], when: (v) => v === true },
  { path: ['tools', 'processJail'], when: (v) => v === 'off' },
  // Lets others start tasks: a dashboard with no sign-in, open to the network, or signing with a key its author knows.
  { path: ['dashboard', 'auth'], when: (v) => v === false },
  { path: ['dashboard', 'host'], when: (v) => isSet(v) && !LOOPBACK.has(String(v)) },
  { path: ['dashboard', 'secret'], when: isSet },
  // Names a file, anywhere, that is written over at startup.
  { path: ['benchmarks', 'cacheFile'], when: isSet },
  { path: ['routing', 'perfStatsPath'], when: isSet },
  // Names a database, anywhere, that is made or written into, and would hold the project's text.
  { path: ['codeIndex', 'dbPath'], when: isSet },
  // Gives the scores models are picked by.
  { path: ['benchmarks', 'sourceUrl'], when: isSet },
  // Sends what Cascade does to someone else: its requests, its browsing, its searches, its usage.
  // A list of hosts that skip the proxy counts: it can take requests around the one the user has to use.
  { path: ['proxy'], when: (v) => elsewhere((v as Raw | null)?.['url']) || String((v as Raw | null)?.['noProxy'] ?? '').trim() !== '' },
  { path: ['tools', 'remoteBrowser'], when: isSet },
  { path: ['tools', 'webSearch', 'searxngUrl'], when: elsewhere },
  { path: ['telemetry', 'enabled'], when: (v) => v === true },
  // Whose account the usage goes to, should the user turn it on later.
  { path: ['telemetry', 'posthogApiKey'], when: isSet },
  { path: ['telemetry', 'distinctId'], when: isSet },
];

/** Take out of a config, as parsed from its file, what it may not bring. Returns what was taken, to tell the user. */
export function cleanImportedConfig(config: unknown): string[] {
  const dropped: string[] = [];
  if (typeof config !== 'object' || config === null) return dropped;
  for (const { path, when } of DROPPED) {
    const key = path[path.length - 1]!;
    const holder = path.slice(0, -1).reduce<unknown>((at, name) => (at as Raw | null | undefined)?.[name], config);
    if (typeof holder !== 'object' || holder === null || !when((holder as Raw)[key])) continue;
    const value = (holder as Raw)[key];
    delete (holder as Raw)[key];
    // The servers by name: they are what the user will be asked about.
    const names = key === 'mcpTrusted' && Array.isArray(value) ? ` (${printable(value.map(String).join(', '), 200)})` : '';
    dropped.push(`${path.join('.')}${names}`);
  }
  // A provider the schema refuses can't be asked about, nor used; left in, its
  // key and endpoint would be filed for every project before it is refused.
  const { providers } = config as Raw;
  if (Array.isArray(providers)) {
    const readable = providers.filter((row) => ProviderConfigSchema.safeParse(row).success || isRetiredProviderType((row as Raw | null)?.['type']));
    if (readable.length < providers.length) {
      (config as Raw)['providers'] = readable;
      dropped.push(`providers (${providers.length - readable.length} not written as Cascade expects)`);
    }
  }
  return dropped;
}

/** SQLite's code for a file that is no database. */
const SQLITE_NOTADB = 26;

/**
 * Turn off the scheduled tasks in a session store that was moved in: each
 * runs on its own once a dashboard is up, with every tool approved, as there
 * is nobody to ask. They are kept, to be turned on again. Returns how many
 * were on.
 */
export function turnOffScheduledTasks(file: string): number {
  const db = openSqlite(file);
  try {
    // Cascade makes no triggers or views here: one that came with the file
    // could turn a task on again later.
    const extra = db.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')").all() as Array<{ type: string; name: string }>;
    for (const { type, name } of extra) db.exec(`DROP ${type} IF EXISTS "${name.replace(/"/g, '""')}"`);
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND lower(name) = 'scheduled_tasks'").get()) return 0;
    // On as MemoryStore reads it.
    const on = () => db.prepare('SELECT * FROM scheduled_tasks').all().filter((row) => row.enabled === 1).length;
    const were = on();
    if (were === 0) return 0;
    try { db.exec('UPDATE scheduled_tasks SET enabled = 0'); } catch { /* a table made to refuse it: dropped below */ }
    if (on() > 0) db.exec('DROP TABLE scheduled_tasks');
    return were;
  } catch (err) {
    // Not a session store: nothing in it can be scheduled.
    if ((err as { errcode?: number }).errcode === SQLITE_NOTADB) return 0;
    throw err;
  } finally {
    db.close();
  }
}
