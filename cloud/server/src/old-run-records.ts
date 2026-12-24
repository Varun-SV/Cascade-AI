import fs from 'node:fs';
import path from 'node:path';

/**
 * What runs left on a server's disk before they stopped keeping a record: an audit log and a world
 * state (each a database with its key), checkpoints of interrupted runs, and copies of attached
 * pictures. Nothing reads them, and deleting a chat never removed them.
 */
const RECORDS = {
  'audit logs': /^audit_log\.(db|db-wal|db-shm|db-journal|key)$/,
  'world states': /^world_state\.(db|db-wal|db-shm|db-journal|key)$/,
  'resume files': /^resume$/,
  'picture copies': /^inputs$/,
} as const;

export type RecordKind = keyof typeof RECORDS;
export interface OldRunRecords { files: Record<RecordKind, number>; bytes: number; users: number; failed: number }

/** The entries of a folder that is one: a link in its place is never followed. */
function entriesOf(dir: string): fs.Dirent[] {
  try {
    return fs.lstatSync(dir).isDirectory() ? fs.readdirSync(dir, { withFileTypes: true }) : [];
  } catch { return []; }
}

function measure(at: string): { files: number; bytes: number } {
  const stat = fs.lstatSync(at);
  if (!stat.isDirectory()) return { files: 1, bytes: stat.size };
  return fs.readdirSync(at).map((name) => measure(path.join(at, name)))
    .reduce((a, b) => ({ files: a.files + b.files, bytes: a.bytes + b.bytes }), { files: 0, bytes: 0 });
}

/**
 * Count those records, and delete them when `remove` is set. Only ever these names, directly in a
 * user's state folder or in the `.cascade` folder an older version kept them in. Call it before
 * the server takes runs: one in progress has its pictures there.
 */
export function oldRunRecords(dataDir: string, { remove }: { remove: boolean }): OldRunRecords {
  const found: OldRunRecords = { files: { 'audit logs': 0, 'world states': 0, 'resume files': 0, 'picture copies': 0 }, bytes: 0, users: 0, failed: 0 };
  const users = new Set<string>();
  const folders = [
    ...entriesOf(path.join(dataDir, 'tenant-state')).map((user) => ({ user: user.name, dir: path.join(dataDir, 'tenant-state', user.name) })),
    ...entriesOf(path.join(dataDir, 'tenants')).filter((user) => user.isDirectory()).map((user) => ({ user: user.name, dir: path.join(dataDir, 'tenants', user.name, '.cascade') })),
  ];
  for (const { user, dir } of folders) {
    for (const entry of entriesOf(dir)) {
      const kind = (Object.keys(RECORDS) as RecordKind[]).find((k) => RECORDS[k].test(entry.name));
      if (!kind) continue;
      const at = path.join(dir, entry.name);
      try {
        const { files, bytes } = measure(at);
        if (remove) fs.rmSync(at, { recursive: true, force: true });
        found.files[kind] += files;
        found.bytes += bytes;
        users.add(user);
      } catch { found.failed += 1; }
    }
  }
  found.users = users.size;
  return found;
}

/** What was found as one line for the log: numbers only, never whose. */
export function describeOldRunRecords(r: OldRunRecords, removed: boolean): string {
  const kinds = Object.entries(r.files).map(([kind, n]) => `${n} ${kind}`).join(', ');
  return `[storage] old run records ${removed ? 'deleted' : 'found'}: ${kinds} (${Math.ceil(r.bytes / 1024)} KB, ${r.users} account(s))${r.failed ? `; ${r.failed} could not be ${removed ? 'deleted' : 'read'}` : ''}`;
}
