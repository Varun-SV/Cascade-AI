// The web addresses a user has let the pages of a sandbox load from. Kept with the sandbox, so
// that the run sees the page as the user does, and gone with it.

import { isHost } from './frame.js';

const allowed = new WeakMap<object, Set<string>>();

export const allowedHosts = (sandbox: object): string[] => [...allowed.get(sandbox) ?? []];

export function allowHosts(sandbox: object, hosts: readonly string[]): void {
  const all = allowed.get(sandbox) ?? new Set<string>();
  for (const host of hosts) if (isHost(host)) all.add(host.toLowerCase());
  allowed.set(sandbox, all);
}
