import { FileMcpOAuthStore, withOAuthStoreLock } from '../mcp/oauth.js';
import type { WorkApp } from './catalog.js';
import { clientFor, renewWork, type WorkGrant } from './oauth.js';
import { readWork } from './read.js';

type Source = { oauthStore?: string; workGrant?: () => Promise<WorkGrant>; readAccess?: () => boolean };
const changed = () => new Error('App connection changed. Reconnect or start a new run.');

function localSource(app: WorkApp, file: string) {
  const store = new FileMcpOAuthStore(file);
  const id = store.load()?.grantId;
  const load = () => {
    const state = store.load();
    if (!id || state?.grantId !== id || state.readOnlyPreset !== app.id + '-read' ||
        state.work?.id !== id || state.work.service !== app.id) throw changed();
    return state.work;
  };
  load();
  return {
    check() { load(); },
    grant: () => withOAuthStoreLock(file, async () => {
      const current = load();
      const work = await renewWork(current, clientFor(app, process.env, true));
      if (load().access !== current.access) throw changed();
      if (work !== current) store.save({ work, readOnlyPreset: app.id + '-read', grantId: id });
      return work;
    }),
  };
}

/** Pin the approved grant for the run. Discovery is offline, with no token in tool metadata. */
export function workHandle(app: WorkApp, source: Source) {
  const local = source.oauthStore ? localSource(app, source.oauthStore) : undefined;
  const grant = local?.grant ?? source.workGrant;
  const active = source.readAccess;
  if (!grant || (!local && !active)) throw changed();
  const check = () => {
    local?.check();
    if (active && !active()) throw changed();
  };
  return async (args: Record<string, unknown>) => {
    check();
    const current = await grant();
    check();
    const result = await readWork(app, current, args);
    check();
    return result;
  };
}
